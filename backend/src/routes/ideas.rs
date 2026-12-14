use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, get_id_string, json_to_bson, now_bson, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::notifications::{
    get_user_timezone_or_default, local_date_time_to_utc, to_local_dt,
};
use crate::services::cloudinary::delete_attachments_list;
use crate::services::workspace::{resolve_active_workspace, workspace_scope_filter};
use crate::state::AppState;

const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const VALID_STATUSES: &[&str] = &[
    "Inbox",
    "Exploring",
    "Planned",
    "In Progress",
    "On Hold",
    "Completed",
    "Archived",
];
const VALID_PRIORITIES: &[&str] = &["Low", "Medium", "High"];
const VALID_VISIBILITY: &[&str] = &["workspace", "private", "restricted"];
const VALID_EDITABLE_BY: &[&str] = &["workspace", "creator_only", "restricted"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/ideas", get(list_ideas).post(create_idea))
        .route(
            "/api/ideas/{id}",
            get(get_idea).patch(update_idea).delete(delete_idea),
        )
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct IdeaListQuery {
    status: Option<String>,
    priority: Option<String>,
    timeframe: Option<String>,
    #[serde(alias = "date_start")]
    date_start: Option<String>,
    #[serde(alias = "date_end")]
    date_end: Option<String>,
    search: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInput {
    url: String,
    public_id: String,
    #[serde(default)]
    resource_type: Option<String>,
    #[serde(default)]
    original_filename: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateIdeaBody {
    title: String,
    description: Option<String>,
    content: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    tags: Option<Vec<String>>,
    target_date: Option<String>,
    visibility: Option<String>,
    visible_to_members: Option<Vec<String>>,
    editable_by: Option<String>,
    editable_by_members: Option<Vec<String>>,
    attachments: Option<Vec<AttachmentInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateIdeaBody {
    title: Option<String>,
    description: Option<Value>,
    content: Option<Value>,
    status: Option<String>,
    priority: Option<String>,
    tags: Option<Vec<String>>,
    target_date: Option<Value>,
    visibility: Option<String>,
    visible_to_members: Option<Vec<String>>,
    editable_by: Option<String>,
    editable_by_members: Option<Vec<String>>,
    attachments: Option<Vec<AttachmentInput>>,
}

fn slugify(input: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_dash = true;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn parse_flexible_date(raw: &str) -> Option<BsonDateTime> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
    }
    if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
            return Some(BsonDateTime::from_millis(
                Utc.from_utc_datetime(&ndt).timestamp_millis(),
            ));
        }
    }
    None
}

async fn get_workspace_user_role(db: &Db, ws: &Document, user_oid: ObjectId) -> String {
    if let Ok(r) = ws.get_str("role") {
        if !r.is_empty() {
            return r.to_string();
        }
    }
    let Ok(ws_oid) = ws.get_object_id("_id") else {
        return "member".to_string();
    };
    if let Ok(Some(mem)) = db
        .col("workspacememberships")
        .find_one(doc! {
            "workspaceId": ws_oid,
            "userId": user_oid,
            "status": { "$ne": "suspended" }
        })
        .await
    {
        return mem.get_str("role").unwrap_or("member").to_string();
    }
    if get_id_string(ws, "ownerId").as_deref() == Some(&user_oid.to_hex()) {
        return "owner".to_string();
    }
    "member".to_string()
}

fn extract_id_list(doc: &Document, field: &str) -> Vec<String> {
    let Ok(arr) = doc.get_array(field) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| match v {
            Bson::ObjectId(oid) => Some(oid.to_hex()),
            Bson::String(s) => Some(s.clone()),
            Bson::Document(d) => get_id_string(d, "_id"),
            _ => None,
        })
        .collect()
}

fn can_user_view_item(item: &Document, user_id: &str, user_role: &str) -> bool {
    if user_role == "owner" || user_role == "admin" {
        return true;
    }
    if get_id_string(item, "userId").as_deref() == Some(user_id) {
        return true;
    }
    let visibility = item.get_str("visibility").unwrap_or("workspace");
    match visibility {
        "workspace" => true,
        "restricted" => extract_id_list(item, "visibleToMembers")
            .iter()
            .any(|id| id == user_id),
        _ => false,
    }
}

fn can_user_edit_item(item: &Document, user_id: &str, user_role: &str) -> bool {
    if user_role == "viewer" {
        return false;
    }
    if user_role == "owner" || user_role == "admin" {
        return true;
    }
    if get_id_string(item, "userId").as_deref() == Some(user_id) {
        return true;
    }
    let editable_by = item.get_str("editableBy").unwrap_or("workspace");
    match editable_by {
        "workspace" => true,
        "restricted" => extract_id_list(item, "editableByMembers")
            .iter()
            .any(|id| id == user_id),
        _ => false,
    }
}

fn can_user_manage_permissions(item: &Document, user_id: &str, user_role: &str) -> bool {
    if user_role == "owner" || user_role == "admin" {
        return true;
    }
    get_id_string(item, "userId").as_deref() == Some(user_id)
}

fn build_visibility_filter(user_oid: ObjectId, user_role: &str) -> Document {
    if user_role == "owner" || user_role == "admin" {
        return doc! {};
    }
    doc! {
        "$or": [
            { "userId": user_oid },
            { "userId": user_oid.to_hex() },
            { "visibility": "workspace" },
            { "visibility": { "$exists": false } },
            { "visibility": Bson::Null },
            { "visibility": "restricted", "visibleToMembers": user_oid },
            { "visibility": "restricted", "visibleToMembers": user_oid.to_hex() },
        ]
    }
}

fn format_populated_user(user_doc: &Document) -> Value {
    let id = get_id_string(user_doc, "_id").unwrap_or_default();
    let name = user_doc.get_str("name").unwrap_or("Team Member");
    let email = user_doc.get_str("email").unwrap_or("");
    let avatar_pub = user_doc
        .get_str("avatarPublicId")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let avatar_url = user_doc
        .get_str("avatarUrl")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let raw_image = user_doc
        .get_str("image")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let resolved_image = if let Some(pid) = avatar_pub {
        format!("/api/assets/{pid}?resourceType=image")
    } else if let Some(url) = avatar_url {
        url.to_string()
    } else if let Some(img) = raw_image {
        img.to_string()
    } else {
        String::new()
    };

    json!({
        "_id": id,
        "name": name,
        "email": email,
        "image": resolved_image,
        "avatarUrl": avatar_url,
        "avatarPublicId": avatar_pub,
    })
}

fn extract_attachments_meta(doc: &Document) -> Vec<(String, Option<String>)> {
    let Ok(arr) = doc.get_array("attachments") else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let d = item.as_document()?;
            let pid = d.get_str("publicId").ok()?.trim().to_string();
            if pid.is_empty() {
                return None;
            }
            let rtype = d.get_str("resourceType").ok().map(|s| s.to_string());
            Some((pid, rtype))
        })
        .collect()
}

fn format_attachments_bson(atts: &[AttachmentInput]) -> Vec<Bson> {
    atts.iter()
        .map(|a| {
            let mut d = doc! {
                "url": &a.url,
                "publicId": &a.public_id,
            };
            if let Some(rt) = &a.resource_type {
                d.insert("resourceType", rt);
            }
            if let Some(fname) = &a.original_filename {
                d.insert("originalFilename", fname);
            }
            Bson::Document(d)
        })
        .collect()
}

fn parse_oid_array(ids: &[String]) -> Vec<Bson> {
    ids.iter()
        .filter_map(|s| parse_oid(s).map(Bson::ObjectId))
        .collect()
}

async fn populate_ideas(
    db: &Db,
    ideas: Vec<Document>,
    user_id: &str,
    user_role: &str,
) -> AppResult<Vec<Value>> {
    if ideas.is_empty() {
        return Ok(Vec::new());
    }
    let mut user_oids = Vec::new();
    for item in &ideas {
        if let Some(uid) = get_id_string(item, "userId").and_then(|s| parse_oid(&s)) {
            if !user_oids.contains(&uid) {
                user_oids.push(uid);
            }
        }
    }

    let mut user_map: HashMap<String, Value> = HashMap::new();
    if !user_oids.is_empty() {
        let mut cursor = db
            .col("users")
            .find(doc! { "_id": { "$in": user_oids } })
            .await?;
        while let Some(u) = cursor.try_next().await? {
            if let Some(uid) = get_id_string(&u, "_id") {
                user_map.insert(uid, format_populated_user(&u));
            }
        }
    }

    let formatted = ideas
        .iter()
        .map(|item| {
            let mut val = doc_to_json(item);
            let uid = get_id_string(item, "userId").unwrap_or_default();
            if let Some(obj) = val.as_object_mut() {
                if let Some(u_val) = user_map.get(&uid) {
                    obj.insert("userId".to_string(), u_val.clone());
                }
                obj.insert(
                    "canEdit".to_string(),
                    json!(can_user_edit_item(item, user_id, user_role)),
                );
                obj.insert(
                    "canManagePermissions".to_string(),
                    json!(can_user_manage_permissions(item, user_id, user_role)),
                );
            }
            val
        })
        .collect();
    Ok(formatted)
}

async fn list_ideas(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<IdeaListQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let mut and_clauses = vec![
        workspace_scope_filter(ws_oid, user_oid, is_personal),
        doc! { "isDeleted": { "$ne": true } },
    ];

    let vis = build_visibility_filter(user_oid, &user_role);
    if !vis.is_empty() {
        and_clauses.push(vis);
    }

    if let Some(status) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        and_clauses.push(doc! { "status": status });
    }
    if let Some(priority) = query.priority.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "Any") {
        and_clauses.push(doc! { "priority": priority });
    }
    if let Some(search) = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let rx = mongodb::bson::Regex {
            pattern: regex_escape(search),
            options: "i".to_string(),
        };
        and_clauses.push(doc! {
            "$or": [
                { "title": rx.clone() },
                { "description": rx.clone() },
                { "tags": rx }
            ]
        });
    }

    let (start_dt, end_dt) = resolve_date_range(
        query.timeframe.as_deref(),
        query.date_start.as_deref(),
        query.date_end.as_deref(),
    );
    if start_dt.is_some() || end_dt.is_some() {
        let mut created_cond = Document::new();
        if let Some(s) = start_dt {
            created_cond.insert("$gte", s);
        }
        if let Some(e) = end_dt {
            created_cond.insert("$lt", e);
        }
        and_clauses.push(doc! { "createdAt": created_cond });
    }

    let ideas: Vec<Document> = state
        .db
        .col("ideas")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let formatted = populate_ideas(&state.db, ideas, &user.id, &user_role).await?;
    Ok(Json(json!({
        "success": true,
        "ideas": formatted
    })))
}

async fn create_idea(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateIdeaBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() || title.len() > 500 {
        return Err(AppError::bad_request("Title must be between 1 and 500 characters"));
    }
    if let Some(desc) = &body.description {
        if desc.len() > 5000 {
            return Err(AppError::bad_request("Description cannot exceed 5000 characters"));
        }
    }

    let status = body.status.as_deref().unwrap_or("Inbox");
    if !VALID_STATUSES.contains(&status) {
        return Err(AppError::bad_request("Invalid idea status"));
    }
    let priority = body.priority.as_deref().unwrap_or("Medium");
    if !VALID_PRIORITIES.contains(&priority) {
        return Err(AppError::bad_request("Invalid idea priority"));
    }
    let visibility = body.visibility.as_deref().unwrap_or("workspace");
    if !VALID_VISIBILITY.contains(&visibility) {
        return Err(AppError::bad_request("Invalid visibility"));
    }
    let editable_by = body.editable_by.as_deref().unwrap_or("workspace");
    if !VALID_EDITABLE_BY.contains(&editable_by) {
        return Err(AppError::bad_request("Invalid editableBy"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    if user_role == "viewer" {
        return Err(AppError::forbidden("Viewers cannot create ideas"));
    }

    let base_slug = slugify(title, "idea");
    let mut slug = base_slug.clone();
    let mut counter = 1u32;
    let col = state.db.col("ideas");
    while col
        .find_one(doc! { "workspaceId": ws_oid, "slug": &slug, "isDeleted": { "$ne": true } })
        .await?
        .is_some()
    {
        slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let now = now_bson();
    let idea_oid = ObjectId::new();
    let mut idea_doc = doc! {
        "_id": idea_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "title": title,
        "slug": &slug,
        "status": status,
        "priority": priority,
        "tags": body.tags.unwrap_or_default(),
        "visibility": visibility,
        "visibleToMembers": body.visible_to_members.as_deref().map(parse_oid_array).unwrap_or_default(),
        "editableBy": editable_by,
        "editableByMembers": body.editable_by_members.as_deref().map(parse_oid_array).unwrap_or_default(),
        "attachments": body.attachments.as_deref().map(format_attachments_bson).unwrap_or_default(),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(desc) = &body.description {
        idea_doc.insert("description", desc);
    }
    if let Some(content) = &body.content {
        idea_doc.insert("content", content);
    }
    if let Some(td) = body.target_date.as_deref().and_then(parse_flexible_date) {
        idea_doc.insert("targetDate", td);
    }

    col.insert_one(idea_doc.clone()).await?;

    // Daily summary reminder at 23:50 in user's local timezone
    let now_utc = Utc::now();
    let tz = get_user_timezone_or_default(&state.db, &user.id).await;
    let local_date = to_local_dt(now_utc, &tz).date_naive();
    let eod = local_date_time_to_utc(&tz, local_date, 23, 50);
    if now_utc < eod {
        let eod_bson = BsonDateTime::from_millis(eod.timestamp_millis());
            let existing = state
                .db
                .col("reminders")
                .find_one(doc! {
                    "userId": user_oid,
                    "entityType": "Idea",
                    "metadata.isDailySummary": true,
                    "remindAt": eod_bson
                })
                .await?;
            if existing.is_none() {
                let _ = state
                    .db
                    .col("reminders")
                    .insert_one(doc! {
                        "_id": ObjectId::new(),
                        "userId": user_oid,
                        "entityType": "Idea",
                        "entityId": idea_oid,
                        "remindAt": eod_bson,
                        "status": "pending",
                        "notificationType": "push",
                        "metadata": { "isDailySummary": true },
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
    }

    let mut list = populate_ideas(&state.db, vec![idea_doc], &user.id, &user_role).await?;
    let idea_val = list.pop().unwrap_or(Value::Null);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "idea": idea_val
        })),
    ))
}

async fn find_idea_by_id_or_slug(
    db: &Db,
    ws_oid: ObjectId,
    user_oid: ObjectId,
    is_personal: bool,
    id_or_slug: &str,
) -> AppResult<Document> {
    let mut id_filter = doc! { "isDeleted": { "$ne": true } };
    if let Some(oid) = parse_oid(id_or_slug) {
        id_filter.insert("_id", oid);
    } else {
        id_filter.insert("slug", id_or_slug);
    }

    db.col("ideas")
        .find_one(doc! {
            "$and": [
                id_filter,
                workspace_scope_filter(ws_oid, user_oid, is_personal)
            ]
        })
        .await?
        .ok_or_else(|| AppError::not_found("Idea not found"))
}

async fn get_idea(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let idea = find_idea_by_id_or_slug(&state.db, ws_oid, user_oid, is_personal, &id).await?;
    if !can_user_view_item(&idea, &user.id, &user_role) {
        return Err(AppError::forbidden("Access denied"));
    }

    let mut list = populate_ideas(&state.db, vec![idea], &user.id, &user_role).await?;
    let idea_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "idea": idea_val
    })))
}

async fn update_idea(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateIdeaBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let old_idea = find_idea_by_id_or_slug(&state.db, ws_oid, user_oid, is_personal, &id).await?;
    let idea_oid = old_idea.get_object_id("_id").map_err(|_| AppError::internal("Invalid idea ID"))?;

    if !can_user_edit_item(&old_idea, &user.id, &user_role) {
        return Err(AppError::forbidden(
            "Permission denied: You do not have permission to edit this idea",
        ));
    }

    let can_manage = can_user_manage_permissions(&old_idea, &user.id, &user_role);
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(title) = &body.title {
        let trimmed = title.trim();
        if trimmed.is_empty() || trimmed.len() > 500 {
            return Err(AppError::bad_request("Title must be between 1 and 500 characters"));
        }
        set_doc.insert("title", trimmed);
    }
    if let Some(desc) = &body.description {
        if let Value::String(s) = desc {
            if s.len() > 5000 {
                return Err(AppError::bad_request("Description cannot exceed 5000 characters"));
            }
        }
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(content) = &body.content {
        set_doc.insert("content", json_to_bson(content));
    }
    if let Some(status) = &body.status {
        if !VALID_STATUSES.contains(&status.as_str()) {
            return Err(AppError::bad_request("Invalid idea status"));
        }
        set_doc.insert("status", status);
    }
    if let Some(priority) = &body.priority {
        if !VALID_PRIORITIES.contains(&priority.as_str()) {
            return Err(AppError::bad_request("Invalid idea priority"));
        }
        set_doc.insert("priority", priority);
    }
    if let Some(tags) = &body.tags {
        set_doc.insert(
            "tags",
            Bson::Array(tags.iter().map(|t| Bson::String(t.clone())).collect()),
        );
    }
    if let Some(td_val) = &body.target_date {
        match td_val {
            Value::Null => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid targetDate"))?;
                set_doc.insert("targetDate", dt);
            }
            _ => {}
        }
    }

    if can_manage {
        if let Some(vis) = &body.visibility {
            if !VALID_VISIBILITY.contains(&vis.as_str()) {
                return Err(AppError::bad_request("Invalid visibility"));
            }
            set_doc.insert("visibility", vis);
        }
        if let Some(vtm) = &body.visible_to_members {
            set_doc.insert("visibleToMembers", parse_oid_array(vtm));
        }
        if let Some(eb) = &body.editable_by {
            if !VALID_EDITABLE_BY.contains(&eb.as_str()) {
                return Err(AppError::bad_request("Invalid editableBy"));
            }
            set_doc.insert("editableBy", eb);
        }
        if let Some(ebm) = &body.editable_by_members {
            set_doc.insert("editableByMembers", parse_oid_array(ebm));
        }
    }

    if let Some(atts) = &body.attachments {
        set_doc.insert("attachments", Bson::Array(format_attachments_bson(atts)));
    }

    let updated = state
        .db
        .col("ideas")
        .find_one_and_update(doc! { "_id": idea_oid }, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Idea not found"))?;

    if body.attachments.is_some() {
        let old_atts = extract_attachments_meta(&old_idea);
        let new_ids: HashSet<String> = extract_attachments_meta(&updated)
            .into_iter()
            .map(|(pid, _)| pid)
            .collect();
        let removed: Vec<(String, Option<String>)> = old_atts
            .into_iter()
            .filter(|(pid, _)| !new_ids.contains(pid))
            .collect();
        if !removed.is_empty() {
            let http = state.http.clone();
            let cfg = state.config.clone();
            tokio::spawn(async move {
                let refs: Vec<(&str, Option<&str>)> = removed
                    .iter()
                    .map(|(p, r)| (p.as_str(), r.as_deref()))
                    .collect();
                delete_attachments_list(&http, &cfg, &refs).await;
            });
        }
    }

    let mut list = populate_ideas(&state.db, vec![updated], &user.id, &user_role).await?;
    let idea_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "idea": idea_val
    })))
}

async fn delete_idea(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let idea = find_idea_by_id_or_slug(&state.db, ws_oid, user_oid, is_personal, &id).await?;
    let idea_oid = idea.get_object_id("_id").map_err(|_| AppError::internal("Invalid idea ID"))?;

    if !can_user_edit_item(&idea, &user.id, &user_role) {
        return Err(AppError::forbidden(
            "Permission denied: You do not have permission to delete this idea",
        ));
    }

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = idea.get_str("title").unwrap_or("Idea Item").to_string();

    let trash_attachments: Vec<Bson> = extract_attachments_meta(&idea)
        .into_iter()
        .map(|(pid, rtype)| {
            let mut d = doc! {
                "publicId": pid,
                "cleanupStatus": "pending"
            };
            if let Some(rt) = rtype {
                d.insert("resourceType", rt);
            }
            Bson::Document(d)
        })
        .collect();

    state
        .db
        .col("ideas")
        .update_one(
            doc! { "_id": idea_oid },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now,
                    "purgeAt": purge_at,
                    "deletedBy": user_oid,
                    "deletionBatchId": &batch_id,
                    "originalState": doc! {},
                    "updatedAt": now,
                }
            },
        )
        .await?;

    state
        .db
        .col("trashitems")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "workspaceId": idea.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "Idea",
            "entityId": idea_oid,
            "title": title,
            "module": "Ideas",
            "deletedAt": now,
            "purgeAt": purge_at,
            "deletedBy": user_oid,
            "deletionBatchId": &batch_id,
            "status": "active",
            "attachments": trash_attachments,
            "metadata": doc! {},
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(Json(json!({ "success": true })))
}

fn resolve_date_range(
    timeframe: Option<&str>,
    date_start: Option<&str>,
    date_end: Option<&str>,
) -> (Option<BsonDateTime>, Option<BsonDateTime>) {
    let now = Utc::now();
    let today_start = Utc
        .with_ymd_and_hms(now.year(), now.month(), now.day(), 0, 0, 0)
        .single()
        .unwrap_or(now);

    match timeframe {
        Some("today") => {
            let end = today_start + Duration::days(1);
            (
                Some(BsonDateTime::from_millis(today_start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        Some("week") => {
            let weekday_num = today_start.weekday().num_days_from_sunday() as i64;
            let start = today_start - Duration::days(weekday_num);
            let end = start + Duration::days(7);
            (
                Some(BsonDateTime::from_millis(start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        Some("month") => {
            let start = Utc
                .with_ymd_and_hms(now.year(), now.month(), 1, 0, 0, 0)
                .single()
                .unwrap_or(today_start);
            let (next_y, next_m) = if now.month() == 12 {
                (now.year() + 1, 1)
            } else {
                (now.year(), now.month() + 1)
            };
            let end = Utc
                .with_ymd_and_hms(next_y, next_m, 1, 0, 0, 0)
                .single()
                .unwrap_or(start + Duration::days(30));
            (
                Some(BsonDateTime::from_millis(start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        _ => {
            let s = date_start.and_then(parse_flexible_date);
            let e = date_end.and_then(|raw| {
                let trimmed = raw.trim();
                if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
                    return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
                }
                if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                    if let Some(ndt) = nd.and_hms_milli_opt(23, 59, 59, 999) {
                        return Some(BsonDateTime::from_millis(
                            Utc.from_utc_datetime(&ndt).timestamp_millis(),
                        ));
                    }
                }
                None
            });
            (s, e)
        }
    }
}

fn regex_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

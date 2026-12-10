use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, get_id_string, json_to_bson, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::delete_attachments_list;
use crate::services::workspace::{resolve_active_workspace, workspace_scope_filter};
use crate::state::AppState;

const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const VALID_VISIBILITY: &[&str] = &["workspace", "private", "restricted"];
const VALID_EDITABLE_BY: &[&str] = &["workspace", "creator_only", "restricted"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/note-groups", get(list_note_groups).post(create_note_group))
        .route(
            "/api/note-groups/{id}",
            get(get_note_group)
                .patch(update_note_group)
                .delete(delete_note_group),
        )
        .route("/api/notes", get(list_notes).post(create_note))
        .route(
            "/api/notes/{id}",
            get(get_note).patch(update_note).delete(delete_note),
        )
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct NotesQuery {
    group_id: Option<String>,
    group_slug: Option<String>,
    slug: Option<String>,
    search: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct NoteSingleQuery {
    group_id: Option<String>,
    group_slug: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNoteGroupBody {
    name: String,
    description: Option<String>,
    icon: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNoteGroupBody {
    name: Option<String>,
    description: Option<Value>,
    icon: Option<Value>,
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteFieldInput {
    name: String,
    #[serde(rename = "type")]
    field_type: String,
    #[serde(default)]
    value: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNoteBody {
    group_id: Option<String>,
    group_slug: Option<String>,
    title: String,
    date: Option<String>,
    content: Option<String>,
    visibility: Option<String>,
    visible_to_members: Option<Vec<String>>,
    editable_by: Option<String>,
    editable_by_members: Option<Vec<String>>,
    custom_fields: Option<Vec<NoteFieldInput>>,
    attachments: Option<Vec<AttachmentInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNoteBody {
    title: Option<String>,
    date: Option<Value>,
    content: Option<Value>,
    visibility: Option<String>,
    visible_to_members: Option<Vec<String>>,
    editable_by: Option<String>,
    editable_by_members: Option<Vec<String>>,
    custom_fields: Option<Vec<NoteFieldInput>>,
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

// --- Note Groups ---

async fn list_note_groups(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let group_filter = doc! {
        "$and": [
            workspace_scope_filter(ws_oid, user_oid, is_personal),
            { "isDeleted": { "$ne": true } }
        ]
    };

    let groups: Vec<Document> = state
        .db
        .col("notegroups")
        .find(group_filter)
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let match_notes = doc! {
        "$and": [
            workspace_scope_filter(ws_oid, user_oid, is_personal),
            { "isDeleted": { "$ne": true } }
        ]
    };
    let counts_docs: Vec<Document> = state
        .db
        .col("notes")
        .aggregate(vec![
            doc! { "$match": match_notes },
            doc! { "$group": { "_id": "$groupId", "count": { "$sum": 1 } } },
        ])
        .await?
        .try_collect()
        .await?;

    let mut count_map: HashMap<String, i64> = HashMap::new();
    for c in counts_docs {
        if let Some(gid) = get_id_string(&c, "_id") {
            let cnt = c
                .get_i64("count")
                .or_else(|_| c.get_i32("count").map(|v| v as i64))
                .unwrap_or(0);
            count_map.insert(gid, cnt);
        }
    }

    let formatted: Vec<Value> = groups
        .iter()
        .map(|g| {
            let mut val = doc_to_json(g);
            let gid = get_id_string(g, "_id").unwrap_or_default();
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "noteCount".to_string(),
                    json!(count_map.get(&gid).copied().unwrap_or(0)),
                );
            }
            val
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "groups": formatted
    })))
}

async fn get_note_group(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let mut id_filter = doc! { "isDeleted": { "$ne": true } };
    if let Some(oid) = parse_oid(&id) {
        id_filter.insert("_id", oid);
    } else {
        id_filter.insert("slug", &id);
    }

    let group = state
        .db
        .col("notegroups")
        .find_one(doc! {
            "$and": [
                id_filter,
                workspace_scope_filter(ws_oid, user_oid, is_personal)
            ]
        })
        .await?
        .ok_or_else(|| AppError::not_found("Note group not found"))?;

    Ok(Json(json!({
        "success": true,
        "group": doc_to_json(&group)
    })))
}

async fn create_note_group(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateNoteGroupBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Group name is required"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;
    if user_role == "viewer" {
        return Err(AppError::forbidden("Viewers cannot create note groups"));
    }

    let base_slug = slugify(name, "untitled");
    let mut slug = base_slug.clone();
    let mut counter = 1u32;
    let col = state.db.col("notegroups");
    while col
        .find_one(doc! { "workspaceId": ws_oid, "slug": &slug, "isDeleted": { "$ne": true } })
        .await?
        .is_some()
    {
        slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let now = now_bson();
    let group_oid = ObjectId::new();
    let mut group_doc = doc! {
        "_id": group_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "name": name,
        "slug": &slug,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(desc) = &body.description {
        group_doc.insert("description", desc);
    }
    if let Some(icon) = &body.icon {
        group_doc.insert("icon", icon);
    }

    col.insert_one(group_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "group": doc_to_json(&group_doc)
        })),
    ))
}

async fn update_note_group(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateNoteGroupBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let group_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid group ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;
    if user_role == "viewer" {
        return Err(AppError::forbidden("Viewers cannot edit note groups"));
    }

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };
    if let Some(name) = &body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Group name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(icon) = &body.icon {
        set_doc.insert("icon", json_to_bson(icon));
    }

    let filter = doc! {
        "$and": [
            { "_id": group_oid, "isDeleted": { "$ne": true } },
            workspace_scope_filter(ws_oid, user_oid, is_personal)
        ]
    };

    let updated = state
        .db
        .col("notegroups")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Note group not found"))?;

    Ok(Json(json!({
        "success": true,
        "group": doc_to_json(&updated)
    })))
}

async fn delete_note_group(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let group_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid group ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;
    if user_role == "viewer" {
        return Err(AppError::forbidden("Viewers cannot delete note groups"));
    }

    let filter = doc! {
        "$and": [
            { "_id": group_oid, "isDeleted": { "$ne": true } },
            workspace_scope_filter(ws_oid, user_oid, is_personal)
        ]
    };
    let group = state
        .db
        .col("notegroups")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Note group not found"))?;

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = group.get_str("name").unwrap_or("NoteGroup Item").to_string();

    // Cascade soft-delete to child notes
    let child_res = state
        .db
        .col("notes")
        .update_many(
            doc! { "groupId": group_oid, "isDeleted": { "$ne": true } },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now,
                    "purgeAt": purge_at,
                    "deletedBy": user_oid,
                    "deletionBatchId": &batch_id,
                    "updatedAt": now,
                }
            },
        )
        .await?;

    let metadata = doc! { "childCount": child_res.modified_count as i64 };

    state
        .db
        .col("notegroups")
        .update_one(
            doc! { "_id": group_oid },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now,
                    "purgeAt": purge_at,
                    "deletedBy": user_oid,
                    "deletionBatchId": &batch_id,
                    "originalState": metadata.clone(),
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
            "workspaceId": group.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "NoteGroup",
            "entityId": group_oid,
            "title": title,
            "module": "Notes",
            "deletedAt": now,
            "purgeAt": purge_at,
            "deletedBy": user_oid,
            "deletionBatchId": &batch_id,
            "status": "active",
            "attachments": [],
            "metadata": metadata,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(Json(json!({ "success": true })))
}

// --- Notes ---

async fn populate_notes(
    db: &Db,
    notes: Vec<Document>,
    user_id: &str,
    user_role: &str,
) -> AppResult<Vec<Value>> {
    if notes.is_empty() {
        return Ok(Vec::new());
    }
    let mut user_oids = Vec::new();
    for n in &notes {
        if let Some(uid) = get_id_string(n, "userId").and_then(|s| parse_oid(&s)) {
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

    let formatted = notes
        .iter()
        .map(|n| {
            let mut val = doc_to_json(n);
            let uid = get_id_string(n, "userId").unwrap_or_default();
            if let Some(obj) = val.as_object_mut() {
                if let Some(u_val) = user_map.get(&uid) {
                    obj.insert("userId".to_string(), u_val.clone());
                }
                obj.insert("canEdit".to_string(), json!(can_user_edit_item(n, user_id, user_role)));
                obj.insert(
                    "canManagePermissions".to_string(),
                    json!(can_user_manage_permissions(n, user_id, user_role)),
                );
            }
            val
        })
        .collect();
    Ok(formatted)
}

async fn resolve_group_oid(
    db: &Db,
    ws_oid: ObjectId,
    user_oid: ObjectId,
    is_personal: bool,
    group_id: Option<&str>,
    group_slug: Option<&str>,
) -> AppResult<Option<ObjectId>> {
    if let Some(gid) = group_id.map(str::trim).filter(|s| !s.is_empty()) {
        let oid = parse_oid(gid).ok_or_else(|| AppError::bad_request("Invalid groupId"))?;
        return Ok(Some(oid));
    }
    if let Some(gslug) = group_slug.map(str::trim).filter(|s| !s.is_empty()) {
        let grp = db
            .col("notegroups")
            .find_one(doc! {
                "$and": [
                    { "slug": gslug, "isDeleted": { "$ne": true } },
                    workspace_scope_filter(ws_oid, user_oid, is_personal)
                ]
            })
            .await?
            .ok_or_else(|| AppError::not_found("Note group not found"))?;
        return Ok(Some(grp.get_object_id("_id").map_err(|_| AppError::internal("Invalid group ID"))?));
    }
    Ok(None)
}

async fn list_notes(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<NotesQuery>,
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

    if let Some(g_oid) = resolve_group_oid(
        &state.db,
        ws_oid,
        user_oid,
        is_personal,
        query.group_id.as_deref(),
        query.group_slug.as_deref(),
    )
    .await?
    {
        and_clauses.push(oid_or_str_doc("groupId", &g_oid.to_hex()));
    }

    if let Some(slug) = query.slug.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "slug": slug });
    }

    if let Some(search) = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let rx = mongodb::bson::Regex {
            pattern: regex_escape(search),
            options: "i".to_string(),
        };
        and_clauses.push(doc! {
            "$or": [
                { "title": rx.clone() },
                { "content": rx }
            ]
        });
    }

    let notes: Vec<Document> = state
        .db
        .col("notes")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let formatted = populate_notes(&state.db, notes, &user.id, &user_role).await?;
    Ok(Json(json!({
        "success": true,
        "notes": formatted
    })))
}

async fn create_note(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateNoteBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::bad_request("Note title is required"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    if user_role == "viewer" {
        return Err(AppError::forbidden("Viewers cannot create notes"));
    }

    let group_oid = resolve_group_oid(
        &state.db,
        ws_oid,
        user_oid,
        is_personal,
        body.group_id.as_deref(),
        body.group_slug.as_deref(),
    )
    .await?
    .ok_or_else(|| AppError::bad_request("groupId or groupSlug is required"))?;

    let group_exists = state
        .db
        .col("notegroups")
        .find_one(doc! {
            "$and": [
                { "_id": group_oid, "isDeleted": { "$ne": true } },
                workspace_scope_filter(ws_oid, user_oid, is_personal)
            ]
        })
        .await?;
    if group_exists.is_none() {
        return Err(AppError::not_found("Unauthorized or Note group not found"));
    }

    let visibility = body.visibility.as_deref().unwrap_or("workspace");
    if !VALID_VISIBILITY.contains(&visibility) {
        return Err(AppError::bad_request("Invalid visibility"));
    }
    let editable_by = body.editable_by.as_deref().unwrap_or("workspace");
    if !VALID_EDITABLE_BY.contains(&editable_by) {
        return Err(AppError::bad_request("Invalid editableBy"));
    }

    let base_slug = slugify(title, "untitled");
    let mut slug = base_slug.clone();
    let mut counter = 1u32;
    let col = state.db.col("notes");
    while col
        .find_one(doc! {
            "groupId": group_oid,
            "workspaceId": ws_oid,
            "slug": &slug,
            "isDeleted": { "$ne": true }
        })
        .await?
        .is_some()
    {
        slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let now = now_bson();
    let note_oid = ObjectId::new();
    let custom_fields_bson: Vec<Bson> = body
        .custom_fields
        .unwrap_or_default()
        .into_iter()
        .map(|f| {
            Bson::Document(doc! {
                "_id": ObjectId::new(),
                "name": f.name,
                "type": f.field_type,
                "value": json_to_bson(&f.value),
            })
        })
        .collect();

    let mut note_doc = doc! {
        "_id": note_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "groupId": group_oid,
        "title": title,
        "slug": &slug,
        "visibility": visibility,
        "visibleToMembers": body.visible_to_members.as_deref().map(parse_oid_array).unwrap_or_default(),
        "editableBy": editable_by,
        "editableByMembers": body.editable_by_members.as_deref().map(parse_oid_array).unwrap_or_default(),
        "attachments": body.attachments.as_deref().map(format_attachments_bson).unwrap_or_default(),
        "customFields": custom_fields_bson,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(d) = body.date.as_deref().and_then(parse_flexible_date) {
        note_doc.insert("date", d);
    }
    if let Some(content) = &body.content {
        note_doc.insert("content", content);
    }

    col.insert_one(note_doc.clone()).await?;

    let mut list = populate_notes(&state.db, vec![note_doc], &user.id, &user_role).await?;
    let note_val = list.pop().unwrap_or(Value::Null);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "note": note_val
        })),
    ))
}

async fn find_note_by_id_or_slug(
    db: &Db,
    ws_oid: ObjectId,
    user_oid: ObjectId,
    is_personal: bool,
    id_or_slug: &str,
    group_id: Option<&str>,
    group_slug: Option<&str>,
) -> AppResult<Document> {
    let mut and_clauses = vec![
        workspace_scope_filter(ws_oid, user_oid, is_personal),
        doc! { "isDeleted": { "$ne": true } },
    ];

    if let Some(oid) = parse_oid(id_or_slug) {
        and_clauses.push(doc! { "_id": oid });
    } else {
        and_clauses.push(doc! { "slug": id_or_slug });
    }

    if let Some(g_oid) =
        resolve_group_oid(db, ws_oid, user_oid, is_personal, group_id, group_slug).await?
    {
        and_clauses.push(oid_or_str_doc("groupId", &g_oid.to_hex()));
    }

    db.col("notes")
        .find_one(doc! { "$and": and_clauses })
        .await?
        .ok_or_else(|| AppError::not_found("Note not found"))
}

async fn get_note(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<NoteSingleQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let note = find_note_by_id_or_slug(
        &state.db,
        ws_oid,
        user_oid,
        is_personal,
        &id,
        query.group_id.as_deref(),
        query.group_slug.as_deref(),
    )
    .await?;

    if !can_user_view_item(&note, &user.id, &user_role) {
        return Err(AppError::forbidden("Access denied"));
    }

    let mut list = populate_notes(&state.db, vec![note], &user.id, &user_role).await?;
    let note_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "note": note_val
    })))
}

async fn update_note(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateNoteBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let old_note =
        find_note_by_id_or_slug(&state.db, ws_oid, user_oid, is_personal, &id, None, None).await?;
    let note_oid = old_note.get_object_id("_id").map_err(|_| AppError::internal("Invalid note ID"))?;

    if !can_user_edit_item(&old_note, &user.id, &user_role) {
        return Err(AppError::forbidden(
            "You do not have permission to edit this note",
        ));
    }

    let can_manage = can_user_manage_permissions(&old_note, &user.id, &user_role);
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(title) = &body.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Note title cannot be empty"));
        }
        set_doc.insert("title", trimmed);
    }
    if let Some(d_val) = &body.date {
        match d_val {
            Value::Null => {
                set_doc.insert("date", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("date", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid date format"))?;
                set_doc.insert("date", dt);
            }
            _ => {}
        }
    }
    if let Some(content) = &body.content {
        set_doc.insert("content", json_to_bson(content));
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

    if let Some(cf) = &body.custom_fields {
        let cf_bson: Vec<Bson> = cf
            .iter()
            .map(|f| {
                Bson::Document(doc! {
                    "_id": ObjectId::new(),
                    "name": &f.name,
                    "type": &f.field_type,
                    "value": json_to_bson(&f.value),
                })
            })
            .collect();
        set_doc.insert("customFields", cf_bson);
    }

    if let Some(atts) = &body.attachments {
        set_doc.insert("attachments", Bson::Array(format_attachments_bson(atts)));
    }

    let updated = state
        .db
        .col("notes")
        .find_one_and_update(doc! { "_id": note_oid }, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Note not found"))?;

    if body.attachments.is_some() {
        let old_atts = extract_attachments_meta(&old_note);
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

    let mut list = populate_notes(&state.db, vec![updated], &user.id, &user_role).await?;
    let note_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "note": note_val
    })))
}

async fn delete_note(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let user_role = get_workspace_user_role(&state.db, &ws, user_oid).await;

    let note =
        find_note_by_id_or_slug(&state.db, ws_oid, user_oid, is_personal, &id, None, None).await?;
    let note_oid = note.get_object_id("_id").map_err(|_| AppError::internal("Invalid note ID"))?;

    if !can_user_edit_item(&note, &user.id, &user_role) {
        return Err(AppError::forbidden(
            "You do not have permission to delete this note",
        ));
    }

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = note.get_str("title").unwrap_or("Note Item").to_string();

    let trash_attachments: Vec<Bson> = extract_attachments_meta(&note)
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
        .col("notes")
        .update_one(
            doc! { "_id": note_oid },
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
            "workspaceId": note.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "Note",
            "entityId": note_oid,
            "title": title,
            "module": "Notes",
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

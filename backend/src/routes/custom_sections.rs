use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, docs_to_json, get_id_string, json_to_bson, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::delete_attachments_list;
use crate::services::workspace::{
    resolve_active_workspace, verify_workspace_access, workspace_scope_filter, Role,
};
use crate::state::AppState;

const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const VALID_LAYOUTS: &[&str] = &[
    "list",
    "table",
    "kanban",
    "gallery",
    "checklist",
    "tracker",
    "calendar",
    "database",
    "dashboard",
];

const VALID_FIELD_TYPES: &[&str] = &[
    "text",
    "longText",
    "number",
    "currency",
    "date",
    "dateTime",
    "checkbox",
    "select",
    "multiSelect",
    "email",
    "url",
    "status",
    "image",
    "images",
    "document",
    "documents",
];

const VALID_VIEW_TYPES: &[&str] = &["table", "kanban", "gallery", "list"];

const VALID_BLOCK_TYPES: &[&str] = &[
    "stat",
    "progress",
    "status_summary",
    "chart",
    "record_list",
    "record_table",
    "recent",
    "text",
    "divider",
    "spacer",
];

const VALID_BLOCK_WIDTHS: &[&str] = &["compact", "half", "full"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/custom-sections",
            get(list_sections).post(create_section),
        )
        .route(
            "/api/custom-sections/{slug}",
            get(get_section).patch(update_section).delete(delete_section),
        )
        .route(
            "/api/custom-sections/{slug}/fields",
            get(list_fields).post(create_field),
        )
        .route(
            "/api/custom-sections/{slug}/fields/{field_id}",
            patch(update_field).delete(delete_field),
        )
        .route(
            "/api/custom-sections/{slug}/records",
            get(list_records).post(create_record),
        )
        .route(
            "/api/custom-sections/{slug}/records/{record_id}",
            get(get_record).patch(update_record).delete(delete_record),
        )
        .route(
            "/api/custom-sections/{slug}/views",
            get(list_views).post(create_view),
        )
        .route(
            "/api/custom-sections/{slug}/views/{view_id}",
            patch(update_view).delete(delete_view),
        )
        .route(
            "/api/custom-sections/{slug}/blocks",
            get(list_blocks).post(create_block),
        )
        .route(
            "/api/custom-sections/{slug}/blocks/{block_id}",
            patch(update_block).delete(delete_block),
        )
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SectionListQuery {
    include_archived: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct BlockListQuery {
    include_inactive: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionFieldInput {
    #[serde(rename = "_id")]
    id: Option<String>,
    name: String,
    #[serde(rename = "type")]
    field_type: String,
    options: Option<Vec<String>>,
    #[serde(default, alias = "required")]
    is_required: bool,
    sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateSectionBody {
    name: String,
    slug: Option<String>,
    group: Option<String>,
    icon: Option<String>,
    description: Option<String>,
    layout: Option<String>,
    default_view: Option<String>,
    sort_order: Option<i64>,
    fields: Option<Vec<SectionFieldInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSectionBody {
    name: Option<String>,
    group: Option<Value>,
    icon: Option<Value>,
    description: Option<Value>,
    layout: Option<String>,
    sort_order: Option<i64>,
    is_active: Option<bool>,
    fields: Option<Vec<SectionFieldInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateFieldBody {
    name: String,
    #[serde(rename = "type")]
    field_type: String,
    options: Option<Vec<String>>,
    #[serde(default, alias = "required")]
    is_required: bool,
    sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateFieldBody {
    name: Option<String>,
    #[serde(rename = "type")]
    field_type: Option<String>,
    options: Option<Vec<String>>,
    #[serde(alias = "required")]
    is_required: Option<bool>,
    sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateRecordBody {
    title: Option<String>,
    date: Option<String>,
    #[serde(default)]
    data: Value,
    reminder_time: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRecordBody {
    title: Option<Value>,
    date: Option<Value>,
    data: Option<Value>,
    reminder_time: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateViewBody {
    name: String,
    #[serde(rename = "type")]
    view_type: String,
    config: Option<Value>,
    #[serde(default)]
    is_default: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateViewBody {
    name: Option<String>,
    #[serde(rename = "type")]
    view_type: Option<String>,
    config: Option<Value>,
    is_default: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateBlockBody {
    #[serde(rename = "type")]
    block_type: String,
    title: Option<String>,
    config: Option<Value>,
    order: Option<i64>,
    width: Option<String>,
    is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateBlockBody {
    #[serde(rename = "type")]
    block_type: Option<String>,
    title: Option<Value>,
    config: Option<Value>,
    order: Option<i64>,
    width: Option<String>,
    is_active: Option<bool>,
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

fn normalize_field_type(raw: &str) -> Option<&'static str> {
    match raw.trim() {
        "Text" | "text" => Some("text"),
        "Long Text" | "longText" | "textarea" => Some("longText"),
        "Number" | "number" => Some("number"),
        "Currency" | "currency" => Some("currency"),
        "Date" | "date" => Some("date"),
        "DateTime" | "dateTime" => Some("dateTime"),
        "Checkbox" | "checkbox" => Some("checkbox"),
        "Select" | "select" => Some("select"),
        "MultiSelect" | "multiSelect" => Some("multiSelect"),
        "Email" | "email" => Some("email"),
        "URL" | "url" => Some("url"),
        "Status" | "status" => Some("status"),
        "Image" | "image" => Some("image"),
        "Images" | "images" => Some("images"),
        "Document" | "document" => Some("document"),
        "Documents" | "documents" => Some("documents"),
        other => VALID_FIELD_TYPES.iter().copied().find(|v| *v == other),
    }
}

fn max_sections_for_plan(plan: &str) -> u64 {
    match plan.trim().to_lowercase().as_str() {
        "pro" => 10,
        "enterprise" => 100,
        _ => 3,
    }
}

async fn resolve_section(
    db: &Db,
    user: &AuthUser,
    slug_or_id: &str,
) -> AppResult<(ObjectId, ObjectId, String, Document)> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal").to_string();
    let is_personal = ws_type == "personal";

    let mut id_clause = doc! { "isDeleted": { "$ne": true } };
    if let Some(oid) = parse_oid(slug_or_id) {
        id_clause.insert(
            "$or",
            vec![doc! { "_id": oid }, doc! { "slug": slug_or_id }],
        );
    } else {
        id_clause.insert("slug", slug_or_id);
    }

    let section = db
        .col("customsections")
        .find_one(doc! {
            "$and": [
                id_clause,
                workspace_scope_filter(ws_oid, user_oid, is_personal)
            ]
        })
        .await?
        .ok_or_else(|| AppError::not_found("Custom section not found"))?;

    Ok((user_oid, ws_oid, ws_type, section))
}

async fn ensure_manage_permission(db: &Db, user: &AuthUser, ws_oid: ObjectId, ws_type: &str) -> AppResult<()> {
    if ws_type == "team" {
        verify_workspace_access(
            db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            Some(("customSections", "manage")),
        )
        .await?;
    }
    Ok(())
}

// =========================================================================
// 1. Custom Sections
// =========================================================================

async fn list_sections(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<SectionListQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let mut and_clauses = vec![
        workspace_scope_filter(ws_oid, user_oid, is_personal),
        doc! { "isDeleted": { "$ne": true } },
    ];
    if !query.include_archived.unwrap_or(false) {
        and_clauses.push(doc! { "isActive": true });
    }

    let sections: Vec<Document> = state
        .db
        .col("customsections")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "sortOrder": 1, "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "sections": docs_to_json(&sections)
    })))
}

async fn create_section(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateSectionBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Section name is required"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal");

    ensure_manage_permission(&state.db, &user, ws_oid, ws_type).await?;

    // Plan limit enforcement
    let user_doc = state.db.col("users").find_one(doc! { "_id": user_oid }).await?;
    let ws_plan = ws
        .get_document("subscription")
        .ok()
        .and_then(|s| s.get_str("plan").ok());
    let user_plan = user_doc
        .as_ref()
        .and_then(|u| u.get_document("subscription").ok())
        .and_then(|s| s.get_str("plan").ok());
    let effective_plan = match ws_plan {
        Some(p) if p != "free" => p,
        _ => user_plan.unwrap_or("free"),
    };
    let limit = max_sections_for_plan(effective_plan);

    let current_sections = state
        .db
        .col("customsections")
        .count_documents(doc! {
            "$and": [
                {
                    "$or": [
                        { "workspaceId": ws_oid },
                        { "userId": user_oid, "workspaceId": { "$exists": false } }
                    ]
                },
                { "isDeleted": { "$ne": true } }
            ]
        })
        .await?;

    if current_sections >= limit {
        return Err(AppError::forbidden(format!(
            "Custom section limit reached for your plan ({current_sections}/{limit} sections used). Free plan allows up to 3 sections. Please upgrade to Pro for more."
        )));
    }

    let raw_slug = body
        .slug
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| slugify(s, "section"))
        .unwrap_or_else(|| slugify(name, "section"));

    let existing_slug = state
        .db
        .col("customsections")
        .find_one(doc! {
            "workspaceId": ws_oid,
            "slug": &raw_slug,
            "isDeleted": { "$ne": true }
        })
        .await?;
    if existing_slug.is_some() {
        return Err(AppError::conflict("A section with this slug already exists."));
    }

    let mapped_default = match body.default_view.as_deref() {
        Some("Simple List") => Some("list"),
        Some("Table") => Some("table"),
        Some("Kanban") => Some("kanban"),
        Some("Gallery") => Some("gallery"),
        _ => None,
    };
    let layout = body
        .layout
        .as_deref()
        .or(mapped_default)
        .unwrap_or("list");
    if !VALID_LAYOUTS.contains(&layout) {
        return Err(AppError::bad_request("Invalid section layout"));
    }

    let now = now_bson();
    let sec_oid = ObjectId::new();
    let group_name = body
        .group
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("My Sections");

    let mut sec_doc = doc! {
        "_id": sec_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "name": name,
        "slug": &raw_slug,
        "group": group_name,
        "layout": layout,
        "sortOrder": body.sort_order.unwrap_or(current_sections as i64),
        "isActive": true,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(icon) = &body.icon {
        sec_doc.insert("icon", icon);
    }
    if let Some(desc) = &body.description {
        sec_doc.insert("description", desc);
    }

    state.db.col("customsections").insert_one(sec_doc.clone()).await?;

    let mut created_fields: Vec<Document> = Vec::new();
    if let Some(fields) = &body.fields {
        for (idx, f) in fields.iter().enumerate() {
            let ftype = normalize_field_type(&f.field_type).unwrap_or("text");
            let mut fdoc = doc! {
                "_id": ObjectId::new(),
                "sectionId": sec_oid,
                "name": f.name.trim(),
                "type": ftype,
                "isRequired": f.is_required,
                "sortOrder": f.sort_order.unwrap_or(idx as i64),
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(opts) = &f.options {
                fdoc.insert("options", opts.clone());
            }
            created_fields.push(fdoc);
        }
        if !created_fields.is_empty() {
            state
                .db
                .col("customfields")
                .insert_many(created_fields.clone())
                .await?;
        }
    }

    // Add to NavigationGroup if groups exist
    let nav_col = state.db.col("navigationgroups");
    let group_count = nav_col.count_documents(doc! { "userId": user_oid }).await?;
    if group_count > 0 {
        let mut nav_group = nav_col
            .find_one(doc! { "userId": user_oid, "name": group_name })
            .await?;
        if nav_group.is_none() {
            let new_ng = doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "name": group_name,
                "sortOrder": group_count as i64,
                "isCollapsed": false,
                "items": [],
                "createdAt": now,
                "updatedAt": now,
            };
            let _ = nav_col.insert_one(new_ng.clone()).await;
            nav_group = Some(new_ng);
        }
        if let Some(ng) = nav_group {
            if let Ok(ng_oid) = ng.get_object_id("_id") {
                let item_count = ng.get_array("items").map(|a| a.len() as i64).unwrap_or(0);
                let new_item = doc! {
                    "id": &raw_slug,
                    "type": "custom",
                    "label": name,
                    "href": format!("/dashboard/custom/{raw_slug}"),
                    "sortOrder": item_count,
                    "isHidden": false,
                };
                let _ = nav_col
                    .update_one(
                        doc! { "_id": ng_oid },
                        doc! { "$push": { "items": new_item }, "$set": { "updatedAt": now } },
                    )
                    .await;
            }
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "section": doc_to_json(&sec_doc),
            "fields": docs_to_json(&created_fields),
        })),
    ))
}

async fn get_section(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
) -> AppResult<Json<Value>> {
    let (_user_oid, _ws_oid, _ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let sec_slug = section.get_str("slug").unwrap_or(&slug);

    let fields: Vec<Document> = state
        .db
        .col("customfields")
        .find(oid_or_str_doc("sectionId", &sec_oid.to_hex()))
        .sort(doc! { "sortOrder": 1 })
        .await?
        .try_collect()
        .await?;

    let views: Vec<Document> = state
        .db
        .col("customviews")
        .find(oid_or_str_doc("sectionId", &sec_oid.to_hex()))
        .sort(doc! { "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    let blocks: Vec<Document> = state
        .db
        .col("dashboardblocks")
        .find(doc! {
            "sectionId": { "$in": [sec_oid.to_hex(), sec_slug] },
            "isActive": true,
            "isDeleted": { "$ne": true }
        })
        .sort(doc! { "order": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "section": doc_to_json(&section),
        "fields": docs_to_json(&fields),
        "views": docs_to_json(&views),
        "blocks": docs_to_json(&blocks),
    })))
}

async fn update_section(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Json(body): Json<UpdateSectionBody>,
) -> AppResult<Json<Value>> {
    let (_user_oid, ws_oid, ws_type, existing) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = existing.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Section name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(grp) = &body.group {
        set_doc.insert("group", json_to_bson(grp));
    }
    if let Some(icon) = &body.icon {
        set_doc.insert("icon", json_to_bson(icon));
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(layout) = &body.layout {
        if !VALID_LAYOUTS.contains(&layout.as_str()) {
            return Err(AppError::bad_request("Invalid section layout"));
        }
        set_doc.insert("layout", layout);
    }
    if let Some(so) = body.sort_order {
        set_doc.insert("sortOrder", so);
    }
    if let Some(active) = body.is_active {
        set_doc.insert("isActive", active);
    }

    let updated = state
        .db
        .col("customsections")
        .find_one_and_update(doc! { "_id": sec_oid }, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Custom section not found"))?;

    if let Some(fields) = &body.fields {
        let fields_col = state.db.col("customfields");
        let existing_fields: Vec<Document> = fields_col
            .find(doc! { "sectionId": sec_oid })
            .await?
            .try_collect()
            .await?;
        let existing_ids: HashSet<String> = existing_fields
            .iter()
            .filter_map(|f| get_id_string(f, "_id"))
            .collect();
        let incoming_ids: HashSet<String> = fields
            .iter()
            .filter_map(|f| f.id.clone())
            .collect();

        let to_delete: Vec<ObjectId> = existing_ids
            .difference(&incoming_ids)
            .filter_map(|id| parse_oid(id))
            .collect();
        if !to_delete.is_empty() {
            fields_col
                .delete_many(doc! { "_id": { "$in": to_delete } })
                .await?;
        }

        for (idx, f) in fields.iter().enumerate() {
            let ftype = normalize_field_type(&f.field_type)
                .ok_or_else(|| AppError::bad_request(format!("Invalid field type: {}", f.field_type)))?;
            if let Some(fid) = f.id.as_deref().filter(|id| existing_ids.contains(*id)) {
                if let Some(f_oid) = parse_oid(fid) {
                    let mut fset = doc! {
                        "name": f.name.trim(),
                        "type": ftype,
                        "isRequired": f.is_required,
                        "sortOrder": f.sort_order.unwrap_or(idx as i64),
                        "updatedAt": now,
                    };
                    if let Some(opts) = &f.options {
                        fset.insert("options", opts.clone());
                    }
                    fields_col
                        .update_one(doc! { "_id": f_oid }, doc! { "$set": fset })
                        .await?;
                }
            } else {
                let mut fdoc = doc! {
                    "_id": ObjectId::new(),
                    "sectionId": sec_oid,
                    "name": f.name.trim(),
                    "type": ftype,
                    "isRequired": f.is_required,
                    "sortOrder": f.sort_order.unwrap_or(idx as i64),
                    "createdAt": now,
                    "updatedAt": now,
                };
                if let Some(opts) = &f.options {
                    fdoc.insert("options", opts.clone());
                }
                fields_col.insert_one(fdoc).await?;
            }
        }
    }

    Ok(Json(json!({
        "success": true,
        "section": doc_to_json(&updated)
    })))
}

async fn delete_section(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = section.get_str("name").unwrap_or("Custom Section").to_string();
    let sec_slug = section.get_str("slug").unwrap_or(&slug).to_string();

    let rec_res = state
        .db
        .col("customrecords")
        .update_many(
            doc! { "sectionId": sec_oid, "isDeleted": { "$ne": true } },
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

    let metadata = doc! { "recordCount": rec_res.modified_count as i64 };

    state
        .db
        .col("customsections")
        .update_one(
            doc! { "_id": sec_oid },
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
            "workspaceId": section.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "CustomSection",
            "entityId": sec_oid,
            "title": title,
            "module": "Custom Databases",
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

    let _ = state
        .db
        .col("navigationgroups")
        .update_many(
            doc! { "userId": user_oid },
            doc! { "$pull": { "items": { "id": &sec_slug } } },
        )
        .await;

    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 2. Custom Fields (/api/custom-sections/{slug}/fields)
// =========================================================================

async fn list_fields(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
) -> AppResult<Json<Value>> {
    let (_user_oid, _ws_oid, _ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;

    let fields: Vec<Document> = state
        .db
        .col("customfields")
        .find(oid_or_str_doc("sectionId", &sec_oid.to_hex()))
        .sort(doc! { "sortOrder": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "fields": docs_to_json(&fields)
    })))
}

async fn create_field(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Json(body): Json<CreateFieldBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Field name is required"));
    }
    let ftype = normalize_field_type(&body.field_type)
        .ok_or_else(|| AppError::bad_request("Invalid field type"))?;

    let (_user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let col = state.db.col("customfields");
    let count = col.count_documents(doc! { "sectionId": sec_oid }).await?;
    let now = now_bson();

    let mut fdoc = doc! {
        "_id": ObjectId::new(),
        "sectionId": sec_oid,
        "name": name,
        "type": ftype,
        "isRequired": body.is_required,
        "sortOrder": body.sort_order.unwrap_or(count as i64),
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(opts) = &body.options {
        fdoc.insert("options", opts.clone());
    }

    col.insert_one(fdoc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "field": doc_to_json(&fdoc)
        })),
    ))
}

async fn update_field(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, field_id)): Path<(String, String)>,
    Json(body): Json<UpdateFieldBody>,
) -> AppResult<Json<Value>> {
    let (_user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let field_oid = parse_oid(&field_id).ok_or_else(|| AppError::bad_request("Invalid field ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };
    if let Some(name) = &body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Field name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(ft) = &body.field_type {
        let norm = normalize_field_type(ft).ok_or_else(|| AppError::bad_request("Invalid field type"))?;
        set_doc.insert("type", norm);
    }
    if let Some(opts) = &body.options {
        set_doc.insert("options", opts.clone());
    }
    if let Some(req) = body.is_required {
        set_doc.insert("isRequired", req);
    }
    if let Some(so) = body.sort_order {
        set_doc.insert("sortOrder", so);
    }

    let updated = state
        .db
        .col("customfields")
        .find_one_and_update(
            doc! { "_id": field_oid, "sectionId": sec_oid },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Field not found"))?;

    Ok(Json(json!({
        "success": true,
        "field": doc_to_json(&updated)
    })))
}

async fn delete_field(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, field_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let (_user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let field_oid = parse_oid(&field_id).ok_or_else(|| AppError::bad_request("Invalid field ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let res = state
        .db
        .col("customfields")
        .delete_one(doc! { "_id": field_oid, "sectionId": sec_oid })
        .await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Field not found"));
    }

    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 3. Custom Records (/api/custom-sections/{slug}/records)
// =========================================================================

fn extract_record_data_attachments(record: &Document) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    let Ok(data_doc) = record.get_document("data") else {
        return out;
    };
    for (_k, val) in data_doc.iter() {
        match val {
            Bson::Array(arr) => {
                for item in arr {
                    if let Some(d) = item.as_document() {
                        if let Ok(pid) = d.get_str("publicId") {
                            if !pid.trim().is_empty() {
                                out.push((
                                    pid.to_string(),
                                    d.get_str("resourceType").ok().map(|s| s.to_string()),
                                ));
                            }
                        }
                    }
                }
            }
            Bson::Document(d) => {
                if let Ok(pid) = d.get_str("publicId") {
                    if !pid.trim().is_empty() {
                        out.push((
                            pid.to_string(),
                            d.get_str("resourceType").ok().map(|s| s.to_string()),
                        ));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

async fn attach_record_reminders(db: &Db, records: Vec<Document>) -> AppResult<Vec<Value>> {
    if records.is_empty() {
        return Ok(Vec::new());
    }
    let mut id_vals = Vec::with_capacity(records.len() * 2);
    for r in &records {
        if let Some(idv) = r.get("_id") {
            id_vals.push(idv.clone());
            if let Some(oid) = idv.as_object_id() {
                id_vals.push(Bson::String(oid.to_hex()));
            }
        }
    }
    let mut reminder_map: HashMap<String, Value> = HashMap::new();
    let mut cursor = db
        .col("reminders")
        .find(doc! {
            "entityType": "CustomRecord",
            "entityId": { "$in": id_vals },
            "status": "pending"
        })
        .await?;
    while let Some(rem) = cursor.try_next().await? {
        if let Some(eid) = get_id_string(&rem, "entityId") {
            reminder_map.entry(eid).or_insert_with(|| doc_to_json(&rem));
        }
    }

    Ok(records
        .iter()
        .map(|r| {
            let mut val = doc_to_json(r);
            let rid = get_id_string(r, "_id").unwrap_or_default();
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "reminder".to_string(),
                    reminder_map.get(&rid).cloned().unwrap_or(Value::Null),
                );
            }
            val
        })
        .collect())
}

async fn list_records(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let is_personal = ws_type == "personal";

    let filter = doc! {
        "$and": [
            oid_or_str_doc("sectionId", &sec_oid.to_hex()),
            workspace_scope_filter(ws_oid, user_oid, is_personal),
            { "isDeleted": { "$ne": true } }
        ]
    };

    let records: Vec<Document> = state
        .db
        .col("customrecords")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let formatted = attach_record_reminders(&state.db, records).await?;
    Ok(Json(json!({
        "success": true,
        "records": formatted
    })))
}

async fn create_record(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Json(body): Json<CreateRecordBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let title_str = body
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled");

    let base_slug = slugify(title_str, "untitled");
    let mut rec_slug = base_slug.clone();
    let mut counter = 1u32;
    let col = state.db.col("customrecords");
    while col
        .find_one(doc! {
            "sectionId": sec_oid,
            "workspaceId": ws_oid,
            "slug": &rec_slug,
            "isDeleted": { "$ne": true }
        })
        .await?
        .is_some()
    {
        if counter > 20 {
            let suffix = ObjectId::new().to_hex();
            rec_slug = format!("{base_slug}-{}", &suffix[suffix.len().saturating_sub(6)..]);
            break;
        }
        rec_slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let data_bson = match &body.data {
        Value::Object(_) => json_to_bson(&body.data),
        _ => Bson::Document(Document::new()),
    };

    let now = now_bson();
    let rec_oid = ObjectId::new();
    let mut rec_doc = doc! {
        "_id": rec_oid,
        "sectionId": sec_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "title": title_str,
        "slug": &rec_slug,
        "data": data_bson,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(d) = body.date.as_deref().and_then(parse_flexible_date) {
        rec_doc.insert("date", d);
    }

    col.insert_one(rec_doc.clone()).await?;

    if let Some(rt) = body.reminder_time.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Some(dt) = parse_flexible_date(rt) {
            let _ = state
                .db
                .col("reminders")
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "userId": user_oid,
                    "entityType": "CustomRecord",
                    "entityId": rec_oid,
                    "remindAt": dt,
                    "status": "pending",
                    "notificationType": "in-app",
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await;
        }
    }

    let mut list = attach_record_reminders(&state.db, vec![rec_doc]).await?;
    let rec_val = list.pop().unwrap_or(Value::Null);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "record": rec_val
        })),
    ))
}

async fn find_record_in_section(
    db: &Db,
    sec_oid: ObjectId,
    ws_oid: ObjectId,
    user_oid: ObjectId,
    is_personal: bool,
    record_id_or_slug: &str,
) -> AppResult<Document> {
    let mut id_clause = doc! { "isDeleted": { "$ne": true } };
    if let Some(oid) = parse_oid(record_id_or_slug) {
        id_clause.insert(
            "$or",
            vec![doc! { "_id": oid }, doc! { "slug": record_id_or_slug }],
        );
    } else {
        id_clause.insert("slug", record_id_or_slug);
    }

    db.col("customrecords")
        .find_one(doc! {
            "$and": [
                oid_or_str_doc("sectionId", &sec_oid.to_hex()),
                id_clause,
                workspace_scope_filter(ws_oid, user_oid, is_personal)
            ]
        })
        .await?
        .ok_or_else(|| AppError::not_found("Record not found"))
}

async fn get_record(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, record_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let is_personal = ws_type == "personal";

    let record = find_record_in_section(
        &state.db,
        sec_oid,
        ws_oid,
        user_oid,
        is_personal,
        &record_id,
    )
    .await?;

    let mut list = attach_record_reminders(&state.db, vec![record]).await?;
    let rec_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "record": rec_val
    })))
}

async fn update_record(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, record_id)): Path<(String, String)>,
    Json(body): Json<UpdateRecordBody>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let is_personal = ws_type == "personal";
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let old_record = find_record_in_section(
        &state.db,
        sec_oid,
        ws_oid,
        user_oid,
        is_personal,
        &record_id,
    )
    .await?;
    let rec_oid = old_record.get_object_id("_id").map_err(|_| AppError::internal("Invalid record ID"))?;

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };
    if let Some(title) = &body.title {
        set_doc.insert("title", json_to_bson(title));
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
    if let Some(data_val) = &body.data {
        if let Value::Object(_) = data_val {
            set_doc.insert("data", json_to_bson(data_val));
        }
    }

    let updated = state
        .db
        .col("customrecords")
        .find_one_and_update(doc! { "_id": rec_oid }, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Record not found"))?;

    // Background cleanup for removed Cloudinary attachments inside `data`
    if body.data.is_some() {
        let old_atts = extract_record_data_attachments(&old_record);
        let new_ids: HashSet<String> = extract_record_data_attachments(&updated)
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

    // Sync reminder
    if let Some(rt_val) = &body.reminder_time {
        let reminders = state.db.col("reminders");
        let mut entity_filter = oid_or_str_doc("entityId", &rec_oid.to_hex());
        entity_filter.insert("userId", user_oid);
        entity_filter.insert("entityType", "CustomRecord");

        match rt_val {
            Value::Null => {
                reminders.delete_many(entity_filter).await?;
            }
            Value::String(s) if s.trim().is_empty() => {
                reminders.delete_many(entity_filter).await?;
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid reminderTime"))?;
                let mut pending_filter = entity_filter;
                pending_filter.insert("status", "pending");
                let existing = reminders
                    .find_one_and_update(
                        pending_filter,
                        doc! { "$set": { "remindAt": dt, "updatedAt": now } },
                    )
                    .await?;
                if existing.is_none() {
                    reminders
                        .insert_one(doc! {
                            "_id": ObjectId::new(),
                            "userId": user_oid,
                            "entityType": "CustomRecord",
                            "entityId": rec_oid,
                            "remindAt": dt,
                            "status": "pending",
                            "notificationType": "in-app",
                            "createdAt": now,
                            "updatedAt": now,
                        })
                        .await?;
                }
            }
            _ => {}
        }
    }

    let mut list = attach_record_reminders(&state.db, vec![updated]).await?;
    let rec_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "record": rec_val
    })))
}

async fn delete_record(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, record_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let is_personal = ws_type == "personal";
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let record = find_record_in_section(
        &state.db,
        sec_oid,
        ws_oid,
        user_oid,
        is_personal,
        &record_id,
    )
    .await?;
    let rec_oid = record.get_object_id("_id").map_err(|_| AppError::internal("Invalid record ID"))?;

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = record.get_str("title").unwrap_or("Custom Record").to_string();

    let trash_atts: Vec<Bson> = extract_record_data_attachments(&record)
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
        .col("customrecords")
        .update_one(
            doc! { "_id": rec_oid },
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
            "workspaceId": record.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "CustomRecord",
            "entityId": rec_oid,
            "title": title,
            "module": "Custom Databases",
            "deletedAt": now,
            "purgeAt": purge_at,
            "deletedBy": user_oid,
            "deletionBatchId": &batch_id,
            "status": "active",
            "attachments": trash_atts,
            "metadata": doc! {},
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let mut rem_del = oid_or_str_doc("entityId", &rec_oid.to_hex());
    rem_del.insert("entityType", "CustomRecord");
    rem_del.insert("userId", user_oid);
    let _ = state.db.col("reminders").delete_many(rem_del).await;

    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 4. Custom Views (/api/custom-sections/{slug}/views)
// =========================================================================

fn parse_view_config(raw: Option<&Value>) -> Document {
    let mut cfg = doc! {
        "visibleFields": [],
        "filters": [],
        "sorts": [],
    };
    let Some(Value::Object(map)) = raw else {
        return cfg;
    };
    if let Some(Value::String(gbf)) = map.get("groupByField") {
        if let Some(oid) = parse_oid(gbf) {
            cfg.insert("groupByField", oid);
        }
    }
    if let Some(Value::Array(vf)) = map.get("visibleFields") {
        let oids: Vec<Bson> = vf
            .iter()
            .filter_map(|v| v.as_str().and_then(parse_oid).map(Bson::ObjectId))
            .collect();
        cfg.insert("visibleFields", oids);
    }
    if let Some(filters) = map.get("filters") {
        cfg.insert("filters", json_to_bson(filters));
    }
    if let Some(sorts) = map.get("sorts") {
        cfg.insert("sorts", json_to_bson(sorts));
    }
    cfg
}

async fn list_views(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
) -> AppResult<Json<Value>> {
    let (_user_oid, _ws_oid, _ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;

    let views: Vec<Document> = state
        .db
        .col("customviews")
        .find(oid_or_str_doc("sectionId", &sec_oid.to_hex()))
        .sort(doc! { "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "views": docs_to_json(&views)
    })))
}

async fn create_view(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Json(body): Json<CreateViewBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("View name is required"));
    }
    if !VALID_VIEW_TYPES.contains(&body.view_type.as_str()) {
        return Err(AppError::bad_request("Invalid view type"));
    }

    let (user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let col = state.db.col("customviews");
    if body.is_default {
        col.update_many(
            doc! { "sectionId": sec_oid },
            doc! { "$set": { "isDefault": false } },
        )
        .await?;
    }

    let now = now_bson();
    let vdoc = doc! {
        "_id": ObjectId::new(),
        "sectionId": sec_oid,
        "userId": user_oid,
        "name": name,
        "type": &body.view_type,
        "config": parse_view_config(body.config.as_ref()),
        "isDefault": body.is_default,
        "createdAt": now,
        "updatedAt": now,
    };

    col.insert_one(vdoc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "view": doc_to_json(&vdoc)
        })),
    ))
}

async fn update_view(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, view_id)): Path<(String, String)>,
    Json(body): Json<UpdateViewBody>,
) -> AppResult<Json<Value>> {
    let (_user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let view_oid = parse_oid(&view_id).ok_or_else(|| AppError::bad_request("Invalid view ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let col = state.db.col("customviews");
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("View name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(vt) = &body.view_type {
        if !VALID_VIEW_TYPES.contains(&vt.as_str()) {
            return Err(AppError::bad_request("Invalid view type"));
        }
        set_doc.insert("type", vt);
    }
    if let Some(cfg) = &body.config {
        set_doc.insert("config", parse_view_config(Some(cfg)));
    }
    if let Some(is_def) = body.is_default {
        if is_def {
            col.update_many(
                doc! { "sectionId": sec_oid, "_id": { "$ne": view_oid } },
                doc! { "$set": { "isDefault": false } },
            )
            .await?;
        }
        set_doc.insert("isDefault", is_def);
    }

    let updated = col
        .find_one_and_update(
            doc! { "_id": view_oid, "sectionId": sec_oid },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("View not found"))?;

    Ok(Json(json!({
        "success": true,
        "view": doc_to_json(&updated)
    })))
}

async fn delete_view(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, view_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let (_user_oid, ws_oid, ws_type, section) = resolve_section(&state.db, &user, &slug).await?;
    let sec_oid = section.get_object_id("_id").map_err(|_| AppError::internal("Invalid section ID"))?;
    let view_oid = parse_oid(&view_id).ok_or_else(|| AppError::bad_request("Invalid view ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let res = state
        .db
        .col("customviews")
        .delete_one(doc! { "_id": view_oid, "sectionId": sec_oid })
        .await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("View not found"));
    }

    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 5. Dashboard Blocks (/api/custom-sections/{slug}/blocks)
// =========================================================================

async fn resolve_block_scope(
    db: &Db,
    user: &AuthUser,
    slug: &str,
) -> AppResult<(ObjectId, String, Vec<String>, String)> {
    if let Ok((_uid, ws_oid, ws_type, section)) = resolve_section(db, user, slug).await {
        let sec_oid = section
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid section ID"))?;
        let sec_slug = section.get_str("slug").unwrap_or(slug).to_string();
        return Ok((
            ws_oid,
            ws_type,
            vec![sec_oid.to_hex(), sec_slug],
            sec_oid.to_hex(),
        ));
    }
    let _user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal").to_string();
    Ok((ws_oid, ws_type, vec![slug.to_string()], slug.to_string()))
}

async fn list_blocks(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Query(query): Query<BlockListQuery>,
) -> AppResult<Json<Value>> {
    let (ws_oid, _ws_type, section_keys, _primary_key) =
        resolve_block_scope(&state.db, &user, &slug).await?;

    let mut filter = doc! {
        "sectionId": { "$in": section_keys },
        "isDeleted": { "$ne": true },
        "$or": [
            { "workspaceId": ws_oid },
            { "workspaceId": { "$exists": false } }
        ]
    };
    if !query.include_inactive.unwrap_or(false) {
        filter.insert("isActive", true);
    }

    let blocks: Vec<Document> = state
        .db
        .col("dashboardblocks")
        .find(filter)
        .sort(doc! { "order": 1, "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "blocks": docs_to_json(&blocks)
    })))
}

async fn create_block(
    State(state): State<AppState>,
    user: AuthUser,
    Path(slug): Path<String>,
    Json(body): Json<CreateBlockBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    if !VALID_BLOCK_TYPES.contains(&body.block_type.as_str()) {
        return Err(AppError::bad_request("Invalid dashboard block type"));
    }
    let width = body.width.as_deref().unwrap_or("full");
    if !VALID_BLOCK_WIDTHS.contains(&width) {
        return Err(AppError::bad_request("Invalid block width"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let (ws_oid, ws_type, _keys, primary_key) =
        resolve_block_scope(&state.db, &user, &slug).await?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let col = state.db.col("dashboardblocks");
    let count = col
        .count_documents(doc! {
            "sectionId": &primary_key,
            "isDeleted": { "$ne": true }
        })
        .await?;

    let now = now_bson();
    let mut bdoc = doc! {
        "_id": ObjectId::new(),
        "sectionId": primary_key,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "type": &body.block_type,
        "config": body.config.as_ref().map(json_to_bson).unwrap_or_else(|| Bson::Document(Document::new())),
        "order": body.order.unwrap_or(count as i64),
        "width": width,
        "isActive": body.is_active.unwrap_or(true),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(title) = &body.title {
        bdoc.insert("title", title);
    }

    col.insert_one(bdoc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "block": doc_to_json(&bdoc)
        })),
    ))
}

async fn update_block(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, block_id)): Path<(String, String)>,
    Json(body): Json<UpdateBlockBody>,
) -> AppResult<Json<Value>> {
    let (ws_oid, ws_type, section_keys, _primary_key) =
        resolve_block_scope(&state.db, &user, &slug).await?;
    let block_oid = parse_oid(&block_id).ok_or_else(|| AppError::bad_request("Invalid block ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(bt) = &body.block_type {
        if !VALID_BLOCK_TYPES.contains(&bt.as_str()) {
            return Err(AppError::bad_request("Invalid block type"));
        }
        set_doc.insert("type", bt);
    }
    if let Some(title) = &body.title {
        set_doc.insert("title", json_to_bson(title));
    }
    if let Some(cfg) = &body.config {
        set_doc.insert("config", json_to_bson(cfg));
    }
    if let Some(order) = body.order {
        set_doc.insert("order", order);
    }
    if let Some(width) = &body.width {
        if !VALID_BLOCK_WIDTHS.contains(&width.as_str()) {
            return Err(AppError::bad_request("Invalid block width"));
        }
        set_doc.insert("width", width);
    }
    if let Some(active) = body.is_active {
        set_doc.insert("isActive", active);
    }

    let updated = state
        .db
        .col("dashboardblocks")
        .find_one_and_update(
            doc! {
                "_id": block_oid,
                "sectionId": { "$in": section_keys },
                "isDeleted": { "$ne": true }
            },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Dashboard block not found"))?;

    Ok(Json(json!({
        "success": true,
        "block": doc_to_json(&updated)
    })))
}

async fn delete_block(
    State(state): State<AppState>,
    user: AuthUser,
    Path((slug, block_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let (ws_oid, ws_type, section_keys, _primary_key) =
        resolve_block_scope(&state.db, &user, &slug).await?;
    let block_oid = parse_oid(&block_id).ok_or_else(|| AppError::bad_request("Invalid block ID"))?;
    ensure_manage_permission(&state.db, &user, ws_oid, &ws_type).await?;

    let res = state
        .db
        .col("dashboardblocks")
        .delete_one(doc! {
            "_id": block_oid,
            "sectionId": { "$in": section_keys }
        })
        .await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Dashboard block not found"));
    }

    Ok(Json(json!({ "success": true })))
}

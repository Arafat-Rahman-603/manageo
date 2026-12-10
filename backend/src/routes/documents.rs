use axum::extract::{Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::{destroy_cloudinary_asset, upload_bytes_to_cloudinary};
use crate::services::workspace::resolve_active_workspace;
use crate::state::AppState;

const VALID_CATEGORIES: &[&str] = &[
    "General",
    "Finance",
    "Legal",
    "Work",
    "Personal",
    "Medical",
    "Other",
];
const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/documents", get(list_documents).post(create_document))
        .route("/api/documents/upload", post(upload_document))
        .route("/api/documents/{id}", patch(update_document).delete(delete_document))
}

#[derive(Debug, Deserialize, Default)]
struct DocumentQuery {
    category: Option<String>,
    search: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct DeleteDocQuery {
    soft: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDocumentBody {
    title: String,
    category: Option<String>,
    file_url: String,
    public_id: Option<String>,
    resource_type: Option<String>,
    original_filename: Option<String>,
    mime_type: Option<String>,
    #[serde(default)]
    size_bytes: u64,
    expiry_date: Option<String>,
    notes: Option<String>,
    tags: Option<Vec<String>>,
}

fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".to_string();
    }
    let units = ["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < units.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    let rounded = (val * 10.0).round() / 10.0;
    if (rounded.fract()).abs() < f64::EPSILON {
        format!("{} {}", rounded as u64, units[idx])
    } else {
        format!("{rounded} {}", units[idx])
    }
}

fn plan_limits(plan: &str) -> (&'static str, &'static str, u64) {
    match plan.trim().to_lowercase().as_str() {
        "pro" => ("pro", "Professional", 5 * 1024 * 1024 * 1024),
        "enterprise" => ("enterprise", "Enterprise", 50 * 1024 * 1024 * 1024),
        _ => ("free", "Starter", 100 * 1024 * 1024),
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

async fn compute_storage_usage(db: &Db, user_id: &str) -> AppResult<(u64, u64, String, String, u64)> {
    let user_oid = parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_doc = db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?;
    let plan_raw = user_doc
        .as_ref()
        .and_then(|u| u.get_document("subscription").ok())
        .and_then(|s| s.get_str("plan").ok())
        .unwrap_or("free");
    let (plan_type, plan_name, max_bytes) = plan_limits(plan_raw);

    let match_filter = doc! {
        "$and": [
            oid_or_str_doc("userId", user_id),
            { "isDeleted": { "$ne": true } }
        ]
    };

    let agg: Vec<Document> = db
        .col("documents")
        .aggregate(vec![
            doc! { "$match": match_filter },
            doc! { "$group": { "_id": Bson::Null, "totalSize": { "$sum": "$sizeBytes" }, "count": { "$sum": 1 } } },
        ])
        .await?
        .try_collect()
        .await?;

    let (used_bytes, count) = if let Some(first) = agg.first() {
        let sz = first
            .get_i64("totalSize")
            .or_else(|_| first.get_i32("totalSize").map(|v| v as i64))
            .or_else(|_| first.get_f64("totalSize").map(|v| v as i64))
            .unwrap_or(0)
            .max(0) as u64;
        let cnt = first
            .get_i64("count")
            .or_else(|_| first.get_i32("count").map(|v| v as i64))
            .unwrap_or(0)
            .max(0) as u64;
        (sz, cnt)
    } else {
        (0, 0)
    };

    Ok((
        used_bytes,
        max_bytes,
        plan_type.to_string(),
        plan_name.to_string(),
        count,
    ))
}

fn serialize_doc_with_size(doc: &Document) -> Value {
    let mut val = doc_to_json(doc);
    let sz = doc
        .get_i64("sizeBytes")
        .or_else(|_| doc.get_i32("sizeBytes").map(|v| v as i64))
        .unwrap_or(0)
        .max(0) as u64;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("sizeFormatted".to_string(), json!(format_bytes(sz)));
    }
    val
}

async fn list_documents(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<DocumentQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![
        oid_or_str_doc("userId", &user.id),
        doc! { "isDeleted": { "$ne": true } },
    ];

    if let Some(cat) = query.category.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        and_clauses.push(doc! { "category": cat });
    }

    if let Some(search) = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let rx = mongodb::bson::Regex {
            pattern: regex_escape(search),
            options: "i".to_string(),
        };
        and_clauses.push(doc! {
            "$or": [
                { "title": rx.clone() },
                { "originalFilename": rx.clone() },
                { "notes": rx.clone() },
                { "tags": rx }
            ]
        });
    }

    let docs: Vec<Document> = state
        .db
        .col("documents")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let (used_bytes, max_bytes, plan_type, plan_name, total_docs) =
        compute_storage_usage(&state.db, &user.id).await?;
    let percent_used = if max_bytes > 0 {
        (((used_bytes as f64 / max_bytes as f64) * 1000.0).round() / 10.0).min(100.0)
    } else {
        0.0
    };

    let serialized: Vec<Value> = docs.iter().map(serialize_doc_with_size).collect();

    Ok(Json(json!({
        "success": true,
        "documents": serialized,
        "storageUsage": {
            "success": true,
            "usedBytes": used_bytes,
            "maxBytes": max_bytes,
            "usedFormatted": format_bytes(used_bytes),
            "maxFormatted": format_bytes(max_bytes),
            "percentUsed": percent_used,
            "planName": plan_name,
            "planType": plan_type,
            "totalDocuments": total_docs,
        }
    })))
}

async fn create_document(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateDocumentBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() || title.len() > 300 {
        return Err(AppError::bad_request(
            "Document title must be between 1 and 300 characters",
        ));
    }
    if body.file_url.trim().is_empty() {
        return Err(AppError::bad_request("File URL is required"));
    }
    let category = body.category.as_deref().unwrap_or("General");
    if !VALID_CATEGORIES.contains(&category) {
        return Err(AppError::bad_request("Invalid document category"));
    }
    if let Some(notes) = &body.notes {
        if notes.len() > 3000 {
            return Err(AppError::bad_request("Notes cannot exceed 3000 characters"));
        }
    }

    let (used_bytes, max_bytes, _plan_type, _plan_name, _count) =
        compute_storage_usage(&state.db, &user.id).await?;
    if used_bytes + body.size_bytes > max_bytes {
        return Err(AppError::forbidden(format!(
            "Cloud storage limit reached ({}). Upgrade to Professional for 5 GB storage.",
            format_bytes(max_bytes)
        )));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref())
        .await
        .ok();
    let ws_oid = ws.and_then(|w| w.get_object_id("_id").ok());

    let now = now_bson();
    let mut doc_entry = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "title": title,
        "category": category,
        "fileUrl": body.file_url.trim(),
        "resourceType": body.resource_type.as_deref().unwrap_or("auto"),
        "originalFilename": body.original_filename.as_deref().unwrap_or(title),
        "mimeType": body.mime_type.as_deref().unwrap_or("application/octet-stream"),
        "sizeBytes": body.size_bytes as i64,
        "tags": body.tags.unwrap_or_default(),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(woid) = ws_oid {
        doc_entry.insert("workspaceId", woid);
    }
    if let Some(pid) = &body.public_id {
        doc_entry.insert("publicId", pid);
    }
    if let Some(exp) = body.expiry_date.as_deref().and_then(parse_flexible_date) {
        doc_entry.insert("expiryDate", exp);
    }
    if let Some(notes) = &body.notes {
        doc_entry.insert("notes", notes);
    }

    state.db.col("documents").insert_one(doc_entry.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "document": serialize_doc_with_size(&doc_entry)
        })),
    ))
}

async fn upload_document(
    State(state): State<AppState>,
    user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut file_name: Option<String> = None;
    let mut mime_type: Option<String> = None;
    let mut title_override: Option<String> = None;
    let mut category = "General".to_string();
    let mut notes: Option<String> = None;
    let mut expiry_date: Option<String> = None;
    let mut tags: Vec<String> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad_request(format!("Invalid multipart payload: {e}")))?
    {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "file" => {
                file_name = field.file_name().map(|s| s.to_string());
                mime_type = field.content_type().map(|s| s.to_string());
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| AppError::bad_request(format!("Failed reading uploaded file: {e}")))?;
                file_bytes = Some(bytes.to_vec());
            }
            "title" => {
                if let Ok(t) = field.text().await {
                    let trimmed = t.trim().to_string();
                    if !trimmed.is_empty() {
                        title_override = Some(trimmed);
                    }
                }
            }
            "category" => {
                if let Ok(c) = field.text().await {
                    let trimmed = c.trim();
                    if VALID_CATEGORIES.contains(&trimmed) {
                        category = trimmed.to_string();
                    }
                }
            }
            "notes" => {
                if let Ok(n) = field.text().await {
                    let trimmed = n.trim().to_string();
                    if !trimmed.is_empty() {
                        notes = Some(trimmed);
                    }
                }
            }
            "expiryDate" => {
                if let Ok(e) = field.text().await {
                    let trimmed = e.trim().to_string();
                    if !trimmed.is_empty() {
                        expiry_date = Some(trimmed);
                    }
                }
            }
            "tags" => {
                if let Ok(t) = field.text().await {
                    tags = t
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| AppError::bad_request("No file provided"))?;
    let file_size = bytes.len() as u64;
    let orig_name = file_name.unwrap_or_else(|| "document".to_string());
    let title = title_override.unwrap_or_else(|| orig_name.clone());

    let (used_bytes, max_bytes, _plan_type, _plan_name, _count) =
        compute_storage_usage(&state.db, &user.id).await?;
    if used_bytes + file_size > max_bytes {
        let remaining = max_bytes.saturating_sub(used_bytes);
        return Err(AppError::forbidden(format!(
            "Storage quota exceeded. You have {} remaining. Please upgrade for more storage.",
            format_bytes(remaining)
        )));
    }

    let uploaded = upload_bytes_to_cloudinary(
        &state.http,
        &state.config,
        bytes,
        &orig_name,
        "manageo/documents",
        "auto",
        None,
        "authenticated",
    )
    .await?;

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref())
        .await
        .ok();
    let ws_oid = ws.and_then(|w| w.get_object_id("_id").ok());

    let now = now_bson();
    let mut doc_entry = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "workspaceId": ws_oid.map(Bson::ObjectId).unwrap_or(Bson::Null),
        "title": &title,
        "category": &category,
        "fileUrl": &uploaded.url,
        "publicId": &uploaded.public_id,
        "resourceType": &uploaded.resource_type,
        "originalFilename": &orig_name,
        "mimeType": mime_type.as_deref().unwrap_or("application/octet-stream"),
        "sizeBytes": file_size as i64,
        "tags": tags,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(exp) = expiry_date.as_deref().and_then(parse_flexible_date) {
        doc_entry.insert("expiryDate", exp);
    } else {
        doc_entry.insert("expiryDate", Bson::Null);
    }
    if let Some(n) = &notes {
        doc_entry.insert("notes", n);
    }

    state.db.col("documents").insert_one(doc_entry.clone()).await?;

    Ok(Json(json!({
        "success": true,
        "document": serialize_doc_with_size(&doc_entry)
    })))
}

async fn delete_document(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<DeleteDocQuery>,
) -> AppResult<Json<Value>> {
    let doc_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid document ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let filter = doc! {
        "$and": [
            { "_id": doc_oid, "isDeleted": { "$ne": true } },
            oid_or_str_doc("userId", &user.id)
        ]
    };
    let doc_item = state
        .db
        .col("documents")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Document not found"))?;

    if query.soft.unwrap_or(false) {
        let now = now_bson();
        let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
        let batch_id = ObjectId::new().to_hex();
        let title = doc_item.get_str("title").unwrap_or("Document").to_string();
        let mut trash_atts = Vec::new();
        if let Ok(pid) = doc_item.get_str("publicId") {
            if !pid.trim().is_empty() {
                let mut att_doc = doc! {
                    "publicId": pid,
                    "cleanupStatus": "pending"
                };
                if let Ok(url) = doc_item.get_str("fileUrl") {
                    att_doc.insert("url", url);
                }
                if let Ok(rt) = doc_item.get_str("resourceType") {
                    att_doc.insert("resourceType", rt);
                }
                trash_atts.push(Bson::Document(att_doc));
            }
        }

        state
            .db
            .col("documents")
            .update_one(
                doc! { "_id": doc_oid },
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
                "workspaceId": doc_item.get("workspaceId").cloned().unwrap_or(Bson::Null),
                "entityType": "Document",
                "entityId": doc_oid,
                "title": title,
                "module": "Documents",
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

        return Ok(Json(json!({ "success": true })));
    }

    // Direct Cloudinary delete + hard delete from documents
    if let Ok(pid) = doc_item.get_str("publicId") {
        if !pid.trim().is_empty() {
            let rtype = doc_item.get_str("resourceType").ok();
            let _ = destroy_cloudinary_asset(&state.http, &state.config, pid, rtype).await;
        }
    }

    state
        .db
        .col("documents")
        .delete_one(doc! { "_id": doc_oid })
        .await?;

    let _ = state
        .db
        .col("trashitems")
        .delete_many(doc! { "entityType": "Document", "entityId": doc_oid })
        .await;

    Ok(Json(json!({ "success": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDocumentBody {
    title: Option<String>,
    category: Option<String>,
    expiry_date: Option<Value>,
    notes: Option<String>,
    tags: Option<Vec<String>>,
}

async fn update_document(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateDocumentBody>,
) -> AppResult<Json<Value>> {
    let doc_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid document ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let mut set_doc = doc! { "updatedAt": now_bson() };
    if let Some(title) = body.title {
        let trimmed = title.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Title cannot be empty"));
        }
        set_doc.insert("title", trimmed);
    }
    if let Some(category) = body.category {
        if VALID_CATEGORIES.contains(&category.as_str()) {
            set_doc.insert("category", category);
        }
    }
    if let Some(notes) = body.notes {
        set_doc.insert("notes", notes);
    }
    if let Some(tags) = body.tags {
        set_doc.insert("tags", tags);
    }
    if let Some(exp) = body.expiry_date {
        match exp {
            Value::Null => {
                set_doc.insert("expiryDate", Bson::Null);
            }
            Value::String(s) => {
                if let Some(dt) = parse_flexible_date(&s) {
                    set_doc.insert("expiryDate", dt);
                } else {
                    set_doc.insert("expiryDate", Bson::Null);
                }
            }
            _ => {}
        }
    }

    let updated = state
        .db
        .col("documents")
        .find_one_and_update(
            doc! { "_id": doc_oid, "userId": user_oid, "isDeleted": { "$ne": true } },
            doc! { "$set": set_doc },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Document not found"))?;

    Ok(Json(json!({
        "success": true,
        "document": doc_to_json(&updated)
    })))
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

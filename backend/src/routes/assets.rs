use std::collections::{BTreeMap, HashSet};

use axum::extract::{FromRequest, Multipart, Path, Query, State};
use axum::http::header::LOCATION;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use chrono::Utc;
use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{bson_to_json, get_id_string, oid_or_str_doc, oid_or_str_values, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::{
    delete_attachments_list, destroy_cloudinary_asset, generate_signed_asset_url,
    normalize_asset_resource_type, sign_cloudinary_params, upload_bytes_to_cloudinary,
};
use crate::services::workspace::{verify_workspace_access, Role};
use crate::state::AppState;

const MAX_SAMPLE_SIZE: usize = 50;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/assets/{*public_id}", get(serve_asset_redirect))
        .route("/api/cloudinary/upload", post(cloudinary_upload))
        .route("/api/cloudinary/delete", post(cloudinary_delete))
        .route("/api/cloudinary/signed-url", post(cloudinary_signed_url))
        .route(
            "/api/migrate-assets",
            get(migrate_assets_inventory).post(migrate_assets_execute),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetQuery {
    resource_type: Option<String>,
}

async fn serve_asset_redirect(
    State(state): State<AppState>,
    user: AuthUser,
    Path(raw_public_id): Path<String>,
    Query(query): Query<AssetQuery>,
) -> AppResult<Response> {
    let public_id = raw_public_id
        .split('/')
        .map(|seg| {
            urlencoding::decode(seg)
                .map(|s| s.into_owned())
                .unwrap_or_else(|_| seg.to_string())
        })
        .collect::<Vec<_>>()
        .join("/")
        .trim_start_matches('/')
        .to_string();

    if public_id.is_empty() {
        return Err(AppError::bad_request("Missing publicId"));
    }

    let normalized_rt =
        normalize_asset_resource_type(query.resource_type.as_deref(), &public_id);
    let user_id = user.id.clone();
    let user_oid = parse_oid(&user_id);
    let user_vals = oid_or_str_values(&user_id);

    let mut is_authorized = false;

    // 1. Avatars (Readable by any authenticated user)
    if state
        .db
        .col("users")
        .find_one(doc! { "avatarPublicId": &public_id })
        .projection(doc! { "_id": 1 })
        .await?
        .is_some()
    {
        is_authorized = true;
    }

    // 1b. Personal custom ringtones (strictly owner-only)
    if !is_authorized {
        if let Some(uoid) = user_oid {
            if state
                .db
                .col("users")
                .find_one(doc! {
                    "_id": uoid,
                    "preferences.commSettings.customRingtonePublicId": &public_id,
                })
                .projection(doc! { "_id": 1 })
                .await?
                .is_some()
            {
                is_authorized = true;
            }
        }
    }

    // 2. Personal Vault, Finance & Cloud Documents
    if !is_authorized {
        let vault_hit = state
            .db
            .col("vaultitems")
            .find_one(doc! {
                "userId": { "$in": &user_vals },
                "$or": [
                    { "imageId": &public_id },
                    { "attachments.publicId": &public_id },
                ]
            })
            .projection(doc! { "_id": 1 })
            .await?
            .is_some();
        if vault_hit {
            is_authorized = true;
        }
    }

    if !is_authorized {
        let tx_hit = state
            .db
            .col("transactions")
            .find_one(doc! {
                "userId": { "$in": &user_vals },
                "$or": [
                    { "receiptPublicId": &public_id },
                    { "attachments.publicId": &public_id },
                ]
            })
            .projection(doc! { "_id": 1 })
            .await?
            .is_some();
        if tx_hit {
            is_authorized = true;
        }
    }

    if !is_authorized {
        let inv_hit = state
            .db
            .col("invoices")
            .find_one(doc! {
                "userId": { "$in": &user_vals },
                "pdfPublicId": &public_id,
            })
            .projection(doc! { "_id": 1 })
            .await?
            .is_some();
        if inv_hit {
            is_authorized = true;
        }
    }

    if !is_authorized {
        let doc_hit = state
            .db
            .col("documents")
            .find_one(doc! {
                "userId": { "$in": &user_vals },
                "publicId": &public_id,
            })
            .projection(doc! { "_id": 1 })
            .await?
            .is_some();
        if doc_hit {
            is_authorized = true;
        }
    }

    // 3. Workspace-scoped Models (Tasks, Notes, Ideas)
    if !is_authorized {
        for col_name in ["tasks", "notes", "ideas"] {
            if let Some(rec) = state
                .db
                .col(col_name)
                .find_one(doc! { "attachments.publicId": &public_id })
                .projection(doc! { "workspaceId": 1, "userId": 1 })
                .await?
            {
                if get_id_string(&rec, "userId").as_deref() == Some(user_id.as_str()) {
                    is_authorized = true;
                    break;
                }
                if let Some(ws_id) = get_id_string(&rec, "workspaceId") {
                    if verify_workspace_access(&state.db, &user_id, &ws_id, Role::Viewer, None)
                        .await
                        .is_ok()
                    {
                        is_authorized = true;
                        break;
                    }
                }
            }
        }
    }

    // 4. Custom Records (Check if publicId is within the user's accessible CustomRecords)
    if !is_authorized {
        let mem_docs: Vec<Document> = state
            .db
            .col("workspacememberships")
            .find(oid_or_str_doc("userId", &user_id))
            .projection(doc! { "workspaceId": 1 })
            .await?
            .try_collect()
            .await?;

        let ws_vals: Vec<Bson> = mem_docs
            .iter()
            .filter_map(|m| m.get("workspaceId").cloned())
            .collect();

        if !ws_vals.is_empty() {
            let custom_records: Vec<Document> = state
                .db
                .col("customrecords")
                .find(doc! { "workspaceId": { "$in": ws_vals } })
                .projection(doc! { "data": 1 })
                .await?
                .try_collect()
                .await?;
            for cr in custom_records {
                if let Some(data_bson) = cr.get("data") {
                    let serialized = bson_to_json(data_bson).to_string();
                    if serialized.contains(&public_id) {
                        is_authorized = true;
                        break;
                    }
                }
            }
        }
    }

    // 4b. Support ticket attachments (owner or support/admin staff)
    if !is_authorized {
        let ticket_col = state.db.col("supporttickets");
        if ticket_col
            .find_one(doc! {
                "messages.attachments.publicId": &public_id,
                "userId": { "$in": &user_vals },
            })
            .projection(doc! { "_id": 1 })
            .await?
            .is_some()
        {
            is_authorized = true;
        } else {
            let is_staff = if let Some(uoid) = user_oid {
                state
                    .db
                    .col("users")
                    .find_one(doc! { "_id": uoid })
                    .projection(doc! { "isPlatformAdmin": 1, "isSupportTeam": 1 })
                    .await?
                    .map(|u| {
                        u.get_bool("isPlatformAdmin").unwrap_or(false)
                            || u.get_bool("isSupportTeam").unwrap_or(false)
                    })
                    .unwrap_or(false)
            } else {
                user.is_platform_admin || user.is_support_team
            };
            if is_staff
                && ticket_col
                    .find_one(doc! { "messages.attachments.publicId": &public_id })
                    .projection(doc! { "_id": 1 })
                    .await?
                    .is_some()
            {
                is_authorized = true;
            }
        }
    }

    // 4c. Chat message attachments (scoped strictly to conversation participants)
    if !is_authorized {
        if let Some(chat_msg) = state
            .db
            .col("chatmessages")
            .find_one(doc! {
                "attachments.publicId": &public_id,
                "isDeleted": { "$ne": true },
            })
            .projection(doc! { "conversationId": 1 })
            .await?
        {
            if let Ok(conv_oid) = chat_msg.get_object_id("conversationId") {
                let is_member = state
                    .db
                    .col("chatconversations")
                    .find_one(doc! {
                        "_id": conv_oid,
                        "participants.userId": { "$in": &user_vals },
                    })
                    .projection(doc! { "_id": 1 })
                    .await?
                    .is_some();
                if is_member {
                    is_authorized = true;
                } else {
                    return Err(AppError::forbidden(
                        "Forbidden: You do not have permission to access this asset.",
                    ));
                }
            }
        }
    }

    // 5. Authenticated access for active drafts / uploads in allowed folders
    if !is_authorized {
        let allowed_draft_folders = [
            "manageo/notes",
            "manageo/tasks",
            "manageo/ideas",
            "manageo/general",
            "manageo/avatars",
            "manageo/support",
            "manageo/custom",
            "manageo/transactions",
            "manageo/money",
            "manageo/chat",
        ];
        if allowed_draft_folders
            .iter()
            .any(|folder| public_id.starts_with(folder))
        {
            is_authorized = true;
        }
    }

    if !is_authorized {
        return Err(AppError::forbidden(
            "Forbidden: You do not have permission to access this asset.",
        ));
    }

    let signed_url = generate_signed_asset_url(
        &state.config,
        &public_id,
        Some(&normalized_rt),
        "authenticated",
    );

    Ok((StatusCode::FOUND, [(LOCATION, signed_url)], ()).into_response())
}

async fn cloudinary_upload(
    State(state): State<AppState>,
    _user: AuthUser,
    req: axum::extract::Request,
) -> AppResult<Json<Value>> {
    let content_type = req
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if content_type.starts_with("multipart/form-data") {
        let mut multipart = Multipart::from_request(req, &state)
            .await
            .map_err(|_| AppError::bad_request("Invalid multipart form data"))?;

        let mut file_bytes: Option<Vec<u8>> = None;
        let mut file_name = "upload".to_string();
        let mut folder = "manageo/general".to_string();
        let mut resource_type = "auto".to_string();

        while let Some(field) = multipart
            .next_field()
            .await
            .map_err(|_| AppError::bad_request("Invalid multipart field"))?
        {
            let name = field.name().unwrap_or("").to_string();
            match name.as_str() {
                "file" => {
                    if let Some(fnm) = field.file_name() {
                        file_name = fnm.to_string();
                    }
                    let bytes = field
                        .bytes()
                        .await
                        .map_err(|_| AppError::bad_request("Failed to read file bytes"))?;
                    file_bytes = Some(bytes.to_vec());
                }
                "folder" => {
                    if let Ok(txt) = field.text().await {
                        if !txt.trim().is_empty() {
                            folder = txt.trim().to_string();
                        }
                    }
                }
                "resourceType" => {
                    if let Ok(txt) = field.text().await {
                        if !txt.trim().is_empty() {
                            resource_type = txt.trim().to_string();
                        }
                    }
                }
                _ => {}
            }
        }

        let bytes = file_bytes.ok_or_else(|| AppError::bad_request("No file provided"))?;
        let uploaded = upload_bytes_to_cloudinary(
            &state.http,
            &state.config,
            bytes,
            &file_name,
            &folder,
            &resource_type,
            None,
            "authenticated",
        )
        .await?;

        return Ok(Json(json!({
            "success": true,
            "url": uploaded.url,
            "publicId": uploaded.public_id,
            "resourceType": uploaded.resource_type,
            "originalFilename": uploaded.original_filename.unwrap_or(file_name),
        })));
    }

    // JSON base64 upload fallback
    let Json(body) = Json::<Value>::from_request(req, &state)
        .await
        .map_err(|_| AppError::bad_request("Invalid upload payload"))?;

    let raw_b64 = body
        .get("base64Image")
        .or_else(|| body.get("file"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::bad_request("Missing file or base64Image"))?;

    let stripped = if let Some(idx) = raw_b64.find(";base64,") {
        &raw_b64[idx + ";base64,".len()..]
    } else {
        raw_b64
    };
    let bytes = BASE64_STD
        .decode(stripped.trim())
        .map_err(|_| AppError::bad_request("Invalid base64 payload"))?;

    let folder = body
        .get("folder")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("manageo/general");
    let resource_type = body
        .get("resourceType")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("image");
    let filename = body
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or("upload.png");

    let uploaded = upload_bytes_to_cloudinary(
        &state.http,
        &state.config,
        bytes,
        filename,
        folder,
        resource_type,
        None,
        "authenticated",
    )
    .await?;

    Ok(Json(json!({
        "success": true,
        "url": uploaded.url,
        "publicId": uploaded.public_id,
        "resourceType": uploaded.resource_type,
        "originalFilename": uploaded.original_filename,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteAttachmentItem {
    public_id: String,
    resource_type: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudinaryDeleteBody {
    public_id: Option<String>,
    resource_type: Option<String>,
    attachments: Option<Vec<DeleteAttachmentItem>>,
}

async fn cloudinary_delete(
    State(state): State<AppState>,
    _user: AuthUser,
    Json(body): Json<CloudinaryDeleteBody>,
) -> AppResult<Json<Value>> {
    if let Some(ref pid) = body.public_id {
        if !pid.trim().is_empty() {
            destroy_cloudinary_asset(
                &state.http,
                &state.config,
                pid.trim(),
                body.resource_type.as_deref(),
            )
            .await?;
        }
    }

    if let Some(ref atts) = body.attachments {
        let refs: Vec<(&str, Option<&str>)> = atts
            .iter()
            .filter(|a| !a.public_id.trim().is_empty())
            .map(|a| (a.public_id.trim(), a.resource_type.as_deref()))
            .collect();
        if !refs.is_empty() {
            delete_attachments_list(&state.http, &state.config, &refs).await;
        }
    }

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedUrlBody {
    public_id: String,
    resource_type: Option<String>,
    delivery_type: Option<String>,
}

async fn cloudinary_signed_url(
    State(state): State<AppState>,
    _user: AuthUser,
    Json(body): Json<SignedUrlBody>,
) -> AppResult<Json<Value>> {
    let public_id = body.public_id.trim();
    if public_id.is_empty() {
        return Err(AppError::bad_request("publicId is required"));
    }
    let rt = normalize_asset_resource_type(body.resource_type.as_deref(), public_id);
    let delivery_type = body.delivery_type.as_deref().unwrap_or("authenticated");
    let url = generate_signed_asset_url(&state.config, public_id, Some(&rt), delivery_type);

    Ok(Json(json!({ "success": true, "url": url })))
}

async fn require_platform_admin(db: &Db, user_id: &str) -> AppResult<()> {
    let oid = parse_oid(user_id).ok_or_else(|| AppError::forbidden("Forbidden"))?;
    let user = db
        .col("users")
        .find_one(doc! { "_id": oid })
        .projection(doc! { "isPlatformAdmin": 1 })
        .await?;
    let is_admin = user
        .and_then(|u| u.get_bool("isPlatformAdmin").ok())
        .unwrap_or(false);
    if !is_admin {
        return Err(AppError::forbidden(
            "Forbidden: Platform Admin authorization required.",
        ));
    }
    Ok(())
}

async fn get_all_public_ids(db: &Db) -> AppResult<Vec<String>> {
    let mut public_ids = HashSet::new();
    let collections = [
        "tasks",
        "notes",
        "ideas",
        "customrecords",
        "vaultitems",
        "transactions",
        "users",
        "invoices",
    ];

    for col_name in collections {
        let filter = if col_name == "customrecords" {
            doc! {}
        } else {
            doc! {
                "$or": [
                    { "attachments.0": { "$exists": true } },
                    { "receiptPublicId": { "$exists": true } },
                    { "avatarPublicId": { "$exists": true } },
                    { "imageId": { "$exists": true } },
                    { "pdfPublicId": { "$exists": true } },
                ]
            }
        };
        let docs: Vec<Document> = db.col(col_name).find(filter).await?.try_collect().await?;
        for rec in docs {
            if let Ok(atts) = rec.get_array("attachments") {
                for a in atts {
                    if let Some(pid) = a.as_document().and_then(|d| d.get_str("publicId").ok()) {
                        if !pid.trim().is_empty() {
                            public_ids.insert(pid.to_string());
                        }
                    }
                }
            }
            for field in ["receiptPublicId", "avatarPublicId", "imageId", "pdfPublicId"] {
                if let Ok(val) = rec.get_str(field) {
                    if !val.trim().is_empty() {
                        public_ids.insert(val.to_string());
                    }
                }
            }
            if col_name == "customrecords" {
                if let Ok(data_doc) = rec.get_document("data") {
                    for (_, v) in data_doc.iter() {
                        if let Some(arr) = v.as_array() {
                            for item in arr {
                                if let Some(pid) =
                                    item.as_document().and_then(|d| d.get_str("publicId").ok())
                                {
                                    if !pid.trim().is_empty() {
                                        public_ids.insert(pid.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(public_ids.into_iter().collect())
}

fn verify_staging_environment(cloud_name: &str) -> Result<(), String> {
    let cloud = cloud_name.trim();
    if cloud.is_empty() {
        return Err("Environment validation failed: CLOUDINARY_CLOUD_NAME is not configured.".into());
    }
    let explicit_approved = std::env::var("APPROVED_STAGING_CLOUD_NAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("STAGING_CLOUDINARY_CLOUD_NAME")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_default();
    let approved_name = if explicit_approved.is_empty() {
        "manageo-staging"
    } else {
        explicit_approved.trim()
    };

    let lower = cloud.to_lowercase();
    if lower == "demo"
        || lower.contains("prod")
        || lower == "manageo-production"
        || lower == "exgn3nrd"
    {
        return Err(format!(
            "Environment validation failed: Cloudinary environment \"{cloud}\" is classified as production/live and is strictly prohibited for staging migration. Migration can only target the approved staging environment."
        ));
    }

    let is_approved = if !explicit_approved.is_empty() {
        lower == explicit_approved.trim().to_lowercase()
    } else {
        lower == "manageo-staging" || lower.contains("staging")
    };

    if !is_approved {
        return Err(format!(
            "Environment validation failed: Configured Cloudinary environment \"{cloud}\" does not match approved staging target (\"{approved_name}\")."
        ));
    }

    Ok(())
}

async fn inspect_cloudinary_asset(
    state: &AppState,
    public_id: &str,
) -> Result<(&'static str, &'static str), String> {
    let cloud = &state.config.cloudinary_cloud_name;
    let key = &state.config.cloudinary_api_key;
    let secret = &state.config.cloudinary_api_secret;
    let encoded_pid = public_id
        .split('/')
        .map(|s| urlencoding::encode(s).into_owned())
        .collect::<Vec<_>>()
        .join("/");

    let mut not_found_count = 0usize;
    for delivery_type in ["authenticated", "upload"] {
        for rt in ["image", "video", "raw"] {
            let url = format!(
                "https://api.cloudinary.com/v1_1/{cloud}/resources/{rt}/{delivery_type}/{encoded_pid}"
            );
            let res = state
                .http
                .get(&url)
                .basic_auth(key, Some(secret))
                .send()
                .await
                .map_err(|e| format!("[NETWORK_ERROR] {e}"))?;

            let status = res.status().as_u16();
            if status == 404 {
                not_found_count += 1;
                continue;
            }
            if status == 401 || status == 403 {
                return Err(format!("[AUTH_ERROR] Cloudinary auth failed ({status})"));
            }
            if status == 420 || status == 429 {
                return Err(format!("[RATE_LIMIT] Cloudinary rate limit ({status})"));
            }
            if res.status().is_success() {
                let body: Value = res.json().await.unwrap_or(Value::Null);
                let actual_type = body.get("type").and_then(|v| v.as_str()).unwrap_or(delivery_type);
                if actual_type == "authenticated" {
                    return Ok(("already_secured", rt));
                }
                return Ok(("needs_migration", rt));
            }
            let err_txt = res.text().await.unwrap_or_default();
            return Err(format!("[API_ERROR] Cloudinary returned {status}: {err_txt}"));
        }
    }

    if not_found_count == 6 {
        return Ok(("not_found", "image"));
    }
    Err(format!(
        "[API_ERROR] Inconclusive inspection for asset {public_id}"
    ))
}

async fn rename_cloudinary_to_authenticated(
    state: &AppState,
    public_id: &str,
    resource_type: &str,
) -> Result<(), String> {
    let timestamp = Utc::now().timestamp().to_string();
    let mut params = BTreeMap::new();
    params.insert("from_public_id".into(), public_id.into());
    params.insert("invalidate".into(), "true".into());
    params.insert("overwrite".into(), "true".into());
    params.insert("timestamp".into(), timestamp.clone());
    params.insert("to_public_id".into(), public_id.into());
    params.insert("to_type".into(), "authenticated".into());
    params.insert("type".into(), "upload".into());

    let signature = sign_cloudinary_params(&params, &state.config.cloudinary_api_secret);
    let url = format!(
        "https://api.cloudinary.com/v1_1/{}/{resource_type}/rename",
        state.config.cloudinary_cloud_name
    );

    let res = state
        .http
        .post(&url)
        .form(&[
            ("from_public_id", public_id),
            ("to_public_id", public_id),
            ("type", "upload"),
            ("to_type", "authenticated"),
            ("invalidate", "true"),
            ("overwrite", "true"),
            ("timestamp", timestamp.as_str()),
            ("api_key", state.config.cloudinary_api_key.as_str()),
            ("signature", signature.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("[NETWORK_ERROR] {e}"))?;

    if !res.status().is_success() {
        let status = res.status().as_u16();
        let err_txt = res.text().await.unwrap_or_default();
        return Err(format!("[API_ERROR] Rename failed ({status}): {err_txt}"));
    }
    Ok(())
}

async fn migrate_assets_inventory(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    require_platform_admin(&state.db, &user.id).await?;
    let public_ids = get_all_public_ids(&state.db).await?;
    let total = public_ids.len();

    Ok(Json(json!({
        "success": true,
        "readOnly": true,
        "dryRun": true,
        "totalDbAssets": total,
        "publicIds": public_ids,
        "message": format!("Database inventory scan completed. Found {total} unique asset references across all models."),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MigrateBody {
    mode: Option<String>,
    public_ids: Option<Vec<Value>>,
    dry_run: Option<bool>,
    confirm_mutation: Option<bool>,
    confirm_all: Option<bool>,
}

async fn migrate_assets_execute(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<MigrateBody>,
) -> AppResult<Response> {
    require_platform_admin(&state.db, &user.id).await?;

    if let Err(err_msg) = verify_staging_environment(&state.config.cloudinary_cloud_name) {
        return Err(AppError::forbidden(err_msg));
    }

    let mode = body.mode.as_deref().unwrap_or("");
    if mode != "sample" && mode != "all" {
        return Err(AppError::bad_request(
            "Explicit mode required. Specify mode: 'sample' with a bounded allowlist of publicIds, or mode: 'all' with confirmAll: true. Migration will never silently fall back to migrating all assets.",
        ));
    }

    let all_db_ids = get_all_public_ids(&state.db).await?;
    let db_set: HashSet<String> = all_db_ids.iter().cloned().collect();

    let ids_to_migrate: Vec<String> = if mode == "sample" {
        let raw_list = body.public_ids.ok_or_else(|| {
            AppError::bad_request("Sample mode requires a non-empty array of publicIds.")
        })?;
        if raw_list.is_empty() {
            return Err(AppError::bad_request(
                "Sample mode requires a non-empty array of publicIds.",
            ));
        }
        if raw_list.len() > MAX_SAMPLE_SIZE {
            return Err(AppError::bad_request(format!(
                "Sample size exceeds bounded limit of {MAX_SAMPLE_SIZE} assets. Received {}.",
                raw_list.len()
            )));
        }

        let mut sample_list = Vec::with_capacity(raw_list.len());
        for item in &raw_list {
            let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
                return Err(AppError::bad_request(
                    "All publicIds in sample allowlist must be non-empty strings.",
                ));
            };
            sample_list.push(s.to_string());
        }

        let invalid_ids: Vec<String> = sample_list
            .iter()
            .filter(|id| !db_set.contains(*id))
            .cloned()
            .collect();
        if !invalid_ids.is_empty() {
            return Ok((
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "success": false,
                    "error": "Some sample IDs do not exist in the database inventory.",
                    "invalidIds": invalid_ids,
                })),
            )
                .into_response());
        }

        let mut seen = HashSet::new();
        sample_list
            .into_iter()
            .filter(|id| seen.insert(id.clone()))
            .collect()
    } else {
        if body.confirm_all != Some(true) {
            return Err(AppError::bad_request(
                "Full migration requires explicit confirmAll: true. Never silently migrating all assets.",
            ));
        }
        all_db_ids
    };

    let is_dry_run = body.dry_run != Some(false);
    if !is_dry_run && body.confirm_mutation != Some(true) {
        return Err(AppError::bad_request(
            "Explicit mutation intent required. When dryRun: false, confirmMutation: true must be provided.",
        ));
    }

    let mut results = Vec::new();
    let mut total_migrated = 0usize;
    let mut total_already_secured = 0usize;
    let mut total_would_migrate = 0usize;
    let mut total_failed = 0usize;

    results.push(format!(
        "Processing {} asset(s) in mode: '{mode}' (dryRun: {is_dry_run}).",
        ids_to_migrate.len()
    ));

    for public_id in &ids_to_migrate {
        match inspect_cloudinary_asset(&state, public_id).await {
            Err(err_msg) => {
                results.push(format!("Error on {public_id}: {err_msg}"));
                total_failed += 1;
            }
            Ok(("not_found", _)) => {
                results.push(format!("Not found on Cloudinary: {public_id}"));
                total_failed += 1;
            }
            Ok(("already_secured", rt)) => {
                results.push(format!(
                    "Already secured: {public_id} (type: authenticated, resource_type: {rt})"
                ));
                total_already_secured += 1;
            }
            Ok(("needs_migration", rt)) => {
                if is_dry_run {
                    results.push(format!(
                        "[DRY RUN] Would migrate: {public_id} (resource_type: {rt})"
                    ));
                    total_would_migrate += 1;
                } else {
                    match rename_cloudinary_to_authenticated(&state, public_id, rt).await {
                        Ok(()) => {
                            results.push(format!(
                                "Migrated: {public_id} (resource_type: {rt})"
                            ));
                            total_migrated += 1;
                        }
                        Err(err_msg) => {
                            results.push(format!(
                                "Migration failed for {public_id}: {err_msg}"
                            ));
                            total_failed += 1;
                        }
                    }
                }
            }
            Ok(_) => {
                total_failed += 1;
            }
        }
    }

    let mut resp = serde_json::Map::new();
    resp.insert("success".into(), json!(total_failed == 0));
    resp.insert("mode".into(), json!(mode));
    resp.insert("dryRun".into(), json!(is_dry_run));
    resp.insert("totalRequested".into(), json!(ids_to_migrate.len()));
    resp.insert("totalMigrated".into(), json!(total_migrated));
    resp.insert("totalAlreadySecured".into(), json!(total_already_secured));
    if is_dry_run {
        resp.insert("totalWouldMigrate".into(), json!(total_would_migrate));
    }
    resp.insert("totalFailed".into(), json!(total_failed));
    resp.insert("results".into(), json!(results));

    Ok((StatusCode::OK, Json(Value::Object(resp))).into_response())
}

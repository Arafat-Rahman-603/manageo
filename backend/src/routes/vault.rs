use std::collections::HashSet;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use futures::TryStreamExt;
use mongodb::bson::oid::ObjectId;
use mongodb::bson::{doc, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{
    doc_to_json, doc_to_json_map, now_bson, oid_or_str_doc, parse_oid,
};
use crate::crypto::{derive_vault_key, hash_password, vault_encrypt_plaintext, verify_password};
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::delete_attachments_list;
use crate::services::email::send_email;
use crate::state::AppState;

/// Builds the Axum router for the strictly userId-scoped Encrypted Vault domain.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/vault/status", get(get_vault_status))
        .route("/api/vault/setup", post(setup_vault))
        .route("/api/vault/unlock", post(unlock_vault))
        .route("/api/vault/settings", patch(update_vault_settings))
        .route("/api/vault/items", get(list_vault_items).post(create_vault_item))
        .route(
            "/api/vault/items/{id}",
            patch(update_vault_item).delete(delete_vault_item),
        )
        .route("/api/vault/reset-otp/send", post(send_vault_reset_otp))
        .route("/api/vault/reset-otp/verify", post(verify_vault_reset_otp))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn user_active_filter(user_id: &str) -> Document {
    let mut filter = oid_or_str_doc("userId", user_id);
    filter.insert("isDeleted", doc! { "$ne": true });
    filter
}

fn user_id_bson(user_id: &str) -> AppResult<Bson> {
    parse_oid(user_id)
        .map(Bson::ObjectId)
        .ok_or_else(|| AppError::unauthorized("Invalid user ID"))
}

fn require_oid(id: &str, label: &str) -> AppResult<ObjectId> {
    parse_oid(id).ok_or_else(|| AppError::bad_request(format!("Invalid {label} ID")))
}

async fn find_user_doc(state: &AppState, user_id: &str) -> AppResult<Document> {
    let oid = parse_oid(user_id).ok_or_else(|| AppError::unauthorized("Invalid user ID"))?;
    state
        .db
        .col("users")
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))
}

fn get_vault_settings_doc(user_doc: &Document) -> Option<&Document> {
    user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("vaultSettings").ok())
}

fn doc_i32(doc: &Document, field: &str, default_val: i32) -> i32 {
    doc.get_i32(field)
        .or_else(|_| doc.get_i64(field).map(|v| v as i32))
        .unwrap_or(default_val)
}

fn get_locked_until(vs: &Document) -> Option<DateTime<Utc>> {
    match vs.get("lockedUntil") {
        Some(Bson::DateTime(dt)) => DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()),
        _ => None,
    }
}

fn sanitize_vault_settings(user_doc: &Document) -> (Value, bool, bool, i64) {
    let vs_opt = get_vault_settings_doc(user_doc);
    let mut map: Map<String, Value> = vs_opt.map(doc_to_json_map).unwrap_or_default();

    let has_hash = map
        .get("vaultPasswordHash")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    map.remove("vaultPasswordHash");

    let is_init = map
        .get("isInitialized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || has_hash;
    map.insert("isInitialized".to_string(), Value::Bool(is_init));
    map.entry("maxFailedAttempts".to_string())
        .or_insert_with(|| json!(3));
    map.entry("lockoutDurationSeconds".to_string())
        .or_insert_with(|| json!(30));
    map.entry("selfDestructAttempts".to_string())
        .or_insert_with(|| json!(0));
    map.entry("failedAttempts".to_string())
        .or_insert_with(|| json!(0));

    let mut is_lockout_active = false;
    let mut remaining_secs: i64 = 0;
    if let Some(vs) = vs_opt {
        if let Some(locked_until) = get_locked_until(vs) {
            let now = Utc::now();
            if locked_until > now {
                is_lockout_active = true;
                remaining_secs = ((locked_until - now).num_milliseconds() + 999) / 1000;
            }
        }
    }

    (
        Value::Object(map),
        is_init,
        is_lockout_active,
        remaining_secs.max(0),
    )
}

fn sanitize_vault_item(doc: &Document) -> Value {
    let mut val = doc_to_json(doc);
    if let Some(obj) = val.as_object_mut() {
        obj.remove("customPasswordHash");
    }
    val
}

/// Verifies password against custom item hash (if provided), global vault hash,
/// or user account password fallback, enforcing failed attempt lockout.
async fn verify_vault_or_account_password(
    state: &AppState,
    user_doc: &Document,
    candidate_password: &str,
    custom_hash: Option<&str>,
) -> AppResult<()> {
    let user_oid = user_doc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid user document"))?;
    let vs_opt = get_vault_settings_doc(user_doc);

    if let Some(vs) = vs_opt {
        if let Some(locked_until) = get_locked_until(vs) {
            let now = Utc::now();
            if locked_until > now {
                let remaining = (((locked_until - now).num_milliseconds() + 999) / 1000).max(1);
                return Err(AppError::too_many(format!(
                    "Vault locked. Please wait {remaining}s."
                )));
            }
        }
    }

    let vault_hash = vs_opt
        .and_then(|vs| vs.get_str("vaultPasswordHash").ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let account_hash = user_doc
        .get_str("passwordHash")
        .ok()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (target_hash, mismatch_label) = if let Some(ch) = custom_hash.filter(|s| !s.trim().is_empty()) {
        (ch, "Incorrect custom password")
    } else if let Some(vh) = vault_hash {
        (vh, "Incorrect vault password")
    } else if let Some(ah) = account_hash {
        (ah, "Incorrect account password")
    } else {
        return Err(AppError::bad_request("Vault password is not configured."));
    };

    if verify_password(candidate_password, target_hash) {
        let had_failed = vs_opt.map(|vs| doc_i32(vs, "failedAttempts", 0) > 0).unwrap_or(false);
        let had_lock = vs_opt.and_then(get_locked_until).is_some();
        if had_failed || had_lock {
            state
                .db
                .col("users")
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.vaultSettings.failedAttempts": 0i32,
                            "preferences.vaultSettings.lockedUntil": Bson::Null,
                        }
                    },
                )
                .await?;
        }
        return Ok(());
    }

    let cur_failed = vs_opt.map(|vs| doc_i32(vs, "failedAttempts", 0)).unwrap_or(0) + 1;
    let max_attempts = vs_opt
        .map(|vs| doc_i32(vs, "maxFailedAttempts", 3))
        .unwrap_or(3)
        .max(1);
    let lockout_secs = vs_opt
        .map(|vs| doc_i32(vs, "lockoutDurationSeconds", 30))
        .unwrap_or(30)
        .max(5);

    if cur_failed >= max_attempts {
        let locked_until = Utc::now() + ChronoDuration::seconds(lockout_secs as i64);
        state
            .db
            .col("users")
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$set": {
                        "preferences.vaultSettings.failedAttempts": 0i32,
                        "preferences.vaultSettings.lockedUntil": BsonDateTime::from_millis(locked_until.timestamp_millis()),
                    }
                },
            )
            .await?;
        return Err(AppError::too_many(format!(
            "Too many failed attempts. Vault locked for {lockout_secs} seconds."
        )));
    }

    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": user_oid },
            doc! { "$set": { "preferences.vaultSettings.failedAttempts": cur_failed } },
        )
        .await?;

    Err(AppError::unauthorized(format!(
        "{mismatch_label}. {} attempts remaining.",
        max_attempts - cur_failed
    )))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInput {
    url: String,
    public_id: String,
    resource_type: Option<String>,
    original_filename: Option<String>,
}

fn attachments_to_bson(atts: &[AttachmentInput]) -> Bson {
    let arr: Vec<Bson> = atts
        .iter()
        .map(|a| {
            let mut d = doc! {
                "url": &a.url,
                "publicId": &a.public_id,
            };
            if let Some(rt) = &a.resource_type {
                d.insert("resourceType", rt);
            }
            if let Some(name) = &a.original_filename {
                d.insert("originalFilename", name);
            }
            Bson::Document(d)
        })
        .collect();
    Bson::Array(arr)
}

fn extract_vault_assets(doc: &Document) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    if let Ok(arr) = doc.get_array("attachments") {
        for b in arr {
            if let Some(d) = b.as_document() {
                let pid = d.get_str("publicId").unwrap_or("").trim().to_string();
                if !pid.is_empty() {
                    let rt = d.get_str("resourceType").ok().map(|s| s.to_string());
                    out.push((pid, rt));
                }
            }
        }
    }
    if let Ok(img_id) = doc.get_str("imageId") {
        let trimmed = img_id.trim();
        if !trimmed.is_empty() {
            out.push((trimmed.to_string(), Some("image".to_string())));
        }
    }
    out
}

async fn cleanup_asset_pairs(state: &AppState, pairs: &[(String, Option<String>)]) {
    if pairs.is_empty() {
        return;
    }
    let refs: Vec<(&str, Option<&str>)> = pairs
        .iter()
        .map(|(pid, rt)| (pid.as_str(), rt.as_deref()))
        .collect();
    delete_attachments_list(&state.http, &state.config, &refs).await;
}

// ---------------------------------------------------------------------------
// 1. VAULT STATUS, SETUP, UNLOCK, SETTINGS
// ---------------------------------------------------------------------------

async fn get_vault_status(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_doc = find_user_doc(&state, &user.id).await?;
    let (vault_settings, is_initialized, is_lockout_active, remaining_secs) =
        sanitize_vault_settings(&user_doc);

    // Note: never return vaultKey here — vaultKey is only returned after
    // explicit password/OTP verification in /unlock or /reset-otp/verify.
    Ok(Json(json!({
        "success": true,
        "isInitialized": is_initialized,
        "isLocked": is_initialized || is_lockout_active,
        "isLockoutActive": is_lockout_active,
        "remainingLockoutSeconds": remaining_secs,
        "vaultSettings": vault_settings,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupVaultBody {
    password: String,
    account_password: Option<String>,
    max_failed_attempts: Option<i32>,
    lockout_duration_seconds: Option<i32>,
    self_destruct_attempts: Option<i32>,
}

async fn setup_vault(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<SetupVaultBody>,
) -> AppResult<Json<Value>> {
    if body.password.len() < 6 {
        return Err(AppError::bad_request(
            "Password must be at least 6 characters.",
        ));
    }

    let user_doc = find_user_doc(&state, &user.id).await?;
    let user_oid = user_doc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid user ID"))?;

    if let Some(vs) = get_vault_settings_doc(&user_doc) {
        let is_init = vs.get_bool("isInitialized").unwrap_or(false);
        let has_hash = vs
            .get_str("vaultPasswordHash")
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if is_init && has_hash {
            return Err(AppError::conflict(
                "Vault password is already initialized. Use Reset Vault Password via OTP to change it.",
            ));
        }
    }

    if let Ok(account_hash) = user_doc.get_str("passwordHash") {
        if !account_hash.trim().is_empty() {
            let acc_pw = body
                .account_password
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Account login password is required to initialize the vault",
                    )
                })?;
            if !verify_password(acc_pw, account_hash) {
                return Err(AppError::unauthorized("Incorrect account login password"));
            }
        }
    }

    let hash = hash_password(&body.password)?;
    let mut set_doc = doc! {
        "preferences.vaultSettings.isInitialized": true,
        "preferences.vaultSettings.vaultPasswordHash": hash,
        "preferences.vaultSettings.failedAttempts": 0i32,
        "preferences.vaultSettings.lockedUntil": Bson::Null,
    };

    if let Some(m) = body.max_failed_attempts {
        if !(1..=20).contains(&m) {
            return Err(AppError::bad_request(
                "maxFailedAttempts must be between 1 and 20",
            ));
        }
        set_doc.insert("preferences.vaultSettings.maxFailedAttempts", m);
    }
    if let Some(l) = body.lockout_duration_seconds {
        if !(5..=86400).contains(&l) {
            return Err(AppError::bad_request(
                "lockoutDurationSeconds must be between 5 and 86400",
            ));
        }
        set_doc.insert("preferences.vaultSettings.lockoutDurationSeconds", l);
    }
    if let Some(sd) = body.self_destruct_attempts {
        if !(0..=20).contains(&sd) {
            return Err(AppError::bad_request(
                "selfDestructAttempts must be between 0 and 20",
            ));
        }
        set_doc.insert("preferences.vaultSettings.selfDestructAttempts", sd);
    }

    state
        .db
        .col("users")
        .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
        .await?;

    Ok(Json(json!({ "success": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnlockVaultBody {
    password: String,
    item_id: Option<String>,
}

async fn unlock_vault(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UnlockVaultBody>,
) -> AppResult<Json<Value>> {
    if body.password.is_empty() {
        return Err(AppError::bad_request("Password is required"));
    }

    let user_doc = find_user_doc(&state, &user.id).await?;

    let mut custom_hash_owned: Option<String> = None;
    if let Some(item_id) = body.item_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let item_oid = require_oid(item_id, "vault item")?;
        let mut filter = user_active_filter(&user.id);
        filter.insert("_id", item_oid);
        let item = state
            .db
            .col("vaultitems")
            .find_one(filter)
            .await?
            .ok_or_else(|| AppError::not_found("Vault item not found"))?;
        if item.get_bool("isCustomPassword").unwrap_or(false) {
            let ch = item
                .get_str("customPasswordHash")
                .ok()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request("Invalid item or not a custom password item")
                })?;
            custom_hash_owned = Some(ch.to_string());
        }
    }

    verify_vault_or_account_password(
        &state,
        &user_doc,
        &body.password,
        custom_hash_owned.as_deref(),
    )
    .await?;

    let vault_key = derive_vault_key(&user.id, &state.config.nextauth_secret)?;
    Ok(Json(json!({
        "success": true,
        "vaultKey": vault_key,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateVaultSettingsBody {
    max_failed_attempts: Option<i32>,
    lockout_duration_seconds: Option<i32>,
    self_destruct_attempts: Option<i32>,
    password: String,
}

async fn update_vault_settings(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UpdateVaultSettingsBody>,
) -> AppResult<Json<Value>> {
    if body.password.is_empty() {
        return Err(AppError::bad_request("Password is required"));
    }
    if let Some(m) = body.max_failed_attempts {
        if !(1..=20).contains(&m) {
            return Err(AppError::bad_request(
                "Max attempts must be between 1 and 20",
            ));
        }
    }
    if let Some(l) = body.lockout_duration_seconds {
        if !(5..=86400).contains(&l) {
            return Err(AppError::bad_request(
                "Lockout duration must be between 5 and 86400 seconds",
            ));
        }
    }
    if let Some(sd) = body.self_destruct_attempts {
        if !(0..=20).contains(&sd) {
            return Err(AppError::bad_request(
                "Self destruct attempts must be between 0 and 20",
            ));
        }
    }

    let user_doc = find_user_doc(&state, &user.id).await?;
    let user_oid = user_doc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid user ID"))?;

    verify_vault_or_account_password(&state, &user_doc, &body.password, None).await?;

    let vs_opt = get_vault_settings_doc(&user_doc);
    let max_failed = body
        .max_failed_attempts
        .unwrap_or_else(|| vs_opt.map(|v| doc_i32(v, "maxFailedAttempts", 3)).unwrap_or(3));
    let lockout_secs = body.lockout_duration_seconds.unwrap_or_else(|| {
        vs_opt
            .map(|v| doc_i32(v, "lockoutDurationSeconds", 30))
            .unwrap_or(30)
    });
    let self_destruct = body.self_destruct_attempts.unwrap_or_else(|| {
        vs_opt
            .map(|v| doc_i32(v, "selfDestructAttempts", 0))
            .unwrap_or(0)
    });

    let updated_user = state
        .db
        .col("users")
        .find_one_and_update(
            doc! { "_id": user_oid },
            doc! {
                "$set": {
                    "preferences.vaultSettings.maxFailedAttempts": max_failed,
                    "preferences.vaultSettings.lockoutDurationSeconds": lockout_secs,
                    "preferences.vaultSettings.selfDestructAttempts": self_destruct,
                    "preferences.vaultSettings.failedAttempts": 0i32,
                    "preferences.vaultSettings.lockedUntil": Bson::Null,
                }
            },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let (vault_settings, _, _, _) = sanitize_vault_settings(&updated_user);
    Ok(Json(json!({
        "success": true,
        "vaultSettings": vault_settings,
    })))
}

// ---------------------------------------------------------------------------
// 2. VAULT ITEMS CRUD
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateVaultItemBody {
    title: String,
    category: Option<String>,
    encrypted_data: Option<String>,
    iv: Option<String>,
    salt: Option<String>,
    plaintext_data: Option<String>,
    is_custom_password: Option<bool>,
    custom_password_plaintext: Option<String>,
    image_url: Option<String>,
    image_id: Option<String>,
    attachments: Option<Vec<AttachmentInput>>,
    notes: Option<String>,
    website: Option<String>,
    icon_emoji: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateVaultItemBody {
    title: Option<String>,
    category: Option<String>,
    encrypted_data: Option<String>,
    iv: Option<String>,
    salt: Option<String>,
    plaintext_data: Option<String>,
    is_custom_password: Option<bool>,
    custom_password_plaintext: Option<String>,
    verification_password: Option<String>,
    image_url: Option<Value>,
    image_id: Option<Value>,
    attachments: Option<Vec<AttachmentInput>>,
    notes: Option<String>,
    website: Option<String>,
    icon_emoji: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteVaultItemBody {
    verification_password: Option<String>,
}

async fn list_vault_items(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let cursor = state
        .db
        .col("vaultitems")
        .find(user_active_filter(&user.id))
        .sort(doc! { "createdAt": -1 })
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    let items: Vec<Value> = docs.iter().map(sanitize_vault_item).collect();

    let user_doc = find_user_doc(&state, &user.id).await?;
    let (vault_settings, _, _, _) = sanitize_vault_settings(&user_doc);

    Ok(Json(json!({
        "success": true,
        "items": items,
        "vaultSettings": vault_settings,
    })))
}

async fn create_vault_item(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateVaultItemBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() || title.len() > 200 {
        return Err(AppError::bad_request(
            "Title is required and cannot exceed 200 characters",
        ));
    }
    let category = body
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Login");
    if category.len() > 60 {
        return Err(AppError::bad_request(
            "Category cannot exceed 60 characters",
        ));
    }
    if let Some(notes) = &body.notes {
        if notes.len() > 500 {
            return Err(AppError::bad_request(
                "Hint / note cannot exceed 500 characters",
            ));
        }
    }
    if let Some(website) = &body.website {
        if website.len() > 500 {
            return Err(AppError::bad_request(
                "Website URL cannot exceed 500 characters",
            ));
        }
    }
    if let Some(emoji) = &body.icon_emoji {
        if emoji.chars().count() > 16 {
            return Err(AppError::bad_request(
                "Icon badge cannot exceed 16 characters",
            ));
        }
    }

    let is_custom = body.is_custom_password.unwrap_or(false);
    let custom_pw_hash = if is_custom {
        if let Some(cpw) = body.custom_password_plaintext.as_deref().filter(|s| !s.is_empty()) {
            Some(hash_password(cpw)?)
        } else {
            None
        }
    } else {
        None
    };

    let (enc_data, iv, salt) = if let Some(pt) = body.plaintext_data.as_deref().filter(|s| !s.is_empty()) {
        vault_encrypt_plaintext(pt, &user.id, &state.config.nextauth_secret)?
    } else {
        let e = body
            .encrypted_data
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                AppError::bad_request("Either plaintextData or encryptedData/iv/salt is required")
            })?;
        let i = body
            .iv
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| AppError::bad_request("iv is required with encryptedData"))?;
        let sa = body
            .salt
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| AppError::bad_request("salt is required with encryptedData"))?;
        (e, i, sa)
    };

    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_id_bson(&user.id)?,
        "title": title,
        "category": category,
        "encryptedData": enc_data,
        "iv": iv,
        "salt": salt,
        "isCustomPassword": is_custom,
        "notes": body.notes.as_deref().unwrap_or(""),
        "website": body.website.as_deref().unwrap_or(""),
        "iconEmoji": body.icon_emoji.as_deref().unwrap_or(""),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(ch) = custom_pw_hash {
        doc.insert("customPasswordHash", ch);
    }
    if let Some(url) = body.image_url.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("imageUrl", url);
    }
    if let Some(img_id) = body.image_id.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("imageId", img_id);
    }
    if let Some(atts) = body.attachments {
        doc.insert("attachments", attachments_to_bson(&atts));
    }

    state.db.col("vaultitems").insert_one(doc.clone()).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "item": sanitize_vault_item(&doc),
        })),
    ))
}

async fn update_vault_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateVaultItemBody>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "vault item")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);

    let old_item = state
        .db
        .col("vaultitems")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Item not found"))?;

    let verif_pw = body
        .verification_password
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request("Password verification is required to save changes")
        })?;

    let user_doc = find_user_doc(&state, &user.id).await?;
    let custom_hash_opt = if old_item.get_bool("isCustomPassword").unwrap_or(false) {
        old_item.get_str("customPasswordHash").ok()
    } else {
        None
    };

    verify_vault_or_account_password(&state, &user_doc, verif_pw, custom_hash_opt).await?;

    let mut set_doc = doc! { "updatedAt": now_bson() };
    let mut unset_doc = Document::new();

    if let Some(raw_title) = body.title {
        let title = raw_title.trim();
        if title.is_empty() || title.len() > 200 {
            return Err(AppError::bad_request(
                "Title must be between 1 and 200 characters",
            ));
        }
        set_doc.insert("title", title);
    }
    if let Some(raw_cat) = body.category {
        let cat = raw_cat.trim();
        if cat.is_empty() || cat.len() > 60 {
            return Err(AppError::bad_request(
                "Category must be between 1 and 60 characters",
            ));
        }
        set_doc.insert("category", cat);
    }
    if let Some(notes) = body.notes {
        if notes.len() > 500 {
            return Err(AppError::bad_request(
                "Hint / note cannot exceed 500 characters",
            ));
        }
        set_doc.insert("notes", notes);
    }
    if let Some(website) = body.website {
        if website.len() > 500 {
            return Err(AppError::bad_request(
                "Website URL cannot exceed 500 characters",
            ));
        }
        set_doc.insert("website", website);
    }
    if let Some(emoji) = body.icon_emoji {
        if emoji.chars().count() > 16 {
            return Err(AppError::bad_request(
                "Icon badge cannot exceed 16 characters",
            ));
        }
        set_doc.insert("iconEmoji", emoji);
    }

    if let Some(pt) = body.plaintext_data.as_deref().filter(|s| !s.is_empty()) {
        let (enc, iv, salt) = vault_encrypt_plaintext(pt, &user.id, &state.config.nextauth_secret)?;
        set_doc.insert("encryptedData", enc);
        set_doc.insert("iv", iv);
        set_doc.insert("salt", salt);
    } else {
        if let Some(enc) = body.encrypted_data {
            set_doc.insert("encryptedData", enc);
        }
        if let Some(iv) = body.iv {
            set_doc.insert("iv", iv);
        }
        if let Some(salt) = body.salt {
            set_doc.insert("salt", salt);
        }
    }

    if let Some(is_custom) = body.is_custom_password {
        set_doc.insert("isCustomPassword", is_custom);
        if !is_custom {
            unset_doc.insert("customPasswordHash", "");
        } else if let Some(cpw) = body.custom_password_plaintext.as_deref().filter(|s| !s.is_empty()) {
            set_doc.insert("customPasswordHash", hash_password(cpw)?);
        }
    } else if old_item.get_bool("isCustomPassword").unwrap_or(false) {
        if let Some(cpw) = body.custom_password_plaintext.as_deref().filter(|s| !s.is_empty()) {
            set_doc.insert("customPasswordHash", hash_password(cpw)?);
        }
    }

    // Track removed Cloudinary assets
    let mut removed_assets: Vec<(String, Option<String>)> = Vec::new();

    if let Some(img_url) = body.image_url {
        if img_url.is_null() || img_url.as_str() == Some("") {
            unset_doc.insert("imageUrl", "");
        } else if let Some(s) = img_url.as_str() {
            set_doc.insert("imageUrl", s);
        }
    }
    if let Some(img_id_val) = body.image_id {
        let next_id = img_id_val.as_str().map(str::trim).filter(|s| !s.is_empty());
        if let Ok(prev_id) = old_item.get_str("imageId") {
            let prev_trimmed = prev_id.trim();
            if !prev_trimmed.is_empty() && next_id != Some(prev_trimmed) {
                removed_assets.push((prev_trimmed.to_string(), Some("image".to_string())));
            }
        }
        if let Some(s) = next_id {
            set_doc.insert("imageId", s);
        } else {
            unset_doc.insert("imageId", "");
        }
    }

    if let Some(new_atts) = body.attachments {
        let new_ids: HashSet<String> = new_atts.iter().map(|a| a.public_id.clone()).collect();
        if let Ok(old_arr) = old_item.get_array("attachments") {
            for b in old_arr {
                if let Some(d) = b.as_document() {
                    let pid = d.get_str("publicId").unwrap_or("").trim().to_string();
                    if !pid.is_empty() && !new_ids.contains(&pid) {
                        let rt = d.get_str("resourceType").ok().map(|s| s.to_string());
                        removed_assets.push((pid, rt));
                    }
                }
            }
        }
        set_doc.insert("attachments", attachments_to_bson(&new_atts));
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }

    let updated = state
        .db
        .col("vaultitems")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Item not found"))?;

    cleanup_asset_pairs(&state, &removed_assets).await;

    Ok(Json(json!({
        "success": true,
        "item": sanitize_vault_item(&updated),
    })))
}

async fn delete_vault_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    body_opt: Option<Json<DeleteVaultItemBody>>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "vault item")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);

    let item = state
        .db
        .col("vaultitems")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Item not found"))?;

    if let Some(Json(body)) = body_opt {
        if let Some(verif_pw) = body.verification_password.as_deref().filter(|s| !s.is_empty()) {
            let user_doc = find_user_doc(&state, &user.id).await?;
            let custom_hash_opt = if item.get_bool("isCustomPassword").unwrap_or(false) {
                item.get_str("customPasswordHash").ok()
            } else {
                None
            };
            verify_vault_or_account_password(&state, &user_doc, verif_pw, custom_hash_opt).await?;
        }
    }

    state.db.col("vaultitems").delete_one(filter).await?;

    let assets = extract_vault_assets(&item);
    cleanup_asset_pairs(&state, &assets).await;

    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// 3. VAULT OTP PASSWORD RESET
// ---------------------------------------------------------------------------

async fn send_vault_reset_otp(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_doc = find_user_doc(&state, &user.id).await?;
    let raw_email = user_doc
        .get_str("email")
        .ok()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::not_found("User email not found"))?;
    let normalized_email = raw_email.to_lowercase();

    let tokens_col = state.db.col("verificationtokens");
    let cooldown_cutoff =
        BsonDateTime::from_millis((Utc::now() - ChronoDuration::seconds(60)).timestamp_millis());
    if tokens_col
        .find_one(doc! {
            "email": &normalized_email,
            "type": "vault_reset",
            "createdAt": { "$gt": cooldown_cutoff },
        })
        .await?
        .is_some()
    {
        return Err(AppError::too_many(
            "Please wait 60 seconds before requesting another verification code.",
        ));
    }

    tokens_col
        .delete_many(doc! {
            "email": &normalized_email,
            "type": "vault_reset",
        })
        .await?;

    let otp_num: u32 = rand::thread_rng().gen_range(100_000..=999_999);
    let otp = otp_num.to_string();
    let now = now_bson();
    let expires =
        BsonDateTime::from_millis((Utc::now() + ChronoDuration::minutes(15)).timestamp_millis());

    tokens_col
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "email": &normalized_email,
            "token": &otp,
            "type": "vault_reset",
            "expires": expires,
            "attempts": 0i32,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let html = format!(
        r#"<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 500px; margin: 0 auto; background: #0b0f19; color: #f1f5f9; padding: 36px; border-radius: 20px; border: 1px solid rgba(56, 189, 248, 0.2);">
  <div style="text-align: center; margin-bottom: 24px;">
    <div style="display: inline-block; color: #38bdf8; font-size: 22px; font-weight: 800; letter-spacing: 2px; text-transform: uppercase;">Manageo</div>
    <div style="color: #94a3b8; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 1px; margin-top: 4px;">Vault Security Services</div>
  </div>
  <h2 style="text-align: center; color: #f8fafc; font-size: 20px; font-weight: 700; margin-bottom: 8px;">Vault Password Reset</h2>
  <p style="text-align: center; color: #94a3b8; font-size: 14px; margin-bottom: 28px; line-height: 1.5;">
    Use the following 6-digit verification code to confirm your identity and reset your vault security credentials.
  </p>
  <div style="background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 14px; padding: 24px; text-align: center; margin-bottom: 28px;">
    <div style="font-size: 38px; font-weight: 800; letter-spacing: 8px; color: #38bdf8; font-family: monospace;">{otp}</div>
    <p style="color: #64748b; font-size: 12px; margin-top: 10px; font-weight: 500;">Valid for 15 minutes</p>
  </div>
  <p style="color: #64748b; font-size: 12px; line-height: 1.5; text-align: center;">
    If you did not request a vault password reset, please log into your Manageo account immediately and verify your security settings.
  </p>
</div>"#
    );

    send_email(
        &state.http,
        &state.config,
        raw_email,
        "Manageo — Vault Security Verification Code",
        &html,
        Some(&format!("Your Manageo Vault reset code is: {otp} (valid for 15 minutes).")),
    )
    .await
    .map_err(|e| {
        tracing::error!("send_vault_reset_otp email failed: {}", e);
        AppError::internal("Failed to deliver OTP to your email. Please try again later.")
    })?;

    Ok(Json(json!({
        "success": true,
        "message": format!("Verification code sent to {raw_email}"),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifyVaultResetOtpBody {
    otp: String,
    account_password: String,
    new_password: Option<String>,
    new_vault_password: Option<String>,
    new_custom_password: Option<String>,
    item_id: Option<String>,
}

async fn verify_vault_reset_otp(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<VerifyVaultResetOtpBody>,
) -> AppResult<Json<Value>> {
    let otp = body.otp.trim();
    if otp.is_empty() {
        return Err(AppError::bad_request("OTP code is required"));
    }

    let target_item_id = body
        .item_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let new_pw = if target_item_id.is_some() {
        body.new_custom_password
            .as_deref()
            .or(body.new_password.as_deref())
            .unwrap_or("")
    } else {
        body.new_vault_password
            .as_deref()
            .or(body.new_password.as_deref())
            .unwrap_or("")
    };

    if new_pw.len() < 6 {
        return Err(AppError::bad_request(
            "New password must be at least 6 characters.",
        ));
    }

    let user_doc = find_user_doc(&state, &user.id).await?;
    let user_oid = user_doc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid user ID"))?;
    let email = user_doc
        .get_str("email")
        .ok()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::not_found("User email not found"))?;
    let account_hash = user_doc
        .get_str("passwordHash")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::bad_request("Website account password not set"))?;

    let tokens_col = state.db.col("verificationtokens");
    let token_doc = tokens_col
        .find_one(doc! {
            "email": &email,
            "type": "vault_reset",
            "expires": { "$gt": now_bson() },
        })
        .await?
        .ok_or_else(|| {
            AppError::bad_request("Invalid or expired OTP code. Please request a new code.")
        })?;

    let stored_token = token_doc.get_str("token").unwrap_or("");
    if stored_token != otp {
        let attempts = doc_i32(&token_doc, "attempts", 0) + 1;
        let tok_oid = token_doc
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid verification token"))?;
        if attempts >= 5 {
            tokens_col.delete_one(doc! { "_id": tok_oid }).await?;
            return Err(AppError::too_many(
                "Too many incorrect OTP attempts. Code has been invalidated.",
            ));
        }
        tokens_col
            .update_one(
                doc! { "_id": tok_oid },
                doc! { "$set": { "attempts": attempts } },
            )
            .await?;
        return Err(AppError::unauthorized(format!(
            "Invalid OTP code. {} attempts remaining.",
            5 - attempts
        )));
    }

    if !verify_password(&body.account_password, account_hash) {
        return Err(AppError::unauthorized("Incorrect website account password"));
    }

    let new_hash = hash_password(new_pw)?;

    if let Some(item_id) = target_item_id {
        let item_oid = require_oid(item_id, "vault item")?;
        let mut item_filter = user_active_filter(&user.id);
        item_filter.insert("_id", item_oid);
        let updated = state
            .db
            .col("vaultitems")
            .find_one_and_update(
                item_filter,
                doc! {
                    "$set": {
                        "isCustomPassword": true,
                        "customPasswordHash": new_hash,
                        "updatedAt": now_bson(),
                    }
                },
            )
            .return_document(ReturnDocument::After)
            .await?;
        if updated.is_none() {
            return Err(AppError::not_found("Vault item not found"));
        }
    } else {
        state
            .db
            .col("users")
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$set": {
                        "preferences.vaultSettings.isInitialized": true,
                        "preferences.vaultSettings.vaultPasswordHash": new_hash,
                        "preferences.vaultSettings.failedAttempts": 0i32,
                        "preferences.vaultSettings.lockedUntil": Bson::Null,
                    }
                },
            )
            .await?;
    }

    tokens_col
        .delete_many(doc! {
            "email": &email,
            "type": "vault_reset",
        })
        .await?;

    let vault_key = derive_vault_key(&user.id, &state.config.nextauth_secret)?;
    Ok(Json(json!({
        "success": true,
        "vaultKey": vault_key,
    })))
}

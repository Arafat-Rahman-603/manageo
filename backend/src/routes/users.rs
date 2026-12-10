
use axum::extract::{Query, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD as BASE64_URL};
use base64::Engine;
use chrono::Utc;
use hmac::{Hmac, Mac};
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::auth::AuthUser;
use crate::bson_helpers::{
    doc_to_json, json_to_bson, now_bson, oid_or_str_doc, parse_oid,
    sanitize_preferences_for_client, sanitize_user_for_client,
};
use crate::crypto::{derive_vault_key, generate_random_hex, hash_password, verify_password};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::navigation::{
    extract_active_ws_cookie, extract_user_modules_map, is_module_enabled,
    resolve_navigation_for_user,
};
use crate::routes::workspaces::get_active_workspace_info_for_user;
use crate::services::cloudinary::destroy_cloudinary_asset;
use crate::services::email::send_email;
use crate::services::realtime_hub::resolve_user_avatar_url;
use crate::state::AppState;

type HmacSha256 = Hmac<Sha256>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/user/profile",
            get(get_profile).put(update_profile).patch(update_profile),
        )
        .route(
            "/api/user/preferences",
            get(get_preferences)
                .post(update_preferences)
                .put(update_preferences)
                .patch(update_preferences),
        )
        .route("/api/user/password", post(change_password))
        .route("/api/user/avatar", post(update_avatar))
        .route("/api/user/language", post(update_language))
        .route("/api/user/delete", delete(delete_account))
        .route(
            "/api/user/biometric",
            get(get_biometric_status)
                .post(post_biometric)
                .delete(delete_biometric),
        )
        .route(
            "/api/user/app-lock",
            get(get_app_lock_status).post(post_app_lock),
        )
        .route(
            "/api/user/section-lock",
            get(get_section_lock_status).post(post_section_lock),
        )
        .route("/api/user/module-check", get(check_module))
        .route("/api/v1/bootstrap", get(bootstrap))
}

const AVATAR_PRESETS: &[&str] = &[
    "dev_coder",
    "designer",
    "astronaut",
    "cyber_fox",
    "neon_cat",
    "friendly_bot",
    "scholar",
    "gamer",
    "aurora",
    "cyber",
    "emerald",
    "sunset",
    "nebula",
    "indigo",
    "minimal",
    "prism",
];

fn is_avatar_preset(val: &str) -> bool {
    let Some(rest) = val.strip_prefix("preset:") else {
        return false;
    };
    AVATAR_PRESETS.contains(&rest)
}

fn is_valid_avatar_url(val: &str) -> bool {
    let lower = val.to_lowercase();
    is_avatar_preset(val)
        || val.starts_with("/api/")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
}

fn mask_email(email: &str) -> String {
    let Some((local, domain)) = email.split_once('@') else {
        return String::new();
    };
    let chars: Vec<char> = local.chars().collect();
    if chars.len() <= 2 {
        let first = chars.first().copied().unwrap_or('*');
        return format!("{first}*@{domain}");
    }
    let stars = "*".repeat(chars.len() - 2);
    format!(
        "{}{}{}@{domain}",
        chars[0],
        stars,
        chars[chars.len() - 1],
    )
}

fn decode_b64_flexible(input: &str) -> Option<Vec<u8>> {
    let trimmed = input.trim();
    if let Ok(b) = BASE64_STD.decode(trimmed) {
        return Some(b);
    }
    if let Ok(b) = BASE64_URL.decode(trimmed.trim_end_matches('=')) {
        return Some(b);
    }
    let normalized = trimmed.replace('-', "+").replace('_', "/");
    let mut padded = normalized;
    while !padded.len().is_multiple_of(4) {
        padded.push('=');
    }
    BASE64_STD.decode(padded).ok()
}

fn sign_auth_grant(user_id: &str, scope: &str, secret: &str, ttl_ms: i64) -> AppResult<String> {
    let exp = Utc::now().timestamp_millis() + ttl_ms;
    let payload = format!("{user_id}:{scope}:{exp}");
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|e| AppError::internal(format!("HMAC error: {e}")))?;
    mac.update(payload.as_bytes());
    let sig_hex = hex::encode(mac.finalize().into_bytes());
    Ok(format!("{}.{sig_hex}", BASE64_URL.encode(payload.as_bytes())))
}

async fn sync_notif_timezone(db: &Db, user_oid: ObjectId, timezone: &str) {
    let now = now_bson();
    let _ = db
        .col("notificationpreferences")
        .update_one(
            doc! { "userId": user_oid },
            doc! {
                "$set": { "timezone": timezone, "updatedAt": now },
                "$setOnInsert": { "userId": user_oid, "createdAt": now }
            },
        )
        .upsert(true)
        .await;
}

// ============================================================================
// Profile & Preferences & Account
// ============================================================================

async fn get_profile(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! {
            "name": 1,
            "email": 1,
            "createdAt": 1,
            "preferences.currency": 1,
            "preferences.timezone": 1,
            "emailVerified": 1,
            "avatarUrl": 1,
            "avatarPublicId": 1,
            "subscription": 1,
            "accountType": 1,
        })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    Ok(Json(json!({
        "success": true,
        "user": doc_to_json(&user),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProfilePayload {
    name: Option<String>,
    currency: Option<String>,
    timezone: Option<String>,
    avatar_url: Option<Value>,
    avatar_public_id: Option<Value>,
    current_password: Option<String>,
    new_password: Option<String>,
}

async fn update_profile(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<UpdateProfilePayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let has_profile_fields = body.name.is_some()
        || body.currency.is_some()
        || body.timezone.is_some()
        || body.avatar_url.is_some()
        || body.avatar_public_id.is_some();

    if has_profile_fields {
        let mut set_doc = Document::new();
        let mut unset_doc = Document::new();

        if let Some(ref name) = body.name {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.len() > 200 {
                return Err(AppError::bad_request(
                    "Name must be between 1 and 200 characters",
                ));
            }
            set_doc.insert("name", trimmed);
        }
        if let Some(ref currency) = body.currency {
            if currency.len() != 3 {
                return Err(AppError::bad_request("Currency must be a 3-letter code"));
            }
            set_doc.insert("preferences.currency", currency);
        }
        if let Some(ref tz) = body.timezone {
            let trimmed = tz.trim();
            if trimmed.is_empty() || trimmed.len() > 100 {
                return Err(AppError::bad_request("Invalid timezone"));
            }
            set_doc.insert("preferences.timezone", trimmed);
            sync_notif_timezone(&state.db, user_oid, trimmed).await;
        }

        let mut is_preset_avatar = false;
        if let Some(ref av_val) = body.avatar_url {
            match av_val {
                Value::Null => {
                    unset_doc.insert("avatarUrl", 1);
                }
                Value::String(s) => {
                    if !s.is_empty() && !is_valid_avatar_url(s) {
                        return Err(AppError::bad_request("Invalid avatar URL or preset"));
                    }
                    if s.is_empty() {
                        unset_doc.insert("avatarUrl", 1);
                    } else {
                        set_doc.insert("avatarUrl", s.as_str());
                        if is_avatar_preset(s) {
                            is_preset_avatar = true;
                            unset_doc.insert("avatarPublicId", 1);
                        }
                    }
                }
                _ => return Err(AppError::bad_request("Invalid avatarUrl type")),
            }
        }
        if let Some(ref pid_val) = body.avatar_public_id {
            match pid_val {
                Value::Null => {
                    unset_doc.insert("avatarPublicId", 1);
                }
                Value::String(s) if !is_preset_avatar => {
                    if s.is_empty() {
                        unset_doc.insert("avatarPublicId", 1);
                    } else {
                        set_doc.insert("avatarPublicId", s.as_str());
                    }
                }
                Value::String(_) => {}
                _ => return Err(AppError::bad_request("Invalid avatarPublicId type")),
            }
        }

        set_doc.insert("updatedAt", now_bson());
        let mut update_doc = doc! { "$set": set_doc };
        if !unset_doc.is_empty() {
            update_doc.insert("$unset", unset_doc);
        }
        users_col
            .update_one(doc! { "_id": user_oid }, update_doc)
            .await?;

        return Ok(Json(json!({
            "success": true,
            "message": "Profile updated",
        })));
    }

    if let Some(ref current_pw) = body.current_password {
        let new_pw = body.new_password.as_deref().unwrap_or("");
        if current_pw.is_empty() || new_pw.len() < 6 {
            return Err(AppError::bad_request(
                "Current password and new password (min 6 chars) are required",
            ));
        }
        let pw_hash = user
            .get_str("passwordHash")
            .ok()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("Current password is incorrect"))?;
        if !verify_password(current_pw, pw_hash) {
            return Err(AppError::bad_request("Current password is incorrect"));
        }
        let new_hash = bcrypt::hash(new_pw, 12)
            .map_err(|e| AppError::internal(format!("Failed to hash password: {e}")))?;
        users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! { "$set": { "passwordHash": new_hash, "updatedAt": now_bson() } },
            )
            .await?;
        return Ok(Json(json!({
            "success": true,
            "message": "Password changed successfully",
        })));
    }

    Err(AppError::bad_request("No valid update fields provided"))
}

async fn get_preferences(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "preferences": 1 })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let prefs_doc = user.get_document("preferences").ok();
    let mut final_tz = prefs_doc
        .and_then(|p| p.get_str("timezone").ok())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    if final_tz.is_none() {
        let np = state
            .db
            .col("notificationpreferences")
            .find_one(doc! { "userId": user_oid })
            .await?;
        final_tz = np
            .and_then(|d| d.get_str("timezone").ok().map(|s| s.to_string()))
            .or_else(|| Some("UTC".to_string()));
    }

    let mut sanitized = sanitize_preferences_for_client(prefs_doc);
    if let Some(obj) = sanitized.as_object_mut() {
        obj.insert(
            "timezone".to_string(),
            json!(final_tz.unwrap_or_else(|| "UTC".to_string())),
        );
    }

    Ok(Json(json!({
        "preferences": sanitized,
    })))
}

async fn update_preferences(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let Some(map) = body.as_object() else {
        return Err(AppError::bad_request("Invalid preferences payload"));
    };

    let protected = [
        "vaultSettings",
        "sectionSecurity",
        "appLockSettings",
        "biometricSettings",
    ];

    let mut set_doc = Document::new();
    let mut tz_changed: Option<String> = None;

    for (key, val) in map {
        let root = key.split('.').next().unwrap_or("");
        if protected.contains(&root) {
            return Err(AppError::forbidden(
                "Protected security settings must be updated via dedicated security actions",
            ));
        }

        match key.as_str() {
            "theme" => {
                let Some(t) = val.as_str() else {
                    return Err(AppError::bad_request("Invalid theme"));
                };
                if !["light", "dark", "system"].contains(&t) {
                    return Err(AppError::bad_request("Invalid theme"));
                }
                set_doc.insert("preferences.theme", t);
            }
            "currency" => {
                let Some(c) = val.as_str().map(|s| s.trim()).filter(|s| !s.is_empty() && s.len() <= 16) else {
                    return Err(AppError::bad_request("Invalid currency"));
                };
                set_doc.insert("preferences.currency", c);
            }
            "timezone" => {
                let Some(tz) = val.as_str().map(|s| s.trim()).filter(|s| !s.is_empty() && s.len() <= 64) else {
                    return Err(AppError::bad_request("Invalid timezone"));
                };
                set_doc.insert("preferences.timezone", tz);
                tz_changed = Some(tz.to_string());
            }
            "modules" => {
                let Some(mods) = val.as_object() else {
                    return Err(AppError::bad_request("Invalid modules map"));
                };
                for (m_key, m_val) in mods {
                    let b = m_val.as_bool().unwrap_or(false);
                    set_doc.insert(format!("preferences.modules.{m_key}"), b);
                }
            }
            other => {
                set_doc.insert(format!("preferences.{other}"), json_to_bson(val));
            }
        }
    }

    let users_col = state.db.col("users");
    if !set_doc.is_empty() {
        set_doc.insert("updatedAt", now_bson());
        let res = users_col
            .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
            .await?;
        if res.matched_count == 0 {
            return Err(AppError::not_found("User not found"));
        }
    }

    if let Some(ref tz) = tz_changed {
        sync_notif_timezone(&state.db, user_oid, tz).await;
    }

    let updated = users_col
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "preferences": 1 })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    let sanitized = sanitize_preferences_for_client(updated.get_document("preferences").ok());

    Ok(Json(json!({
        "success": true,
        "message": "Preferences updated successfully",
        "preferences": sanitized,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordPayload {
    current_password: Option<String>,
    new_password: Option<String>,
}

async fn change_password(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<ChangePasswordPayload>,
) -> AppResult<Json<Value>> {
    let current_pw = body.current_password.as_deref().unwrap_or("");
    let new_pw = body.new_password.as_deref().unwrap_or("");

    if current_pw.is_empty() || new_pw.len() < 6 {
        return Err(AppError::bad_request(
            "Current password and new password (min 6 chars) are required",
        ));
    }

    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let pw_hash = user
        .get_str("passwordHash")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Current password is incorrect"))?;

    if !verify_password(current_pw, pw_hash) {
        return Err(AppError::bad_request("Current password is incorrect"));
    }

    let new_hash = bcrypt::hash(new_pw, 12)
        .map_err(|e| AppError::internal(format!("Failed to hash password: {e}")))?;

    users_col
        .update_one(
            doc! { "_id": user_oid },
            doc! { "$set": { "passwordHash": new_hash, "updatedAt": now_bson() } },
        )
        .await?;

    Ok(Json(json!({
        "success": true,
        "message": "Password changed successfully",
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AvatarPayload {
    avatar_url: Option<Value>,
    avatar_public_id: Option<Value>,
    remove: Option<bool>,
}

async fn update_avatar(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<AvatarPayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let old_pid = user
        .get_str("avatarPublicId")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let remove_requested = body.remove.unwrap_or(false)
        || (matches!(body.avatar_url, Some(Value::Null))
            && matches!(body.avatar_public_id, None | Some(Value::Null)));

    if remove_requested {
        users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$unset": { "avatarUrl": 1, "avatarPublicId": 1 },
                    "$set": { "updatedAt": now_bson() }
                },
            )
            .await?;

        if let Some(pid) = old_pid {
            let _ = destroy_cloudinary_asset(&state.http, &state.config, &pid, Some("image")).await;
        }

        let refreshed = users_col
            .find_one(doc! { "_id": user_oid })
            .await?
            .unwrap_or(user);
        return Ok(Json(json!({
            "success": true,
            "avatarUrl": resolve_user_avatar_url(&refreshed),
            "avatarPublicId": Value::Null,
        })));
    }

    let mut set_doc = Document::new();
    let mut unset_doc = Document::new();
    let mut new_pid: Option<String> = None;
    let mut is_preset = false;

    if let Some(ref av_val) = body.avatar_url {
        match av_val {
            Value::Null => {
                unset_doc.insert("avatarUrl", 1);
            }
            Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    unset_doc.insert("avatarUrl", 1);
                } else {
                    if !is_valid_avatar_url(trimmed) {
                        return Err(AppError::bad_request("Invalid avatar URL or preset"));
                    }
                    set_doc.insert("avatarUrl", trimmed);
                    if is_avatar_preset(trimmed) {
                        is_preset = true;
                        unset_doc.insert("avatarPublicId", 1);
                    }
                }
            }
            _ => return Err(AppError::bad_request("Invalid avatarUrl")),
        }
    }

    if let Some(ref pid_val) = body.avatar_public_id {
        match pid_val {
            Value::Null => {
                unset_doc.insert("avatarPublicId", 1);
            }
            Value::String(s) if !is_preset => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    unset_doc.insert("avatarPublicId", 1);
                } else {
                    set_doc.insert("avatarPublicId", trimmed);
                    new_pid = Some(trimmed.to_string());
                }
            }
            Value::String(_) => {}
            _ => return Err(AppError::bad_request("Invalid avatarPublicId")),
        }
    }

    set_doc.insert("updatedAt", now_bson());
    let mut update = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update.insert("$unset", unset_doc);
    }
    users_col.update_one(doc! { "_id": user_oid }, update).await?;

    if let Some(ref old) = old_pid {
        let should_delete_old = is_preset || new_pid.as_deref() != Some(old.as_str());
        if should_delete_old {
            let _ = destroy_cloudinary_asset(&state.http, &state.config, old, Some("image")).await;
        }
    }

    let refreshed = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .unwrap_or(user);

    Ok(Json(json!({
        "success": true,
        "avatarUrl": resolve_user_avatar_url(&refreshed),
        "avatarPublicId": refreshed.get_str("avatarPublicId").ok(),
    })))
}

#[derive(Deserialize)]
struct LanguagePayload {
    language: Option<String>,
}

async fn update_language(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<LanguagePayload>,
) -> AppResult<Response> {
    let lang = body
        .language
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 20)
        .ok_or_else(|| AppError::bad_request("Valid language code is required"))?;

    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": user_oid },
            doc! { "$set": { "preferences.language": lang, "updatedAt": now_bson() } },
        )
        .await?;

    let mut resp = (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "language": lang,
        })),
    )
        .into_response();

    if let Ok(hdr) = HeaderValue::from_str(&format!(
        "NEXT_LOCALE={lang}; Path=/; Max-Age=31536000; SameSite=Lax"
    )) {
        resp.headers_mut().append(SET_COOKIE, hdr);
    }

    Ok(resp)
}

#[derive(Deserialize)]
struct DeleteAccountPayload {
    password: Option<String>,
}

async fn delete_account(
    State(state): State<AppState>,
    auth_user: AuthUser,
    body: Option<Json<DeleteAccountPayload>>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    if let Some(ref b) = body {
        if let Some(ref pw) = b.0.password {
            if let Ok(hash) = user.get_str("passwordHash") {
                if !hash.is_empty() && !verify_password(pw, hash) {
                    return Err(AppError::bad_request("Incorrect account password"));
                }
            }
        }
    }

    if let Ok(pid) = user.get_str("avatarPublicId") {
        if !pid.trim().is_empty() {
            let _ =
                destroy_cloudinary_asset(&state.http, &state.config, pid.trim(), Some("image"))
                    .await;
        }
    }
    if let Ok(prefs) = user.get_document("preferences") {
        if let Ok(comm) = prefs.get_document("commSettings") {
            if let Ok(rpid) = comm.get_str("customRingtonePublicId") {
                if !rpid.trim().is_empty() {
                    let _ = destroy_cloudinary_asset(
                        &state.http,
                        &state.config,
                        rpid.trim(),
                        Some("video"),
                    )
                    .await;
                }
            }
        }
    }

    let user_filter = oid_or_str_doc("userId", &auth_user.id);
    if let Ok(email) = user.get_str("email") {
        let _ = state
            .db
            .col("verificationtokens")
            .delete_many(doc! { "email": email.to_lowercase() })
            .await;
    }

    // Delete personal workspaces & clean up memberships
    if let Ok(Some(personal_ws)) = state
        .db
        .col("workspaces")
        .find_one(doc! { "ownerId": user_oid, "type": "personal" })
        .await
    {
        if let Ok(ws_oid) = personal_ws.get_object_id("_id") {
            let _ = state
                .db
                .col("workspacememberships")
                .delete_many(doc! { "workspaceId": ws_oid })
                .await;
            let _ = state
                .db
                .col("workspaces")
                .delete_one(doc! { "_id": ws_oid })
                .await;
        }
    }
    let _ = state
        .db
        .col("workspacememberships")
        .delete_many(doc! { "userId": user_oid })
        .await;

    for col_name in [
        "notificationpreferences",
        "notifications",
        "pushregistrations",
        "navigationgroups",
        "subscriptions",
        "accounts",
        "categories",
        "transactions",
        "debts",
        "investments",
        "investmenttransactions",
        "financialreminders",
        "vaultitems",
        "supporttickets",
        "mcpapikeys",
        "oauthaccesstokens",
        "oauthauthcodes",
        "tasks",
        "notes",
        "notegroups",
        "ideas",
        "routines",
        "taskhistories",
        "routinehistories",
        "customsections",
        "customfields",
        "customrecords",
        "dashboardblocks",
        "documents",
        "assets",
        "reminders",
        "trashitems",
        "upgraderequests",
    ] {
        let _ = state.db.col(col_name).delete_many(user_filter.clone()).await;
    }

    let _ = state
        .db
        .col("userblocks")
        .delete_many(doc! { "$or": [{ "blockerId": user_oid }, { "blockedUserId": user_oid }] })
        .await;

    users_col.delete_one(doc! { "_id": user_oid }).await?;

    Ok(Json(json!({
        "success": true,
        "message": "Account deleted successfully",
    })))
}

// ============================================================================
// App Security Password Verification (for Biometrics & App Lock)
// ============================================================================

async fn verify_app_security_password(
    db: &Db,
    user_oid: ObjectId,
    verification_password: &str,
    allow_pin: bool,
    respect_strict_bio_only: bool,
) -> Result<(), String> {
    let users_col = db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "passwordHash": 1, "preferences.appLockSettings": 1 })
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Account not found".to_string())?;

    let lock_settings = user
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("appLockSettings").ok());

    if respect_strict_bio_only
        && lock_settings
            .and_then(|l| l.get_bool("requireBiometricWithoutFallback").ok())
            .unwrap_or(false)
    {
        return Err("Account policy strictly requires biometric verification.".to_string());
    }

    if verification_password.is_empty() {
        return Err("Password verification is required".to_string());
    }

    let now_ms = Utc::now().timestamp_millis();
    if let Some(locked_dt) = lock_settings.and_then(|l| l.get_datetime("lockedUntil").ok()) {
        let locked_ms = locked_dt.timestamp_millis();
        if locked_ms > now_ms {
            let remaining = ((locked_ms - now_ms) as f64 / 1000.0).ceil() as i64;
            return Err(format!(
                "Too many failed attempts. App security locked for {remaining} seconds."
            ));
        }
    }

    let pin_hash = if allow_pin {
        lock_settings
            .and_then(|l| l.get_str("appLockPinHash").ok())
            .filter(|s| !s.is_empty())
    } else {
        None
    };

    let mut is_valid = false;
    if let Some(ph) = pin_hash {
        is_valid = verify_password(verification_password, ph);
    }
    if !is_valid {
        if let Ok(acc_hash) = user.get_str("passwordHash") {
            if !acc_hash.is_empty() {
                is_valid = verify_password(verification_password, acc_hash);
            }
        }
    }

    if !is_valid {
        let max_attempts = 5;
        let lockout_secs = 30;
        let current_failed = lock_settings
            .and_then(|l| l.get_i32("failedAttempts").ok())
            .unwrap_or(0)
            + 1;

        if current_failed >= max_attempts {
            let locked_until =
                BsonDateTime::from_millis(now_ms + (lockout_secs as i64) * 1000);
            let _ = users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.appLockSettings.failedAttempts": 0_i32,
                            "preferences.appLockSettings.lockedUntil": locked_until,
                        }
                    },
                )
                .await;
            return Err(format!(
                "Too many failed attempts. App security locked for {lockout_secs} seconds."
            ));
        }

        let _ = users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! { "$set": { "preferences.appLockSettings.failedAttempts": current_failed } },
            )
            .await;

        let remaining = max_attempts - current_failed;
        return Err(if pin_hash.is_some() {
            format!("Incorrect App passcode or account password. {remaining} attempts remaining.")
        } else {
            format!("Incorrect Manageo account password. {remaining} attempts remaining.")
        });
    }

    let had_failed = lock_settings
        .and_then(|l| l.get_i32("failedAttempts").ok())
        .unwrap_or(0)
        > 0
        || lock_settings
            .and_then(|l| l.get_datetime("lockedUntil").ok())
            .is_some();
    if had_failed {
        let _ = users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$set": {
                        "preferences.appLockSettings.failedAttempts": 0_i32,
                        "preferences.appLockSettings.lockedUntil": Bson::Null,
                    }
                },
            )
            .await;
    }

    Ok(())
}

// ============================================================================
// WebAuthn CBOR Attestation + Pure-Rust P-256 ECDSA Signature Verification
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct U256([u64; 4]);

impl U256 {
    const ZERO: Self = Self([0, 0, 0, 0]);
    const ONE: Self = Self([1, 0, 0, 0]);

    fn from_be_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 32 {
            return None;
        }
        let mut padded = [0u8; 32];
        padded[32 - bytes.len()..].copy_from_slice(bytes);
        let mut limbs = [0u64; 4];
        for (i, limb) in limbs.iter_mut().enumerate() {
            let off = (3 - i) * 8;
            *limb = u64::from_be_bytes(padded[off..off + 8].try_into().ok()?);
        }
        Some(Self(limbs))
    }

    fn is_zero(&self) -> bool {
        self.0 == [0, 0, 0, 0]
    }

    fn cmp_val(&self, other: &Self) -> std::cmp::Ordering {
        for i in (0..4).rev() {
            if self.0[i] != other.0[i] {
                return self.0[i].cmp(&other.0[i]);
            }
        }
        std::cmp::Ordering::Equal
    }

    fn bit(&self, idx: usize) -> bool {
        ((self.0[idx / 64] >> (idx % 64)) & 1) == 1
    }

    fn add_raw(&self, other: &Self) -> (Self, bool) {
        let mut out = [0u64; 4];
        let mut carry = 0u128;
        for (i, o) in out.iter_mut().enumerate() {
            let sum = self.0[i] as u128 + other.0[i] as u128 + carry;
            *o = sum as u64;
            carry = sum >> 64;
        }
        (Self(out), carry != 0)
    }

    fn sub_raw(&self, other: &Self) -> (Self, bool) {
        let mut out = [0u64; 4];
        let mut borrow = 0i128;
        for (i, o) in out.iter_mut().enumerate() {
            let diff = self.0[i] as i128 - other.0[i] as i128 - borrow;
            if diff < 0 {
                *o = (diff + (1i128 << 64)) as u64;
                borrow = 1;
            } else {
                *o = diff as u64;
                borrow = 0;
            }
        }
        (Self(out), borrow != 0)
    }

    fn add_mod(&self, other: &Self, m: &Self) -> Self {
        let (sum, carry) = self.add_raw(other);
        if carry || sum.cmp_val(m) != std::cmp::Ordering::Less {
            sum.sub_raw(m).0
        } else {
            sum
        }
    }

    fn sub_mod(&self, other: &Self, m: &Self) -> Self {
        let (diff, borrow) = self.sub_raw(other);
        if borrow {
            diff.add_raw(m).0
        } else {
            diff
        }
    }

    fn mul_mod(&self, other: &Self, m: &Self) -> Self {
        let mut res = Self::ZERO;
        let mut cur = if self.cmp_val(m) != std::cmp::Ordering::Less {
            self.sub_raw(m).0
        } else {
            *self
        };
        for i in 0..256 {
            if other.bit(i) {
                res = res.add_mod(&cur, m);
            }
            cur = cur.add_mod(&cur, m);
        }
        res
    }

    fn pow_mod(&self, exp: &Self, m: &Self) -> Self {
        let mut res = Self::ONE;
        let mut base = *self;
        for i in 0..256 {
            if exp.bit(i) {
                res = res.mul_mod(&base, m);
            }
            base = base.mul_mod(&base, m);
        }
        res
    }

    fn inv_mod(&self, m: &Self) -> Self {
        let two = Self([2, 0, 0, 0]);
        let (exp, _) = m.sub_raw(&two);
        self.pow_mod(&exp, m)
    }
}

const P256_P: U256 = U256([
    0xffffffffffffffff,
    0x00000000ffffffff,
    0x0000000000000000,
    0xffffffff00000001,
]);
const P256_B: U256 = U256([
    0x3bce3c3e27d2604b,
    0x651d06b0cc53b0f6,
    0xb3ebbd55769886bc,
    0x5ac635d8aa3a93e7,
]);
const P256_N: U256 = U256([
    0xf3b9cac2fc632551,
    0xbce6faada7179e84,
    0xffffffffffffffff,
    0xffffffff00000000,
]);
const P256_GX: U256 = U256([
    0xf4a13945d898c296,
    0x77037d812deb33a0,
    0xf8bce6e563a440f2,
    0x6b17d1f2e12c4247,
]);
const P256_GY: U256 = U256([
    0xcbb6406837bf51f5,
    0x2bce33576b315ece,
    0x8ee7eb4a7c0f9e16,
    0x4fe342e2fe1a7f9b,
]);

#[derive(Clone, Copy)]
struct JacPoint {
    x: U256,
    y: U256,
    z: U256,
}

impl JacPoint {
    const INFINITY: Self = Self {
        x: U256::ONE,
        y: U256::ONE,
        z: U256::ZERO,
    };

    fn from_affine(x: U256, y: U256) -> Self {
        Self { x, y, z: U256::ONE }
    }

    fn double(&self) -> Self {
        if self.z.is_zero() || self.y.is_zero() {
            return Self::INFINITY;
        }
        let p = &P256_P;
        let delta = self.z.mul_mod(&self.z, p);
        let gamma = self.y.mul_mod(&self.y, p);
        let beta = self.x.mul_mod(&gamma, p);
        let prod = self.x.sub_mod(&delta, p).mul_mod(&self.x.add_mod(&delta, p), p);
        let alpha = prod.add_mod(&prod, p).add_mod(&prod, p);

        let beta2 = beta.add_mod(&beta, p);
        let beta4 = beta2.add_mod(&beta2, p);
        let beta8 = beta4.add_mod(&beta4, p);

        let x3 = alpha.mul_mod(&alpha, p).sub_mod(&beta8, p);
        let y_plus_z = self.y.add_mod(&self.z, p);
        let z3 = y_plus_z
            .mul_mod(&y_plus_z, p)
            .sub_mod(&gamma, p)
            .sub_mod(&delta, p);

        let gamma2 = gamma.mul_mod(&gamma, p);
        let g2_2 = gamma2.add_mod(&gamma2, p);
        let g2_4 = g2_2.add_mod(&g2_2, p);
        let g2_8 = g2_4.add_mod(&g2_4, p);
        let y3 = alpha.mul_mod(&beta4.sub_mod(&x3, p), p).sub_mod(&g2_8, p);

        Self { x: x3, y: y3, z: z3 }
    }

    fn add(&self, other: &Self) -> Self {
        if self.z.is_zero() {
            return *other;
        }
        if other.z.is_zero() {
            return *self;
        }
        let p = &P256_P;
        let z1z1 = self.z.mul_mod(&self.z, p);
        let z2z2 = other.z.mul_mod(&other.z, p);
        let u1 = self.x.mul_mod(&z2z2, p);
        let u2 = other.x.mul_mod(&z1z1, p);
        let s1 = self.y.mul_mod(&other.z, p).mul_mod(&z2z2, p);
        let s2 = other.y.mul_mod(&self.z, p).mul_mod(&z1z1, p);

        if u1 == u2 {
            return if s1 == s2 {
                self.double()
            } else {
                Self::INFINITY
            };
        }

        let h = u2.sub_mod(&u1, p);
        let two_h = h.add_mod(&h, p);
        let i = two_h.mul_mod(&two_h, p);
        let j = h.mul_mod(&i, p);
        let s_diff = s2.sub_mod(&s1, p);
        let r = s_diff.add_mod(&s_diff, p);
        let v = u1.mul_mod(&i, p);
        let two_v = v.add_mod(&v, p);

        let x3 = r.mul_mod(&r, p).sub_mod(&j, p).sub_mod(&two_v, p);
        let s1j = s1.mul_mod(&j, p);
        let two_s1j = s1j.add_mod(&s1j, p);
        let y3 = r.mul_mod(&v.sub_mod(&x3, p), p).sub_mod(&two_s1j, p);
        let z_sum = self.z.add_mod(&other.z, p);
        let z3 = z_sum
            .mul_mod(&z_sum, p)
            .sub_mod(&z1z1, p)
            .sub_mod(&z2z2, p)
            .mul_mod(&h, p);

        Self { x: x3, y: y3, z: z3 }
    }

    fn scalar_mul(&self, k: &U256) -> Self {
        let mut res = Self::INFINITY;
        let mut cur = *self;
        for i in 0..256 {
            if k.bit(i) {
                res = res.add(&cur);
            }
            cur = cur.double();
        }
        res
    }
}

fn parse_der_sig(sig: &[u8]) -> Option<(U256, U256)> {
    if sig.len() == 64 {
        return Some((
            U256::from_be_bytes(&sig[..32])?,
            U256::from_be_bytes(&sig[32..])?,
        ));
    }
    if sig.len() < 8 || sig[0] != 0x30 {
        return None;
    }
    let mut off = 2usize;
    if sig[1] & 0x80 != 0 {
        off = 2 + ((sig[1] & 0x7f) as usize);
    }
    if off + 2 > sig.len() || sig[off] != 0x02 {
        return None;
    }
    let r_len = sig[off + 1] as usize;
    off += 2;
    if off + r_len + 2 > sig.len() {
        return None;
    }
    let mut r_bytes = &sig[off..off + r_len];
    while r_bytes.len() > 32 && r_bytes[0] == 0 {
        r_bytes = &r_bytes[1..];
    }
    off += r_len;
    if sig[off] != 0x02 {
        return None;
    }
    let s_len = sig[off + 1] as usize;
    off += 2;
    if off + s_len > sig.len() {
        return None;
    }
    let mut s_bytes = &sig[off..off + s_len];
    while s_bytes.len() > 32 && s_bytes[0] == 0 {
        s_bytes = &s_bytes[1..];
    }
    Some((
        U256::from_be_bytes(r_bytes)?,
        U256::from_be_bytes(s_bytes)?,
    ))
}

fn verify_webauthn_signature(
    jwk: &Value,
    client_data_bytes: &[u8],
    auth_data: &[u8],
    signature: &[u8],
) -> bool {
    let Some(x_b64) = jwk.get("x").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(y_b64) = jwk.get("y").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(qx_bytes) = decode_b64_flexible(x_b64) else {
        return false;
    };
    let Some(qy_bytes) = decode_b64_flexible(y_b64) else {
        return false;
    };
    let Some(qx) = U256::from_be_bytes(&qx_bytes) else {
        return false;
    };
    let Some(qy) = U256::from_be_bytes(&qy_bytes) else {
        return false;
    };
    if qx.cmp_val(&P256_P) != std::cmp::Ordering::Less
        || qy.cmp_val(&P256_P) != std::cmp::Ordering::Less
    {
        return false;
    }

    let lhs = qy.mul_mod(&qy, &P256_P);
    let x3 = qx.mul_mod(&qx, &P256_P).mul_mod(&qx, &P256_P);
    let three_x = qx.add_mod(&qx, &P256_P).add_mod(&qx, &P256_P);
    let rhs = x3.sub_mod(&three_x, &P256_P).add_mod(&P256_B, &P256_P);
    if lhs != rhs {
        return false;
    }

    let Some((r, s)) = parse_der_sig(signature) else {
        return false;
    };
    if r.is_zero()
        || s.is_zero()
        || r.cmp_val(&P256_N) != std::cmp::Ordering::Less
        || s.cmp_val(&P256_N) != std::cmp::Ordering::Less
    {
        return false;
    }

    let cd_hash = Sha256::digest(client_data_bytes);
    let mut signed_hasher = Sha256::new();
    signed_hasher.update(auth_data);
    signed_hasher.update(cd_hash);
    let signed_digest = signed_hasher.finalize();

    let Some(mut z) = U256::from_be_bytes(&signed_digest) else {
        return false;
    };
    if z.cmp_val(&P256_N) != std::cmp::Ordering::Less {
        z = z.sub_raw(&P256_N).0;
    }

    let w = s.inv_mod(&P256_N);
    let u1 = z.mul_mod(&w, &P256_N);
    let u2 = r.mul_mod(&w, &P256_N);

    let g = JacPoint::from_affine(P256_GX, P256_GY);
    let q = JacPoint::from_affine(qx, qy);
    let pt = g.scalar_mul(&u1).add(&q.scalar_mul(&u2));
    if pt.z.is_zero() {
        return false;
    }
    let z_inv = pt.z.inv_mod(&P256_P);
    let z_inv2 = z_inv.mul_mod(&z_inv, &P256_P);
    let mut x1 = pt.x.mul_mod(&z_inv2, &P256_P);
    if x1.cmp_val(&P256_N) != std::cmp::Ordering::Less {
        x1 = x1.sub_raw(&P256_N).0;
    }
    x1 == r
}

fn parse_cose_ec_key(buf: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    if buf.is_empty() {
        return Err("Empty COSE key buffer".to_string());
    }
    let mut offset = 0usize;
    let first = buf[offset];
    offset += 1;
    let map_len = if first == 0xb8 && offset < buf.len() {
        let len = buf[offset] as usize;
        offset += 1;
        len
    } else {
        (first & 0x1f) as usize
    };

    let mut x_coord: Option<Vec<u8>> = None;
    let mut y_coord: Option<Vec<u8>> = None;

    for _ in 0..map_len {
        if offset >= buf.len() {
            break;
        }
        let k_byte = buf[offset];
        offset += 1;
        let key_num: i32 = if (k_byte & 0xe0) == 0x00 {
            (k_byte & 0x1f) as i32
        } else if (k_byte & 0xe0) == 0x20 {
            -(1 + ((k_byte & 0x1f) as i32))
        } else {
            0
        };

        if offset >= buf.len() {
            break;
        }
        let v_byte = buf[offset];
        offset += 1;
        let major = v_byte & 0xe0;

        if major == 0x40 {
            let mut str_len = (v_byte & 0x1f) as usize;
            if v_byte == 0x58 && offset < buf.len() {
                str_len = buf[offset] as usize;
                offset += 1;
            } else if v_byte == 0x59 && offset + 1 < buf.len() {
                str_len = u16::from_be_bytes([buf[offset], buf[offset + 1]]) as usize;
                offset += 2;
            }
            if offset + str_len > buf.len() {
                break;
            }
            let val_bytes = buf[offset..offset + str_len].to_vec();
            offset += str_len;
            if key_num == -2 {
                x_coord = Some(val_bytes);
            } else if key_num == -3 {
                y_coord = Some(val_bytes);
            }
        } else if major == 0x00 || major == 0x20 {
            if v_byte == 0x18 || v_byte == 0x38 {
                offset += 1;
            } else if v_byte == 0x19 || v_byte == 0x39 {
                offset += 2;
            } else if v_byte == 0x1a || v_byte == 0x3a {
                offset += 4;
            }
        }
    }

    if (x_coord.is_none() || y_coord.is_none()) && buf.len() >= 68 {
        for i in 0..=buf.len() - 68 {
            if buf[i] == 0x58 && buf[i + 1] == 0x20 && buf[i + 34] == 0x58 && buf[i + 35] == 0x20 {
                x_coord = Some(buf[i + 2..i + 34].to_vec());
                y_coord = Some(buf[i + 36..i + 68].to_vec());
                break;
            }
        }
    }

    match (x_coord, y_coord) {
        (Some(x), Some(y)) => Ok((x, y)),
        _ => Err("Unable to parse COSE EC2 public key from authenticatorData".to_string()),
    }
}

fn parse_attestation_object(att_buf: &[u8]) -> Result<(Value, u32), String> {
    let needle = b"authData";
    let auth_data: &[u8] = if let Some(idx) = att_buf.windows(needle.len()).position(|w| w == needle) {
        let mut off = idx + needle.len();
        if off >= att_buf.len() {
            return Err("Invalid attestationObject".to_string());
        }
        let len_byte = att_buf[off];
        off += 1;
        let len: usize = if len_byte == 0x58 && off < att_buf.len() {
            let l = att_buf[off] as usize;
            off += 1;
            l
        } else if len_byte == 0x59 && off + 1 < att_buf.len() {
            let l = u16::from_be_bytes([att_buf[off], att_buf[off + 1]]) as usize;
            off += 2;
            l
        } else if len_byte == 0x5a && off + 3 < att_buf.len() {
            let l = u32::from_be_bytes([
                att_buf[off],
                att_buf[off + 1],
                att_buf[off + 2],
                att_buf[off + 3],
            ]) as usize;
            off += 4;
            l
        } else if (len_byte & 0xe0) == 0x40 {
            (len_byte & 0x1f) as usize
        } else {
            return Err("Unsupported CBOR authData length encoding".to_string());
        };
        if off + len > att_buf.len() {
            return Err("Truncated authData in attestationObject".to_string());
        }
        &att_buf[off..off + len]
    } else {
        att_buf
    };

    if auth_data.len() < 55 {
        return Err("Invalid authenticatorData: too short".to_string());
    }
    let flags = auth_data[32];
    if (flags & 0x40) == 0 {
        return Err("Attested credential data not present in authenticatorData".to_string());
    }
    let counter = u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    let cred_id_len = u16::from_be_bytes([auth_data[53], auth_data[54]]) as usize;
    let cose_offset = 55 + cred_id_len;
    if cose_offset >= auth_data.len() {
        return Err("Invalid credential ID length in authenticatorData".to_string());
    }
    let (x, y) = parse_cose_ec_key(&auth_data[cose_offset..])?;
    let jwk = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": BASE64_URL.encode(&x),
        "y": BASE64_URL.encode(&y),
    });
    Ok((jwk, counter))
}

// ============================================================================
// Biometric Endpoints
// ============================================================================

fn build_biometric_status_json(user: &Document) -> Value {
    let prefs = user.get_document("preferences").ok();
    let sanitized = sanitize_preferences_for_client(prefs);
    let bio = sanitized
        .get("biometricSettings")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let lock = sanitized
        .get("appLockSettings")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let is_enrolled = bio
        .get("isEnrolled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let creds = bio
        .get("credentials")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    json!({
        "isBiometricEnrolled": is_enrolled,
        "biometricSettings": {
            "isEnabled": bio.get("isEnabled").and_then(|v| v.as_bool()).unwrap_or(is_enrolled),
            "credentials": creds,
            "requireForVault": bio.get("requireForVault").and_then(|v| v.as_bool()).unwrap_or(true),
            "requireForSections": bio.get("requireForSections").and_then(|v| v.as_bool()).unwrap_or(true),
            "requireForAppLock": bio.get("requireForAppLock").and_then(|v| v.as_bool()).unwrap_or(true),
            "allowPasswordFallback": bio.get("allowPasswordFallback").and_then(|v| v.as_bool()).unwrap_or(true),
            "strictSharedDeviceProtection": bio.get("strictSharedDeviceProtection").and_then(|v| v.as_bool()).unwrap_or(false),
            "autoPromptAppLock": bio.get("autoPromptAppLock").and_then(|v| v.as_bool()).unwrap_or(true),
            "autoPromptVault": bio.get("autoPromptVault").and_then(|v| v.as_bool()).unwrap_or(true),
        },
        "appLockSettings": {
            "isEnabled": lock.get("isEnabled").and_then(|v| v.as_bool()).unwrap_or(false),
            "authMethod": lock.get("authMethod").and_then(|v| v.as_str()).unwrap_or("password"),
            "timeoutMinutes": lock.get("timeoutMinutes").and_then(|v| v.as_i64()).unwrap_or(5),
            "lockOnBackground": lock.get("lockOnBackground").and_then(|v| v.as_bool()).unwrap_or(true),
            "requireBiometricWithoutFallback": lock.get("requireBiometricWithoutFallback").and_then(|v| v.as_bool()).unwrap_or(false),
            "strictSharedDeviceMode": lock.get("strictSharedDeviceMode").and_then(|v| v.as_bool()).unwrap_or(false),
            "hasCustomPin": lock.get("hasCustomPin").and_then(|v| v.as_bool()).unwrap_or(false),
        }
    })
}

async fn get_biometric_status(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! {
            "preferences.biometricSettings": 1,
            "preferences.appLockSettings": 1,
        })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    Ok(Json(json!({
        "success": true,
        "status": build_biometric_status_json(&user),
    })))
}

#[allow(clippy::too_many_arguments)]
async fn run_biometric_assertion(
    state: &AppState,
    user_id: &str,
    user_oid: ObjectId,
    auth_data_b64: &str,
    client_data_b64: &str,
    signature_b64: &str,
    scope: &str,
    target_id: Option<&str>,
    credential_id: Option<&str>,
) -> AppResult<Value> {
    if auth_data_b64.is_empty()
        || client_data_b64.is_empty()
        || signature_b64.is_empty()
        || scope.is_empty()
    {
        return Err(AppError::bad_request("Missing cryptographic assertion data"));
    }

    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    let user_email = user
        .get_str("email")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::not_found("User not found"))?
        .to_lowercase();

    let prefs = user.get_document("preferences").ok();
    let bio = prefs.and_then(|p| p.get_document("biometricSettings").ok());

    let mut creds: Vec<(String, String, u32)> = Vec::new();
    if let Some(bio_doc) = bio {
        if let Ok(arr) = bio_doc.get_array("credentials") {
            for item in arr {
                if let Bson::Document(cd) = item {
                    if let (Ok(cid), Ok(pk)) = (cd.get_str("credentialId"), cd.get_str("publicKey")) {
                        let cnt = cd.get_i32("counter").unwrap_or(0).max(0) as u32;
                        creds.push((cid.to_string(), pk.to_string(), cnt));
                    }
                }
            }
        }
        if creds.is_empty() {
            if let (Ok(cid), Ok(pk)) = (bio_doc.get_str("credentialId"), bio_doc.get_str("publicKey")) {
                let cnt = bio_doc.get_i32("counter").unwrap_or(0).max(0) as u32;
                creds.push((cid.to_string(), pk.to_string(), cnt));
            }
        }
    }

    if creds.is_empty() {
        return Err(AppError::bad_request("No biometric public key enrolled"));
    }

    let now_ms = Utc::now().timestamp_millis();
    if scope == "vault" {
        if let Some(locked_dt) = prefs
            .and_then(|p| p.get_document("vaultSettings").ok())
            .and_then(|v| v.get_datetime("lockedUntil").ok())
        {
            if locked_dt.timestamp_millis() > now_ms {
                let rem = ((locked_dt.timestamp_millis() - now_ms) as f64 / 1000.0).ceil() as i64;
                return Err(AppError::too_many(format!(
                    "Vault account locked due to too many failed attempts. Try again in {rem}s."
                )));
            }
        }
    }

    if let Some(bio_doc) = bio {
        if scope == "vault" && bio_doc.get_bool("requireForVault").ok() == Some(false) {
            return Err(AppError::forbidden(
                "Biometric authentication is disabled for Vault in settings",
            ));
        }
        if scope == "app_lock" && bio_doc.get_bool("requireForAppLock").ok() == Some(false) {
            return Err(AppError::forbidden(
                "Biometric authentication is disabled for App Lock in settings",
            ));
        }
        if scope.starts_with("section") && bio_doc.get_bool("requireForSections").ok() == Some(false)
        {
            return Err(AppError::forbidden(
                "Biometric authentication is disabled for Sections in settings",
            ));
        }
        if bio_doc.get_bool("strictSharedDeviceProtection").unwrap_or(false)
            && (scope == "vault" || scope.starts_with("section"))
        {
            return Err(AppError::forbidden(
                "Strict Shared Device Mode is active: Please use your password to unlock this section.",
            ));
        }
    }

    if scope == "section" || scope.starts_with("section") {
        if let Some(sec) = prefs.and_then(|p| p.get_document("sectionSecurity").ok()) {
            if let Ok(locked_dt) = sec.get_datetime("lockedUntil") {
                if locked_dt.timestamp_millis() > now_ms {
                    let rem =
                        ((locked_dt.timestamp_millis() - now_ms) as f64 / 1000.0).ceil() as i64;
                    return Err(AppError::too_many(format!(
                        "Section security locked due to too many failed attempts. Try again in {rem}s."
                    )));
                }
            }
            if let Some(tid) = target_id {
                if let Ok(cfgs) = sec.get_document("sectionConfigs") {
                    if let Ok(t_cfg) = cfgs.get_document(tid) {
                        if t_cfg.get_bool("biometricEnabled").ok() == Some(false) {
                            return Err(AppError::forbidden(
                                "Biometric authentication is disabled for this section",
                            ));
                        }
                    }
                }
            }
        }
    }

    if scope == "vault" {
        if let Some(tid) = target_id {
            let item_oid = parse_oid(tid)
                .ok_or_else(|| AppError::bad_request("Invalid vault item ID"))?;
            let v_item = state
                .db
                .col("vaultitems")
                .find_one(doc! { "_id": item_oid, "userId": user_oid })
                .await?
                .ok_or_else(|| AppError::not_found("Vault item not found or access denied"))?;
            if v_item.get_bool("isCustomPassword").unwrap_or(false) {
                return Err(AppError::forbidden(
                    "This item uses an isolated custom password and cannot be unlocked with biometrics",
                ));
            }
        }
    }

    let tokens_col = state.db.col("verificationtokens");
    let now = now_bson();
    let token_record = tokens_col
        .find_one(doc! {
            "email": format!("{user_email}:{scope}"),
            "type": "webauthn_auth_challenge",
            "expires": { "$gt": now }
        })
        .await?
        .ok_or_else(|| {
            AppError::bad_request(
                "Authentication challenge expired or not found. Please try again.",
            )
        })?;

    let client_data_bytes = decode_b64_flexible(client_data_b64)
        .ok_or_else(|| AppError::bad_request("Invalid clientDataJSON base64"))?;
    let client_data: Value = serde_json::from_slice(&client_data_bytes)
        .map_err(|_| AppError::bad_request("Invalid clientDataJSON"))?;

    if client_data.get("type").and_then(|v| v.as_str()) != Some("webauthn.get") {
        return Err(AppError::bad_request(
            "Invalid clientData type for authentication",
        ));
    }
    if client_data.get("challenge").and_then(|v| v.as_str())
        != token_record.get_str("token").ok()
    {
        return Err(AppError::bad_request("Cryptographic challenge mismatch"));
    }

    let auth_data = decode_b64_flexible(auth_data_b64)
        .ok_or_else(|| AppError::bad_request("Invalid authData base64"))?;
    let sig_bytes = decode_b64_flexible(signature_b64)
        .ok_or_else(|| AppError::bad_request("Invalid signature base64"))?;

    if auth_data.len() < 37 {
        return Err(AppError::bad_request("Invalid authData length"));
    }
    let flags = auth_data[32];
    let user_present = (flags & 0x01) != 0;
    let user_verified = (flags & 0x04) != 0;
    if !user_present {
        return Err(AppError::bad_request("User presence verification failed"));
    }
    let req_uv = prefs
        .and_then(|p| p.get_document("appLockSettings").ok())
        .and_then(|a| a.get_bool("requireBiometricWithoutFallback").ok())
        .unwrap_or(false);
    if req_uv && !user_verified {
        return Err(AppError::forbidden(
            "User verification required. Authenticator only provided user presence.",
        ));
    }

    let mut matched: Option<(String, u32)> = None;
    if let Some(req_cid) = credential_id {
        if let Some((cid, pk_str, cnt)) = creds.iter().find(|(c, _, _)| c == req_cid) {
            if let Ok(jwk) = serde_json::from_str::<Value>(pk_str) {
                if verify_webauthn_signature(&jwk, &client_data_bytes, &auth_data, &sig_bytes) {
                    matched = Some((cid.clone(), *cnt));
                }
            }
        }
    }
    if matched.is_none() {
        for (cid, pk_str, cnt) in &creds {
            if let Ok(jwk) = serde_json::from_str::<Value>(pk_str) {
                if verify_webauthn_signature(&jwk, &client_data_bytes, &auth_data, &sig_bytes) {
                    matched = Some((cid.clone(), *cnt));
                    break;
                }
            }
        }
    }

    let Some((matched_cid, stored_cnt)) = matched else {
        return Err(AppError::unauthorized(
            "Biometric cryptographic signature verification failed",
        ));
    };

    let sign_count = u32::from_be_bytes([auth_data[33], auth_data[34], auth_data[35], auth_data[36]]);
    if sign_count > stored_cnt {
        let _ = users_col
            .update_one(
                doc! {
                    "_id": user_oid,
                    "preferences.biometricSettings.credentials.credentialId": &matched_cid
                },
                doc! {
                    "$set": {
                        "preferences.biometricSettings.credentials.$.counter": sign_count as i32,
                        "preferences.biometricSettings.counter": sign_count as i32,
                    }
                },
            )
            .await;
    }

    if let Ok(tid) = token_record.get_object_id("_id") {
        let _ = tokens_col.delete_one(doc! { "_id": tid }).await;
    }

    let full_scope = match target_id {
        Some(t) if !t.is_empty() => format!("{scope}:{t}"),
        _ => scope.to_string(),
    };
    let grant_token = sign_auth_grant(
        user_id,
        &full_scope,
        &state.config.nextauth_secret,
        5 * 60 * 1000,
    )?;

    let vault_key = if scope == "vault" {
        Some(derive_vault_key(user_id, &state.config.nextauth_secret)?)
    } else {
        None
    };

    let mut resp = json!({
        "success": true,
        "grantToken": grant_token,
    });
    if let Some(vk) = vault_key {
        resp["vaultKey"] = json!(vk);
    }
    Ok(resp)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BiometricPostPayload {
    action: Option<String>,
    verification_password: Option<String>,
    credential_id: Option<String>,
    attestation_object: Option<String>,
    client_data_json: Option<String>,
    device_name: Option<String>,
    scope: Option<String>,
    target_id: Option<String>,
    auth_data: Option<String>,
    signature: Option<String>,
    settings: Option<BiometricSettingsUpdate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BiometricSettingsUpdate {
    is_enabled: Option<bool>,
    require_for_vault: Option<bool>,
    require_for_sections: Option<bool>,
    require_for_app_lock: Option<bool>,
    allow_password_fallback: Option<bool>,
    strict_shared_device_protection: Option<bool>,
    auto_prompt_app_lock: Option<bool>,
    auto_prompt_vault: Option<bool>,
}

async fn post_biometric(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<BiometricPostPayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let inferred_action = body.action.as_deref().unwrap_or_else(|| {
        if body.attestation_object.is_some() {
            "enroll"
        } else if body.auth_data.is_some() && body.signature.is_some() {
            "verify"
        } else if body.settings.is_some() {
            "update_settings"
        } else if body.scope.is_some() {
            "auth_challenge"
        } else {
            "registration_challenge"
        }
    });

    match inferred_action {
        "registration_challenge" | "register_challenge" => {
            verify_app_security_password(
                &state.db,
                user_oid,
                body.verification_password.as_deref().unwrap_or(""),
                true,
                false,
            )
            .await
            .map_err(AppError::bad_request)?;

            let user = state
                .db
                .col("users")
                .find_one(doc! { "_id": user_oid })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let email = user
                .get_str("email")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::not_found("User email not found"))?
                .to_lowercase();

            let challenge_bytes = hex::decode(generate_random_hex(32))
                .map_err(|e| AppError::internal(e.to_string()))?;
            let challenge = BASE64_URL.encode(&challenge_bytes);
            let now = now_bson();
            let expires = BsonDateTime::from_millis(Utc::now().timestamp_millis() + 2 * 60 * 1000);

            let tokens_col = state.db.col("verificationtokens");
            tokens_col
                .delete_many(doc! { "email": &email, "type": "webauthn_register_challenge" })
                .await?;
            tokens_col
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "email": &email,
                    "token": &challenge,
                    "type": "webauthn_register_challenge",
                    "expires": expires,
                    "attempts": 0_i32,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await?;

            Ok(Json(json!({
                "success": true,
                "challenge": challenge,
                "userId": auth_user.id,
                "userEmail": user.get_str("email").unwrap_or(""),
                "userName": user.get_str("name").unwrap_or("Manageo User"),
            })))
        }
        "enroll" | "verify_and_enroll" => {
            let cred_id = body
                .credential_id
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Incomplete WebAuthn response data"))?;
            let att_b64 = body
                .attestation_object
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Incomplete WebAuthn response data"))?;
            let cd_b64 = body
                .client_data_json
                .as_deref()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Incomplete WebAuthn response data"))?;

            let users_col = state.db.col("users");
            let user = users_col
                .find_one(doc! { "_id": user_oid })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let email = user
                .get_str("email")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::not_found("User not found"))?
                .to_lowercase();

            let tokens_col = state.db.col("verificationtokens");
            let now = now_bson();
            let token_record = tokens_col
                .find_one(doc! {
                    "email": &email,
                    "type": "webauthn_register_challenge",
                    "expires": { "$gt": now }
                })
                .await?
                .ok_or_else(|| {
                    AppError::bad_request("Registration session expired. Please try again.")
                })?;

            let cd_bytes = decode_b64_flexible(cd_b64)
                .ok_or_else(|| AppError::bad_request("Invalid clientDataJSON base64"))?;
            let client_data: Value = serde_json::from_slice(&cd_bytes)
                .map_err(|_| AppError::bad_request("Invalid clientDataJSON"))?;

            if client_data.get("type").and_then(|v| v.as_str()) != Some("webauthn.create") {
                return Err(AppError::bad_request("Invalid clientData type"));
            }
            if client_data.get("challenge").and_then(|v| v.as_str())
                != token_record.get_str("token").ok()
            {
                return Err(AppError::bad_request(
                    "Challenge mismatch during registration",
                ));
            }

            let att_bytes = decode_b64_flexible(att_b64)
                .ok_or_else(|| AppError::bad_request("Invalid attestationObject base64"))?;
            let (pub_jwk, counter) =
                parse_attestation_object(&att_bytes).map_err(AppError::bad_request)?;
            let pub_key_str = pub_jwk.to_string();

            let mut existing_creds: Vec<Bson> = user
                .get_document("preferences")
                .ok()
                .and_then(|p| p.get_document("biometricSettings").ok())
                .and_then(|b| b.get_array("credentials").ok())
                .cloned()
                .unwrap_or_default();

            let new_cred = doc! {
                "credentialId": cred_id,
                "publicKey": &pub_key_str,
                "deviceName": body.device_name.as_deref().unwrap_or("Personal Device"),
                "counter": counter as i32,
                "enrolledAt": now,
            };

            let idx = existing_creds.iter().position(|c| {
                c.as_document()
                    .and_then(|d| d.get_str("credentialId").ok())
                    == Some(cred_id)
            });
            if let Some(i) = idx {
                existing_creds[i] = Bson::Document(new_cred);
            } else {
                existing_creds.push(Bson::Document(new_cred));
            }

            users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.biometricSettings.isEnabled": true,
                            "preferences.biometricSettings.credentialId": cred_id,
                            "preferences.biometricSettings.publicKey": &pub_key_str,
                            "preferences.biometricSettings.counter": counter as i32,
                            "preferences.biometricSettings.enrolledAt": now,
                            "preferences.biometricSettings.credentials": existing_creds,
                            "preferences.biometricSettings.requireForVault": true,
                            "preferences.biometricSettings.requireForSections": true,
                            "preferences.biometricSettings.requireForAppLock": true,
                            "preferences.biometricSettings.allowPasswordFallback": true,
                            "preferences.biometricSettings.autoPromptAppLock": true,
                            "preferences.biometricSettings.autoPromptVault": true,
                            "updatedAt": now,
                        }
                    },
                )
                .await?;

            if let Ok(tid) = token_record.get_object_id("_id") {
                let _ = tokens_col.delete_one(doc! { "_id": tid }).await;
            }

            Ok(Json(json!({ "success": true })))
        }
        "auth_challenge" | "challenge" => {
            let scope = body.scope.as_deref().unwrap_or("app_lock");
            let user = state
                .db
                .col("users")
                .find_one(doc! { "_id": user_oid })
                .projection(doc! {
                    "email": 1,
                    "preferences.biometricSettings": 1,
                    "preferences.sectionSecurity": 1,
                })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let email = user
                .get_str("email")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::not_found("User not found"))?
                .to_lowercase();

            let prefs = user.get_document("preferences").ok();
            let bio = prefs.and_then(|p| p.get_document("biometricSettings").ok());

            if bio
                .and_then(|b| b.get_bool("strictSharedDeviceProtection").ok())
                .unwrap_or(false)
                && (scope == "vault" || scope == "section")
            {
                return Err(AppError::forbidden(
                    "Strict Shared Device Mode is active: Password verification required.",
                ));
            }

            if scope == "section" {
                if let Some(sec) = prefs.and_then(|p| p.get_document("sectionSecurity").ok()) {
                    let now_ms = Utc::now().timestamp_millis();
                    if let Ok(locked_dt) = sec.get_datetime("lockedUntil") {
                        if locked_dt.timestamp_millis() > now_ms {
                            let rem = ((locked_dt.timestamp_millis() - now_ms) as f64 / 1000.0)
                                .ceil() as i64;
                            return Err(AppError::too_many(format!(
                                "Section security locked due to too many failed attempts. Try again in {rem}s."
                            )));
                        }
                    }
                    if let Some(ref tid) = body.target_id {
                        if let Ok(cfgs) = sec.get_document("sectionConfigs") {
                            if let Ok(t_cfg) = cfgs.get_document(tid) {
                                if t_cfg.get_bool("biometricEnabled").ok() == Some(false) {
                                    return Err(AppError::forbidden(
                                        "Biometric authentication is disabled for this section",
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            let mut cred_ids: Vec<String> = Vec::new();
            if let Some(bio_doc) = bio {
                if let Ok(arr) = bio_doc.get_array("credentials") {
                    for item in arr {
                        if let Bson::Document(d) = item {
                            if let Ok(cid) = d.get_str("credentialId") {
                                if !cid.is_empty() {
                                    cred_ids.push(cid.to_string());
                                }
                            }
                        }
                    }
                }
                if cred_ids.is_empty() {
                    if let Ok(cid) = bio_doc.get_str("credentialId") {
                        if !cid.is_empty() {
                            cred_ids.push(cid.to_string());
                        }
                    }
                }
            }

            if cred_ids.is_empty() {
                return Err(AppError::bad_request(
                    "Biometric authentication is not enrolled on this account",
                ));
            }

            let challenge_bytes = hex::decode(generate_random_hex(32))
                .map_err(|e| AppError::internal(e.to_string()))?;
            let challenge = BASE64_URL.encode(&challenge_bytes);
            let now = now_bson();
            let expires = BsonDateTime::from_millis(Utc::now().timestamp_millis() + 2 * 60 * 1000);
            let scoped_email = format!("{email}:{scope}");

            let tokens_col = state.db.col("verificationtokens");
            tokens_col
                .delete_many(doc! { "email": &scoped_email, "type": "webauthn_auth_challenge" })
                .await?;
            tokens_col
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "email": &scoped_email,
                    "token": &challenge,
                    "type": "webauthn_auth_challenge",
                    "expires": expires,
                    "attempts": 0_i32,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await?;

            Ok(Json(json!({
                "success": true,
                "challenge": challenge,
                "credentialId": cred_ids[0],
                "credentialIds": cred_ids,
            })))
        }
        "verify" | "verify_assertion" => {
            let res = run_biometric_assertion(
                &state,
                &auth_user.id,
                user_oid,
                body.auth_data.as_deref().unwrap_or(""),
                body.client_data_json.as_deref().unwrap_or(""),
                body.signature.as_deref().unwrap_or(""),
                body.scope.as_deref().unwrap_or(""),
                body.target_id.as_deref(),
                body.credential_id.as_deref(),
            )
            .await?;
            Ok(Json(res))
        }
        "update_settings" => {
            verify_app_security_password(
                &state.db,
                user_oid,
                body.verification_password.as_deref().unwrap_or(""),
                true,
                false,
            )
            .await
            .map_err(AppError::bad_request)?;

            let settings = body
                .settings
                .ok_or_else(|| AppError::bad_request("settings object is required"))?;
            let mut set_doc = Document::new();
            if let Some(v) = settings.is_enabled {
                set_doc.insert("preferences.biometricSettings.isEnabled", v);
            }
            if let Some(v) = settings.require_for_vault {
                set_doc.insert("preferences.biometricSettings.requireForVault", v);
            }
            if let Some(v) = settings.require_for_sections {
                set_doc.insert("preferences.biometricSettings.requireForSections", v);
            }
            if let Some(v) = settings.require_for_app_lock {
                set_doc.insert("preferences.biometricSettings.requireForAppLock", v);
            }
            if let Some(v) = settings.allow_password_fallback {
                set_doc.insert("preferences.biometricSettings.allowPasswordFallback", v);
            }
            if let Some(v) = settings.strict_shared_device_protection {
                set_doc.insert(
                    "preferences.biometricSettings.strictSharedDeviceProtection",
                    v,
                );
            }
            if let Some(v) = settings.auto_prompt_app_lock {
                set_doc.insert("preferences.biometricSettings.autoPromptAppLock", v);
            }
            if let Some(v) = settings.auto_prompt_vault {
                set_doc.insert("preferences.biometricSettings.autoPromptVault", v);
            }

            if !set_doc.is_empty() {
                set_doc.insert("updatedAt", now_bson());
                state
                    .db
                    .col("users")
                    .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
                    .await?;
            }
            Ok(Json(json!({ "success": true })))
        }
        _ => Err(AppError::bad_request("Unsupported biometric action")),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteBiometricParams {
    credential_id: Option<String>,
    verification_password: Option<String>,
}

async fn delete_biometric(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<DeleteBiometricParams>,
    body: Option<Json<DeleteBiometricParams>>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let cred_id = query
        .credential_id
        .or_else(|| body.as_ref().and_then(|b| b.credential_id.clone()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let verif_pw = query
        .verification_password
        .or_else(|| body.as_ref().and_then(|b| b.verification_password.clone()))
        .unwrap_or_default();

    verify_app_security_password(&state.db, user_oid, &verif_pw, true, false)
        .await
        .map_err(AppError::bad_request)?;

    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    if let Some(target_cid) = cred_id {
        let existing: Vec<Bson> = user
            .get_document("preferences")
            .ok()
            .and_then(|p| p.get_document("biometricSettings").ok())
            .and_then(|b| b.get_array("credentials").ok())
            .cloned()
            .unwrap_or_default();

        let remaining: Vec<Bson> = existing
            .into_iter()
            .filter(|item| {
                item.as_document()
                    .and_then(|d| d.get_str("credentialId").ok())
                    != Some(target_cid.as_str())
            })
            .collect();

        let is_still_enabled = !remaining.is_empty();
        let top = remaining.first().and_then(|b| b.as_document());
        let top_cid = top
            .and_then(|d| d.get_str("credentialId").ok())
            .map(|s| Bson::String(s.to_string()))
            .unwrap_or(Bson::Null);
        let top_pk = top
            .and_then(|d| d.get_str("publicKey").ok())
            .map(|s| Bson::String(s.to_string()))
            .unwrap_or(Bson::Null);
        let top_cnt = top.and_then(|d| d.get_i32("counter").ok()).unwrap_or(0);

        users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$set": {
                        "preferences.biometricSettings.credentials": remaining,
                        "preferences.biometricSettings.isEnabled": is_still_enabled,
                        "preferences.biometricSettings.credentialId": top_cid,
                        "preferences.biometricSettings.publicKey": top_pk,
                        "preferences.biometricSettings.counter": top_cnt,
                        "updatedAt": now_bson(),
                    }
                },
            )
            .await?;
    } else {
        users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$unset": {
                        "preferences.biometricSettings.publicKey": 1,
                        "preferences.biometricSettings.credentialId": 1,
                        "preferences.biometricSettings.counter": 1,
                        "preferences.biometricSettings.enrolledAt": 1,
                        "preferences.biometricSettings.credentials": 1,
                    },
                    "$set": {
                        "preferences.biometricSettings.isEnabled": false,
                        "updatedAt": now_bson(),
                    }
                },
            )
            .await?;
    }

    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// App Lock Endpoints
// ============================================================================

async fn get_app_lock_status(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! {
            "preferences.biometricSettings": 1,
            "preferences.appLockSettings": 1,
        })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let full = build_biometric_status_json(&user);
    Ok(Json(json!({
        "success": true,
        "appLockSettings": full.get("appLockSettings").cloned().unwrap_or(json!({})),
        "status": full,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppLockSettingsInput {
    is_enabled: Option<bool>,
    auth_method: Option<String>,
    timeout_minutes: Option<i32>,
    lock_on_background: Option<bool>,
    require_biometric_without_fallback: Option<bool>,
    strict_shared_device_mode: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppLockPostPayload {
    action: Option<String>,
    verification_password: Option<String>,
    password: Option<String>,
    pin: Option<String>,
    settings: Option<AppLockSettingsInput>,
}

async fn post_app_lock(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<AppLockPostPayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let action = body.action.as_deref().unwrap_or_else(|| {
        if body.pin.is_some() {
            "set_pin"
        } else if body.password.is_some() && body.settings.is_none() {
            "verify"
        } else {
            "update_settings"
        }
    });

    match action {
        "verify" | "verify_password" => {
            let pw = body.password.as_deref().unwrap_or("");
            if pw.is_empty() {
                return Err(AppError::bad_request("Password is required"));
            }
            verify_app_security_password(&state.db, user_oid, pw, true, true)
                .await
                .map_err(AppError::bad_request)?;
            let grant_token = sign_auth_grant(
                &auth_user.id,
                "app_lock",
                &state.config.nextauth_secret,
                5 * 60 * 1000,
            )?;
            Ok(Json(json!({
                "success": true,
                "grantToken": grant_token,
            })))
        }
        "set_pin" => {
            let pin = body.pin.as_deref().map(|s| s.trim()).unwrap_or("");
            if pin.len() < 4 {
                return Err(AppError::bad_request(
                    "App Lock passcode must be at least 4 characters",
                ));
            }
            if pin.len() > 64 {
                return Err(AppError::bad_request(
                    "App Lock passcode cannot exceed 64 characters",
                ));
            }
            verify_app_security_password(
                &state.db,
                user_oid,
                body.verification_password.as_deref().unwrap_or(""),
                true,
                false,
            )
            .await
            .map_err(AppError::bad_request)?;

            let hash = hash_password(pin)?;
            state
                .db
                .col("users")
                .update_one(
                    doc! { "_id": user_oid },
                    doc! { "$set": { "preferences.appLockSettings.appLockPinHash": hash, "updatedAt": now_bson() } },
                )
                .await?;
            Ok(Json(json!({ "success": true })))
        }
        "remove_pin" => {
            verify_app_security_password(
                &state.db,
                user_oid,
                body.verification_password.as_deref().unwrap_or(""),
                true,
                false,
            )
            .await
            .map_err(AppError::bad_request)?;

            state
                .db
                .col("users")
                .update_one(
                    doc! { "_id": user_oid },
                    doc! { "$set": { "preferences.appLockSettings.appLockPinHash": Bson::Null, "updatedAt": now_bson() } },
                )
                .await?;
            Ok(Json(json!({ "success": true })))
        }
        "update_settings" => {
            verify_app_security_password(
                &state.db,
                user_oid,
                body.verification_password.as_deref().unwrap_or(""),
                true,
                false,
            )
            .await
            .map_err(AppError::bad_request)?;

            let settings = body
                .settings
                .ok_or_else(|| AppError::bad_request("settings object is required"))?;
            let mut set_doc = Document::new();
            if let Some(v) = settings.is_enabled {
                set_doc.insert("preferences.appLockSettings.isEnabled", v);
            }
            if let Some(ref method) = settings.auth_method {
                if !["password", "biometric", "both"].contains(&method.as_str()) {
                    return Err(AppError::bad_request("Invalid authMethod"));
                }
                set_doc.insert("preferences.appLockSettings.authMethod", method.as_str());
            }
            if let Some(tm) = settings.timeout_minutes {
                if !(0..=1440).contains(&tm) {
                    return Err(AppError::bad_request(
                        "timeoutMinutes must be between 0 and 1440",
                    ));
                }
                set_doc.insert("preferences.appLockSettings.timeoutMinutes", tm);
            }
            if let Some(v) = settings.lock_on_background {
                set_doc.insert("preferences.appLockSettings.lockOnBackground", v);
            }
            if let Some(v) = settings.require_biometric_without_fallback {
                set_doc.insert(
                    "preferences.appLockSettings.requireBiometricWithoutFallback",
                    v,
                );
            }
            if let Some(v) = settings.strict_shared_device_mode {
                set_doc.insert("preferences.appLockSettings.strictSharedDeviceMode", v);
            }

            if !set_doc.is_empty() {
                set_doc.insert("updatedAt", now_bson());
                state
                    .db
                    .col("users")
                    .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
                    .await?;
            }
            Ok(Json(json!({ "success": true })))
        }
        _ => Err(AppError::bad_request("Unsupported app-lock action")),
    }
}

// ============================================================================
// Section Lock Endpoints
// ============================================================================

async fn verify_section_secret(
    db: &Db,
    user_oid: ObjectId,
    password: &str,
) -> Result<(), String> {
    if password.is_empty() {
        return Err("Password is required.".to_string());
    }
    let users_col = db.col("users");
    let user = users_col
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "preferences.sectionSecurity": 1 })
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "User not found".to_string())?;

    let sec = user
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("sectionSecurity").ok());

    let is_init = sec
        .and_then(|s| s.get_bool("isInitialized").ok())
        .unwrap_or(false);
    let pw_hash = sec
        .and_then(|s| s.get_str("passwordHash").ok())
        .filter(|s| !s.is_empty());

    if !is_init && pw_hash.is_none() {
        return Err("Section security password is not initialized yet.".to_string());
    }
    let Some(hash) = pw_hash else {
        return Err("Section security not configured".to_string());
    };

    let now_ms = Utc::now().timestamp_millis();
    if let Some(locked_dt) = sec.and_then(|s| s.get_datetime("lockedUntil").ok()) {
        if locked_dt.timestamp_millis() > now_ms {
            let rem = ((locked_dt.timestamp_millis() - now_ms) as f64 / 1000.0).ceil() as i64;
            return Err(format!(
                "Too many failed attempts. Section security locked for {rem} seconds."
            ));
        }
    }

    if !verify_password(password, hash) {
        let max_attempts = sec
            .and_then(|s| s.get_i32("maxFailedAttempts").ok())
            .unwrap_or(5);
        let lockout_secs = sec
            .and_then(|s| s.get_i32("lockoutDurationSeconds").ok())
            .unwrap_or(30);
        let current_failed = sec
            .and_then(|s| s.get_i32("failedAttempts").ok())
            .unwrap_or(0)
            + 1;

        if current_failed >= max_attempts {
            let locked_until =
                BsonDateTime::from_millis(now_ms + (lockout_secs as i64) * 1000);
            let _ = users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.sectionSecurity.failedAttempts": 0_i32,
                            "preferences.sectionSecurity.lockedUntil": locked_until,
                        }
                    },
                )
                .await;
            return Err(format!(
                "Too many failed attempts. Section security locked for {lockout_secs} seconds."
            ));
        }

        let _ = users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! { "$set": { "preferences.sectionSecurity.failedAttempts": current_failed } },
            )
            .await;
        return Err(format!(
            "Incorrect section password. {} attempts remaining.",
            max_attempts - current_failed
        ));
    }

    let had_failed = sec
        .and_then(|s| s.get_i32("failedAttempts").ok())
        .unwrap_or(0)
        > 0
        || sec
            .and_then(|s| s.get_datetime("lockedUntil").ok())
            .is_some();
    if had_failed {
        let _ = users_col
            .update_one(
                doc! { "_id": user_oid },
                doc! {
                    "$set": {
                        "preferences.sectionSecurity.failedAttempts": 0_i32,
                        "preferences.sectionSecurity.lockedUntil": Bson::Null,
                    }
                },
            )
            .await;
    }

    Ok(())
}

async fn get_section_lock_status(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! {
            "email": 1,
            "preferences.sectionSecurity": 1,
            "preferences.biometricSettings": 1,
        })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let prefs = user.get_document("preferences").ok();
    let sec = prefs.and_then(|p| p.get_document("sectionSecurity").ok());
    let bio = prefs.and_then(|p| p.get_document("biometricSettings").ok());

    let is_init = sec
        .map(|s| {
            s.get_bool("isInitialized").unwrap_or(false)
                || s.get_str("passwordHash")
                    .map(|p| !p.is_empty())
                    .unwrap_or(false)
        })
        .unwrap_or(false);

    let locked_sections: Vec<String> = sec
        .and_then(|s| s.get_array("lockedSections").ok())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let section_configs = sec
        .and_then(|s| s.get_document("sectionConfigs").ok())
        .map(doc_to_json)
        .unwrap_or_else(|| json!({}));

    let user_email = user
        .get_str("email")
        .ok()
        .map(mask_email)
        .filter(|s| !s.is_empty());

    let strict_shared = bio
        .and_then(|b| b.get_bool("strictSharedDeviceProtection").ok())
        .unwrap_or(false);

    Ok(Json(json!({
        "success": true,
        "isInitialized": is_init,
        "lockedSections": locked_sections,
        "sectionConfigs": section_configs,
        "userEmail": user_email,
        "strictSharedDeviceProtection": strict_shared,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionLockConfigInput {
    biometric_enabled: Option<bool>,
    auto_prompt_biometric: Option<bool>,
    lock_on_background: Option<bool>,
    timeout_minutes: Option<i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SectionLockPostPayload {
    action: Option<String>,
    password: Option<String>,
    account_password: Option<String>,
    current_password: Option<String>,
    new_password: Option<String>,
    section_id: Option<String>,
    should_lock: Option<bool>,
    config: Option<SectionLockConfigInput>,
    otp: Option<String>,
    auth_data: Option<String>,
    client_data_json: Option<String>,
    signature: Option<String>,
    credential_id: Option<String>,
}

async fn post_section_lock(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<SectionLockPostPayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let users_col = state.db.col("users");

    let action = body.action.as_deref().unwrap_or("verify");

    match action {
        "setup" => {
            let pw = body.password.as_deref().unwrap_or("");
            if pw.len() < 4 {
                return Err(AppError::bad_request(
                    "Password must be at least 4 characters long",
                ));
            }
            let user = users_col
                .find_one(doc! { "_id": user_oid })
                .projection(doc! { "passwordHash": 1, "preferences.sectionSecurity": 1 })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;

            let existing_sec = user
                .get_document("preferences")
                .ok()
                .and_then(|p| p.get_document("sectionSecurity").ok());
            if existing_sec
                .and_then(|s| s.get_bool("isInitialized").ok())
                .unwrap_or(false)
                && existing_sec
                    .and_then(|s| s.get_str("passwordHash").ok())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false)
            {
                return Err(AppError::conflict(
                    "Section security password is already initialized. Use Change Password or Reset via OTP.",
                ));
            }

            if let Ok(acc_hash) = user.get_str("passwordHash") {
                if !acc_hash.is_empty() {
                    let acc_pw = body.account_password.as_deref().unwrap_or("");
                    if acc_pw.is_empty() || !verify_password(acc_pw, acc_hash) {
                        return Err(AppError::bad_request("Incorrect account login password"));
                    }
                }
            }

            let hash = hash_password(pw)?;
            users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.sectionSecurity.isInitialized": true,
                            "preferences.sectionSecurity.passwordHash": hash,
                            "preferences.sectionSecurity.failedAttempts": 0_i32,
                            "preferences.sectionSecurity.lockedUntil": Bson::Null,
                            "updatedAt": now_bson(),
                        }
                    },
                )
                .await?;
            Ok(Json(json!({ "success": true })))
        }
        "change_password" => {
            let cur_pw = body.current_password.as_deref().unwrap_or("");
            let new_pw = body.new_password.as_deref().unwrap_or("");
            if new_pw.len() < 4 {
                return Err(AppError::bad_request(
                    "New password must be at least 4 characters long",
                ));
            }
            verify_section_secret(&state.db, user_oid, cur_pw)
                .await
                .map_err(AppError::bad_request)?;

            let hash = hash_password(new_pw)?;
            users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.sectionSecurity.passwordHash": hash,
                            "preferences.sectionSecurity.failedAttempts": 0_i32,
                            "preferences.sectionSecurity.lockedUntil": Bson::Null,
                            "updatedAt": now_bson(),
                        }
                    },
                )
                .await?;
            Ok(Json(json!({ "success": true })))
        }
        "toggle" => {
            let section_id = body
                .section_id
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("sectionId is required"))?;
            let should_lock = body
                .should_lock
                .ok_or_else(|| AppError::bad_request("shouldLock is required"))?;
            let pw = body.password.as_deref().unwrap_or("");
            if pw.is_empty() {
                return Err(AppError::bad_request(
                    "Password is required to lock or unlock sections.",
                ));
            }

            let user = users_col
                .find_one(doc! { "_id": user_oid })
                .projection(doc! { "preferences.sectionSecurity": 1 })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let sec = user
                .get_document("preferences")
                .ok()
                .and_then(|p| p.get_document("sectionSecurity").ok());
            let is_init = sec.and_then(|s| s.get_bool("isInitialized").ok()).unwrap_or(false);
            let has_hash = sec
                .and_then(|s| s.get_str("passwordHash").ok())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            if !is_init || !has_hash {
                return Err(AppError::bad_request(
                    "Please set up a section security password first before locking sections.",
                ));
            }

            verify_section_secret(&state.db, user_oid, pw)
                .await
                .map_err(AppError::bad_request)?;

            if should_lock {
                users_col
                    .update_one(
                        doc! { "_id": user_oid },
                        doc! { "$addToSet": { "preferences.sectionSecurity.lockedSections": section_id } },
                    )
                    .await?;
            } else {
                users_col
                    .update_one(
                        doc! { "_id": user_oid },
                        doc! { "$pull": { "preferences.sectionSecurity.lockedSections": section_id } },
                    )
                    .await?;
            }

            let updated = users_col
                .find_one(doc! { "_id": user_oid })
                .projection(doc! { "preferences.sectionSecurity.lockedSections": 1 })
                .await?
                .unwrap_or(user);
            let locked_sections: Vec<String> = updated
                .get_document("preferences")
                .ok()
                .and_then(|p| p.get_document("sectionSecurity").ok())
                .and_then(|s| s.get_array("lockedSections").ok())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();

            Ok(Json(json!({
                "success": true,
                "lockedSections": locked_sections,
            })))
        }
        "verify" => {
            let pw = body.password.as_deref().unwrap_or("");
            verify_section_secret(&state.db, user_oid, pw)
                .await
                .map_err(AppError::bad_request)?;
            Ok(Json(json!({ "success": true })))
        }
        "update_config" => {
            let section_id = body
                .section_id
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("sectionId is required"))?;
            let cfg = body
                .config
                .ok_or_else(|| AppError::bad_request("config is required"))?;
            let pw = body.password.as_deref().unwrap_or("");
            verify_section_secret(&state.db, user_oid, pw)
                .await
                .map_err(AppError::bad_request)?;

            let mut set_doc = Document::new();
            if let Some(v) = cfg.biometric_enabled {
                set_doc.insert(
                    format!("preferences.sectionSecurity.sectionConfigs.{section_id}.biometricEnabled"),
                    v,
                );
            }
            if let Some(v) = cfg.auto_prompt_biometric {
                set_doc.insert(
                    format!("preferences.sectionSecurity.sectionConfigs.{section_id}.autoPromptBiometric"),
                    v,
                );
            }
            if let Some(v) = cfg.lock_on_background {
                set_doc.insert(
                    format!("preferences.sectionSecurity.sectionConfigs.{section_id}.lockOnBackground"),
                    v,
                );
            }
            if let Some(tm) = cfg.timeout_minutes {
                if !(0..=1440).contains(&tm) {
                    return Err(AppError::bad_request(
                        "timeoutMinutes must be between 0 and 1440",
                    ));
                }
                set_doc.insert(
                    format!("preferences.sectionSecurity.sectionConfigs.{section_id}.timeoutMinutes"),
                    tm,
                );
            }

            if !set_doc.is_empty() {
                set_doc.insert("updatedAt", now_bson());
                users_col
                    .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
                    .await?;
            }
            Ok(Json(json!({ "success": true })))
        }
        "send_reset_otp" => {
            let user = users_col
                .find_one(doc! { "_id": user_oid })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let raw_email = user
                .get_str("email")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("User email not found"))?;
            let email = raw_email.trim().to_lowercase();

            let tokens_col = state.db.col("verificationtokens");
            let cutoff = BsonDateTime::from_millis(Utc::now().timestamp_millis() - 60_000);
            if tokens_col
                .find_one(doc! {
                    "email": &email,
                    "type": "section_lock_reset",
                    "createdAt": { "$gt": cutoff }
                })
                .await?
                .is_some()
            {
                return Err(AppError::too_many(
                    "Please wait 60 seconds before requesting another verification code.",
                ));
            }

            let otp = rand::thread_rng().gen_range(100_000..=999_999).to_string();
            let now = now_bson();
            let expires = BsonDateTime::from_millis(Utc::now().timestamp_millis() + 15 * 60 * 1000);

            tokens_col
                .delete_many(doc! { "email": &email, "type": "section_lock_reset" })
                .await?;
            tokens_col
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "email": &email,
                    "token": &otp,
                    "type": "section_lock_reset",
                    "expires": expires,
                    "attempts": 0_i32,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await?;

            if state.config.resend_api_key.is_empty() {
                tracing::warn!("[DEV MODE] Section Lock reset OTP for {} is: {}", email, otp);
            }

            let html = format!(
                r#"<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 500px; margin: 0 auto; background: #0b0f19; color: #f1f5f9; padding: 36px; border-radius: 20px; border: 1px solid rgba(56, 189, 248, 0.2);">
                  <h2 style="text-align: center; color: #f8fafc;">Section Password Reset</h2>
                  <p style="text-align: center; color: #94a3b8;">Use this 6-digit code to reset your section security password:</p>
                  <div style="background: rgba(15, 23, 42, 0.8); border-radius: 14px; padding: 24px; text-align: center;">
                    <div style="font-size: 38px; font-weight: 800; letter-spacing: 8px; color: #38bdf8; font-family: monospace;">{otp}</div>
                    <p style="color: #64748b; font-size: 12px;">Valid for 15 minutes</p>
                  </div>
                </div>"#
            );

            send_email(
                &state.http,
                &state.config,
                raw_email,
                "Manageo — Section Security Verification Code",
                &html,
                Some(&format!("Your Manageo section lock reset code is: {otp}")),
            )
            .await
            .map_err(|e| AppError::internal(format!("Failed to send verification code: {e}")))?;

            Ok(Json(json!({
                "success": true,
                "message": format!("Verification code sent to {}", mask_email(raw_email)),
            })))
        }
        "reset_password" => {
            let otp = body.otp.as_deref().map(|s| s.trim()).unwrap_or("");
            let acc_pw = body.account_password.as_deref().unwrap_or("");
            let new_pw = body.new_password.as_deref().unwrap_or("");
            if otp.is_empty() {
                return Err(AppError::bad_request("Verification code is required"));
            }
            if new_pw.len() < 4 {
                return Err(AppError::bad_request(
                    "New password must be at least 4 characters long",
                ));
            }

            let user = users_col
                .find_one(doc! { "_id": user_oid })
                .await?
                .ok_or_else(|| AppError::not_found("User not found"))?;
            let email = user
                .get_str("email")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::not_found("User not found"))?
                .to_lowercase();
            let acc_hash = user
                .get_str("passwordHash")
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("Website account password is not set"))?;

            let tokens_col = state.db.col("verificationtokens");
            let now = now_bson();
            let token_rec = tokens_col
                .find_one(doc! {
                    "email": &email,
                    "type": "section_lock_reset",
                    "expires": { "$gt": now }
                })
                .await?
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Invalid or expired verification code. Please request a new one.",
                    )
                })?;

            if token_rec.get_str("token").ok() != Some(otp) {
                let attempts = token_rec.get_i32("attempts").unwrap_or(0) + 1;
                let tid = token_rec
                    .get_object_id("_id")
                    .map_err(|_| AppError::internal("Invalid token ID"))?;
                if attempts >= 5 {
                    let _ = tokens_col.delete_one(doc! { "_id": tid }).await;
                    return Err(AppError::bad_request(
                        "Too many incorrect verification attempts. Code has been invalidated.",
                    ));
                }
                tokens_col
                    .update_one(doc! { "_id": tid }, doc! { "$set": { "attempts": attempts } })
                    .await?;
                return Err(AppError::bad_request(format!(
                    "Invalid verification code. {} attempts remaining.",
                    5 - attempts
                )));
            }

            if !verify_password(acc_pw, acc_hash) {
                return Err(AppError::bad_request("Incorrect account login password"));
            }

            let new_hash = hash_password(new_pw)?;
            users_col
                .update_one(
                    doc! { "_id": user_oid },
                    doc! {
                        "$set": {
                            "preferences.sectionSecurity.isInitialized": true,
                            "preferences.sectionSecurity.passwordHash": new_hash,
                            "preferences.sectionSecurity.failedAttempts": 0_i32,
                            "preferences.sectionSecurity.lockedUntil": Bson::Null,
                            "updatedAt": now,
                        }
                    },
                )
                .await?;

            tokens_col
                .delete_many(doc! { "email": &email, "type": "section_lock_reset" })
                .await?;

            Ok(Json(json!({ "success": true })))
        }
        "unlock_biometrics" => {
            let section_id = body
                .section_id
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::bad_request("sectionId is required"))?;
            let res = run_biometric_assertion(
                &state,
                &auth_user.id,
                user_oid,
                body.auth_data.as_deref().unwrap_or(""),
                body.client_data_json.as_deref().unwrap_or(""),
                body.signature.as_deref().unwrap_or(""),
                "section",
                Some(section_id),
                body.credential_id.as_deref(),
            )
            .await?;
            Ok(Json(res))
        }
        _ => Err(AppError::bad_request("Unsupported section-lock action")),
    }
}

// ============================================================================
// Module Check & Bootstrap
// ============================================================================

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModuleCheckQuery {
    module_id: Option<String>,
}

async fn check_module(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Query(query): Query<ModuleCheckQuery>,
) -> AppResult<Json<Value>> {
    let module_id = query
        .module_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("moduleId query parameter is required"))?;

    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "preferences.modules": 1 })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let user_modules = extract_user_modules_map(&user_doc);
    let (enabled, implemented) = is_module_enabled(module_id, &user_modules);

    Ok(Json(json!({
        "success": true,
        "moduleId": module_id,
        "enabled": enabled,
        "implemented": implemented,
    })))
}

async fn bootstrap(
    State(state): State<AppState>,
    auth_user: AuthUser,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&auth_user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let requested_ws = auth_user
        .active_workspace_id
        .clone()
        .or_else(|| extract_active_ws_cookie(&headers));

    let user_fut = async { state.db.col("users").find_one(doc! { "_id": user_oid }).await };
    let ws_fut =
        get_active_workspace_info_for_user(&state.db, &auth_user.id, requested_ws.as_deref());
    let unread_fut = async {
        state
            .db
            .col("supporttickets")
            .count_documents(doc! { "userId": user_oid, "userHasUnread": true })
            .await
    };

    let (user_res, ws_res, unread_res) = tokio::join!(user_fut, ws_fut, unread_fut);
    let user_doc = user_res?.ok_or_else(|| AppError::not_found("User not found"))?;
    let (workspaces, active_workspace) = ws_res?;
    let unread_support_count = unread_res.unwrap_or(0);

    let is_platform_admin = user_doc.get_bool("isPlatformAdmin").unwrap_or(false);
    let is_support_team = user_doc.get_bool("isSupportTeam").unwrap_or(false);
    let user_modules_map = extract_user_modules_map(&user_doc);

    let active_ws_oid = active_workspace
        .as_ref()
        .and_then(|w| w.get("_id").and_then(|v| v.as_str()))
        .and_then(parse_oid);

    let nav_fut = async {
        if let Some(ws_oid) = active_ws_oid {
            resolve_navigation_for_user(&state.db, &auth_user.id, ws_oid, &user_modules_map).await
        } else {
            Ok(Vec::new())
        }
    };

    let staff_unread_fut = async {
        if is_platform_admin || is_support_team {
            state
                .db
                .col("supporttickets")
                .count_documents(doc! {
                    "staffHasUnread": true,
                    "status": { "$in": ["open", "in_progress"] }
                })
                .await
                .unwrap_or(0)
        } else {
            0
        }
    };

    let (nav_res, staff_unread_support_count) = tokio::join!(nav_fut, staff_unread_fut);
    let nav_groups = nav_res.unwrap_or_default();

    let mut safe_user = sanitize_user_for_client(&user_doc);
    if let Some(obj) = safe_user.as_object_mut() {
        obj.insert(
            "avatarUrl".to_string(),
            json!(resolve_user_avatar_url(&user_doc)),
        );
    }

    Ok(Json(json!({
        "success": true,
        "user": safe_user,
        "activeWorkspace": active_workspace,
        "workspaces": workspaces,
        "navGroups": nav_groups,
        "unreadSupportCount": unread_support_count,
        "staffUnreadSupportCount": staff_unread_support_count,
    })))
}

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use rand::Rng;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{mint_jwt, AuthUser};
use crate::bson_helpers::{get_id_string, now_bson, parse_oid, sanitize_user_for_client};
use crate::crypto::{hash_password, verify_password};
use crate::error::{AppError, AppResult};
use crate::services::email::send_email;
use crate::services::realtime_hub::resolve_user_avatar_url;
use crate::services::workspace::{ensure_personal_workspace, get_default_permissions, Role};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/login", post(login))
        .route("/api/auth/google-sync", post(google_sync))
        .route("/api/auth/register/send-otp", post(register_send_otp))
        .route("/api/auth/register", post(register))
        .route("/api/auth/forgot-password", post(forgot_password))
        .route("/api/auth/reset-password", post(reset_password))
        .route(
            "/api/comm/mobile-auth",
            get(mobile_auth_get).post(mobile_auth_post),
        )
}

fn err_response(status: StatusCode, msg: impl Into<String>) -> Response {
    let message = msg.into();
    (
        status,
        Json(json!({
            "success": false,
            "error": message,
            "message": message,
        })),
    )
        .into_response()
}

fn is_valid_email(email: &str) -> bool {
    let trimmed = email.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) || trimmed.len() > 254 {
        return false;
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return false;
    };
    !local.is_empty() && !domain.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.')
}

fn generate_otp_6() -> String {
    let code: u32 = rand::thread_rng().gen_range(100_000..=999_999);
    code.to_string()
}

fn build_comm_settings_json(user_doc: &Document) -> Value {
    let comm_raw = user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("commSettings").ok());

    let ringtone = comm_raw
        .and_then(|c| c.get_str("ringtone").ok())
        .filter(|s| !s.is_empty())
        .unwrap_or("manageo_chime");

    let ringtone_volume = comm_raw
        .and_then(|c| match c.get("ringtoneVolume") {
            Some(Bson::Double(v)) => Some(*v),
            Some(Bson::Int32(v)) => Some(*v as f64),
            Some(Bson::Int64(v)) => Some(*v as f64),
            _ => None,
        })
        .unwrap_or(0.8);

    let mute_message_chime = comm_raw
        .and_then(|c| c.get_bool("muteMessageChime").ok())
        .unwrap_or(false);

    let mut obj = serde_json::Map::new();
    obj.insert("ringtone".to_string(), json!(ringtone));
    obj.insert("ringtoneVolume".to_string(), json!(ringtone_volume));
    obj.insert("muteMessageChime".to_string(), json!(mute_message_chime));

    for field in [
        "customRingtoneUrl",
        "customRingtonePublicId",
        "customRingtoneName",
    ] {
        if let Some(val) = comm_raw
            .and_then(|c| c.get_str(field).ok())
            .filter(|s| !s.is_empty())
        {
            obj.insert(field.to_string(), json!(val));
        }
    }

    Value::Object(obj)
}

fn mint_user_jwt(state: &AppState, user_doc: &Document, ttl_seconds: i64) -> AppResult<String> {
    let user_id = get_id_string(user_doc, "_id")
        .ok_or_else(|| AppError::internal("Invalid user ID"))?;
    let name = user_doc.get_str("name").unwrap_or("Manageo User");
    let email = user_doc.get_str("email").unwrap_or("");
    let is_platform_admin = user_doc.get_bool("isPlatformAdmin").unwrap_or(false);
    let is_support_team = user_doc.get_bool("isSupportTeam").unwrap_or(false);
    let prefs = user_doc.get_document("preferences").ok();
    let language = prefs
        .and_then(|p| p.get_str("language").ok())
        .unwrap_or("en");
    let timezone = prefs
        .and_then(|p| p.get_str("timezone").ok())
        .unwrap_or("UTC");
    let account_type = user_doc.get_str("accountType").unwrap_or("individual");

    mint_jwt(
        &state.config.nextauth_secret,
        &user_id,
        name,
        email,
        is_platform_admin,
        is_support_team,
        Some(language),
        Some(account_type),
        Some(timezone),
        ttl_seconds,
    )
}

#[derive(Deserialize)]
struct LoginRequest {
    email: Option<String>,
    password: Option<String>,
}

async fn login(
    State(state): State<AppState>,
    Json(body): Json<LoginRequest>,
) -> AppResult<Json<Value>> {
    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let password = body.password.unwrap_or_default();

    if !is_valid_email(&email) || password.is_empty() {
        return Err(AppError::bad_request("Email and password are required"));
    }
    if !state.check_rate_limit(&format!("login:{email}"), 12, 300) {
        return Err(AppError::too_many(
            "Too many login attempts. Please wait a few minutes and try again.",
        ));
    }

    let user = state
        .db
        .col("users")
        .find_one(doc! { "email": &email })
        .await?
        .ok_or_else(|| AppError::unauthorized("Invalid email or password"))?;

    let password_hash = user
        .get_str("passwordHash")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("Invalid email or password"))?;

    if !verify_password(&password, password_hash) {
        return Err(AppError::unauthorized("Invalid email or password"));
    }

    if user.get_bool("isSuspended").unwrap_or(false)
        || user.get_str("status").unwrap_or("active") == "suspended"
    {
        return Err(AppError::forbidden("Account is suspended"));
    }

    let user_id = get_id_string(&user, "_id")
        .ok_or_else(|| AppError::internal("User record missing ID"))?;

    ensure_personal_workspace(&state.db, &user_id).await?;

    let token = mint_user_jwt(&state, &user, 30 * 24 * 3600)?;
    let safe_user = sanitize_user_for_client(&user);

    Ok(Json(json!({
        "success": true,
        "token": token,
        "user": safe_user,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleSyncRequest {
    email: Option<String>,
    name: Option<String>,
    image: Option<String>,
    avatar_url: Option<String>,
}

async fn google_sync(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<GoogleSyncRequest>,
) -> AppResult<Json<Value>> {
    let secret_hdr = headers
        .get("x-internal-secret")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();

    if secret_hdr.is_empty() || secret_hdr != state.config.nextauth_secret {
        return Err(AppError::unauthorized("Unauthorized internal request"));
    }

    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    if !is_valid_email(&email) {
        return Err(AppError::bad_request("Valid email is required"));
    }

    let users_col = state.db.col("users");
    let now = now_bson();
    let incoming_image = body
        .image
        .as_deref()
        .or(body.avatar_url.as_deref())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut user_doc = users_col.find_one(doc! { "email": &email }).await?;

    if user_doc.is_none() {
        let user_oid = ObjectId::new();
        let display_name = body
            .name
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("User");

        let mut new_user = doc! {
            "_id": user_oid,
            "name": display_name,
            "email": &email,
            "provider": "google",
            "emailVerified": now,
            "accountType": "individual",
            "preferences": {
                "language": "en",
                "timezone": "UTC",
                "currency": "BDT",
                "theme": "system",
                "modules": {},
            },
            "subscription": {
                "plan": "free",
                "status": "active",
            },
            "isPlatformAdmin": false,
            "isSupportTeam": false,
            "isSuspended": false,
            "status": "active",
            "createdAt": now,
            "updatedAt": now,
        };
        if let Some(ref img) = incoming_image {
            new_user.insert("image", img);
        }

        users_col.insert_one(new_user.clone()).await?;
        ensure_personal_workspace(&state.db, &user_oid.to_hex()).await?;
        user_doc = Some(new_user);
    } else if let Some(ref existing) = user_doc {
        if existing.get_bool("isSuspended").unwrap_or(false)
            || existing.get_str("status").unwrap_or("active") == "suspended"
        {
            return Err(AppError::forbidden("Account is suspended"));
        }

        let user_oid = existing
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid user ID"))?;
        let mut set_doc = Document::new();

        if existing.get("emailVerified").is_none() || existing.get("emailVerified") == Some(&Bson::Null) {
            set_doc.insert("emailVerified", now);
        }

        match existing.get_str("provider") {
            Ok(p) if !p.is_empty() => {
                if !p.contains("google") {
                    set_doc.insert("provider", format!("{p},google"));
                }
            }
            _ => {
                set_doc.insert("provider", "google");
            }
        }

        if let Some(ref img) = incoming_image {
            let has_img = existing
                .get_str("image")
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            if !has_img {
                set_doc.insert("image", img);
            }
        }

        if !set_doc.is_empty() {
            set_doc.insert("updatedAt", now);
            users_col
                .update_one(doc! { "_id": user_oid }, doc! { "$set": set_doc })
                .await?;
            user_doc = users_col.find_one(doc! { "_id": user_oid }).await?;
        }

        ensure_personal_workspace(&state.db, &user_oid.to_hex()).await?;
    }

    let final_user = user_doc.ok_or_else(|| AppError::internal("Failed to sync Google user"))?;
    let token = mint_user_jwt(&state, &final_user, 30 * 24 * 3600)?;
    let mut safe_user = sanitize_user_for_client(&final_user);
    if let Some(obj) = safe_user.as_object_mut() {
        if let Some(id_val) = obj.get("_id").cloned() {
            obj.insert("id".to_string(), id_val);
        }
        let prefs = final_user.get_document("preferences").ok();
        obj.insert(
            "language".to_string(),
            json!(prefs.and_then(|p| p.get_str("language").ok()).unwrap_or("en")),
        );
        obj.insert(
            "timezone".to_string(),
            json!(prefs.and_then(|p| p.get_str("timezone").ok()).unwrap_or("UTC")),
        );
    }

    Ok(Json(json!({
        "success": true,
        "user": safe_user,
        "token": token,
    })))
}

#[derive(Deserialize)]
struct SendOtpRequest {
    email: Option<String>,
    name: Option<String>,
}

async fn register_send_otp(
    State(state): State<AppState>,
    Json(body): Json<SendOtpRequest>,
) -> Response {
    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();

    if !is_valid_email(&email) {
        return err_response(StatusCode::BAD_REQUEST, "Please provide a valid email address");
    }
    if !state.check_rate_limit(&format!("reg_otp:{email}"), 5, 900) {
        return err_response(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many verification code requests. Please try again later.",
        );
    }

    match state
        .db
        .col("users")
        .find_one(doc! { "email": &email })
        .await
    {
        Ok(Some(_)) => {
            return err_response(
                StatusCode::CONFLICT,
                "An account with this email already exists. Please sign in instead.",
            );
        }
        Err(e) => {
            tracing::error!("register_send_otp user lookup error: {e}");
            return err_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to process verification request. Please try again.",
            );
        }
        Ok(None) => {}
    }

    let tokens_col = state.db.col("verificationtokens");
    let cooldown_cutoff = BsonDateTime::from_millis(Utc::now().timestamp_millis() - 60_000);
    if let Ok(Some(recent)) = tokens_col
        .find_one(doc! {
            "email": &email,
            "type": "verify",
            "createdAt": { "$gt": cooldown_cutoff }
        })
        .await
    {
        let created_ms = recent
            .get_datetime("createdAt")
            .map(|dt| dt.timestamp_millis())
            .unwrap_or_else(|_| Utc::now().timestamp_millis());
        let elapsed = ((Utc::now().timestamp_millis() - created_ms) / 1000).max(0);
        let remaining = (60 - elapsed).max(1);
        return err_response(
            StatusCode::TOO_MANY_REQUESTS,
            format!("Please wait {remaining}s before requesting a new code."),
        );
    }

    let otp = generate_otp_6();
    let now = now_bson();
    let expires = BsonDateTime::from_millis(Utc::now().timestamp_millis() + 10 * 60 * 1000);

    let _ = tokens_col
        .delete_many(doc! { "email": &email, "type": "verify" })
        .await;

    if let Err(e) = tokens_col
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "email": &email,
            "token": &otp,
            "type": "verify",
            "expires": expires,
            "attempts": 0_i32,
            "createdAt": now,
            "updatedAt": now,
        })
        .await
    {
        tracing::error!("register_send_otp token insert error: {e}");
        return err_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to process verification request. Please try again.",
        );
    }

    let greeting = body
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|n| format!("Hello <strong style=\"color: #ffffff;\">{n}</strong>,<br/>"))
        .unwrap_or_else(|| "Hello,<br/>".to_string());

    let html = format!(
        r#"<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 500px; margin: 0 auto; background-color: #030712; color: #e2e8f0; padding: 40px 24px; border-radius: 16px; border: 1px solid #1e293b;">
          <div style="text-align: center; margin-bottom: 24px;">
            <span style="display: inline-block; color: #7dd3fc; font-size: 22px; font-weight: 800; letter-spacing: 2px;">MANAGEO</span>
          </div>
          <div style="background-color: #0c1322; border: 1px solid #1e293b; border-radius: 14px; padding: 28px; text-align: center;">
            <h2 style="color: #ffffff; font-size: 20px; font-weight: 700; margin: 0 0 12px 0;">Verify Your Email Address</h2>
            <p style="color: #94a3b8; font-size: 14px; line-height: 1.5; margin: 0 0 24px 0;">
              {greeting}
              Use the 6-digit verification code below to complete your registration on Manageo.
            </p>
            <div style="background-color: #030712; border: 1px solid #0284c7; border-radius: 12px; padding: 20px; margin-bottom: 20px; display: inline-block; min-width: 240px;">
              <div style="font-size: 36px; font-weight: 800; letter-spacing: 0.35em; color: #38bdf8; font-family: ui-monospace, Menlo, Monaco, Consolas, monospace; text-indent: 0.35em;">
                {otp}
              </div>
              <p style="color: #64748b; font-size: 12px; margin: 8px 0 0 0;">Expires in 10 minutes</p>
            </div>
            <p style="color: #64748b; font-size: 13px; line-height: 1.4; margin: 0;">
              If you did not sign up for Manageo, you can safely ignore this email.
            </p>
          </div>
        </div>"#
    );

    if state.config.resend_api_key.is_empty() {
        tracing::warn!("[DEV MODE] Verification OTP for {} is: {}", email, otp);
    }

    if let Err(err) = send_email(
        &state.http,
        &state.config,
        &email,
        "Manageo — Email Verification Code",
        &html,
        Some(&format!("Your Manageo verification code is: {otp}. It expires in 10 minutes.")),
    )
    .await
    {
        tracing::error!("register_send_otp email delivery failed: {err}");
        return err_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not send verification email. Please check your email address or try again later.",
        );
    }

    (
        StatusCode::OK,
        Json(json!({
            "success": true,
            "message": "Verification code sent to your email address."
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterRequest {
    name: Option<String>,
    email: Option<String>,
    password: Option<String>,
    timezone: Option<String>,
    account_type: Option<String>,
    otp: Option<String>,
}

async fn register(
    State(state): State<AppState>,
    Json(body): Json<RegisterRequest>,
) -> Response {
    let name = body.name.as_deref().map(|s| s.trim()).unwrap_or("");
    if name.is_empty() {
        return err_response(StatusCode::BAD_REQUEST, "Name is required");
    }

    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    if !is_valid_email(&email) {
        return err_response(StatusCode::BAD_REQUEST, "Invalid email address");
    }

    let password = body.password.unwrap_or_default();
    if password.len() < 6 {
        return err_response(
            StatusCode::BAD_REQUEST,
            "Password must be at least 6 characters",
        );
    }

    let account_type = match body.account_type.as_deref() {
        Some("team_owner") => "team_owner",
        Some("individual") | None => "individual",
        Some(_) => return err_response(StatusCode::BAD_REQUEST, "Invalid accountType"),
    };

    let otp = body.otp.as_deref().map(|s| s.trim()).unwrap_or("");
    if otp.is_empty() {
        return err_response(StatusCode::BAD_REQUEST, "Verification code is required");
    }
    if otp.len() != 6 {
        return err_response(
            StatusCode::BAD_REQUEST,
            "Verification code must be 6 digits",
        );
    }

    let users_col = state.db.col("users");
    match users_col.find_one(doc! { "email": &email }).await {
        Ok(Some(_)) => return err_response(StatusCode::CONFLICT, "Email already in use"),
        Err(e) => {
            tracing::error!("register user lookup error: {e}");
            return err_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to create your account right now. Please try again.",
            );
        }
        Ok(None) => {}
    }

    let tokens_col = state.db.col("verificationtokens");
    let now = now_bson();
    match tokens_col
        .find_one(doc! {
            "email": &email,
            "type": "verify",
            "expires": { "$gt": now }
        })
        .await
    {
        Ok(Some(rec)) => {
            let stored_token = rec.get_str("token").unwrap_or("");
            if stored_token != otp {
                let attempts = rec.get_i32("attempts").unwrap_or(0) + 1;
                if let Ok(rec_oid) = rec.get_object_id("_id") {
                    if attempts >= 5 {
                        let _ = tokens_col.delete_one(doc! { "_id": rec_oid }).await;
                        return err_response(
                            StatusCode::TOO_MANY_REQUESTS,
                            "Too many incorrect verification attempts. Please request a new code.",
                        );
                    }
                    let _ = tokens_col
                        .update_one(
                            doc! { "_id": rec_oid },
                            doc! { "$set": { "attempts": attempts } },
                        )
                        .await;
                }
                return err_response(
                    StatusCode::BAD_REQUEST,
                    "Invalid verification code. Please check and try again.",
                );
            }
        }
        Ok(None) => {
            return err_response(
                StatusCode::BAD_REQUEST,
                "Invalid or expired verification code. Please request a new code.",
            );
        }
        Err(e) => {
            tracing::error!("register token lookup error: {e}");
            return err_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to create your account right now. Please try again.",
            );
        }
    }

    let password_hash = match hash_password(&password) {
        Ok(h) => h,
        Err(e) => {
            tracing::error!("register password hash error: {e}");
            return err_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to create your account right now. Please try again.",
            );
        }
    };

    let timezone = body
        .timezone
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("UTC");

    let user_oid = ObjectId::new();
    let user_doc = doc! {
        "_id": user_oid,
        "name": name,
        "email": &email,
        "passwordHash": password_hash,
        "provider": "credentials",
        "emailVerified": now,
        "accountType": account_type,
        "preferences": {
            "language": "en",
            "timezone": timezone,
            "currency": "BDT",
            "theme": "system",
            "modules": {},
        },
        "subscription": {
            "plan": "free",
            "status": "active",
        },
        "isPlatformAdmin": false,
        "isSupportTeam": false,
        "isSuspended": false,
        "status": "active",
        "createdAt": now,
        "updatedAt": now,
    };

    if let Err(e) = users_col.insert_one(user_doc.clone()).await {
        if e.to_string().contains("E11000") {
            return err_response(StatusCode::CONFLICT, "Email already in use");
        }
        tracing::error!("register user insert error: {e}");
        return err_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to create your account right now. Please try again.",
        );
    }

    let _ = tokens_col
        .delete_many(doc! { "email": &email, "type": "verify" })
        .await;

    let user_id_hex = user_oid.to_hex();
    let ws_res: AppResult<()> = async {
        let personal_ws = ensure_personal_workspace(&state.db, &user_id_hex).await?;
        if let Ok(ws_id) = personal_ws.get_object_id("_id") {
            if personal_ws.get("subscription").is_none() {
                let _ = state
                    .db
                    .col("workspaces")
                    .update_one(
                        doc! { "_id": ws_id },
                        doc! { "$set": { "subscription": { "plan": "free", "status": "active" } } },
                    )
                    .await;
            }
        }

        if account_type == "team_owner" {
            let team_ws_oid = ObjectId::new();
            state
                .db
                .col("workspaces")
                .insert_one(doc! {
                    "_id": team_ws_oid,
                    "name": format!("{name}'s Team"),
                    "type": "team",
                    "ownerId": user_oid,
                    "isArchived": false,
                    "subscription": {
                        "plan": "free",
                        "status": "active",
                    },
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await?;
            state
                .db
                .col("workspacememberships")
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "workspaceId": team_ws_oid,
                    "userId": user_oid,
                    "role": "owner",
                    "permissions": get_default_permissions(Role::Owner),
                    "status": "active",
                    "joinedAt": now,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await?;
        }
        Ok(())
    }
    .await;

    if let Err(e) = ws_res {
        tracing::error!("[REGISTER_WORKSPACE_ERROR] {e}");
        let _ = users_col.delete_one(doc! { "_id": user_oid }).await;
        return err_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to create your account right now. Please try again.",
        );
    }

    (
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "message": "User registered successfully",
            "user": sanitize_user_for_client(&user_doc),
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
struct ForgotPasswordRequest {
    email: Option<String>,
}

async fn forgot_password(
    State(state): State<AppState>,
    Json(body): Json<ForgotPasswordRequest>,
) -> AppResult<Json<Value>> {
    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();

    if email.is_empty() || !is_valid_email(&email) {
        return Err(AppError::bad_request("Email is required"));
    }
    if !state.check_rate_limit(&format!("forgot:{email}"), 5, 900) {
        return Err(AppError::too_many(
            "Too many password reset requests. Please try again later.",
        ));
    }

    let user = state
        .db
        .col("users")
        .find_one(doc! { "email": &email })
        .await?
        .ok_or_else(|| {
            AppError::not_found(
                "No account found with this email address. Please check your email or sign up.",
            )
        })?;

    let provider = user.get_str("provider").unwrap_or("");
    let has_pw = user
        .get_str("passwordHash")
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    if provider == "google" && !has_pw {
        return Err(AppError::bad_request(
            "This account was created with Google Sign-In. Please use 'Continue with Google' to sign in.",
        ));
    }

    let otp = generate_otp_6();
    let now = now_bson();
    let expires = BsonDateTime::from_millis(Utc::now().timestamp_millis() + 15 * 60 * 1000);
    let tokens_col = state.db.col("verificationtokens");

    tokens_col
        .delete_many(doc! { "email": &email, "type": "reset" })
        .await?;

    tokens_col
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "email": &email,
            "token": &otp,
            "type": "reset",
            "expires": expires,
            "attempts": 0_i32,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    if state.config.resend_api_key.is_empty() {
        tracing::warn!("[DEV MODE] Password reset OTP for {} is: {}", email, otp);
    }

    let html = format!(
        r#"<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; background: #0f1524; color: #e0e8f0; padding: 32px; border-radius: 16px; border: 1px solid #2a3a48;">
          <div style="text-align: center; margin-bottom: 24px;">
            <div style="display: inline-block; color: #7dd3fc; font-size: 20px; font-weight: bold; text-transform: uppercase; letter-spacing: 2px;">Manageo</div>
          </div>
          <h2 style="text-align: center; color: #7dd3fc; margin-bottom: 8px;">Password Reset Code</h2>
          <p style="text-align: center; color: #a0b4c4; margin-bottom: 32px; font-size: 14px;">Enter this 6-digit code to reset your account password.</p>
          <div style="background: #1a2438; border: 1px solid #2a3a48; border-radius: 12px; padding: 24px; text-align: center; margin-bottom: 24px;">
            <div style="font-size: 36px; font-weight: bold; letter-spacing: 0.5em; color: #7dd3fc; font-family: monospace;">{otp}</div>
            <p style="color: #a0b4c4; font-size: 12px; margin-top: 12px;">Expires in 15 minutes</p>
          </div>
          <p style="color: #a0b4c4; font-size: 12px; text-align: center;">If you didn't request this code, you can safely ignore this email.</p>
        </div>"#
    );

    send_email(
        &state.http,
        &state.config,
        &email,
        "Manageo — Password Reset Code",
        &html,
        Some(&format!("Your Manageo password reset code is: {otp}. It expires in 15 minutes.")),
    )
    .await
    .map_err(|e| {
        tracing::error!("Failed to send password reset email: {e}");
        AppError::internal("Could not deliver email. Please try again or contact support.")
    })?;

    Ok(Json(json!({
        "success": true,
        "message": "Verification code sent to your email address."
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetPasswordRequest {
    email: Option<String>,
    otp: Option<String>,
    new_password: Option<String>,
}

async fn reset_password(
    State(state): State<AppState>,
    Json(body): Json<ResetPasswordRequest>,
) -> AppResult<Json<Value>> {
    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let otp = body.otp.as_deref().map(|s| s.trim()).unwrap_or("");
    let new_password = body.new_password.unwrap_or_default();

    if email.is_empty() || otp.is_empty() || new_password.is_empty() {
        return Err(AppError::bad_request("All fields are required"));
    }
    if !state.check_rate_limit(&format!("reset_pw:{email}"), 10, 900) {
        return Err(AppError::too_many(
            "Too many reset attempts. Please wait and try again later.",
        ));
    }
    if new_password.len() < 6 {
        return Err(AppError::bad_request(
            "Password must be at least 6 characters",
        ));
    }

    let tokens_col = state.db.col("verificationtokens");
    let now = now_bson();

    let token_record = tokens_col
        .find_one(doc! {
            "email": &email,
            "type": "reset",
            "expires": { "$gt": now }
        })
        .await?;

    let Some(rec) = token_record else {
        return Err(AppError::bad_request(
            "Invalid or expired code. Please request a new one.",
        ));
    };
    if rec.get_str("token").unwrap_or("") != otp {
        let attempts = rec.get_i32("attempts").unwrap_or(0) + 1;
        if let Ok(rec_oid) = rec.get_object_id("_id") {
            if attempts >= 5 {
                let _ = tokens_col.delete_one(doc! { "_id": rec_oid }).await;
                return Err(AppError::too_many(
                    "Too many invalid attempts. Please request a new password reset code.",
                ));
            }
            let _ = tokens_col
                .update_one(doc! { "_id": rec_oid }, doc! { "$set": { "attempts": attempts } })
                .await;
        }
        return Err(AppError::bad_request(
            "Invalid code. Please check and try again.",
        ));
    }

    let users_col = state.db.col("users");
    let user = users_col
        .find_one(doc! { "email": &email })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let user_oid = user
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid user ID"))?;

    let password_hash = bcrypt::hash(&new_password, 12)
        .map_err(|e| AppError::internal(format!("Failed to hash password: {e}")))?;

    users_col
        .update_one(
            doc! { "_id": user_oid },
            doc! { "$set": { "passwordHash": password_hash, "updatedAt": now } },
        )
        .await?;

    tokens_col
        .delete_many(doc! { "email": &email, "type": "reset" })
        .await?;

    Ok(Json(json!({
        "success": true,
        "message": "Password reset successfully. You can now log in."
    })))
}

async fn mobile_auth_get(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! {
            "name": 1,
            "email": 1,
            "avatarUrl": 1,
            "avatarPublicId": 1,
            "isPlatformAdmin": 1,
            "preferences.commSettings": 1,
        })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let id = get_id_string(&user_doc, "_id").unwrap_or_else(|| auth_user.id.clone());
    let name = user_doc
        .get_str("name")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or(&auth_user.name);
    let email = user_doc
        .get_str("email")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or(&auth_user.email);

    Ok(Json(json!({
        "user": {
            "id": id,
            "name": name,
            "email": email,
            "avatarUrl": resolve_user_avatar_url(&user_doc),
            "isPlatformAdmin": user_doc.get_bool("isPlatformAdmin").unwrap_or(false),
            "commSettings": build_comm_settings_json(&user_doc),
        }
    })))
}

#[derive(Deserialize)]
struct MobileLoginRequest {
    email: Option<String>,
    password: Option<String>,
}

async fn mobile_auth_post(
    State(state): State<AppState>,
    Json(body): Json<MobileLoginRequest>,
) -> AppResult<Json<Value>> {
    let email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let password = body.password.unwrap_or_default();

    if !is_valid_email(&email) || password.is_empty() || password.len() > 200 {
        return Err(AppError::bad_request(
            "Valid email and password are required",
        ));
    }

    let rate_key = format!("mobile-auth:{email}");
    let (allowed, retry_after) = state.hub.check_rate_limit(&rate_key, 12, 60_000);
    if !allowed {
        return Err(AppError::too_many(format!(
            "Too many login attempts. Retry in {retry_after}s."
        )));
    }

    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "email": &email })
        .await?
        .ok_or_else(|| AppError::unauthorized("Invalid email or password"))?;

    let password_hash = user_doc
        .get_str("passwordHash")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("Invalid email or password"))?;

    if user_doc.get_bool("isSuspended").unwrap_or(false)
        || user_doc.get_str("status").unwrap_or("active") == "suspended"
    {
        return Err(AppError::forbidden("Account is suspended"));
    }

    if !verify_password(&password, password_hash) {
        return Err(AppError::unauthorized("Invalid email or password"));
    }

    let user_id = get_id_string(&user_doc, "_id")
        .ok_or_else(|| AppError::internal("Invalid user ID"))?;
    let name = user_doc.get_str("name").unwrap_or("Manageo User");
    let user_email = user_doc.get_str("email").unwrap_or(&email);
    let is_platform_admin = user_doc.get_bool("isPlatformAdmin").unwrap_or(false);
    let is_support_team = user_doc.get_bool("isSupportTeam").unwrap_or(false);
    let prefs = user_doc.get_document("preferences").ok();
    let language = prefs
        .and_then(|p| p.get_str("language").ok())
        .unwrap_or("en");
    let timezone = prefs
        .and_then(|p| p.get_str("timezone").ok())
        .unwrap_or("UTC");
    let account_type = user_doc.get_str("accountType").unwrap_or("individual");

    let token = mint_jwt(
        &state.config.nextauth_secret,
        &user_id,
        name,
        user_email,
        is_platform_admin,
        is_support_team,
        Some(language),
        Some(account_type),
        Some(timezone),
        7 * 24 * 3600,
    )?;

    Ok(Json(json!({
        "token": token,
        "user": {
            "id": user_id,
            "name": name,
            "email": user_email,
            "avatarUrl": resolve_user_avatar_url(&user_doc),
            "isPlatformAdmin": is_platform_admin,
            "commSettings": build_comm_settings_json(&user_doc),
        }
    })))
}

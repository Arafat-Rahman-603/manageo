use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JwtClaims {
    pub sub: String,
    pub id: Option<String>,
    pub name: Option<String>,
    pub email: Option<String>,
    #[serde(default)]
    pub is_platform_admin: bool,
    #[serde(default)]
    pub is_support_team: bool,
    pub language: Option<String>,
    pub account_type: Option<String>,
    pub timezone: Option<String>,
    pub exp: i64,
    pub iat: i64,
}

#[allow(clippy::too_many_arguments)]
pub fn mint_jwt(
    secret: &str,
    user_id: &str,
    name: &str,
    email: &str,
    is_platform_admin: bool,
    is_support_team: bool,
    language: Option<&str>,
    account_type: Option<&str>,
    timezone: Option<&str>,
    ttl_seconds: i64,
) -> Result<String, AppError> {
    let now = Utc::now();
    let claims = JwtClaims {
        sub: user_id.to_string(),
        id: Some(user_id.to_string()),
        name: Some(name.to_string()),
        email: Some(email.to_string()),
        is_platform_admin,
        is_support_team,
        language: language.map(|s| s.to_string()),
        account_type: account_type.map(|s| s.to_string()),
        timezone: timezone.map(|s| s.to_string()),
        iat: now.timestamp(),
        exp: (now + Duration::seconds(ttl_seconds)).timestamp(),
    };

    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::internal(format!("Failed to sign JWT: {e}")))
}

pub fn verify_jwt(secret: &str, token: &str) -> Result<JwtClaims, AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    decode::<JwtClaims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &validation,
    )
    .map(|data| data.claims)
    .map_err(|_| AppError::unauthorized("Invalid or expired authentication token"))
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: String,
    pub name: String,
    pub email: String,
    pub is_platform_admin: bool,
    pub is_support_team: bool,
    #[allow(dead_code)]
    pub language: String,
    #[allow(dead_code)]
    pub account_type: String,
    pub timezone: String,
    pub active_workspace_id: Option<String>,
}

fn extract_bearer_from_parts(parts: &Parts) -> Option<String> {
    if let Some(auth_val) = parts.headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth_val.strip_prefix("Bearer ").or_else(|| auth_val.strip_prefix("bearer ")) {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    if let Some(query) = parts.uri.query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && !v.is_empty() {
                    return urlencoding::decode(v).ok().map(|s| s.into_owned());
                }
            }
        }
    }
    None
}

pub fn active_workspace_from_parts(parts: &Parts) -> Option<String> {
    parts
        .headers
        .get("x-active-workspace-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let raw_token = extract_bearer_from_parts(parts)
            .ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

        let claims = verify_jwt(&state.config.nextauth_secret, &raw_token)?;
        let user_id = claims
            .id
            .filter(|s| !s.is_empty())
            .unwrap_or(claims.sub);

        if user_id.is_empty() {
            return Err(AppError::unauthorized("Unauthorized"));
        }

        Ok(AuthUser {
            id: user_id,
            name: claims.name.unwrap_or_else(|| "Manageo User".to_string()),
            email: claims.email.unwrap_or_default(),
            is_platform_admin: claims.is_platform_admin,
            is_support_team: claims.is_support_team,
            language: claims.language.unwrap_or_else(|| "en".to_string()),
            account_type: claims.account_type.unwrap_or_else(|| "individual".to_string()),
            timezone: claims.timezone.unwrap_or_else(|| "UTC".to_string()),
            active_workspace_id: active_workspace_from_parts(parts),
        })
    }
}

#[derive(Debug, Clone)]
pub struct OptionalAuthUser(pub Option<AuthUser>);

impl FromRequestParts<AppState> for OptionalAuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        match AuthUser::from_request_parts(parts, state).await {
            Ok(user) => Ok(OptionalAuthUser(Some(user))),
            Err(_) => Ok(OptionalAuthUser(None)),
        }
    }
}

pub fn verify_cron_header(headers: &axum::http::HeaderMap, cron_secret: &str) -> Result<(), AppError> {
    if cron_secret.is_empty() {
        return Err(AppError::forbidden("CRON_SECRET is not configured"));
    }
    let auth_hdr = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let cron_hdr = headers
        .get("x-cron-secret")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let bearer = auth_hdr.strip_prefix("Bearer ").unwrap_or("").trim();
    if bearer == cron_secret || cron_hdr == cron_secret {
        Ok(())
    } else {
        Err(AppError::unauthorized("Invalid cron secret"))
    }
}


use std::collections::{HashMap, HashSet};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::{STANDARD as BASE64_STD, URL_SAFE_NO_PAD};
use base64::Engine;
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use rand::RngCore;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::auth::AuthUser;
use crate::bson_helpers::{get_id_string, now_bson, parse_oid};
use crate::crypto::hash_sha256_hex;
use crate::error::{AppError, AppResult};
use crate::services::llm::{
    normalize_mcp_scopes_from_json, scopes_to_bson, McpKeyScopes,
};
use crate::state::AppState;

const OAUTH_SCOPES_SUPPORTED: &[&str] = &[
    "mcp:tools",
    "mcp:read",
    "mcp:write",
    "mcp:delete",
    "mcp:finance",
    "offline_access",
];
const DEFAULT_OAUTH_SCOPE: &str = "mcp:tools mcp:read mcp:write mcp:finance";
const OAUTH_CODE_TTL_MS: i64 = 10 * 60 * 1000;
const OAUTH_ACCESS_TOKEN_TTL_SECONDS: i64 = 3600;
const OAUTH_REFRESH_TOKEN_TTL_SECONDS: i64 = 30 * 24 * 3600;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/.well-known/oauth-authorization-server",
            get(well_known_auth_server).options(oauth_get_options),
        )
        .route(
            "/.well-known/oauth-authorization-server/{*rest}",
            get(well_known_auth_server_rest).options(oauth_get_options),
        )
        .route(
            "/.well-known/oauth-protected-resource",
            get(well_known_protected_resource).options(oauth_get_options),
        )
        .route(
            "/.well-known/oauth-protected-resource/{*rest}",
            get(well_known_protected_resource_rest).options(oauth_get_options),
        )
        .route(
            "/.well-known/openid-configuration",
            get(well_known_auth_server).options(oauth_get_options),
        )
        .route(
            "/api/oauth/register",
            post(oauth_register).options(oauth_post_options),
        )
        .route("/api/oauth/clients", get(list_oauth_clients).post(create_oauth_client))
        .route("/api/oauth/clients/{id}", delete(delete_oauth_client))
        .route("/api/oauth/authorize/info", get(oauth_authorize_info))
        .route("/api/oauth/authorize/decision", post(oauth_authorize_decision))
        .route("/api/oauth/token", post(oauth_token).options(oauth_post_options))
        .route("/api/oauth/revoke", post(oauth_revoke).options(oauth_post_options))
}

fn oauth_cors_headers(methods: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert("Access-Control-Allow-Origin", HeaderValue::from_static("*"));
    if let Ok(hv) = HeaderValue::from_str(methods) {
        headers.insert("Access-Control-Allow-Methods", hv);
    }
    headers.insert(
        "Access-Control-Allow-Headers",
        HeaderValue::from_static("Content-Type, Authorization"),
    );
    headers.insert("Cache-Control", HeaderValue::from_static("no-store"));
    headers
}

fn resolve_public_origin(headers: &HeaderMap, app_url: &str) -> String {
    if let Some(fhost) = headers
        .get("x-forwarded-host")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        let proto = headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').next())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("https");
        return format!("{proto}://{fhost}").trim_end_matches('/').to_string();
    }
    if let Some(host) = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        let is_local = host.starts_with("localhost") || host.starts_with("127.0.0.1");
        let scheme = if is_local { "http" } else { "https" };
        return format!("{scheme}://{host}").trim_end_matches('/').to_string();
    }
    app_url.trim_end_matches('/').to_string()
}

fn generate_opaque_token(prefix: &str, byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    rand::thread_rng().fill_bytes(&mut buf);
    format!("{prefix}{}", URL_SAFE_NO_PAD.encode(&buf))
}

fn is_valid_oauth_redirect_uri(uri: &str) -> bool {
    if uri.is_empty() || uri.len() > 2048 {
        return false;
    }
    let Ok(parsed) = Url::parse(uri) else {
        return false;
    };
    if parsed.fragment().is_some() {
        return false;
    }
    match parsed.scheme() {
        "https" => parsed.host_str().map(|h| !h.is_empty()).unwrap_or(false),
        "http" => matches!(
            parsed.host_str(),
            Some("localhost") | Some("127.0.0.1") | Some("[::1]") | Some("::1")
        ),
        _ => false,
    }
}

fn is_private_or_local_host(hostname: &str) -> bool {
    let host = hostname.to_lowercase();
    if host == "localhost"
        || host == "0.0.0.0"
        || host == "::1"
        || host == "[::1]"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return true;
    }
    let bare_v6 = host.trim_matches(|c| c == '[' || c == ']');
    if bare_v6.starts_with("fc") || bare_v6.starts_with("fd") || bare_v6.starts_with("fe80:") {
        return true;
    }
    let octets: Vec<&str> = host.split('.').collect();
    if octets.len() == 4 {
        if let (Ok(a), Ok(b), Ok(_), Ok(_)) = (
            octets[0].parse::<u8>(),
            octets[1].parse::<u8>(),
            octets[2].parse::<u8>(),
            octets[3].parse::<u8>(),
        ) {
            if a == 127 || a == 10 || a == 0 {
                return true;
            }
            if a == 169 && b == 254 {
                return true;
            }
            if a == 192 && b == 168 {
                return true;
            }
            if a == 172 && (16..=31).contains(&b) {
                return true;
            }
        }
    }
    false
}

fn is_safe_cimd_url(raw_url: &str) -> bool {
    if raw_url.is_empty() || raw_url.len() > 2048 {
        return false;
    }
    let Ok(parsed) = Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    if parsed.path().is_empty() || parsed.path() == "/" {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    !is_private_or_local_host(host)
}

fn normalize_scope_tokens(raw_scope: Option<&str>) -> Vec<String> {
    let source = raw_scope.map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_OAUTH_SCOPE);
    let supported: HashSet<&str> = OAUTH_SCOPES_SUPPORTED.iter().copied().collect();
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();
    for tok in source.split(|c: char| c.is_whitespace() || c == ',') {
        let t = tok.trim();
        if !t.is_empty() && supported.contains(t) && seen.insert(t.to_string()) {
            tokens.push(t.to_string());
        }
    }
    if tokens.is_empty() {
        DEFAULT_OAUTH_SCOPE
            .split_whitespace()
            .map(|s| s.to_string())
            .collect()
    } else {
        tokens
    }
}

fn parse_oauth_scopes(raw_scope: Option<&str>) -> (McpKeyScopes, String) {
    let tokens = normalize_scope_tokens(raw_scope);
    let has_tools = tokens.iter().any(|t| t == "mcp:tools");
    let has_read = has_tools || tokens.iter().any(|t| t == "mcp:read");
    let has_write = has_tools || tokens.iter().any(|t| t == "mcp:write");
    let has_delete = tokens.iter().any(|t| t == "mcp:delete");
    let has_finance = tokens.iter().any(|t| t == "mcp:finance");
    let val = json!({
        "read": has_read,
        "write": has_write,
        "delete": has_delete,
        "finance": has_finance,
    });
    let scopes = normalize_mcp_scopes_from_json(Some(&val), has_finance);
    (scopes, tokens.join(" "))
}

fn format_oauth_scopes(scopes: &McpKeyScopes, include_offline: bool) -> String {
    let mut tokens = vec!["mcp:tools"];
    if scopes.read { tokens.push("mcp:read"); }
    if scopes.write { tokens.push("mcp:write"); }
    if scopes.delete { tokens.push("mcp:delete"); }
    if scopes.finance { tokens.push("mcp:finance"); }
    if include_offline { tokens.push("offline_access"); }
    tokens.join(" ")
}

fn constant_time_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn verify_pkce_s256(code_verifier: &str, expected_challenge: &str) -> bool {
    if code_verifier.is_empty() || expected_challenge.is_empty() {
        return false;
    }
    if code_verifier.len() < 43 || code_verifier.len() > 128 {
        return false;
    }
    if !code_verifier
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~'))
    {
        return false;
    }
    let mut hasher = Sha256::new();
    hasher.update(code_verifier.as_bytes());
    let computed = URL_SAFE_NO_PAD.encode(hasher.finalize());
    constant_time_eq_bytes(computed.as_bytes(), expected_challenge.as_bytes())
}

#[derive(Debug, Clone)]
struct ResolvedOAuthClient {
    client_id: String,
    client_name: String,
    redirect_uris: Vec<String>,
    token_endpoint_auth_method: String,
    scope: String,
    client_secret_hash: Option<String>,
}

async fn resolve_oauth_client(state: &AppState, client_id: &str) -> Option<ResolvedOAuthClient> {
    if client_id.trim().is_empty() {
        return None;
    }
    if let Ok(Some(doc)) = state
        .db
        .col("oauthclients")
        .find_one(doc! { "clientId": client_id })
        .await
    {
        let redirect_uris: Vec<String> = doc
            .get_array("redirectUris")
            .ok()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
            .unwrap_or_default();
        return Some(ResolvedOAuthClient {
            client_id: doc.get_str("clientId").unwrap_or(client_id).to_string(),
            client_name: doc.get_str("clientName").unwrap_or("MCP Client").to_string(),
            redirect_uris,
            token_endpoint_auth_method: doc
                .get_str("tokenEndpointAuthMethod")
                .unwrap_or("none")
                .to_string(),
            scope: doc.get_str("scope").unwrap_or(DEFAULT_OAUTH_SCOPE).to_string(),
            client_secret_hash: doc.get_str("clientSecretHash").ok().map(String::from),
        });
    }

    if !is_safe_cimd_url(client_id) {
        return None;
    }

    let cimd_client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let res = cimd_client
        .get(client_id)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let text = res.text().await.ok()?;
    if text.is_empty() || text.len() > 65536 {
        return None;
    }
    let parsed: Value = serde_json::from_str(&text).ok()?;
    if parsed.get("client_id").and_then(|v| v.as_str()) != Some(client_id) {
        return None;
    }
    let redirect_uris: Vec<String> = parsed
        .get("redirect_uris")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if redirect_uris.is_empty()
        || redirect_uris.len() > 20
        || !redirect_uris.iter().all(|u| is_valid_oauth_redirect_uri(u))
    {
        return None;
    }
    if let Some(auth_m) = parsed.get("token_endpoint_auth_method").and_then(|v| v.as_str()) {
        if auth_m != "none" {
            return None;
        }
    }
    let hostname = Url::parse(client_id)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_else(|| "MCP Client".to_string());
    let client_name = parsed
        .get("client_name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(hostname);
    let scope = normalize_scope_tokens(parsed.get("scope").and_then(|v| v.as_str())).join(" ");

    Some(ResolvedOAuthClient {
        client_id: client_id.to_string(),
        client_name,
        redirect_uris,
        token_endpoint_auth_method: "none".to_string(),
        scope,
        client_secret_hash: None,
    })
}

// ============================================================================
// WELL-KNOWN METADATA DISCOVERY
// ============================================================================

async fn oauth_get_options() -> Response {
    (StatusCode::NO_CONTENT, oauth_cors_headers("GET, OPTIONS")).into_response()
}

async fn oauth_post_options() -> Response {
    (StatusCode::NO_CONTENT, oauth_cors_headers("POST, OPTIONS")).into_response()
}

fn build_auth_server_metadata(origin: &str) -> Value {
    json!({
        "issuer": origin,
        "authorization_endpoint": format!("{origin}/oauth/authorize"),
        "token_endpoint": format!("{origin}/api/oauth/token"),
        "registration_endpoint": format!("{origin}/api/oauth/register"),
        "revocation_endpoint": format!("{origin}/api/oauth/revoke"),
        "scopes_supported": OAUTH_SCOPES_SUPPORTED,
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "code_challenge_methods_supported": ["S256"],
        "client_id_metadata_document_supported": true,
        "service_documentation": format!("{origin}/features"),
    })
}

fn build_protected_resource_metadata(origin: &str) -> Value {
    json!({
        "resource": format!("{origin}/api/mcp"),
        "authorization_servers": [origin],
        "scopes_supported": OAUTH_SCOPES_SUPPORTED,
        "bearer_methods_supported": ["header"],
        "resource_name": "Manageo MCP Server",
        "resource_documentation": format!("{origin}/features"),
    })
}

async fn well_known_auth_server(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let origin = resolve_public_origin(&headers, &state.config.app_url);
    (
        StatusCode::OK,
        oauth_cors_headers("GET, OPTIONS"),
        Json(build_auth_server_metadata(&origin)),
    )
        .into_response()
}

async fn well_known_auth_server_rest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(_rest): Path<String>,
) -> Response {
    well_known_auth_server(State(state), headers).await
}

async fn well_known_protected_resource(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let origin = resolve_public_origin(&headers, &state.config.app_url);
    (
        StatusCode::OK,
        oauth_cors_headers("GET, OPTIONS"),
        Json(build_protected_resource_metadata(&origin)),
    )
        .into_response()
}

async fn well_known_protected_resource_rest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(_rest): Path<String>,
) -> Response {
    well_known_protected_resource(State(state), headers).await
}

// ============================================================================
// POST /api/oauth/register (Dynamic Client Registration)
// ============================================================================

#[derive(Debug, Deserialize)]
struct RegisterClientBody {
    client_name: Option<String>,
    redirect_uris: Option<Vec<String>>,
    grant_types: Option<Vec<String>>,
    response_types: Option<Vec<String>>,
    token_endpoint_auth_method: Option<String>,
    scope: Option<String>,
    client_uri: Option<String>,
    logo_uri: Option<String>,
}

async fn oauth_register(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    body_bytes: axum::body::Bytes,
) -> Response {
    let headers = oauth_cors_headers("POST, OPTIONS");
    let Ok(body) = serde_json::from_slice::<RegisterClientBody>(&body_bytes) else {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            Json(json!({
                "error": "invalid_client_metadata",
                "error_description": "Malformed JSON body."
            })),
        )
            .into_response();
    };

    let redirect_uris: Vec<String> = body
        .redirect_uris
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if redirect_uris.is_empty() || redirect_uris.len() > 10 {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            Json(json!({
                "error": "invalid_client_metadata",
                "error_description": "Invalid dynamic client registration payload."
            })),
        )
            .into_response();
    }

    for uri in &redirect_uris {
        if !is_valid_oauth_redirect_uri(uri) {
            return (
                StatusCode::BAD_REQUEST,
                headers,
                Json(json!({
                    "error": "invalid_redirect_uri",
                    "error_description": format!("Invalid or insecure redirect_uri: {uri}")
                })),
            )
                .into_response();
        }
    }

    let requested_grants: Vec<String> = body
        .grant_types
        .unwrap_or_else(|| vec!["authorization_code".to_string(), "refresh_token".to_string()])
        .into_iter()
        .filter(|g| g == "authorization_code" || g == "refresh_token")
        .collect();
    if !requested_grants.iter().any(|g| g == "authorization_code") {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            Json(json!({
                "error": "invalid_client_metadata",
                "error_description": "authorization_code grant type is required."
            })),
        )
            .into_response();
    }

    let response_types: Vec<String> = body
        .response_types
        .unwrap_or_else(|| vec!["code".to_string()])
        .into_iter()
        .filter(|rt| rt == "code")
        .collect();
    if response_types.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            headers,
            Json(json!({
                "error": "invalid_client_metadata",
                "error_description": "code response_type is required."
            })),
        )
            .into_response();
    }

    let auth_method = match body.token_endpoint_auth_method.as_deref() {
        Some("none") | None => "none".to_string(),
        Some("client_secret_post") => "client_secret_post".to_string(),
        Some("client_secret_basic") => "client_secret_basic".to_string(),
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                headers,
                Json(json!({
                    "error": "invalid_client_metadata",
                    "error_description": "Unsupported token_endpoint_auth_method."
                })),
            )
                .into_response();
        }
    };

    let scope = normalize_scope_tokens(body.scope.as_deref()).join(" ");
    let client_name = body
        .client_name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("MCP Client")
        .chars()
        .take(120)
        .collect::<String>();

    let client_id = generate_opaque_token("mgo_client_", 18);
    let mut client_secret: Option<String> = None;
    let mut client_secret_hash: Option<String> = None;
    if auth_method != "none" {
        let cs = generate_opaque_token("mgo_cs_", 24);
        client_secret_hash = Some(hash_sha256_hex(&cs));
        client_secret = Some(cs);
    }

    let forwarded_for = req_headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string());

    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "clientId": &client_id,
        "clientSecretHash": client_secret_hash.as_ref().map(|h| Bson::String(h.clone())).unwrap_or(Bson::Null),
        "clientSecretPrefix": Bson::Null,
        "createdByUserId": Bson::Null,
        "clientName": &client_name,
        "redirectUris": &redirect_uris,
        "grantTypes": &requested_grants,
        "responseTypes": &response_types,
        "tokenEndpointAuthMethod": &auth_method,
        "scope": &scope,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(cu) = body.client_uri {
        doc.insert("clientUri", cu);
    }
    if let Some(lu) = body.logo_uri {
        doc.insert("logoUri", lu);
    }
    if let Some(ip) = forwarded_for {
        doc.insert("registeredByIp", ip);
    }

    if let Err(e) = state.db.col("oauthclients").insert_one(doc).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            headers,
            Json(json!({ "error": "server_error", "error_description": e.to_string() })),
        )
            .into_response();
    }

    let now_secs = Utc::now().timestamp();
    let mut payload = json!({
        "client_id": client_id,
        "client_id_issued_at": now_secs,
        "client_name": client_name,
        "redirect_uris": redirect_uris,
        "grant_types": requested_grants,
        "response_types": response_types,
        "token_endpoint_auth_method": auth_method,
        "scope": scope,
    });
    if let Some(cs) = client_secret {
        payload["client_secret"] = json!(cs);
        payload["client_secret_expires_at"] = json!(0);
    }

    (StatusCode::CREATED, headers, Json(payload)).into_response()
}

// ============================================================================
// GET / POST /api/oauth/clients & DELETE /api/oauth/clients/{id}
// ============================================================================

async fn list_oauth_clients(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let docs: Vec<Document> = state
        .db
        .col("oauthclients")
        .find(doc! { "createdByUserId": user_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let clients: Vec<Value> = docs
        .iter()
        .map(|c| {
            let created_at = c
                .get_datetime("createdAt")
                .ok()
                .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()))
                .map(|d| d.to_rfc3339())
                .unwrap_or_else(|| Utc::now().to_rfc3339());
            let redirect_uris: Vec<String> = c
                .get_array("redirectUris")
                .ok()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            json!({
                "id": get_id_string(c, "_id").unwrap_or_default(),
                "clientId": c.get_str("clientId").unwrap_or(""),
                "clientName": c.get_str("clientName").unwrap_or(""),
                "redirectUris": redirect_uris,
                "tokenEndpointAuthMethod": c.get_str("tokenEndpointAuthMethod").unwrap_or("none"),
                "hasSecret": c.get_str("clientSecretHash").map(|s| !s.is_empty()).unwrap_or(false),
                "clientSecretPrefix": c.get_str("clientSecretPrefix").ok(),
                "createdAt": created_at,
            })
        })
        .collect();

    Ok(Json(json!({ "clients": clients })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateOAuthClientBody {
    client_name: String,
    redirect_uris: Vec<String>,
    use_client_secret: Option<bool>,
}

async fn create_oauth_client(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateOAuthClientBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let client_name = body.client_name.trim();
    if client_name.is_empty() || client_name.len() > 120 {
        return Err(AppError::bad_request(
            "Provide a client name and at least one valid Redirect URI.",
        ));
    }

    let mut seen = HashSet::new();
    let unique_uris: Vec<String> = body
        .redirect_uris
        .into_iter()
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty() && seen.insert(u.clone()))
        .collect();
    if unique_uris.is_empty() || unique_uris.len() > 10 {
        return Err(AppError::bad_request("At least one Redirect URI is required."));
    }
    for uri in &unique_uris {
        if !is_valid_oauth_redirect_uri(uri) {
            return Err(AppError::bad_request(format!(
                "Invalid Redirect URI \"{uri}\". Redirect URIs must use HTTPS (or localhost HTTP) with no # fragments."
            )));
        }
    }

    let use_secret = body.use_client_secret != Some(false);
    let client_id = generate_opaque_token("mgo_client_", 18);
    let raw_secret = if use_secret {
        Some(generate_opaque_token("mgo_cs_", 24))
    } else {
        None
    };
    let secret_hash = raw_secret.as_deref().map(hash_sha256_hex);
    let secret_prefix = raw_secret
        .as_deref()
        .map(|s| format!("{}...", &s[..12.min(s.len())]));
    let auth_method = if use_secret {
        "client_secret_post"
    } else {
        "none"
    };

    let oid = ObjectId::new();
    let now = now_bson();
    state
        .db
        .col("oauthclients")
        .insert_one(doc! {
            "_id": oid,
            "clientId": &client_id,
            "clientSecretHash": secret_hash.map(Bson::String).unwrap_or(Bson::Null),
            "clientSecretPrefix": secret_prefix.as_ref().map(|p| Bson::String(p.clone())).unwrap_or(Bson::Null),
            "createdByUserId": user_oid,
            "clientName": client_name,
            "redirectUris": &unique_uris,
            "grantTypes": ["authorization_code", "refresh_token"],
            "responseTypes": ["code"],
            "tokenEndpointAuthMethod": auth_method,
            "scope": DEFAULT_OAUTH_SCOPE,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(Json(json!({
        "success": true,
        "clientId": client_id,
        "clientSecret": raw_secret,
        "client": {
            "id": oid.to_hex(),
            "clientId": client_id,
            "clientName": client_name,
            "redirectUris": unique_uris,
            "tokenEndpointAuthMethod": auth_method,
            "hasSecret": raw_secret.is_some(),
            "clientSecretPrefix": secret_prefix,
            "createdAt": DateTime::<Utc>::from_timestamp_millis(now.timestamp_millis()).map(|d| d.to_rfc3339()).unwrap_or_default(),
        }
    })))
}

async fn delete_oauth_client(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let client_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid OAuth client ID"))?;

    let deleted = state
        .db
        .col("oauthclients")
        .find_one_and_delete(doc! { "_id": client_oid, "createdByUserId": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("OAuth client not found"))?;

    if let Ok(cid) = deleted.get_str("clientId") {
        let _ = state
            .db
            .col("oauthaccesstokens")
            .update_many(
                doc! { "clientId": cid, "userId": user_oid },
                doc! { "$set": { "revokedAt": now_bson() }, "$unset": { "refreshTokenHash": 1 } },
            )
            .await;
        let _ = state
            .db
            .col("oauthauthcodes")
            .delete_many(doc! { "clientId": cid, "userId": user_oid })
            .await;
    }

    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// GET /api/oauth/authorize/info & POST /api/oauth/authorize/decision
// ============================================================================

#[derive(Debug, Deserialize)]
struct AuthorizeInfoQuery {
    client_id: Option<String>,
    redirect_uri: Option<String>,
    response_type: Option<String>,
    scope: Option<String>,
    state: Option<String>,
    code_challenge: Option<String>,
    code_challenge_method: Option<String>,
    resource: Option<String>,
}

async fn oauth_authorize_info(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AuthorizeInfoQuery>,
) -> AppResult<Json<Value>> {
    let client_id = q
        .client_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request("Required OAuth parameters (client_id and redirect_uri) are missing.")
        })?;
    let redirect_uri = q
        .redirect_uri
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::bad_request("Required OAuth parameters (client_id and redirect_uri) are missing.")
        })?;

    if q.response_type.as_deref() != Some("code") {
        return Err(AppError::bad_request(
            "Only OAuth 2.1 authorization_code flow (response_type=code) is supported.",
        ));
    }
    if q.code_challenge.as_deref().unwrap_or("").is_empty()
        || q.code_challenge_method.as_deref() != Some("S256")
    {
        return Err(AppError::bad_request(
            "OAuth 2.1 requires PKCE with code_challenge_method=S256.",
        ));
    }
    if !is_valid_oauth_redirect_uri(redirect_uri) {
        return Err(AppError::bad_request(
            "The provided redirect_uri does not meet OAuth 2.1 security requirements.",
        ));
    }

    let client = resolve_oauth_client(&state, client_id)
        .await
        .ok_or_else(|| {
            AppError::bad_request("This client_id or redirect_uri is not registered with Manageo.")
        })?;
    if !client.redirect_uris.iter().any(|u| u == redirect_uri) {
        return Err(AppError::bad_request(
            "This client_id or redirect_uri is not registered with Manageo.",
        ));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let memberships: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "userId": user_oid, "status": { "$ne": "suspended" } })
        .await?
        .try_collect()
        .await?;

    let ws_oids: Vec<Bson> = memberships
        .iter()
        .filter_map(|m| m.get_object_id("workspaceId").ok().map(Bson::ObjectId))
        .collect();
    let ws_docs: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspaces")
            .find(doc! { "_id": { "$in": ws_oids }, "isArchived": { "$ne": true } })
            .await?
            .try_collect()
            .await?
    };
    let ws_map: HashMap<String, &Document> = ws_docs
        .iter()
        .filter_map(|w| get_id_string(w, "_id").map(|id| (id, w)))
        .collect();

    let mut workspaces: Vec<(String, String, String, String)> = Vec::new();
    for m in memberships {
        if let Some(wid) = get_id_string(&m, "workspaceId") {
            if let Some(w) = ws_map.get(&wid) {
                workspaces.push((
                    wid,
                    w.get_str("name").unwrap_or("Workspace").to_string(),
                    if w.get_str("type").unwrap_or("personal") == "team" {
                        "team".to_string()
                    } else {
                        "personal".to_string()
                    },
                    m.get_str("role").unwrap_or("member").to_string(),
                ));
            }
        }
    }
    workspaces.sort_by(|a, b| {
        if a.2 == b.2 {
            a.1.cmp(&b.1)
        } else if a.2 == "personal" {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });

    let ws_json: Vec<Value> = workspaces
        .into_iter()
        .map(|(id, name, wtype, role)| {
            json!({
                "id": id,
                "name": name,
                "type": wtype,
                "role": role,
            })
        })
        .collect();

    let (initial_scopes, _) = parse_oauth_scopes(q.scope.as_deref().or(Some(client.scope.as_str())));
    let redirect_host = Url::parse(redirect_uri)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_default();

    Ok(Json(json!({
        "clientId": client.client_id,
        "clientName": client.client_name,
        "redirectHost": redirect_host,
        "redirectUri": redirect_uri,
        "codeChallenge": q.code_challenge,
        "codeChallengeMethod": "S256",
        "state": q.state,
        "resource": q.resource,
        "userEmail": user.email,
        "userName": user.name,
        "workspaces": ws_json,
        "initialScopes": initial_scopes,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthorizeDecisionBody {
    decision: String,
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
    workspace_id: Option<String>,
    scope: Option<String>,
    scopes: Option<Value>,
    state: Option<String>,
    resource: Option<String>,
}

async fn oauth_authorize_decision(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<AuthorizeDecisionBody>,
) -> AppResult<Json<Value>> {
    if body.decision != "approve" && body.decision != "deny" {
        return Err(AppError::bad_request("Invalid authorization parameters"));
    }
    if body.code_challenge_method != "S256"
        || body.code_challenge.trim().len() < 43
        || body.code_challenge.trim().len() > 128
    {
        return Err(AppError::bad_request("Invalid authorization parameters"));
    }
    let redirect_uri = body.redirect_uri.trim();
    if !is_valid_oauth_redirect_uri(redirect_uri) {
        return Err(AppError::bad_request("Invalid redirect_uri"));
    }

    let client = resolve_oauth_client(&state, body.client_id.trim())
        .await
        .ok_or_else(|| AppError::bad_request("Unknown client_id or unregistered redirect_uri"))?;
    if !client.redirect_uris.iter().any(|u| u == redirect_uri) {
        return Err(AppError::bad_request(
            "Unknown client_id or unregistered redirect_uri",
        ));
    }

    let mut target = Url::parse(redirect_uri).map_err(|_| AppError::bad_request("Invalid redirect_uri"))?;
    if body.decision == "deny" {
        {
            let mut qp = target.query_pairs_mut();
            qp.append_pair("error", "access_denied");
            qp.append_pair(
                "error_description",
                "The user denied access to this Manageo workspace.",
            );
            if let Some(st) = body.state.as_deref().filter(|s| !s.is_empty()) {
                qp.append_pair("state", st);
            }
        }
        return Ok(Json(json!({ "redirectTo": target.to_string() })));
    }

    let ws_oid = body
        .workspace_id
        .as_deref()
        .and_then(parse_oid)
        .ok_or_else(|| AppError::bad_request("A valid workspaceId must be selected."))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let membership = state
        .db
        .col("workspacememberships")
        .find_one(doc! {
            "workspaceId": ws_oid,
            "userId": user_oid,
            "status": { "$ne": "suspended" }
        })
        .await?;
    if membership.is_none() {
        return Err(AppError::forbidden(
            "Forbidden: you do not have access to this workspace.",
        ));
    }

    let resolved_scopes = if let Some(ref raw_sc) = body.scopes {
        let def_fin = raw_sc.get("finance").and_then(|v| v.as_bool()).unwrap_or(false);
        normalize_mcp_scopes_from_json(Some(raw_sc), def_fin)
    } else {
        parse_oauth_scopes(body.scope.as_deref()).0
    };

    if !resolved_scopes.read
        && !resolved_scopes.write
        && !resolved_scopes.delete
        && !resolved_scopes.finance
    {
        return Err(AppError::bad_request(
            "Select at least one permission scope to authorize.",
        ));
    }

    let raw_code = generate_opaque_token("mgo_code_", 24);
    let scope_string = format_oauth_scopes(&resolved_scopes, true);
    let now = now_bson();
    let expires_at = BsonDateTime::from_millis(Utc::now().timestamp_millis() + OAUTH_CODE_TTL_MS);

    let mut code_doc = doc! {
        "_id": ObjectId::new(),
        "codeHash": hash_sha256_hex(&raw_code),
        "clientId": &client.client_id,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "redirectUri": redirect_uri,
        "codeChallenge": body.code_challenge.trim(),
        "codeChallengeMethod": "S256",
        "scopes": scopes_to_bson(&resolved_scopes),
        "scopeString": &scope_string,
        "consumedAt": Bson::Null,
        "expiresAt": expires_at,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(res_str) = body.resource.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        code_doc.insert("resource", res_str);
    }

    state.db.col("oauthauthcodes").insert_one(code_doc).await?;

    {
        let mut qp = target.query_pairs_mut();
        qp.append_pair("code", &raw_code);
        if let Some(st) = body.state.as_deref().filter(|s| !s.is_empty()) {
            qp.append_pair("state", st);
        }
    }

    Ok(Json(json!({ "redirectTo": target.to_string() })))
}

// ============================================================================
// POST /api/oauth/token & POST /api/oauth/revoke
// ============================================================================

fn token_err(status: StatusCode, err: &str, desc: &str, headers: HeaderMap) -> Response {
    (
        status,
        headers,
        Json(json!({ "error": err, "error_description": desc })),
    )
        .into_response()
}

fn parse_form_or_json_map(headers: &HeaderMap, bytes: &[u8]) -> Option<HashMap<String, String>> {
    let ct = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    if ct.contains("application/json") {
        let val: Value = serde_json::from_slice(bytes).ok()?;
        let obj = val.as_object()?;
        let mut map = HashMap::new();
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                map.insert(k.clone(), s.to_string());
            }
        }
        return Some(map);
    }
    let raw = std::str::from_utf8(bytes).ok()?;
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let dk = urlencoding::decode(&k.replace('+', " ")).ok()?.into_owned();
        let dv = urlencoding::decode(&v.replace('+', " ")).ok()?.into_owned();
        map.insert(dk, dv);
    }
    Some(map)
}

fn extract_client_credentials(
    headers: &HeaderMap,
    body: &HashMap<String, String>,
) -> (Option<String>, Option<String>) {
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(b64) = auth.strip_prefix("Basic ").or_else(|| auth.strip_prefix("basic ")) {
            if let Ok(decoded_bytes) = BASE64_STD.decode(b64.trim()) {
                if let Ok(decoded) = String::from_utf8(decoded_bytes) {
                    if let Some((cid_enc, cs_enc)) = decoded.split_once(':') {
                        let cid = urlencoding::decode(cid_enc)
                            .map(|s| s.into_owned())
                            .unwrap_or_else(|_| cid_enc.to_string());
                        let cs = urlencoding::decode(cs_enc)
                            .map(|s| s.into_owned())
                            .unwrap_or_else(|_| cs_enc.to_string());
                        return (Some(cid), Some(cs));
                    }
                }
            }
        }
    }
    (body.get("client_id").cloned(), body.get("client_secret").cloned())
}

async fn oauth_token(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    body_bytes: axum::body::Bytes,
) -> Response {
    let headers = oauth_cors_headers("POST, OPTIONS");
    let Some(body) = parse_form_or_json_map(&req_headers, &body_bytes) else {
        return token_err(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Malformed token request body.",
            headers,
        );
    };

    let Some(grant_type) = body.get("grant_type").map(|s| s.as_str()) else {
        return token_err(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Missing grant_type.",
            headers,
        );
    };

    let (client_id_opt, client_secret_opt) = extract_client_credentials(&req_headers, &body);
    let Some(client_id) = client_id_opt.filter(|s| !s.is_empty()) else {
        return token_err(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "Missing client_id.",
            headers,
        );
    };

    let Some(client) = resolve_oauth_client(&state, &client_id).await else {
        return token_err(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            "Unknown OAuth client.",
            headers,
        );
    };

    if client.token_endpoint_auth_method != "none" || client.client_secret_hash.is_some() {
        let Some(ref expected_hash) = client.client_secret_hash else {
            return token_err(
                StatusCode::UNAUTHORIZED,
                "invalid_client",
                "Invalid client credentials.",
                headers,
            );
        };
        let Some(ref raw_secret) = client_secret_opt else {
            return token_err(
                StatusCode::UNAUTHORIZED,
                "invalid_client",
                "Invalid client credentials.",
                headers,
            );
        };
        let actual_hash = hash_sha256_hex(raw_secret);
        if !constant_time_eq_bytes(actual_hash.as_bytes(), expected_hash.as_bytes()) {
            return token_err(
                StatusCode::UNAUTHORIZED,
                "invalid_client",
                "Invalid client credentials.",
                headers,
            );
        }
    }

    let now_ms = Utc::now().timestamp_millis();

    if grant_type == "authorization_code" {
        let code = body.get("code").map(|s| s.as_str()).unwrap_or("");
        let redirect_uri = body.get("redirect_uri").map(|s| s.as_str()).unwrap_or("");
        let code_verifier = body.get("code_verifier").map(|s| s.as_str()).unwrap_or("");
        if code.is_empty() || redirect_uri.is_empty() || code_verifier.is_empty() {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "code, redirect_uri, and code_verifier are required.",
                headers,
            );
        }

        let code_hash = hash_sha256_hex(code);
        let auth_code = match state
            .db
            .col("oauthauthcodes")
            .find_one_and_update(
                doc! { "codeHash": &code_hash, "clientId": &client.client_id, "consumedAt": Bson::Null },
                doc! { "$set": { "consumedAt": now_bson() } },
            )
            .return_document(mongodb::options::ReturnDocument::Before)
            .await
        {
            Ok(Some(doc)) => doc,
            _ => {
                return token_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "Authorization code is invalid or has already been used.",
                    headers,
                )
            }
        };

        if auth_code
            .get_datetime("expiresAt")
            .map(|dt| dt.timestamp_millis() <= now_ms)
            .unwrap_or(true)
        {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "Authorization code has expired.",
                headers,
            );
        }

        if auth_code.get_str("redirectUri").unwrap_or("") != redirect_uri {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "redirect_uri mismatch.",
                headers,
            );
        }

        let challenge = auth_code.get_str("codeChallenge").unwrap_or("");
        if !verify_pkce_s256(code_verifier, challenge) {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "PKCE code_verifier verification failed.",
                headers,
            );
        }

        if let (Ok(code_res), Some(body_res)) = (auth_code.get_str("resource"), body.get("resource")) {
            let norm_a = code_res.trim().trim_end_matches('/');
            let norm_b = body_res.trim().trim_end_matches('/');
            if !norm_a.is_empty() && !norm_b.is_empty() && norm_a != norm_b {
                return token_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_target",
                    "Token resource mismatch.",
                    headers,
                );
            }
        }

        let (Ok(user_oid), Ok(ws_oid)) = (
            auth_code.get_object_id("userId"),
            auth_code.get_object_id("workspaceId"),
        ) else {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "Malformed authorization code record.",
                headers,
            );
        };

        let active_mem = state
            .db
            .col("workspacememberships")
            .find_one(doc! {
                "workspaceId": ws_oid,
                "userId": user_oid,
                "status": { "$ne": "suspended" }
            })
            .await
            .ok()
            .flatten();
        if active_mem.is_none() {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "User no longer has active access to the authorized workspace.",
                headers,
            );
        }

        let access_token = generate_opaque_token("mgo_at_", 32);
        let refresh_token = generate_opaque_token("mgo_rt_", 32);
        let scope_string = auth_code
            .get_str("scopeString")
            .unwrap_or(DEFAULT_OAUTH_SCOPE)
            .to_string();
        let scopes_bson = auth_code
            .get_document("scopes")
            .cloned()
            .unwrap_or_else(|_| scopes_to_bson(&parse_oauth_scopes(Some(&scope_string)).0));
        let now = now_bson();
        let exp = BsonDateTime::from_millis(now_ms + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000);
        let refresh_exp =
            BsonDateTime::from_millis(now_ms + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000);

        let mut tok_doc = doc! {
            "_id": ObjectId::new(),
            "tokenHash": hash_sha256_hex(&access_token),
            "refreshTokenHash": hash_sha256_hex(&refresh_token),
            "clientId": &client.client_id,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "scopes": scopes_bson,
            "scopeString": &scope_string,
            "revokedAt": Bson::Null,
            "expiresAt": exp,
            "refreshExpiresAt": refresh_exp,
            "lastUsedAt": Bson::Null,
            "createdAt": now,
            "updatedAt": now,
        };
        if let Some(res_val) = auth_code
            .get_str("resource")
            .ok()
            .map(String::from)
            .or_else(|| {
                body.get("resource")
                    .map(|s| s.trim().trim_end_matches('/').to_string())
                    .filter(|s| !s.is_empty())
            })
        {
            tok_doc.insert("resource", res_val);
        }

        if let Err(e) = state.db.col("oauthaccesstokens").insert_one(tok_doc).await {
            return token_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                &e.to_string(),
                headers,
            );
        }

        return (
            StatusCode::OK,
            headers,
            Json(json!({
                "access_token": access_token,
                "token_type": "Bearer",
                "expires_in": OAUTH_ACCESS_TOKEN_TTL_SECONDS,
                "refresh_token": refresh_token,
                "scope": scope_string,
            })),
        )
            .into_response();
    }

    if grant_type == "refresh_token" {
        let refresh_token = body.get("refresh_token").map(|s| s.as_str()).unwrap_or("");
        if refresh_token.is_empty() {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "Missing refresh_token.",
                headers,
            );
        }

        let existing = match state
            .db
            .col("oauthaccesstokens")
            .find_one_and_update(
                doc! {
                    "refreshTokenHash": hash_sha256_hex(refresh_token),
                    "clientId": &client.client_id,
                    "revokedAt": Bson::Null,
                },
                doc! {
                    "$set": { "revokedAt": now_bson() },
                    "$unset": { "refreshTokenHash": 1 }
                },
            )
            .return_document(mongodb::options::ReturnDocument::Before)
            .await
        {
            Ok(Some(doc)) => doc,
            _ => {
                return token_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_grant",
                    "Refresh token is invalid, revoked, or expired.",
                    headers,
                )
            }
        };

        if existing
            .get_datetime("refreshExpiresAt")
            .map(|dt| dt.timestamp_millis() <= now_ms)
            .unwrap_or(true)
        {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "Refresh token is invalid, revoked, or expired.",
                headers,
            );
        }

        let (Ok(user_oid), Ok(ws_oid)) = (
            existing.get_object_id("userId"),
            existing.get_object_id("workspaceId"),
        ) else {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "Malformed refresh token record.",
                headers,
            );
        };

        let active_mem = state
            .db
            .col("workspacememberships")
            .find_one(doc! {
                "workspaceId": ws_oid,
                "userId": user_oid,
                "status": { "$ne": "suspended" }
            })
            .await
            .ok()
            .flatten();
        if active_mem.is_none() {
            return token_err(
                StatusCode::BAD_REQUEST,
                "invalid_grant",
                "User no longer has active access to the authorized workspace.",
                headers,
            );
        }

        let new_access = generate_opaque_token("mgo_at_", 32);
        let new_refresh = generate_opaque_token("mgo_rt_", 32);
        let scope_string = existing
            .get_str("scopeString")
            .unwrap_or(DEFAULT_OAUTH_SCOPE)
            .to_string();
        let scopes_bson = existing
            .get_document("scopes")
            .cloned()
            .unwrap_or_else(|_| scopes_to_bson(&parse_oauth_scopes(Some(&scope_string)).0));
        let now = now_bson();
        let exp = BsonDateTime::from_millis(now_ms + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000);
        let refresh_exp =
            BsonDateTime::from_millis(now_ms + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000);

        let mut tok_doc = doc! {
            "_id": ObjectId::new(),
            "tokenHash": hash_sha256_hex(&new_access),
            "refreshTokenHash": hash_sha256_hex(&new_refresh),
            "clientId": &client.client_id,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "scopes": scopes_bson,
            "scopeString": &scope_string,
            "revokedAt": Bson::Null,
            "expiresAt": exp,
            "refreshExpiresAt": refresh_exp,
            "lastUsedAt": Bson::Null,
            "createdAt": now,
            "updatedAt": now,
        };
        if let Ok(r) = existing.get_str("resource") {
            tok_doc.insert("resource", r);
        }

        if let Err(e) = state.db.col("oauthaccesstokens").insert_one(tok_doc).await {
            return token_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "server_error",
                &e.to_string(),
                headers,
            );
        }

        return (
            StatusCode::OK,
            headers,
            Json(json!({
                "access_token": new_access,
                "token_type": "Bearer",
                "expires_in": OAUTH_ACCESS_TOKEN_TTL_SECONDS,
                "refresh_token": new_refresh,
                "scope": scope_string,
            })),
        )
            .into_response();
    }

    token_err(
        StatusCode::BAD_REQUEST,
        "unsupported_grant_type",
        &format!("Unsupported grant_type: {grant_type}"),
        headers,
    )
}

async fn oauth_revoke(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    body_bytes: axum::body::Bytes,
) -> Response {
    let headers = oauth_cors_headers("POST, OPTIONS");
    if let Some(body) = parse_form_or_json_map(&req_headers, &body_bytes) {
        if let Some(raw_token) = body.get("token").filter(|s| !s.is_empty()) {
            let hashed = hash_sha256_hex(raw_token);
            let _ = state
                .db
                .col("oauthaccesstokens")
                .update_many(
                    doc! { "$or": [{ "tokenHash": &hashed }, { "refreshTokenHash": &hashed }] },
                    doc! { "$set": { "revokedAt": now_bson() }, "$unset": { "refreshTokenHash": 1 } },
                )
                .await;
        }
    }
    (StatusCode::OK, headers, Json(json!({}))).into_response()
}

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{docs_to_json, get_id_string, now_bson, parse_oid};
use crate::crypto::{generate_mcp_token, hash_sha256_hex};
use crate::error::{AppError, AppResult};
use crate::services::llm::{
    execute_manageo_tool, is_module_allowed_for_scopes, normalize_mcp_scopes_from_bson,
    normalize_mcp_scopes_from_json, scopes_to_bson, to_mcp_tools_list, McpKeyScopes,
    ToolExecutionContext,
};
use crate::state::AppState;

const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/mcp",
            get(mcp_get)
                .post(mcp_post)
                .delete(mcp_delete)
                .options(mcp_options),
        )
        .route("/api/mcp/keys", get(list_mcp_keys).post(create_mcp_key))
        .route(
            "/api/mcp/keys/{id}",
            delete(delete_mcp_key).patch(patch_mcp_key),
        )
}

fn server_info() -> Value {
    json!({
        "name": "manageo-mcp-server",
        "version": "1.0.0"
    })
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

fn apply_mcp_cors(headers: &mut HeaderMap) {
    headers.insert("Access-Control-Allow-Origin", HeaderValue::from_static("*"));
    headers.insert(
        "Access-Control-Allow-Methods",
        HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
    );
    headers.insert(
        "Access-Control-Allow-Headers",
        HeaderValue::from_static(
            "Content-Type, Authorization, x-mcp-api-key, Mcp-Session-Id, Mcp-Protocol-Version",
        ),
    );
    headers.insert(
        "Access-Control-Expose-Headers",
        HeaderValue::from_static("WWW-Authenticate, Mcp-Session-Id"),
    );
}

fn unauthorized_mcp_headers(req_headers: &HeaderMap, app_url: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    apply_mcp_cors(&mut headers);
    let origin = resolve_public_origin(req_headers, app_url);
    let www_auth = format!(
        "Bearer realm=\"Manageo MCP\", resource_metadata=\"{origin}/.well-known/oauth-protected-resource\", scope=\"mcp:tools mcp:read mcp:write mcp:finance\""
    );
    if let Ok(hv) = HeaderValue::from_str(&www_auth) {
        headers.insert("WWW-Authenticate", hv);
    }
    headers
}

fn cors_only_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    apply_mcp_cors(&mut headers);
    headers
}

fn json_rpc_error(id: Option<Value>, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id.unwrap_or(Value::Null),
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn extract_bearer_or_api_key(headers: &HeaderMap) -> Option<String> {
    if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth
            .strip_prefix("Bearer ")
            .or_else(|| auth.strip_prefix("bearer "))
        {
            let trimmed = tok.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    headers
        .get("x-mcp-api-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

struct McpAuthContext {
    user_id: String,
    workspace_id: String,
    scopes: McpKeyScopes,
}

async fn authenticate_mcp_request(state: &AppState, headers: &HeaderMap) -> Option<McpAuthContext> {
    let raw_token = extract_bearer_or_api_key(headers)?;
    let now_ms = Utc::now().timestamp_millis();

    if raw_token.starts_with("mgo_at_") {
        let token_hash = hash_sha256_hex(&raw_token);
        let tok_doc = state
            .db
            .col("oauthaccesstokens")
            .find_one(doc! { "tokenHash": &token_hash, "revokedAt": Bson::Null })
            .await
            .ok()??;

        if let Ok(exp) = tok_doc.get_datetime("expiresAt") {
            if exp.timestamp_millis() <= now_ms {
                return None;
            }
        }

        let user_oid = tok_doc.get_object_id("userId").ok()?;
        let ws_oid = tok_doc.get_object_id("workspaceId").ok()?;
        let membership = state
            .db
            .col("workspacememberships")
            .find_one(doc! {
                "workspaceId": ws_oid,
                "userId": user_oid,
                "status": { "$ne": "suspended" }
            })
            .await
            .ok()??;
        let _ = membership;

        if let Ok(tok_oid) = tok_doc.get_object_id("_id") {
            let db_clone = state.db.clone();
            tokio::spawn(async move {
                let _ = db_clone
                    .col("oauthaccesstokens")
                    .update_one(
                        doc! { "_id": tok_oid },
                        doc! { "$set": { "lastUsedAt": now_bson() } },
                    )
                    .await;
            });
        }

        let scopes_doc = tok_doc.get_document("scopes").ok();
        let default_fin = scopes_doc
            .and_then(|s| s.get_bool("finance").ok())
            .unwrap_or(false);
        return Some(McpAuthContext {
            user_id: user_oid.to_hex(),
            workspace_id: ws_oid.to_hex(),
            scopes: normalize_mcp_scopes_from_bson(scopes_doc, default_fin),
        });
    }

    if !raw_token.starts_with("mgo_live_") {
        return None;
    }

    let key_hash = hash_sha256_hex(&raw_token);
    let key_doc = state
        .db
        .col("mcpapikeys")
        .find_one(doc! { "keyHash": &key_hash, "isActive": true })
        .await
        .ok()??;

    if let Ok(exp) = key_doc.get_datetime("expiresAt") {
        if exp.timestamp_millis() < now_ms {
            return None;
        }
    }

    let user_oid = key_doc.get_object_id("userId").ok()?;
    let ws_oid = key_doc.get_object_id("workspaceId").ok()?;
    let membership = state
        .db
        .col("workspacememberships")
        .find_one(doc! {
            "userId": user_oid,
            "workspaceId": ws_oid,
            "status": { "$ne": "suspended" }
        })
        .await
        .ok()??;
    let _ = membership;

    if let Ok(key_oid) = key_doc.get_object_id("_id") {
        let db_clone = state.db.clone();
        tokio::spawn(async move {
            let _ = db_clone
                .col("mcpapikeys")
                .update_one(
                    doc! { "_id": key_oid },
                    doc! { "$set": { "lastUsedAt": now_bson() } },
                )
                .await;
        });
    }

    let scopes_doc = key_doc.get_document("scopes").ok();
    let default_fin = scopes_doc
        .and_then(|s| s.get_bool("finance").ok())
        .unwrap_or(true);
    Some(McpAuthContext {
        user_id: user_oid.to_hex(),
        workspace_id: ws_oid.to_hex(),
        scopes: normalize_mcp_scopes_from_bson(scopes_doc, default_fin),
    })
}

async fn handle_single_rpc(state: &AppState, rpc: &Value, auth: &McpAuthContext) -> Option<Value> {
    let obj = match rpc.as_object() {
        Some(o) => o,
        None => return Some(json_rpc_error(None, -32600, "Invalid JSON-RPC 2.0 request")),
    };
    let id = obj.get("id").cloned();
    if obj.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") {
        return Some(json_rpc_error(id, -32600, "Invalid JSON-RPC 2.0 request"));
    }
    let Some(method) = obj.get("method").and_then(|v| v.as_str()) else {
        return Some(json_rpc_error(id, -32600, "Invalid JSON-RPC 2.0 request"));
    };
    let params = obj.get("params").and_then(|v| v.as_object());

    if method.starts_with("notifications/") {
        return id.map(|req_id| json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }));
    }

    if method == "ping" {
        return Some(json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "result": {} }));
    }

    if method == "initialize" {
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": server_info()
            }
        }));
    }

    if method == "tools/list" {
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": {
                "tools": to_mcp_tools_list(Some(&auth.scopes))
            }
        }));
    }

    if method == "tools/call" {
        let tool_name = params
            .and_then(|p| p.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if tool_name.is_empty() {
            return Some(json_rpc_error(id, -32602, "Missing tool name"));
        }
        let tool_args = params
            .and_then(|p| p.get("arguments"))
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({}));

        let ctx = ToolExecutionContext {
            user_id: auth.user_id.clone(),
            workspace_id: auth.workspace_id.clone(),
            source: "mcp".to_string(),
            allowed_scopes: Some(auth.scopes.clone()),
        };

        return match execute_manageo_tool(state, tool_name, tool_args, &ctx).await {
            Ok(data) => {
                let pretty = serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id.unwrap_or(Value::Null),
                    "result": {
                        "isError": false,
                        "content": [{ "type": "text", "text": pretty }],
                        "structuredContent": data
                    }
                }))
            }
            Err(err) => Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "isError": true,
                    "content": [{ "type": "text", "text": err }]
                }
            })),
        };
    }

    if method == "resources/list" {
        let mut resources = vec![json!({
            "uri": "manageo://workspace/overview",
            "name": "Manageo Workspace Overview",
            "description": "Summary of permitted non-Vault workspace modules.",
            "mimeType": "application/json"
        })];
        if is_module_allowed_for_scopes(Some(&auth.scopes), "tasks") {
            resources.push(json!({
                "uri": "manageo://workspace/tasks",
                "name": "Workspace Tasks",
                "description": "Active tasks in the scoped workspace.",
                "mimeType": "application/json"
            }));
        }
        if is_module_allowed_for_scopes(Some(&auth.scopes), "notes") {
            resources.push(json!({
                "uri": "manageo://workspace/notes",
                "name": "Workspace Notes",
                "description": "Notes in the scoped workspace.",
                "mimeType": "application/json"
            }));
        }
        if is_module_allowed_for_scopes(Some(&auth.scopes), "ideas") {
            resources.push(json!({
                "uri": "manageo://workspace/ideas",
                "name": "Workspace Ideas",
                "description": "Ideas in the scoped workspace.",
                "mimeType": "application/json"
            }));
        }
        if is_module_allowed_for_scopes(Some(&auth.scopes), "finance") {
            resources.push(json!({
                "uri": "manageo://workspace/finance",
                "name": "Personal Money & Accounts",
                "description": "Personal accounts, liquid cashflow & investment overview.",
                "mimeType": "application/json"
            }));
            resources.push(json!({
                "uri": "manageo://workspace/investments",
                "name": "Investment Holdings Portfolio",
                "description": "Personal investment accounts & asset holdings.",
                "mimeType": "application/json"
            }));
        }
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": { "resources": resources }
        }));
    }

    if method == "prompts/list" {
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": {
                "prompts": [
                    {
                        "name": "daily_briefing",
                        "description": "Generate a concise daily action plan from pending Manageo tasks, routines, and due bills."
                    },
                    {
                        "name": "triage_inbox",
                        "description": "Review Inbox tasks and unorganized ideas and propose priorities or schedules."
                    }
                ]
            }
        }));
    }

    if method == "prompts/get" {
        let name = params.and_then(|p| p.get("name")).and_then(|v| v.as_str()).unwrap_or("");
        if name == "daily_briefing" {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "description": "Daily Manageo Briefing",
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": "Call get_workspace_overview, list_tasks, and list_routines to summarize my priorities today, due bills, and recommended next 3 actions."
                        }
                    }]
                }
            }));
        }
        if name == "triage_inbox" {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "description": "Inbox Triage",
                    "messages": [{
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": "Call list_tasks with status='Inbox' and list_ideas, then suggest concrete priority and status updates."
                        }
                    }]
                }
            }));
        }
        return Some(json_rpc_error(id, -32602, format!("Unknown prompt: {name}")));
    }

    Some(json_rpc_error(id, -32601, format!("Method not found: {method}")))
}

async fn mcp_options() -> Response {
    (StatusCode::NO_CONTENT, cors_only_headers()).into_response()
}

async fn mcp_delete(State(state): State<AppState>, req_headers: HeaderMap) -> Response {
    if authenticate_mcp_request(&state, &req_headers).await.is_none() {
        return (
            StatusCode::UNAUTHORIZED,
            unauthorized_mcp_headers(&req_headers, &state.config.app_url),
            Json(json!({
                "error": "Unauthorized. Provide an OAuth 2.1 Bearer token or Manageo MCP API key."
            })),
        )
            .into_response();
    }
    (StatusCode::NO_CONTENT, cors_only_headers()).into_response()
}

async fn mcp_get(State(state): State<AppState>, req_headers: HeaderMap) -> Response {
    let Some(auth) = authenticate_mcp_request(&state, &req_headers).await else {
        return (
            StatusCode::UNAUTHORIZED,
            unauthorized_mcp_headers(&req_headers, &state.config.app_url),
            Json(json!({
                "error": "Unauthorized. Provide an OAuth 2.1 Bearer token or Authorization: Bearer mgo_live_... header.",
                "server": server_info(),
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "transport": "streamable-http",
            })),
        )
            .into_response();
    };

    (
        StatusCode::OK,
        cors_only_headers(),
        Json(json!({
            "status": "ready",
            "server": server_info(),
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "transport": "streamable-http",
            "workspaceId": auth.workspace_id,
            "scopes": auth.scopes,
            "toolCount": to_mcp_tools_list(Some(&auth.scopes)).len(),
        })),
    )
        .into_response()
}

async fn mcp_post(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    body_bytes: axum::body::Bytes,
) -> Response {
    let Some(auth) = authenticate_mcp_request(&state, &req_headers).await else {
        return (
            StatusCode::UNAUTHORIZED,
            unauthorized_mcp_headers(&req_headers, &state.config.app_url),
            Json(json_rpc_error(
                None,
                -32001,
                "Unauthorized: invalid or expired MCP OAuth token or API key",
            )),
        )
            .into_response();
    };

    let Ok(body) = serde_json::from_slice::<Value>(&body_bytes) else {
        return (
            StatusCode::BAD_REQUEST,
            cors_only_headers(),
            Json(json_rpc_error(None, -32700, "Parse error: invalid JSON")),
        )
            .into_response();
    };

    if let Some(arr) = body.as_array() {
        let mut responses = Vec::new();
        for item in arr {
            if let Some(res) = handle_single_rpc_clean(&state, item, &auth).await {
                responses.push(res);
            }
        }
        if responses.is_empty() {
            return (StatusCode::ACCEPTED, cors_only_headers()).into_response();
        }
        return (StatusCode::OK, cors_only_headers(), Json(Value::Array(responses))).into_response();
    }

    match handle_single_rpc_clean(&state, &body, &auth).await {
        None => (StatusCode::ACCEPTED, cors_only_headers()).into_response(),
        Some(single) => (StatusCode::OK, cors_only_headers(), Json(single)).into_response(),
    }
}

async fn handle_single_rpc_clean(
    state: &AppState,
    rpc: &Value,
    auth: &McpAuthContext,
) -> Option<Value> {
    let obj = match rpc.as_object() {
        Some(o) => o,
        None => return Some(json_rpc_error(None, -32600, "Invalid JSON-RPC 2.0 request")),
    };
    let id = obj.get("id").cloned();
    if obj.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") {
        return Some(json_rpc_error(id, -32600, "Invalid JSON-RPC 2.0 request"));
    }
    let Some(method) = obj.get("method").and_then(|v| v.as_str()) else {
        return Some(json_rpc_error(id, -32600, "Invalid JSON-RPC 2.0 request"));
    };
    let params = obj.get("params").and_then(|v| v.as_object());

    if method == "resources/read" {
        let uri = params
            .and_then(|p| p.get("uri"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if !auth.scopes.read {
            return Some(json_rpc_error(id, -32003, "API key lacks 'read' scope"));
        }
        let Some(ws_oid) = parse_oid(&auth.workspace_id) else {
            return Some(json_rpc_error(id, -32602, "Invalid workspace"));
        };
        let Some(user_oid) = parse_oid(&auth.user_id) else {
            return Some(json_rpc_error(id, -32602, "Invalid user"));
        };

        let payload: Value = match uri {
            "manageo://workspace/overview" => {
                let ctx = ToolExecutionContext {
                    user_id: auth.user_id.clone(),
                    workspace_id: auth.workspace_id.clone(),
                    source: "mcp".to_string(),
                    allowed_scopes: Some(auth.scopes.clone()),
                };
                match execute_manageo_tool(state, "get_workspace_overview", json!({}), &ctx).await {
                    Ok(v) => v,
                    Err(e) => json!({ "error": e }),
                }
            }
            "manageo://workspace/tasks" => {
                if !is_module_allowed_for_scopes(Some(&auth.scopes), "tasks") {
                    return Some(json_rpc_error(id, -32003, "MCP connection restricts access to 'tasks'"));
                }
                let docs = find_limited(&state.db, "tasks", doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } }, doc! { "createdAt": -1 }, 50).await;
                Value::Array(docs_to_json(&docs))
            }
            "manageo://workspace/notes" => {
                if !is_module_allowed_for_scopes(Some(&auth.scopes), "notes") {
                    return Some(json_rpc_error(id, -32003, "MCP connection restricts access to 'notes'"));
                }
                let docs = find_limited(&state.db, "notes", doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } }, doc! { "updatedAt": -1 }, 50).await;
                Value::Array(docs_to_json(&docs))
            }
            "manageo://workspace/ideas" => {
                if !is_module_allowed_for_scopes(Some(&auth.scopes), "ideas") {
                    return Some(json_rpc_error(id, -32003, "MCP connection restricts access to 'ideas'"));
                }
                let docs = find_limited(&state.db, "ideas", doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } }, doc! { "createdAt": -1 }, 50).await;
                Value::Array(docs_to_json(&docs))
            }
            "manageo://workspace/finance" => {
                if !is_module_allowed_for_scopes(Some(&auth.scopes), "finance") {
                    return Some(json_rpc_error(id, -32003, "MCP connection restricts access to 'finance'"));
                }
                let docs = find_limited(&state.db, "accounts", doc! { "userId": user_oid, "isDeleted": { "$ne": true } }, doc! { "createdAt": -1 }, 50).await;
                Value::Array(docs_to_json(&docs))
            }
            "manageo://workspace/investments" => {
                if !is_module_allowed_for_scopes(Some(&auth.scopes), "finance") {
                    return Some(json_rpc_error(id, -32003, "MCP connection restricts access to 'finance'"));
                }
                let docs = find_limited(&state.db, "investments", doc! { "userId": user_oid, "isDeleted": { "$ne": true } }, doc! { "createdAt": -1 }, 50).await;
                Value::Array(docs_to_json(&docs))
            }
            _ => return Some(json_rpc_error(id, -32602, format!("Unknown resource URI: {uri}"))),
        };

        let pretty = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
        return Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": {
                "contents": [{
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": pretty
                }]
            }
        }));
    }

    handle_single_rpc(state, rpc, auth).await
}

async fn find_limited(
    db: &crate::db::Db,
    col: &str,
    filter: Document,
    sort: Document,
    limit: i64,
) -> Vec<Document> {
    match db.col(col).find(filter).sort(sort).limit(limit).await {
        Ok(cursor) => cursor.try_collect().await.unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

// ============================================================================
// GET/POST /api/mcp/keys & PATCH/DELETE /api/mcp/keys/{id}
// ============================================================================

fn bson_date_iso_opt(val: Option<&Bson>) -> Option<String> {
    match val {
        Some(Bson::DateTime(dt)) => {
            DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()).map(|d| d.to_rfc3339())
        }
        _ => None,
    }
}

async fn list_mcp_keys(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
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
    let workspaces_docs: Vec<Document> = if ws_oids.is_empty() {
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

    let mut ws_name_map: HashMap<String, String> = HashMap::new();
    let mut workspaces = Vec::new();
    let ws_doc_map: HashMap<String, &Document> = workspaces_docs
        .iter()
        .filter_map(|w| get_id_string(w, "_id").map(|id| (id, w)))
        .collect();
    for m in &memberships {
        if let Some(wid) = get_id_string(m, "workspaceId") {
            if let Some(w) = ws_doc_map.get(&wid) {
                let wname = w.get_str("name").unwrap_or("Workspace").to_string();
                ws_name_map.insert(wid.clone(), wname.clone());
                workspaces.push(json!({
                    "id": wid,
                    "name": wname,
                    "type": w.get_str("type").unwrap_or("personal"),
                    "role": m.get_str("role").unwrap_or("member"),
                }));
            }
        }
    }

    let raw_keys: Vec<Document> = state
        .db
        .col("mcpapikeys")
        .find(doc! { "userId": user_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let keys: Vec<Value> = raw_keys
        .iter()
        .map(|k| {
            let wid = get_id_string(k, "workspaceId").unwrap_or_default();
            let scopes_doc = k.get_document("scopes").ok();
            let def_fin = scopes_doc.and_then(|s| s.get_bool("finance").ok()).unwrap_or(true);
            json!({
                "id": get_id_string(k, "_id").unwrap_or_default(),
                "name": k.get_str("name").unwrap_or(""),
                "keyPrefix": k.get_str("keyPrefix").unwrap_or(""),
                "workspaceId": wid,
                "workspaceName": ws_name_map.get(&wid).cloned().unwrap_or_else(|| "Workspace".to_string()),
                "scopes": normalize_mcp_scopes_from_bson(scopes_doc, def_fin),
                "isActive": k.get_bool("isActive").unwrap_or(true),
                "lastUsedAt": bson_date_iso_opt(k.get("lastUsedAt")),
                "createdAt": bson_date_iso_opt(k.get("createdAt")).unwrap_or_else(|| Utc::now().to_rfc3339()),
            })
        })
        .collect();

    // Also include active OAuth sessions for completeness
    let raw_sessions: Vec<Document> = state
        .db
        .col("oauthaccesstokens")
        .find(doc! {
            "userId": user_oid,
            "revokedAt": Bson::Null,
            "refreshExpiresAt": { "$gt": now_bson() }
        })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let client_ids: Vec<Bson> = raw_sessions
        .iter()
        .filter_map(|s| s.get_str("clientId").ok().map(|c| c.to_string()))
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::String)
        .collect();
    let clients: Vec<Document> = if client_ids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("oauthclients")
            .find(doc! { "clientId": { "$in": client_ids } })
            .await?
            .try_collect()
            .await?
    };
    let mut client_name_map = HashMap::new();
    for c in clients {
        if let (Ok(cid), Ok(cname)) = (c.get_str("clientId"), c.get_str("clientName")) {
            client_name_map.insert(cid.to_string(), cname.to_string());
        }
    }

    let oauth_sessions: Vec<Value> = raw_sessions
        .iter()
        .map(|tok| {
            let cid = tok.get_str("clientId").unwrap_or("");
            let wid = get_id_string(tok, "workspaceId").unwrap_or_default();
            let scopes_doc = tok.get_document("scopes").ok();
            let def_fin = scopes_doc.and_then(|s| s.get_bool("finance").ok()).unwrap_or(false);
            json!({
                "id": get_id_string(tok, "_id").unwrap_or_default(),
                "clientId": cid,
                "clientName": client_name_map.get(cid).cloned().unwrap_or_else(|| "MCP OAuth App".to_string()),
                "workspaceId": wid,
                "workspaceName": ws_name_map.get(&wid).cloned().unwrap_or_else(|| "Workspace".to_string()),
                "scopes": normalize_mcp_scopes_from_bson(scopes_doc, def_fin),
                "lastUsedAt": bson_date_iso_opt(tok.get("lastUsedAt")),
                "expiresAt": bson_date_iso_opt(tok.get("expiresAt")).unwrap_or_else(|| Utc::now().to_rfc3339()),
                "createdAt": bson_date_iso_opt(tok.get("createdAt")).unwrap_or_else(|| Utc::now().to_rfc3339()),
            })
        })
        .collect();

    Ok(Json(json!({
        "keys": keys,
        "workspaces": workspaces,
        "oauthSessions": oauth_sessions,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateMcpKeyBody {
    name: String,
    workspace_id: String,
    scopes: Value,
}

async fn create_mcp_key(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateMcpKeyBody>,
) -> AppResult<Json<Value>> {
    let name = body.name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err(AppError::bad_request("Invalid MCP key name"));
    }
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let ws_oid = parse_oid(&body.workspace_id).ok_or_else(|| AppError::bad_request("Invalid workspaceId"))?;

    let membership = state
        .db
        .col("workspacememberships")
        .find_one(doc! {
            "userId": user_oid,
            "workspaceId": ws_oid,
            "status": { "$ne": "suspended" }
        })
        .await?;
    if membership.is_none() {
        return Err(AppError::forbidden("You do not belong to that workspace"));
    }

    let default_fin = body
        .scopes
        .get("finance")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let normalized = normalize_mcp_scopes_from_json(Some(&body.scopes), default_fin);
    let (raw_token, key_prefix, key_hash) = generate_mcp_token();

    let oid = ObjectId::new();
    let now = now_bson();
    state
        .db
        .col("mcpapikeys")
        .insert_one(doc! {
            "_id": oid,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "name": name,
            "keyPrefix": &key_prefix,
            "keyHash": &key_hash,
            "scopes": scopes_to_bson(&normalized),
            "isActive": true,
            "lastUsedAt": Bson::Null,
            "expiresAt": Bson::Null,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(Json(json!({
        "success": true,
        "rawToken": raw_token,
        "key": {
            "id": oid.to_hex(),
            "name": name,
            "keyPrefix": key_prefix,
            "workspaceId": ws_oid.to_hex(),
            "scopes": normalized,
            "isActive": true,
        }
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchMcpKeyBody {
    is_active: Option<bool>,
    scopes: Option<Value>,
}

async fn patch_mcp_key(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchMcpKeyBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let key_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid key ID"))?;

    let mut set_doc = doc! { "updatedAt": now_bson() };
    if let Some(active) = body.is_active {
        set_doc.insert("isActive", active);
    }
    let mut norm_opt = None;
    if let Some(ref sc) = body.scopes {
        let def_fin = sc.get("finance").and_then(|v| v.as_bool()).unwrap_or(false);
        let norm = normalize_mcp_scopes_from_json(Some(sc), def_fin);
        set_doc.insert("scopes", scopes_to_bson(&norm));
        norm_opt = Some(norm);
    }

    let updated = state
        .db
        .col("mcpapikeys")
        .find_one_and_update(
            doc! { "_id": key_oid, "userId": user_oid },
            doc! { "$set": set_doc },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("MCP API key not found"))?;

    Ok(Json(json!({
        "success": true,
        "isActive": updated.get_bool("isActive").unwrap_or(true),
        "scopes": norm_opt,
    })))
}

async fn delete_mcp_key(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let key_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid key ID"))?;

    let deleted = state
        .db
        .col("mcpapikeys")
        .find_one_and_delete(doc! { "_id": key_oid, "userId": user_oid })
        .await?;
    if deleted.is_none() {
        return Err(AppError::not_found("MCP API key not found"));
    }
    Ok(Json(json!({ "success": true })))
}

use std::convert::Infallible;
use std::time::Duration;

use async_stream::stream;
use axum::body::Body;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{bson_to_json, get_id_string, json_to_bson, now_bson, parse_oid};
use crate::error::{AppError, AppResult};
use crate::services::llm::{
    build_fallback_support_reply, build_founder_knowledge_prompt, build_support_system_prompt,
    detect_speech_lang, execute_manageo_tool, find_tool_spec, generate_agent_turn,
    get_voice_tone_instruction, get_voice_tone_style_tag, parse_support_model_output,
    redact_secret_tokens, resolve_effective_ai_targets, run_manageo_agent_graph,
    sanitize_ai_error_for_client, should_require_approval, split_text_for_speech,
    strip_markdown_for_speech, to_live_function_declarations, try_decrypt_server_secret,
    AgentGraphParams, AgentMessageTurn, LlmError, PendingApprovalDecision,
    SupportUserDiagnosticContext, ToolExecutionContext,
};
use crate::services::workspace::{resolve_active_workspace, verify_workspace_access, Role};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/ai/chat", post(ai_chat))
        .route(
            "/api/ai/conversations",
            get(list_conversations).post(create_conversation),
        )
        .route(
            "/api/ai/conversations/{id}",
            get(get_conversation)
                .patch(patch_conversation)
                .delete(delete_conversation),
        )
        .route("/api/ai/support", post(ai_support))
        .route("/api/ai/tool-execute", post(ai_tool_execute))
        .route("/api/ai/stt", get(stt_availability).post(stt_transcribe))
        .route("/api/ai/tts", post(tts_synthesize))
        .route(
            "/api/ai/live-token",
            get(live_token_get).post(live_token_post),
        )
}

fn bson_date_iso(val: Option<&Bson>) -> Option<String> {
    match val {
        Some(Bson::DateTime(dt)) => {
            DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()).map(|d| d.to_rfc3339())
        }
        Some(Bson::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn derive_conversation_title(text: &str) -> String {
    let cleaned: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return "New Chat".to_string();
    }
    if cleaned.chars().count() > 52 {
        let prefix: String = cleaned.chars().take(49).collect();
        format!("{prefix}...")
    } else {
        cleaned
    }
}

fn escape_regex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

async fn resolve_ws_id(
    state: &AppState,
    user: &AuthUser,
    requested: Option<&str>,
) -> AppResult<ObjectId> {
    let req_ws = requested
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .or(user.active_workspace_id.as_deref());
    let ws = resolve_active_workspace(&state.db, &user.id, req_ws).await?;
    ws.get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid workspace ID"))
}

// ============================================================================
// POST /api/ai/chat
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatInputMsg {
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatRequestBody {
    conversation_id: Option<String>,
    message: Option<String>,
    messages: Option<Vec<ChatInputMsg>>,
    workspace_id: Option<String>,
    permission_mode: Option<String>,
    voice_mode: Option<bool>,
    voice_tone: Option<String>,
    pending_approvals: Option<Vec<PendingApprovalDecision>>,
    stream: Option<bool>,
}

async fn ai_chat(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<ChatRequestBody>,
) -> Response {
    match ai_chat_inner(state, user, body).await {
        Ok(resp) => resp,
        Err(err) => err.into_response(),
    }
}

async fn ai_chat_inner(
    state: AppState,
    user: AuthUser,
    body: ChatRequestBody,
) -> AppResult<Response> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let ws_oid = if let Some(ref wid) = body.workspace_id {
        let access = verify_workspace_access(&state.db, &user.id, wid, Role::Viewer, None).await?;
        access
            .workspace
            .get_object_id("_id")
            .map_err(|_| AppError::bad_request("Invalid workspaceId"))?
    } else {
        resolve_ws_id(&state, &user, None).await?
    };
    let workspace_id = ws_oid.to_hex();

    let latest_incoming = body
        .message
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            body.messages
                .as_ref()
                .and_then(|m| m.last())
                .map(|m| m.content.trim().to_string())
        })
        .unwrap_or_default();

    let convs_col = state.db.col("aiconversations");
    let msgs_col = state.db.col("aimessages");

    let mut conv_doc = if let Some(cid) = body.conversation_id.as_deref().and_then(parse_oid) {
        convs_col
            .find_one(doc! { "_id": cid, "userId": user_oid })
            .await?
    } else {
        None
    };

    let conv_oid = if let Some(ref mut doc_ref) = conv_doc {
        let existing_title = doc_ref.get_str("title").unwrap_or("");
        if (existing_title.is_empty() || existing_title == "New Chat") && !latest_incoming.is_empty() {
            let new_title = derive_conversation_title(&latest_incoming);
            let _ = convs_col
                .update_one(
                    doc! { "_id": doc_ref.get_object_id("_id").unwrap() },
                    doc! { "$set": { "title": &new_title, "updatedAt": now_bson() } },
                )
                .await;
            doc_ref.insert("title", new_title);
        }
        doc_ref
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid conversation ID"))?
    } else {
        let new_id = ObjectId::new();
        let now = now_bson();
        let title = derive_conversation_title(&latest_incoming);
        let new_doc = doc! {
            "_id": new_id,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "title": &title,
            "summary": "",
            "messageCount": 0_i64,
            "lastMessageAt": now,
            "isPinned": false,
            "pendingApprovalState": Bson::Null,
            "createdAt": now,
            "updatedAt": now,
        };
        convs_col.insert_one(new_doc.clone()).await?;
        conv_doc = Some(new_doc);
        new_id
    };

    let conv_ref = conv_doc.as_ref().unwrap();
    let conv_title = conv_ref.get_str("title").unwrap_or("New Chat").to_string();
    let conv_summary = conv_ref.get_str("summary").unwrap_or("").to_string();
    let pending_approvals = body.pending_approvals.clone().unwrap_or_default();

    if !latest_incoming.is_empty() && pending_approvals.is_empty() {
        let now = now_bson();
        msgs_col
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "conversationId": conv_oid,
                "userId": user_oid,
                "workspaceId": ws_oid,
                "role": "user",
                "content": &latest_incoming,
                "executedActions": [],
                "pendingCalls": [],
                "resolved": true,
                "ragSources": [],
                "createdAt": now,
                "updatedAt": now,
            })
            .await?;
    }

    let mut graph_history: Vec<AgentMessageTurn> = Vec::new();
    if !pending_approvals.is_empty() {
        if let Ok(pending_state) = conv_ref.get_document("pendingApprovalState") {
            if let Some(mid) = pending_state.get_str("messageId").ok().and_then(parse_oid) {
                let _ = msgs_col
                    .update_one(
                        doc! { "_id": mid, "userId": user_oid },
                        doc! { "$set": { "resolved": true, "updatedAt": now_bson() } },
                    )
                    .await;
            }
            if let Ok(snap_arr) = pending_state.get_array("historySnapshot") {
                for item in snap_arr {
                    if let Ok(turn) = serde_json::from_value::<AgentMessageTurn>(bson_to_json(item)) {
                        graph_history.push(turn);
                    }
                }
            }
        }
    }

    if graph_history.is_empty() {
        let mut recent: Vec<Document> = msgs_col
            .find(doc! { "conversationId": conv_oid, "userId": user_oid })
            .sort(doc! { "createdAt": -1 })
            .limit(22)
            .await?
            .try_collect()
            .await?;
        recent.reverse();
        for m in recent {
            let content = m.get_str("content").unwrap_or("").trim().to_string();
            if content.is_empty() {
                continue;
            }
            let role = m.get_str("role").unwrap_or("user").to_string();
            graph_history.push(AgentMessageTurn {
                role,
                content,
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            });
        }
        if graph_history.is_empty() {
            if let Some(input_msgs) = &body.messages {
                for m in input_msgs {
                    if !m.content.trim().is_empty() {
                        graph_history.push(AgentMessageTurn {
                            role: m.role.clone(),
                            content: m.content.clone(),
                            tool_calls: None,
                            tool_call_id: None,
                            tool_name: None,
                        });
                    }
                }
            }
        }
    }

    let latest_query_for_rag = if !latest_incoming.is_empty() {
        latest_incoming.clone()
    } else {
        graph_history
            .iter()
            .rev()
            .find(|m| m.role == "user")
            .map(|m| m.content.clone())
            .unwrap_or_else(|| "workspace overview".to_string())
    };

    let graph_res = match run_manageo_agent_graph(
        &state,
        AgentGraphParams {
            user_id: user.id.clone(),
            workspace_id: workspace_id.clone(),
            history: graph_history,
            latest_user_message: latest_query_for_rag,
            conversation_summary: conv_summary,
            permission_mode_override: body.permission_mode.clone(),
            voice_mode: body.voice_mode.unwrap_or(false),
            voice_tone: body
                .voice_tone
                .clone()
                .unwrap_or_else(|| "friendly".to_string()),
            pending_approvals,
        },
    )
    .await
    {
        Ok(res) => res,
        Err(LlmError::MissingKey(msg)) => {
            return Ok((
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": sanitize_ai_error_for_client(&msg, false),
                    "code": "MISSING_API_KEY"
                })),
            )
                .into_response());
        }
        Err(LlmError::Failed(msg, is_custom)) => {
            return Ok((
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": sanitize_ai_error_for_client(&msg, is_custom),
                })),
            )
                .into_response());
        }
    };

    let assistant_msg_oid = ObjectId::new();
    let now = now_bson();
    let exec_bson = json_to_bson(&json!(graph_res.executed_actions));
    let pending_bson = json_to_bson(&json!(graph_res.pending_calls));
    let rag_bson = json_to_bson(&json!(graph_res.rag_sources));

    msgs_col
        .insert_one(doc! {
            "_id": assistant_msg_oid,
            "conversationId": conv_oid,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "role": "assistant",
            "content": &graph_res.reply,
            "executedActions": exec_bson,
            "pendingCalls": pending_bson,
            "resolved": graph_res.status != "requires_approval",
            "provider": &graph_res.provider_used,
            "model": &graph_res.model_used,
            "ragSources": rag_bson,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let total_count = msgs_col
        .count_documents(doc! { "conversationId": conv_oid, "userId": user_oid })
        .await
        .unwrap_or(0) as i64;

    let pending_state_bson = if graph_res.status == "requires_approval" && !graph_res.pending_calls.is_empty() {
        json_to_bson(&json!({
            "messageId": assistant_msg_oid.to_hex(),
            "pendingCalls": graph_res.pending_calls,
            "historySnapshot": graph_res.history_snapshot,
        }))
    } else {
        Bson::Null
    };

    convs_col
        .update_one(
            doc! { "_id": conv_oid },
            doc! {
                "$set": {
                    "messageCount": total_count,
                    "lastMessageAt": now,
                    "pendingApprovalState": pending_state_bson,
                    "updatedAt": now,
                }
            },
        )
        .await?;

    let response_payload = json!({
        "status": graph_res.status,
        "conversationId": conv_oid.to_hex(),
        "conversationTitle": conv_title,
        "messageId": assistant_msg_oid.to_hex(),
        "reply": graph_res.reply,
        "executedActions": graph_res.executed_actions,
        "pendingCalls": graph_res.pending_calls,
        "ragSources": graph_res.rag_sources,
        "mutated": graph_res.mutated,
        "provider": graph_res.provider_used,
        "model": graph_res.model_used,
    });

    if body.stream == Some(true) {
        let reply_str = graph_res.reply;
        let sse_stream = stream! {
            for chunk in reply_str.chars().collect::<Vec<_>>().chunks(24) {
                let text: String = chunk.iter().collect();
                yield Ok::<Event, Infallible>(
                    Event::default().event("delta").data(json!({ "text": text }).to_string())
                );
            }
            yield Ok::<Event, Infallible>(
                Event::default().event("done").data(response_payload.to_string())
            );
        };
        return Ok(Sse::new(sse_stream)
            .keep_alive(KeepAlive::default())
            .into_response());
    }

    Ok(Json(response_payload).into_response())
}

// ============================================================================
// GET/POST /api/ai/conversations & GET/PATCH/DELETE /api/ai/conversations/{id}
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListConversationsQuery {
    workspace_id: Option<String>,
    q: Option<String>,
}

async fn list_conversations(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ListConversationsQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let mut filter = doc! { "userId": user_oid };
    if let Ok(ws_oid) = resolve_ws_id(&state, &user, query.workspace_id.as_deref()).await {
        filter.insert("workspaceId", ws_oid);
    }
    if let Some(q) = query.q.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        filter.insert("title", doc! { "$regex": escape_regex(q), "$options": "i" });
    }

    let docs: Vec<Document> = state
        .db
        .col("aiconversations")
        .find(filter)
        .sort(doc! { "isPinned": -1, "lastMessageAt": -1 })
        .limit(50)
        .await?
        .try_collect()
        .await?;

    let conversations: Vec<Value> = docs
        .iter()
        .map(|c| {
            json!({
                "id": get_id_string(c, "_id").unwrap_or_default(),
                "title": c.get_str("title").unwrap_or("New Chat"),
                "messageCount": c.get_i64("messageCount").or_else(|_| c.get_i32("messageCount").map(|v| v as i64)).unwrap_or(0),
                "lastMessageAt": bson_date_iso(c.get("lastMessageAt")),
                "isPinned": c.get_bool("isPinned").unwrap_or(false),
                "workspaceId": get_id_string(c, "workspaceId").unwrap_or_default(),
            })
        })
        .collect();

    Ok(Json(json!({ "conversations": conversations })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateConversationBody {
    title: Option<String>,
    workspace_id: Option<String>,
}

async fn create_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    body: Option<Json<CreateConversationBody>>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let req_body = body.map(|b| b.0).unwrap_or(CreateConversationBody {
        title: None,
        workspace_id: None,
    });
    let ws_oid = resolve_ws_id(&state, &user, req_body.workspace_id.as_deref()).await?;
    let title = req_body
        .title
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("New Chat")
        .chars()
        .take(160)
        .collect::<String>();

    let oid = ObjectId::new();
    let now = now_bson();
    state
        .db
        .col("aiconversations")
        .insert_one(doc! {
            "_id": oid,
            "userId": user_oid,
            "workspaceId": ws_oid,
            "title": &title,
            "summary": "",
            "messageCount": 0_i64,
            "lastMessageAt": now,
            "isPinned": false,
            "pendingApprovalState": Bson::Null,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(Json(json!({
        "conversation": {
            "id": oid.to_hex(),
            "title": title,
            "messageCount": 0,
            "lastMessageAt": bson_date_iso(Some(&Bson::DateTime(now))),
            "isPinned": false,
            "workspaceId": ws_oid.to_hex(),
        }
    })))
}

async fn get_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let conv_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid conversation ID"))?;
    let conv = state
        .db
        .col("aiconversations")
        .find_one(doc! { "_id": conv_oid, "userId": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    let msgs: Vec<Document> = state
        .db
        .col("aimessages")
        .find(doc! { "conversationId": conv_oid, "userId": user_oid })
        .sort(doc! { "createdAt": 1 })
        .limit(200)
        .await?
        .try_collect()
        .await?;

    let msg_count = conv
        .get_i64("messageCount")
        .or_else(|_| conv.get_i32("messageCount").map(|v| v as i64))
        .unwrap_or(msgs.len() as i64);

    let messages: Vec<Value> = msgs
        .iter()
        .map(|m| {
            json!({
                "id": get_id_string(m, "_id").unwrap_or_default(),
                "role": m.get_str("role").unwrap_or("assistant"),
                "content": m.get_str("content").unwrap_or(""),
                "executedActions": m.get("executedActions").map(bson_to_json).unwrap_or_else(|| json!([])),
                "pendingCalls": m.get("pendingCalls").map(bson_to_json).unwrap_or_else(|| json!([])),
                "resolved": m.get_bool("resolved").unwrap_or(true),
                "provider": m.get_str("provider").ok(),
                "model": m.get_str("model").ok(),
                "ragSources": m.get("ragSources").map(bson_to_json).unwrap_or_else(|| json!([])),
                "createdAt": bson_date_iso(m.get("createdAt")),
            })
        })
        .collect();

    Ok(Json(json!({
        "conversation": {
            "id": conv_oid.to_hex(),
            "title": conv.get_str("title").unwrap_or("New Chat"),
            "messageCount": msg_count,
            "lastMessageAt": bson_date_iso(conv.get("lastMessageAt")),
            "isPinned": conv.get_bool("isPinned").unwrap_or(false),
            "workspaceId": get_id_string(&conv, "workspaceId").unwrap_or_default(),
        },
        "messages": messages,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchConversationBody {
    title: Option<String>,
    is_pinned: Option<bool>,
}

async fn patch_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchConversationBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let conv_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid conversation ID"))?;
    let mut set_doc = doc! { "updatedAt": now_bson() };
    if let Some(t) = body.title.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("title", t.chars().take(160).collect::<String>());
    }
    if let Some(p) = body.is_pinned {
        set_doc.insert("isPinned", p);
    }

    let updated = state
        .db
        .col("aiconversations")
        .find_one_and_update(
            doc! { "_id": conv_oid, "userId": user_oid },
            doc! { "$set": set_doc },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    Ok(Json(json!({
        "conversation": {
            "id": conv_oid.to_hex(),
            "title": updated.get_str("title").unwrap_or("New Chat"),
            "isPinned": updated.get_bool("isPinned").unwrap_or(false),
        }
    })))
}

async fn delete_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let conv_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid conversation ID"))?;
    let deleted = state
        .db
        .col("aiconversations")
        .find_one_and_delete(doc! { "_id": conv_oid, "userId": user_oid })
        .await?;
    if deleted.is_none() {
        return Err(AppError::not_found("Conversation not found"));
    }
    let _ = state
        .db
        .col("aimessages")
        .delete_many(doc! { "conversationId": conv_oid, "userId": user_oid })
        .await;
    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// POST /api/ai/support
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SupportMessageInput {
    role: String,
    content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SupportChatBody {
    messages: Vec<SupportMessageInput>,
    #[serde(default)]
    escalate: bool,
}

async fn ai_support(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<SupportChatBody>,
) -> AppResult<Json<Value>> {
    if body.messages.is_empty() || body.messages.len() > 16 {
        return Err(AppError::bad_request("Please enter a valid support question."));
    }
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?;
    let open_tickets_count = state
        .db
        .col("supporttickets")
        .count_documents(doc! { "userId": user_oid, "status": { "$ne": "resolved" } })
        .await
        .unwrap_or(0);
    let active_ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref())
        .await
        .ok();

    let prefs = user_doc.as_ref().and_then(|u| u.get_document("preferences").ok());
    let mut disabled_modules = Vec::new();
    if let Some(mods) = prefs.and_then(|p| p.get_document("modules").ok()) {
        for (k, v) in mods {
            if v.as_bool() == Some(false) {
                disabled_modules.push(k.clone());
            }
        }
    }
    let use_custom = prefs
        .and_then(|p| p.get_document("aiSettings").ok())
        .and_then(|a| a.get_bool("useCustomProvider").ok())
        .unwrap_or(false);
    let plan = user_doc
        .as_ref()
        .and_then(|u| u.get_document("subscription").ok())
        .and_then(|s| s.get_str("plan").ok())
        .unwrap_or("free")
        .to_string();

    let mut ws_role = "owner".to_string();
    if let Some(ws_oid) = active_ws.as_ref().and_then(|w| w.get_object_id("_id").ok()) {
        if let Ok(Some(mem)) = state
            .db
            .col("workspacememberships")
            .find_one(doc! { "workspaceId": ws_oid, "userId": user_oid })
            .await
        {
            ws_role = mem.get_str("role").unwrap_or("owner").to_string();
        }
    }

    let diag = SupportUserDiagnosticContext {
        user_name: user_doc
            .as_ref()
            .and_then(|u| u.get_str("name").ok().map(String::from))
            .or_else(|| Some(user.name.clone())),
        plan,
        disabled_modules,
        active_workspace_name: active_ws
            .as_ref()
            .and_then(|w| w.get_str("name").ok())
            .unwrap_or("Personal")
            .to_string(),
        active_workspace_type: active_ws
            .as_ref()
            .and_then(|w| w.get_str("type").ok())
            .unwrap_or("personal")
            .to_string(),
        active_workspace_role: ws_role,
        use_custom_ai_provider: use_custom,
        open_tickets_count,
    };

    let latest_user_message = body
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.trim().to_string())
        .unwrap_or_else(|| body.messages.last().map(|m| m.content.trim().to_string()).unwrap_or_default());

    let mut parsed_out = None;
    let mut source = "fallback";

    if let Ok(targets) = resolve_effective_ai_targets(&state, &user.id).await {
        let sys_prompt = build_support_system_prompt(&diag);
        let turns: Vec<AgentMessageTurn> = body
            .messages
            .iter()
            .map(|m| AgentMessageTurn {
                role: m.role.clone(),
                content: m.content.clone(),
                tool_calls: None,
                tool_call_id: None,
                tool_name: None,
            })
            .collect();
        match generate_agent_turn(&state.http, &state.config, &targets.candidates, &sys_prompt, &turns, false).await {
            Ok(res) if !res.text.trim().is_empty() => {
                parsed_out = Some(parse_support_model_output(&res.text, &latest_user_message));
                source = "ai";
            }
            Ok(_) => {}
            Err(e) => {
                tracing::warn!("[Instant Support AI Fallback] {}", redact_secret_tokens(&e.to_string()));
            }
        }
    }

    let out = parsed_out.unwrap_or_else(|| build_fallback_support_reply(&latest_user_message, &diag));

    let mut created_ticket: Option<Value> = None;
    if body.escalate {
        let count = state.db.col("supporttickets").count_documents(doc! {}).await.unwrap_or(0);
        let ticket_number = format!("TICK-{}", 1000 + count + 1);
        let tid = ObjectId::new();
        let now = now_bson();
        let sender_role = if user.is_platform_admin { "admin" } else { "user" };
        let _ = state
            .db
            .col("supporttickets")
            .insert_one(doc! {
                "_id": tid,
                "ticketNumber": &ticket_number,
                "userId": user_oid,
                "subject": &out.ticket_draft.subject,
                "category": &out.ticket_draft.category,
                "priority": &out.ticket_draft.priority,
                "status": "open",
                "userHasUnread": false,
                "staffHasUnread": true,
                "messages": [{
                    "_id": ObjectId::new(),
                    "senderId": user_oid,
                    "senderName": &user.name,
                    "senderRole": sender_role,
                    "message": &out.ticket_draft.summary,
                    "attachments": [],
                    "createdAt": now,
                }],
                "lastReplyAt": now,
                "createdAt": now,
                "updatedAt": now,
            })
            .await;
        created_ticket = Some(json!({
            "ticketId": tid.to_hex(),
            "ticketNumber": ticket_number,
        }));
    }

    Ok(Json(json!({
        "reply": out.reply,
        "suggestTicket": out.suggest_ticket,
        "ticketDraft": out.ticket_draft,
        "quickLinks": out.quick_links,
        "source": source,
        "escalatedTicket": created_ticket,
    })))
}

// ============================================================================
// POST /api/ai/tool-execute
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolExecuteBody {
    tool_name: String,
    #[serde(default)]
    args: Value,
    workspace_id: Option<String>,
    permission_mode: Option<String>,
    confirmed: Option<bool>,
}

async fn ai_tool_execute(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<ToolExecuteBody>,
) -> AppResult<Json<Value>> {
    let spec = find_tool_spec(&body.tool_name)
        .ok_or_else(|| AppError::not_found(format!("Unknown tool: {}", body.tool_name)))?;

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let mut effective_mode = body.permission_mode.clone().unwrap_or_default();
    if effective_mode.is_empty() {
        effective_mode = "default_approved".to_string();
        if let Ok(Some(u)) = state.db.col("users").find_one(doc! { "_id": user_oid }).await {
            if let Ok(mode) = u
                .get_document("preferences")
                .and_then(|p| p.get_document("aiSettings"))
                .and_then(|a| a.get_str("permissionMode"))
            {
                effective_mode = mode.to_string();
            }
        }
    }

    if should_require_approval(spec.mutability, &effective_mode) && body.confirmed != Some(true) {
        return Ok(Json(json!({
            "status": "requires_approval",
            "permissionMode": effective_mode,
            "call": {
                "name": spec.name,
                "args": body.args,
                "mutability": spec.mutability,
                "description": spec.description,
            }
        })));
    }

    let ws_oid = resolve_ws_id(&state, &user, body.workspace_id.as_deref()).await?;
    let ctx = ToolExecutionContext {
        user_id: user.id,
        workspace_id: ws_oid.to_hex(),
        source: "assistant".to_string(),
        allowed_scopes: None,
    };

    match execute_manageo_tool(&state, spec.name, body.args, &ctx).await {
        Ok(data) => Ok(Json(json!({
            "status": "executed",
            "ok": true,
            "data": data,
            "mutability": spec.mutability,
        }))),
        Err(err) => Ok(Json(json!({
            "status": "executed",
            "ok": false,
            "error": err,
            "mutability": spec.mutability,
        }))),
    }
}

// ============================================================================
// GET / POST /api/ai/stt
// ============================================================================

async fn resolve_stt_credential(state: &AppState, user_id: &str) -> Option<(String, String)> {
    let user_oid = parse_oid(user_id)?;
    let user_doc = state.db.col("users").find_one(doc! { "_id": user_oid }).await.ok().flatten();
    let cfg = state
        .db
        .col("platformaiconfigs")
        .find_one(doc! { "key": "default" })
        .await
        .ok()
        .flatten();
    let secret = &state.config.nextauth_secret;

    let user_ai = user_doc
        .as_ref()
        .and_then(|u| u.get_document("preferences").ok())
        .and_then(|p| p.get_document("aiSettings").ok());

    let use_custom = user_ai.and_then(|a| a.get_bool("useCustomProvider").ok()).unwrap_or(false);
    let custom_prov = user_ai.and_then(|a| a.get_str("customProvider").ok()).unwrap_or("");
    let custom_key = if use_custom {
        try_decrypt_server_secret(user_ai.and_then(|a| a.get_str("encryptedCustomApiKey").ok()), secret)
    } else {
        String::new()
    };

    if custom_prov == "groq" && !custom_key.is_empty() {
        return Some(("groq".to_string(), custom_key));
    }
    if custom_prov == "openai" && !custom_key.is_empty() && !custom_key.starts_with("sk-or-") {
        return Some(("openai".to_string(), custom_key));
    }
    if custom_prov == "gemini" && !custom_key.is_empty() {
        return Some(("gemini".to_string(), custom_key));
    }

    let mut groq_key = try_decrypt_server_secret(
        cfg.as_ref().and_then(|c| c.get_str("encryptedGroqApiKey").ok()),
        secret,
    );
    if groq_key.is_empty() {
        groq_key = std::env::var("GROQ_API_KEY").unwrap_or_default().trim().to_string();
    }
    if !groq_key.is_empty() {
        return Some(("groq".to_string(), groq_key));
    }

    let mut openai_key = try_decrypt_server_secret(
        cfg.as_ref().and_then(|c| c.get_str("encryptedOpenaiApiKey").ok()),
        secret,
    );
    if openai_key.is_empty() {
        openai_key = state.config.openai_api_key.clone();
    }
    if !openai_key.is_empty() && !openai_key.starts_with("sk-or-") {
        return Some(("openai".to_string(), openai_key));
    }

    let mut gemini_key = try_decrypt_server_secret(
        user_ai.and_then(|a| a.get_str("encryptedGeminiApiKey").ok()),
        secret,
    );
    if gemini_key.is_empty() {
        gemini_key = try_decrypt_server_secret(
            cfg.as_ref().and_then(|c| c.get_str("encryptedGeminiApiKey").ok()),
            secret,
        );
    }
    if gemini_key.is_empty() {
        gemini_key = state.config.gemini_api_key.clone();
    }
    if gemini_key.is_empty() {
        gemini_key = std::env::var("GOOGLE_API_KEY").unwrap_or_default().trim().to_string();
    }
    if !gemini_key.is_empty() {
        return Some(("gemini".to_string(), gemini_key));
    }
    None
}

async fn stt_availability(State(state): State<AppState>, user: AuthUser) -> Json<Value> {
    let cred = resolve_stt_credential(&state, &user.id).await;
    Json(json!({
        "available": cred.is_some(),
        "provider": cred.map(|(p, _)| p),
    }))
}

async fn stt_transcribe(
    State(state): State<AppState>,
    user: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<Value>> {
    let (provider, api_key) = resolve_stt_credential(&state, &user.id)
        .await
        .ok_or_else(|| AppError::bad_request("Server speech transcription provider is not configured."))?;

    let mut audio_bytes: Option<Vec<u8>> = None;
    let mut mime_type = "audio/webm".to_string();
    let mut lang = "en-US".to_string();

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "lang" {
            if let Ok(t) = field.text().await {
                lang = t;
            }
        } else if name == "audio" {
            if let Some(ct) = field.content_type() {
                mime_type = ct.to_string();
            }
            if let Ok(bytes) = field.bytes().await {
                audio_bytes = Some(bytes.to_vec());
            }
        }
    }

    let bytes = audio_bytes.ok_or_else(|| AppError::bad_request("Audio file is required"))?;
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
        return Err(AppError::bad_request("Invalid audio clip size"));
    }

    let iso_lang = if lang.starts_with("bn") { "bn" } else { "en" };

    if provider == "groq" || provider == "openai" {
        let endpoint = if provider == "groq" {
            "https://api.groq.com/openai/v1/audio/transcriptions"
        } else {
            "https://api.openai.com/v1/audio/transcriptions"
        };
        let model = if provider == "groq" { "whisper-large-v3-turbo" } else { "whisper-1" };
        let part = reqwest::multipart::Part::bytes(bytes)
            .file_name("voice.webm")
            .mime_str(&mime_type)
            .map_err(|_| AppError::bad_request("Invalid audio MIME type"))?;
        let form = reqwest::multipart::Form::new()
            .part("file", part)
            .text("model", model.to_string())
            .text("language", iso_lang.to_string());

        let resp = state
            .http
            .post(endpoint)
            .bearer_auth(&api_key)
            .timeout(Duration::from_secs(15))
            .multipart(form)
            .send()
            .await
            .map_err(|e| AppError::internal(format!("Speech transcription failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(AppError::internal("Speech transcription failed upstream"));
        }
        let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        let text = data.get("text").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        return Ok(Json(json!({ "text": text })));
    }

    // Gemini multimodal transcription
    let b64 = BASE64_STD.encode(&bytes);
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key={}",
        urlencoding::encode(&api_key)
    );
    let prompt_text = format!(
        "Transcribe this spoken user command verbatim (expected language: {}). Return only the exact transcript text, or an empty string if silent.",
        if iso_lang == "bn" { "Bengali or English" } else { "English or Bengali" }
    );
    let resp = state
        .http
        .post(&url)
        .timeout(Duration::from_secs(20))
        .json(&json!({
            "contents": [{
                "role": "user",
                "parts": [
                    { "inlineData": { "data": b64, "mimeType": mime_type } },
                    { "text": prompt_text }
                ]
            }]
        }))
        .send()
        .await
        .map_err(|e| AppError::internal(format!("Gemini STT failed: {e}")))?;
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    let text = data
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    Ok(Json(json!({ "text": text })))
}

// ============================================================================
// POST /api/ai/tts
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TtsRequestBody {
    text: String,
    lang: Option<String>,
    gender: Option<String>,
    tone: Option<String>,
    speed: Option<String>,
}

async fn resolve_tts_credentials(state: &AppState, user_id: &str) -> (String, String) {
    let mut db_gemini = String::new();
    let mut db_openai = String::new();
    let secret = &state.config.nextauth_secret;

    if let Some(user_oid) = parse_oid(user_id) {
        let user_doc = state.db.col("users").find_one(doc! { "_id": user_oid }).await.ok().flatten();
        let cfg = state
            .db
            .col("platformaiconfigs")
            .find_one(doc! { "key": "default" })
            .await
            .ok()
            .flatten();

        let user_ai = user_doc
            .as_ref()
            .and_then(|u| u.get_document("preferences").ok())
            .and_then(|p| p.get_document("aiSettings").ok());

        let use_custom = user_ai.and_then(|a| a.get_bool("useCustomProvider").ok()).unwrap_or(false);
        let custom_prov = user_ai.and_then(|a| a.get_str("customProvider").ok()).unwrap_or("");
        let custom_key = if use_custom {
            try_decrypt_server_secret(user_ai.and_then(|a| a.get_str("encryptedCustomApiKey").ok()), secret)
        } else {
            String::new()
        };

        if custom_prov == "gemini" && !custom_key.is_empty() {
            db_gemini = custom_key;
        } else if custom_prov == "openai" && !custom_key.is_empty() && !custom_key.starts_with("sk-or-") {
            db_openai = custom_key;
        }

        if db_gemini.is_empty() {
            db_gemini = try_decrypt_server_secret(
                user_ai.and_then(|a| a.get_str("encryptedGeminiApiKey").ok()),
                secret,
            );
            if db_gemini.is_empty() {
                db_gemini = try_decrypt_server_secret(
                    cfg.as_ref().and_then(|c| c.get_str("encryptedGeminiApiKey").ok()),
                    secret,
                );
            }
        }
        if db_openai.is_empty() {
            let plat_oai = try_decrypt_server_secret(
                cfg.as_ref().and_then(|c| c.get_str("encryptedOpenaiApiKey").ok()),
                secret,
            );
            if !plat_oai.is_empty() && !plat_oai.starts_with("sk-or-") {
                db_openai = plat_oai;
            }
        }
    }

    let env_gemini = if !state.config.gemini_api_key.is_empty() {
        state.config.gemini_api_key.clone()
    } else {
        std::env::var("GOOGLE_API_KEY").unwrap_or_default().trim().to_string()
    };
    let env_openai = if !state.config.openai_api_key.is_empty() && !state.config.openai_api_key.starts_with("sk-or-") {
        state.config.openai_api_key.clone()
    } else {
        String::new()
    };

    (
        if db_gemini.is_empty() { env_gemini } else { db_gemini },
        if db_openai.is_empty() { env_openai } else { db_openai },
    )
}

fn build_audio_response(bytes: Vec<u8>, content_type: &str, engine_tag: &str) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(content_type).unwrap_or_else(|_| HeaderValue::from_static("audio/mpeg")),
    );
    if let Ok(hv) = HeaderValue::from_str(engine_tag) {
        headers.insert("X-TTS-Engine", hv);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::OK, headers, Body::from(bytes)).into_response()
}

async fn tts_synthesize(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<TtsRequestBody>,
) -> AppResult<Response> {
    if body.text.trim().is_empty() || body.text.len() > 4000 {
        return Err(AppError::bad_request("Invalid TTS request"));
    }
    let cleaned = strip_markdown_for_speech(&body.text);
    if cleaned.is_empty() {
        return Err(AppError::bad_request("No speakable text found"));
    }

    let fallback_lang = body.lang.as_deref().unwrap_or("en-US");
    let target_lang = detect_speech_lang(&cleaned, fallback_lang);
    let gender = body.gender.as_deref().unwrap_or("female");
    let tone = body.tone.as_deref().unwrap_or("friendly");
    let speed = body.speed.as_deref().unwrap_or("normal");

    let (gemini_key, openai_key) = resolve_tts_credentials(&state, &user.id).await;
    let snippet: String = cleaned.chars().take(1500).collect();

    // Tier 1: Gemini TTS
    if !gemini_key.is_empty() {
        let voice_name = if gender == "male" {
            if tone == "professional" || tone == "calm" { "Charon" } else { "Puck" }
        } else if tone == "professional" {
            "Kore"
        } else {
            "Aoede"
        };
        let style_prompt = match speed {
            "fast" => format!("{}, speaking briskly", get_voice_tone_style_tag(tone)),
            "slow" => format!("{}, speaking slowly and clearly", get_voice_tone_style_tag(tone)),
            _ => get_voice_tone_style_tag(tone).to_string(),
        };

        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/interactions?key={}",
            urlencoding::encode(&gemini_key)
        );
        if let Ok(resp) = state
            .http
            .post(&url)
            .timeout(Duration::from_secs(9))
            .json(&json!({
                "model": "gemini-3.8-flash-lite-tts",
                "input": [{
                    "type": "user_input",
                    "content": [{
                        "type": "text",
                        "text": snippet,
                        "annotations": [{ "type": "speech_metadata", "style": style_prompt }]
                    }]
                }],
                "response_format": { "type": "audio" },
                "generation_config": {
                    "speech_config": [{ "voice": voice_name }]
                }
            }))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(json_res) = resp.json::<Value>().await {
                    if let Some(b64) = json_res.pointer("/output_audio/data").and_then(|v| v.as_str()) {
                        if let Ok(bytes) = BASE64_STD.decode(b64) {
                            if !bytes.is_empty() {
                                let mime = json_res
                                    .pointer("/output_audio/mime_type")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("audio/wav");
                                return Ok(build_audio_response(bytes, mime, "gemini-3.8-tts"));
                            }
                        }
                    }
                }
            }
        }
    }

    // Tier 2: OpenAI Neural TTS
    if !openai_key.is_empty() {
        let openai_voice = if gender == "male" {
            if tone == "calm" || tone == "friendly" { "echo" } else { "onyx" }
        } else if tone == "calm" || tone == "professional" {
            "shimmer"
        } else {
            "nova"
        };
        let speed_mul = match speed {
            "slow" => 0.9,
            "fast" => 1.15,
            _ => 1.0,
        };
        if let Ok(resp) = state
            .http
            .post("https://api.openai.com/v1/audio/speech")
            .bearer_auth(&openai_key)
            .timeout(Duration::from_secs(10))
            .json(&json!({
                "model": "tts-1",
                "voice": openai_voice,
                "input": snippet,
                "speed": speed_mul,
                "response_format": "mp3"
            }))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if !bytes.is_empty() {
                        return Ok(build_audio_response(bytes.to_vec(), "audio/mpeg", "openai-tts"));
                    }
                }
            }
        }
    }

    // Tier 3: Zero-key Universal Cloud TTS multi-chunk MP3 fallback
    let tl = if target_lang == "bn-BD" { "bn" } else { "en" };
    let chunks: Vec<String> = split_text_for_speech(&cleaned, 175).into_iter().take(8).collect();
    if chunks.is_empty() {
        return Err(AppError::bad_request("No speakable chunks"));
    }

    let mut combined: Vec<u8> = Vec::new();
    for chunk in chunks {
        let url = format!(
            "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl={tl}&q={}",
            urlencoding::encode(&chunk)
        );
        let resp = state
            .http
            .get(&url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|_| AppError::internal("TTS synthesis unavailable"))?;
        if !resp.status().is_success() {
            return Err(AppError::internal("TTS synthesis unavailable"));
        }
        if let Ok(b) = resp.bytes().await {
            combined.extend_from_slice(&b);
        }
    }

    if combined.is_empty() {
        return Err(AppError::internal("TTS synthesis unavailable"));
    }

    Ok(build_audio_response(combined, "audio/mpeg", "google-fallback"))
}

// ============================================================================
// GET / POST /api/ai/live-token
// ============================================================================

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LiveTokenBody {
    workspace_id: Option<String>,
    voice_name: Option<String>,
    voice_gender: Option<String>,
    voice_tone: Option<String>,
    language: Option<String>,
}

async fn live_token_get(State(state): State<AppState>, user: AuthUser) -> Response {
    live_token_inner(state, user, LiveTokenBody::default()).await
}

async fn live_token_post(
    State(state): State<AppState>,
    user: AuthUser,
    body: Option<Json<LiveTokenBody>>,
) -> Response {
    live_token_inner(state, user, body.map(|b| b.0).unwrap_or_default()).await
}

async fn live_token_inner(state: AppState, user: AuthUser, body: LiveTokenBody) -> Response {
    let gender = if body.voice_gender.as_deref() == Some("male") {
        "male"
    } else {
        "female"
    };
    let tone = match body.voice_tone.as_deref() {
        Some("professional") => "professional",
        Some("calm") => "calm",
        Some("energetic") => "energetic",
        _ => "friendly",
    };
    let default_voice = if gender == "male" {
        if tone == "professional" || tone == "calm" { "Charon" } else { "Puck" }
    } else if tone == "professional" {
        "Kore"
    } else {
        "Aoede"
    };
    let allowed_voices = ["Aoede", "Puck", "Charon", "Kore", "Fenrir"];
    let req_voice = body.voice_name.as_deref().unwrap_or("").trim();
    let voice_name = if allowed_voices.contains(&req_voice) {
        req_voice
    } else {
        default_voice
    };
    let preferred_lang = if body.language.as_deref() == Some("bn-BD") {
        "Bengali (unless the user speaks English)"
    } else {
        "English by default unless the user speaks in another language"
    };

    let Some(user_oid) = parse_oid(&user.id) else {
        return AppError::unauthorized("Unauthorized").into_response();
    };
    let user_doc = state.db.col("users").find_one(doc! { "_id": user_oid }).await.ok().flatten();
    let cfg = state
        .db
        .col("platformaiconfigs")
        .find_one(doc! { "key": "default" })
        .await
        .ok()
        .flatten();

    let secret = &state.config.nextauth_secret;
    let user_ai = user_doc
        .as_ref()
        .and_then(|u| u.get_document("preferences").ok())
        .and_then(|p| p.get_document("aiSettings").ok());

    let mut gemini_key = String::new();
    if user_ai.and_then(|a| a.get_bool("useCustomProvider").ok()) == Some(true)
        && user_ai.and_then(|a| a.get_str("customProvider").ok()) == Some("gemini")
    {
        gemini_key = try_decrypt_server_secret(
            user_ai.and_then(|a| a.get_str("encryptedCustomApiKey").ok()),
            secret,
        );
    }
    if gemini_key.is_empty() {
        gemini_key = try_decrypt_server_secret(
            user_ai.and_then(|a| a.get_str("encryptedGeminiApiKey").ok()),
            secret,
        );
    }
    if gemini_key.is_empty() {
        gemini_key = try_decrypt_server_secret(
            cfg.as_ref().and_then(|c| c.get_str("encryptedGeminiApiKey").ok()),
            secret,
        );
    }
    if gemini_key.is_empty() {
        gemini_key = state.config.gemini_api_key.clone();
    }
    if gemini_key.is_empty() {
        gemini_key = std::env::var("GOOGLE_API_KEY").unwrap_or_default().trim().to_string();
    }

    if gemini_key.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "Gemini API key is not configured for Live Voice audio.",
                "code": "MISSING_API_KEY"
            })),
        )
            .into_response();
    }

    let perm_mode = user_ai
        .and_then(|a| a.get_str("permissionMode").ok())
        .filter(|s| matches!(*s, "review" | "default_approved" | "turbo"))
        .unwrap_or("default_approved");
    let voice_auto_speak = user_ai
        .and_then(|a| a.get_bool("voiceAutoSpeak").ok())
        .unwrap_or(true);
    let user_name = user_doc
        .as_ref()
        .and_then(|u| u.get_str("name").ok())
        .unwrap_or(&user.name)
        .to_string();

    let workspace_id = match resolve_ws_id(&state, &user, body.workspace_id.as_deref()).await {
        Ok(oid) => Some(oid.to_hex()),
        Err(_) => None,
    };

    let now_ms = Utc::now().timestamp_millis();
    let expire_time = DateTime::<Utc>::from_timestamp_millis(now_ms + 30 * 60 * 1000)
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();
    let new_session_expire = DateTime::<Utc>::from_timestamp_millis(now_ms + 2 * 60 * 1000)
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/auth_tokens?key={}",
        urlencoding::encode(&gemini_key)
    );
    let resp = match state
        .http
        .post(&url)
        .timeout(Duration::from_secs(12))
        .json(&json!({
            "uses": 1,
            "expireTime": expire_time,
            "newSessionExpireTime": new_session_expire,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": format!("Failed to mint Gemini Live ephemeral token: {e}") })),
            )
                .into_response();
        }
    };

    if !resp.status().is_success() {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "Failed to mint Gemini Live ephemeral token" })),
        )
            .into_response();
    }

    let token_json: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    let Some(token_name) = token_json.get("name").and_then(|v| v.as_str()) else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "Failed to mint Gemini Live ephemeral token" })),
        )
            .into_response();
    };

    let ws_label = workspace_id.as_deref().unwrap_or("personal");
    let sys_inst = format!(
        "You are Manageo Live Voice Assistant for {user_name} inside workspace {ws_label}. {} {} Manageo includes Tasks, Routines, Notes, Ideas, Money & Investments, Custom Sections, Documents, Messages & Meet (chat, calls, themes, archive, E2EE secret chat, 24h disappearing messages), Support, and external MCP integrations. Speak naturally and concisely in 1-3 short spoken sentences—never read raw IDs, URLs, backticks, or markdown aloud. Language preference: {preferred_lang}. Strictly match the user's spoken language (never switch to Bengali when spoken to in English). Call the real Manageo function tools whenever the user asks about or modifies tasks, notes, ideas, routines, custom sections, or finances. Vault secrets remain strictly locked and excluded.",
        build_founder_knowledge_prompt(true),
        get_voice_tone_instruction(tone)
    );

    Json(json!({
        "token": token_name,
        "apiVersion": "v1beta",
        "model": "gemini-3.8-live",
        "voiceName": voice_name,
        "permissionMode": perm_mode,
        "voiceAutoSpeak": voice_auto_speak,
        "workspaceId": workspace_id,
        "tools": to_live_function_declarations(),
        "systemInstruction": sys_inst,
    }))
    .into_response()
}

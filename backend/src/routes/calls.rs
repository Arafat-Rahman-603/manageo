use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
use chrono::Utc;
use futures::TryStreamExt;
use hmac::{Hmac, Mac};
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::Sha1;

use crate::auth::AuthUser;
use crate::bson_helpers::{bson_to_json, get_id_string, now_bson, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::comm::{
    assert_conversation_member, get_block_relation, get_participant_user_ids, has_group_permission,
    serialize_messages,
};
use crate::routes::notifications::send_push_to_users;
use crate::services::realtime_hub::{
    generate_room_code, resolve_user_avatar_url, CallParticipant, CallPeerSummary, CallRoom,
    MAX_MESH_PARTICIPANTS,
};

async fn load_call_peer_summaries(db: &Db, user_ids: &[String]) -> Vec<CallPeerSummary> {
    let oids: Vec<ObjectId> = user_ids.iter().filter_map(|s| parse_oid(s)).collect();
    if oids.is_empty() {
        return Vec::new();
    }
    let Ok(cursor) = db
        .col("users")
        .find(doc! { "_id": { "$in": oids } })
        .projection(doc! { "name": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
        .await
    else {
        return Vec::new();
    };
    let docs: Vec<Document> = cursor.try_collect().await.unwrap_or_default();
    docs.into_iter()
        .filter_map(|u| {
            let uid = get_id_string(&u, "_id")?;
            let name = u.get_str("name").unwrap_or("Manageo User").to_string();
            let avatar = resolve_user_avatar_url(&u);
            Some(CallPeerSummary {
                user_id: uid,
                name,
                avatar_url: Some(avatar),
            })
        })
        .collect()
}
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/comm/calls/ice-servers", get(get_ice_servers))
        .route("/api/comm/calls", get(list_calls).post(create_call))
        .route(
            "/api/comm/calls/{callId}",
            get(get_call).post(call_action).patch(call_action),
        )
        .route("/api/comm/calls/{callId}/signal", post(relay_signal))
}

fn build_ice_servers_payload(coturn_urls: &[String], coturn_secret: &str, user_id: &str) -> Value {
    let mut servers = vec![json!({
        "urls": [
            "stun:stun.l.google.com:19302",
            "stun:stun.cloudflare.com:3478"
        ]
    })];

    if !coturn_urls.is_empty() && !coturn_secret.trim().is_empty() {
        let expires_at = Utc::now().timestamp() + 3600;
        let username = format!("{expires_at}:{user_id}");
        if let Ok(mut mac) = Hmac::<Sha1>::new_from_slice(coturn_secret.trim().as_bytes()) {
            mac.update(username.as_bytes());
            let credential = BASE64_STD.encode(mac.finalize().into_bytes());
            servers.push(json!({
                "urls": coturn_urls,
                "username": username,
                "credential": credential,
            }));
        }
    }

    json!(servers)
}

async fn get_ice_servers(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let ice_servers = build_ice_servers_payload(
        &state.config.coturn_urls,
        &state.config.coturn_secret,
        &user.id,
    );
    Ok(Json(json!({
        "iceServers": ice_servers,
        "ttlSeconds": 3600
    })))
}

fn find_active_room_id(state: &AppState, id_or_code: &str) -> Option<String> {
    if state.hub.active_calls.contains_key(id_or_code) {
        return Some(id_or_code.to_string());
    }
    if let Some(mapped) = state.hub.room_code_index.get(id_or_code) {
        let cid = mapped.value().clone();
        if state.hub.active_calls.contains_key(&cid) {
            return Some(cid);
        }
    }
    let lower = id_or_code.to_lowercase();
    if let Some(mapped) = state.hub.room_code_index.get(&lower) {
        let cid = mapped.value().clone();
        if state.hub.active_calls.contains_key(&cid) {
            return Some(cid);
        }
    }
    None
}

fn get_room_audience(room: &CallRoom) -> Vec<String> {
    let mut set = HashSet::new();
    let mut out = Vec::new();
    for uid in std::iter::once(&room.host_id)
        .chain(room.invited_user_ids.iter())
        .chain(room.participants.keys())
    {
        if set.insert(uid.clone()) {
            out.push(uid.clone());
        }
    }
    out
}

fn join_room_in_hub(
    state: &AppState,
    call_id: &str,
    user_id: &str,
    name: &str,
    avatar_url: Option<String>,
    media: Option<&MediaInput>,
) -> Result<(Value, CallParticipant), (StatusCode, String)> {
    let mut room = state
        .hub
        .active_calls
        .get_mut(call_id)
        .ok_or((StatusCode::GONE, "Call has ended or does not exist".to_string()))?;

    if room.status == "ended" {
        return Err((
            StatusCode::GONE,
            "Call has ended or does not exist".to_string(),
        ));
    }

    let already_joined = room.participants.contains_key(user_id);
    if !already_joined && room.participants.len() >= MAX_MESH_PARTICIPANTS {
        return Err((
            StatusCode::CONFLICT,
            format!("Room is full (maximum {MAX_MESH_PARTICIPANTS} participants per peer mesh)"),
        ));
    }

    let now = Utc::now().timestamp_millis();
    let existing = room.participants.get(user_id).cloned();
    let participant = CallParticipant {
        user_id: user_id.to_string(),
        name: name.to_string(),
        avatar_url,
        joined_at: existing.as_ref().map(|p| p.joined_at).unwrap_or(now),
        audio_enabled: media
            .and_then(|m| m.audio_enabled)
            .or_else(|| existing.as_ref().map(|p| p.audio_enabled))
            .unwrap_or(true),
        video_enabled: media
            .and_then(|m| m.video_enabled)
            .or_else(|| existing.as_ref().map(|p| p.video_enabled))
            .unwrap_or(room.mode == "video"),
        screen_sharing: media
            .and_then(|m| m.screen_sharing)
            .or_else(|| existing.as_ref().map(|p| p.screen_sharing))
            .unwrap_or(false),
        hand_raised: media
            .and_then(|m| m.hand_raised)
            .or_else(|| existing.as_ref().map(|p| p.hand_raised))
            .unwrap_or(false),
    };

    room.participants
        .insert(user_id.to_string(), participant.clone());
    if room.participants.len() >= 2 || room.host_id != user_id {
        room.status = "active".to_string();
    }
    if room.participants.len() >= 2 && room.answered_at.is_none() {
        room.answered_at = Some(now);
    }
    room.empty_since = None;
    room.last_activity_at = now;

    let call_dto = state.hub.to_public_call(&room);
    Ok((call_dto, participant))
}

async fn find_call_session_by_id_or_code(db: &Db, id_or_code: &str) -> AppResult<Option<Document>> {
    let col = db.col("callsessions");
    if let Some(oid) = parse_oid(id_or_code) {
        if let Some(doc) = col.find_one(doc! { "_id": oid }).await? {
            return Ok(Some(doc));
        }
    }
    Ok(col
        .find_one(doc! { "roomCode": id_or_code.to_lowercase() })
        .await?)
}

async fn resolve_authorized_audience(
    db: &Db,
    call_session: &Document,
    user_id: &str,
) -> AppResult<(bool, Vec<String>)> {
    if let Ok(conv_oid) = call_session.get_object_id("conversationId") {
        let conv = db
            .col("chatconversations")
            .find_one(doc! { "_id": conv_oid })
            .projection(doc! { "participants": 1 })
            .await?;
        let Some(conv_doc) = conv else {
            return Ok((false, Vec::new()));
        };
        let uids = get_participant_user_ids(&conv_doc);
        let allowed = uids.iter().any(|id| id == user_id);
        return Ok((allowed, uids));
    }

    let mut uids = Vec::new();
    if let Some(hid) = get_id_string(call_session, "hostId") {
        uids.push(hid);
    }
    if let Ok(arr) = call_session.get_array("invitedUserIds") {
        for item in arr {
            match item {
                Bson::ObjectId(o) => uids.push(o.to_hex()),
                Bson::String(s) => uids.push(s.clone()),
                _ => {}
            }
        }
    }
    Ok((true, uids))
}

async fn sync_linked_call_message(
    state: &AppState,
    call_id: &str,
    status: &str,
    duration_seconds: Option<i64>,
    participant_count: Option<i64>,
    audience: &[String],
) {
    let mut set_doc = doc! { "callMetadata.status": status };
    if let Some(dur) = duration_seconds {
        set_doc.insert("callMetadata.durationSeconds", dur);
    }
    if let Some(cnt) = participant_count {
        set_doc.insert("callMetadata.participantCount", cnt);
    }
    let Ok(Some(msg)) = state
        .db
        .col("chatmessages")
        .find_one_and_update(
            doc! { "callMetadata.callId": call_id },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await
    else {
        return;
    };

    if !audience.is_empty() {
        if let Ok(dtos) = serialize_messages(state, std::slice::from_ref(&msg), None).await {
            if let Some(dto) = dtos.into_iter().next() {
                let conv_id = get_id_string(&msg, "conversationId").unwrap_or_default();
                state.hub.publish_comm_to_many(
                    audience,
                    json!({
                        "type": "chat:message_updated",
                        "conversationId": conv_id,
                        "message": dto,
                    }),
                    None,
                );
            }
        }
    }
}

async fn list_calls(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    state.hub.gc_stale_calls(&state.db).await;

    let user_id = user.id.clone();
    let user_oid = parse_oid(&user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let history_docs: Vec<Document> = state
        .db
        .col("callsessions")
        .find(doc! {
            "$or": [
                { "hostId": user_oid },
                { "invitedUserIds": user_oid },
                { "participantLogs.userId": user_oid },
            ]
        })
        .sort(doc! { "createdAt": -1 })
        .limit(30)
        .await?
        .try_collect()
        .await?;

    let active_calls: Vec<Value> = state
        .hub
        .active_calls
        .iter()
        .filter_map(|entry| {
            let room = entry.value();
            if room.status == "ended" {
                return None;
            }
            if room.host_id == user_id
                || room.invited_user_ids.iter().any(|id| id == &user_id)
                || room.participants.contains_key(&user_id)
            {
                Some(state.hub.to_public_call(room))
            } else {
                None
            }
        })
        .collect();

    let history: Vec<Value> = history_docs
        .iter()
        .map(|d| {
            let pcount = d
                .get_array("participantLogs")
                .map(|arr| arr.len())
                .unwrap_or(0);
            let started_at = d
                .get("startedAt")
                .or_else(|| d.get("createdAt"))
                .map(bson_to_json)
                .unwrap_or_else(|| json!(Utc::now().to_rfc3339()));
            let ended_at = d
                .get("endedAt")
                .filter(|b| !matches!(b, Bson::Null | Bson::Undefined))
                .map(bson_to_json)
                .unwrap_or(Value::Null);
            let duration = d
                .get_i64("durationSeconds")
                .or_else(|_| d.get_i32("durationSeconds").map(|v| v as i64))
                .unwrap_or(0);

            json!({
                "id": get_id_string(d, "_id").unwrap_or_default(),
                "roomCode": d.get_str("roomCode").unwrap_or(""),
                "conversationId": get_id_string(d, "conversationId"),
                "workspaceId": get_id_string(d, "workspaceId"),
                "title": d.get_str("title").unwrap_or("Manageo Meet"),
                "callCategory": d.get_str("callCategory").unwrap_or("direct"),
                "agenda": d.get_str("agenda").ok(),
                "mode": d.get_str("mode").unwrap_or("video"),
                "isGroup": d.get_bool("isGroup").unwrap_or(false),
                "hostId": get_id_string(d, "hostId").unwrap_or_default(),
                "status": d.get_str("status").unwrap_or("ended"),
                "startedAt": started_at,
                "endedAt": ended_at,
                "durationSeconds": duration,
                "participantCount": pcount,
            })
        })
        .collect();

    Ok(Json(json!({
        "activeCalls": active_calls,
        "history": history,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCallBody {
    conversation_id: Option<String>,
    workspace_id: Option<String>,
    mode: Option<String>,
    call_category: Option<String>,
    agenda: Option<String>,
    title: Option<String>,
    #[serde(default)]
    invited_user_ids: Vec<String>,
    #[serde(default)]
    is_instant_meet: bool,
    #[serde(default)]
    is_locked: bool,
    #[serde(default)]
    create_link_only: bool,
}

async fn create_call(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateCallBody>,
) -> AppResult<impl IntoResponse> {
    let mode = match body.mode.as_deref().unwrap_or("video") {
        "audio" => "audio",
        "video" => "video",
        _ => return Err(AppError::bad_request("Invalid call mode")),
    };
    let call_category = match body.call_category.as_deref() {
        Some("professional") => "professional",
        Some("direct") => "direct",
        None => {
            if body.is_instant_meet {
                "professional"
            } else {
                "direct"
            }
        }
        Some(_) => return Err(AppError::bad_request("Invalid callCategory")),
    };
    if body.invited_user_ids.len() > 20 {
        return Err(AppError::bad_request("Too many invited users"));
    }

    let user_id = user.id.clone();
    let (allowed, retry) = state
        .hub
        .check_rate_limit(&format!("call:{user_id}"), 15, 60_000);
    if !allowed {
        return Err(AppError::too_many(format!(
            "Too many call attempts. Try again in {retry}s."
        )));
    }

    let user_oid = parse_oid(&user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let current_user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "name": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
        .await?;
    let host_name = current_user
        .as_ref()
        .and_then(|u| u.get_str("name").ok())
        .filter(|s| !s.is_empty())
        .unwrap_or(&user.name)
        .to_string();
    let host_avatar_url = current_user
        .as_ref()
        .map(resolve_user_avatar_url)
        .unwrap_or_else(|| "preset:aurora".to_string());

    let mut conv_doc: Option<Document> = None;
    let participant_ids: Vec<String>;
    let is_group: bool;
    let resolved_title: String;

    if let Some(ref conv_id) = body.conversation_id {
        let conv = assert_conversation_member(&state.db, conv_id, &user_id)
            .await?
            .ok_or_else(|| AppError::not_found("Conversation not found"))?;
        let ctype = conv.get_str("type").unwrap_or("direct");

        if ctype == "group" && !has_group_permission(&conv, &user_id, "startCalls") {
            return Err(AppError::forbidden(
                "You do not have permission to start calls in this group.",
            ));
        }

        let conv_members = get_participant_user_ids(&conv);
        if ctype == "direct" {
            if let Some(peer_id) = conv_members.iter().find(|id| *id != &user_id) {
                let (_, _, any_blocked) = get_block_relation(&state.db, &user_id, peer_id).await?;
                if any_blocked {
                    return Err(AppError::forbidden(
                        "Cannot call while a user block is active.",
                    ));
                }
            }
            let req_status = conv.get_str("requestStatus").unwrap_or("accepted");
            if req_status != "accepted" {
                return Err(AppError::forbidden(
                    "Calls are enabled once the message request is accepted.",
                ));
            }
        }

        // Reuse existing live call for this conversation if present
        let existing_call_id = state.hub.active_calls.iter().find_map(|entry| {
            let r = entry.value();
            if r.conversation_id.as_deref() == Some(conv_id.as_str()) && r.status != "ended" {
                Some(r.call_id.clone())
            } else {
                None
            }
        });

        if let Some(ex_cid) = existing_call_id {
            let joined = join_room_in_hub(
                &state,
                &ex_cid,
                &user_id,
                &host_name,
                Some(host_avatar_url.clone()),
                None,
            );
            let (call_dto, participant) = match joined {
                Ok(v) => v,
                Err((StatusCode::CONFLICT, msg)) => return Err(AppError::conflict(msg)),
                Err((_, msg)) => return Err(AppError::bad_request(msg)),
            };

            if let Some(ex_oid) = parse_oid(&ex_cid) {
                let mut set_doc = doc! { "status": "active" };
                if let Some(ans_ms) = call_dto.get("answeredAt").and_then(|v| v.as_i64()) {
                    set_doc.insert("answeredAt", BsonDateTime::from_millis(ans_ms));
                }
                let _ = state
                    .db
                    .col("callsessions")
                    .update_one(
                        doc! { "_id": ex_oid },
                        doc! {
                            "$set": set_doc,
                            "$push": { "participantLogs": { "userId": user_oid, "joinedAt": now_bson() } }
                        },
                    )
                    .await;
            }

            state.hub.publish_comm_to_many(
                &conv_members,
                json!({
                    "type": "call:participant_joined",
                    "callId": ex_cid,
                    "participant": participant.to_dto(),
                    "call": call_dto,
                }),
                Some(&user_id),
            );

            let rc = call_dto
                .get("roomCode")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            return Ok((
                StatusCode::OK,
                Json(json!({
                    "call": call_dto,
                    "reused": true,
                    "meetPath": format!("/dashboard/messages/meet/{rc}"),
                })),
            ));
        }

        participant_ids = conv_members;
        is_group = ctype == "group";
        resolved_title = if let Some(t) = body.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            t.to_string()
        } else if is_group {
            conv.get_str("name").unwrap_or("Group Call").to_string()
        } else {
            let peer_id = participant_ids.iter().find(|id| *id != &user_id);
            let peer_name = if let Some(pid) = peer_id.and_then(|s| parse_oid(s)) {
                state
                    .db
                    .col("users")
                    .find_one(doc! { "_id": pid })
                    .projection(doc! { "name": 1 })
                    .await?
                    .and_then(|u| u.get_str("name").ok().map(|s| s.to_string()))
            } else {
                None
            };
            peer_name.unwrap_or_else(|| "Direct Call".to_string())
        };
        conv_doc = Some(conv);
    } else {
        let mut p_ids = vec![user_id.clone()];
        let mut seen = HashSet::new();
        seen.insert(user_id.clone());
        for iid in &body.invited_user_ids {
            if iid != &user_id && parse_oid(iid).is_some() && seen.insert(iid.clone()) {
                p_ids.push(iid.clone());
            }
        }
        participant_ids = p_ids;
        is_group = true;
        resolved_title = body
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("{host_name}'s Meet"));
    }

    let raw_others: Vec<String> = participant_ids
        .iter()
        .filter(|id| *id != &user_id)
        .cloned()
        .collect();

    let mut blocked_set = HashSet::new();
    if !raw_others.is_empty() {
        let block_rows: Vec<Document> = state
            .db
            .col("userblocks")
            .find(doc! { "$or": [{ "blockerId": user_oid }, { "blockedId": user_oid }] })
            .projection(doc! { "blockerId": 1, "blockedId": 1 })
            .await?
            .try_collect()
            .await?;
        for b in block_rows {
            let blocker = get_id_string(&b, "blockerId").unwrap_or_default();
            let blocked = get_id_string(&b, "blockedId").unwrap_or_default();
            if blocker == user_id {
                blocked_set.insert(blocked);
            } else if blocked == user_id {
                blocked_set.insert(blocker);
            }
        }
    }

    let other_participants: Vec<String> = raw_others
        .into_iter()
        .filter(|id| !blocked_set.contains(id))
        .collect();

    let room_code = generate_room_code();
    let initial_status =
        if !other_participants.is_empty() && body.conversation_id.is_some() && !body.create_link_only
        {
            "ringing"
        } else {
            "active"
        };

    let resolved_ws_oid = body
        .workspace_id
        .as_deref()
        .and_then(parse_oid)
        .or_else(|| {
            conv_doc
                .as_ref()
                .and_then(|c| c.get_object_id("workspaceId").ok())
        });

    let call_oid = ObjectId::new();
    let call_id = call_oid.to_hex();
    let now_dt = now_bson();
    let now_ms = Utc::now().timestamp_millis();

    let invited_oids: Vec<Bson> = other_participants
        .iter()
        .filter_map(|id| parse_oid(id).map(Bson::ObjectId))
        .collect();
    let logs_bson: Vec<Bson> = if body.create_link_only {
        Vec::new()
    } else {
        vec![Bson::Document(doc! {
            "userId": user_oid,
            "joinedAt": now_dt,
            "leftAt": Bson::Null,
        })]
    };

    let mut call_session_doc = doc! {
        "_id": call_oid,
        "roomCode": &room_code,
        "title": &resolved_title,
        "callCategory": call_category,
        "mode": mode,
        "isGroup": is_group,
        "hostId": user_oid,
        "invitedUserIds": invited_oids,
        "participantLogs": logs_bson,
        "status": initial_status,
        "isLocked": body.is_locked,
        "startedAt": now_dt,
        "durationSeconds": 0i64,
        "createdAt": now_dt,
        "updatedAt": now_dt,
    };
    if let Some(ref c) = conv_doc {
        call_session_doc.insert("conversationId", c.get_object_id("_id")?);
    }
    if let Some(ws_oid) = resolved_ws_oid {
        call_session_doc.insert("workspaceId", ws_oid);
    }
    if let Some(ag) = body.agenda.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        call_session_doc.insert("agenda", ag);
    }

    state
        .db
        .col("callsessions")
        .insert_one(call_session_doc)
        .await?;

    let mut room_participants = HashMap::new();
    if !body.create_link_only {
        room_participants.insert(
            user_id.clone(),
            CallParticipant {
                user_id: user_id.clone(),
                name: host_name.clone(),
                avatar_url: Some(host_avatar_url),
                joined_at: now_ms,
                audio_enabled: true,
                video_enabled: mode == "video",
                screen_sharing: false,
                hand_raised: false,
            },
        );
    }

    let mut peer_lookup_ids = other_participants.clone();
    if !peer_lookup_ids.contains(&user_id) {
        peer_lookup_ids.push(user_id.clone());
    }
    let invited_peers = load_call_peer_summaries(&state.db, &peer_lookup_ids).await;

    let room = CallRoom {
        call_id: call_id.clone(),
        room_code: room_code.clone(),
        conversation_id: conv_doc
            .as_ref()
            .and_then(|c| get_id_string(c, "_id")),
        workspace_id: resolved_ws_oid.map(|o| o.to_hex()),
        title: resolved_title,
        call_category: call_category.to_string(),
        agenda: body
            .agenda
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string()),
        mode: mode.to_string(),
        is_group,
        host_id: user_id.clone(),
        host_name: host_name.clone(),
        status: initial_status.to_string(),
        is_locked: body.is_locked,
        started_at: now_ms,
        answered_at: None,
        connected_at: None,
        last_activity_at: now_ms,
        empty_since: None,
        invited_user_ids: other_participants.clone(),
        invited_peers,
        participants: room_participants,
    };

    let active_call_dto = state.hub.to_public_call(&room);
    state
        .hub
        .room_code_index
        .insert(room_code.clone(), call_id.clone());
    state.hub.active_calls.insert(call_id.clone(), room);

    let mut created_msg_dto = Value::Null;
    if let Some(ref conv) = conv_doc {
        let conv_oid = conv.get_object_id("_id")?;
        let msg_oid = ObjectId::new();
        let content_txt = if mode == "video" {
            "Started a video call"
        } else {
            "Started an audio call"
        };
        let msg_doc = doc! {
            "_id": msg_oid,
            "conversationId": conv_oid,
            "senderId": user_oid,
            "type": "call",
            "content": content_txt,
            "attachments": [],
            "reactions": [],
            "readBy": [{ "userId": user_oid, "readAt": now_dt }],
            "callMetadata": {
                "callId": &call_id,
                "roomCode": &room_code,
                "mode": mode,
                "status": initial_status,
                "durationSeconds": 0i64,
                "participantCount": 1i64,
            },
            "viewOnce": false,
            "viewOnceOpenedBy": [],
            "isDeleted": false,
            "deletedForUserIds": [],
            "createdAt": now_dt,
            "updatedAt": now_dt,
        };
        state.db.col("chatmessages").insert_one(msg_doc.clone()).await?;

        let last_txt = if mode == "video" {
            "📹 Video call"
        } else {
            "📞 Audio call"
        };
        state
            .db
            .col("chatconversations")
            .update_one(
                doc! { "_id": conv_oid },
                doc! {
                    "$set": {
                        "lastMessageAt": now_dt,
                        "lastMessage": {
                            "messageId": msg_oid,
                            "senderId": user_oid,
                            "senderName": &host_name,
                            "text": last_txt,
                            "type": "call",
                            "createdAt": now_dt,
                        }
                    }
                },
            )
            .await?;

        if let Ok(dtos) = serialize_messages(&state, &[msg_doc], Some(&user_id)).await {
            if let Some(dto) = dtos.into_iter().next() {
                created_msg_dto = dto.clone();
                state.hub.publish_comm_to_many(
                    &participant_ids,
                    json!({
                        "type": "chat:message",
                        "conversationId": conv_oid.to_hex(),
                        "message": dto,
                    }),
                    None,
                );
            }
        }
    }

    if !other_participants.is_empty() && !body.create_link_only {
        state.hub.publish_comm_to_many(
            &other_participants,
            json!({
                "type": "call:incoming",
                "call": active_call_dto,
            }),
            None,
        );

        let push_invited: Vec<String> = other_participants
            .iter()
            .filter(|uid| *uid != &user_id)
            .cloned()
            .collect();
        if !push_invited.is_empty() {
            let state_clone = state.clone();
            let push_title = format!(
                "Incoming {} Call",
                if mode == "video" { "Video" } else { "Audio" }
            );
            let push_body = format!("{host_name} is calling you on Manageo");
            let meet_url = format!("/dashboard/messages/meet/{room_code}");
            let cid = call_id.clone();
            let collapse = format!("comm-call-{call_id}");
            tokio::spawn(async move {
                let _ = send_push_to_users(
                    &state_clone.http,
                    &state_clone.config,
                    &state_clone.db,
                    &push_invited,
                    &push_title,
                    &push_body,
                    Some(&meet_url),
                    Some("comm_call"),
                    Some(&cid),
                    Some(&collapse),
                    None,
                )
                .await;
            });
        }
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "call": active_call_dto,
            "message": created_msg_dto,
            "meetPath": format!("/dashboard/messages/meet/{room_code}"),
        })),
    ))
}

async fn get_call(
    State(state): State<AppState>,
    user: AuthUser,
    Path(call_id): Path<String>,
) -> AppResult<Json<Value>> {
    let active_room_id = find_active_room_id(&state, &call_id);
    let room_dto = active_room_id
        .as_deref()
        .and_then(|rid| state.hub.active_calls.get(rid))
        .map(|r| state.hub.to_public_call(&r));

    let lookup_key = active_room_id.as_deref().unwrap_or(&call_id);
    let call_session = find_call_session_by_id_or_code(&state.db, lookup_key)
        .await?
        .ok_or_else(|| AppError::not_found("Call not found"))?;

    let (allowed, _) = resolve_authorized_audience(&state.db, &call_session, &user.id).await?;
    if !allowed {
        return Err(AppError::forbidden("Forbidden"));
    }

    Ok(Json(json!({
        "call": room_dto.unwrap_or(Value::Null),
        "session": {
            "id": get_id_string(&call_session, "_id").unwrap_or_default(),
            "roomCode": call_session.get_str("roomCode").unwrap_or(""),
            "conversationId": get_id_string(&call_session, "conversationId"),
            "workspaceId": get_id_string(&call_session, "workspaceId"),
            "title": call_session.get_str("title").unwrap_or("Manageo Meet"),
            "callCategory": call_session.get_str("callCategory").unwrap_or("direct"),
            "agenda": call_session.get_str("agenda").ok(),
            "mode": call_session.get_str("mode").unwrap_or("video"),
            "isGroup": call_session.get_bool("isGroup").unwrap_or(false),
            "hostId": get_id_string(&call_session, "hostId").unwrap_or_default(),
            "status": call_session.get_str("status").unwrap_or("ended"),
            "startedAt": call_session.get("startedAt").map(bson_to_json).unwrap_or(Value::Null),
            "answeredAt": call_session.get("answeredAt").filter(|b| !matches!(b, Bson::Null | Bson::Undefined)).map(bson_to_json).unwrap_or(Value::Null),
            "connectedAt": call_session.get("connectedAt").filter(|b| !matches!(b, Bson::Null | Bson::Undefined)).map(bson_to_json).unwrap_or(Value::Null),
            "endedAt": call_session.get("endedAt").filter(|b| !matches!(b, Bson::Null | Bson::Undefined)).map(bson_to_json).unwrap_or(Value::Null),
            "durationSeconds": call_session.get_i64("durationSeconds").or_else(|_| call_session.get_i32("durationSeconds").map(|v| v as i64)).unwrap_or(0),
        }
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaInput {
    audio_enabled: Option<bool>,
    video_enabled: Option<bool>,
    screen_sharing: Option<bool>,
    hand_raised: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CallActionBody {
    action: String,
    media: Option<MediaInput>,
    emoji: Option<String>,
    locked: Option<bool>,
    target_user_id: Option<String>,
}

async fn call_action(
    State(state): State<AppState>,
    user: AuthUser,
    Path(call_id_or_code): Path<String>,
    Json(body): Json<CallActionBody>,
) -> AppResult<impl IntoResponse> {
    let user_id = user.id.clone();
    let user_oid = parse_oid(&user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let call_session = find_call_session_by_id_or_code(&state.db, &call_id_or_code)
        .await?
        .ok_or_else(|| AppError::not_found("Call not found"))?;
    let call_oid = call_session.get_object_id("_id")?;
    let resolved_call_id = call_oid.to_hex();

    let (allowed, conv_user_ids) =
        resolve_authorized_audience(&state.db, &call_session, &user_id).await?;
    if !allowed {
        return Err(AppError::forbidden("Forbidden"));
    }

    let action = body.action.as_str();
    let session_status = call_session.get_str("status").unwrap_or("ended");
    let has_conv = call_session.get_object_id("conversationId").is_ok();
    let is_group = call_session.get_bool("isGroup").unwrap_or(false);
    let host_id = get_id_string(&call_session, "hostId").unwrap_or_default();
    let room_code = call_session.get_str("roomCode").unwrap_or("").to_string();

    if action == "join" || action == "accept" {
        if matches!(session_status, "ended" | "missed" | "declined") && has_conv {
            return Ok((
                StatusCode::GONE,
                Json(json!({ "success": false, "error": "This call has already ended" })),
            ));
        }

        let invited_ids: Vec<String> = call_session
            .get_array("invitedUserIds")
            .map(|arr| {
                arr.iter()
                    .filter_map(|b| match b {
                        Bson::ObjectId(o) => Some(o.to_hex()),
                        Bson::String(s) => Some(s.clone()),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let is_host_or_invited = host_id == user_id || invited_ids.iter().any(|id| id == &user_id);

        let room_locked = state
            .hub
            .active_calls
            .get(&resolved_call_id)
            .map(|r| r.is_locked)
            .unwrap_or_else(|| call_session.get_bool("isLocked").unwrap_or(false));
        if room_locked && !is_host_or_invited {
            return Err(AppError::forbidden(
                "This meeting room is currently locked by the host.",
            ));
        }

        let user_doc = state
            .db
            .col("users")
            .find_one(doc! { "_id": user_oid })
            .projection(doc! { "name": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
            .await?;
        let user_name = user_doc
            .as_ref()
            .and_then(|u| u.get_str("name").ok())
            .filter(|s| !s.is_empty())
            .unwrap_or(&user.name)
            .to_string();
        let avatar_url = user_doc
            .as_ref()
            .map(resolve_user_avatar_url)
            .unwrap_or_else(|| "preset:aurora".to_string());

        if !state.hub.active_calls.contains_key(&resolved_call_id) {
            let host_doc = if let Some(hoid) = parse_oid(&host_id) {
                state
                    .db
                    .col("users")
                    .find_one(doc! { "_id": hoid })
                    .projection(doc! { "name": 1 })
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };
            let hname = host_doc
                .as_ref()
                .and_then(|h| h.get_str("name").ok())
                .unwrap_or("Host")
                .to_string();
            let mut peer_lookup_ids = invited_ids.clone();
            if !peer_lookup_ids.contains(&host_id) {
                peer_lookup_ids.push(host_id.clone());
            }
            let invited_peers = load_call_peer_summaries(&state.db, &peer_lookup_ids).await;

            let now_ms = Utc::now().timestamp_millis();
            let reopened = CallRoom {
                call_id: resolved_call_id.clone(),
                room_code: room_code.clone(),
                conversation_id: get_id_string(&call_session, "conversationId"),
                workspace_id: get_id_string(&call_session, "workspaceId"),
                title: call_session
                    .get_str("title")
                    .unwrap_or("Manageo Meet")
                    .to_string(),
                call_category: call_session
                    .get_str("callCategory")
                    .unwrap_or("direct")
                    .to_string(),
                agenda: call_session.get_str("agenda").ok().map(|s| s.to_string()),
                mode: call_session.get_str("mode").unwrap_or("video").to_string(),
                is_group,
                host_id: host_id.clone(),
                host_name: hname,
                status: "active".to_string(),
                is_locked: call_session.get_bool("isLocked").unwrap_or(false),
                started_at: now_ms,
                answered_at: None,
                connected_at: None,
                last_activity_at: now_ms,
                empty_since: None,
                invited_user_ids: invited_ids.clone(),
                invited_peers,
                participants: HashMap::new(),
            };
            state
                .hub
                .room_code_index
                .insert(room_code.clone(), resolved_call_id.clone());
            state.hub.active_calls.insert(resolved_call_id.clone(), reopened);
        }

        let (call_dto, participant) = match join_room_in_hub(
            &state,
            &resolved_call_id,
            &user_id,
            &user_name,
            Some(avatar_url),
            body.media.as_ref(),
        ) {
            Ok(v) => v,
            Err((StatusCode::CONFLICT, msg)) => return Err(AppError::conflict(msg)),
            Err((_, msg)) => return Err(AppError::bad_request(msg)),
        };

        let mut set_doc = doc! { "status": "active", "updatedAt": now_bson() };
        if let Some(ans_ms) = call_dto.get("answeredAt").and_then(|v| v.as_i64()) {
            if matches!(call_session.get("answeredAt"), None | Some(Bson::Null)) {
                set_doc.insert("answeredAt", BsonDateTime::from_millis(ans_ms));
            }
        }

        let has_open_log = call_session
            .get_array("participantLogs")
            .map(|arr| {
                arr.iter().any(|b| {
                    b.as_document()
                        .map(|d| {
                            get_id_string(d, "userId").as_deref() == Some(user_id.as_str())
                                && matches!(d.get("leftAt"), None | Some(Bson::Null))
                        })
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);

        let mut update_doc = doc! { "$set": set_doc };
        if !has_open_log {
            update_doc.insert(
                "$push",
                doc! { "participantLogs": { "userId": user_oid, "joinedAt": now_bson(), "leftAt": Bson::Null } },
            );
        }
        state
            .db
            .col("callsessions")
            .update_one(doc! { "_id": call_oid }, update_doc)
            .await?;

        let mut audience = Vec::new();
        if let Some(r) = state.hub.active_calls.get(&resolved_call_id) {
            audience.extend(get_room_audience(&r));
        }
        audience.extend(conv_user_ids);

        if action == "accept" {
            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "call:accepted",
                    "callId": resolved_call_id,
                    "userId": user_id,
                    "call": call_dto,
                }),
                None,
            );
        }

        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "call:participant_joined",
                "callId": resolved_call_id,
                "participant": participant.to_dto(),
                "call": call_dto,
            }),
            Some(&user_id),
        );

        if has_conv {
            let pcount = call_dto
                .get("participants")
                .and_then(|v| v.as_array())
                .map(|a| a.len() as i64)
                .unwrap_or(1);
            sync_linked_call_message(&state, &resolved_call_id, "active", None, Some(pcount), &audience)
                .await;
        }

        return Ok((StatusCode::OK, Json(json!({ "call": call_dto }))));
    }

    if action == "connected" {
        let mut newly_connected = false;
        let call_dto;
        let audience: Vec<String>;
        let conn_ms: i64;
        {
            let mut room = state
                .hub
                .active_calls
                .get_mut(&resolved_call_id)
                .ok_or_else(|| AppError::conflict("Call is not active with peers yet"))?;
            if room.status == "ended"
                || !room.participants.contains_key(&user_id)
                || room.participants.len() < 2
            {
                return Err(AppError::conflict("Call is not active with peers yet"));
            }
            let now_ms = Utc::now().timestamp_millis();
            if room.connected_at.is_none() {
                room.connected_at = Some(now_ms);
                if room.answered_at.is_none() {
                    room.answered_at = Some(now_ms);
                }
                newly_connected = true;
            }
            room.last_activity_at = now_ms;
            conn_ms = room.connected_at.unwrap_or(now_ms);
            call_dto = state.hub.to_public_call(&room);
            audience = get_room_audience(&room);
        }

        if newly_connected {
            let mut set_doc = doc! {
                "status": "active",
                "connectedAt": BsonDateTime::from_millis(conn_ms),
                "updatedAt": now_bson(),
            };
            if matches!(call_session.get("answeredAt"), None | Some(Bson::Null)) {
                set_doc.insert("answeredAt", BsonDateTime::from_millis(conn_ms));
            }
            state
                .db
                .col("callsessions")
                .update_one(doc! { "_id": call_oid }, doc! { "$set": set_doc })
                .await?;

            let mut full_audience = audience.clone();
            full_audience.extend(conv_user_ids.clone());
            state.hub.publish_comm_to_many(
                &full_audience,
                json!({
                    "type": "call:connected",
                    "callId": resolved_call_id,
                    "connectedAt": conn_ms,
                    "call": call_dto,
                }),
                None,
            );
        } else {
            let mut full_audience = audience;
            full_audience.extend(conv_user_ids);
            state.hub.publish_comm_to_many(
                &full_audience,
                json!({
                    "type": "call:connected",
                    "callId": resolved_call_id,
                    "connectedAt": conn_ms,
                    "call": call_dto,
                }),
                Some(&user_id),
            );
        }

        return Ok((
            StatusCode::OK,
            Json(json!({ "call": call_dto, "connectedAt": conn_ms })),
        ));
    }

    if action == "decline" {
        let mut audience = conv_user_ids.clone();
        let active_participant_count = if let Some(r) = state.hub.active_calls.get(&resolved_call_id) {
            audience.extend(get_room_audience(&r));
            r.participants.len()
        } else {
            0
        };

        if !is_group && active_participant_count <= 1 {
            let now = now_bson();
            state
                .db
                .col("callsessions")
                .update_one(
                    doc! { "_id": call_oid },
                    doc! {
                        "$set": {
                            "status": "declined",
                            "endedAt": now,
                            "durationSeconds": 0i64,
                            "updatedAt": now,
                        }
                    },
                )
                .await?;

            if let Some((_, mut removed)) = state.hub.active_calls.remove(&resolved_call_id) {
                state.hub.room_code_index.remove(&removed.room_code);
                removed.status = "ended".to_string();
            }

            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "call:declined",
                    "callId": resolved_call_id,
                    "userId": user_id,
                    "ended": true,
                }),
                None,
            );
            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "call:ended",
                    "callId": resolved_call_id,
                    "conversationId": get_id_string(&call_session, "conversationId"),
                    "reason": "declined",
                }),
                None,
            );

            if has_conv {
                sync_linked_call_message(
                    &state,
                    &resolved_call_id,
                    "declined",
                    Some(0),
                    None,
                    &audience,
                )
                .await;
            }
            if let Ok(host_oid) = ObjectId::parse_str(&host_id) {
                let call_mode = call_session.get_str("mode").unwrap_or("audio");
                let title = format!("Call declined ({call_mode})");
                let caller_name = user.name.clone();
                let body = format!("{caller_name} declined your {call_mode} call");
                let nid = ObjectId::new();
                let now_dt = now_bson();
                let _ = state
                    .db
                    .col("notifications")
                    .insert_one(doc! {
                        "_id": nid,
                        "userId": host_oid,
                        "type": "MISSED_CALL",
                        "title": &title,
                        "message": &body,
                        "link": "/dashboard/messages",
                        "metadata": { "priority": "normal" },
                        "read": false,
                        "createdAt": now_dt,
                        "updatedAt": now_dt,
                    })
                    .await;
                state.hub.notify_user(
                    &host_id,
                    json!({
                        "type": "MISSED_CALL",
                        "notificationId": nid.to_hex(),
                        "title": &title,
                        "message": &body,
                        "link": "/dashboard/messages",
                    }),
                );
                let push_state = state.clone();
                let push_uid = host_id.clone();
                let push_title = title.clone();
                let push_body = body.clone();
                let push_cid = resolved_call_id.clone();
                let push_nid = nid.to_hex();
                tokio::spawn(async move {
                    let _ = send_push_to_users(
                        &push_state.http,
                        &push_state.config,
                        &push_state.db,
                        &[push_uid],
                        &push_title,
                        &push_body,
                        Some("/dashboard/messages"),
                        Some("MISSED_CALL"),
                        Some(&push_cid),
                        Some(&push_nid),
                        None,
                    )
                    .await;
                });
            }
            return Ok((StatusCode::OK, Json(json!({ "declined": true, "ended": true }))));
        }

        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "call:declined",
                "callId": resolved_call_id,
                "userId": user_id,
                "ended": false,
            }),
            Some(&user_id),
        );
        return Ok((StatusCode::OK, Json(json!({ "declined": true, "ended": false }))));
    }

    if action == "leave" {
        let now_ms = Utc::now().timestamp_millis();
        let now_dt = now_bson();

        let mut logs: Vec<Document> = call_session
            .get_array("participantLogs")
            .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
            .unwrap_or_default();
        for l in &mut logs {
            if get_id_string(l, "userId").as_deref() == Some(user_id.as_str())
                && matches!(l.get("leftAt"), None | Some(Bson::Null))
            {
                l.insert("leftAt", now_dt);
            }
        }
        let remaining_active_db = logs
            .iter()
            .filter(|l| matches!(l.get("leftAt"), None | Some(Bson::Null)))
            .count();

        let mut hub_audience = Vec::new();
        let mut hub_should_end = false;
        let mut left_call_dto: Option<Value> = None;
        let mut hub_connected_at: Option<i64> = None;

        if let Some(mut room) = state.hub.active_calls.get_mut(&resolved_call_id) {
            hub_audience = get_room_audience(&room);
            hub_connected_at = room.connected_at;
            room.participants.remove(&user_id);
            room.last_activity_at = now_ms;
            if (!room.is_group && room.participants.len() <= 1)
                || (room.status == "ringing"
                    && user_id == room.host_id
                    && room.participants.is_empty())
            {
                room.empty_since = Some(now_ms);
                hub_should_end = true;
            } else if room.participants.is_empty() {
                room.empty_since = Some(now_ms);
                hub_should_end = room.conversation_id.is_some() || room.status == "ringing";
            }
            left_call_dto = Some(state.hub.to_public_call(&room));
        }

        let should_end = hub_should_end
            || (!is_group && remaining_active_db <= 1)
            || (left_call_dto.is_none() && remaining_active_db == 0);

        let mut audience = hub_audience;
        audience.push(host_id.clone());
        if let Ok(arr) = call_session.get_array("invitedUserIds") {
            for b in arr {
                if let Bson::ObjectId(o) = b {
                    audience.push(o.to_hex());
                }
            }
        }
        for l in &logs {
            if let Some(uid) = get_id_string(l, "userId") {
                audience.push(uid);
            }
        }
        audience.extend(conv_user_ids);

        let logs_bson: Vec<Bson> = logs.iter().cloned().map(Bson::Document).collect();

        if should_end {
            if let Some((_, mut removed)) = state.hub.active_calls.remove(&resolved_call_id) {
                state.hub.room_code_index.remove(&removed.room_code);
                removed.status = "ended".to_string();
            }

            let conn_at_ms = hub_connected_at.or_else(|| {
                call_session
                    .get_datetime("connectedAt")
                    .ok()
                    .map(|dt| dt.timestamp_millis())
            });
            // Strictly 0 if ended before connectedAt
            let duration_seconds = match conn_at_ms {
                Some(c_ms) => ((now_ms - c_ms) as f64 / 1000.0).round().max(1.0) as i64,
                None => 0,
            };
            let had_other_joiner = logs.len() > 1;
            let final_status = if session_status == "ringing" && !had_other_joiner {
                "missed"
            } else {
                "ended"
            };

            state
                .db
                .col("callsessions")
                .update_one(
                    doc! { "_id": call_oid },
                    doc! {
                        "$set": {
                            "participantLogs": logs_bson,
                            "status": final_status,
                            "endedAt": now_dt,
                            "durationSeconds": duration_seconds,
                            "updatedAt": now_dt,
                        }
                    },
                )
                .await?;

            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "call:ended",
                    "callId": resolved_call_id,
                    "conversationId": get_id_string(&call_session, "conversationId"),
                    "reason": if final_status == "missed" { "missed" } else { "ended" },
                }),
                None,
            );

            if has_conv {
                sync_linked_call_message(
                    &state,
                    &resolved_call_id,
                    final_status,
                    Some(duration_seconds),
                    Some(logs.len() as i64),
                    &audience,
                )
                .await;
            }
        } else {
            state
                .db
                .col("callsessions")
                .update_one(
                    doc! { "_id": call_oid },
                    doc! { "$set": { "participantLogs": logs_bson, "updatedAt": now_dt } },
                )
                .await?;

            if let Some(call_dto) = left_call_dto {
                state.hub.publish_comm_to_many(
                    &audience,
                    json!({
                        "type": "call:participant_left",
                        "callId": resolved_call_id,
                        "userId": user_id,
                        "call": call_dto,
                    }),
                    None,
                );
            }
        }

        return Ok((
            StatusCode::OK,
            Json(json!({ "left": true, "ended": should_end })),
        ));
    }

    if action == "end" {
        let is_host = host_id == user_id;
        let in_call = state
            .hub
            .active_calls
            .get(&resolved_call_id)
            .map(|r| r.status != "ended" && r.participants.contains_key(&user_id))
            .unwrap_or(false)
            || call_session
                .get_array("participantLogs")
                .map(|arr| {
                    arr.iter().any(|b| {
                        b.as_document()
                            .and_then(|d| get_id_string(d, "userId"))
                            .as_deref()
                            == Some(user_id.as_str())
                    })
                })
                .unwrap_or(false);

        if is_group && !is_host {
            return Err(AppError::forbidden(
                "Only the meeting host can end the call for everyone",
            ));
        }
        if !is_host && !in_call {
            return Err(AppError::forbidden(
                "Only host or participant can end call",
            ));
        }

        let now_ms = Utc::now().timestamp_millis();
        let now_dt = now_bson();

        let mut removed_audience = Vec::new();
        let mut hub_connected_at: Option<i64> = None;
        if let Some((_, mut removed)) = state.hub.active_calls.remove(&resolved_call_id) {
            state.hub.room_code_index.remove(&removed.room_code);
            removed.status = "ended".to_string();
            hub_connected_at = removed.connected_at;
            removed_audience = get_room_audience(&removed);
        }

        let mut logs: Vec<Document> = call_session
            .get_array("participantLogs")
            .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
            .unwrap_or_default();
        for l in &mut logs {
            if matches!(l.get("leftAt"), None | Some(Bson::Null)) {
                l.insert("leftAt", now_dt);
            }
        }

        let mut audience = removed_audience;
        audience.push(host_id.clone());
        if let Ok(arr) = call_session.get_array("invitedUserIds") {
            for b in arr {
                if let Bson::ObjectId(o) = b {
                    audience.push(o.to_hex());
                }
            }
        }
        for l in &logs {
            if let Some(uid) = get_id_string(l, "userId") {
                audience.push(uid);
            }
        }
        audience.extend(conv_user_ids);

        let conn_at_ms = hub_connected_at.or_else(|| {
            call_session
                .get_datetime("connectedAt")
                .ok()
                .map(|dt| dt.timestamp_millis())
        });
        // Strictly 0 if ended before connectedAt
        let duration_seconds = match conn_at_ms {
            Some(c_ms) => ((now_ms - c_ms) as f64 / 1000.0).round().max(1.0) as i64,
            None => 0,
        };
        let had_other_joiner = logs.len() > 1;
        let final_status = if session_status == "ringing" && !had_other_joiner {
            "missed"
        } else {
            "ended"
        };

        let logs_bson: Vec<Bson> = logs.iter().cloned().map(Bson::Document).collect();
        state
            .db
            .col("callsessions")
            .update_one(
                doc! { "_id": call_oid },
                doc! {
                    "$set": {
                        "participantLogs": logs_bson,
                        "status": final_status,
                        "endedAt": now_dt,
                        "durationSeconds": duration_seconds,
                        "updatedAt": now_dt,
                    }
                },
            )
            .await?;

        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "call:ended",
                "callId": resolved_call_id,
                "conversationId": get_id_string(&call_session, "conversationId"),
                "reason": if final_status == "missed" { "missed" } else { "ended" },
            }),
            None,
        );

        if has_conv {
            sync_linked_call_message(
                &state,
                &resolved_call_id,
                final_status,
                Some(duration_seconds),
                Some(logs.len() as i64),
                &audience,
            )
            .await;
        }
        if final_status == "missed" {
            let caller_name = if let Some(host_oid) = parse_oid(&host_id) {
                state
                    .db
                    .col("users")
                    .find_one(doc! { "_id": host_oid })
                    .projection(doc! { "name": 1 })
                    .await
                    .ok()
                    .flatten()
                    .and_then(|u| u.get_str("name").ok().map(|s| s.to_string()))
            } else {
                None
            }
            .unwrap_or_else(|| call_session.get_str("title").unwrap_or("Manageo User").to_string());
            let call_mode = call_session.get_str("mode").unwrap_or("audio");
            let title = format!("Missed {call_mode} call");
            let body = format!("You missed a {call_mode} call from {caller_name}");
            let conv_link = get_id_string(&call_session, "conversationId")
                .map(|cid| format!("/dashboard/messages?chat={}", urlencoding::encode(&cid)))
                .unwrap_or_else(|| "/dashboard/messages".to_string());
            let mut missed_uids: Vec<String> = Vec::new();
            if let Ok(arr) = call_session.get_array("invitedUserIds") {
                for b in arr {
                    if let Bson::ObjectId(uoid) = b {
                        let uid = uoid.to_hex();
                        if uid == host_id {
                            continue;
                        }
                        let nid = ObjectId::new();
                        let _ = state
                            .db
                            .col("notifications")
                            .insert_one(doc! {
                                "_id": nid,
                                "userId": *uoid,
                                "type": "MISSED_CALL",
                                "title": &title,
                                "message": &body,
                                "link": &conv_link,
                                "metadata": { "priority": "high" },
                                "read": false,
                                "createdAt": now_dt,
                                "updatedAt": now_dt,
                            })
                            .await;
                        state.hub.notify_user(
                            &uid,
                            json!({
                                "type": "MISSED_CALL",
                                "notificationId": nid.to_hex(),
                                "title": &title,
                                "message": &body,
                                "link": &conv_link,
                            }),
                        );
                        missed_uids.push(uid);
                    }
                }
            }
            if !missed_uids.is_empty() {
                let push_state = state.clone();
                let push_title = title.clone();
                let push_body = body.clone();
                let push_link = conv_link.clone();
                let push_cid = resolved_call_id.clone();
                tokio::spawn(async move {
                    let _ = send_push_to_users(
                        &push_state.http,
                        &push_state.config,
                        &push_state.db,
                        &missed_uids,
                        &push_title,
                        &push_body,
                        Some(&push_link),
                        Some("MISSED_CALL"),
                        Some(&push_cid),
                        Some(&format!("missed-call-{push_cid}")),
                        None,
                    )
                    .await;
                });
            }
        }

        return Ok((StatusCode::OK, Json(json!({ "ended": true }))));
    }

    if action == "media" || action == "media-state" {
        let mut room = state
            .hub
            .active_calls
            .get_mut(&resolved_call_id)
            .ok_or_else(|| AppError::not_found("Call room inactive"))?;
        if room.status == "ended" || !room.participants.contains_key(&user_id) {
            return Err(AppError::forbidden("Not in active call"));
        }
        let media_json;
        let recipients: Vec<String>;
        {
            let p = room
                .participants
                .get_mut(&user_id)
                .ok_or_else(|| AppError::forbidden("Not in active call"))?;
            if let Some(ref m) = body.media {
                if let Some(v) = m.audio_enabled {
                    p.audio_enabled = v;
                }
                if let Some(v) = m.video_enabled {
                    p.video_enabled = v;
                }
                if let Some(v) = m.screen_sharing {
                    p.screen_sharing = v;
                }
                if let Some(v) = m.hand_raised {
                    p.hand_raised = v;
                }
            }
            media_json = json!({
                "audioEnabled": p.audio_enabled,
                "videoEnabled": p.video_enabled,
                "screenSharing": p.screen_sharing,
                "handRaised": p.hand_raised,
            });
            room.last_activity_at = Utc::now().timestamp_millis();
            recipients = room
                .participants
                .keys()
                .filter(|uid| *uid != &user_id)
                .cloned()
                .collect();
        }
        drop(room);

        state.hub.publish_comm_to_many(
            &recipients,
            json!({
                "type": "call:media_updated",
                "callId": resolved_call_id,
                "userId": user_id,
                "media": media_json,
            }),
            None,
        );
        return Ok((StatusCode::OK, Json(json!({ "media": media_json }))));
    }

    if action == "reaction" {
        let emoji = body
            .emoji
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 16)
            .ok_or_else(|| AppError::bad_request("Emoji is required"))?;

        let recipients: Vec<String> = {
            let room = state
                .hub
                .active_calls
                .get(&resolved_call_id)
                .ok_or_else(|| AppError::forbidden("Not in active call"))?;
            if room.status == "ended" || !room.participants.contains_key(&user_id) {
                return Err(AppError::forbidden("Not in active call"));
            }
            room.participants.keys().cloned().collect()
        };

        let user_name = state
            .db
            .col("users")
            .find_one(doc! { "_id": user_oid })
            .projection(doc! { "name": 1 })
            .await?
            .and_then(|u| u.get_str("name").ok().map(|s| s.to_string()))
            .unwrap_or_else(|| user.name.clone());

        let now_ms = Utc::now().timestamp_millis();
        let burst = json!({
            "id": format!("{}-{}", now_ms, crate::crypto::generate_random_hex(3)),
            "userId": user_id,
            "userName": user_name,
            "emoji": emoji,
            "timestamp": now_ms,
        });

        state.hub.publish_comm_to_many(
            &recipients,
            json!({
                "type": "call:reaction",
                "callId": resolved_call_id,
                "reaction": burst,
            }),
            None,
        );
        return Ok((StatusCode::OK, Json(json!({ "reaction": burst }))));
    }

    if action == "lock" || action == "toggle-lock" {
        if host_id != user_id {
            return Err(AppError::forbidden(
                "Only the meeting host can lock or unlock this room",
            ));
        }
        let current_locked = state
            .hub
            .active_calls
            .get(&resolved_call_id)
            .map(|r| r.is_locked)
            .unwrap_or_else(|| call_session.get_bool("isLocked").unwrap_or(false));
        let next_locked = body.locked.unwrap_or(!current_locked);

        state
            .db
            .col("callsessions")
            .update_one(
                doc! { "_id": call_oid },
                doc! { "$set": { "isLocked": next_locked, "updatedAt": now_bson() } },
            )
            .await?;

        let updated_room_dto = if let Some(mut room) = state.hub.active_calls.get_mut(&resolved_call_id) {
            room.is_locked = next_locked;
            room.last_activity_at = Utc::now().timestamp_millis();
            let dto = state.hub.to_public_call(&room);
            let audience = get_room_audience(&room);
            drop(room);
            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "call:room_locked",
                    "callId": resolved_call_id,
                    "isLocked": next_locked,
                }),
                None,
            );
            Some(dto)
        } else {
            None
        };

        return Ok((
            StatusCode::OK,
            Json(json!({ "isLocked": next_locked, "call": updated_room_dto })),
        ));
    }

    if action == "kick" {
        if host_id != user_id {
            return Err(AppError::forbidden(
                "Only the meeting host can remove participants",
            ));
        }
        let target_uid = body
            .target_user_id
            .as_deref()
            .filter(|t| parse_oid(t).is_some() && *t != user_id)
            .ok_or_else(|| AppError::bad_request("Invalid target participant"))?;

        let mut kicked_dto: Option<Value> = None;
        let mut recipients: Vec<String> = Vec::new();
        if let Some(mut room) = state.hub.active_calls.get_mut(&resolved_call_id) {
            room.participants.remove(target_uid);
            room.invited_user_ids.retain(|id| id != target_uid);
            room.last_activity_at = Utc::now().timestamp_millis();
            recipients.push(room.host_id.clone());
            recipients.extend(room.participants.keys().cloned());
            kicked_dto = Some(state.hub.to_public_call(&room));
        }

        let now_dt = now_bson();
        let mut logs: Vec<Document> = call_session
            .get_array("participantLogs")
            .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
            .unwrap_or_default();
        for l in &mut logs {
            if get_id_string(l, "userId").as_deref() == Some(target_uid)
                && matches!(l.get("leftAt"), None | Some(Bson::Null))
            {
                l.insert("leftAt", now_dt);
            }
        }
        let logs_bson: Vec<Bson> = logs.into_iter().map(Bson::Document).collect();
        state
            .db
            .col("callsessions")
            .update_one(
                doc! { "_id": call_oid },
                doc! { "$set": { "participantLogs": logs_bson, "updatedAt": now_dt } },
            )
            .await?;

        state.hub.publish_comm(
            target_uid,
            json!({
                "type": "call:kicked",
                "callId": resolved_call_id,
                "reason": "Removed by the meeting host.",
            }),
        );
        if let Some(ref dto) = kicked_dto {
            state.hub.publish_comm_to_many(
                &recipients,
                json!({
                    "type": "call:participant_left",
                    "callId": resolved_call_id,
                    "userId": target_uid,
                    "call": dto,
                }),
                None,
            );
        }

        return Ok((
            StatusCode::OK,
            Json(json!({ "kicked": true, "call": kicked_dto })),
        ));
    }

    if action == "mute_all" {
        if host_id != user_id {
            return Err(AppError::forbidden(
                "Only the meeting host can mute all participants",
            ));
        }
        let mut muted_recipients = Vec::new();
        let mut all_participants = Vec::new();
        let mut media_updates: Vec<(String, Value)> = Vec::new();
        let call_dto = if let Some(mut room) = state.hub.active_calls.get_mut(&resolved_call_id) {
            for (uid, p) in room.participants.iter_mut() {
                all_participants.push(uid.clone());
                if uid != &user_id {
                    p.audio_enabled = false;
                    muted_recipients.push(uid.clone());
                    media_updates.push((
                        uid.clone(),
                        json!({
                            "audioEnabled": false,
                            "videoEnabled": p.video_enabled,
                            "screenSharing": p.screen_sharing,
                            "handRaised": p.hand_raised,
                        }),
                    ));
                }
            }
            room.last_activity_at = Utc::now().timestamp_millis();
            Some(state.hub.to_public_call(&room))
        } else {
            None
        };

        if !muted_recipients.is_empty() {
            state.hub.publish_comm_to_many(
                &muted_recipients,
                json!({
                    "type": "call:force_mute",
                    "callId": resolved_call_id,
                    "byUserId": user_id,
                }),
                None,
            );
            for (uid, media) in media_updates {
                state.hub.publish_comm_to_many(
                    &all_participants,
                    json!({
                        "type": "call:media_updated",
                        "callId": resolved_call_id,
                        "userId": uid,
                        "media": media,
                    }),
                    None,
                );
            }
        }

        return Ok((
            StatusCode::OK,
            Json(json!({ "mutedAll": true, "call": call_dto })),
        ));
    }

    Err(AppError::bad_request("Unsupported action"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignalBody {
    target_user_id: String,
    signal_type: String,
    payload: Value,
}

async fn relay_signal(
    State(state): State<AppState>,
    user: AuthUser,
    Path(call_id): Path<String>,
    Json(body): Json<SignalBody>,
) -> AppResult<Json<Value>> {
    if !matches!(body.signal_type.as_str(), "offer" | "answer" | "ice") {
        return Err(AppError::bad_request("Invalid signalType"));
    }
    let target_id = body.target_user_id.trim();
    if target_id.is_empty() {
        return Err(AppError::bad_request("targetUserId is required"));
    }
    if target_id == user.id {
        return Err(AppError::bad_request("Cannot signal self"));
    }

    let resolved_id = find_active_room_id(&state, &call_id)
        .ok_or_else(|| AppError::not_found("Active call not found"))?;

    {
        let room = state
            .hub
            .active_calls
            .get(&resolved_id)
            .ok_or_else(|| AppError::not_found("Active call not found"))?;
        if room.status == "ended"
            || !room.participants.contains_key(&user.id)
            || !room.participants.contains_key(target_id)
        {
            return Err(AppError::forbidden(
                "Both peers must be active call participants",
            ));
        }
    }

    state.hub.publish_comm(
        target_id,
        json!({
            "type": "rtc:signal",
            "callId": resolved_id,
            "fromUserId": user.id,
            "targetUserId": target_id,
            "signalType": body.signal_type,
            "payload": body.payload,
        }),
    );

    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::build_ice_servers_payload;

    #[test]
    fn build_ice_servers_includes_hmac_turn_credentials_when_configured() {
        let payload = build_ice_servers_payload(
            &[
                "turn:manageo.axiomixs.com:3478?transport=udp".to_string(),
                "turns:manageo.axiomixs.com:5349?transport=tcp".to_string(),
            ],
            "super-coturn-secret",
            "user_42",
        );
        let arr = payload.as_array().expect("iceServers array");
        assert_eq!(arr.len(), 2);
        let turn_entry = &arr[1];
        let username = turn_entry["username"].as_str().expect("username");
        assert!(username.ends_with(":user_42"));
        assert!(!turn_entry["credential"].as_str().unwrap_or("").is_empty());

        let stun_only = build_ice_servers_payload(&[], "", "user_42");
        assert_eq!(stun_only.as_array().unwrap().len(), 1);
    }
}

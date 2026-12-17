use std::collections::{HashMap, HashSet};

use axum::extract::{Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{bson_to_json, get_id_string, now_bson, oid_or_str_values, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::notifications::{filter_push_allowed_users, send_push_to_users};
use crate::services::cloudinary::{
    delete_attachments_list, destroy_cloudinary_asset, upload_bytes_to_cloudinary,
};
use crate::services::realtime_hub::resolve_user_avatar_url;
use crate::state::AppState;

const MAX_CHAT_UPLOAD_BYTES: usize = 15 * 1024 * 1024;
const MAX_RINGTONE_BYTES: usize = 3 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/comm/conversations",
            get(list_conversations).post(create_conversation),
        )
        .route(
            "/api/comm/conversations/{id}",
            get(get_conversation)
                .patch(update_conversation)
                .delete(delete_conversation),
        )
        .route("/api/comm/conversations/{id}/clear", post(clear_conversation))
        .route("/api/comm/conversations/{id}/read", post(mark_conversation_read))
        .route("/api/comm/conversations/{id}/typing", post(send_typing))
        .route(
            "/api/comm/conversations/{id}/messages",
            get(list_messages).post(send_message),
        )
        .route(
            "/api/comm/conversations/{id}/messages/{messageId}",
            axum::routing::patch(update_message).delete(delete_message),
        )
        .route(
            "/api/comm/conversations/{id}/messages/{messageId}/view-once",
            post(open_view_once_message),
        )
        .route(
            "/api/comm/blocks",
            get(list_blocks).post(block_user).delete(unblock_user),
        )
        .route("/api/comm/e2ee-key", put(save_e2ee_public_key))
        .route("/api/comm/users", get(search_users))
        .route(
            "/api/comm/preferences",
            get(get_comm_preferences).patch(update_comm_preferences),
        )
        .route(
            "/api/comm/upload",
            post(upload_chat_file).delete(delete_draft_upload),
        )
        .route(
            "/api/comm/ringtone-upload",
            post(upload_ringtone).delete(delete_ringtone),
        )
}

fn build_direct_key(a: &str, b: &str) -> String {
    let mut pair = [a, b];
    pair.sort();
    format!("{}:{}", pair[0], pair[1])
}

fn escape_regex(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for ch in input.chars() {
        if matches!(
            ch,
            '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub(crate) fn get_participant_user_ids(conv: &Document) -> Vec<String> {
    conv.get_array("participants")
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_document())
                .filter_map(|p| get_id_string(p, "userId"))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn get_unmuted_participant_user_ids(conv: &Document) -> Vec<String> {
    conv.get_array("participants")
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_document())
                .filter(|p| !p.get_bool("muted").unwrap_or(false))
                .filter_map(|p| get_id_string(p, "userId"))
                .collect()
        })
        .unwrap_or_default()
}

fn get_participant_role(conv: &Document, user_id: &str) -> Option<String> {
    let arr = conv.get_array("participants").ok()?;
    for b in arr {
        if let Some(p) = b.as_document() {
            if get_id_string(p, "userId").as_deref() == Some(user_id) {
                return Some(p.get_str("role").unwrap_or("member").to_string());
            }
        }
    }
    None
}

pub(crate) async fn assert_conversation_member(
    db: &Db,
    conversation_id: &str,
    user_id: &str,
) -> AppResult<Option<Document>> {
    let Some(conv_oid) = parse_oid(conversation_id) else {
        return Ok(None);
    };
    let Some(user_oid) = parse_oid(user_id) else {
        return Ok(None);
    };
    let doc = db
        .col("chatconversations")
        .find_one(doc! {
            "_id": conv_oid,
            "participants.userId": user_oid,
        })
        .await?;
    Ok(doc)
}

pub(crate) async fn get_block_relation(
    db: &Db,
    user_a: &str,
    user_b: &str,
) -> AppResult<(bool, bool, bool)> {
    let (Some(oid_a), Some(oid_b)) = (parse_oid(user_a), parse_oid(user_b)) else {
        return Ok((false, false, false));
    };
    if user_a == user_b {
        return Ok((false, false, false));
    }
    let cursor = db
        .col("userblocks")
        .find(doc! {
            "$or": [
                { "blockerId": oid_a, "blockedId": oid_b },
                { "blockerId": oid_b, "blockedId": oid_a },
            ]
        })
        .projection(doc! { "blockerId": 1, "blockedId": 1 })
        .await?;
    let rows: Vec<Document> = cursor.try_collect().await?;
    let mut blocked_by_a = false;
    let mut blocked_by_b = false;
    for r in rows {
        let blocker = get_id_string(&r, "blockerId").unwrap_or_default();
        if blocker == user_a {
            blocked_by_a = true;
        }
        if blocker == user_b {
            blocked_by_b = true;
        }
    }
    Ok((blocked_by_a, blocked_by_b, blocked_by_a || blocked_by_b))
}

fn normalize_group_permissions_json(raw: Option<&Document>) -> Value {
    let to_ids = |key: &str| -> Vec<String> {
        let Some(d) = raw else { return Vec::new() };
        let Ok(arr) = d.get_array(key) else {
            return Vec::new();
        };
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for item in arr {
            let s = match item {
                Bson::ObjectId(oid) => oid.to_hex(),
                Bson::String(st) => st.trim().to_string(),
                _ => String::new(),
            };
            if !s.is_empty() && seen.insert(s.clone()) {
                out.push(s);
            }
        }
        out
    };
    let scope = |key: &str, default_val: &str| -> String {
        let val = raw
            .and_then(|d| d.get_str(key).ok())
            .unwrap_or(default_val);
        match val {
            "everyone" | "admins_only" | "selected_members" => val.to_string(),
            _ => default_val.to_string(),
        }
    };

    json!({
        "sendMessages": scope("sendMessages", "everyone"),
        "editGroupInfo": scope("editGroupInfo", "admins_only"),
        "addMembers": scope("addMembers", "admins_only"),
        "startCalls": scope("startCalls", "everyone"),
        "pinMessages": scope("pinMessages", "admins_only"),
        "allowedSenders": to_ids("allowedSenders"),
        "allowedInfoEditors": to_ids("allowedInfoEditors"),
        "allowedMemberAdders": to_ids("allowedMemberAdders"),
        "allowedCallStarters": to_ids("allowedCallStarters"),
        "allowedMessagePinners": to_ids("allowedMessagePinners"),
    })
}

pub(crate) fn has_group_permission(conv: &Document, user_id: &str, permission: &str) -> bool {
    if conv.get_str("type").unwrap_or("direct") != "group" {
        return true;
    }
    let Some(role) = get_participant_role(conv, user_id) else {
        return false;
    };
    if role == "admin" {
        return true;
    }
    let perms = normalize_group_permissions_json(conv.get_document("groupPermissions").ok());
    let scope = perms
        .get(permission)
        .and_then(|v| v.as_str())
        .unwrap_or("admins_only");
    match scope {
        "everyone" => true,
        "admins_only" => false,
        "selected_members" => {
            let allow_key = match permission {
                "sendMessages" => "allowedSenders",
                "editGroupInfo" => "allowedInfoEditors",
                "addMembers" => "allowedMemberAdders",
                "startCalls" => "allowedCallStarters",
                "pinMessages" => "allowedMessagePinners",
                _ => return false,
            };
            perms
                .get(allow_key)
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().any(|x| x.as_str() == Some(user_id)))
                .unwrap_or(false)
        }
        _ => false,
    }
}

async fn are_workspace_teammates(db: &Db, user_a: &str, user_b: &str) -> AppResult<(bool, Option<String>)> {
    let (Some(oid_a), Some(oid_b)) = (parse_oid(user_a), parse_oid(user_b)) else {
        return Ok((false, None));
    };
    if user_a == user_b {
        return Ok((false, None));
    }

    let mem_col = db.col("workspacememberships");
    let mem_a: Vec<Document> = mem_col
        .find(doc! { "userId": oid_a, "status": { "$ne": "suspended" } })
        .projection(doc! { "workspaceId": 1 })
        .await?
        .try_collect()
        .await?;
    let mem_b: Vec<Document> = mem_col
        .find(doc! { "userId": oid_b, "status": { "$ne": "suspended" } })
        .projection(doc! { "workspaceId": 1 })
        .await?
        .try_collect()
        .await?;

    let set_a: HashSet<String> = mem_a
        .iter()
        .filter_map(|m| get_id_string(m, "workspaceId"))
        .collect();
    let shared_ids: Vec<String> = mem_b
        .iter()
        .filter_map(|m| get_id_string(m, "workspaceId"))
        .filter(|wid| set_a.contains(wid))
        .collect();

    if shared_ids.is_empty() {
        return Ok((false, None));
    }

    let shared_oids: Vec<ObjectId> = shared_ids.iter().filter_map(|s| parse_oid(s)).collect();
    let team_ws = db
        .col("workspaces")
        .find_one(doc! {
            "_id": { "$in": shared_oids },
            "type": "team",
            "isArchived": { "$ne": true },
        })
        .projection(doc! { "_id": 1 })
        .await?;

    let resolved = team_ws
        .and_then(|w| get_id_string(&w, "_id"))
        .or_else(|| shared_ids.first().cloned());

    Ok((true, resolved))
}

async fn ensure_workspace_team_channels(db: &Db, user_id: &str) -> AppResult<()> {
    let Some(user_oid) = parse_oid(user_id) else {
        return Ok(());
    };
    let my_memberships: Vec<Document> = db
        .col("workspacememberships")
        .find(doc! { "userId": user_oid, "status": { "$ne": "suspended" } })
        .projection(doc! { "workspaceId": 1 })
        .await?
        .try_collect()
        .await?;

    let ws_oids: Vec<ObjectId> = my_memberships
        .iter()
        .filter_map(|m| m.get_object_id("workspaceId").ok())
        .collect();
    if ws_oids.is_empty() {
        return Ok(());
    }

    let team_workspaces: Vec<Document> = db
        .col("workspaces")
        .find(doc! {
            "_id": { "$in": ws_oids },
            "type": "team",
            "isArchived": { "$ne": true },
        })
        .projection(doc! { "_id": 1, "name": 1, "ownerId": 1 })
        .await?
        .try_collect()
        .await?;

    let conv_col = db.col("chatconversations");
    let msg_col = db.col("chatmessages");
    let mem_col = db.col("workspacememberships");

    for ws in team_workspaces {
        let Ok(ws_id) = ws.get_object_id("_id") else {
            continue;
        };
        let ws_name = ws.get_str("name").unwrap_or("Team");
        let ws_owner = ws.get_object_id("ownerId").ok().unwrap_or(user_oid);

        let ws_members: Vec<Document> = mem_col
            .find(doc! { "workspaceId": ws_id, "status": { "$ne": "suspended" } })
            .projection(doc! { "userId": 1, "role": 1, "joinedAt": 1 })
            .await?
            .try_collect()
            .await?;

        if ws_members.is_empty() {
            continue;
        }

        let existing = conv_col
            .find_one(doc! {
                "workspaceId": ws_id,
                "isWorkspaceChannel": true,
                "type": "group",
            })
            .await?;

        let desired_name = format!("{ws_name} · Team");
        let now = now_bson();

        if let Some(channel) = existing {
            let mut existing_map: HashMap<String, Document> = HashMap::new();
            if let Ok(parts) = channel.get_array("participants") {
                for p in parts {
                    if let Some(pd) = p.as_document() {
                        if let Some(uid) = get_id_string(pd, "userId") {
                            existing_map.insert(uid, pd.clone());
                        }
                    }
                }
            }
            let prev_len = existing_map.len();
            let mut changed = false;
            let mut synced: Vec<Bson> = Vec::with_capacity(ws_members.len());
            for m in &ws_members {
                let Ok(muid) = m.get_object_id("userId") else {
                    continue;
                };
                let uid_str = muid.to_hex();
                let mrole = m.get_str("role").unwrap_or("member");
                let ws_admin = mrole == "owner" || mrole == "admin";
                if let Some(mut ex) = existing_map.remove(&uid_str) {
                    if mrole == "owner" && ex.get_str("role").unwrap_or("member") != "admin" {
                        ex.insert("role", "admin");
                        changed = true;
                    }
                    synced.push(Bson::Document(ex));
                } else {
                    changed = true;
                    let joined_at = m
                        .get_datetime("joinedAt")
                        .cloned()
                        .unwrap_or(now);
                    synced.push(Bson::Document(doc! {
                        "userId": muid,
                        "role": if ws_admin { "admin" } else { "member" },
                        "joinedAt": joined_at,
                        "lastReadAt": now,
                        "muted": false,
                        "pinned": false,
                    }));
                }
            }
            if synced.len() != prev_len {
                changed = true;
            }
            if changed {
                let _ = conv_col
                    .update_one(
                        doc! { "_id": channel.get_object_id("_id")? },
                        doc! { "$set": { "participants": synced, "updatedAt": now } },
                    )
                    .await;
            }
        } else {
            let participants: Vec<Bson> = ws_members
                .iter()
                .filter_map(|m| {
                    let muid = m.get_object_id("userId").ok()?;
                    let mrole = m.get_str("role").unwrap_or("member");
                    let ws_admin = mrole == "owner" || mrole == "admin";
                    let joined_at = m.get_datetime("joinedAt").cloned().unwrap_or(now);
                    Some(Bson::Document(doc! {
                        "userId": muid,
                        "role": if ws_admin { "admin" } else { "member" },
                        "joinedAt": joined_at,
                        "lastReadAt": now,
                        "muted": false,
                        "pinned": false,
                    }))
                })
                .collect();

            let conv_oid = ObjectId::new();
            let welcome_oid = ObjectId::new();
            let welcome_text = format!(
                "Team workspace channel \"{desired_name}\" created and synced with workspace members."
            );

            let new_conv = doc! {
                "_id": conv_oid,
                "type": "group",
                "name": &desired_name,
                "description": format!("Built-in Team Workspace channel for {ws_name}"),
                "avatarColor": "#0ea5e9",
                "workspaceId": ws_id,
                "isWorkspaceChannel": true,
                "groupPermissions": {
                    "sendMessages": "everyone",
                    "editGroupInfo": "admins_only",
                    "addMembers": "admins_only",
                    "startCalls": "everyone",
                    "pinMessages": "admins_only",
                    "allowedSenders": [],
                    "allowedInfoEditors": [],
                    "allowedMemberAdders": [],
                    "allowedCallStarters": [],
                    "allowedMessagePinners": [],
                },
                "createdBy": ws_owner,
                "requestStatus": "accepted",
                "requestMessageCount": 0,
                "participants": participants,
                "lastMessage": {
                    "messageId": welcome_oid,
                    "senderId": ws_owner,
                    "senderName": "Workspace Sync",
                    "text": &welcome_text,
                    "type": "system",
                    "createdAt": now,
                },
                "lastMessageAt": now,
                "createdAt": now,
                "updatedAt": now,
            };

            if conv_col.insert_one(new_conv).await.is_ok() {
                let _ = msg_col
                    .insert_one(doc! {
                        "_id": welcome_oid,
                        "conversationId": conv_oid,
                        "senderId": ws_owner,
                        "type": "system",
                        "content": welcome_text,
                        "attachments": [],
                        "reactions": [],
                        "readBy": [{ "userId": user_oid, "readAt": now }],
                        "viewOnce": false,
                        "viewOnceOpenedBy": [],
                        "isDeleted": false,
                        "deletedForUserIds": [],
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
        }
    }

    Ok(())
}

async fn hydrate_conversations(
    state: &AppState,
    convs: &[Document],
    current_user_id: &str,
) -> AppResult<Vec<Value>> {
    if convs.is_empty() {
        return Ok(Vec::new());
    }

    let mut all_user_oids: Vec<ObjectId> = Vec::new();
    let mut seen_uids: HashSet<String> = HashSet::new();
    let mut conv_oids: Vec<ObjectId> = Vec::with_capacity(convs.len());
    let mut ws_oids: Vec<ObjectId> = Vec::new();
    let mut seen_ws: HashSet<String> = HashSet::new();

    for c in convs {
        if let Ok(cid) = c.get_object_id("_id") {
            conv_oids.push(cid);
        }
        if let Ok(wid) = c.get_object_id("workspaceId") {
            if seen_ws.insert(wid.to_hex()) {
                ws_oids.push(wid);
            }
        }
        if let Ok(parts) = c.get_array("participants") {
            for p in parts {
                if let Some(pd) = p.as_document() {
                    if let Some(uid_str) = get_id_string(pd, "userId") {
                        if seen_uids.insert(uid_str.clone()) {
                            if let Some(uoid) = parse_oid(&uid_str) {
                                all_user_oids.push(uoid);
                            }
                        }
                    }
                }
            }
        }
    }

    let my_oid = parse_oid(current_user_id)
        .ok_or_else(|| AppError::bad_request("Invalid current user ID"))?;

    let users_docs: Vec<Document> = if all_user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": all_user_oids } })
            .projection(doc! { "name": 1, "email": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1, "e2eePublicKey": 1 })
            .await?
            .try_collect()
            .await?
    };

    let mut user_map: HashMap<String, (String, String, String, Option<Value>)> = HashMap::new();
    for u in &users_docs {
        let uid = get_id_string(u, "_id").unwrap_or_default();
        let name = u.get_str("name").unwrap_or("User").to_string();
        let email = u.get_str("email").unwrap_or("").to_string();
        let avatar = resolve_user_avatar_url(u);
        let pub_key = u
            .get("e2eePublicKey")
            .filter(|b| !matches!(b, Bson::Null | Bson::Undefined))
            .map(bson_to_json);
        user_map.insert(uid, (name, email, avatar, pub_key));
    }

    let unread_pipeline = vec![
        doc! {
            "$match": {
                "conversationId": { "$in": &conv_oids },
                "isDeleted": { "$ne": true },
                "deletedForUserIds": { "$ne": my_oid },
                "senderId": { "$ne": my_oid },
                "readBy.userId": { "$ne": my_oid },
            }
        },
        doc! { "$group": { "_id": "$conversationId", "count": { "$sum": 1 } } },
    ];
    let unread_rows: Vec<Document> = state
        .db
        .col("chatmessages")
        .aggregate(unread_pipeline)
        .await?
        .try_collect()
        .await?;

    let mut unread_map: HashMap<String, i64> = HashMap::new();
    for row in unread_rows {
        if let Some(cid) = get_id_string(&row, "_id") {
            let cnt = row
                .get_i64("count")
                .or_else(|_| row.get_i32("count").map(|v| v as i64))
                .unwrap_or(0);
            unread_map.insert(cid, cnt);
        }
    }

    let block_rows: Vec<Document> = state
        .db
        .col("userblocks")
        .find(doc! { "$or": [{ "blockerId": my_oid }, { "blockedId": my_oid }] })
        .projection(doc! { "blockerId": 1, "blockedId": 1 })
        .await?
        .try_collect()
        .await?;
    let mut blocked_by_me = HashSet::new();
    let mut blocked_by_peer = HashSet::new();
    for b in block_rows {
        let blocker = get_id_string(&b, "blockerId").unwrap_or_default();
        let blocked = get_id_string(&b, "blockedId").unwrap_or_default();
        if blocker == current_user_id {
            blocked_by_me.insert(blocked.clone());
        }
        if blocked == current_user_id {
            blocked_by_peer.insert(blocker);
        }
    }

    let mut ws_name_map: HashMap<String, String> = HashMap::new();
    if !ws_oids.is_empty() {
        let ws_rows: Vec<Document> = state
            .db
            .col("workspaces")
            .find(doc! { "_id": { "$in": ws_oids } })
            .projection(doc! { "name": 1 })
            .await?
            .try_collect()
            .await?;
        for w in ws_rows {
            if let Some(wid) = get_id_string(&w, "_id") {
                ws_name_map.insert(wid, w.get_str("name").unwrap_or("Workspace").to_string());
            }
        }
    }

    let mut out = Vec::with_capacity(convs.len());
    for raw in convs {
        let id = get_id_string(raw, "_id").unwrap_or_default();
        let ctype = raw.get_str("type").unwrap_or("direct");
        let mut participants_json = Vec::new();
        let mut other_uid: Option<String> = None;
        let mut other_name: Option<String> = None;

        if let Ok(parts) = raw.get_array("participants") {
            for p in parts {
                let Some(pd) = p.as_document() else { continue };
                let uid = get_id_string(pd, "userId").unwrap_or_default();
                let (name, email, avatar, pub_key) = user_map.get(&uid).cloned().unwrap_or_else(|| {
                    ("Manageo User".to_string(), String::new(), "preset:aurora".to_string(), None)
                });
                let hidden_online = blocked_by_me.contains(&uid) || blocked_by_peer.contains(&uid);
                let online = if hidden_online {
                    false
                } else {
                    state.hub.is_user_online(&uid)
                };
                let role = if pd.get_str("role").unwrap_or("member") == "admin" {
                    "admin"
                } else {
                    "member"
                };
                let last_read_at = pd
                    .get("lastReadAt")
                    .map(bson_to_json)
                    .unwrap_or_else(|| json!(chrono::Utc::now().to_rfc3339()));

                if ctype == "direct" && uid != current_user_id && other_uid.is_none() {
                    other_uid = Some(uid.clone());
                    other_name = Some(name.clone());
                }

                let mut p_obj = json!({
                    "userId": uid,
                    "name": name,
                    "email": email,
                    "avatarUrl": avatar,
                    "online": online,
                    "role": role,
                    "lastReadAt": last_read_at,
                    "muted": pd.get_bool("muted").unwrap_or(false),
                    "pinned": pd.get_bool("pinned").unwrap_or(false),
                });
                if let Some(pk) = pub_key {
                    p_obj["e2eePublicKey"] = pk;
                }
                participants_json.push(p_obj);
            }
        }

        if ctype == "direct" && other_uid.is_none() {
            if let Some(first) = participants_json.first() {
                other_uid = first.get("userId").and_then(|v| v.as_str()).map(|s| s.to_string());
                other_name = first.get("name").and_then(|v| v.as_str()).map(|s| s.to_string());
            }
        }

        let display_name = if ctype == "direct" {
            other_name.unwrap_or_else(|| "Direct Chat".to_string())
        } else {
            raw.get_str("name").unwrap_or("Group Chat").to_string()
        };

        let is_blocked_by_me = other_uid
            .as_ref()
            .map(|uid| blocked_by_me.contains(uid))
            .unwrap_or(false);
        let is_blocked_by_peer = other_uid
            .as_ref()
            .map(|uid| blocked_by_peer.contains(uid))
            .unwrap_or(false);

        let active_call = state
            .hub
            .active_calls
            .iter()
            .find(|entry| {
                let r = entry.value();
                r.conversation_id.as_deref() == Some(id.as_str()) && r.status != "ended"
            })
            .map(|entry| state.hub.to_public_call(entry.value()));

        let last_msg = raw.get_document("lastMessage").ok().and_then(|lm| {
            let mid = get_id_string(lm, "messageId")?;
            Some(json!({
                "messageId": mid,
                "senderId": get_id_string(lm, "senderId").unwrap_or_default(),
                "senderName": lm.get_str("senderName").unwrap_or("User"),
                "text": lm.get_str("text").unwrap_or(""),
                "type": lm.get_str("type").unwrap_or("text"),
                "createdAt": lm.get("createdAt").map(bson_to_json).unwrap_or_else(|| json!(chrono::Utc::now().to_rfc3339())),
            }))
        });

        let ws_id_str = get_id_string(raw, "workspaceId");
        let ws_name = ws_id_str.as_ref().and_then(|w| ws_name_map.get(w).cloned());

        let mut obj = Map::new();
        obj.insert("id".into(), json!(id));
        obj.insert("type".into(), json!(ctype));
        obj.insert("name".into(), json!(display_name));
        if let Ok(desc) = raw.get_str("description") {
            obj.insert("description".into(), json!(desc));
        }
        obj.insert(
            "avatarColor".into(),
            json!(raw.get_str("avatarColor").unwrap_or("#6366f1")),
        );
        if let Some(wid) = ws_id_str {
            obj.insert("workspaceId".into(), json!(wid));
        }
        if let Some(wn) = ws_name {
            obj.insert("workspaceName".into(), json!(wn));
        }
        obj.insert(
            "isWorkspaceChannel".into(),
            json!(raw.get_bool("isWorkspaceChannel").unwrap_or(false)),
        );
        if ctype == "group" {
            obj.insert(
                "groupPermissions".into(),
                normalize_group_permissions_json(raw.get_document("groupPermissions").ok()),
            );
        }
        obj.insert(
            "createdBy".into(),
            json!(get_id_string(raw, "createdBy").unwrap_or_default()),
        );
        obj.insert(
            "requestStatus".into(),
            json!(raw.get_str("requestStatus").unwrap_or("accepted")),
        );
        if let Some(rb) = get_id_string(raw, "requestedBy") {
            obj.insert("requestedBy".into(), json!(rb));
        }
        obj.insert(
            "requestMessageCount".into(),
            json!(
                raw.get_i64("requestMessageCount")
                    .or_else(|_| raw.get_i32("requestMessageCount").map(|v| v as i64))
                    .unwrap_or(0)
            ),
        );
        obj.insert("isBlockedByMe".into(), json!(is_blocked_by_me));
        obj.insert("isBlockedByPeer".into(), json!(is_blocked_by_peer));
        obj.insert("participants".into(), Value::Array(participants_json));
        if let Some(lm) = last_msg {
            obj.insert("lastMessage".into(), lm);
        }
        obj.insert(
            "lastMessageAt".into(),
            raw.get("lastMessageAt")
                .map(bson_to_json)
                .unwrap_or_else(|| json!(chrono::Utc::now().to_rfc3339())),
        );
        let is_archived = raw
            .get_array("archivedBy")
            .map(|arr| {
                arr.iter().any(|b| match b {
                    Bson::ObjectId(o) => o == &my_oid,
                    Bson::String(s) => s == current_user_id,
                    _ => false,
                })
            })
            .unwrap_or(false);
        let disappearing_seconds = raw
            .get_i64("disappearingSeconds")
            .or_else(|_| raw.get_i32("disappearingSeconds").map(|v| v as i64))
            .unwrap_or(0);
        let is_encrypted = raw.get_bool("isEncrypted").unwrap_or(false);
        let theme_val = raw
            .get_document("theme")
            .ok()
            .map(|td| bson_to_json(&Bson::Document(td.clone())));

        obj.insert("isArchived".into(), json!(is_archived));
        obj.insert("disappearingSeconds".into(), json!(disappearing_seconds));
        obj.insert("isEncrypted".into(), json!(is_encrypted));
        if let Some(tv) = theme_val {
            obj.insert("theme".into(), tv);
        }
        obj.insert(
            "unreadCount".into(),
            json!(unread_map.get(&id).copied().unwrap_or(0)),
        );
        obj.insert("activeCall".into(), active_call.unwrap_or(Value::Null));

        out.push(Value::Object(obj));
    }

    Ok(out)
}

fn is_audio_asset_doc(att: &Document) -> bool {
    let fname = att
        .get_str("originalFilename")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_lowercase();
    let url = att
        .get_str("url")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_lowercase();
    if fname.starts_with("voice-note-")
        || [".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac", ".opus"]
            .iter()
            .any(|ext| fname.ends_with(ext) || url.ends_with(ext))
    {
        return true;
    }
    if fname.ends_with(".webm")
        && (fname.contains("voice") || fname.contains("audio") || fname.contains("ringtone"))
    {
        return true;
    }
    false
}

fn is_video_asset_doc(att: &Document) -> bool {
    if is_audio_asset_doc(att) {
        return false;
    }
    let rt = att.get_str("resourceType").unwrap_or("").trim().to_lowercase();
    let fname = att
        .get_str("originalFilename")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_lowercase();
    let url = att
        .get_str("url")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .to_lowercase();
    if [".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v"]
        .iter()
        .any(|ext| fname.ends_with(ext) || url.ends_with(ext))
    {
        return true;
    }
    rt == "video"
        && ![".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac", ".opus"]
            .iter()
            .any(|ext| fname.ends_with(ext))
}

pub(crate) async fn serialize_messages(
    state: &AppState,
    docs: &[Document],
    viewer_user_id: Option<&str>,
) -> AppResult<Vec<Value>> {
    if docs.is_empty() {
        return Ok(Vec::new());
    }

    let mut lookup_oids = Vec::new();
    let mut seen = HashSet::new();
    for d in docs {
        for field in ["senderId", "pinnedBy"] {
            if let Some(uid) = get_id_string(d, field) {
                if seen.insert(uid.clone()) {
                    if let Some(oid) = parse_oid(&uid) {
                        lookup_oids.push(oid);
                    }
                }
            }
        }
    }

    let users_docs: Vec<Document> = if lookup_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": lookup_oids } })
            .projection(doc! { "name": 1, "email": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
            .await?
            .try_collect()
            .await?
    };

    let mut user_map: HashMap<String, (String, String, String)> = HashMap::new();
    for u in &users_docs {
        let uid = get_id_string(u, "_id").unwrap_or_default();
        user_map.insert(
            uid,
            (
                u.get_str("name").unwrap_or("User").to_string(),
                u.get_str("email").unwrap_or("").to_string(),
                resolve_user_avatar_url(u),
            ),
        );
    }

    let mut out = Vec::with_capacity(docs.len());
    for d in docs {
        let msg_id = get_id_string(d, "_id").unwrap_or_default();
        let conv_id = get_id_string(d, "conversationId").unwrap_or_default();
        let sender_id = get_id_string(d, "senderId").unwrap_or_default();
        let (sender_name, sender_email, sender_avatar) = user_map
            .get(&sender_id)
            .cloned()
            .unwrap_or_else(|| ("Manageo User".into(), String::new(), "preset:aurora".into()));

        let is_deleted = d.get_bool("isDeleted").unwrap_or(false);
        let is_view_once = d.get_bool("viewOnce").unwrap_or(false);

        let opened_by_ids: Vec<String> = d
            .get_array("viewOnceOpenedBy")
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

        let view_once_opened = match viewer_user_id {
            Some(vuid) if sender_id == vuid => !opened_by_ids.is_empty(),
            Some(vuid) => opened_by_ids.iter().any(|x| x == vuid),
            None => !opened_by_ids.is_empty(),
        };

        let raw_atts: Vec<Document> = d
            .get_array("attachments")
            .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
            .unwrap_or_default();

        let view_once_media_kind = if is_view_once && !is_deleted {
            raw_atts
                .first()
                .map(|att| if is_video_asset_doc(att) { "video" } else { "image" })
        } else {
            None
        };

        let attachments_json: Vec<Value> = if is_deleted || is_view_once {
            Vec::new()
        } else {
            raw_atts
                .iter()
                .map(|a| {
                    json!({
                        "url": a.get_str("url").unwrap_or(""),
                        "publicId": a.get_str("publicId").unwrap_or(""),
                        "resourceType": a.get_str("resourceType").ok(),
                        "originalFilename": a.get_str("originalFilename").ok(),
                    })
                })
                .collect()
        };

        let reactions_json: Vec<Value> = if is_deleted {
            Vec::new()
        } else {
            d.get_array("reactions")
                .map(|arr| {
                    arr.iter()
                        .filter_map(|b| b.as_document())
                        .map(|r| {
                            let uids: Vec<String> = r
                                .get_array("userIds")
                                .map(|uarr| {
                                    uarr.iter()
                                        .filter_map(|u| match u {
                                            Bson::ObjectId(o) => Some(o.to_hex()),
                                            Bson::String(s) => Some(s.clone()),
                                            _ => None,
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            json!({
                                "emoji": r.get_str("emoji").unwrap_or(""),
                                "userIds": uids,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default()
        };

        let read_by_json: Vec<Value> = d
            .get_array("readBy")
            .map(|arr| {
                arr.iter()
                    .filter_map(|b| b.as_document())
                    .map(|r| {
                        json!({
                            "userId": get_id_string(r, "userId").unwrap_or_default(),
                            "readAt": r.get("readAt").map(bson_to_json).unwrap_or_else(|| json!(chrono::Utc::now().to_rfc3339())),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let reply_to = d.get_document("replyTo").ok().and_then(|rt| {
            let rmid = get_id_string(rt, "messageId")?;
            Some(json!({
                "messageId": rmid,
                "senderName": rt.get_str("senderName").unwrap_or("User"),
                "preview": rt.get_str("preview").unwrap_or(""),
            }))
        });

        let mut call_meta = d.get_document("callMetadata").ok().map(|cm| {
            let call_id = cm.get_str("callId").unwrap_or("").to_string();
            let mut status = cm.get_str("status").unwrap_or("ended").to_string();
            let pcount = cm
                .get_i64("participantCount")
                .or_else(|_| cm.get_i32("participantCount").map(|v| v as i64))
                .unwrap_or(0);
            if (status == "ringing" || status == "active")
                && !call_id.is_empty()
                && !state.hub.active_calls.contains_key(&call_id)
            {
                let resolved = if pcount > 1 { "ended" } else { "missed" };
                status = resolved.to_string();
                if let Ok(msg_oid) = d.get_object_id("_id") {
                    let db_clone = state.db.clone();
                    let resolved_owned = status.clone();
                    tokio::spawn(async move {
                        let _ = db_clone
                            .col("chatmessages")
                            .update_one(
                                doc! {
                                    "_id": msg_oid,
                                    "callMetadata.status": { "$in": ["ringing", "active"] }
                                },
                                doc! { "$set": { "callMetadata.status": resolved_owned } },
                            )
                            .await;
                    });
                }
            }
            json!({
                "callId": call_id,
                "roomCode": cm.get_str("roomCode").ok(),
                "mode": cm.get_str("mode").unwrap_or("video"),
                "status": status,
                "durationSeconds": cm.get_i64("durationSeconds").or_else(|_| cm.get_i32("durationSeconds").map(|v| v as i64)).ok(),
                "participantCount": cm.get_i64("participantCount").or_else(|_| cm.get_i32("participantCount").map(|v| v as i64)).ok(),
            })
        });

        let pinned_at = if !is_deleted {
            d.get("pinnedAt")
                .filter(|b| !matches!(b, Bson::Null | Bson::Undefined))
                .map(bson_to_json)
        } else {
            None
        };
        let pinned_by_name = if pinned_at.is_some() {
            get_id_string(d, "pinnedBy")
                .and_then(|pid| user_map.get(&pid).map(|(n, _, _)| n.clone()))
        } else {
            None
        };

        let mut obj = Map::new();
        obj.insert("id".into(), json!(msg_id));
        obj.insert("conversationId".into(), json!(conv_id));
        obj.insert("senderId".into(), json!(sender_id));
        obj.insert("senderName".into(), json!(sender_name));
        if !sender_email.is_empty() {
            obj.insert("senderEmail".into(), json!(sender_email));
        }
        obj.insert("senderAvatarUrl".into(), json!(sender_avatar));
        obj.insert("type".into(), json!(d.get_str("type").unwrap_or("text")));
        obj.insert(
            "content".into(),
            json!(if is_deleted { "" } else { d.get_str("content").unwrap_or("") }),
        );
        obj.insert("attachments".into(), Value::Array(attachments_json));
        if let Some(rt) = reply_to {
            obj.insert("replyTo".into(), rt);
        }
        obj.insert("reactions".into(), Value::Array(reactions_json));
        obj.insert("readBy".into(), Value::Array(read_by_json));
        if let Some(cm) = call_meta.take() {
            obj.insert("callMetadata".into(), cm);
        }
        obj.insert(
            "editedAt".into(),
            d.get("editedAt")
                .filter(|b| !matches!(b, Bson::Null | Bson::Undefined))
                .map(bson_to_json)
                .unwrap_or(Value::Null),
        );
        obj.insert("pinnedAt".into(), pinned_at.unwrap_or(Value::Null));
        if let Some(pbn) = pinned_by_name {
            obj.insert("pinnedByName".into(), json!(pbn));
        }
        if is_view_once && !is_deleted {
            obj.insert("viewOnce".into(), json!(true));
            obj.insert("viewOnceOpened".into(), json!(view_once_opened));
        }
        if let Some(kind) = view_once_media_kind {
            obj.insert("viewOnceMediaKind".into(), json!(kind));
        }
        if d.get_bool("isEncrypted").unwrap_or(false) {
            obj.insert("isEncrypted".into(), json!(true));
        }
        if let Ok(iv) = d.get_str("encryptionIv") {
            if !iv.is_empty() {
                obj.insert("encryptionIv".into(), json!(iv));
            }
        }
        if let Some(exp) = d
            .get("expiresAt")
            .filter(|b| !matches!(b, Bson::Null | Bson::Undefined))
        {
            obj.insert("expiresAt".into(), bson_to_json(exp));
        }
        obj.insert("isDeleted".into(), json!(is_deleted));
        obj.insert(
            "createdAt".into(),
            d.get("createdAt")
                .map(bson_to_json)
                .unwrap_or_else(|| json!(chrono::Utc::now().to_rfc3339())),
        );

        out.push(Value::Object(obj));
    }

    Ok(out)
}

async fn cleanup_conversation_attachments(state: &AppState, conv_oid: ObjectId) {
    let mut items: Vec<(String, Option<String>)> = Vec::new();
    if let Ok(Some(conv_doc)) = state
        .db
        .col("chatconversations")
        .find_one(doc! { "_id": conv_oid })
        .projection(doc! { "theme.bgImagePublicId": 1 })
        .await
    {
        if let Ok(td) = conv_doc.get_document("theme") {
            let pid = td.get_str("bgImagePublicId").unwrap_or("").trim().to_string();
            if !pid.is_empty() {
                items.push((pid, Some("image".to_string())));
            }
        }
    }

    if let Ok(cursor) = state
        .db
        .col("chatmessages")
        .find(doc! {
            "conversationId": conv_oid,
            "attachments.0": { "$exists": true },
        })
        .projection(doc! { "attachments": 1 })
        .await
    {
        let docs: Vec<Document> = cursor.try_collect().await.unwrap_or_default();
        for d in docs {
            if let Ok(atts) = d.get_array("attachments") {
                for a in atts {
                    if let Some(ad) = a.as_document() {
                        let pid = ad.get_str("publicId").unwrap_or("").trim().to_string();
                        if !pid.is_empty() {
                            let rt = ad.get_str("resourceType").ok().map(|s| s.to_string());
                            items.push((pid, rt));
                        }
                    }
                }
            }
        }
    }
    if !items.is_empty() {
        let refs: Vec<(&str, Option<&str>)> = items
            .iter()
            .map(|(p, r)| (p.as_str(), r.as_deref()))
            .collect();
        delete_attachments_list(&state.http, &state.config, &refs).await;
    }
}

async fn list_conversations(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let _ = ensure_workspace_team_channels(&state.db, &user.id).await;
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let convs: Vec<Document> = state
        .db
        .col("chatconversations")
        .find(doc! { "participants.userId": my_oid })
        .sort(doc! { "lastMessageAt": -1 })
        .limit(80)
        .await?
        .try_collect()
        .await?;

    let mut hydrated = hydrate_conversations(&state, &convs, &user.id).await?;

    hydrated.sort_by(|a, b| {
        let is_pinned = |v: &Value| -> bool {
            v.get("participants")
                .and_then(|p| p.as_array())
                .map(|arr| {
                    arr.iter().any(|p| {
                        p.get("userId").and_then(|u| u.as_str()) == Some(user.id.as_str())
                            && p.get("pinned").and_then(|x| x.as_bool()).unwrap_or(false)
                    })
                })
                .unwrap_or(false)
        };
        let ap = is_pinned(a);
        let bp = is_pinned(b);
        if ap != bp {
            return bp.cmp(&ap);
        }
        let at = a
            .get("lastMessageAt")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let bt = b
            .get("lastMessageAt")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        bt.cmp(at)
    });

    Ok(Json(json!({ "conversations": hydrated })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GroupPermissionsInput {
    send_messages: Option<String>,
    edit_group_info: Option<String>,
    add_members: Option<String>,
    start_calls: Option<String>,
    pin_messages: Option<String>,
    allowed_senders: Option<Vec<String>>,
    allowed_info_editors: Option<Vec<String>>,
    allowed_member_adders: Option<Vec<String>>,
    allowed_call_starters: Option<Vec<String>>,
    allowed_message_pinners: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateConversationBody {
    #[serde(rename = "type")]
    conv_type: String,
    target_user_id: Option<String>,
    workspace_id: Option<String>,
    intro_message: Option<String>,
    name: Option<String>,
    description: Option<String>,
    member_ids: Option<Vec<String>>,
    avatar_color: Option<String>,
    group_permissions: Option<GroupPermissionsInput>,
}

fn validate_scope(raw: Option<&str>, fallback: &str) -> AppResult<String> {
    match raw {
        None => Ok(fallback.to_string()),
        Some("everyone") | Some("admins_only") | Some("selected_members") => {
            Ok(raw.unwrap().to_string())
        }
        Some(_) => Err(AppError::bad_request("Invalid group permission scope")),
    }
}

async fn create_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Json(data): Json<CreateConversationBody>,
) -> AppResult<impl IntoResponse> {
    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let conv_col = state.db.col("chatconversations");
    let msg_col = state.db.col("chatmessages");

    if data.conv_type == "direct" {
        let target_id = data
            .target_user_id
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("Invalid target user"))?;
        let target_oid =
            parse_oid(target_id).ok_or_else(|| AppError::bad_request("Invalid target user"))?;
        if target_id == my_id {
            return Err(AppError::bad_request("Invalid target user"));
        }

        let target_exists = state
            .db
            .col("users")
            .find_one(doc! { "_id": target_oid })
            .projection(doc! { "_id": 1, "name": 1 })
            .await?;
        if target_exists.is_none() {
            return Err(AppError::not_found("Target user not found"));
        }

        let (_, _, any_blocked) = get_block_relation(&state.db, &my_id, target_id).await?;
        if any_blocked {
            return Err(AppError::forbidden(
                "Messaging is unavailable because a user block is active.",
            ));
        }

        let direct_key = build_direct_key(&my_id, target_id);
        let now = now_bson();
        let mut conv = conv_col.find_one(doc! { "directKey": &direct_key }).await?;

        if conv.is_none() {
            let (is_teammate, shared_ws) =
                are_workspace_teammates(&state.db, &my_id, target_id)
                    .await
                    .unwrap_or((false, None));
            let resolved_ws_oid = data
                .workspace_id
                .as_deref()
                .and_then(parse_oid)
                .or_else(|| shared_ws.as_deref().and_then(parse_oid));

            let mut new_conv = doc! {
                "_id": ObjectId::new(),
                "type": "direct",
                "directKey": &direct_key,
                "createdBy": my_oid,
                "requestStatus": if is_teammate { "accepted" } else { "pending" },
                "requestMessageCount": 0i32,
                "participants": [
                    { "userId": my_oid, "role": "admin", "joinedAt": now, "lastReadAt": now, "muted": false, "pinned": false },
                    { "userId": target_oid, "role": "admin", "joinedAt": now, "lastReadAt": now, "muted": false, "pinned": false },
                ],
                "lastMessageAt": now,
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(ws_oid) = resolved_ws_oid {
                new_conv.insert("workspaceId", ws_oid);
            }
            if !is_teammate {
                new_conv.insert("requestedBy", my_oid);
            }
            conv_col.insert_one(new_conv.clone()).await?;
            conv = Some(new_conv);
        }

        let mut conv_doc = conv.unwrap();
        let conv_oid = conv_doc.get_object_id("_id")?;
        let mut intro_msg_dto: Option<Value> = None;

        let intro_text = data.intro_message.as_deref().unwrap_or("").trim();
        let req_status = conv_doc.get_str("requestStatus").unwrap_or("accepted");
        let requested_by = get_id_string(&conv_doc, "requestedBy");
        let req_msg_count = conv_doc
            .get_i64("requestMessageCount")
            .or_else(|_| conv_doc.get_i32("requestMessageCount").map(|v| v as i64))
            .unwrap_or(0);

        if !intro_text.is_empty()
            && (req_status == "accepted"
                || (req_status == "pending"
                    && requested_by.as_deref() == Some(my_id.as_str())
                    && req_msg_count < 1))
        {
            let msg_oid = ObjectId::new();
            let msg_doc = doc! {
                "_id": msg_oid,
                "conversationId": conv_oid,
                "senderId": my_oid,
                "type": "text",
                "content": intro_text,
                "attachments": [],
                "reactions": [],
                "readBy": [{ "userId": my_oid, "readAt": now }],
                "viewOnce": false,
                "viewOnceOpenedBy": [],
                "isDeleted": false,
                "deletedForUserIds": [],
                "createdAt": now,
                "updatedAt": now,
            };
            msg_col.insert_one(msg_doc.clone()).await?;

            let preview: String = intro_text.chars().take(160).collect();
            let last_msg = doc! {
                "messageId": msg_oid,
                "senderId": my_oid,
                "senderName": &user.name,
                "text": preview,
                "type": "text",
                "createdAt": now,
            };
            let mut set_doc = doc! {
                "lastMessage": last_msg.clone(),
                "lastMessageAt": now,
                "updatedAt": now,
            };
            if req_status == "pending" {
                let next_count = (req_msg_count + 1) as i32;
                set_doc.insert("requestMessageCount", next_count);
                conv_doc.insert("requestMessageCount", next_count);
            }
            conv_doc.insert("lastMessage", last_msg);
            conv_doc.insert("lastMessageAt", now);
            conv_col
                .update_one(doc! { "_id": conv_oid }, doc! { "$set": set_doc })
                .await?;

            let serialized = serialize_messages(&state, &[msg_doc], Some(&my_id)).await?;
            intro_msg_dto = serialized.into_iter().next();
        }

        let hydrated_list = hydrate_conversations(&state, &[conv_doc], &my_id).await?;
        let hydrated = hydrated_list.into_iter().next().unwrap_or(Value::Null);
        let conv_id_str = hydrated
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let audience = vec![my_id.clone(), target_id.to_string()];
        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "chat:conversation_updated",
                "conversationId": conv_id_str,
            }),
            None,
        );
        if let Some(ref dto) = intro_msg_dto {
            state.hub.publish_comm_to_many(
                &audience,
                json!({
                    "type": "chat:message",
                    "conversationId": conv_id_str,
                    "message": dto,
                }),
                None,
            );
        }

        let mut resp = Map::new();
        resp.insert("conversation".into(), hydrated);
        if let Some(m) = intro_msg_dto {
            resp.insert("message".into(), m);
        }
        return Ok((StatusCode::CREATED, Json(Value::Object(resp))));
    }

    if data.conv_type != "group" {
        return Err(AppError::bad_request("Invalid conversation type"));
    }

    let name = data
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 100)
        .ok_or_else(|| AppError::bad_request("Group name is required (max 100 chars)"))?;

    let raw_member_ids = data.member_ids.unwrap_or_default();
    if raw_member_ids.is_empty() || raw_member_ids.len() > 30 {
        return Err(AppError::bad_request(
            "Select between 1 and 30 members to create a group",
        ));
    }

    let mut valid_member_oids = Vec::new();
    let mut seen_m = HashSet::new();
    for id in raw_member_ids {
        if id != my_id && seen_m.insert(id.clone()) {
            if let Some(oid) = parse_oid(&id) {
                valid_member_oids.push(oid);
            }
        }
    }
    if valid_member_oids.is_empty() {
        return Err(AppError::bad_request(
            "Select at least one valid member to create a group",
        ));
    }

    let found_users: Vec<Document> = state
        .db
        .col("users")
        .find(doc! { "_id": { "$in": &valid_member_oids } })
        .projection(doc! { "_id": 1 })
        .await?
        .try_collect()
        .await?;

    let block_rows: Vec<Document> = state
        .db
        .col("userblocks")
        .find(doc! {
            "$or": [
                { "blockerId": my_oid, "blockedId": { "$in": &valid_member_oids } },
                { "blockerId": { "$in": &valid_member_oids }, "blockedId": my_oid },
            ]
        })
        .projection(doc! { "blockerId": 1, "blockedId": 1 })
        .await?
        .try_collect()
        .await?;

    let mut blocked_peers = HashSet::new();
    for b in block_rows {
        let blocker = get_id_string(&b, "blockerId").unwrap_or_default();
        let blocked = get_id_string(&b, "blockedId").unwrap_or_default();
        if blocker == my_id {
            blocked_peers.insert(blocked);
        } else if blocked == my_id {
            blocked_peers.insert(blocker);
        }
    }

    let verified_ids: Vec<String> = found_users
        .iter()
        .filter_map(|u| get_id_string(u, "_id"))
        .filter(|id| !blocked_peers.contains(id))
        .collect();
    if verified_ids.is_empty() {
        return Err(AppError::bad_request("No valid unblocked users found"));
    }

    let all_member_set: HashSet<String> = std::iter::once(my_id.clone())
        .chain(verified_ids.iter().cloned())
        .collect();
    let sanitize_oids = |list: Option<Vec<String>>| -> Vec<Bson> {
        let mut s = HashSet::new();
        let mut out = Vec::new();
        for uid in list.unwrap_or_default() {
            if all_member_set.contains(&uid) && s.insert(uid.clone()) {
                if let Some(oid) = parse_oid(&uid) {
                    out.push(Bson::ObjectId(oid));
                }
            }
        }
        out
    };

    let gp = data.group_permissions;
    let gp_doc = doc! {
        "sendMessages": validate_scope(gp.as_ref().and_then(|g| g.send_messages.as_deref()), "everyone")?,
        "editGroupInfo": validate_scope(gp.as_ref().and_then(|g| g.edit_group_info.as_deref()), "admins_only")?,
        "addMembers": validate_scope(gp.as_ref().and_then(|g| g.add_members.as_deref()), "admins_only")?,
        "startCalls": validate_scope(gp.as_ref().and_then(|g| g.start_calls.as_deref()), "everyone")?,
        "pinMessages": validate_scope(gp.as_ref().and_then(|g| g.pin_messages.as_deref()), "admins_only")?,
        "allowedSenders": sanitize_oids(gp.as_ref().and_then(|g| g.allowed_senders.clone())),
        "allowedInfoEditors": sanitize_oids(gp.as_ref().and_then(|g| g.allowed_info_editors.clone())),
        "allowedMemberAdders": sanitize_oids(gp.as_ref().and_then(|g| g.allowed_member_adders.clone())),
        "allowedCallStarters": sanitize_oids(gp.as_ref().and_then(|g| g.allowed_call_starters.clone())),
        "allowedMessagePinners": sanitize_oids(gp.as_ref().and_then(|g| g.allowed_message_pinners.clone())),
    };

    let now = now_bson();
    let conv_oid = ObjectId::new();
    let sys_oid = ObjectId::new();
    let mut participants: Vec<Bson> = vec![Bson::Document(doc! {
        "userId": my_oid,
        "role": "admin",
        "joinedAt": now,
        "lastReadAt": now,
        "muted": false,
        "pinned": false,
    })];
    for uid in &verified_ids {
        if let Some(oid) = parse_oid(uid) {
            participants.push(Bson::Document(doc! {
                "userId": oid,
                "role": "member",
                "joinedAt": now,
                "lastReadAt": now,
                "muted": false,
                "pinned": false,
            }));
        }
    }

    let sender_name = if user.name.is_empty() {
        "Member".to_string()
    } else {
        user.name.clone()
    };
    let sys_text = format!("{sender_name} created group \"{name}\"");
    let last_msg = doc! {
        "messageId": sys_oid,
        "senderId": my_oid,
        "senderName": &sender_name,
        "text": &sys_text,
        "type": "system",
        "createdAt": now,
    };

    let mut group_conv = doc! {
        "_id": conv_oid,
        "type": "group",
        "name": name,
        "avatarColor": data.avatar_color.unwrap_or_else(|| "#6366f1".to_string()),
        "groupPermissions": gp_doc,
        "createdBy": my_oid,
        "requestStatus": "accepted",
        "requestMessageCount": 0i32,
        "participants": participants,
        "lastMessage": last_msg,
        "lastMessageAt": now,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(desc) = data.description.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        group_conv.insert("description", desc);
    }
    if let Some(ws_oid) = data.workspace_id.as_deref().and_then(parse_oid) {
        group_conv.insert("workspaceId", ws_oid);
    }

    conv_col.insert_one(group_conv.clone()).await?;
    msg_col
        .insert_one(doc! {
            "_id": sys_oid,
            "conversationId": conv_oid,
            "senderId": my_oid,
            "type": "system",
            "content": sys_text,
            "attachments": [],
            "reactions": [],
            "readBy": [{ "userId": my_oid, "readAt": now }],
            "viewOnce": false,
            "viewOnceOpenedBy": [],
            "isDeleted": false,
            "deletedForUserIds": [],
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let hydrated_list = hydrate_conversations(&state, &[group_conv], &my_id).await?;
    let hydrated = hydrated_list.into_iter().next().unwrap_or(Value::Null);
    let mut audience = vec![my_id];
    audience.extend(verified_ids);
    state.hub.publish_comm_to_many(
        &audience,
        json!({
            "type": "chat:conversation_updated",
            "conversationId": conv_oid.to_hex(),
        }),
        None,
    );

    Ok((StatusCode::CREATED, Json(json!({ "conversation": hydrated }))))
}

async fn get_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let hydrated = hydrate_conversations(&state, &[conv], &user.id)
        .await?
        .into_iter()
        .next()
        .unwrap_or(Value::Null);
    Ok(Json(json!({ "conversation": hydrated })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMemberRoleInput {
    user_id: String,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConversationThemeInput {
    preset: Option<String>,
    accent_color: Option<String>,
    bg_gradient: Option<String>,
    bg_pattern: Option<String>,
    bg_image_url: Option<String>,
    bg_image_public_id: Option<String>,
    bg_opacity: Option<f64>,
    bg_blur: Option<f64>,
    bg_fit: Option<String>,
    bg_position: Option<String>,
    quick_emoji: Option<String>,
}

fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    (bytes.len() == 7 || bytes.len() == 9)
        && bytes[0] == b'#'
        && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_theme_bg_gradient(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    if is_valid_hex_color(trimmed) {
        return true;
    }
    if trimmed.len() > 280 {
        return false;
    }
    let lower = trimmed.to_lowercase();
    if !(lower.starts_with("linear-gradient(") || lower.starts_with("radial-gradient("))
        || !lower.ends_with(')')
    {
        return false;
    }
    if lower.contains("url(") || lower.contains("expression") || lower.contains("javascript:") {
        return false;
    }
    trimmed.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(b, b'#' | b'(' | b')' | b',' | b'.' | b'%' | b' ' | b'-' | b'+')
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateConversationBody {
    name: Option<String>,
    description: Option<String>,
    add_member_ids: Option<Vec<String>>,
    remove_member_id: Option<String>,
    leave_group: Option<bool>,
    muted: Option<bool>,
    pinned: Option<bool>,
    archived: Option<bool>,
    disappearing_seconds: Option<i64>,
    is_encrypted: Option<bool>,
    theme: Option<ConversationThemeInput>,
    request_action: Option<String>,
    group_permissions: Option<GroupPermissionsInput>,
    update_member_role: Option<UpdateMemberRoleInput>,
}

async fn update_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(data): Json<UpdateConversationBody>,
) -> AppResult<Json<Value>> {
    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let mut conv = assert_conversation_member(&state.db, &id, &my_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    let conv_oid = conv.get_object_id("_id")?;
    let conv_type = conv.get_str("type").unwrap_or("direct").to_string();
    let my_role = get_participant_role(&conv, &my_id)
        .ok_or_else(|| AppError::forbidden("Forbidden"))?;

    let audience_before = get_participant_user_ids(&conv);
    let mut system_note: Option<String> = None;
    let mut removed_user_id: Option<String> = None;

    let mut participants: Vec<Document> = conv
        .get_array("participants")
        .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
        .unwrap_or_default();

    if let Some(muted) = data.muted {
        for p in &mut participants {
            if get_id_string(p, "userId").as_deref() == Some(my_id.as_str()) {
                p.insert("muted", muted);
            }
        }
    }
    if let Some(pinned) = data.pinned {
        for p in &mut participants {
            if get_id_string(p, "userId").as_deref() == Some(my_id.as_str()) {
                p.insert("pinned", pinned);
            }
        }
    }

    if let Some(archived) = data.archived {
        let mut archived_arr: Vec<Bson> = conv
            .get_array("archivedBy")
            .map(|arr| arr.to_vec())
            .unwrap_or_default();
        archived_arr.retain(|b| match b {
            Bson::ObjectId(o) => o != &my_oid,
            Bson::String(s) => s != &my_id,
            _ => true,
        });
        if archived {
            archived_arr.push(Bson::ObjectId(my_oid));
        }
        conv.insert("archivedBy", archived_arr);
    }

    if let Some(disappearing_secs) = data.disappearing_seconds {
        if !matches!(disappearing_secs, 0 | 86_400 | 604_800) {
            return Err(AppError::bad_request(
                "disappearingSeconds must be 0, 86400 (24h), or 604800 (7d)",
            ));
        }
        conv.insert("disappearingSeconds", disappearing_secs);
        system_note = Some(match disappearing_secs {
            86_400 => format!("{} enabled 24-hour disappearing messages", user.name),
            604_800 => format!("{} enabled 7-day disappearing messages", user.name),
            _ => format!("{} turned off disappearing messages", user.name),
        });
    }

    if let Some(is_enc) = data.is_encrypted {
        if conv_type != "direct" {
            return Err(AppError::bad_request(
                "End-to-end encryption toggle applies to direct chats",
            ));
        }
        conv.insert("isEncrypted", is_enc);
        system_note = Some(if is_enc {
            format!("{} enabled end-to-end encryption for this chat", user.name)
        } else {
            format!("{} disabled end-to-end encryption", user.name)
        });
    }

    if let Some(ref theme_in) = data.theme {
        let preset = theme_in.preset.as_deref().unwrap_or("default").trim();
        let allowed_presets = ["default", "ocean", "sunset", "forest", "violet", "rose", "custom"];
        if !allowed_presets.contains(&preset) {
            return Err(AppError::bad_request("Invalid chat theme preset"));
        }
        let old_bg_pid = conv
            .get_document("theme")
            .ok()
            .and_then(|td| td.get_str("bgImagePublicId").ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let mut tdoc = doc! { "preset": preset };
        if let Some(ref ac) = theme_in.accent_color {
            let trimmed = ac.trim();
            if !trimmed.is_empty() {
                if !is_valid_hex_color(trimmed) {
                    return Err(AppError::bad_request("Invalid theme accentColor hex"));
                }
                tdoc.insert("accentColor", trimmed);
            }
        }
        if let Some(ref bg) = theme_in.bg_gradient {
            let trimmed = bg.trim();
            if !trimmed.is_empty() {
                if !is_valid_theme_bg_gradient(trimmed) {
                    return Err(AppError::bad_request(
                        "Invalid chat background gradient format",
                    ));
                }
                tdoc.insert("bgGradient", trimmed);
            }
        }
        if let Some(ref pat) = theme_in.bg_pattern {
            let p = pat.trim();
            if matches!(p, "dots" | "grid" | "none") {
                tdoc.insert("bgPattern", p);
            }
        }
        let mut next_bg_pid: Option<String> = None;
        if let Some(ref pid) = theme_in.bg_image_public_id {
            let trimmed = pid.trim();
            if !trimmed.is_empty() {
                if trimmed.contains("..")
                    || trimmed.len() > 200
                    || (!trimmed.starts_with("manageo/chat/")
                        && !trimmed.starts_with("manageo/chat-wallpapers/"))
                {
                    return Err(AppError::bad_request("Invalid wallpaper publicId"));
                }
                tdoc.insert("bgImagePublicId", trimmed);
                next_bg_pid = Some(trimmed.to_string());
            }
        }
        if let Some(ref img_url) = theme_in.bg_image_url {
            let trimmed = img_url.trim();
            if !trimmed.is_empty() {
                if trimmed.len() > 500
                    || (!trimmed.starts_with("https://") && !trimmed.starts_with("/api/assets/"))
                {
                    return Err(AppError::bad_request("Invalid wallpaper URL"));
                }
                tdoc.insert("bgImageUrl", trimmed);
            }
        }
        if let Some(op) = theme_in.bg_opacity.filter(|v| v.is_finite()) {
            tdoc.insert("bgOpacity", op.clamp(0.15, 1.0));
        }
        if let Some(bl) = theme_in.bg_blur.filter(|v| v.is_finite()) {
            tdoc.insert("bgBlur", bl.clamp(0.0, 16.0));
        }
        if let Some(ref fit) = theme_in.bg_fit {
            let f = fit.trim();
            if matches!(f, "cover" | "contain") {
                tdoc.insert("bgFit", f);
            }
        }
        if let Some(ref pos) = theme_in.bg_position {
            let p = pos.trim();
            if matches!(p, "top" | "center" | "bottom") {
                tdoc.insert("bgPosition", p);
            }
        }
        if let Some(ref qe) = theme_in.quick_emoji {
            let trimmed = qe.trim();
            if !trimmed.is_empty()
                && trimmed.len() <= 16
                && !trimmed.chars().any(|c| matches!(c, '<' | '>' | '"' | '\''))
            {
                tdoc.insert("quickEmoji", trimmed);
            }
        }

        if let Some(old_pid) =
            old_bg_pid.filter(|p| next_bg_pid.as_deref() != Some(p.as_str()))
        {
            let _ =
                destroy_cloudinary_asset(&state.http, &state.config, &old_pid, Some("image")).await;
        }

        conv.insert("theme", tdoc);
        if system_note.is_none() {
            system_note = Some(format!("{} updated the chat theme ({preset})", user.name));
        }
    }

    if let Some(ref req_act) = data.request_action {
        if conv_type != "direct" {
            return Err(AppError::bad_request(
                "Message requests apply only to direct conversations",
            ));
        }
        match req_act.as_str() {
            "accept" => {
                let req_by = get_id_string(&conv, "requestedBy");
                let req_status = conv.get_str("requestStatus").unwrap_or("accepted");
                if req_by.as_deref() == Some(my_id.as_str()) && req_status == "pending" {
                    return Err(AppError::forbidden(
                        "Only the recipient can accept a message request",
                    ));
                }
                conv.insert("requestStatus", "accepted");
                system_note = Some(format!(
                    "{} accepted the message request — you can now chat and call freely.",
                    user.name
                ));
                state.hub.publish_comm_to_many(
                    &audience_before,
                    json!({
                        "type": "chat:request_updated",
                        "conversationId": id,
                        "requestStatus": "accepted",
                    }),
                    None,
                );
            }
            "decline" => {
                conv.insert("requestStatus", "declined");
                state.hub.publish_comm_to_many(
                    &audience_before,
                    json!({
                        "type": "chat:request_updated",
                        "conversationId": id,
                        "requestStatus": "declined",
                    }),
                    None,
                );
            }
            _ => return Err(AppError::bad_request("Invalid requestAction")),
        }
    }

    let strip_user_from_allowlists = |conv_doc: &mut Document, target_uid: &str| {
        if let Ok(gp) = conv_doc.get_document("groupPermissions") {
            let mut next_gp = gp.clone();
            for key in [
                "allowedSenders",
                "allowedInfoEditors",
                "allowedMemberAdders",
                "allowedCallStarters",
                "allowedMessagePinners",
            ] {
                if let Ok(arr) = gp.get_array(key) {
                    let filtered: Vec<Bson> = arr
                        .iter()
                        .filter(|b| match b {
                            Bson::ObjectId(o) => o.to_hex() != target_uid,
                            Bson::String(s) => s != target_uid,
                            _ => true,
                        })
                        .cloned()
                        .collect();
                    next_gp.insert(key, filtered);
                }
            }
            conv_doc.insert("groupPermissions", next_gp);
        }
    };

    if data.leave_group == Some(true) {
        if conv_type != "group" {
            return Err(AppError::bad_request("Cannot leave a direct chat"));
        }
        participants.retain(|p| get_id_string(p, "userId").as_deref() != Some(my_id.as_str()));
        removed_user_id = Some(my_id.clone());
        strip_user_from_allowlists(&mut conv, &my_id);
        system_note = Some(format!("{} left the group", user.name));
        if !participants.is_empty()
            && !participants
                .iter()
                .any(|p| p.get_str("role").unwrap_or("member") == "admin")
        {
            participants[0].insert("role", "admin");
        }
    }

    let wants_info_edit = data.name.is_some() || data.description.is_some();
    let wants_add_members = data
        .add_member_ids
        .as_ref()
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let wants_admin_only = data.remove_member_id.is_some()
        || data.group_permissions.is_some()
        || data.update_member_role.is_some();

    if wants_info_edit || wants_add_members || wants_admin_only {
        if conv_type != "group" {
            return Err(AppError::bad_request(
                "Only group conversations support renaming, permissions, or member edits",
            ));
        }
        let is_admin = my_role == "admin";
        if wants_admin_only && !is_admin {
            return Err(AppError::forbidden(
                "Only group admins can update group permissions, roles, or remove members",
            ));
        }
        if wants_info_edit && !has_group_permission(&conv, &my_id, "editGroupInfo") {
            return Err(AppError::forbidden(
                "You do not have permission to edit group info",
            ));
        }
        if wants_add_members && !has_group_permission(&conv, &my_id, "addMembers") {
            return Err(AppError::forbidden(
                "You do not have permission to add members to this group",
            ));
        }

        if let Some(ref name) = data.name {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.len() > 100 {
                return Err(AppError::bad_request("Invalid group name"));
            }
            conv.insert("name", trimmed);
            system_note = Some(format!("{} renamed the group to \"{trimmed}\"", user.name));
        }
        if let Some(ref desc) = data.description {
            let trimmed = desc.trim();
            if trimmed.len() > 300 {
                return Err(AppError::bad_request("Description too long"));
            }
            conv.insert("description", trimmed);
        }

        if let Some(ref gp_in) = data.group_permissions {
            let cur_perms =
                normalize_group_permissions_json(conv.get_document("groupPermissions").ok());
            let participant_set: HashSet<String> = participants
                .iter()
                .filter_map(|p| get_id_string(p, "userId"))
                .collect();

            let clean_ids = |incoming: Option<&Vec<String>>, fallback_key: &str| -> Vec<Bson> {
                let mut seen = HashSet::new();
                let mut out = Vec::new();
                let source: Vec<String> = match incoming {
                    Some(list) => list.clone(),
                    None => cur_perms
                        .get(fallback_key)
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default(),
                };
                for uid in source {
                    if participant_set.contains(&uid) && seen.insert(uid.clone()) {
                        if let Some(oid) = parse_oid(&uid) {
                            out.push(Bson::ObjectId(oid));
                        }
                    }
                }
                out
            };

            let scope_or = |incoming: Option<&str>, key: &str| -> AppResult<String> {
                let fb = cur_perms
                    .get(key)
                    .and_then(|v| v.as_str())
                    .unwrap_or("admins_only");
                validate_scope(incoming, fb)
            };

            conv.insert(
                "groupPermissions",
                doc! {
                    "sendMessages": scope_or(gp_in.send_messages.as_deref(), "sendMessages")?,
                    "editGroupInfo": scope_or(gp_in.edit_group_info.as_deref(), "editGroupInfo")?,
                    "addMembers": scope_or(gp_in.add_members.as_deref(), "addMembers")?,
                    "startCalls": scope_or(gp_in.start_calls.as_deref(), "startCalls")?,
                    "pinMessages": scope_or(gp_in.pin_messages.as_deref(), "pinMessages")?,
                    "allowedSenders": clean_ids(gp_in.allowed_senders.as_ref(), "allowedSenders"),
                    "allowedInfoEditors": clean_ids(gp_in.allowed_info_editors.as_ref(), "allowedInfoEditors"),
                    "allowedMemberAdders": clean_ids(gp_in.allowed_member_adders.as_ref(), "allowedMemberAdders"),
                    "allowedCallStarters": clean_ids(gp_in.allowed_call_starters.as_ref(), "allowedCallStarters"),
                    "allowedMessagePinners": clean_ids(gp_in.allowed_message_pinners.as_ref(), "allowedMessagePinners"),
                },
            );
            system_note = Some(format!("{} updated group permissions", user.name));
        }

        if let Some(ref role_upd) = data.update_member_role {
            if role_upd.role != "admin" && role_upd.role != "member" {
                return Err(AppError::bad_request("Invalid role"));
            }
            let admin_count = participants
                .iter()
                .filter(|p| p.get_str("role").unwrap_or("member") == "admin")
                .count();
            let target_idx = participants
                .iter()
                .position(|p| get_id_string(p, "userId").as_deref() == Some(role_upd.user_id.as_str()))
                .ok_or_else(|| AppError::not_found("Member not found in group"))?;

            if participants[target_idx].get_str("role").unwrap_or("member") == "admin"
                && role_upd.role == "member"
                && admin_count <= 1
            {
                return Err(AppError::bad_request(
                    "Cannot demote the last remaining group admin",
                ));
            }
            participants[target_idx].insert("role", &role_upd.role);
            system_note = Some(format!(
                "{} updated a member role to {}",
                user.name, role_upd.role
            ));
        }

        if let Some(ref add_ids) = data.add_member_ids {
            let existing: HashSet<String> = participants
                .iter()
                .filter_map(|p| get_id_string(p, "userId"))
                .collect();
            let candidate_oids: Vec<ObjectId> = add_ids
                .iter()
                .filter(|uid| !existing.contains(*uid))
                .filter_map(|uid| parse_oid(uid))
                .collect();
            if !candidate_oids.is_empty() {
                let users: Vec<Document> = state
                    .db
                    .col("users")
                    .find(doc! { "_id": { "$in": candidate_oids } })
                    .projection(doc! { "_id": 1, "name": 1 })
                    .await?
                    .try_collect()
                    .await?;
                let now = now_bson();
                let mut names = Vec::new();
                for u in &users {
                    if let Ok(uoid) = u.get_object_id("_id") {
                        participants.push(doc! {
                            "userId": uoid,
                            "role": "member",
                            "joinedAt": now,
                            "lastReadAt": now,
                            "muted": false,
                            "pinned": false,
                        });
                        names.push(u.get_str("name").unwrap_or("user").to_string());
                    }
                }
                if !names.is_empty() {
                    system_note = Some(format!("{} added {}", user.name, names.join(", ")));
                }
            }
        }

        if let Some(ref target_uid) = data.remove_member_id {
            if parse_oid(target_uid).is_some()
                && target_uid != &my_id
                && participants
                    .iter()
                    .any(|p| get_id_string(p, "userId").as_deref() == Some(target_uid.as_str()))
            {
                participants
                    .retain(|p| get_id_string(p, "userId").as_deref() != Some(target_uid.as_str()));
                strip_user_from_allowlists(&mut conv, target_uid);
                removed_user_id = Some(target_uid.clone());
                system_note = Some(format!("{} removed a member", user.name));
            }
        }
    }

    if participants.is_empty() {
        cleanup_conversation_attachments(&state, conv_oid).await;
        let _ = state
            .db
            .col("chatmessages")
            .delete_many(doc! { "conversationId": conv_oid })
            .await;
        let _ = state
            .db
            .col("chatconversations")
            .delete_one(doc! { "_id": conv_oid })
            .await;
        state.hub.publish_comm_to_many(
            &audience_before,
            json!({
                "type": "chat:conversation_updated",
                "conversationId": id,
                "deleted": true,
            }),
            None,
        );
        return Ok(Json(json!({ "deleted": true })));
    }

    let now = now_bson();
    if let Some(note) = system_note {
        let sys_oid = ObjectId::new();
        state
            .db
            .col("chatmessages")
            .insert_one(doc! {
                "_id": sys_oid,
                "conversationId": conv_oid,
                "senderId": my_oid,
                "type": "system",
                "content": &note,
                "attachments": [],
                "reactions": [],
                "readBy": [{ "userId": my_oid, "readAt": now }],
                "viewOnce": false,
                "viewOnceOpenedBy": [],
                "isDeleted": false,
                "deletedForUserIds": [],
                "createdAt": now,
                "updatedAt": now,
            })
            .await?;
        conv.insert(
            "lastMessage",
            doc! {
                "messageId": sys_oid,
                "senderId": my_oid,
                "senderName": &user.name,
                "text": &note,
                "type": "system",
                "createdAt": now,
            },
        );
        conv.insert("lastMessageAt", now);
    }

    let parts_bson: Vec<Bson> = participants.into_iter().map(Bson::Document).collect();
    conv.insert("participants", parts_bson);
    conv.insert("updatedAt", now);

    state
        .db
        .col("chatconversations")
        .replace_one(doc! { "_id": conv_oid }, &conv)
        .await?;

    let mut audience_all = audience_before;
    audience_all.extend(get_participant_user_ids(&conv));

    let mut evt = json!({
        "type": "chat:conversation_updated",
        "conversationId": id,
    });
    if let Some(ref ruid) = removed_user_id {
        evt["removedUserId"] = json!(ruid);
    }
    state.hub.publish_comm_to_many(&audience_all, evt, None);

    let hydrated = hydrate_conversations(&state, &[conv], &my_id)
        .await?
        .into_iter()
        .next()
        .unwrap_or(Value::Null);

    Ok(Json(json!({ "conversation": hydrated })))
}

async fn delete_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;

    if conv.get_bool("isWorkspaceChannel").unwrap_or(false) {
        return Err(AppError::forbidden(
            "Built-in Team Workspace channels cannot be deleted directly",
        ));
    }
    if conv.get_str("type").unwrap_or("direct") == "group"
        && get_participant_role(&conv, &user.id).as_deref() != Some("admin")
    {
        return Err(AppError::forbidden(
            "Only a group admin can delete this group",
        ));
    }

    let audience = get_participant_user_ids(&conv);
    cleanup_conversation_attachments(&state, conv_oid).await;

    state
        .db
        .col("chatmessages")
        .delete_many(doc! { "conversationId": conv_oid })
        .await?;
    state
        .db
        .col("chatconversations")
        .delete_one(doc! { "_id": conv_oid })
        .await?;

    state.hub.publish_comm_to_many(
        &audience,
        json!({
            "type": "chat:conversation_updated",
            "conversationId": id,
            "deleted": true,
        }),
        None,
    );

    Ok(Json(json!({ "success": true })))
}

async fn clear_conversation(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let res = state
        .db
        .col("chatmessages")
        .update_many(
            doc! {
                "conversationId": conv_oid,
                "deletedForUserIds": { "$ne": my_oid },
            },
            doc! { "$addToSet": { "deletedForUserIds": my_oid } },
        )
        .await?;

    state.hub.publish_comm(
        &user.id,
        json!({
            "type": "chat:cleared",
            "conversationId": id,
            "userId": user.id,
        }),
    );

    Ok(Json(json!({
        "cleared": true,
        "modifiedCount": res.modified_count,
    })))
}

async fn mark_conversation_read(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();

    let _ = state
        .db
        .col("chatconversations")
        .update_one(
            doc! { "_id": conv_oid, "participants.userId": my_oid },
            doc! { "$set": { "participants.$.lastReadAt": now } },
        )
        .await;

    state
        .db
        .col("chatmessages")
        .update_many(
            doc! {
                "conversationId": conv_oid,
                "senderId": { "$ne": my_oid },
                "readBy.userId": { "$ne": my_oid },
            },
            doc! { "$push": { "readBy": { "userId": my_oid, "readAt": now } } },
        )
        .await?;

    let read_at_iso = chrono::Utc::now().to_rfc3339();
    state.hub.publish_comm_to_many(
        &get_participant_user_ids(&conv),
        json!({
            "type": "chat:read",
            "conversationId": id,
            "userId": user.id,
            "readAt": read_at_iso,
        }),
        Some(&user.id),
    );

    Ok(Json(json!({ "success": true, "readAt": read_at_iso })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TypingBody {
    is_typing: bool,
}

async fn send_typing(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<TypingBody>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    state.hub.publish_comm_to_many(
        &get_participant_user_ids(&conv),
        json!({
            "type": "chat:typing",
            "conversationId": id,
            "userId": user.id,
            "userName": user.name,
            "isTyping": body.is_typing,
        }),
        Some(&user.id),
    );

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListMessagesQuery {
    limit: Option<i64>,
    cursor: Option<String>,
    q: Option<String>,
    media_only: Option<String>,
    pinned_only: Option<String>,
}

async fn list_messages(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<ListMessagesQuery>,
) -> AppResult<Json<Value>> {
    let conv = assert_conversation_member(&state.db, &id, &user.id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let limit = query.limit.unwrap_or(40).clamp(1, 80);
    let pinned_only = query.pinned_only.as_deref() == Some("1");
    let media_only = query.media_only.as_deref() == Some("1");
    let q = query.q.as_deref().unwrap_or("").trim();

    let mut filter = doc! {
        "conversationId": conv_oid,
        "deletedForUserIds": { "$ne": my_oid },
    };

    let mut and_clauses: Vec<Document> = vec![doc! {
        "$or": [
            { "expiresAt": { "$exists": false } },
            { "expiresAt": Bson::Null },
            { "expiresAt": { "$gt": now_bson() } },
        ]
    }];

    if !q.is_empty() {
        let rx = escape_regex(q);
        filter.insert("isDeleted", doc! { "$ne": true });
        and_clauses.push(doc! {
            "$or": [
                doc! { "content": { "$regex": &rx, "$options": "i" } },
                doc! { "attachments.originalFilename": { "$regex": &rx, "$options": "i" } },
            ]
        });
    }
    filter.insert("$and", and_clauses);
    if media_only {
        filter.insert("isDeleted", doc! { "$ne": true });
        filter.insert("attachments.0", doc! { "$exists": true });
    }
    if pinned_only {
        filter.insert("isDeleted", doc! { "$ne": true });
        filter.insert("pinnedAt", doc! { "$ne": Bson::Null });
    }
    if let Some(ref cur) = query.cursor {
        if let Some(coid) = parse_oid(cur) {
            filter.insert("_id", doc! { "$lt": coid });
        } else if let Ok(dt) = DateTime::parse_from_rfc3339(cur) {
            filter.insert(
                "createdAt",
                doc! { "$lt": BsonDateTime::from_millis(dt.timestamp_millis()) },
            );
        }
    }

    let sort_doc = if pinned_only {
        doc! { "pinnedAt": -1 }
    } else {
        doc! { "_id": -1 }
    };

    let mut raw_desc: Vec<Document> = state
        .db
        .col("chatmessages")
        .find(filter)
        .sort(sort_doc)
        .limit(limit + 1)
        .await?
        .try_collect()
        .await?;

    let has_more = raw_desc.len() as i64 > limit;
    if has_more {
        raw_desc.truncate(limit as usize);
    }
    if !pinned_only {
        raw_desc.reverse();
    }

    let messages = serialize_messages(&state, &raw_desc, Some(&user.id)).await?;
    let next_cursor = if has_more {
        messages
            .first()
            .and_then(|m| m.get("id").and_then(|v| v.as_str()))
            .map(|s| Value::String(s.to_string()))
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };

    Ok(Json(json!({
        "messages": messages,
        "hasMore": has_more,
        "nextCursor": next_cursor,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInput {
    url: String,
    public_id: String,
    resource_type: Option<String>,
    original_filename: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendMessageBody {
    #[serde(default)]
    content: String,
    #[serde(default)]
    attachments: Vec<AttachmentInput>,
    reply_to_message_id: Option<String>,
    #[serde(default)]
    view_once: bool,
    #[serde(default)]
    is_encrypted: bool,
    encryption_iv: Option<String>,
}

async fn send_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SendMessageBody>,
) -> AppResult<impl IntoResponse> {
    let text = body.content.trim().to_string();
    if text.len() > 5000 || body.attachments.len() > 10 {
        return Err(AppError::bad_request("Invalid message payload"));
    }
    if text.is_empty() && body.attachments.is_empty() {
        return Err(AppError::bad_request(
            "Message text or attachment is required",
        ));
    }

    let my_id = user.id.clone();
    let (allowed, retry) = state
        .hub
        .check_rate_limit(&format!("msg:{my_id}"), 45, 60_000);
    if !allowed {
        return Err(AppError::too_many(format!(
            "Sending too quickly. Wait {retry}s."
        )));
    }

    let conv = assert_conversation_member(&state.db, &id, &my_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let conv_type = conv.get_str("type").unwrap_or("direct");

    if conv_type == "group" && !has_group_permission(&conv, &my_id, "sendMessages") {
        return Err(AppError::forbidden(
            "You do not have permission to send messages in this group",
        ));
    }

    let mut increment_request_count = false;
    if conv_type == "direct" {
        let audience = get_participant_user_ids(&conv);
        if let Some(peer_id) = audience.iter().find(|uid| *uid != &my_id) {
            let (_, _, any_blocked) = get_block_relation(&state.db, &my_id, peer_id).await?;
            if any_blocked {
                return Err(AppError::forbidden(
                    "Cannot send messages while a user block is active.",
                ));
            }
        }

        let req_status = conv.get_str("requestStatus").unwrap_or("accepted");
        if req_status == "declined" {
            return Err(AppError::forbidden("This message request was declined."));
        }
        if req_status == "pending" {
            let requested_by = get_id_string(&conv, "requestedBy");
            if requested_by.as_deref() != Some(my_id.as_str()) {
                return Err(AppError::forbidden(
                    "Accept the message request first to reply.",
                ));
            }
            let cnt = conv
                .get_i64("requestMessageCount")
                .or_else(|_| conv.get_i32("requestMessageCount").map(|v| v as i64))
                .unwrap_or(0);
            if cnt >= 1 {
                return Err(AppError::forbidden(
                    "Message request already sent. Wait for the recipient to accept before sending more.",
                ));
            }
            increment_request_count = true;
        }
    }

    let mut reply_to_doc: Option<Document> = None;
    if let Some(ref reply_mid) = body.reply_to_message_id {
        if let Some(reply_oid) = parse_oid(reply_mid) {
            if let Some(target_msg) = state
                .db
                .col("chatmessages")
                .find_one(doc! {
                    "_id": reply_oid,
                    "conversationId": conv_oid,
                    "isDeleted": { "$ne": true },
                })
                .await?
            {
                let serialized = serialize_messages(&state, &[target_msg], Some(&my_id)).await?;
                if let Some(st) = serialized.first() {
                    let sname = st
                        .get("senderName")
                        .and_then(|v| v.as_str())
                        .unwrap_or("User");
                    let content_str = st.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    let preview_src = if !content_str.is_empty() {
                        content_str
                    } else {
                        st.get("attachments")
                            .and_then(|v| v.as_array())
                            .and_then(|arr| arr.first())
                            .and_then(|a| a.get("originalFilename"))
                            .and_then(|f| f.as_str())
                            .unwrap_or("Attachment")
                    };
                    let preview: String = preview_src.chars().take(120).collect();
                    reply_to_doc = Some(doc! {
                        "messageId": reply_oid,
                        "senderName": sname,
                        "preview": preview,
                    });
                }
            }
        }
    }

    let is_view_once = body.view_once && !body.attachments.is_empty();
    let msg_type = if !body.attachments.is_empty() && text.is_empty() {
        "attachment"
    } else {
        "text"
    };
    let summary_text = if body.is_encrypted {
        "End-to-end encrypted message".to_string()
    } else if !text.is_empty() {
        text.clone()
    } else if is_view_once {
        "View-once media".to_string()
    } else if body.attachments.len() == 1 {
        format!(
            "Sent {}",
            body.attachments[0]
                .original_filename
                .as_deref()
                .unwrap_or("an attachment")
        )
    } else {
        format!("Sent {} attachments", body.attachments.len())
    };

    let atts_bson: Vec<Bson> = body
        .attachments
        .iter()
        .map(|a| {
            let mut d = doc! { "url": &a.url, "publicId": &a.public_id };
            if let Some(ref rt) = a.resource_type {
                d.insert("resourceType", rt);
            }
            if let Some(ref fnm) = a.original_filename {
                d.insert("originalFilename", fnm);
            }
            Bson::Document(d)
        })
        .collect();

    let now_ms = Utc::now().timestamp_millis();
    let now = BsonDateTime::from_millis(now_ms);
    let msg_oid = ObjectId::new();
    let disappearing_secs = conv
        .get_i64("disappearingSeconds")
        .or_else(|_| conv.get_i32("disappearingSeconds").map(|v| v as i64))
        .unwrap_or(0);
    let mut created_doc = doc! {
        "_id": msg_oid,
        "conversationId": conv_oid,
        "senderId": my_oid,
        "type": msg_type,
        "content": &text,
        "attachments": atts_bson,
        "reactions": [],
        "readBy": [{ "userId": my_oid, "readAt": now }],
        "viewOnce": is_view_once,
        "viewOnceOpenedBy": [],
        "isEncrypted": body.is_encrypted,
        "isDeleted": false,
        "deletedForUserIds": [],
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(ref iv) = body.encryption_iv {
        let trimmed_iv = iv.trim();
        if !trimmed_iv.is_empty() {
            created_doc.insert("encryptionIv", trimmed_iv);
        }
    }
    if disappearing_secs > 0 {
        let expires = BsonDateTime::from_millis(now_ms + disappearing_secs * 1000);
        created_doc.insert("expiresAt", expires);
    }
    if let Some(rt) = reply_to_doc {
        created_doc.insert("replyTo", rt);
    }

    state
        .db
        .col("chatmessages")
        .insert_one(created_doc.clone())
        .await?;

    let preview_summary: String = summary_text.chars().take(160).collect();
    let conv_set = doc! {
        "lastMessage": {
            "messageId": msg_oid,
            "senderId": my_oid,
            "senderName": &user.name,
            "text": preview_summary,
            "type": msg_type,
            "createdAt": now,
        },
        "lastMessageAt": now,
        "updatedAt": now,
        "participants.$.lastReadAt": now,
    };
    let mut conv_update = doc! { "$set": conv_set };
    if increment_request_count {
        conv_update.insert("$inc", doc! { "requestMessageCount": 1i32 });
    }
    state
        .db
        .col("chatconversations")
        .update_one(
            doc! { "_id": conv_oid, "participants.userId": my_oid },
            conv_update,
        )
        .await?;

    let message_dto = serialize_messages(&state, &[created_doc], Some(&my_id))
        .await?
        .into_iter()
        .next()
        .unwrap_or(Value::Null);

    let audience = get_participant_user_ids(&conv);
    state.hub.publish_comm_to_many(
        &audience,
        json!({
            "type": "chat:message",
            "conversationId": id,
            "message": message_dto,
        }),
        None,
    );

    let unmuted_audience = get_unmuted_participant_user_ids(&conv);
    let push_recipients: Vec<String> = unmuted_audience
        .into_iter()
        .filter(|uid| uid != &my_id)
        .collect();

    if !push_recipients.is_empty() {
        let state_clone = state.clone();
        let sender_name = user.name.clone();
        let push_body: String = summary_text.chars().take(140).collect();
        let chat_url = format!("/dashboard/messages?chat={}", urlencoding::encode(&id));
        let collapse = format!("comm-msg-{id}");
        tokio::spawn(async move {
            let allowed = filter_push_allowed_users(&state_clone.db, &push_recipients, false).await;
            if allowed.is_empty() {
                return;
            }
            let _ = send_push_to_users(
                &state_clone.http,
                &state_clone.config,
                &state_clone.db,
                &allowed,
                &sender_name,
                &push_body,
                Some(&chat_url),
                Some("comm_message"),
                Some(&id),
                Some(&collapse),
                None,
            )
            .await;
        });
    }

    Ok((StatusCode::CREATED, Json(json!({ "message": message_dto }))))
}

#[derive(Deserialize)]
struct PatchMessageBody {
    content: Option<String>,
    emoji: Option<String>,
    pinned: Option<bool>,
}

async fn update_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
    Json(body): Json<PatchMessageBody>,
) -> AppResult<Json<Value>> {
    let msg_oid =
        parse_oid(&message_id).ok_or_else(|| AppError::bad_request("Invalid message ID"))?;
    if body.content.is_none() && body.emoji.is_none() && body.pinned.is_none() {
        return Err(AppError::bad_request("Provide content, emoji, or pinned"));
    }

    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let conv = assert_conversation_member(&state.db, &id, &my_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;

    let msg_col = state.db.col("chatmessages");
    let mut msg = msg_col
        .find_one(doc! {
            "_id": msg_oid,
            "conversationId": conv_oid,
            "isDeleted": { "$ne": true },
        })
        .await?
        .ok_or_else(|| AppError::not_found("Message not found"))?;

    let audience = get_participant_user_ids(&conv);

    if let Some(ref content) = body.content {
        let trimmed = content.trim();
        if trimmed.is_empty() || trimmed.len() > 5000 {
            return Err(AppError::bad_request("Invalid message content"));
        }
        if get_id_string(&msg, "senderId").as_deref() != Some(my_id.as_str()) {
            return Err(AppError::forbidden("Only the sender can edit a message"));
        }
        let now = now_bson();
        msg.insert("content", trimmed);
        msg.insert("editedAt", now);
        msg.insert("updatedAt", now);
        msg_col
            .update_one(
                doc! { "_id": msg_oid },
                doc! { "$set": { "content": trimmed, "editedAt": now, "updatedAt": now } },
            )
            .await?;

        if let Ok(lm) = conv.get_document("lastMessage") {
            if get_id_string(lm, "messageId").as_deref() == Some(message_id.as_str()) {
                let preview: String = trimmed.chars().take(160).collect();
                let _ = state
                    .db
                    .col("chatconversations")
                    .update_one(
                        doc! { "_id": conv_oid },
                        doc! { "$set": { "lastMessage.text": preview } },
                    )
                    .await;
            }
        }

        let dto = serialize_messages(&state, &[msg], Some(&my_id))
            .await?
            .into_iter()
            .next()
            .unwrap_or(Value::Null);
        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "chat:message_updated",
                "conversationId": id,
                "message": dto,
            }),
            None,
        );
        return Ok(Json(json!({ "message": dto })));
    }

    if let Some(pinned) = body.pinned {
        if conv.get_str("type").unwrap_or("direct") == "group"
            && !has_group_permission(&conv, &my_id, "pinMessages")
        {
            return Err(AppError::forbidden(
                "You do not have permission to pin messages in this group",
            ));
        }
        let now = now_bson();
        let pinned_at_val = if pinned {
            Bson::DateTime(now)
        } else {
            Bson::Null
        };
        let pinned_by_val = if pinned {
            Bson::ObjectId(my_oid)
        } else {
            Bson::Null
        };
        msg.insert("pinnedAt", pinned_at_val.clone());
        msg.insert("pinnedBy", pinned_by_val.clone());
        msg_col
            .update_one(
                doc! { "_id": msg_oid },
                doc! { "$set": { "pinnedAt": pinned_at_val, "pinnedBy": pinned_by_val, "updatedAt": now } },
            )
            .await?;

        let dto = serialize_messages(&state, &[msg], Some(&my_id))
            .await?
            .into_iter()
            .next()
            .unwrap_or(Value::Null);
        state.hub.publish_comm_to_many(
            &audience,
            json!({
                "type": "chat:message_updated",
                "conversationId": id,
                "message": dto,
            }),
            None,
        );
        return Ok(Json(json!({ "message": dto })));
    }

    let emoji = body.emoji.as_deref().unwrap_or("").trim();
    if emoji.is_empty() || emoji.len() > 16 {
        return Err(AppError::bad_request("Invalid emoji"));
    }

    let mut reactions: Vec<Document> = msg
        .get_array("reactions")
        .map(|arr| arr.iter().filter_map(|b| b.as_document().cloned()).collect())
        .unwrap_or_default();

    if let Some(idx) = reactions
        .iter()
        .position(|r| r.get_str("emoji").ok() == Some(emoji))
    {
        let mut user_ids: Vec<Bson> = reactions[idx]
            .get_array("userIds")
            .cloned()
            .unwrap_or_default();
        let has_reacted = user_ids.iter().any(|u| match u {
            Bson::ObjectId(o) => o.to_hex() == my_id,
            Bson::String(s) => s == &my_id,
            _ => false,
        });
        if has_reacted {
            user_ids.retain(|u| match u {
                Bson::ObjectId(o) => o.to_hex() != my_id,
                Bson::String(s) => s != &my_id,
                _ => true,
            });
            if user_ids.is_empty() {
                reactions.remove(idx);
            } else {
                reactions[idx].insert("userIds", user_ids);
            }
        } else {
            user_ids.push(Bson::ObjectId(my_oid));
            reactions[idx].insert("userIds", user_ids);
        }
    } else {
        reactions.push(doc! {
            "emoji": emoji,
            "userIds": [my_oid],
        });
    }

    let reactions_bson: Vec<Bson> = reactions.into_iter().map(Bson::Document).collect();
    msg.insert("reactions", reactions_bson.clone());
    msg_col
        .update_one(
            doc! { "_id": msg_oid },
            doc! { "$set": { "reactions": reactions_bson, "updatedAt": now_bson() } },
        )
        .await?;

    let dto = serialize_messages(&state, &[msg], Some(&my_id))
        .await?
        .into_iter()
        .next()
        .unwrap_or(Value::Null);

    state.hub.publish_comm_to_many(
        &audience,
        json!({
            "type": "chat:reaction",
            "conversationId": id,
            "messageId": dto.get("id").and_then(|v| v.as_str()).unwrap_or(&message_id),
            "reactions": dto.get("reactions").cloned().unwrap_or_else(|| json!([])),
        }),
        None,
    );

    Ok(Json(json!({ "message": dto })))
}

#[derive(Deserialize)]
struct DeleteScopeQuery {
    scope: Option<String>,
}

async fn delete_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
    Query(query): Query<DeleteScopeQuery>,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    let msg_oid =
        parse_oid(&message_id).ok_or_else(|| AppError::bad_request("Invalid message ID"))?;
    let body_json: Option<Value> = serde_json::from_slice(&body).ok();
    let body_scope = body_json
        .as_ref()
        .and_then(|b| b.get("scope"))
        .and_then(|v| v.as_str());
    let scope = if query.scope.as_deref() == Some("me") || (query.scope.is_none() && body_scope == Some("me")) {
        "me"
    } else {
        "everyone"
    };

    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let conv = assert_conversation_member(&state.db, &id, &my_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;

    let msg_col = state.db.col("chatmessages");
    let msg = msg_col
        .find_one(doc! { "_id": msg_oid, "conversationId": conv_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Message not found"))?;

    if scope == "me" {
        msg_col
            .update_one(
                doc! { "_id": msg_oid },
                doc! { "$addToSet": { "deletedForUserIds": my_oid } },
            )
            .await?;
        return Ok(Json(json!({ "success": true, "scope": "me" })));
    }

    let is_group_admin = conv.get_str("type").unwrap_or("direct") == "group"
        && get_participant_role(&conv, &my_id).as_deref() == Some("admin");
    if get_id_string(&msg, "senderId").as_deref() != Some(my_id.as_str()) && !is_group_admin {
        return Err(AppError::forbidden(
            "Only the sender or group admin can delete this message for everyone",
        ));
    }

    if let Ok(atts) = msg.get_array("attachments") {
        let items: Vec<(String, Option<String>)> = atts
            .iter()
            .filter_map(|a| a.as_document())
            .filter_map(|ad| {
                let pid = ad.get_str("publicId").ok()?.trim().to_string();
                if pid.is_empty() {
                    None
                } else {
                    Some((pid, ad.get_str("resourceType").ok().map(|s| s.to_string())))
                }
            })
            .collect();
        if !items.is_empty() {
            let refs: Vec<(&str, Option<&str>)> = items
                .iter()
                .map(|(p, r)| (p.as_str(), r.as_deref()))
                .collect();
            delete_attachments_list(&state.http, &state.config, &refs).await;
        }
    }

    let now = now_bson();
    msg_col
        .update_one(
            doc! { "_id": msg_oid },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now,
                    "content": "",
                    "attachments": [],
                    "reactions": [],
                    "updatedAt": now,
                }
            },
        )
        .await?;

    if let Ok(lm) = conv.get_document("lastMessage") {
        if get_id_string(lm, "messageId").as_deref() == Some(message_id.as_str()) {
            let _ = state
                .db
                .col("chatconversations")
                .update_one(
                    doc! { "_id": conv_oid },
                    doc! { "$set": { "lastMessage.text": "Message deleted" } },
                )
                .await;
        }
    }

    state.hub.publish_comm_to_many(
        &get_participant_user_ids(&conv),
        json!({
            "type": "chat:message_deleted",
            "conversationId": id,
            "messageId": message_id,
        }),
        None,
    );

    Ok(Json(json!({ "success": true, "scope": "everyone" })))
}

async fn open_view_once_message(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, message_id)): Path<(String, String)>,
) -> AppResult<impl IntoResponse> {
    let msg_oid =
        parse_oid(&message_id).ok_or_else(|| AppError::bad_request("Invalid message ID"))?;
    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let conv = assert_conversation_member(&state.db, &id, &my_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;
    let conv_oid = conv.get_object_id("_id")?;

    let msg_col = state.db.col("chatmessages");
    let updated = msg_col
        .find_one_and_update(
            doc! {
                "_id": msg_oid,
                "conversationId": conv_oid,
                "isDeleted": { "$ne": true },
                "viewOnce": true,
                "senderId": { "$ne": my_oid },
                "viewOnceOpenedBy": { "$ne": my_oid },
            },
            doc! { "$addToSet": { "viewOnceOpenedBy": my_oid } },
        )
        .return_document(ReturnDocument::After)
        .await?;

    let msg_doc = match updated {
        Some(doc) => doc,
        None => {
            let existing = msg_col
                .find_one(doc! {
                    "_id": msg_oid,
                    "conversationId": conv_oid,
                    "isDeleted": { "$ne": true },
                })
                .await?
                .ok_or_else(|| AppError::not_found("Message not found"))?;
            if !existing.get_bool("viewOnce").unwrap_or(false) {
                return Err(AppError::bad_request("Not a view-once message"));
            }
            if get_id_string(&existing, "senderId").as_deref() == Some(my_id.as_str()) {
                return Err(AppError::forbidden(
                    "View-once media can only be opened by the recipient",
                ));
            }
            return Ok((
                StatusCode::GONE,
                Json(json!({
                    "success": false,
                    "error": "This view-once media has already been opened"
                })),
            ));
        }
    };

    let opened_attachments: Vec<Value> = msg_doc
        .get_array("attachments")
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_document())
                .map(|a| {
                    json!({
                        "url": a.get_str("url").unwrap_or(""),
                        "publicId": a.get_str("publicId").unwrap_or(""),
                        "resourceType": a.get_str("resourceType").ok(),
                        "originalFilename": a.get_str("originalFilename").ok(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let sender_id = get_id_string(&msg_doc, "senderId").unwrap_or_default();
    let dto = serialize_messages(&state, &[msg_doc], Some(&my_id))
        .await?
        .into_iter()
        .next()
        .unwrap_or(Value::Null);

    let audience = vec![my_id, sender_id];
    state.hub.publish_comm_to_many(
        &audience,
        json!({
            "type": "chat:message_updated",
            "conversationId": id,
            "message": dto,
        }),
        None,
    );

    Ok((
        StatusCode::OK,
        Json(json!({
            "attachments": opened_attachments,
            "openedAt": chrono::Utc::now().to_rfc3339(),
            "message": dto,
        })),
    ))
}

async fn list_blocks(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let blocks: Vec<Document> = state
        .db
        .col("userblocks")
        .find(doc! { "blockerId": my_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    if blocks.is_empty() {
        return Ok(Json(json!({ "blockedUsers": [] })));
    }

    let blocked_oids: Vec<ObjectId> = blocks
        .iter()
        .filter_map(|b| b.get_object_id("blockedId").ok())
        .collect();
    let users: Vec<Document> = state
        .db
        .col("users")
        .find(doc! { "_id": { "$in": blocked_oids } })
        .projection(doc! { "name": 1, "email": 1, "avatarUrl": 1, "avatarPublicId": 1 })
        .await?
        .try_collect()
        .await?;

    let mut user_map: HashMap<String, Document> = HashMap::new();
    for u in users {
        if let Some(uid) = get_id_string(&u, "_id") {
            user_map.insert(uid, u);
        }
    }

    let blocked_users: Vec<Value> = blocks
        .iter()
        .map(|b| {
            let uid = get_id_string(b, "blockedId").unwrap_or_default();
            let u = user_map.get(&uid);
            json!({
                "id": uid,
                "name": u.and_then(|d| d.get_str("name").ok()).unwrap_or("Manageo User"),
                "email": u.and_then(|d| d.get_str("email").ok()).unwrap_or(""),
                "avatarUrl": u.map(resolve_user_avatar_url).unwrap_or_else(|| "preset:aurora".to_string()),
                "online": false,
                "connectionStatus": "blocked",
                "reason": b.get_str("reason").ok(),
                "blockedAt": b.get("createdAt").map(bson_to_json).unwrap_or(Value::Null),
            })
        })
        .collect();

    Ok(Json(json!({ "blockedUsers": blocked_users })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockBody {
    target_user_id: String,
    reason: Option<String>,
}

async fn block_user(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<BlockBody>,
) -> AppResult<impl IntoResponse> {
    let my_id = user.id.clone();
    let target_id = body.target_user_id.trim().to_string();
    let (Some(my_oid), Some(target_oid)) = (parse_oid(&my_id), parse_oid(&target_id)) else {
        return Err(AppError::bad_request("Invalid target user"));
    };
    if target_id == my_id {
        return Err(AppError::bad_request("Invalid target user"));
    }

    let now = now_bson();
    let mut update_doc = doc! {
        "$setOnInsert": { "blockerId": my_oid, "blockedId": target_oid, "createdAt": now }
    };
    if let Some(ref reason) = body.reason {
        let trimmed: String = reason.trim().chars().take(240).collect();
        if !trimmed.is_empty() {
            update_doc.insert("$set", doc! { "reason": trimmed });
        }
    }

    state
        .db
        .col("userblocks")
        .find_one_and_update(
            doc! { "blockerId": my_oid, "blockedId": target_oid },
            update_doc,
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?;

    let direct_key = build_direct_key(&my_id, &target_id);
    let _ = state
        .db
        .col("chatconversations")
        .update_one(
            doc! { "directKey": direct_key, "requestStatus": "pending" },
            doc! { "$set": { "requestStatus": "declined", "updatedAt": now } },
        )
        .await;

    state.hub.publish_comm_to_many(
        &[my_id.clone(), target_id.clone()],
        json!({
            "type": "comm:block_updated",
            "blockerId": my_id,
            "blockedId": target_id,
            "blocked": true,
        }),
        None,
    );

    Ok((
        StatusCode::CREATED,
        Json(json!({ "blocked": true, "targetUserId": target_id })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UnblockQuery {
    target_user_id: Option<String>,
}

async fn unblock_user(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<UnblockQuery>,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    let body_json: Option<Value> = serde_json::from_slice(&body).ok();
    let target_id = query
        .target_user_id
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            body_json
                .as_ref()
                .and_then(|b| b.get("targetUserId"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_default();

    let (Some(my_oid), Some(target_oid)) = (parse_oid(&user.id), parse_oid(&target_id)) else {
        return Err(AppError::bad_request("Invalid targetUserId"));
    };

    state
        .db
        .col("userblocks")
        .delete_one(doc! { "blockerId": my_oid, "blockedId": target_oid })
        .await?;

    state.hub.publish_comm_to_many(
        &[user.id.clone(), target_id.clone()],
        json!({
            "type": "comm:block_updated",
            "blockerId": user.id,
            "blockedId": target_id,
            "blocked": false,
        }),
        None,
    );

    Ok(Json(json!({ "unblocked": true, "targetUserId": target_id })))
}

#[derive(Deserialize)]
struct SearchUsersQuery {
    q: Option<String>,
}

async fn save_e2ee_public_key(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let Some(jwk_obj) = body.get("publicKey").and_then(|v| v.as_object()) else {
        return Err(AppError::bad_request("publicKey JWK object is required"));
    };
    let kty = jwk_obj.get("kty").and_then(|v| v.as_str()).unwrap_or("");
    let crv = jwk_obj.get("crv").and_then(|v| v.as_str()).unwrap_or("");
    let x = jwk_obj.get("x").and_then(|v| v.as_str()).unwrap_or("");
    let y = jwk_obj.get("y").and_then(|v| v.as_str()).unwrap_or("");
    if kty != "EC" || crv != "P-256" || x.is_empty() || y.is_empty() {
        return Err(AppError::bad_request("Invalid ECDH P-256 publicKey JWK"));
    }
    let clean_doc = doc! {
        "kty": "EC",
        "crv": "P-256",
        "x": x,
        "y": y,
    };
    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": my_oid },
            doc! { "$set": { "e2eePublicKey": &clean_doc, "updatedAt": now_bson() } },
        )
        .await?;

    Ok(Json(json!({
        "success": true,
        "e2eePublicKey": {
            "kty": "EC",
            "crv": "P-256",
            "x": x,
            "y": y,
        }
    })))
}

fn levenshtein_dist(a: &str, b: &str) -> usize {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    if ac.is_empty() {
        return bc.len();
    }
    if bc.is_empty() {
        return ac.len();
    }
    let mut prev: Vec<usize> = (0..=bc.len()).collect();
    let mut curr = vec![0usize; bc.len() + 1];
    for (i, &ca) in ac.iter().enumerate() {
        curr[0] = i + 1;
        for (j, &cb) in bc.iter().enumerate() {
            let cost = usize::from(ca != cb);
            curr[j + 1] = (prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[bc.len()]
}

fn score_user_query_match(query_lower: &str, name: &str, email: &str) -> i32 {
    let n = name.to_lowercase();
    let e = email.to_lowercase();
    let local_part = e.split('@').next().unwrap_or("");
    if n == query_lower || local_part == query_lower || e == query_lower {
        return 100;
    }
    if n.starts_with(query_lower) || local_part.starts_with(query_lower) {
        return 85;
    }
    if n.contains(query_lower) || e.contains(query_lower) {
        return 65;
    }
    let q_tokens: Vec<&str> = query_lower.split_whitespace().collect();
    if !q_tokens.is_empty()
        && q_tokens
            .iter()
            .all(|t| n.contains(t) || local_part.contains(t))
    {
        return 55;
    }
    if query_lower.len() >= 3 {
        let mut best_fuzzy = 0;
        for word in n.split(|c: char| !c.is_alphanumeric()).chain(std::iter::once(local_part)) {
            if word.len() < 3 {
                continue;
            }
            if word.starts_with(query_lower) {
                best_fuzzy = best_fuzzy.max(70);
            } else if levenshtein_dist(query_lower, word) <= 1
                || (word.len() >= query_lower.len()
                    && levenshtein_dist(query_lower, &word.chars().take(query_lower.len()).collect::<String>()) <= 1)
            {
                best_fuzzy = best_fuzzy.max(40);
            }
        }
        return best_fuzzy;
    }
    0
}

async fn search_users(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<SearchUsersQuery>,
) -> AppResult<Json<Value>> {
    let q = query.q.as_deref().unwrap_or("").trim();
    if q.is_empty() {
        return Ok(Json(json!({ "users": [], "requiresQuery": true })));
    }

    let my_id = user.id.clone();
    let my_oid = parse_oid(&my_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let my_memberships: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "userId": my_oid, "status": { "$ne": "suspended" } })
        .projection(doc! { "workspaceId": 1 })
        .await?
        .try_collect()
        .await?;

    let ws_oids: Vec<ObjectId> = my_memberships
        .iter()
        .filter_map(|m| m.get_object_id("workspaceId").ok())
        .collect();

    let mut teammate_ids = HashSet::new();
    if !ws_oids.is_empty() {
        let teammate_rows: Vec<Document> = state
            .db
            .col("workspacememberships")
            .find(doc! {
                "workspaceId": { "$in": ws_oids },
                "userId": { "$ne": my_oid },
                "status": { "$ne": "suspended" },
            })
            .projection(doc! { "userId": 1 })
            .await?
            .try_collect()
            .await?;
        for m in teammate_rows {
            if let Some(uid) = get_id_string(&m, "userId") {
                teammate_ids.insert(uid);
            }
        }
    }

    let block_rows: Vec<Document> = state
        .db
        .col("userblocks")
        .find(doc! { "$or": [{ "blockerId": my_oid }, { "blockedId": my_oid }] })
        .projection(doc! { "blockerId": 1, "blockedId": 1 })
        .await?
        .try_collect()
        .await?;

    let mut blocked_user_ids: HashSet<String> = HashSet::new();
    let mut blocked_user_oids: Vec<ObjectId> = Vec::new();
    for b in block_rows {
        let blocker = get_id_string(&b, "blockerId").unwrap_or_default();
        let blocked = get_id_string(&b, "blockedId").unwrap_or_default();
        let other_id = if blocker == my_id {
            blocked
        } else if blocked == my_id {
            blocker
        } else {
            continue;
        };
        if !other_id.is_empty() && blocked_user_ids.insert(other_id.clone()) {
            if let Some(oid) = parse_oid(&other_id) {
                blocked_user_oids.push(oid);
            }
        }
    }

    let direct_convs: Vec<Document> = state
        .db
        .col("chatconversations")
        .find(doc! { "type": "direct", "participants.userId": my_oid })
        .projection(doc! { "participants": 1, "requestStatus": 1, "requestedBy": 1 })
        .await?
        .try_collect()
        .await?;

    let mut dm_status: HashMap<String, &str> = HashMap::new();
    for c in direct_convs {
        let peer_id = get_participant_user_ids(&c)
            .into_iter()
            .find(|uid| uid != &my_id);
        let Some(pid) = peer_id else { continue };
        let st = c.get_str("requestStatus").unwrap_or("accepted");
        if st == "accepted" {
            dm_status.insert(pid, "accepted");
        } else if st == "declined" {
            dm_status.insert(pid, "declined");
        } else if st == "pending" {
            let req_by = get_id_string(&c, "requestedBy");
            if req_by.as_deref() == Some(my_id.as_str()) {
                dm_status.insert(pid, "pending_sent");
            } else {
                dm_status.insert(pid, "pending_received");
            }
        }
    }

    let q_lower = q.to_lowercase();
    let rx = escape_regex(q);
    let mut id_filter = doc! { "$ne": my_oid };
    if !blocked_user_oids.is_empty() {
        id_filter.insert("$nin", blocked_user_oids);
    }

    let mut mongo_filter = doc! {
        "_id": id_filter.clone(),
        "isSuspended": { "$ne": true },
        "status": { "$ne": "suspended" },
        "$or": [
            { "name": { "$regex": &rx, "$options": "i" } },
            { "email": { "$regex": &rx, "$options": "i" } },
        ],
    };

    let mut users: Vec<Document> = state
        .db
        .col("users")
        .find(mongo_filter.clone())
        .projection(doc! { "name": 1, "email": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
        .limit(40)
        .await?
        .try_collect()
        .await?;

    // Smart semantic/fuzzy fallback when exact substring returns < 8 candidates
    if users.len() < 8 && q_lower.len() >= 2 {
        let prefix_ch = escape_regex(&q_lower.chars().take(1).collect::<String>());
        mongo_filter.insert(
            "$or",
            vec![
                doc! { "name": { "$regex": &prefix_ch, "$options": "i" } },
                doc! { "email": { "$regex": &prefix_ch, "$options": "i" } },
            ],
        );
        let broad: Vec<Document> = state
            .db
            .col("users")
            .find(mongo_filter)
            .projection(doc! { "name": 1, "email": 1, "avatarUrl": 1, "avatarPublicId": 1, "image": 1 })
            .limit(80)
            .await?
            .try_collect()
            .await?;
        let mut seen_ids: HashSet<String> = users
            .iter()
            .filter_map(|u| get_id_string(u, "_id"))
            .collect();
        for u in broad {
            let uid = get_id_string(&u, "_id").unwrap_or_default();
            if blocked_user_ids.contains(&uid) || seen_ids.contains(&uid) {
                continue;
            }
            let uname = u.get_str("name").unwrap_or("");
            let uemail = u.get_str("email").unwrap_or("");
            if score_user_query_match(&q_lower, uname, uemail) > 0 {
                seen_ids.insert(uid);
                users.push(u);
            }
        }
    }

    let mut scored_list: Vec<(i32, Value)> = users
        .iter()
        .filter_map(|u| {
            let id = get_id_string(u, "_id").unwrap_or_default();
            if blocked_user_ids.contains(&id) {
                return None;
            }
            let uname = u.get_str("name").unwrap_or("Manageo User");
            let uemail = u.get_str("email").unwrap_or("");
            let online = state.hub.is_user_online(&id);
            let is_teammate = teammate_ids.contains(&id);
            let conn_status = dm_status.get(&id).copied().unwrap_or("none");
            let score = score_user_query_match(&q_lower, uname, uemail);
            Some((
                score,
                json!({
                    "id": id,
                    "name": uname,
                    "email": uemail,
                    "avatarUrl": resolve_user_avatar_url(u),
                    "online": online,
                    "isTeammate": is_teammate,
                    "connectionStatus": conn_status,
                }),
            ))
        })
        .collect();

    scored_list.sort_by(|(sa, a), (sb, b)| {
        let at = a.get("isTeammate").and_then(|v| v.as_bool()).unwrap_or(false);
        let bt = b.get("isTeammate").and_then(|v| v.as_bool()).unwrap_or(false);
        if sa != sb {
            return sb.cmp(sa);
        }
        if at != bt {
            return bt.cmp(&at);
        }
        let ao = a.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
        let bo = b.get("online").and_then(|v| v.as_bool()).unwrap_or(false);
        if ao != bo {
            return bo.cmp(&ao);
        }
        let an = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let bn = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
        an.cmp(bn)
    });

    let list: Vec<Value> = scored_list.into_iter().take(25).map(|(_, v)| v).collect();

    Ok(Json(json!({ "users": list })))
}

fn serialize_comm_settings(raw: Option<&Document>) -> Value {
    let mut obj = Map::new();
    obj.insert(
        "ringtone".into(),
        json!(raw.and_then(|d| d.get_str("ringtone").ok()).unwrap_or("manageo_chime")),
    );
    let vol = raw
        .and_then(|d| d.get_f64("ringtoneVolume").ok())
        .or_else(|| raw.and_then(|d| d.get_i32("ringtoneVolume").ok().map(|v| v as f64)))
        .unwrap_or(0.8);
    obj.insert("ringtoneVolume".into(), json!(vol));
    obj.insert(
        "muteMessageChime".into(),
        json!(raw.and_then(|d| d.get_bool("muteMessageChime").ok()).unwrap_or(false)),
    );
    if let Some(url) = raw.and_then(|d| d.get_str("customRingtoneUrl").ok()).filter(|s| !s.is_empty()) {
        obj.insert("customRingtoneUrl".into(), json!(url));
    }
    if let Some(pid) = raw.and_then(|d| d.get_str("customRingtonePublicId").ok()).filter(|s| !s.is_empty()) {
        obj.insert("customRingtonePublicId".into(), json!(pid));
    }
    if let Some(name) = raw.and_then(|d| d.get_str("customRingtoneName").ok()).filter(|s| !s.is_empty()) {
        obj.insert("customRingtoneName".into(), json!(name));
    }
    Value::Object(obj)
}

async fn get_comm_preferences(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": my_oid })
        .projection(doc! { "preferences.commSettings": 1 })
        .await?;
    let raw_cs = user_doc
        .as_ref()
        .and_then(|u| u.get_document("preferences").ok())
        .and_then(|p| p.get_document("commSettings").ok());

    Ok(Json(json!({ "commSettings": serialize_comm_settings(raw_cs) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCommPrefsBody {
    ringtone: Option<String>,
    ringtone_volume: Option<f64>,
    mute_message_chime: Option<bool>,
}

async fn update_comm_preferences(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UpdateCommPrefsBody>,
) -> AppResult<Json<Value>> {
    if let Some(ref rt) = body.ringtone {
        if !matches!(
            rt.as_str(),
            "manageo_chime"
                | "classic_ring"
                | "crystal_marimba"
                | "soft_piano"
                | "digital_pulse"
                | "custom"
                | "silent"
        ) {
            return Err(AppError::bad_request("Invalid ringtone preset"));
        }
    }
    if let Some(vol) = body.ringtone_volume {
        if !(0.0..=1.0).contains(&vol) {
            return Err(AppError::bad_request(
                "ringtoneVolume must be between 0 and 1",
            ));
        }
    }

    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": my_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let current = user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("commSettings").ok());

    let custom_url = current
        .and_then(|c| c.get_str("customRingtoneUrl").ok())
        .filter(|s| !s.is_empty());
    if body.ringtone.as_deref() == Some("custom") && custom_url.is_none() {
        return Err(AppError::bad_request(
            "Upload a custom ringtone before selecting it",
        ));
    }

    let next_ringtone = body
        .ringtone
        .or_else(|| current.and_then(|c| c.get_str("ringtone").ok().map(|s| s.to_string())))
        .unwrap_or_else(|| "manageo_chime".to_string());
    let next_vol = body.ringtone_volume.unwrap_or_else(|| {
        current
            .and_then(|c| c.get_f64("ringtoneVolume").ok())
            .unwrap_or(0.8)
    });
    let next_mute = body.mute_message_chime.unwrap_or_else(|| {
        current
            .and_then(|c| c.get_bool("muteMessageChime").ok())
            .unwrap_or(false)
    });

    let mut updated_doc = doc! {
        "ringtone": next_ringtone,
        "ringtoneVolume": next_vol,
        "muteMessageChime": next_mute,
    };
    if let Some(u) = custom_url {
        updated_doc.insert("customRingtoneUrl", u);
    }
    if let Some(p) = current.and_then(|c| c.get_str("customRingtonePublicId").ok()).filter(|s| !s.is_empty()) {
        updated_doc.insert("customRingtonePublicId", p);
    }
    if let Some(n) = current.and_then(|c| c.get_str("customRingtoneName").ok()).filter(|s| !s.is_empty()) {
        updated_doc.insert("customRingtoneName", n);
    }

    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": my_oid },
            doc! { "$set": { "preferences.commSettings": &updated_doc } },
        )
        .await?;

    Ok(Json(json!({
        "commSettings": serialize_comm_settings(Some(&updated_doc))
    })))
}

fn sanitize_filename(raw: &str, max_len: usize, default_name: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '(' | ')' | ' ') {
                c
            } else {
                '_'
            }
        })
        .take(max_len)
        .collect();
    if cleaned.trim().is_empty() {
        default_name.to_string()
    } else {
        cleaned
    }
}

async fn extract_multipart_file(
    mut multipart: Multipart,
    default_filename: &str,
) -> AppResult<(Vec<u8>, String, String)> {
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut file_name: Option<String> = None;
    let mut field_filename: Option<String> = None;
    let mut content_type: String = String::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| AppError::bad_request("Invalid multipart form data"))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "file" {
            if let Some(fnm) = field.file_name() {
                file_name = Some(fnm.to_string());
            }
            if let Some(ct) = field.content_type() {
                content_type = ct.to_string();
            }
            let bytes = field
                .bytes()
                .await
                .map_err(|_| AppError::bad_request("Failed to read uploaded file"))?;
            file_bytes = Some(bytes.to_vec());
        } else if name == "filename" {
            if let Ok(txt) = field.text().await {
                field_filename = Some(txt);
            }
        }
    }

    let bytes = file_bytes.ok_or_else(|| AppError::bad_request("File is required"))?;
    let resolved_name = file_name
        .or(field_filename)
        .unwrap_or_else(|| default_filename.to_string());
    Ok((bytes, resolved_name, content_type))
}

async fn upload_chat_file(
    State(state): State<AppState>,
    user: AuthUser,
    multipart: Multipart,
) -> AppResult<impl IntoResponse> {
    let (allowed, retry) = state
        .hub
        .check_rate_limit(&format!("upload:{}", user.id), 30, 60_000);
    if !allowed {
        return Err(AppError::too_many(format!(
            "Too many uploads. Try again in {retry}s."
        )));
    }

    let (bytes, raw_name, mime) = extract_multipart_file(multipart, "attachment").await?;
    if bytes.is_empty() || bytes.len() > MAX_CHAT_UPLOAD_BYTES {
        return Err(AppError::bad_request(
            "File size must be between 1 byte and 15 MB",
        ));
    }

    let safe_filename = sanitize_filename(&raw_name, 140, "attachment");
    let lower_name = safe_filename.to_lowercase();
    let lower_mime = mime.to_lowercase();

    let is_audio_or_video = lower_mime.starts_with("audio/")
        || lower_mime.starts_with("video/")
        || [
            ".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac", ".opus", ".webm", ".mp4", ".mov",
        ]
        .iter()
        .any(|ext| lower_name.ends_with(ext));

    let is_image_or_pdf = lower_mime.starts_with("image/")
        || lower_mime == "application/pdf"
        || [
            ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".bmp", ".avif", ".pdf",
        ]
        .iter()
        .any(|ext| lower_name.ends_with(ext));

    let resource_type = if is_audio_or_video {
        "video"
    } else if is_image_or_pdf {
        "image"
    } else {
        "raw"
    };

    let uploaded = upload_bytes_to_cloudinary(
        &state.http,
        &state.config,
        bytes,
        &safe_filename,
        "manageo/chat",
        resource_type,
        None,
        "authenticated",
    )
    .await?;

    let mut draft_doc = doc! {
        "publicId": &uploaded.public_id,
        "folder": "manageo/chat",
        "resourceType": &uploaded.resource_type,
        "createdAt": now_bson(),
    };
    if let Some(uoid) = parse_oid(&user.id) {
        draft_doc.insert("userId", uoid);
    } else {
        draft_doc.insert("userId", &user.id);
    }
    let _ = state.db.col("assetuploads").insert_one(draft_doc).await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "url": uploaded.url,
            "publicId": uploaded.public_id,
            "resourceType": uploaded.resource_type,
            "originalFilename": safe_filename,
        })),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteUploadQuery {
    public_id: Option<String>,
    resource_type: Option<String>,
}

async fn delete_draft_upload(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<DeleteUploadQuery>,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    let mut public_id = query.public_id.unwrap_or_default().trim().to_string();
    let mut resource_type = query.resource_type.unwrap_or_default().trim().to_string();

    if public_id.is_empty() {
        if let Ok(b) = serde_json::from_slice::<Value>(&body) {
            public_id = b
                .get("publicId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if resource_type.is_empty() {
                resource_type = b
                    .get("resourceType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
            }
        }
    }

    if public_id.is_empty() || !public_id.starts_with("manageo/chat/") {
        return Err(AppError::bad_request("Invalid draft attachment publicId"));
    }

    let user_vals = oid_or_str_values(&user.id);
    let owned_draft = state
        .db
        .col("assetuploads")
        .find_one(doc! {
            "publicId": &public_id,
            "userId": { "$in": &user_vals },
        })
        .projection(doc! { "_id": 1 })
        .await?
        .is_some();
    if !owned_draft {
        return Err(AppError::forbidden(
            "Forbidden: You do not own this draft upload.",
        ));
    }

    let persisted = state
        .db
        .col("chatmessages")
        .find_one(doc! { "attachments.publicId": &public_id })
        .projection(doc! { "_id": 1 })
        .await?;
    let persisted_theme = state
        .db
        .col("chatconversations")
        .find_one(doc! { "theme.bgImagePublicId": &public_id })
        .projection(doc! { "_id": 1 })
        .await?;
    if persisted.is_some() || persisted_theme.is_some() {
        return Err(AppError::forbidden(
            "Attachment belongs to an active message or theme; remove it there instead.",
        ));
    }

    let rt_opt = if resource_type.is_empty() {
        None
    } else {
        Some(resource_type.as_str())
    };
    let _ = destroy_cloudinary_asset(&state.http, &state.config, &public_id, rt_opt).await;
    let _ = state
        .db
        .col("assetuploads")
        .delete_many(doc! { "publicId": &public_id })
        .await;

    Ok(Json(json!({ "deleted": true, "publicId": public_id })))
}

fn validate_ringtone_file(name: &str, mime: &str, size: usize) -> Result<(), &'static str> {
    if size == 0 {
        return Err("Ringtone file is empty");
    }
    if size > MAX_RINGTONE_BYTES {
        return Err("Custom ringtone must be 3 MB or smaller");
    }
    let clean_mime = mime.split(';').next().unwrap_or("").trim().to_lowercase();
    let allowed_mimes = [
        "audio/mpeg",
        "audio/mp3",
        "audio/wav",
        "audio/x-wav",
        "audio/wave",
        "audio/ogg",
        "audio/mp4",
        "audio/x-m4a",
        "audio/m4a",
        "audio/webm",
        "audio/aac",
        "audio/opus",
        "video/webm",
    ];
    let lower_name = name.trim().to_lowercase();
    let mime_ok = !clean_mime.is_empty() && allowed_mimes.contains(&clean_mime.as_str());
    let ext_ok = [".mp3", ".wav", ".ogg", ".m4a", ".webm", ".aac", ".opus"]
        .iter()
        .any(|ext| lower_name.ends_with(ext));
    if !mime_ok && !ext_ok {
        return Err("Please upload an audio file (MP3, WAV, OGG, M4A, AAC, or WEBM)");
    }
    if !clean_mime.is_empty() && !clean_mime.starts_with("audio/") && clean_mime != "video/webm" {
        return Err("Only audio files are allowed for custom ringtones");
    }
    Ok(())
}

async fn upload_ringtone(
    State(state): State<AppState>,
    user: AuthUser,
    multipart: Multipart,
) -> AppResult<impl IntoResponse> {
    let (allowed, retry) = state
        .hub
        .check_rate_limit(&format!("ringtone:{}", user.id), 10, 60_000);
    if !allowed {
        return Err(AppError::too_many(format!(
            "Too many uploads. Try again in {retry}s."
        )));
    }

    let (bytes, raw_name, mime) = extract_multipart_file(multipart, "custom-ringtone.mp3").await?;
    if let Err(msg) = validate_ringtone_file(&raw_name, &mime, bytes.len()) {
        return Err(AppError::bad_request(msg));
    }

    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": my_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let safe_name = sanitize_filename(&raw_name, 100, "custom-ringtone");
    let uploaded = upload_bytes_to_cloudinary(
        &state.http,
        &state.config,
        bytes,
        &safe_name,
        "manageo/ringtones",
        "video",
        None,
        "authenticated",
    )
    .await?;

    let current = user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("commSettings").ok());

    if let Some(old_pid) = current
        .and_then(|c| c.get_str("customRingtonePublicId").ok())
        .filter(|s| !s.is_empty() && *s != uploaded.public_id)
    {
        let _ = destroy_cloudinary_asset(&state.http, &state.config, old_pid, Some("video")).await;
    }

    let encoded_path = uploaded
        .public_id
        .split('/')
        .map(|seg| urlencoding::encode(seg).into_owned())
        .collect::<Vec<_>>()
        .join("/");
    let proxy_url = format!("/api/assets/{encoded_path}?resourceType=video");

    let ringtone_vol = current
        .and_then(|c| c.get_f64("ringtoneVolume").ok())
        .unwrap_or(0.8);
    let mute_chime = current
        .and_then(|c| c.get_bool("muteMessageChime").ok())
        .unwrap_or(false);

    let updated = doc! {
        "ringtone": "custom",
        "ringtoneVolume": ringtone_vol,
        "muteMessageChime": mute_chime,
        "customRingtoneUrl": &proxy_url,
        "customRingtonePublicId": &uploaded.public_id,
        "customRingtoneName": &safe_name,
    };

    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": my_oid },
            doc! { "$set": { "preferences.commSettings": &updated } },
        )
        .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "commSettings": serialize_comm_settings(Some(&updated)) })),
    ))
}

async fn delete_ringtone(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let my_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": my_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let current = user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_document("commSettings").ok());

    if let Some(pid) = current
        .and_then(|c| c.get_str("customRingtonePublicId").ok())
        .filter(|s| !s.is_empty())
    {
        let _ = destroy_cloudinary_asset(&state.http, &state.config, pid, Some("video")).await;
    }

    let prev_ringtone = current
        .and_then(|c| c.get_str("ringtone").ok())
        .filter(|s| !s.is_empty() && *s != "custom")
        .unwrap_or("manageo_chime");
    let ringtone_vol = current
        .and_then(|c| c.get_f64("ringtoneVolume").ok())
        .unwrap_or(0.8);
    let mute_chime = current
        .and_then(|c| c.get_bool("muteMessageChime").ok())
        .unwrap_or(false);

    let updated = doc! {
        "ringtone": prev_ringtone,
        "ringtoneVolume": ringtone_vol,
        "muteMessageChime": mute_chime,
    };

    state
        .db
        .col("users")
        .update_one(
            doc! { "_id": my_oid },
            doc! { "$set": { "preferences.commSettings": &updated } },
        )
        .await?;

    Ok(Json(json!({
        "commSettings": serialize_comm_settings(Some(&updated))
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_user_search_ranks_exact_prefix_multitoken_and_typos() {
        let exact = score_user_query_match("arafat", "Arafat", "user@example.com");
        let prefix = score_user_query_match("araf", "Arafat Rahman", "user@example.com");
        let multi = score_user_query_match("rahman arafat", "Arafat Rahman", "user@example.com");
        let typo = score_user_query_match("arfat", "Arafat Rahman", "user@example.com");
        let miss = score_user_query_match("zzzzqq", "Arafat Rahman", "user@example.com");

        assert_eq!(exact, 100);
        assert_eq!(prefix, 85);
        assert_eq!(multi, 55);
        assert!(typo > 0 && typo < prefix);
        assert_eq!(miss, 0);
    }

    #[test]
    fn theme_gradient_validator_accepts_safe_gradients_and_rejects_injection() {
        assert!(is_valid_theme_bg_gradient("#0f172a"));
        assert!(is_valid_theme_bg_gradient("#0f172a28"));
        assert!(is_valid_theme_bg_gradient(
            "linear-gradient(160deg, rgba(14,165,233,0.14) 0%, rgba(30,58,138,0.08) 100%)"
        ));
        assert!(is_valid_theme_bg_gradient(
            "linear-gradient(160deg, #0f172a28 0%, #2563eb18 100%)"
        ));
        assert!(!is_valid_theme_bg_gradient("url(https://evil.com/x.png)"));
        assert!(!is_valid_theme_bg_gradient("linear-gradient(red, blue); color: red"));
        assert!(!is_valid_theme_bg_gradient("javascript:alert(1)"));
    }
}

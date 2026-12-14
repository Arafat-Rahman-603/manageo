use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use chrono::Utc;
use dashmap::DashMap;
use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc::{self, UnboundedSender};
use uuid::Uuid;

use crate::bson_helpers::now_bson;
use crate::db::Db;

pub const MAX_TABS_PER_USER: usize = 8;
pub const MAX_MESH_PARTICIPANTS: usize = 8;
pub const PRESENCE_TTL_MS: i64 = 180_000;
pub const RING_TIMEOUT_MS: i64 = 45_000;
pub const EMPTY_ROOM_TTL_MS: i64 = 15_000;

#[derive(Debug, Clone)]
pub struct SseMessage {
    pub event: String,
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct SseClientEntry {
    pub id: String,
    pub tx: UnboundedSender<SseMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallParticipant {
    pub user_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    pub joined_at: i64,
    #[serde(default = "default_true")]
    pub audio_enabled: bool,
    #[serde(default)]
    pub video_enabled: bool,
    #[serde(default)]
    pub screen_sharing: bool,
    #[serde(default)]
    pub hand_raised: bool,
}

impl CallParticipant {
    pub fn to_dto(&self) -> Value {
        json!({
            "userId": self.user_id,
            "name": self.name,
            "avatarUrl": self.avatar_url,
            "joinedAt": self.joined_at,
            "media": {
                "audioEnabled": self.audio_enabled,
                "videoEnabled": self.video_enabled,
                "screenSharing": self.screen_sharing,
                "handRaised": self.hand_raised,
            },
            "audioEnabled": self.audio_enabled,
            "videoEnabled": self.video_enabled,
            "screenSharing": self.screen_sharing,
            "handRaised": self.hand_raised,
        })
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallPeerSummary {
    pub user_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CallRoom {
    pub call_id: String,
    pub room_code: String,
    pub conversation_id: Option<String>,
    pub workspace_id: Option<String>,
    pub title: String,
    pub call_category: String,
    pub agenda: Option<String>,
    pub mode: String,
    pub is_group: bool,
    pub host_id: String,
    pub host_name: String,
    pub status: String,
    pub is_locked: bool,
    pub started_at: i64,
    pub answered_at: Option<i64>,
    pub connected_at: Option<i64>,
    pub last_activity_at: i64,
    pub empty_since: Option<i64>,
    pub invited_user_ids: Vec<String>,
    pub invited_peers: Vec<CallPeerSummary>,
    pub participants: HashMap<String, CallParticipant>,
}

pub struct RateLimitEntry {
    pub count: u32,
    pub window_start: Instant,
}

pub struct RealtimeHub {
    pub sse_clients: DashMap<String, Vec<SseClientEntry>>,
    pub presence: DashMap<String, i64>,
    pub active_calls: DashMap<String, CallRoom>,
    pub room_code_index: DashMap<String, String>,
    pub rate_limits: DashMap<String, RateLimitEntry>,
}

impl RealtimeHub {
    pub fn new() -> Self {
        Self {
            sse_clients: DashMap::new(),
            presence: DashMap::new(),
            active_calls: DashMap::new(),
            room_code_index: DashMap::new(),
            rate_limits: DashMap::new(),
        }
    }

    pub fn check_rate_limit(&self, key: &str, max_requests: u32, window_ms: u64) -> (bool, u64) {
        let now = Instant::now();
        let window = Duration::from_millis(window_ms);
        let mut entry = self.rate_limits.entry(key.to_string()).or_insert_with(|| RateLimitEntry {
            count: 0,
            window_start: now,
        });

        if now.duration_since(entry.window_start) >= window {
            entry.count = 0;
            entry.window_start = now;
        }

        if entry.count >= max_requests {
            let elapsed = now.duration_since(entry.window_start);
            let retry = window.saturating_sub(elapsed).as_secs().max(1);
            return (false, retry);
        }

        entry.count += 1;
        (true, 0)
    }

    pub fn register_sse(&self, user_id: &str) -> (String, mpsc::UnboundedReceiver<SseMessage>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let client_id = Uuid::new_v4().to_string();

        let _ = tx.send(SseMessage {
            event: "connected".to_string(),
            data: json!({
                "connected": true,
                "timestamp": Utc::now().timestamp_millis()
            })
            .to_string(),
        });

        let mut list = self.sse_clients.entry(user_id.to_string()).or_default();
        while list.len() >= MAX_TABS_PER_USER {
            list.remove(0);
        }
        list.push(SseClientEntry {
            id: client_id.clone(),
            tx,
        });
        drop(list);

        self.touch_presence(user_id);
        (client_id, rx)
    }

    pub fn unregister_sse(&self, user_id: &str, client_id: &str) {
        if let Some(mut list) = self.sse_clients.get_mut(user_id) {
            list.retain(|entry| entry.id != client_id);
            if list.is_empty() {
                drop(list);
                self.sse_clients.remove(user_id);
                self.mark_offline(user_id);
            }
        }
    }

    pub fn is_sse_connected(&self, user_id: &str) -> bool {
        self.sse_clients
            .get(user_id)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    }

    pub fn send_sse_event(&self, user_id: &str, event_name: &str, payload: Value) {
        let msg = SseMessage {
            event: event_name.to_string(),
            data: payload.to_string(),
        };
        if let Some(mut list) = self.sse_clients.get_mut(user_id) {
            list.retain(|entry| entry.tx.send(msg.clone()).is_ok());
            if list.is_empty() {
                drop(list);
                self.sse_clients.remove(user_id);
            }
        }
    }

    pub fn notify_user(&self, user_id: &str, mut payload: Value) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "timestamp".to_string(),
                json!(Utc::now().timestamp_millis()),
            );
        }
        self.send_sse_event(user_id, "notification", payload);
    }

    pub fn publish_comm(&self, user_id: &str, payload: Value) {
        self.send_sse_event(user_id, "comm", payload);
    }

    pub fn publish_comm_to_many(
        &self,
        user_ids: &[String],
        payload: Value,
        exclude_user_id: Option<&str>,
    ) {
        let mut seen = HashSet::new();
        for uid in user_ids {
            if let Some(excl) = exclude_user_id {
                if uid == excl {
                    continue;
                }
            }
            if seen.insert(uid.clone()) {
                self.publish_comm(uid, payload.clone());
            }
        }
    }

    pub fn touch_presence(&self, user_id: &str) {
        self.presence
            .insert(user_id.to_string(), Utc::now().timestamp_millis());
    }

    pub fn mark_offline(&self, user_id: &str) {
        if !self.is_sse_connected(user_id) {
            self.presence.remove(user_id);
        }
    }

    pub fn is_user_online(&self, user_id: &str) -> bool {
        if self.is_sse_connected(user_id) {
            return true;
        }
        if let Some(last_seen) = self.presence.get(user_id) {
            let now = Utc::now().timestamp_millis();
            if now - *last_seen <= PRESENCE_TTL_MS {
                return true;
            }
            drop(last_seen);
            self.presence.remove(user_id);
        }
        false
    }

    pub fn to_public_call(&self, room: &CallRoom) -> Value {
        let invited_online: Vec<String> = room
            .invited_user_ids
            .iter()
            .filter(|uid| uid.as_str() != room.host_id && self.is_user_online(uid))
            .cloned()
            .collect();
        let callee_online = !invited_online.is_empty();
        let participants: Vec<Value> = room
            .participants
            .values()
            .map(|p| p.to_dto())
            .collect();
        json!({
            "callId": room.call_id,
            "roomCode": room.room_code,
            "conversationId": room.conversation_id,
            "workspaceId": room.workspace_id,
            "title": room.title,
            "callCategory": room.call_category,
            "agenda": room.agenda,
            "mode": room.mode,
            "isGroup": room.is_group,
            "hostId": room.host_id,
            "hostName": room.host_name,
            "status": room.status,
            "isLocked": room.is_locked,
            "startedAt": room.started_at,
            "answeredAt": room.answered_at,
            "connectedAt": room.connected_at,
            "invitedOnlineUserIds": invited_online,
            "calleeOnline": callee_online,
            "participants": participants,
            "invitedUserIds": room.invited_user_ids,
            "invitedPeers": room.invited_peers,
        })
    }

    pub async fn gc_stale_calls(&self, db: &Db) {
        let now_dt = now_bson();
        let _ = db
            .col("chatmessages")
            .delete_many(doc! {
                "expiresAt": { "$lte": now_dt, "$ne": Bson::Null }
            })
            .await;

        let now = Utc::now().timestamp_millis();
        let mut to_close: Vec<(String, String)> = Vec::new();
        for entry in self.active_calls.iter() {
            let room = entry.value();
            if room.status == "ringing" && now - room.started_at > RING_TIMEOUT_MS {
                to_close.push((room.call_id.clone(), "missed".to_string()));
            } else if let Some(empty_since) = room.empty_since {
                if now - empty_since > EMPTY_ROOM_TTL_MS {
                    let end_status = if room.connected_at.is_some() {
                        "ended"
                    } else {
                        "missed"
                    };
                    to_close.push((room.call_id.clone(), end_status.to_string()));
                }
            }
        }

        for (call_id, reason_status) in to_close {
            if let Some((_, mut room)) = self.active_calls.remove(&call_id) {
                self.room_code_index.remove(&room.room_code);
                room.status = "ended".to_string();
                let duration_seconds = if let Some(conn_at) = room.connected_at {
                    ((now - conn_at) / 1000).max(0)
                } else {
                    0
                };

                let mut recipients: Vec<String> = room.invited_user_ids.clone();
                recipients.push(room.host_id.clone());
                for pid in room.participants.keys() {
                    recipients.push(pid.clone());
                }

                self.publish_comm_to_many(
                    &recipients,
                    json!({
                        "type": "call:ended",
                        "callId": call_id,
                        "roomCode": room.room_code,
                        "status": reason_status,
                        "durationSeconds": duration_seconds,
                    }),
                    None,
                );

                let calls_col = db.col("callsessions");
                let status_val = reason_status.clone();
                let update_doc = doc! {
                    "$set": {
                        "status": &status_val,
                        "endedAt": now_bson(),
                        "durationSeconds": duration_seconds,
                    }
                };
                if let Ok(oid) = mongodb::bson::oid::ObjectId::parse_str(&call_id) {
                    let _ = calls_col.update_one(doc! { "_id": oid }, update_doc).await;
                }
                let _ = db
                    .col("chatmessages")
                    .update_many(
                        doc! { "callMetadata.callId": &call_id },
                        doc! {
                            "$set": {
                                "callMetadata.status": Bson::String(status_val),
                                "callMetadata.durationSeconds": Bson::Int64(duration_seconds),
                            }
                        },
                    )
                    .await;

                if reason_status == "missed" {
                    let link = if let Some(cid) = room.conversation_id.as_deref() {
                        format!("/dashboard/messages?chat={}", urlencoding::encode(cid))
                    } else {
                        "/dashboard/messages".to_string()
                    };
                    let title = format!("Missed {} call", room.mode);
                    let body = format!("You missed a {} call from {}", room.mode, room.host_name);
                    let now_dt = now_bson();
                    for uid in &room.invited_user_ids {
                        if uid == &room.host_id {
                            continue;
                        }
                        if let Ok(uoid) = ObjectId::parse_str(uid) {
                            let nid = ObjectId::new();
                            let _ = db
                                .col("notifications")
                                .insert_one(doc! {
                                    "_id": nid,
                                    "userId": uoid,
                                    "type": "MISSED_CALL",
                                    "title": &title,
                                    "message": &body,
                                    "link": &link,
                                    "metadata": { "priority": "high" },
                                    "read": false,
                                    "createdAt": now_dt,
                                    "updatedAt": now_dt,
                                })
                                .await;
                            self.notify_user(
                                uid,
                                json!({
                                    "type": "MISSED_CALL",
                                    "notificationId": nid.to_hex(),
                                    "title": &title,
                                    "message": &body,
                                    "link": &link,
                                }),
                            );
                        }
                    }
                }
            }
        }
    }
}

pub fn generate_room_code() -> String {
    let hex = crate::crypto::generate_random_hex(4);
    format!("mgo-{}-{}", &hex[0..4], &hex[4..8])
}

pub fn get_default_avatar(seed: &str) -> String {
    let presets = ["aurora", "ember", "forest", "violet", "ocean", "sunset"];
    let hash: usize = seed.bytes().fold(0usize, |acc, b| acc.wrapping_add(b as usize));
    format!("preset:{}", presets[hash % presets.len()])
}

pub fn resolve_user_avatar_url(doc: &Document) -> String {
    let pub_id = doc.get_str("avatarPublicId").unwrap_or("").trim();
    if !pub_id.is_empty() {
        return format!("/api/assets/{}", urlencoding::encode(pub_id).replace("%2F", "/"));
    }
    let custom_url = doc.get_str("avatarUrl").unwrap_or("").trim();
    if !custom_url.is_empty() {
        return custom_url.to_string();
    }
    let oauth_img = doc.get_str("image").unwrap_or("").trim();
    if !oauth_img.is_empty() {
        return oauth_img.to_string();
    }
    let seed = crate::bson_helpers::get_id_string(doc, "_id").unwrap_or_default();
    get_default_avatar(&seed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::{doc, oid::ObjectId};

    #[test]
    fn resolve_user_avatar_url_prioritizes_proxy_public_id_over_raw_url() {
        let oid = ObjectId::new();
        let with_public_id = doc! {
            "_id": oid,
            "avatarPublicId": "manageo/avatars/pic_1",
            "avatarUrl": "https://res.cloudinary.com/demo/image/authenticated/s--bad--/manageo/avatars/pic_1.png",
            "image": "https://lh3.googleusercontent.com/oauth.png"
        };
        assert_eq!(
            resolve_user_avatar_url(&with_public_id),
            "/api/assets/manageo/avatars/pic_1"
        );

        let with_custom = doc! {
            "_id": oid,
            "avatarUrl": "https://cdn.example.com/me.png",
            "image": "https://lh3.googleusercontent.com/oauth.png"
        };
        assert_eq!(
            resolve_user_avatar_url(&with_custom),
            "https://cdn.example.com/me.png"
        );

        let with_oauth = doc! {
            "_id": oid,
            "image": "https://lh3.googleusercontent.com/oauth.png"
        };
        assert_eq!(
            resolve_user_avatar_url(&with_oauth),
            "https://lh3.googleusercontent.com/oauth.png"
        );

        let fallback = doc! { "_id": oid };
        assert!(resolve_user_avatar_url(&fallback).starts_with("preset:"));
    }

    #[test]
    fn to_public_call_includes_nested_participant_media_state() {
        let hub = RealtimeHub::new();
        let mut participants = HashMap::new();
        participants.insert(
            "u1".to_string(),
            CallParticipant {
                user_id: "u1".to_string(),
                name: "Alice".to_string(),
                avatar_url: Some("preset:aurora".to_string()),
                joined_at: 1000,
                audio_enabled: true,
                video_enabled: false,
                screen_sharing: false,
                hand_raised: false,
            },
        );
        let room = CallRoom {
            call_id: "call_1".to_string(),
            room_code: "mgo-1234-5678".to_string(),
            conversation_id: Some("conv_1".to_string()),
            workspace_id: None,
            title: "Direct Call".to_string(),
            call_category: "direct".to_string(),
            agenda: None,
            mode: "audio".to_string(),
            is_group: false,
            host_id: "u1".to_string(),
            host_name: "Alice".to_string(),
            status: "active".to_string(),
            is_locked: false,
            started_at: 1000,
            answered_at: Some(1100),
            connected_at: None,
            last_activity_at: 1100,
            empty_since: None,
            invited_user_ids: vec!["u1".to_string(), "u2".to_string()],
            invited_peers: vec![],
            participants,
        };
        let dto = hub.to_public_call(&room);
        let arr = dto["participants"].as_array().expect("participants array");
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["media"]["audioEnabled"], true);
        assert_eq!(arr[0]["media"]["videoEnabled"], false);
        assert_eq!(arr[0]["media"]["screenSharing"], false);
        assert_eq!(arr[0]["media"]["handRaised"], false);
    }
}

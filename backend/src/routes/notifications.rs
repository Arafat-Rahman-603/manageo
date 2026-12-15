use std::collections::HashMap;
use std::convert::Infallible;
use std::str::FromStr;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use async_stream::stream;
use axum::extract::{Query, State};
use axum::http::header::{CACHE_CONTROL, HeaderName};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::sse::{Event, Sse};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, NaiveDate, NaiveTime, Offset,
    TimeZone, Timelike, Utc,
};
use chrono_tz::Tz;
use futures::stream::Stream;
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tokio::time::{interval, MissedTickBehavior};

use crate::auth::{verify_cron_header, AuthUser};
use crate::bson_helpers::{
    bson_to_json, doc_to_json, get_id_string, now_bson, oid_or_str_doc, parse_oid,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::fcm::{send_fcm_push_to_tokens, PushTarget};
use crate::services::realtime_hub::RealtimeHub;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/notifications/sse", get(notifications_sse))
        .route(
            "/api/notifications",
            get(list_notifications)
                .post(sync_fcm_notification)
                .patch(update_notifications)
                .delete(delete_notifications),
        )
        .route(
            "/api/notifications/preferences",
            get(get_preferences)
                .patch(update_preferences)
                .put(update_preferences),
        )
        .route("/api/notifications/sync-subscription", post(sync_subscription))
        .route(
            "/api/notifications/cron",
            get(run_notifications_cron).post(run_notifications_cron),
        )
        .route(
            "/api/cron/morning-summary",
            get(run_morning_summary_cron).post(run_morning_summary_cron),
        )
        .route("/api/notifications/health", get(notifications_health))
        .route("/api/notifications/debug", get(notifications_debug))
        .route("/api/notifications/test", post(send_test_notification))
}

struct SseCleanupGuard {
    hub: Arc<RealtimeHub>,
    user_id: String,
    client_id: String,
}

impl Drop for SseCleanupGuard {
    fn drop(&mut self) {
        self.hub.unregister_sse(&self.user_id, &self.client_id);
        if !self.hub.is_sse_connected(&self.user_id) {
            self.hub.mark_offline(&self.user_id);
            let connected_ids: Vec<String> = self
                .hub
                .sse_clients
                .iter()
                .map(|entry| entry.key().clone())
                .collect();
            self.hub.publish_comm_to_many(
                &connected_ids,
                json!({
                    "type": "presence:update",
                    "userId": self.user_id,
                    "online": false,
                }),
                Some(&self.user_id),
            );
        }
    }
}

async fn notifications_sse(State(state): State<AppState>, user: AuthUser) -> impl IntoResponse {
    let user_id = user.id.clone();
    let was_online = state.hub.is_sse_connected(&user_id);
    let (client_id, mut rx) = state.hub.register_sse(&user_id);
    state.hub.touch_presence(&user_id);

    if !was_online {
        let connected_ids: Vec<String> = state
            .hub
            .sse_clients
            .iter()
            .map(|entry| entry.key().clone())
            .collect();
        state.hub.publish_comm_to_many(
            &connected_ids,
            json!({
                "type": "presence:update",
                "userId": user_id,
                "online": true,
            }),
            Some(&user_id),
        );
    }

    // Deliver any currently ringing call invites immediately upon connecting
    let ringing_calls: Vec<Value> = state
        .hub
        .active_calls
        .iter()
        .filter_map(|entry| {
            let room = entry.value();
            if room.status == "ringing"
                && room.host_id != user_id
                && room.invited_user_ids.iter().any(|id| id == &user_id)
                && !room.participants.contains_key(&user_id)
            {
                Some(state.hub.to_public_call(room))
            } else {
                None
            }
        })
        .collect();

    for call in ringing_calls {
        state.hub.publish_comm(
            &user_id,
            json!({
                "type": "call:incoming",
                "call": call,
            }),
        );
    }

    let hub = state.hub.clone();
    let guard = SseCleanupGuard {
        hub: hub.clone(),
        user_id: user_id.clone(),
        client_id,
    };

    let sse_stream: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        Box::pin(stream! {
            let _guard = guard;
            let mut ticker = interval(Duration::from_secs(25));
            ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
            // Consume the immediate first tick so first ping happens after 25s
            ticker.tick().await;

            loop {
                tokio::select! {
                    maybe_msg = rx.recv() => {
                        match maybe_msg {
                            Some(msg) => {
                                yield Ok(Event::default().event(msg.event).data(msg.data));
                            }
                            None => break,
                        }
                    }
                    _ = ticker.tick() => {
                        hub.touch_presence(&user_id);
                        yield Ok(Event::default().event("ping").data("{}"));
                    }
                }
            }
        });

    let mut resp = Sse::new(sse_stream).into_response();
    let headers = resp.headers_mut();
    headers.insert(
        CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    headers.insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    resp
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_push_to_users(
    http: &reqwest::Client,
    config: &crate::config::Config,
    db: &Db,
    user_ids: &[String],
    title: &str,
    body_text: &str,
    url: Option<&str>,
    notif_type: Option<&str>,
    entity_id: Option<&str>,
    collapse_id: Option<&str>,
    metadata: Option<Value>,
) -> (usize, usize) {
    if user_ids.is_empty() {
        return (0, 0);
    }

    let mut id_values: Vec<Bson> = Vec::new();
    for uid in user_ids {
        if let Some(oid) = parse_oid(uid) {
            id_values.push(Bson::ObjectId(oid));
        }
        id_values.push(Bson::String(uid.clone()));
    }

    let Ok(cursor) = db
        .col("pushregistrations")
        .find(doc! {
            "userId": { "$in": id_values },
            "isActive": true,
        })
        .await
    else {
        return (0, 0);
    };

    let regs: Vec<Document> = cursor.try_collect().await.unwrap_or_default();
    let targets: Vec<PushTarget> = regs
        .iter()
        .filter_map(|d| {
            let tok = d.get_str("fcmToken").ok()?.to_string();
            if tok.is_empty() {
                return None;
            }
            let is_android_native = d.get_str("platform").ok() == Some("android_native");
            Some(PushTarget {
                token: tok,
                is_android_native,
            })
        })
        .collect();

    if targets.is_empty() {
        return (0, 0);
    }

    let final_url = url.map(|u| {
        if u.starts_with('/') {
            format!("{}{}", config.app_url, u)
        } else {
            u.to_string()
        }
    });

    let mut data_map = Map::new();
    data_map.insert("title".to_string(), Value::String(title.to_string()));
    data_map.insert("body".to_string(), Value::String(body_text.to_string()));
    data_map.insert(
        "type".to_string(),
        Value::String(notif_type.unwrap_or("").to_string()),
    );
    data_map.insert(
        "entityId".to_string(),
        Value::String(entity_id.unwrap_or("").to_string()),
    );
    data_map.insert(
        "notificationId".to_string(),
        Value::String(collapse_id.unwrap_or("").to_string()),
    );
    if let Some(meta) = metadata {
        if let Some(obj) = meta.as_object() {
            for (k, v) in obj {
                data_map.insert(k.clone(), v.clone());
            }
        }
    }

    let (sent, failed, invalid_tokens) = send_fcm_push_to_tokens(
        http,
        config,
        &targets,
        title,
        body_text,
        final_url.as_deref(),
        Value::Object(data_map),
    )
    .await;

    if !invalid_tokens.is_empty() {
        let _ = db
            .col("pushregistrations")
            .update_many(
                doc! { "fcmToken": { "$in": invalid_tokens } },
                doc! { "$set": { "isActive": false, "updatedAt": now_bson() } },
            )
            .await;
    }

    (sent, failed)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FcmSyncPayload {
    title: String,
    body: String,
    #[serde(rename = "type")]
    notif_type: Option<String>,
    entity_id: Option<String>,
    notification_id: Option<String>,
    url: Option<String>,
}

async fn sync_fcm_notification(
    State(state): State<AppState>,
    user: AuthUser,
    Json(payload): Json<FcmSyncPayload>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let notif_col = state.db.col("notifications");

    if let Some(ref nid) = payload.notification_id {
        if !nid.trim().is_empty() {
            let mut or_clauses = vec![
                doc! { "metadata.notificationId": nid },
                doc! { "metadata.reminderId": nid },
            ];
            if let Some(obj_id) = parse_oid(nid) {
                or_clauses.push(doc! { "_id": obj_id });
            }
            if let Some(existing) = notif_col
                .find_one(doc! {
                    "userId": user_oid,
                    "$or": or_clauses,
                })
                .await?
            {
                let id_str = get_id_string(&existing, "_id").unwrap_or_default();
                return Ok(Json(json!({
                    "success": true,
                    "exists": true,
                    "id": id_str,
                })));
            }
        }
    }

    let raw_type = payload
        .notif_type
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_uppercase();

    let notification_type = match raw_type.as_str() {
        "TASK_REMINDER"
        | "ROUTINE_REMINDER"
        | "BUDGET_ALERT"
        | "INVESTMENT_REMINDER"
        | "DAILY_SUMMARY"
        | "MORNING_SUMMARY"
        | "SYSTEM"
        | "CUSTOM_REMINDER"
        | "EVENT_REMINDER"
        | "HABIT_REMINDER"
        | "GOAL_REMINDER"
        | "SUBSCRIPTION_REMINDER"
        | "DOCUMENT_REMINDER" => raw_type.as_str(),
        _ => "SYSTEM",
    };

    let mapped_entity_type = match raw_type.as_str() {
        "TASK" | "TASK_REMINDER" => Some("TASK"),
        "ROUTINE" | "ROUTINE_REMINDER" => Some("ROUTINE"),
        "BUDGET" | "BUDGET_ALERT" => Some("BUDGET"),
        "INVESTMENT" | "INVESTMENT_REMINDER" => Some("INVESTMENT"),
        "FINANCIAL_REMINDER" => Some("FINANCIAL_REMINDER"),
        "CUSTOMRECORD" | "CUSTOM_REMINDER" => Some("CUSTOMRECORD"),
        "EVENT" | "EVENT_REMINDER" => Some("EVENT"),
        "HABIT" | "HABIT_REMINDER" => Some("HABIT"),
        "GOAL" | "GOAL_REMINDER" => Some("GOAL"),
        "SUBSCRIPTION" | "SUBSCRIPTION_REMINDER" => Some("SUBSCRIPTION"),
        "DOCUMENT" | "DOCUMENT_REMINDER" => Some("DOCUMENT"),
        "SYSTEM" => Some("SYSTEM"),
        _ => None,
    };

    let now = now_bson();
    let new_oid = ObjectId::new();
    let mut doc_to_insert = doc! {
        "_id": new_oid,
        "userId": user_oid,
        "type": notification_type,
        "title": payload.title,
        "body": payload.body,
        "status": "SENT",
        "sentAt": now,
        "deliveredAt": now,
        "metadata": {
            "notificationId": payload.notification_id.as_deref().map(Bson::from).unwrap_or(Bson::Null),
            "source": "FCM",
        },
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(u) = payload.url {
        doc_to_insert.insert("url", u);
    }
    if let Some(et) = mapped_entity_type {
        doc_to_insert.insert("entityType", et);
    }
    if let Some(eid) = payload.entity_id {
        doc_to_insert.insert("entityId", eid);
    }

    notif_col.insert_one(doc_to_insert).await?;
    let id_str = new_oid.to_hex();
    state.hub.notify_user(
        &user.id,
        json!({
            "type": "NOTIFICATION_CREATED",
            "notificationId": id_str,
        }),
    );

    Ok(Json(json!({ "success": true, "id": id_str })))
}

async fn list_notifications(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_filter = oid_or_str_doc("userId", &user.id);
    let cursor = state
        .db
        .col("notifications")
        .find(user_filter)
        .sort(doc! { "createdAt": -1 })
        .limit(50)
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;

    let notifications: Vec<Value> = docs
        .iter()
        .map(|n| {
            let id = get_id_string(n, "_id").unwrap_or_default();
            let raw_type = n.get_str("type").unwrap_or("SYSTEM").to_lowercase();
            let priority = n
                .get_document("metadata")
                .ok()
                .and_then(|m| m.get_str("priority").ok())
                .unwrap_or("medium")
                .to_string();
            let title = n.get_str("title").unwrap_or("").to_string();
            let message = n
                .get_str("body")
                .ok()
                .or_else(|| n.get_str("message").ok())
                .unwrap_or("")
                .to_string();
            let link = n
                .get_str("url")
                .ok()
                .or_else(|| n.get_str("link").ok())
                .map(|s| Value::String(s.to_string()))
                .unwrap_or(Value::Null);
            let date = n
                .get("createdAt")
                .map(bson_to_json)
                .unwrap_or(Value::Null);
            let read = matches!(n.get("readAt"), Some(Bson::DateTime(_)));

            json!({
                "id": id,
                "type": raw_type,
                "priority": priority,
                "title": title,
                "message": message,
                "link": link,
                "date": date,
                "read": read,
            })
        })
        .collect();

    let user_oid = parse_oid(&user.id);
    let user_tz = if let Some(oid) = user_oid {
        state
            .db
            .col("users")
            .find_one(doc! { "_id": oid })
            .projection(doc! { "preferences.timezone": 1 })
            .await?
            .and_then(|u| {
                u.get_document("preferences")
                    .ok()
                    .and_then(|p| p.get_str("timezone").ok())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| "UTC".to_string())
    } else {
        "UTC".to_string()
    };

    Ok(Json(json!({
        "notifications": notifications,
        "timezone": user_tz,
    })))
}

#[derive(Deserialize)]
struct UpdateNotificationBody {
    action: Option<String>,
    id: Option<String>,
    read: Option<bool>,
}

async fn update_notifications(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UpdateNotificationBody>,
) -> AppResult<Json<Value>> {
    let notif_col = state.db.col("notifications");
    let user_filter = oid_or_str_doc("userId", &user.id);

    if body.action.as_deref() == Some("markAllRead") {
        let mut filter = user_filter;
        filter.insert(
            "$or",
            vec![doc! { "readAt": { "$exists": false } }, doc! { "readAt": Bson::Null }],
        );
        notif_col
            .update_many(filter, doc! { "$set": { "readAt": now_bson() } })
            .await?;
        state.hub.notify_user(
            &user.id,
            json!({ "type": "NOTIFICATIONS_READ", "all": true }),
        );
        return Ok(Json(json!({ "success": true })));
    }

    let id = body
        .id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::bad_request("Missing ID"))?;
    let notif_oid = parse_oid(id).ok_or_else(|| AppError::bad_request("Invalid ID"))?;
    let read = body.read.unwrap_or(true);

    let mut filter = user_filter;
    filter.insert("_id", notif_oid);
    let read_val = if read {
        Bson::DateTime(now_bson())
    } else {
        Bson::Null
    };
    notif_col
        .find_one_and_update(filter, doc! { "$set": { "readAt": read_val } })
        .await?;

    state.hub.notify_user(
        &user.id,
        json!({ "type": "NOTIFICATION_UPDATED", "id": id, "read": read }),
    );

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
struct DeleteNotificationQuery {
    action: Option<String>,
    id: Option<String>,
}

async fn delete_notifications(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<DeleteNotificationQuery>,
) -> AppResult<Json<Value>> {
    let notif_col = state.db.col("notifications");
    let user_filter = oid_or_str_doc("userId", &user.id);

    if query.action.as_deref() == Some("deleteAll") {
        notif_col.delete_many(user_filter).await?;
        state.hub.notify_user(
            &user.id,
            json!({ "type": "NOTIFICATIONS_DELETED", "all": true }),
        );
        return Ok(Json(json!({ "success": true })));
    }

    let id = query
        .id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::bad_request("Missing ID"))?;
    let notif_oid = parse_oid(id).ok_or_else(|| AppError::bad_request("Invalid ID"))?;

    let mut filter = user_filter;
    filter.insert("_id", notif_oid);
    notif_col.find_one_and_delete(filter).await?;

    state.hub.notify_user(
        &user.id,
        json!({ "type": "NOTIFICATIONS_DELETED", "id": id }),
    );

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
struct PrefsQuery {
    timezone: Option<String>,
}

async fn get_user_timezone(db: &Db, user_id: &str) -> Option<String> {
    let oid = parse_oid(user_id)?;
    let user_doc = db
        .col("users")
        .find_one(doc! { "_id": oid })
        .projection(doc! { "preferences.timezone": 1 })
        .await
        .ok()??;
    user_doc
        .get_document("preferences")
        .ok()
        .and_then(|p| p.get_str("timezone").ok())
        .map(|s| s.to_string())
}

async fn get_preferences(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<PrefsQuery>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let pref_col = state.db.col("notificationpreferences");

    let existing = pref_col.find_one(doc! { "userId": user_oid }).await?;
    let pref = if let Some(mut p) = existing {
        let mut set_doc = Document::new();
        if p.get_document("dailyOverview").is_err() {
            let d = doc! { "enabled": true, "time": "00:00" };
            p.insert("dailyOverview", d.clone());
            set_doc.insert("dailyOverview", d);
        }
        if p.get_document("morningSummary").is_err() {
            let m = doc! { "enabled": true, "time": "07:00" };
            p.insert("morningSummary", m.clone());
            set_doc.insert("morningSummary", m);
        }
        if let Some(existing_tz) = get_user_timezone(&state.db, &user.id).await {
            if existing_tz != "UTC" && p.get_str("timezone").unwrap_or("UTC") != existing_tz {
                p.insert("timezone", &existing_tz);
                set_doc.insert("timezone", existing_tz);
            }
        }
        if !set_doc.is_empty() {
            set_doc.insert("updatedAt", now_bson());
            pref_col
                .update_one(doc! { "_id": p.get_object_id("_id")? }, doc! { "$set": set_doc })
                .await?;
        }
        p
    } else {
        let existing_tz = get_user_timezone(&state.db, &user.id).await;
        let initial_tz = match existing_tz.as_deref() {
            Some(tz) if tz != "UTC" => tz.to_string(),
            _ => query
                .timezone
                .filter(|s| !s.trim().is_empty())
                .or(existing_tz)
                .unwrap_or_else(|| "UTC".to_string()),
        };
        let now = now_bson();
        let new_pref = doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "pushEnabled": false,
            "taskReminders": true,
            "routineReminders": true,
            "financialReminders": true,
            "investmentReminders": true,
            "dailyOverview": { "enabled": true, "time": "00:00" },
            "morningSummary": { "enabled": true, "time": "07:00" },
            "quietHours": { "enabled": false, "start": "22:00", "end": "07:00" },
            "timezone": initial_tz,
            "createdAt": now,
            "updatedAt": now,
        };
        pref_col.insert_one(new_pref.clone()).await?;
        new_pref
    };

    Ok(Json(json!({ "preferences": doc_to_json(&pref) })))
}

async fn update_preferences(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let obj = body
        .as_object()
        .ok_or_else(|| AppError::bad_request("Invalid JSON body"))?;

    let mut set_doc = Document::new();
    for (k, v) in obj {
        if k == "_id" || k == "userId" {
            continue;
        }
        set_doc.insert(k, crate::bson_helpers::json_to_bson(v));
    }
    set_doc.insert("updatedAt", now_bson());

    let updated = state
        .db
        .col("notificationpreferences")
        .find_one_and_update(
            doc! { "userId": user_oid },
            doc! {
                "$set": set_doc,
                "$setOnInsert": { "userId": user_oid, "createdAt": now_bson() }
            },
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::internal("Failed to update notification preferences"))?;

    if let Some(tz) = obj.get("timezone").and_then(|v| v.as_str()) {
        if !tz.trim().is_empty() {
            state
                .db
                .col("users")
                .update_one(
                    doc! { "_id": user_oid },
                    doc! { "$set": { "preferences.timezone": tz } },
                )
                .await?;
        }
    }

    Ok(Json(json!({ "preferences": doc_to_json(&updated) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncSubscriptionBody {
    fcm_token: Option<String>,
    subscription_id: Option<String>,
    user_agent: Option<String>,
    platform: Option<String>,
}

async fn sync_subscription(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<SyncSubscriptionBody>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let token = body
        .fcm_token
        .filter(|s| !s.trim().is_empty())
        .or_else(|| body.subscription_id.filter(|s| !s.trim().is_empty()))
        .ok_or_else(|| AppError::bad_request("Missing fcmToken"))?;

    let now = now_bson();
    let mut set_doc = doc! {
        "userId": user_oid,
        "isActive": true,
        "lastSeenAt": now,
        "updatedAt": now,
    };
    if let Some(ua) = body.user_agent {
        set_doc.insert("userAgent", ua);
    }
    if let Some(plat) = body.platform {
        set_doc.insert("platform", plat);
    }

    state
        .db
        .col("pushregistrations")
        .find_one_and_update(
            doc! { "fcmToken": &token },
            doc! {
                "$set": set_doc,
                "$setOnInsert": { "fcmToken": token, "createdAt": now }
            },
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?;

    let pref = state
        .db
        .col("notificationpreferences")
        .find_one_and_update(
            doc! { "userId": user_oid },
            doc! {
                "$set": { "pushEnabled": true, "updatedAt": now },
                "$setOnInsert": { "userId": user_oid, "createdAt": now }
            },
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?;

    Ok(Json(json!({
        "success": true,
        "pref": pref.as_ref().map(doc_to_json).unwrap_or(Value::Null),
    })))
}

#[derive(Deserialize, Default)]
struct HealthQuery {
    token: Option<String>,
}

async fn notifications_health(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<HealthQuery>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let pref = state
        .db
        .col("notificationpreferences")
        .find_one(doc! { "userId": user_oid })
        .await?;

    let cursor = state
        .db
        .col("pushregistrations")
        .find(doc! { "userId": user_oid, "isActive": true })
        .await?;
    let registrations: Vec<Document> = cursor.try_collect().await?;
    let active_device_count = registrations.len();
    let queried_token = query
        .token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(pref_doc) = pref else {
        return Ok(Json(json!({
            "status": "NOT_CONFIGURED",
            "permission": "unknown",
            "subscribed": false,
            "activeDeviceCount": active_device_count,
            "currentDeviceSubscribed": false,
            "identitySynced": false,
            "serviceWorkerReady": false,
            "message": "Notification preferences not set up"
        })));
    };

    let push_enabled = pref_doc.get_bool("pushEnabled").unwrap_or(false);
    let has_sub = !registrations.is_empty();
    let current_device_subscribed = match queried_token {
        Some(tok) if tok != "__missing_local_token__" => registrations
            .iter()
            .any(|r| r.get_str("fcmToken").ok() == Some(tok)),
        Some(_) => false,
        None => has_sub,
    };

    let thirty_days_ms = 30i64 * 24 * 60 * 60 * 1000;
    let now_ms = Utc::now().timestamp_millis();

    let is_recent_sync = match queried_token {
        Some(tok) if tok != "__missing_local_token__" => registrations
            .iter()
            .filter(|r| r.get_str("fcmToken").ok() == Some(tok))
            .any(|r| {
                r.get_datetime("lastSeenAt")
                    .map(|dt| now_ms - dt.timestamp_millis() < thirty_days_ms)
                    .unwrap_or(false)
            }),
        Some(_) => false,
        None => registrations.iter().any(|r| {
            r.get_datetime("lastSeenAt")
                .map(|dt| now_ms - dt.timestamp_millis() < thirty_days_ms)
                .unwrap_or(false)
        }),
    };

    let (status, message) = if !push_enabled {
        ("DISABLED", "Push notifications are disabled in settings")
    } else if queried_token.is_some() && !current_device_subscribed {
        (
            "NOT_SUBSCRIBED",
            "This device is not yet registered for push notifications",
        )
    } else if !has_sub {
        (
            "SERVER_SYNC_PROBLEM",
            "Server-side subscription synchronization is missing",
        )
    } else if !is_recent_sync {
        (
            "SYNC_STALE",
            "Subscription synchronization is stale (older than 30 days)",
        )
    } else {
        (
            "HEALTHY",
            "Server-side notification synchronization is healthy",
        )
    };

    let last_sync_at = registrations
        .first()
        .and_then(|r| r.get("lastSeenAt"))
        .map(bson_to_json)
        .unwrap_or(Value::Null);

    Ok(Json(json!({
        "status": status,
        "permission": "unknown",
        "subscribed": if queried_token.is_some() { current_device_subscribed } else { has_sub },
        "activeDeviceCount": active_device_count,
        "currentDeviceSubscribed": current_device_subscribed,
        "identitySynced": true,
        "serviceWorkerReady": true,
        "message": message,
        "metadata": {
            "hasSubscriptionMetadata": has_sub,
            "activeDeviceCount": active_device_count,
            "currentDeviceSubscribed": current_device_subscribed,
            "hasExternalId": true,
            "lastSyncAt": last_sync_at,
            "isRecentSync": is_recent_sync,
        }
    })))
}

async fn notifications_debug(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let pref = state
        .db
        .col("notificationpreferences")
        .find_one(doc! { "userId": user_oid })
        .await?;

    let Some(p) = pref else {
        return Ok(Json(json!({
            "error": "No notification preferences found",
            "userId": user.id,
            "pushEnabled": false,
        })));
    };

    Ok(Json(json!({
        "userId": user.id,
        "pushEnabled": p.get_bool("pushEnabled").unwrap_or(false),
        "taskReminders": p.get_bool("taskReminders").unwrap_or(true),
        "routineReminders": p.get_bool("routineReminders").unwrap_or(true),
        "quietHours": p.get("quietHours").map(bson_to_json).unwrap_or(json!({})),
        "timezone": p.get_str("timezone").unwrap_or("UTC"),
        "metadata": p.get("metadata").map(bson_to_json).unwrap_or(json!({})),
        "createdAt": p.get("createdAt").map(bson_to_json).unwrap_or(Value::Null),
        "updatedAt": p.get("updatedAt").map(bson_to_json).unwrap_or(Value::Null),
    })))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TestNotificationBody {
    mode: Option<String>,
    delay_seconds: Option<u64>,
}

async fn send_test_notification(
    State(state): State<AppState>,
    user: AuthUser,
    body: Option<Json<TestNotificationBody>>,
) -> AppResult<Json<Value>> {
    let user_oid =
        parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let req = body.map(|b| b.0).unwrap_or_default();
    let is_bubble = req.mode.as_deref() == Some("bubble");
    let delay = req.delay_seconds.unwrap_or(0).min(15);

    let pref = state
        .db
        .col("notificationpreferences")
        .find_one(doc! { "userId": user_oid })
        .await?;

    let active_cursor = state
        .db
        .col("pushregistrations")
        .find(doc! { "userId": user_oid, "isActive": true })
        .await?;
    let regs: Vec<Document> = active_cursor.try_collect().await.unwrap_or_default();
    let active_devices = regs.len();
    let android_native_devices = regs
        .iter()
        .filter(|d| d.get_str("platform").ok() == Some("android_native"))
        .count();

    let push_enabled = pref
        .as_ref()
        .and_then(|p| p.get_bool("pushEnabled").ok())
        .unwrap_or(false);
    if !push_enabled && active_devices == 0 {
        return Err(AppError::bad_request(
            "Push notifications are not enabled for this user",
        ));
    }

    if active_devices == 0 {
        return Err(AppError::bad_request(
            "No active push device token found yet. Tap Enable Notifications or Refresh Status first.",
        ));
    }

    let (title, msg_body, target_url, notif_type) = if is_bubble {
        (
            "Manageo Bubble Check",
            "Floating Chat Bubbles & background push are working!",
            "/dashboard/messages?bubble=1",
            "bubble_test",
        )
    } else {
        (
            "Manageo Test Notification",
            "Push notifications are working correctly.",
            "/dashboard/settings/notifications",
            "SYSTEM",
        )
    };

    if delay > 0 {
        let http = state.http.clone();
        let config = state.config.clone();
        let db = state.db.clone();
        let uid = user.id.clone();
        let t = title.to_string();
        let b = msg_body.to_string();
        let u = target_url.to_string();
        let nt = notif_type.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(delay)).await;
            let _ = send_push_to_users(
                &http,
                &config,
                &db,
                std::slice::from_ref(&uid),
                &t,
                &b,
                Some(&u),
                Some(&nt),
                None,
                None,
                None,
            )
            .await;
        });

        return Ok(Json(json!({
            "success": true,
            "scheduledInSeconds": delay,
            "activeDevices": active_devices,
            "androidNativeDevices": android_native_devices,
        })));
    }

    let (sent, failed) = send_push_to_users(
        &state.http,
        &state.config,
        &state.db,
        std::slice::from_ref(&user.id),
        title,
        msg_body,
        Some(target_url),
        Some(notif_type),
        None,
        None,
        None,
    )
    .await;

    if sent == 0 {
        return Err(AppError::bad_request(
            "Notification failed to deliver to active devices. Check server Firebase credentials or re-enable notifications.",
        ));
    }

    Ok(Json(json!({
        "success": true,
        "activeDevices": active_devices,
        "androidNativeDevices": android_native_devices,
        "result": {
            "successCount": sent,
            "failureCount": failed,
        }
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CronQuery {
    force_type: Option<String>,
    user_id: Option<String>,
    key: Option<String>,
}

async fn run_notifications_cron(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CronQuery>,
) -> AppResult<Json<Value>> {
    if state.config.cron_secret.is_empty() {
        return Err(AppError::forbidden("CRON_SECRET is not configured"));
    }
    let header_ok = verify_cron_header(&headers, &state.config.cron_secret).is_ok();
    let query_ok = query.key.as_deref() == Some(state.config.cron_secret.as_str());
    if !header_ok && !query_ok {
        return Err(AppError::unauthorized("Invalid cron secret"));
    }

    if let Some(ref ft) = query.force_type {
        let summary_result =
            process_daily_summaries(&state, query.user_id.as_deref(), Some(ft.as_str())).await;
        return Ok(Json(json!({
            "success": true,
            "summaryResult": summary_result,
        })));
    }

    let result = process_due_reminders(&state, query.user_id.as_deref(), 50).await;
    Ok(Json(result))
}

async fn run_morning_summary_cron(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    verify_cron_header(&headers, &state.config.cron_secret)?;
    // Delegate directly to process_daily_summaries so only one unified summary system runs.
    let res = process_daily_summaries(&state, None, None).await;
    let sent_count = res
        .get("morningSent")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    Ok(Json(json!({ "success": true, "sentCount": sent_count, "details": res })))
}

pub async fn get_user_timezone_or_default(db: &Db, user_id: &str) -> String {
    if let Some(pref) = db
        .col("notificationpreferences")
        .find_one(oid_or_str_doc("userId", user_id))
        .await
        .ok()
        .flatten()
    {
        if let Ok(tz) = pref.get_str("timezone") {
            let trimmed = tz.trim();
            if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("UTC") {
                return trimmed.to_string();
            }
        }
    }
    get_user_timezone(db, user_id)
        .await
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "UTC".to_string())
}

pub fn local_date_time_to_utc(tz_str: &str, date: NaiveDate, hour: u32, min: u32) -> DateTime<Utc> {
    let time = NaiveTime::from_hms_opt(hour, min, 0)
        .unwrap_or_else(|| NaiveTime::from_hms_opt(0, 0, 0).expect("valid midnight"));
    let naive_dt = date.and_time(time);
    let trimmed = tz_str.trim();
    if let Ok(iana_tz) = Tz::from_str(trimmed) {
        if let Some(local_dt) = iana_tz.from_local_datetime(&naive_dt).earliest() {
            return local_dt.with_timezone(&Utc);
        }
    }
    let mins = resolve_tz_offset_minutes(trimmed);
    let offset = FixedOffset::east_opt(mins * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("zero offset"));
    offset
        .from_local_datetime(&naive_dt)
        .earliest()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|| Utc.from_utc_datetime(&naive_dt))
}

fn resolve_tz_offset_minutes(tz: &str) -> i32 {
    let trimmed = tz.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("UTC")
        || trimmed.eq_ignore_ascii_case("GMT")
        || trimmed.eq_ignore_ascii_case("Etc/UTC")
    {
        return 0;
    }
    if let Some(rest) = trimmed
        .strip_prefix("UTC")
        .or_else(|| trimmed.strip_prefix("GMT"))
    {
        if let Some(off) = parse_hhmm_offset(rest) {
            return off;
        }
    }
    if trimmed.starts_with('+') || trimmed.starts_with('-') {
        if let Some(off) = parse_hhmm_offset(trimmed) {
            return off;
        }
    }
    0
}

fn parse_hhmm_offset(s: &str) -> Option<i32> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    let sign = if s.starts_with('-') { -1 } else { 1 };
    let rest = s.trim_start_matches(['+', '-']);
    let mut parts = rest.split(':');
    let h: i32 = parts.next()?.parse().ok()?;
    let m: i32 = parts.next().and_then(|p| p.parse().ok()).unwrap_or(0);
    Some(sign * (h * 60 + m))
}

pub fn to_local_dt(utc: DateTime<Utc>, tz: &str) -> DateTime<FixedOffset> {
    let trimmed = tz.trim();
    if let Ok(iana_tz) = Tz::from_str(trimmed) {
        let dt = utc.with_timezone(&iana_tz);
        return dt.with_timezone(&dt.offset().fix());
    }
    let mins = resolve_tz_offset_minutes(trimmed);
    let offset = FixedOffset::east_opt(mins * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("zero offset"));
    utc.with_timezone(&offset)
}

pub fn is_in_quiet_hours(pref: &Document, now: DateTime<Utc>, tz: &str) -> bool {
    let Some(qh) = pref.get_document("quietHours").ok() else {
        return false;
    };
    if !qh.get_bool("enabled").unwrap_or(false) {
        return false;
    }
    let (Ok(start_s), Ok(end_s)) = (qh.get_str("start"), qh.get_str("end")) else {
        return false;
    };
    let local_now = to_local_dt(now, tz);
    let cur_mins = local_now.hour() * 60 + local_now.minute();
    let parse_hm = |s: &str| -> u32 {
        let mut p = s.split(':');
        let h: u32 = p.next().and_then(|x| x.parse().ok()).unwrap_or(0);
        let m: u32 = p.next().and_then(|x| x.parse().ok()).unwrap_or(0);
        h * 60 + m
    };
    let start_num = parse_hm(start_s);
    let end_num = parse_hm(end_s);
    if start_num <= end_num {
        cur_mins >= start_num && cur_mins <= end_num
    } else {
        cur_mins >= start_num || cur_mins <= end_num
    }
}

pub async fn filter_push_allowed_users(
    db: &Db,
    user_ids: &[String],
    bypass_quiet_hours: bool,
) -> Vec<String> {
    if user_ids.is_empty() {
        return Vec::new();
    }
    let now = Utc::now();
    let mut allowed = Vec::with_capacity(user_ids.len());
    for uid in user_ids {
        let pref_opt = db
            .col("notificationpreferences")
            .find_one(oid_or_str_doc("userId", uid))
            .await
            .ok()
            .flatten();
        if let Some(pref) = pref_opt {
            if pref.get_bool("pushEnabled") == Ok(false) {
                continue;
            }
            if !bypass_quiet_hours {
                let mut tz = pref.get_str("timezone").unwrap_or("UTC").to_string();
                if tz.trim().is_empty() || tz.eq_ignore_ascii_case("UTC") {
                    if let Some(utz) = get_user_timezone(db, uid).await {
                        tz = utz;
                    }
                }
                if is_in_quiet_hours(&pref, now, &tz) {
                    continue;
                }
            }
        }
        allowed.push(uid.clone());
    }
    allowed
}

fn format_date_in_tz(utc: DateTime<Utc>, tz: &str) -> String {
    let local = to_local_dt(utc, tz);
    format!("{:04}-{:02}-{:02}", local.year(), local.month(), local.day())
}

fn format_time_display(time_str: &str) -> String {
    let mut parts = time_str.split(':');
    let Ok(hours) = parts.next().unwrap_or("").parse::<u32>() else {
        return time_str.to_string();
    };
    let Ok(minutes) = parts.next().unwrap_or("").parse::<u32>() else {
        return time_str.to_string();
    };
    let period = if hours >= 12 { "PM" } else { "AM" };
    let display_hours = if hours % 12 == 0 { 12 } else { hours % 12 };
    format!("{display_hours}:{minutes:02} {period}")
}

fn format_list_grammar(items: &[String]) -> String {
    match items.len() {
        0 => String::new(),
        1 => items[0].clone(),
        2 => format!("{} and {}", items[0], items[1]),
        _ => format!(
            "{}, and {}",
            items[..items.len() - 1].join(", "),
            items[items.len() - 1]
        ),
    }
}

async fn process_due_reminders(state: &AppState, filter_user_id: Option<&str>, limit: i64) -> Value {
    let mut errors: Vec<String> = Vec::new();
    let mut sent_count: usize = 0;
    let mut processed_count: usize = 0;
    let reminders_col = state.db.col("reminders");

    let now = Utc::now();
    let five_mins_ago = BsonDateTime::from_millis((now - ChronoDuration::minutes(5)).timestamp_millis());
    let now_dt = BsonDateTime::from_millis(now.timestamp_millis());

    let mut stale_query = doc! {
        "status": "processing",
        "updatedAt": { "$lt": five_mins_ago },
    };
    if let Some(uid) = filter_user_id {
        if let Some(oid) = parse_oid(uid) {
            stale_query.insert("$or", vec![doc! { "userId": oid }, doc! { "userId": uid }]);
        } else {
            stale_query.insert("userId", uid);
        }
    }
    let _ = reminders_col
        .update_many(stale_query, doc! { "$set": { "status": "pending" } })
        .await;

    let mut find_query = doc! {
        "status": "pending",
        "remindAt": { "$lte": now_dt },
    };
    if let Some(uid) = filter_user_id {
        if let Some(oid) = parse_oid(uid) {
            find_query.insert("$or", vec![doc! { "userId": oid }, doc! { "userId": uid }]);
        } else {
            find_query.insert("userId", uid);
        }
    }

    let raw_reminders: Vec<Document> = match reminders_col
        .find(find_query)
        .sort(doc! { "remindAt": 1 })
        .limit(limit)
        .await
    {
        Ok(c) => c.try_collect().await.unwrap_or_default(),
        Err(e) => {
            return json!({
                "success": false,
                "processedCount": 0,
                "sentCount": 0,
                "errors": [e.to_string()],
            });
        }
    };

    for raw in raw_reminders {
        let Some(raw_oid) = raw.get_object_id("_id").ok() else {
            continue;
        };

        let locked = match reminders_col
            .find_one_and_update(
                doc! { "_id": raw_oid, "status": "pending" },
                doc! { "$set": { "status": "processing", "updatedAt": now_bson() } },
            )
            .return_document(ReturnDocument::After)
            .await
        {
            Ok(Some(doc)) => doc,
            Ok(None) => continue,
            Err(e) => {
                errors.push(e.to_string());
                continue;
            }
        };
        processed_count += 1;

        let user_id_str = get_id_string(&locked, "userId").unwrap_or_default();
        let user_oid = parse_oid(&user_id_str);
        let pref_doc = state
            .db
            .col("notificationpreferences")
            .find_one(oid_or_str_doc("userId", &user_id_str))
            .await
            .ok()
            .flatten();

        let mut tz = pref_doc
            .as_ref()
            .and_then(|p| p.get_str("timezone").ok())
            .unwrap_or("UTC")
            .to_string();
        if tz.is_empty() || tz == "UTC" {
            if let Some(user_tz) = get_user_timezone(&state.db, &user_id_str).await {
                if user_tz != "UTC" {
                    tz = user_tz;
                }
            }
        }

        let push_enabled = pref_doc
            .as_ref()
            .and_then(|p| p.get_bool("pushEnabled").ok())
            .unwrap_or(false);
        let task_enabled = pref_doc
            .as_ref()
            .and_then(|p| p.get_bool("taskReminders").ok())
            .unwrap_or(true);
        let routine_enabled = pref_doc
            .as_ref()
            .and_then(|p| p.get_bool("routineReminders").ok())
            .unwrap_or(true);
        let fin_enabled = pref_doc
            .as_ref()
            .and_then(|p| p.get_bool("financialReminders").ok())
            .unwrap_or(true);

        if let Some(qh) = pref_doc
            .as_ref()
            .and_then(|p| p.get_document("quietHours").ok())
        {
            if qh.get_bool("enabled").unwrap_or(false) {
                if let (Ok(start_s), Ok(end_s)) = (qh.get_str("start"), qh.get_str("end")) {
                    let local_now = to_local_dt(now, &tz);
                    let cur_mins = local_now.hour() * 60 + local_now.minute();
                    let parse_hm = |s: &str| -> u32 {
                        let mut p = s.split(':');
                        let h: u32 = p.next().and_then(|x| x.parse().ok()).unwrap_or(0);
                        let m: u32 = p.next().and_then(|x| x.parse().ok()).unwrap_or(0);
                        h * 60 + m
                    };
                    let start_num = parse_hm(start_s);
                    let end_num = parse_hm(end_s);
                    let is_quiet = if start_num <= end_num {
                        cur_mins >= start_num && cur_mins <= end_num
                    } else {
                        cur_mins >= start_num || cur_mins <= end_num
                    };
                    if is_quiet {
                        let delay_at = BsonDateTime::from_millis(
                            (now + ChronoDuration::minutes(15)).timestamp_millis(),
                        );
                        let _ = reminders_col
                            .update_one(
                                doc! { "_id": raw_oid },
                                doc! { "$set": { "status": "pending", "remindAt": delay_at } },
                            )
                            .await;
                        continue;
                    }
                }
            }
        }

        let entity_type = locked.get_str("entityType").unwrap_or("");
        let entity_id_str = get_id_string(&locked, "entityId").unwrap_or_default();
        let entity_oid = parse_oid(&entity_id_str);
        let meta = locked.get_document("metadata").ok();

        let mut title = String::from("Manageo Reminder");
        let mut body = String::from("You have a scheduled reminder.");
        let mut url = String::from("/dashboard");
        let mut should_send = false;
        let mut notif_type = String::from("SYSTEM");
        let mut priority = String::from("medium");

        match entity_type {
            "Task" if task_enabled => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(task)) = state
                        .db
                        .col("tasks")
                        .find_one(doc! { "_id": eoid, "isDeleted": { "$ne": true } })
                        .await
                    {
                        let t_title = task.get_str("title").unwrap_or("Task");
                        let t_prio = task.get_str("priority").unwrap_or("");
                        if t_prio == "High" || t_prio == "Urgent" {
                            priority = "high".to_string();
                        }
                        let slug = task.get_str("slug").ok().filter(|s| !s.is_empty());
                        url = slug
                            .map(|s| format!("/dashboard/tasks/{s}"))
                            .unwrap_or_else(|| "/dashboard/tasks".to_string());
                        notif_type = "TASK_REMINDER".to_string();

                        let is_congrats = meta
                            .and_then(|m| m.get_bool("isCompletionCongrats").ok())
                            .unwrap_or(false);
                        let is_missed = meta
                            .and_then(|m| m.get_bool("isTaskMissed").ok())
                            .unwrap_or(false);
                        let status = task.get_str("status").unwrap_or("");

                        if is_congrats {
                            title = "Task Completed ✅".to_string();
                            body = format!("Great job! You completed “{t_title}”.");
                            should_send = true;
                        } else if is_missed {
                            title = "Task Overdue ⚠️".to_string();
                            let td = task
                                .get_str("dueTime")
                                .ok()
                                .filter(|s| !s.is_empty())
                                .map(format_time_display)
                                .or_else(|| task.get("dueDate").map(|_| "today".to_string()))
                                .unwrap_or_default();
                            body = if td.is_empty() {
                                format!("“{t_title}” is past due.")
                            } else {
                                format!("“{t_title}” was due at {td} and has been missed.")
                            };
                            should_send = true;
                        } else if status != "Completed" && status != "Cancelled" {
                            title = "Task Reminder ⏰".to_string();
                            let td = task
                                .get_str("dueTime")
                                .ok()
                                .filter(|s| !s.is_empty())
                                .map(format_time_display)
                                .or_else(|| task.get("dueDate").map(|_| "today".to_string()))
                                .unwrap_or_default();
                            body = if td.is_empty() {
                                format!("“{t_title}” is due today.")
                            } else {
                                format!("“{t_title}” is due at {td}.")
                            };
                            should_send = true;
                        }
                    }
                }
            }
            "Routine" if routine_enabled => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(routine)) = state
                        .db
                        .col("routines")
                        .find_one(doc! { "_id": eoid, "isDeleted": { "$ne": true } })
                        .await
                    {
                        if routine.get_bool("isActive").unwrap_or(false) {
                            let r_name = routine.get_str("name").unwrap_or("Routine");
                            url = "/dashboard/routines".to_string();
                            notif_type = "ROUTINE_REMINDER".to_string();

                            let is_completed = meta
                                .and_then(|m| m.get_bool("isRoutineCompleted").ok())
                                .unwrap_or(false);
                            let is_step = meta
                                .and_then(|m| m.get_bool("isStepReminder").ok())
                                .unwrap_or(false);
                            let is_missed = meta
                                .and_then(|m| m.get_bool("isMissedRoutine").ok())
                                .unwrap_or(false);
                            let skip = meta
                                .and_then(|m| m.get_bool("skipNotification").ok())
                                .unwrap_or(false);

                            if is_completed {
                                title = "Routine Completed 🎉".to_string();
                                body = format!("Great job! You finished your “{r_name}” routine.");
                                should_send = true;
                            } else if is_step {
                                let step_idx = meta
                                    .and_then(|m| m.get_i32("stepIndex").ok())
                                    .unwrap_or(0) as usize;
                                let step_type = meta.and_then(|m| m.get_str("type").ok()).unwrap_or("");
                                let step_title =
                                    meta.and_then(|m| m.get_str("title").ok()).unwrap_or("Step");
                                let item_completed = routine
                                    .get_array("items")
                                    .ok()
                                    .and_then(|arr| arr.get(step_idx))
                                    .and_then(|b| b.as_document())
                                    .and_then(|d| d.get_bool("isCompleted").ok())
                                    .unwrap_or(false);

                                if step_type == "start" {
                                    title = "Step Starting ⏱️".to_string();
                                    body = format!(
                                        "Time to start “{step_title}” in your routine “{r_name}”."
                                    );
                                    should_send = true;
                                } else if step_type == "end" {
                                    if item_completed {
                                        title = "Great Job! 🎉".to_string();
                                        body = format!("You completed “{step_title}” in “{r_name}”.");
                                    } else {
                                        title = "Step Time Up ⌛".to_string();
                                        body = format!(
                                            "Did you finish “{step_title}”? Don’t forget to mark it as complete."
                                        );
                                    }
                                    should_send = true;
                                }
                            } else if is_missed {
                                title = "Routine Missed".to_string();
                                let rt = meta
                                    .and_then(|m| m.get_str("scheduledTime").ok())
                                    .or_else(|| routine.get_str("startTime").ok())
                                    .map(format_time_display)
                                    .unwrap_or_default();
                                body = if rt.is_empty() {
                                    format!("Your “{r_name}” routine was missed today.")
                                } else {
                                    format!(
                                        "Your “{r_name}” routine was scheduled for {rt} and wasn’t completed."
                                    )
                                };
                                should_send = true;
                            } else if !skip {
                                title = "Routine Time 🔁".to_string();
                                body = format!("It’s time for your “{r_name}” routine.");
                                should_send = true;
                                // Reset routine item completion flags
                                if let Ok(items) = routine.get_array("items") {
                                    let mut changed = false;
                                    let reset_items: Vec<Bson> = items
                                        .iter()
                                        .map(|b| {
                                            if let Some(d) = b.as_document() {
                                                let mut cloned = d.clone();
                                                if cloned.get_bool("isCompleted").unwrap_or(false) {
                                                    cloned.insert("isCompleted", false);
                                                    changed = true;
                                                }
                                                Bson::Document(cloned)
                                            } else {
                                                b.clone()
                                            }
                                        })
                                        .collect();
                                    if changed {
                                        let _ = state
                                            .db
                                            .col("routines")
                                            .update_one(
                                                doc! { "_id": eoid },
                                                doc! { "$set": { "items": reset_items } },
                                            )
                                            .await;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "Idea" => {
                if meta
                    .and_then(|m| m.get_bool("isDailySummary").ok())
                    .unwrap_or(false)
                {
                    if let Some(uoid) = user_oid {
                        let local_today = to_local_dt(now, &tz).date_naive();
                        let start_utc = local_date_time_to_utc(&tz, local_today, 0, 0);
                        let start = BsonDateTime::from_millis(start_utc.timestamp_millis());
                        if let Ok(c) = state
                            .db
                            .col("ideas")
                            .find(doc! { "userId": uoid, "isDeleted": { "$ne": true }, "createdAt": { "$gte": start } })
                            .await
                        {
                            let docs: Vec<Document> = c.try_collect().await.unwrap_or_default();
                            if !docs.is_empty() {
                                let mut counts: HashMap<String, usize> = HashMap::new();
                                for d in &docs {
                                    let st = d.get_str("status").unwrap_or("unknown").to_string();
                                    *counts.entry(st).or_default() += 1;
                                }
                                let status_str = counts
                                    .iter()
                                    .map(|(k, v)| format!("{v} {k}"))
                                    .collect::<Vec<_>>()
                                    .join(", ");
                                title = "Daily Idea Summary 💡".to_string();
                                body = format!(
                                    "You captured {} ideas today! ({status_str})",
                                    docs.len()
                                );
                                url = "/dashboard/ideas".to_string();
                                should_send = true;
                                notif_type = "IDEA_REMINDER".to_string();
                            }
                        }
                    }
                }
            }
            "CustomRecord" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(rec)) = state
                        .db
                        .col("customrecords")
                        .find_one(doc! { "_id": eoid })
                        .await
                    {
                        if let Ok(sec_oid) = rec.get_object_id("sectionId") {
                            if let Ok(Some(sec)) = state
                                .db
                                .col("customsections")
                                .find_one(doc! { "_id": sec_oid })
                                .await
                            {
                                let sname = sec.get_str("name").unwrap_or("Custom");
                                let sslug = sec.get_str("slug").unwrap_or("");
                                title = format!("Custom Reminder: {sname}");
                                body =
                                    "You have a scheduled reminder for a custom item.".to_string();
                                url = format!("/dashboard/custom/{sslug}");
                                should_send = true;
                                notif_type = "CUSTOM_REMINDER".to_string();
                            }
                        }
                    }
                }
            }
            "Event" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(ev)) = state
                        .db
                        .col("calendarevents")
                        .find_one(doc! { "_id": eoid })
                        .await
                    {
                        let etitle = ev.get_str("title").unwrap_or("Event");
                        title = format!("Event Reminder: {etitle}");
                        body = "Event is starting soon.".to_string();
                        url = "/dashboard/today".to_string();
                        should_send = true;
                        notif_type = "EVENT_REMINDER".to_string();
                    }
                }
            }
            "Habit" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(h)) = state.db.col("habits").find_one(doc! { "_id": eoid }).await
                    {
                        let hname = h.get_str("name").unwrap_or("Habit");
                        title = format!("Habit Reminder: {hname}");
                        body = "Don't forget to complete your habit today!".to_string();
                        url = "/dashboard/routines".to_string();
                        should_send = true;
                        notif_type = "HABIT_REMINDER".to_string();
                    }
                }
            }
            "Goal" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(g)) = state.db.col("goals").find_one(doc! { "_id": eoid }).await
                    {
                        if g.get_str("status").unwrap_or("") != "Completed" {
                            let gtitle = g.get_str("title").unwrap_or("Goal");
                            title = format!("Goal Reminder: {gtitle}");
                            body = "Keep working towards your goal!".to_string();
                            url = "/dashboard/money".to_string();
                            should_send = true;
                            notif_type = "GOAL_REMINDER".to_string();
                        }
                    }
                }
            }
            "Subscription" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(sub)) = state
                        .db
                        .col("subscriptions")
                        .find_one(doc! { "_id": eoid })
                        .await
                    {
                        if sub.get_str("status").unwrap_or("") == "active" {
                            let sname = sub.get_str("name").unwrap_or("Subscription");
                            title = format!("Subscription Reminder: {sname}");
                            body = "Your subscription is renewing soon.".to_string();
                            url = "/dashboard/money/reminders".to_string();
                            should_send = true;
                            notif_type = "SUBSCRIPTION_REMINDER".to_string();
                        }
                    }
                }
            }
            "Document" => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(d)) =
                        state.db.col("documents").find_one(doc! { "_id": eoid }).await
                    {
                        let dtitle = d.get_str("title").unwrap_or("Document");
                        title = format!("Document Reminder: {dtitle}");
                        body = "You have a reminder for this document.".to_string();
                        url = "/dashboard/documents".to_string();
                        should_send = true;
                        notif_type = "DOCUMENT_REMINDER".to_string();
                    }
                }
            }
            "FinancialReminder" if fin_enabled => {
                if let Some(eoid) = entity_oid {
                    if let Ok(Some(fin)) = state
                        .db
                        .col("financialreminders")
                        .find_one(doc! { "_id": eoid, "isDeleted": { "$ne": true } })
                        .await
                    {
                        if fin.get_str("status").unwrap_or("") == "active" {
                            let days_before = meta
                                .and_then(|m| m.get_i64("daysBefore").ok().or_else(|| m.get_i32("daysBefore").ok().map(|v| v as i64)))
                                .unwrap_or(0);
                            let is_advance = days_before > 0;
                            let ftitle = fin.get_str("title").unwrap_or("Financial Reminder");
                            let currency = fin.get_str("currency").unwrap_or("BDT");
                            let amount_str = fin
                                .get("amount")
                                .map(|a| format!("{currency} {}", bson_to_json(a)))
                                .unwrap_or_default();
                            url = "/dashboard/money/reminders".to_string();
                            should_send = true;
                            let cat = fin.get_str("category").unwrap_or("");
                            let when_txt = if is_advance {
                                format!("in {days_before} days")
                            } else {
                                "today".to_string()
                            };
                            match cat {
                                "investment_contribution" => {
                                    title = if is_advance {
                                        "Upcoming Investment Contribution 📈".to_string()
                                    } else {
                                        "Planned Contribution Today 📈".to_string()
                                    };
                                    body = if !amount_str.is_empty() {
                                        format!("Time to review your planned contribution of {amount_str} for “{ftitle}”.")
                                    } else {
                                        format!("Time to review your planned contribution for “{ftitle}”.")
                                    };
                                    notif_type = "INVESTMENT_REMINDER".to_string();
                                    priority = "high".to_string();
                                }
                                "investment_maturity" => {
                                    title = if is_advance {
                                        format!("Investment Maturity in {days_before}d ⏳")
                                    } else {
                                        "Investment Matures Today 🎯".to_string()
                                    };
                                    body = format!("“{ftitle}” matures {when_txt}. Review renewal or payout options.");
                                    notif_type = "INVESTMENT_REMINDER".to_string();
                                    priority = "high".to_string();
                                }
                                "loan" => {
                                    title = if is_advance {
                                        format!("Loan Installment Due in {days_before}d 📑")
                                    } else {
                                        "Loan Installment Due Today 📑".to_string()
                                    };
                                    body = format!("Payment for “{ftitle}” is due {when_txt}.");
                                    notif_type = "BUDGET_ALERT".to_string();
                                    priority = "high".to_string();
                                }
                                "bill" => {
                                    title = if is_advance {
                                        "Upcoming Bill Reminder 💳".to_string()
                                    } else {
                                        "Bill Due Today ⚠️".to_string()
                                    };
                                    body = format!("“{ftitle}” is due {when_txt}.");
                                    notif_type = "BUDGET_ALERT".to_string();
                                    priority = "high".to_string();
                                }
                                "subscription" => {
                                    title = if is_advance {
                                        format!("Subscription Renewal in {days_before}d 🔁")
                                    } else {
                                        "Subscription Renews Today 🔁".to_string()
                                    };
                                    body = format!("“{ftitle}” renews {when_txt}.");
                                    notif_type = "SUBSCRIPTION_REMINDER".to_string();
                                }
                                _ => {
                                    title = if is_advance {
                                        format!("Financial Reminder: {ftitle}")
                                    } else {
                                        format!("Financial Due Today: {ftitle}")
                                    };
                                    body = format!("“{ftitle}” is scheduled for {when_txt}.");
                                    notif_type = "FINANCIAL_REMINDER".to_string();
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }

        if should_send {
            let reminder_id_str = raw_oid.to_hex();
            let mapped_et = if entity_type == "FinancialReminder" {
                "FINANCIAL_REMINDER".to_string()
            } else {
                entity_type.to_uppercase()
            };
            let remind_at_bson = locked.get("remindAt").cloned().unwrap_or_else(|| Bson::DateTime(now_dt));
            let existing = state
                .db
                .col("notifications")
                .find_one(doc! {
                    "$or": [
                        { "metadata.reminderId": &reminder_id_str },
                        {
                            "userId": user_oid.map(Bson::ObjectId).unwrap_or_else(|| Bson::String(user_id_str.clone())),
                            "entityType": &mapped_et,
                            "entityId": &entity_id_str,
                            "scheduledAt": &remind_at_bson,
                        }
                    ]
                })
                .await
                .ok()
                .flatten();

            let already_sent = existing
                .as_ref()
                .and_then(|d| d.get_str("status").ok())
                == Some("SENT");
            let notif_id_str = if let Some(ex) = existing {
                get_id_string(&ex, "_id").unwrap_or_default()
            } else {
                let new_notif_oid = ObjectId::new();
                let mut notif_meta = meta.cloned().unwrap_or_default();
                notif_meta.insert("reminderId", reminder_id_str.clone());
                notif_meta.insert("priority", priority.clone());
                let ts = now_bson();
                let insert_doc = doc! {
                    "_id": new_notif_oid,
                    "userId": user_oid.map(Bson::ObjectId).unwrap_or_else(|| Bson::String(user_id_str.clone())),
                    "type": &notif_type,
                    "title": &title,
                    "body": &body,
                    "url": &url,
                    "entityType": &mapped_et,
                    "entityId": &entity_id_str,
                    "scheduledAt": remind_at_bson,
                    "sentAt": ts,
                    "status": if push_enabled { "SENDING" } else { "SENT" },
                    "metadata": notif_meta,
                    "createdAt": ts,
                    "updatedAt": ts,
                };
                if state.db.col("notifications").insert_one(insert_doc).await.is_ok() {
                    sent_count += 1;
                    let nid = new_notif_oid.to_hex();
                    state.hub.notify_user(
                        &user_id_str,
                        json!({
                            "type": "NOTIFICATION_CREATED",
                            "notificationId": nid,
                            "entityType": entity_type,
                            "entityId": entity_id_str,
                        }),
                    );
                    nid
                } else {
                    String::new()
                }
            };

            if push_enabled && !already_sent && !notif_id_str.is_empty() {
                let _ = send_push_to_users(
                    &state.http,
                    &state.config,
                    &state.db,
                    std::slice::from_ref(&user_id_str),
                    &title,
                    &body,
                    Some(&url),
                    Some(&notif_type),
                    Some(&entity_id_str),
                    Some(&notif_id_str),
                    Some(json!({
                        "reminderId": reminder_id_str,
                        "notificationId": notif_id_str,
                    })),
                )
                .await;
                if let Some(noid) = parse_oid(&notif_id_str) {
                    let _ = state
                        .db
                        .col("notifications")
                        .update_one(
                            doc! { "_id": noid },
                            doc! { "$set": { "status": "SENT", "sentAt": now_bson() } },
                        )
                        .await;
                }
            }
        }

        let _ = reminders_col
            .update_one(
                doc! { "_id": raw_oid },
                doc! { "$set": { "status": "sent", "updatedAt": now_bson() } },
            )
            .await;

        // Generate next recurring routine reminder without quiet-hours drift or catch-up spam
        if entity_type == "Routine"
            && meta
                .and_then(|m| m.get_bool("isMainReminder").ok())
                .unwrap_or(false)
        {
            if let Some(eoid) = entity_oid {
                if let Ok(Some(routine)) = state
                    .db
                    .col("routines")
                    .find_one(doc! {
                        "_id": eoid,
                        "isActive": true,
                        "isDeleted": { "$ne": true },
                    })
                    .await
                {
                    if let Ok(schedule) = routine.get_array("schedule") {
                        if !schedule.is_empty() {
                            let existing_pending = reminders_col
                                .find_one(doc! {
                                    "userId": locked.get("userId").cloned().unwrap_or(Bson::Null),
                                    "entityType": "Routine",
                                    "entityId": eoid,
                                    "status": "pending",
                                    "metadata.isMainReminder": true,
                                })
                                .await
                                .ok()
                                .flatten();

                            if existing_pending.is_none() {
                                let sched_strs: Vec<String> = schedule
                                    .iter()
                                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                    .collect();
                                let canonical_time = routine
                                    .get_str("startTime")
                                    .ok()
                                    .and_then(|s| {
                                        let mut parts = s.trim().split(':');
                                        let h = parts.next()?.parse::<u32>().ok().filter(|&x| x < 24)?;
                                        let m = parts.next()?.parse::<u32>().ok().filter(|&x| x < 60)?;
                                        Some((h, m))
                                    })
                                    .unwrap_or_else(|| {
                                        let fallback_local = locked
                                            .get_datetime("remindAt")
                                            .ok()
                                            .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()))
                                            .map(|utc| to_local_dt(utc, &tz))
                                            .unwrap_or_else(|| to_local_dt(now, &tz));
                                        (fallback_local.hour(), fallback_local.minute())
                                    });
                                let local_today = to_local_dt(now, &tz).date_naive();
                                let mut next_utc_opt: Option<DateTime<Utc>> = None;
                                for day_offset in 1..=7 {
                                    let cand_date = local_today + ChronoDuration::days(day_offset);
                                    let day_name = match cand_date.weekday() {
                                        chrono::Weekday::Sun => "Sunday",
                                        chrono::Weekday::Mon => "Monday",
                                        chrono::Weekday::Tue => "Tuesday",
                                        chrono::Weekday::Wed => "Wednesday",
                                        chrono::Weekday::Thu => "Thursday",
                                        chrono::Weekday::Fri => "Friday",
                                        chrono::Weekday::Sat => "Saturday",
                                    };
                                    if sched_strs.iter().any(|s| s == "Daily" || s == day_name) {
                                        let cand_utc = local_date_time_to_utc(
                                            &tz,
                                            cand_date,
                                            canonical_time.0,
                                            canonical_time.1,
                                        );
                                        if cand_utc > now {
                                            next_utc_opt = Some(cand_utc);
                                            break;
                                        }
                                    }
                                }
                                let next_utc = next_utc_opt.unwrap_or_else(|| {
                                    local_date_time_to_utc(
                                        &tz,
                                        local_today + ChronoDuration::days(1),
                                        canonical_time.0,
                                        canonical_time.1,
                                    )
                                });
                                let next_dt = BsonDateTime::from_millis(next_utc.timestamp_millis());
                                let mut next_meta = meta.cloned().unwrap_or_default();
                                next_meta.insert("isMainReminder", true);
                                let ts = now_bson();
                                let _ = reminders_col
                                    .insert_one(doc! {
                                        "_id": ObjectId::new(),
                                        "userId": locked.get("userId").cloned().unwrap_or(Bson::Null),
                                        "entityType": "Routine",
                                        "entityId": eoid,
                                        "remindAt": next_dt,
                                        "notificationType": locked.get_str("notificationType").unwrap_or("in-app"),
                                        "status": "pending",
                                        "metadata": next_meta,
                                        "createdAt": ts,
                                        "updatedAt": ts,
                                    })
                                    .await;
                            }
                        }
                    }
                }
            }
        }
    }

    let now_epoch = now.timestamp();
    let prev_summary_epoch = state.last_daily_summary_epoch.load(Ordering::Relaxed);
    let should_run_summaries = filter_user_id.is_some() || now_epoch - prev_summary_epoch >= 60;
    if should_run_summaries {
        if filter_user_id.is_none() {
            state
                .last_daily_summary_epoch
                .store(now_epoch, Ordering::Relaxed);
        }
        let summary_res = process_daily_summaries(state, filter_user_id, None).await;
        let midnight_sent = summary_res
            .get("midnightSent")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;
        let morning_sent = summary_res
            .get("morningSent")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;
        sent_count += midnight_sent + morning_sent;
    }

    // Report earliest upcoming pending reminder (or 1000ms immediately if backlog >= limit)
    let next_due_in_ms: Option<i64> = if processed_count >= limit as usize {
        Some(1000)
    } else {
        let after_now = Utc::now();
        let mut next_query = doc! { "status": "pending" };
        if let Some(uid) = filter_user_id {
            if let Some(oid) = parse_oid(uid) {
                next_query.insert("$or", vec![doc! { "userId": oid }, doc! { "userId": uid }]);
            } else {
                next_query.insert("userId", uid);
            }
        }
        match reminders_col
            .find(next_query)
            .sort(doc! { "remindAt": 1 })
            .limit(1)
            .await
        {
            Ok(cursor) => {
                let docs: Vec<Document> = cursor.try_collect().await.unwrap_or_default();
                docs.first()
                    .and_then(|d| d.get_datetime("remindAt").ok())
                    .map(|dt| (dt.timestamp_millis() - after_now.timestamp_millis()).max(1000))
            }
            Err(_) => None,
        }
    };

    json!({
        "success": true,
        "processedCount": processed_count,
        "sentCount": sent_count,
        "nextDueInMs": next_due_in_ms,
        "errors": errors,
    })
}

async fn process_daily_summaries(
    state: &AppState,
    filter_user_id: Option<&str>,
    force_type: Option<&str>,
) -> Value {
    let mut errors: Vec<String> = Vec::new();
    let mut midnight_sent: usize = 0;
    let mut morning_sent: usize = 0;
    let now = Utc::now();

    let pref_query = if let Some(uid) = filter_user_id {
        oid_or_str_doc("userId", uid)
    } else {
        doc! {}
    };

    let preferences: Vec<Document> = match state
        .db
        .col("notificationpreferences")
        .find(pref_query)
        .await
    {
        Ok(c) => c.try_collect().await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };

    for pref in preferences {
        let user_id_str = get_id_string(&pref, "userId").unwrap_or_default();
        let Some(user_oid) = parse_oid(&user_id_str) else {
            continue;
        };

        let mut tz = pref.get_str("timezone").unwrap_or("UTC").to_string();
        if tz.is_empty() || tz == "UTC" {
            if let Some(utz) = get_user_timezone(&state.db, &user_id_str).await {
                if utz != "UTC" {
                    tz = utz;
                }
            }
        }

        let local_now = to_local_dt(now, &tz);
        let today_date_str = format_date_in_tz(now, &tz);
        let local_mins_now = (local_now.hour() * 60 + local_now.minute()) as i32;
        let push_enabled = pref.get_bool("pushEnabled").unwrap_or(false);

        let parse_hhmm = |s: &str, default_h: i32| -> i32 {
            let mut parts = s.split(':');
            let h = parts.next().and_then(|x| x.parse::<i32>().ok()).unwrap_or(default_h);
            let m = parts.next().and_then(|x| x.parse::<i32>().ok()).unwrap_or(0);
            h * 60 + m
        };

        // 1. Daily overview
        let overview_enabled = pref
            .get_document("dailyOverview")
            .ok()
            .and_then(|d| d.get_bool("enabled").ok())
            .unwrap_or(true);
        let target_overview_time = pref
            .get_document("dailyOverview")
            .ok()
            .and_then(|d| d.get_str("time").ok())
            .unwrap_or("00:00");
        let target_overview_mins = parse_hhmm(target_overview_time, 0);
        let is_overview_window = (local_mins_now >= target_overview_mins
            && local_mins_now < target_overview_mins + 300)
            || force_type == Some("MIDNIGHT_OVERVIEW")
            || force_type == Some("DAILY_OVERVIEW");

        if overview_enabled && is_overview_window {
            let key = format!("daily_overview_{user_id_str}_{today_date_str}");
            let existing = state
                .db
                .col("notifications")
                .find_one(doc! {
                    "userId": user_oid,
                    "$or": [
                        { "metadata.idempotencyKey": &key },
                        {
                            "type": "DAILY_SUMMARY",
                            "metadata.summaryType": "MIDNIGHT_OVERVIEW",
                            "metadata.summaryDate": &today_date_str,
                        }
                    ]
                })
                .await
                .ok()
                .flatten();

            if existing.is_none() {
                let (tasks_cnt, routines_cnt, reminders_cnt, high_prio_cnt, _first_time, _first_name) =
                    gather_day_overview(&state.db, user_oid, &tz, &today_date_str).await;
                let mut parts = Vec::new();
                if tasks_cnt > 0 {
                    parts.push(format!("{tasks_cnt} task{}", if tasks_cnt > 1 { "s" } else { "" }));
                }
                if routines_cnt > 0 {
                    parts.push(format!(
                        "{routines_cnt} routine{}",
                        if routines_cnt > 1 { "s" } else { "" }
                    ));
                }
                if reminders_cnt > 0 {
                    parts.push(format!(
                        "{reminders_cnt} reminder{}",
                        if reminders_cnt > 1 { "s" } else { "" }
                    ));
                }

                let mut body =
                    "Today you have a clear schedule planned. Take time to plan ahead or focus on your goals."
                        .to_string();
                if !parts.is_empty() {
                    body = format!("Today you have {} planned.", format_list_grammar(&parts));
                    if high_prio_cnt > 0 {
                        body.push_str(&format!(" ({high_prio_cnt} high priority)"));
                    }
                }
                let title = "Your Day Overview is Ready 🌙";
                let nid = ObjectId::new();
                let ts = now_bson();
                if state
                    .db
                    .col("notifications")
                    .insert_one(doc! {
                        "_id": nid,
                        "userId": user_oid,
                        "type": "DAILY_SUMMARY",
                        "title": title,
                        "body": &body,
                        "url": "/dashboard",
                        "entityType": "SYSTEM",
                        "scheduledAt": ts,
                        "sentAt": ts,
                        "status": "SENT",
                        "metadata": {
                            "idempotencyKey": &key,
                            "summaryType": "MIDNIGHT_OVERVIEW",
                            "summaryDate": &today_date_str,
                            "timezone": &tz,
                            "priority": "medium",
                            "taskCount": tasks_cnt as i64,
                            "routineCount": routines_cnt as i64,
                            "reminderCount": reminders_cnt as i64,
                        },
                        "createdAt": ts,
                        "updatedAt": ts,
                    })
                    .await
                    .is_ok()
                {
                    midnight_sent += 1;
                    let nid_str = nid.to_hex();
                    state.hub.notify_user(
                        &user_id_str,
                        json!({
                            "type": "DAILY_SUMMARY_CREATED",
                            "notificationId": nid_str,
                        }),
                    );
                    if push_enabled {
                        let _ = send_push_to_users(
                            &state.http,
                            &state.config,
                            &state.db,
                            std::slice::from_ref(&user_id_str),
                            title,
                            &body,
                            Some("/dashboard"),
                            Some("DAILY_SUMMARY"),
                            None,
                            Some(&nid_str),
                            Some(json!({ "notificationId": nid_str, "idempotencyKey": key })),
                        )
                        .await;
                    }
                }
            }
        }

        // 2. Morning summary
        let morning_enabled = pref
            .get_document("morningSummary")
            .ok()
            .and_then(|d| d.get_bool("enabled").ok())
            .unwrap_or(true);
        let target_morning_time = pref
            .get_document("morningSummary")
            .ok()
            .and_then(|d| d.get_str("time").ok())
            .unwrap_or("07:00");
        let target_morning_mins = parse_hhmm(target_morning_time, 7);
        let is_morning_window = (local_mins_now >= target_morning_mins
            && local_mins_now < target_morning_mins + 300)
            || force_type == Some("MORNING_SUMMARY");

        if morning_enabled && is_morning_window {
            let key = format!("morning_summary_{user_id_str}_{today_date_str}");
            let existing = state
                .db
                .col("notifications")
                .find_one(doc! {
                    "userId": user_oid,
                    "$or": [
                        { "metadata.idempotencyKey": &key },
                        {
                            "type": "MORNING_SUMMARY",
                            "metadata.summaryDate": &today_date_str,
                        }
                    ]
                })
                .await
                .ok()
                .flatten();

            if existing.is_none() {
                let (tasks_cnt, routines_cnt, reminders_cnt, high_prio_cnt, first_time, first_name) =
                    gather_day_overview(&state.db, user_oid, &tz, &today_date_str).await;
                let title = if first_name.is_empty() {
                    "Good morning ☀️".to_string()
                } else {
                    format!("Good morning, {first_name} ☀️")
                };

                let mut parts = Vec::new();
                if tasks_cnt > 0 {
                    parts.push(format!("{tasks_cnt} task{}", if tasks_cnt > 1 { "s" } else { "" }));
                }
                if routines_cnt > 0 {
                    parts.push(format!(
                        "{routines_cnt} routine{}",
                        if routines_cnt > 1 { "s" } else { "" }
                    ));
                }
                if reminders_cnt > 0 {
                    parts.push(format!(
                        "{reminders_cnt} reminder{}",
                        if reminders_cnt > 1 { "s" } else { "" }
                    ));
                }

                let body = if !parts.is_empty() {
                    let mut b = format!("Today: {}.", format_list_grammar(&parts));
                    if let Some(ft) = first_time {
                        b.push_str(&format!(" Start with your {ft} task."));
                    } else if high_prio_cnt > 0 {
                        b.push_str(&format!(
                            " {high_prio_cnt} high-priority item{} to tackle.",
                            if high_prio_cnt > 1 { "s" } else { "" }
                        ));
                    }
                    b
                } else {
                    "Your agenda is clear today. Have a productive and relaxing day!".to_string()
                };

                let nid = ObjectId::new();
                let ts = now_bson();
                if state
                    .db
                    .col("notifications")
                    .insert_one(doc! {
                        "_id": nid,
                        "userId": user_oid,
                        "type": "MORNING_SUMMARY",
                        "title": &title,
                        "body": &body,
                        "url": "/dashboard",
                        "entityType": "SYSTEM",
                        "scheduledAt": ts,
                        "sentAt": ts,
                        "status": "SENT",
                        "metadata": {
                            "idempotencyKey": &key,
                            "summaryType": "MORNING_SUMMARY",
                            "summaryDate": &today_date_str,
                            "timezone": &tz,
                            "priority": "medium",
                            "taskCount": tasks_cnt as i64,
                            "routinesCount": routines_cnt as i64,
                            "remindersCount": reminders_cnt as i64,
                        },
                        "createdAt": ts,
                        "updatedAt": ts,
                    })
                    .await
                    .is_ok()
                {
                    morning_sent += 1;
                    let nid_str = nid.to_hex();
                    state.hub.notify_user(
                        &user_id_str,
                        json!({
                            "type": "MORNING_SUMMARY_CREATED",
                            "notificationId": nid_str,
                        }),
                    );
                    if push_enabled {
                        let _ = send_push_to_users(
                            &state.http,
                            &state.config,
                            &state.db,
                            std::slice::from_ref(&user_id_str),
                            &title,
                            &body,
                            Some("/dashboard"),
                            Some("MORNING_SUMMARY"),
                            None,
                            Some(&nid_str),
                            Some(json!({ "notificationId": nid_str, "idempotencyKey": key })),
                        )
                        .await;
                    }
                }
            }
        }
    }

    let _ = &mut errors;
    json!({
        "midnightSent": midnight_sent,
        "morningSent": morning_sent,
        "errors": errors,
    })
}

async fn gather_day_overview(
    db: &Db,
    user_oid: ObjectId,
    tz: &str,
    today_date_str: &str,
) -> (usize, usize, usize, usize, Option<String>, String) {
    let tasks: Vec<Document> = match db
        .col("tasks")
        .find(doc! { "userId": user_oid, "isDeleted": { "$ne": true }, "status": { "$nin": ["Completed", "Cancelled"] } })
        .await
    {
        Ok(c) => c.try_collect().await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let routines: Vec<Document> = match db
        .col("routines")
        .find(doc! { "userId": user_oid, "isDeleted": { "$ne": true }, "isActive": true })
        .await
    {
        Ok(c) => c.try_collect().await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let reminders: Vec<Document> = match db
        .col("reminders")
        .find(doc! { "userId": user_oid, "status": "pending" })
        .await
    {
        Ok(c) => c.try_collect().await.unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let user_doc = db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "name": 1 })
        .await
        .ok()
        .flatten();
    let first_name = user_doc
        .as_ref()
        .and_then(|u| u.get_str("name").ok())
        .and_then(|n| n.split_whitespace().next())
        .unwrap_or("")
        .to_string();

    let tasks_today: Vec<&Document> = tasks
        .iter()
        .filter(|t| {
            t.get_datetime("dueDate")
                .ok()
                .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()))
                .map(|utc| format_date_in_tz(utc, tz) == today_date_str)
                .unwrap_or(false)
        })
        .collect();

    let high_prio = tasks_today
        .iter()
        .filter(|t| {
            let p = t.get_str("priority").unwrap_or("");
            p == "High" || p == "Urgent"
        })
        .count();

    let mut due_times: Vec<String> = tasks_today
        .iter()
        .filter_map(|t| t.get_str("dueTime").ok().filter(|s| !s.is_empty()).map(|s| s.to_string()))
        .collect();
    due_times.sort();
    let first_task_time = due_times.first().map(|s| format_time_display(s));

    let local_now = to_local_dt(Utc::now(), tz);
    let weekday_name = match local_now.weekday() {
        chrono::Weekday::Sun => "Sunday",
        chrono::Weekday::Mon => "Monday",
        chrono::Weekday::Tue => "Tuesday",
        chrono::Weekday::Wed => "Wednesday",
        chrono::Weekday::Thu => "Thursday",
        chrono::Weekday::Fri => "Friday",
        chrono::Weekday::Sat => "Saturday",
    };

    let routines_today = routines
        .iter()
        .filter(|r| match r.get_array("schedule") {
            Ok(arr) if !arr.is_empty() => arr.iter().any(|v| {
                let s = v.as_str().unwrap_or("");
                s == "Daily" || s == weekday_name
            }),
            _ => true,
        })
        .count();

    let reminders_today = reminders
        .iter()
        .filter(|r| {
            r.get_datetime("remindAt")
                .ok()
                .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()))
                .map(|utc| format_date_in_tz(utc, tz) == today_date_str)
                .unwrap_or(false)
        })
        .count();

    (
        tasks_today.len(),
        routines_today,
        reminders_today,
        high_prio,
        first_task_time,
        first_name,
    )
}

use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{AuthUser, OptionalAuthUser};
use crate::bson_helpers::{
    doc_to_json, docs_to_json, get_id_string, json_to_bson, now_bson, parse_oid,
};
use crate::error::{AppError, AppResult};
use crate::services::email::send_email;
use crate::services::fcm::send_fcm_push_to_tokens;
use crate::services::workspace::ensure_personal_workspace;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/support/tickets", get(list_my_tickets).post(create_ticket))
        .route(
            "/api/support/tickets/{id}",
            get(get_ticket).patch(patch_ticket),
        )
        .route("/api/support/tickets/{id}/messages", post(reply_to_ticket))
        .route("/api/contact", post(submit_contact))
        .route("/api/plans", get(get_public_plans))
        .route(
            "/api/upgrade-request",
            get(list_upgrade_requests)
                .post(submit_upgrade_request)
                .delete(cancel_upgrade_request),
        )
}

async fn require_active_user_doc(state: &AppState, user: &AuthUser) -> AppResult<Document> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let u = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    if u.get_bool("isSuspended").unwrap_or(false) {
        return Err(AppError::forbidden(
            "Your account has been suspended by administration.",
        ));
    }
    Ok(u)
}

#[allow(clippy::too_many_arguments)]
async fn notify_user_channels(
    state: &AppState,
    recipient_id: ObjectId,
    notif_type: &str,
    sse_type: &str,
    title: &str,
    body: &str,
    link: &str,
    entity_id: Option<&str>,
) {
    let nid = ObjectId::new();
    let now = now_bson();
    let _ = state
        .db
        .col("notifications")
        .insert_one(doc! {
            "_id": nid,
            "userId": recipient_id,
            "type": notif_type,
            "title": title,
            "body": body,
            "message": body,
            "url": link,
            "link": link,
            "status": "SENT",
            "sentAt": now,
            "isRead": false,
            "createdAt": now,
            "updatedAt": now,
        })
        .await;

    let uid_str = recipient_id.to_hex();
    state.hub.notify_user(
        &uid_str,
        json!({
            "type": sse_type,
            "notificationId": nid.to_hex(),
            "title": title,
            "message": body,
            "link": link,
        }),
    );

    if let Ok(cursor) = state
        .db
        .col("pushregistrations")
        .find(doc! { "userId": recipient_id, "provider": "fcm" })
        .await
    {
        if let Ok(regs) = cursor.try_collect::<Vec<Document>>().await {
            let tokens: Vec<String> = regs
                .iter()
                .filter_map(|r| r.get_str("token").ok().map(String::from))
                .filter(|t| !t.is_empty())
                .collect();
            if !tokens.is_empty() {
                let mut data = json!({ "type": sse_type });
                if let Some(eid) = entity_id {
                    data["entityId"] = json!(eid);
                }
                let _ = send_fcm_push_to_tokens(
                    &state.http,
                    &state.config,
                    &tokens,
                    title,
                    body,
                    Some(link),
                    data,
                )
                .await;
            }
        }
    }
}

async fn populate_ticket_users(state: &AppState, tickets: &[Document]) -> Vec<Value> {
    let mut uid_set: HashSet<ObjectId> = HashSet::new();
    for t in tickets {
        if let Ok(oid) = t.get_object_id("userId") {
            uid_set.insert(oid);
        }
        if let Ok(oid) = t.get_object_id("assignedTo") {
            uid_set.insert(oid);
        }
    }
    let oids: Vec<Bson> = uid_set.into_iter().map(Bson::ObjectId).collect();
    let mut user_map: HashMap<String, Value> = HashMap::new();
    if !oids.is_empty() {
        if let Ok(cursor) = state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": oids } })
            .await
        {
            if let Ok(users) = cursor.try_collect::<Vec<Document>>().await {
                for u in users {
                    if let Some(uid) = get_id_string(&u, "_id") {
                        user_map.insert(
                            uid.clone(),
                            json!({
                                "_id": uid,
                                "name": u.get_str("name").unwrap_or("User"),
                                "email": u.get_str("email").unwrap_or(""),
                                "avatarUrl": u.get_str("avatarUrl").ok(),
                                "avatarPublicId": u.get_str("avatarPublicId").ok(),
                                "image": u.get_str("image").ok(),
                                "accountType": u.get_str("accountType").unwrap_or("individual"),
                                "isSupportTeam": u.get_bool("isSupportTeam").unwrap_or(false),
                                "isPlatformAdmin": u.get_bool("isPlatformAdmin").unwrap_or(false),
                                "subscription": u.get("subscription").map(crate::bson_helpers::bson_to_json),
                            }),
                        );
                    }
                }
            }
        }
    }

    tickets
        .iter()
        .map(|t| {
            let mut val = doc_to_json(t);
            if let Some(obj) = val.as_object_mut() {
                if let Some(uid) = get_id_string(t, "userId") {
                    if let Some(ujson) = user_map.get(&uid) {
                        obj.insert("userId".to_string(), ujson.clone());
                    }
                }
                if let Some(aid) = get_id_string(t, "assignedTo") {
                    if let Some(ajson) = user_map.get(&aid) {
                        obj.insert("assignedTo".to_string(), ajson.clone());
                    }
                }
            }
            val
        })
        .collect()
}

// ============================================================================
// GET / POST /api/support/tickets
// ============================================================================

async fn list_my_tickets(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_doc = require_active_user_doc(&state, &user).await?;
    let user_oid = user_doc.get_object_id("_id").unwrap();
    let tickets_col = state.db.col("supporttickets");

    let docs: Vec<Document> = tickets_col
        .find(doc! { "userId": user_oid })
        .sort(doc! { "lastReplyAt": -1 })
        .await?
        .try_collect()
        .await?;

    let is_staff = user_doc.get_bool("isPlatformAdmin").unwrap_or(false)
        || user_doc.get_bool("isSupportTeam").unwrap_or(false);
    let unread_user = tickets_col
        .count_documents(doc! { "userId": user_oid, "userHasUnread": true })
        .await
        .unwrap_or(0);
    let unread_staff = if is_staff {
        tickets_col
            .count_documents(doc! {
                "staffHasUnread": true,
                "status": { "$in": ["open", "in_progress"] }
            })
            .await
            .unwrap_or(0)
    } else {
        0
    };

    let populated = populate_ticket_users(&state, &docs).await;
    Ok(Json(json!({
        "tickets": populated,
        "unreadSupportCount": unread_user,
        "staffUnreadSupportCount": unread_staff,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTicketBody {
    subject: String,
    category: Option<String>,
    priority: Option<String>,
    message: String,
    attachments: Option<Vec<Value>>,
}

async fn create_ticket(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateTicketBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let user_doc = require_active_user_doc(&state, &user).await?;
    let user_oid = user_doc.get_object_id("_id").unwrap();
    let subject = body.subject.trim();
    let message = body.message.trim();
    if subject.is_empty() || message.is_empty() {
        return Err(AppError::bad_request("Subject and message are required"));
    }

    let category = body
        .category
        .as_deref()
        .filter(|c| matches!(*c, "billing" | "technical" | "account" | "feature_request" | "general"))
        .unwrap_or("general");
    let priority = body
        .priority
        .as_deref()
        .filter(|p| matches!(*p, "low" | "medium" | "high" | "urgent"))
        .unwrap_or("medium");

    let tickets_col = state.db.col("supporttickets");
    let count = tickets_col.count_documents(doc! {}).await.unwrap_or(0);
    let ticket_number = format!("TICK-{}", 1000 + count + 1);
    let tid = ObjectId::new();
    let now = now_bson();
    let user_name = user_doc.get_str("name").unwrap_or("Customer").to_string();
    let is_admin = user_doc.get_bool("isPlatformAdmin").unwrap_or(false);
    let attachments_bson = body
        .attachments
        .map(|a| json_to_bson(&Value::Array(a)))
        .unwrap_or_else(|| Bson::Array(Vec::new()));

    let ticket_doc = doc! {
        "_id": tid,
        "ticketNumber": &ticket_number,
        "userId": user_oid,
        "subject": subject,
        "category": category,
        "priority": priority,
        "status": "open",
        "userHasUnread": false,
        "staffHasUnread": true,
        "messages": [{
            "_id": ObjectId::new(),
            "senderId": user_oid,
            "senderName": &user_name,
            "senderRole": if is_admin { "admin" } else { "user" },
            "message": message,
            "attachments": attachments_bson,
            "createdAt": now,
        }],
        "lastReplyAt": now,
        "createdAt": now,
        "updatedAt": now,
    };
    tickets_col.insert_one(ticket_doc).await?;

    // Notify support staff & admins non-blockingly
    let state_clone = state.clone();
    let tid_hex = tid.to_hex();
    let tnum = ticket_number.clone();
    let subj = subject.to_string();
    let prio_upper = priority.to_uppercase();
    tokio::spawn(async move {
        if let Ok(cursor) = state_clone
            .db
            .col("users")
            .find(doc! { "$or": [{ "isPlatformAdmin": true }, { "isSupportTeam": true }] })
            .await
        {
            if let Ok(agents) = cursor.try_collect::<Vec<Document>>().await {
                for agent in agents {
                    if let Ok(agent_oid) = agent.get_object_id("_id") {
                        notify_user_channels(
                            &state_clone,
                            agent_oid,
                            "SUPPORT_REPLY",
                            "support_new_ticket",
                            &format!("New Support Ticket [{tnum}]"),
                            &format!("{user_name} opened ticket: \"{subj}\" (Priority: {prio_upper})"),
                            "/dashboard/support/agent",
                            Some(&tid_hex),
                        )
                        .await;
                    }
                }
            }
        }
    });

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "ticketNumber": ticket_number,
            "ticketId": tid.to_hex(),
        })),
    ))
}

// ============================================================================
// GET / PATCH /api/support/tickets/{id}
// ============================================================================

async fn get_ticket(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let tid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid ticket ID"))?;

    let current_user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    let is_staff = current_user.get_bool("isPlatformAdmin").unwrap_or(false)
        || current_user.get_bool("isSupportTeam").unwrap_or(false);

    let ticket = state
        .db
        .col("supporttickets")
        .find_one(doc! { "_id": tid })
        .await?
        .ok_or_else(|| AppError::not_found("Ticket not found"))?;

    let is_owner = ticket.get_object_id("userId").ok() == Some(user_oid);
    if !is_owner && !is_staff {
        return Err(AppError::forbidden(
            "Access denied: You do not have permission to view this ticket",
        ));
    }

    let mut populated = populate_ticket_users(&state, &[ticket]).await;
    Ok(Json(populated.pop().unwrap_or(Value::Null)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchTicketBody {
    status: Option<String>,
    assigned_to: Option<Value>,
    claim: Option<bool>,
    mark_read: Option<bool>,
}

async fn patch_ticket(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchTicketBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let tid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid ticket ID"))?;

    let current_user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    let is_staff = current_user.get_bool("isPlatformAdmin").unwrap_or(false)
        || current_user.get_bool("isSupportTeam").unwrap_or(false);

    let ticket = state
        .db
        .col("supporttickets")
        .find_one(doc! { "_id": tid })
        .await?
        .ok_or_else(|| AppError::not_found("Ticket not found"))?;

    let is_owner = ticket.get_object_id("userId").ok() == Some(user_oid);
    if !is_owner && !is_staff {
        return Err(AppError::forbidden("Access denied"));
    }

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };
    let mut unset_doc = doc! {};

    if body.mark_read == Some(true) {
        if is_staff && !is_owner {
            set_doc.insert("staffHasUnread", false);
        } else if is_owner {
            set_doc.insert("userHasUnread", false);
        } else if is_staff {
            set_doc.insert("staffHasUnread", false);
        }
    }

    if body.status.is_some() || body.assigned_to.is_some() || body.claim == Some(true) {
        if !is_staff {
            return Err(AppError::forbidden("Support team access required"));
        }

        if let Some(ref st) = body.status {
            if !matches!(st.as_str(), "open" | "in_progress" | "resolved" | "closed") {
                return Err(AppError::bad_request("Invalid ticket status"));
            }
            set_doc.insert("status", st);
            if st == "resolved" {
                set_doc.insert("resolvedAt", now);
            } else if st == "closed" {
                set_doc.insert("closedAt", now);
            }
        }

        if body.claim == Some(true) {
            set_doc.insert("assignedTo", user_oid);
            if ticket.get_str("status").unwrap_or("open") == "open" && body.status.is_none() {
                set_doc.insert("status", "in_progress");
            }
        } else if let Some(ref assign_val) = body.assigned_to {
            match assign_val {
                Value::Null => {
                    unset_doc.insert("assignedTo", 1);
                }
                Value::String(agent_id_str) if !agent_id_str.trim().is_empty() => {
                    let agent_oid = parse_oid(agent_id_str)
                        .ok_or_else(|| AppError::bad_request("Invalid agent ID"))?;
                    let agent = state
                        .db
                        .col("users")
                        .find_one(doc! { "_id": agent_oid })
                        .await?
                        .ok_or_else(|| AppError::not_found("Agent user not found"))?;
                    let _ = agent;
                    set_doc.insert("assignedTo", agent_oid);
                    if ticket.get_str("status").unwrap_or("open") == "open" && body.status.is_none() {
                        set_doc.insert("status", "in_progress");
                    }
                    let tnum = ticket.get_str("ticketNumber").unwrap_or("");
                    let subj = ticket.get_str("subject").unwrap_or("");
                    let admin_name = current_user.get_str("name").unwrap_or("Admin");
                    notify_user_channels(
                        &state,
                        agent_oid,
                        "SYSTEM_ALERT",
                        "support_assigned",
                        &format!("Ticket Assigned: [{tnum}]"),
                        &format!("You were assigned to support ticket \"{subj}\" by {admin_name}"),
                        &format!("/admin?tab=support&ticketId={id}"),
                        Some(&id),
                    )
                    .await;
                }
                _ => {
                    unset_doc.insert("assignedTo", 1);
                }
            }
        }
    }

    let mut update = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update.insert("$unset", unset_doc);
    }

    let updated = state
        .db
        .col("supporttickets")
        .find_one_and_update(doc! { "_id": tid }, update)
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Ticket not found"))?;

    if let Some(ref st) = body.status {
        if st == "resolved" || st == "closed" {
            if let Ok(owner_oid) = updated.get_object_id("userId") {
                let tnum = updated.get_str("ticketNumber").unwrap_or("");
                let subj = updated.get_str("subject").unwrap_or("");
                let label = if st == "resolved" { "Resolved" } else { "Closed" };
                notify_user_channels(
                    &state,
                    owner_oid,
                    "SYSTEM_ALERT",
                    "support_status",
                    &format!("Ticket {label}: [{tnum}]"),
                    &format!("Your ticket \"{subj}\" has been marked as {st}. Thank you for using Manageo Support."),
                    "/dashboard/support",
                    Some(&id),
                )
                .await;
            }
        }
    }

    let mut populated = populate_ticket_users(&state, &[updated]).await;
    Ok(Json(json!({
        "success": true,
        "ticket": populated.pop().unwrap_or(Value::Null),
    })))
}

// ============================================================================
// POST /api/support/tickets/{id}/messages
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TicketReplyBody {
    message: String,
    attachments: Option<Vec<Value>>,
}

async fn reply_to_ticket(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<TicketReplyBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let tid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid ticket ID"))?;
    let msg_text = body.message.trim();
    if msg_text.is_empty() {
        return Err(AppError::bad_request("Reply message is required"));
    }

    let current_user = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;
    let ticket = state
        .db
        .col("supporttickets")
        .find_one(doc! { "_id": tid })
        .await?
        .ok_or_else(|| AppError::not_found("Ticket not found"))?;

    let is_owner = ticket.get_object_id("userId").ok() == Some(user_oid);
    let is_admin = current_user.get_bool("isPlatformAdmin").unwrap_or(false);
    let is_support = current_user.get_bool("isSupportTeam").unwrap_or(false);
    let is_staff = is_admin || is_support;

    if !is_owner && !is_staff {
        return Err(AppError::forbidden("Access denied"));
    }

    let sender_role = if is_admin {
        "admin"
    } else if is_support {
        "support"
    } else {
        "user"
    };
    let sender_name = current_user
        .get_str("name")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(if is_staff { "Support Specialist" } else { "User" })
        .to_string();

    let now = now_bson();
    let attachments_bson = body
        .attachments
        .map(|a| json_to_bson(&Value::Array(a)))
        .unwrap_or_else(|| Bson::Array(Vec::new()));

    let msg_doc = doc! {
        "_id": ObjectId::new(),
        "senderId": user_oid,
        "senderName": &sender_name,
        "senderRole": sender_role,
        "message": msg_text,
        "attachments": attachments_bson,
        "createdAt": now,
    };

    let current_status = ticket.get_str("status").unwrap_or("open");
    let mut set_doc = doc! {
        "lastReplyAt": now,
        "updatedAt": now,
    };
    if is_staff {
        set_doc.insert("userHasUnread", true);
        set_doc.insert("staffHasUnread", false);
        if current_status == "open" {
            set_doc.insert("status", "in_progress");
        }
    } else {
        set_doc.insert("staffHasUnread", true);
        set_doc.insert("userHasUnread", false);
        if current_status == "resolved" || current_status == "closed" {
            set_doc.insert("status", "open");
        }
    }

    let updated = state
        .db
        .col("supporttickets")
        .find_one_and_update(
            doc! { "_id": tid },
            doc! {
                "$push": { "messages": msg_doc },
                "$set": set_doc,
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Ticket not found"))?;

    let state_clone = state.clone();
    let msg_preview: String = msg_text.chars().take(80).collect();
    let msg_full = msg_text.to_string();
    let tnum = updated.get_str("ticketNumber").unwrap_or("").to_string();
    let subj = updated.get_str("subject").unwrap_or("").to_string();
    let tid_hex = tid.to_hex();

    if is_staff {
        if let Ok(recipient_oid) = updated.get_object_id("userId") {
            tokio::spawn(async move {
                notify_user_channels(
                    &state_clone,
                    recipient_oid,
                    "SUPPORT_REPLY",
                    "support_reply",
                    &format!("Reply on Support Ticket [{tnum}]"),
                    &format!("{sender_name} has replied: \"{msg_preview}...\""),
                    "/dashboard/support",
                    Some(&tid_hex),
                )
                .await;

                if let Ok(Some(rec)) = state_clone
                    .db
                    .col("users")
                    .find_one(doc! { "_id": recipient_oid })
                    .await
                {
                    if let Ok(email) = rec.get_str("email") {
                        let html = format!(
                            "<div style=\"font-family: sans-serif; padding: 20px;\">\
                            <h3>Update on Ticket #{tnum}</h3>\
                            <p><strong>Subject:</strong> {subj}</p>\
                            <p><strong>Response from {sender_name}:</strong></p>\
                            <div style=\"background: #f1f5f9; padding: 16px; border-radius: 8px; border-left: 4px solid #0284c7; margin: 16px 0;\">\
                            <p style=\"white-space: pre-wrap; margin: 0;\">{msg_full}</p>\
                            </div>\
                            <p><a href=\"{}/dashboard/support\" style=\"display: inline-block; padding: 10px 18px; background: #0284c7; color: white; text-decoration: none; border-radius: 6px; font-weight: bold;\">View Support Desk</a></p>\
                            </div>",
                            state_clone.config.app_url
                        );
                        let _ = send_email(
                            &state_clone.http,
                            &state_clone.config,
                            email,
                            &format!("Update on Ticket {tnum}: {subj}"),
                            &html,
                            None,
                        )
                        .await;
                    }
                }
            });
        }
    } else {
        let assigned_oid = updated.get_object_id("assignedTo").ok();
        tokio::spawn(async move {
            let mut targets = Vec::new();
            if let Some(aoid) = assigned_oid {
                targets.push(aoid);
            } else if let Ok(cursor) = state_clone
                .db
                .col("users")
                .find(doc! { "$or": [{ "isPlatformAdmin": true }, { "isSupportTeam": true }] })
                .await
            {
                if let Ok(staff) = cursor.try_collect::<Vec<Document>>().await {
                    for s in staff {
                        if let Ok(oid) = s.get_object_id("_id") {
                            targets.push(oid);
                        }
                    }
                }
            }
            for agent_oid in targets {
                notify_user_channels(
                    &state_clone,
                    agent_oid,
                    "SUPPORT_REPLY",
                    "support_customer_reply",
                    &format!("Customer replied on Ticket [{tnum}]"),
                    &format!("{sender_name} replied on \"{subj}\": \"{msg_preview}\""),
                    "/dashboard/support/agent",
                    Some(&tid_hex),
                )
                .await;
            }
        });
    }

    let mut populated = populate_ticket_users(&state, &[updated]).await;
    Ok(Json(json!({
        "success": true,
        "ticket": populated.pop().unwrap_or(Value::Null),
    })))
}

// ============================================================================
// POST /api/contact
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContactBody {
    name: String,
    email: String,
    phone: Option<String>,
    subject: Option<String>,
    message: String,
}

async fn submit_contact(
    State(state): State<AppState>,
    Json(body): Json<ContactBody>,
) -> AppResult<Json<Value>> {
    let name = body.name.trim();
    let email = body.email.trim();
    let message = body.message.trim();
    if name.is_empty() || email.is_empty() || message.is_empty() {
        return Err(AppError::bad_request(
            "Please fill out all required fields.",
        ));
    }

    let subject = body
        .subject
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("Inquiry from Manageo Contact Form");
    let phone = body
        .phone
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "name": name,
        "email": email,
        "subject": subject,
        "message": message,
        "status": "unread",
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(p) = phone {
        doc.insert("phone", p);
    }
    state.db.col("contactmessages").insert_one(doc).await?;

    let receiver = if !state.config.contact_receiver_email.is_empty() {
        state.config.contact_receiver_email.clone()
    } else if !state.config.resend_sender_email.is_empty() {
        state.config.resend_sender_email.clone()
    } else {
        "axiomixs@gmail.com".to_string()
    };

    let html = format!(
        "<div style=\"font-family: sans-serif; padding: 20px; color: #1e293b;\">\
        <h2 style=\"color: #0284c7;\">New Contact Message on Manageo</h2>\
        <p><strong>Name:</strong> {name}</p>\
        <p><strong>Email:</strong> {email}</p>\
        <p><strong>Phone:</strong> {}</p>\
        <p><strong>Subject:</strong> {subject}</p>\
        <hr style=\"border: 0; border-top: 1px solid #e2e8f0; margin: 16px 0;\" />\
        <p><strong>Message:</strong></p>\
        <p style=\"background: #f8fafc; padding: 12px; border-radius: 8px;\">{}</p>\
        <p style=\"font-size: 12px; color: #64748b; margin-top: 20px;\">This message has also been saved to your Manageo Admin Panel.</p>\
        </div>",
        phone.unwrap_or("N/A"),
        message.replace('\n', "<br>")
    );

    let _ = send_email(
        &state.http,
        &state.config,
        &receiver,
        &format!("Contact Form: {subject}"),
        &html,
        None,
    )
    .await;

    Ok(Json(json!({
        "success": true,
        "message": "Your message has been received! Our team will get back to you shortly."
    })))
}

// ============================================================================
// GET /api/plans
// ============================================================================

pub async fn ensure_default_plans(db: &crate::db::Db) -> AppResult<()> {
    let plans_col = db.col("platformplans");
    let count = plans_col.count_documents(doc! {}).await.unwrap_or(0);
    if count == 0 {
        let now = now_bson();
        let defaults = vec![
            doc! {
                "_id": ObjectId::new(),
                "slug": "free",
                "name": "Starter",
                "price": "$0",
                "priceNum": 0.0_f64,
                "period": "/mo",
                "description": "Complete Manageo for individuals organizing daily life, habits, and tasks.",
                "target": "individual",
                "maxMembers": 5_i32,
                "maxCustomSections": 3_i32,
                "maxStorageMB": 100_i32,
                "featureLabels": [
                    "Full Manageo (Tasks, Routines, Notes, Ideas)",
                    "Personal Money & AES-256 Encrypted Vault",
                    "Up to 3 Custom Sections",
                    "Up to 5 Workspace Collaborators (Early Access)",
                    "100 MB Cloud Storage",
                ],
                "isCustom": false,
                "isActive": true,
                "sortOrder": 1_i32,
                "createdAt": now,
                "updatedAt": now,
            },
            doc! {
                "_id": ObjectId::new(),
                "slug": "pro",
                "name": "Professional",
                "price": "$3.69",
                "priceNum": 3.69_f64,
                "period": "/mo",
                "description": "Designed for team owners and power users who need advanced collaboration and custom workflows.",
                "target": "team",
                "maxMembers": 10_i32,
                "maxCustomSections": 10_i32,
                "maxStorageMB": 5120_i32,
                "featureLabels": [
                    "Everything in Starter",
                    "Up to 10 Custom Database Sections",
                    "Up to 10 Team Members with Role Management",
                    "Team Dashboards & Shared Workspaces",
                    "5 GB Cloud Document & Asset Storage",
                    "Priority Email Support",
                ],
                "isCustom": false,
                "isActive": true,
                "sortOrder": 2_i32,
                "createdAt": now,
                "updatedAt": now,
            },
            doc! {
                "_id": ObjectId::new(),
                "slug": "enterprise",
                "name": "Enterprise",
                "price": "Custom",
                "priceNum": 0.0_f64,
                "period": "",
                "description": "High-scale workspace governance, unlimited teams, custom limits, and enterprise SLA.",
                "target": "enterprise",
                "maxMembers": 99999_i32,
                "maxCustomSections": 100_i32,
                "maxStorageMB": 51200_i32,
                "featureLabels": [
                    "Everything in Professional",
                    "Up to 100 Custom Sections",
                    "Unlimited Workspace Members",
                    "Advanced Access Logs & Audit Trails",
                    "50 GB Storage with Custom Retention",
                    "Dedicated Account Management",
                ],
                "isCustom": false,
                "isActive": true,
                "sortOrder": 3_i32,
                "createdAt": now,
                "updatedAt": now,
            },
        ];
        let _ = plans_col.insert_many(defaults).await;
    }
    Ok(())
}

async fn get_public_plans(State(state): State<AppState>) -> AppResult<Json<Value>> {
    ensure_default_plans(&state.db).await?;

    let plans: Vec<Document> = state
        .db
        .col("platformplans")
        .find(doc! { "isActive": true })
        .sort(doc! { "sortOrder": 1, "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    let customizer = state
        .db
        .col("customizerconfigs")
        .find_one(doc! { "key": "default" })
        .await?
        .map(|d| doc_to_json(&d))
        .unwrap_or_else(|| {
            json!({
                "key": "default",
                "basePrice": 4.99,
                "baseIncludedSections": 3,
                "pricePerSection": 0.40,
                "baseIncludedMembers": 1,
                "pricePerMember": 1.50,
                "baseIncludedStorageGB": 1,
                "pricePerGBStorage": 0.25,
            })
        });

    Ok(Json(json!({
        "plans": docs_to_json(&plans),
        "customizerConfig": customizer,
    })))
}

// ============================================================================
// GET / POST / DELETE /api/upgrade-request
// ============================================================================

async fn list_upgrade_requests(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let docs: Vec<Document> = state
        .db
        .col("upgraderequests")
        .find(doc! { "requestedBy": user_oid })
        .sort(doc! { "createdAt": -1 })
        .limit(15)
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({ "requests": docs_to_json(&docs) })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpgradeRequestBody {
    name: Option<String>,
    email: Option<String>,
    company: Option<String>,
    plan: Option<String>,
    requested_plan: Option<String>,
    note: Option<String>,
    custom_details: Option<Value>,
    price: Option<String>,
    price_num: Option<f64>,
    billing_cycle: Option<String>,
}

async fn submit_upgrade_request(
    State(state): State<AppState>,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    Json(body): Json<UpgradeRequestBody>,
) -> Response {
    let raw_name = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| maybe_user.as_ref().map(|u| u.name.clone()))
        .unwrap_or_default();
    let raw_email = body
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| maybe_user.as_ref().map(|u| u.email.clone()))
        .unwrap_or_default();
    let name = raw_name.as_str();
    let email = raw_email.as_str();
    if name.is_empty() || email.is_empty() {
        return AppError::bad_request("Name and email are required").into_response();
    }

    let user_doc = if let Some(ref au) = maybe_user {
        if let Some(oid) = parse_oid(&au.id) {
            state.db.col("users").find_one(doc! { "_id": oid }).await.ok().flatten()
        } else {
            None
        }
    } else {
        state
            .db
            .col("users")
            .find_one(doc! { "email": email.to_lowercase() })
            .await
            .ok()
            .flatten()
    };

    let mut workspace_oid: Option<ObjectId> = None;
    let mut user_oid_opt: Option<ObjectId> = None;
    if let Some(ref u) = user_doc {
        if let Ok(uoid) = u.get_object_id("_id") {
            user_oid_opt = Some(uoid);
            if let Ok(Some(owned)) = state.db.col("workspaces").find_one(doc! { "ownerId": uoid }).await {
                workspace_oid = owned.get_object_id("_id").ok();
            } else if let Ok(Some(mem)) = state
                .db
                .col("workspacememberships")
                .find_one(doc! { "userId": uoid, "status": { "$ne": "suspended" } })
                .await
            {
                workspace_oid = mem.get_object_id("workspaceId").ok();
            } else if let Ok(personal) = ensure_personal_workspace(&state.db, &uoid.to_hex()).await {
                workspace_oid = personal.get_object_id("_id").ok();
            }
        }
    }

    let requested_plan = body
        .plan
        .as_deref()
        .or(body.requested_plan.as_deref())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "pro".to_string());

    let mut final_price = body.price.clone().unwrap_or_else(|| "$0".to_string());
    let mut final_price_num = body.price_num.unwrap_or(0.0);

    if final_price_num == 0.0 {
        if let Some(est) = body
            .custom_details
            .as_ref()
            .and_then(|cd| cd.get("estimatedPrice"))
            .and_then(|v| {
                v.as_f64()
                    .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
            })
        {
            final_price_num = est;
            final_price = format!("${est:.2}");
        } else {
            let p_lower = requested_plan.to_lowercase();
            if p_lower.contains("pro") || p_lower.contains("professional") {
                final_price = "$3.69".to_string();
                final_price_num = 3.69;
            } else if p_lower.contains("enterprise") {
                final_price = "$49.00".to_string();
                final_price_num = 49.0;
            } else if let Some(idx) = requested_plan.find('$') {
                let num_str: String = requested_plan[idx + 1..]
                    .chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '.')
                    .collect();
                if let Ok(parsed_num) = num_str.parse::<f64>() {
                    final_price_num = parsed_num;
                    final_price = format!("${parsed_num:.2}");
                }
            }
        }
    }

    if let (Some(uoid), Some(wsoid)) = (user_oid_opt, workspace_oid) {
        if let Ok(Some(existing)) = state
            .db
            .col("upgraderequests")
            .find_one(doc! { "requestedBy": uoid, "status": "pending" })
            .await
        {
            if existing
                .get_str("requestedPlan")
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case(&requested_plan)
            {
                return (
                    StatusCode::CONFLICT,
                    Json(json!({
                        "error": "You already have a pending upgrade request for this plan. Review it below or cancel it to submit an updated request."
                    })),
                )
                    .into_response();
            }
        }

        let company_str = body.company.as_deref().unwrap_or("N/A");
        let note_str = body.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let admin_notes = match (&body.custom_details, note_str) {
            (Some(cd), Some(n)) => format!("Company: {company_str} | Note: {n} | Custom Specs: {cd}"),
            (Some(cd), None) => format!("Company: {company_str} | Custom Specs: {cd}"),
            (None, Some(n)) => format!("Company: {company_str} | Note: {n}"),
            (None, None) => format!("Company: {company_str}"),
        };
        let now = now_bson();
        let req_doc = doc! {
            "_id": ObjectId::new(),
            "workspaceId": wsoid,
            "requestedBy": uoid,
            "requestedPlan": &requested_plan,
            "price": &final_price,
            "priceNum": final_price_num,
            "billingCycle": body.billing_cycle.as_deref().unwrap_or("monthly"),
            "status": "pending",
            "adminNotes": admin_notes,
            "createdAt": now,
            "updatedAt": now,
        };
        let _ = state.db.col("upgraderequests").insert_one(req_doc.clone()).await;

        let receiver = if !state.config.contact_receiver_email.is_empty() {
            state.config.contact_receiver_email.clone()
        } else if !state.config.resend_sender_email.is_empty() {
            state.config.resend_sender_email.clone()
        } else {
            "axiomixs@gmail.com".to_string()
        };
        let html = format!(
            "<h2>New Subscription Upgrade Request</h2>\
            <p>A user has requested an upgrade on Manageo:</p>\
            <ul>\
              <li><strong>Name:</strong> {name}</li>\
              <li><strong>Email:</strong> {email}</li>\
              <li><strong>Company:</strong> {company_str}</li>\
              <li><strong>Requested Plan:</strong> {requested_plan}</li>\
            </ul>\
            <p>You can review and approve this directly from the Manageo Admin Panel.</p>"
        );
        let _ = send_email(
            &state.http,
            &state.config,
            &receiver,
            &format!("Upgrade Request: {requested_plan} from {name}"),
            &html,
            None,
        )
        .await;

        return (
            StatusCode::OK,
            Json(json!({
                "message": "Upgrade request submitted successfully! Admin will review.",
                "request": doc_to_json(&req_doc),
            })),
        )
            .into_response();
    }

    (
        StatusCode::OK,
        Json(json!({
            "message": "Upgrade request submitted successfully! Admin will review."
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
struct CancelUpgradeQuery {
    id: Option<String>,
}

async fn cancel_upgrade_request(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<CancelUpgradeQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let req_id = q
        .id
        .as_deref()
        .and_then(parse_oid)
        .ok_or_else(|| AppError::bad_request("Invalid request ID"))?;

    let deleted = state
        .db
        .col("upgraderequests")
        .find_one_and_delete(doc! {
            "_id": req_id,
            "requestedBy": user_oid,
            "status": "pending",
        })
        .await?;

    if deleted.is_none() {
        return Err(AppError::not_found("Pending upgrade request not found"));
    }

    Ok(Json(json!({ "deleted": true, "id": req_id.to_hex() })))
}

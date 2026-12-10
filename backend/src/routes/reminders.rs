use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, Duration, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, docs_to_json, json_to_bson, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

const REMINDER_ENTITY_TYPES: &[&str] = &[
    "Task",
    "Event",
    "Habit",
    "Goal",
    "Subscription",
    "Document",
    "CustomRecord",
    "Routine",
    "Idea",
    "FinancialReminder",
];
const REMINDER_STATUSES: &[&str] = &["pending", "processing", "sent", "dismissed"];
const REMINDER_NOTIFY_TYPES: &[&str] = &["email", "push", "in-app"];

const GOAL_STATUSES: &[&str] = &["Not Started", "In Progress", "Achieved", "Abandoned"];
const GOAL_TYPES: &[&str] = &["Personal", "Financial", "Health", "Career"];

const HABIT_FREQUENCIES: &[&str] = &["Daily", "Weekly", "Monthly", "Custom"];
const HABIT_LOG_STATUSES: &[&str] = &["completed", "skipped", "failed"];

const PROJECT_STATUSES: &[&str] = &["Planning", "Active", "On Hold", "Completed", "Archived"];
const PROJECT_PRIORITIES: &[&str] = &["Low", "Medium", "High"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/reminders", get(list_reminders).post(create_reminder))
        .route(
            "/api/reminders/{id}",
            patch(update_reminder).delete(delete_reminder),
        )
        .route(
            "/api/calendar-events",
            get(list_calendar_events).post(create_calendar_event),
        )
        .route(
            "/api/calendar-events/{id}",
            patch(update_calendar_event).delete(delete_calendar_event),
        )
        .route("/api/goals", get(list_goals).post(create_goal))
        .route("/api/goals/{id}", patch(update_goal).delete(delete_goal))
        .route("/api/habits", get(list_habits).post(create_habit))
        .route("/api/habits/{id}", patch(update_habit).delete(delete_habit))
        .route("/api/projects", get(list_projects).post(create_project))
        .route(
            "/api/projects/{id}",
            patch(update_project).delete(delete_project),
        )
        .route("/api/contacts", get(list_contacts).post(create_contact))
        .route(
            "/api/contacts/{id}",
            patch(update_contact).delete(delete_contact),
        )
}

fn parse_flexible_date(raw: &str) -> Option<BsonDateTime> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
    }
    if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
            return Some(BsonDateTime::from_millis(
                Utc.from_utc_datetime(&ndt).timestamp_millis(),
            ));
        }
    }
    None
}

async fn soft_delete_user_item(
    db: &Db,
    col_name: &str,
    entity_type: &str,
    module_name: &str,
    item_oid: ObjectId,
    user_oid: ObjectId,
) -> AppResult<()> {
    let filter = doc! {
        "$and": [
            { "_id": item_oid, "isDeleted": { "$ne": true } },
            oid_or_str_doc("userId", &user_oid.to_hex())
        ]
    };
    let existing = db
        .col(col_name)
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found(format!("{entity_type} not found")))?;

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = existing
        .get_str("title")
        .or_else(|_| existing.get_str("name"))
        .unwrap_or(entity_type)
        .to_string();

    db.col(col_name)
        .update_one(
            doc! { "_id": item_oid },
            doc! {
                "$set": {
                    "isDeleted": true,
                    "deletedAt": now,
                    "purgeAt": purge_at,
                    "deletedBy": user_oid,
                    "deletionBatchId": &batch_id,
                    "originalState": doc! {},
                    "updatedAt": now,
                }
            },
        )
        .await?;

    db.col("trashitems")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "entityType": entity_type,
            "entityId": item_oid,
            "title": title,
            "module": module_name,
            "deletedAt": now,
            "purgeAt": purge_at,
            "deletedBy": user_oid,
            "deletionBatchId": &batch_id,
            "status": "active",
            "attachments": [],
            "metadata": doc! {},
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    Ok(())
}

// =========================================================================
// 1. Reminders (/api/reminders)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ReminderListQuery {
    status: Option<String>,
    entity_type: Option<String>,
    entity_id: Option<String>,
    upcoming_hours: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateReminderBody {
    entity_type: String,
    entity_id: String,
    remind_at: String,
    repeat_rule: Option<String>,
    notification_type: Option<String>,
    metadata: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateReminderBody {
    status: Option<String>,
    remind_at: Option<String>,
    repeat_rule: Option<Value>,
    notification_type: Option<String>,
    metadata: Option<Value>,
}

async fn list_reminders(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ReminderListQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![oid_or_str_doc("userId", &user.id)];

    if let Some(status) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        and_clauses.push(doc! { "status": status });
    }
    if let Some(et) = query.entity_type.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "entityType": et });
    }
    if let Some(eid) = query.entity_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(oid_or_str_doc("entityId", eid));
    }
    if let Some(hours) = query.upcoming_hours.filter(|h| *h > 0) {
        let cutoff = Utc::now() + Duration::hours(hours);
        and_clauses.push(doc! {
            "remindAt": { "$lte": BsonDateTime::from_millis(cutoff.timestamp_millis()) }
        });
    }

    let docs: Vec<Document> = state
        .db
        .col("reminders")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "remindAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "reminders": docs_to_json(&docs)
    })))
}

async fn create_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateReminderBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    if !REMINDER_ENTITY_TYPES.contains(&body.entity_type.as_str()) {
        return Err(AppError::bad_request("Invalid entityType"));
    }
    let entity_oid = parse_oid(&body.entity_id).ok_or_else(|| AppError::bad_request("Invalid entityId"))?;
    let remind_at = parse_flexible_date(&body.remind_at)
        .ok_or_else(|| AppError::bad_request("Invalid remindAt date"))?;
    let notif_type = body.notification_type.as_deref().unwrap_or("in-app");
    if !REMINDER_NOTIFY_TYPES.contains(&notif_type) {
        return Err(AppError::bad_request("Invalid notificationType"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let mut rem_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "entityType": &body.entity_type,
        "entityId": entity_oid,
        "remindAt": remind_at,
        "status": "pending",
        "notificationType": notif_type,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(rr) = &body.repeat_rule {
        rem_doc.insert("repeatRule", rr);
    }
    if let Some(meta) = &body.metadata {
        rem_doc.insert("metadata", json_to_bson(meta));
    }

    state.db.col("reminders").insert_one(rem_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "reminder": doc_to_json(&rem_doc)
        })),
    ))
}

async fn update_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateReminderBody>,
) -> AppResult<Json<Value>> {
    let rem_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid reminder ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(status) = &body.status {
        if !REMINDER_STATUSES.contains(&status.as_str()) {
            return Err(AppError::bad_request("Invalid status"));
        }
        set_doc.insert("status", status);
    }
    if let Some(ra) = &body.remind_at {
        let dt = parse_flexible_date(ra).ok_or_else(|| AppError::bad_request("Invalid remindAt"))?;
        set_doc.insert("remindAt", dt);
    }
    if let Some(rr) = &body.repeat_rule {
        set_doc.insert("repeatRule", json_to_bson(rr));
    }
    if let Some(nt) = &body.notification_type {
        if !REMINDER_NOTIFY_TYPES.contains(&nt.as_str()) {
            return Err(AppError::bad_request("Invalid notificationType"));
        }
        set_doc.insert("notificationType", nt);
    }
    if let Some(meta) = &body.metadata {
        set_doc.insert("metadata", json_to_bson(meta));
    }

    let filter = doc! {
        "$and": [
            { "_id": rem_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("reminders")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Reminder not found"))?;

    Ok(Json(json!({
        "success": true,
        "reminder": doc_to_json(&updated)
    })))
}

async fn delete_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let rem_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid reminder ID"))?;
    let filter = doc! {
        "$and": [
            { "_id": rem_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };
    let res = state.db.col("reminders").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Reminder not found"));
    }
    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 2. Calendar Events (/api/calendar-events)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CalendarQuery {
    start: Option<String>,
    end: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCalendarEventBody {
    title: String,
    description: Option<String>,
    start_at: String,
    end_at: String,
    all_day: Option<bool>,
    location: Option<String>,
    recurrence: Option<String>,
    related_task_id: Option<String>,
    related_project_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCalendarEventBody {
    title: Option<String>,
    description: Option<Value>,
    start_at: Option<String>,
    end_at: Option<String>,
    all_day: Option<bool>,
    location: Option<Value>,
    recurrence: Option<Value>,
    related_task_id: Option<Value>,
    related_project_id: Option<Value>,
}

async fn list_calendar_events(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<CalendarQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![
        oid_or_str_doc("userId", &user.id),
        doc! { "isDeleted": { "$ne": true } },
    ];
    if let Some(s) = query.start.as_deref().and_then(parse_flexible_date) {
        and_clauses.push(doc! { "endAt": { "$gte": s } });
    }
    if let Some(e) = query.end.as_deref().and_then(parse_flexible_date) {
        and_clauses.push(doc! { "startAt": { "$lte": e } });
    }

    let docs: Vec<Document> = state
        .db
        .col("calendarevents")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "startAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "events": docs_to_json(&docs)
    })))
}

async fn create_calendar_event(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateCalendarEventBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::bad_request("Event title is required"));
    }
    let start_at = parse_flexible_date(&body.start_at)
        .ok_or_else(|| AppError::bad_request("Invalid startAt"))?;
    let end_at = parse_flexible_date(&body.end_at)
        .ok_or_else(|| AppError::bad_request("Invalid endAt"))?;

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let mut ev_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "title": title,
        "startAt": start_at,
        "endAt": end_at,
        "allDay": body.all_day.unwrap_or(false),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(desc) = &body.description {
        ev_doc.insert("description", desc);
    }
    if let Some(loc) = &body.location {
        ev_doc.insert("location", loc);
    }
    if let Some(rec) = &body.recurrence {
        ev_doc.insert("recurrence", rec);
    }
    if let Some(tid) = body.related_task_id.as_deref().and_then(parse_oid) {
        ev_doc.insert("relatedTaskId", tid);
    }
    if let Some(pid) = body.related_project_id.as_deref().and_then(parse_oid) {
        ev_doc.insert("relatedProjectId", pid);
    }

    state.db.col("calendarevents").insert_one(ev_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "event": doc_to_json(&ev_doc)
        })),
    ))
}

async fn update_calendar_event(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateCalendarEventBody>,
) -> AppResult<Json<Value>> {
    let ev_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid event ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(title) = &body.title {
        let t = title.trim();
        if t.is_empty() {
            return Err(AppError::bad_request("Title cannot be empty"));
        }
        set_doc.insert("title", t);
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(sa) = &body.start_at {
        let dt = parse_flexible_date(sa).ok_or_else(|| AppError::bad_request("Invalid startAt"))?;
        set_doc.insert("startAt", dt);
    }
    if let Some(ea) = &body.end_at {
        let dt = parse_flexible_date(ea).ok_or_else(|| AppError::bad_request("Invalid endAt"))?;
        set_doc.insert("endAt", dt);
    }
    if let Some(ad) = body.all_day {
        set_doc.insert("allDay", ad);
    }
    if let Some(loc) = &body.location {
        set_doc.insert("location", json_to_bson(loc));
    }
    if let Some(rec) = &body.recurrence {
        set_doc.insert("recurrence", json_to_bson(rec));
    }
    if let Some(tid) = &body.related_task_id {
        match tid {
            Value::Null => {
                set_doc.insert("relatedTaskId", Bson::Null);
            }
            Value::String(s) if !s.trim().is_empty() => {
                let oid = parse_oid(s).ok_or_else(|| AppError::bad_request("Invalid relatedTaskId"))?;
                set_doc.insert("relatedTaskId", oid);
            }
            _ => {
                set_doc.insert("relatedTaskId", Bson::Null);
            }
        }
    }
    if let Some(pid) = &body.related_project_id {
        match pid {
            Value::Null => {
                set_doc.insert("relatedProjectId", Bson::Null);
            }
            Value::String(s) if !s.trim().is_empty() => {
                let oid = parse_oid(s).ok_or_else(|| AppError::bad_request("Invalid relatedProjectId"))?;
                set_doc.insert("relatedProjectId", oid);
            }
            _ => {
                set_doc.insert("relatedProjectId", Bson::Null);
            }
        }
    }

    let filter = doc! {
        "$and": [
            { "_id": ev_oid, "isDeleted": { "$ne": true } },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("calendarevents")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Calendar event not found"))?;

    Ok(Json(json!({
        "success": true,
        "event": doc_to_json(&updated)
    })))
}

async fn delete_calendar_event(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let ev_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid event ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    soft_delete_user_item(
        &state.db,
        "calendarevents",
        "CalendarEvent",
        "Calendar",
        ev_oid,
        user_oid,
    )
    .await?;
    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 3. Goals (/api/goals)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
struct GoalQuery {
    status: Option<String>,
    #[serde(rename = "type")]
    goal_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateGoalBody {
    title: String,
    description: Option<String>,
    target_date: Option<String>,
    status: Option<String>,
    progress: Option<f64>,
    #[serde(rename = "type")]
    goal_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateGoalBody {
    title: Option<String>,
    description: Option<Value>,
    target_date: Option<Value>,
    status: Option<String>,
    progress: Option<f64>,
    #[serde(rename = "type")]
    goal_type: Option<String>,
}

async fn list_goals(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<GoalQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![oid_or_str_doc("userId", &user.id)];
    if let Some(st) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "status": st });
    }
    if let Some(gt) = query.goal_type.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "type": gt });
    }

    let docs: Vec<Document> = state
        .db
        .col("goals")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "goals": docs_to_json(&docs)
    })))
}

async fn create_goal(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateGoalBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() {
        return Err(AppError::bad_request("Goal title is required"));
    }
    let status = body.status.as_deref().unwrap_or("Not Started");
    if !GOAL_STATUSES.contains(&status) {
        return Err(AppError::bad_request("Invalid goal status"));
    }
    let goal_type = body.goal_type.as_deref().unwrap_or("Personal");
    if !GOAL_TYPES.contains(&goal_type) {
        return Err(AppError::bad_request("Invalid goal type"));
    }
    let progress = body.progress.unwrap_or(0.0).clamp(0.0, 100.0);

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let mut goal_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "title": title,
        "status": status,
        "progress": progress,
        "type": goal_type,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(desc) = &body.description {
        goal_doc.insert("description", desc);
    }
    if let Some(td) = body.target_date.as_deref().and_then(parse_flexible_date) {
        goal_doc.insert("targetDate", td);
    }

    state.db.col("goals").insert_one(goal_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "goal": doc_to_json(&goal_doc)
        })),
    ))
}

async fn update_goal(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateGoalBody>,
) -> AppResult<Json<Value>> {
    let goal_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid goal ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(title) = &body.title {
        let t = title.trim();
        if t.is_empty() {
            return Err(AppError::bad_request("Goal title cannot be empty"));
        }
        set_doc.insert("title", t);
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(td) = &body.target_date {
        match td {
            Value::Null => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s).ok_or_else(|| AppError::bad_request("Invalid targetDate"))?;
                set_doc.insert("targetDate", dt);
            }
            _ => {}
        }
    }
    if let Some(st) = &body.status {
        if !GOAL_STATUSES.contains(&st.as_str()) {
            return Err(AppError::bad_request("Invalid goal status"));
        }
        set_doc.insert("status", st);
    }
    if let Some(prog) = body.progress {
        set_doc.insert("progress", prog.clamp(0.0, 100.0));
    }
    if let Some(gt) = &body.goal_type {
        if !GOAL_TYPES.contains(&gt.as_str()) {
            return Err(AppError::bad_request("Invalid goal type"));
        }
        set_doc.insert("type", gt);
    }

    let filter = doc! {
        "$and": [
            { "_id": goal_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("goals")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Goal not found"))?;

    Ok(Json(json!({
        "success": true,
        "goal": doc_to_json(&updated)
    })))
}

async fn delete_goal(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let goal_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid goal ID"))?;
    let filter = doc! {
        "$and": [
            { "_id": goal_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };
    let res = state.db.col("goals").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Goal not found"));
    }
    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 4. Habits (/api/habits)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct HabitQuery {
    is_active: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HabitLogInput {
    date: String,
    status: String,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateHabitBody {
    name: String,
    description: Option<String>,
    frequency: Option<String>,
    custom_days: Option<Vec<i32>>,
    logs: Option<Vec<HabitLogInput>>,
    is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateHabitBody {
    name: Option<String>,
    description: Option<Value>,
    frequency: Option<String>,
    custom_days: Option<Vec<i32>>,
    logs: Option<Vec<HabitLogInput>>,
    log: Option<HabitLogInput>,
    is_active: Option<bool>,
}

fn habit_log_to_bson(log: &HabitLogInput) -> AppResult<Bson> {
    if !HABIT_LOG_STATUSES.contains(&log.status.as_str()) {
        return Err(AppError::bad_request("Invalid habit log status"));
    }
    let dt = parse_flexible_date(&log.date)
        .ok_or_else(|| AppError::bad_request("Invalid habit log date"))?;
    let mut d = doc! {
        "date": dt,
        "status": &log.status,
    };
    if let Some(n) = &log.notes {
        d.insert("notes", n);
    }
    Ok(Bson::Document(d))
}

async fn list_habits(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<HabitQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![
        oid_or_str_doc("userId", &user.id),
        doc! { "isDeleted": { "$ne": true } },
    ];
    if let Some(active) = query.is_active {
        and_clauses.push(doc! { "isActive": active });
    }

    let docs: Vec<Document> = state
        .db
        .col("habits")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "habits": docs_to_json(&docs)
    })))
}

async fn create_habit(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateHabitBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Habit name is required"));
    }
    let freq = body.frequency.as_deref().unwrap_or("Daily");
    if !HABIT_FREQUENCIES.contains(&freq) {
        return Err(AppError::bad_request("Invalid habit frequency"));
    }

    let mut logs_bson = Vec::new();
    if let Some(logs) = &body.logs {
        for l in logs {
            logs_bson.push(habit_log_to_bson(l)?);
        }
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let mut habit_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "name": name,
        "frequency": freq,
        "logs": logs_bson,
        "isActive": body.is_active.unwrap_or(true),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(desc) = &body.description {
        habit_doc.insert("description", desc);
    }
    if let Some(cd) = &body.custom_days {
        habit_doc.insert("customDays", cd.clone());
    }

    state.db.col("habits").insert_one(habit_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "habit": doc_to_json(&habit_doc)
        })),
    ))
}

async fn update_habit(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateHabitBody>,
) -> AppResult<Json<Value>> {
    let habit_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid habit ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let n = name.trim();
        if n.is_empty() {
            return Err(AppError::bad_request("Habit name cannot be empty"));
        }
        set_doc.insert("name", n);
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(freq) = &body.frequency {
        if !HABIT_FREQUENCIES.contains(&freq.as_str()) {
            return Err(AppError::bad_request("Invalid habit frequency"));
        }
        set_doc.insert("frequency", freq);
    }
    if let Some(cd) = &body.custom_days {
        set_doc.insert("customDays", cd.clone());
    }
    if let Some(active) = body.is_active {
        set_doc.insert("isActive", active);
    }
    if let Some(logs) = &body.logs {
        let mut logs_bson = Vec::with_capacity(logs.len());
        for l in logs {
            logs_bson.push(habit_log_to_bson(l)?);
        }
        set_doc.insert("logs", logs_bson);
    }

    let mut update_doc = doc! { "$set": set_doc };
    if let Some(single_log) = &body.log {
        if body.logs.is_none() {
            update_doc.insert("$push", doc! { "logs": habit_log_to_bson(single_log)? });
        }
    }

    let filter = doc! {
        "$and": [
            { "_id": habit_oid, "isDeleted": { "$ne": true } },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("habits")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Habit not found"))?;

    Ok(Json(json!({
        "success": true,
        "habit": doc_to_json(&updated)
    })))
}

async fn delete_habit(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let habit_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid habit ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    soft_delete_user_item(
        &state.db,
        "habits",
        "Habit",
        "Routines",
        habit_oid,
        user_oid,
    )
    .await?;
    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 5. Projects (/api/projects)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
struct ProjectQuery {
    status: Option<String>,
    priority: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateProjectBody {
    name: String,
    description: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    start_date: Option<String>,
    target_date: Option<String>,
    color: Option<String>,
    tags: Option<Vec<String>>,
    related_goal_ids: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProjectBody {
    name: Option<String>,
    description: Option<Value>,
    status: Option<String>,
    priority: Option<String>,
    start_date: Option<Value>,
    target_date: Option<Value>,
    color: Option<Value>,
    tags: Option<Vec<String>>,
    related_goal_ids: Option<Vec<String>>,
}

async fn list_projects(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ProjectQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![
        oid_or_str_doc("userId", &user.id),
        doc! { "isDeleted": { "$ne": true } },
    ];
    if let Some(st) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "status": st });
    }
    if let Some(pr) = query.priority.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "priority": pr });
    }

    let docs: Vec<Document> = state
        .db
        .col("projects")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "projects": docs_to_json(&docs)
    })))
}

async fn create_project(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateProjectBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Project name is required"));
    }
    let status = body.status.as_deref().unwrap_or("Planning");
    if !PROJECT_STATUSES.contains(&status) {
        return Err(AppError::bad_request("Invalid project status"));
    }
    let priority = body.priority.as_deref().unwrap_or("Medium");
    if !PROJECT_PRIORITIES.contains(&priority) {
        return Err(AppError::bad_request("Invalid project priority"));
    }

    let goal_oids: Vec<Bson> = body
        .related_goal_ids
        .unwrap_or_default()
        .iter()
        .filter_map(|s| parse_oid(s).map(Bson::ObjectId))
        .collect();

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let mut proj_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "name": name,
        "status": status,
        "priority": priority,
        "tags": body.tags.unwrap_or_default(),
        "relatedGoalIds": goal_oids,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(desc) = &body.description {
        proj_doc.insert("description", desc);
    }
    if let Some(sd) = body.start_date.as_deref().and_then(parse_flexible_date) {
        proj_doc.insert("startDate", sd);
    }
    if let Some(td) = body.target_date.as_deref().and_then(parse_flexible_date) {
        proj_doc.insert("targetDate", td);
    }
    if let Some(color) = &body.color {
        proj_doc.insert("color", color);
    }

    state.db.col("projects").insert_one(proj_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "project": doc_to_json(&proj_doc)
        })),
    ))
}

async fn update_project(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateProjectBody>,
) -> AppResult<Json<Value>> {
    let proj_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid project ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let n = name.trim();
        if n.is_empty() {
            return Err(AppError::bad_request("Project name cannot be empty"));
        }
        set_doc.insert("name", n);
    }
    if let Some(desc) = &body.description {
        set_doc.insert("description", json_to_bson(desc));
    }
    if let Some(st) = &body.status {
        if !PROJECT_STATUSES.contains(&st.as_str()) {
            return Err(AppError::bad_request("Invalid project status"));
        }
        set_doc.insert("status", st);
    }
    if let Some(pr) = &body.priority {
        if !PROJECT_PRIORITIES.contains(&pr.as_str()) {
            return Err(AppError::bad_request("Invalid project priority"));
        }
        set_doc.insert("priority", pr);
    }
    if let Some(sd) = &body.start_date {
        match sd {
            Value::Null => {
                set_doc.insert("startDate", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("startDate", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s).ok_or_else(|| AppError::bad_request("Invalid startDate"))?;
                set_doc.insert("startDate", dt);
            }
            _ => {}
        }
    }
    if let Some(td) = &body.target_date {
        match td {
            Value::Null => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("targetDate", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s).ok_or_else(|| AppError::bad_request("Invalid targetDate"))?;
                set_doc.insert("targetDate", dt);
            }
            _ => {}
        }
    }
    if let Some(color) = &body.color {
        set_doc.insert("color", json_to_bson(color));
    }
    if let Some(tags) = &body.tags {
        set_doc.insert("tags", tags.clone());
    }
    if let Some(gids) = &body.related_goal_ids {
        let goal_oids: Vec<Bson> = gids
            .iter()
            .filter_map(|s| parse_oid(s).map(Bson::ObjectId))
            .collect();
        set_doc.insert("relatedGoalIds", goal_oids);
    }

    let filter = doc! {
        "$and": [
            { "_id": proj_oid, "isDeleted": { "$ne": true } },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("projects")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Project not found"))?;

    Ok(Json(json!({
        "success": true,
        "project": doc_to_json(&updated)
    })))
}

async fn delete_project(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let proj_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid project ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    soft_delete_user_item(
        &state.db,
        "projects",
        "Project",
        "Tasks & Projects",
        proj_oid,
        user_oid,
    )
    .await?;
    Ok(Json(json!({ "success": true })))
}

// =========================================================================
// 6. Contacts (/api/contacts)
// =========================================================================

#[derive(Debug, Deserialize, Default)]
struct ContactQuery {
    search: Option<String>,
    tag: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct ImportantDateInput {
    title: String,
    date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateContactBody {
    name: String,
    email: Option<String>,
    phone: Option<String>,
    company: Option<String>,
    role: Option<String>,
    tags: Option<Vec<String>>,
    notes: Option<String>,
    important_dates: Option<Vec<ImportantDateInput>>,
    last_interaction: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateContactBody {
    name: Option<String>,
    email: Option<Value>,
    phone: Option<Value>,
    company: Option<Value>,
    role: Option<Value>,
    tags: Option<Vec<String>>,
    notes: Option<Value>,
    important_dates: Option<Vec<ImportantDateInput>>,
    last_interaction: Option<Value>,
}

fn important_dates_to_bson(dates: &[ImportantDateInput]) -> AppResult<Vec<Bson>> {
    let mut out = Vec::with_capacity(dates.len());
    for d in dates {
        let dt = parse_flexible_date(&d.date)
            .ok_or_else(|| AppError::bad_request("Invalid important date"))?;
        out.push(Bson::Document(doc! {
            "title": d.title.trim(),
            "date": dt,
        }));
    }
    Ok(out)
}

async fn list_contacts(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<ContactQuery>,
) -> AppResult<Json<Value>> {
    let mut and_clauses = vec![oid_or_str_doc("userId", &user.id)];
    if let Some(tag) = query.tag.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(doc! { "tags": tag });
    }
    if let Some(search) = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let rx = mongodb::bson::Regex {
            pattern: regex_escape(search),
            options: "i".to_string(),
        };
        and_clauses.push(doc! {
            "$or": [
                { "name": rx.clone() },
                { "email": rx.clone() },
                { "phone": rx.clone() },
                { "company": rx }
            ]
        });
    }

    let docs: Vec<Document> = state
        .db
        .col("contacts")
        .find(doc! { "$and": and_clauses })
        .sort(doc! { "name": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "success": true,
        "contacts": docs_to_json(&docs)
    })))
}

async fn create_contact(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateContactBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Contact name is required"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let now = now_bson();
    let important_dates = match &body.important_dates {
        Some(list) => important_dates_to_bson(list)?,
        None => Vec::new(),
    };

    let mut contact_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "name": name,
        "tags": body.tags.unwrap_or_default(),
        "importantDates": important_dates,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(v) = &body.email {
        contact_doc.insert("email", v);
    }
    if let Some(v) = &body.phone {
        contact_doc.insert("phone", v);
    }
    if let Some(v) = &body.company {
        contact_doc.insert("company", v);
    }
    if let Some(v) = &body.role {
        contact_doc.insert("role", v);
    }
    if let Some(v) = &body.notes {
        contact_doc.insert("notes", v);
    }
    if let Some(li) = body.last_interaction.as_deref().and_then(parse_flexible_date) {
        contact_doc.insert("lastInteraction", li);
    }

    state.db.col("contacts").insert_one(contact_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "contact": doc_to_json(&contact_doc)
        })),
    ))
}

async fn update_contact(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateContactBody>,
) -> AppResult<Json<Value>> {
    let contact_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid contact ID"))?;
    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let n = name.trim();
        if n.is_empty() {
            return Err(AppError::bad_request("Contact name cannot be empty"));
        }
        set_doc.insert("name", n);
    }
    if let Some(v) = &body.email {
        set_doc.insert("email", json_to_bson(v));
    }
    if let Some(v) = &body.phone {
        set_doc.insert("phone", json_to_bson(v));
    }
    if let Some(v) = &body.company {
        set_doc.insert("company", json_to_bson(v));
    }
    if let Some(v) = &body.role {
        set_doc.insert("role", json_to_bson(v));
    }
    if let Some(tags) = &body.tags {
        set_doc.insert("tags", tags.clone());
    }
    if let Some(v) = &body.notes {
        set_doc.insert("notes", json_to_bson(v));
    }
    if let Some(dates) = &body.important_dates {
        set_doc.insert("importantDates", important_dates_to_bson(dates)?);
    }
    if let Some(li) = &body.last_interaction {
        match li {
            Value::Null => {
                set_doc.insert("lastInteraction", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("lastInteraction", Bson::Null);
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid lastInteraction"))?;
                set_doc.insert("lastInteraction", dt);
            }
            _ => {}
        }
    }

    let filter = doc! {
        "$and": [
            { "_id": contact_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };

    let updated = state
        .db
        .col("contacts")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Contact not found"))?;

    Ok(Json(json!({
        "success": true,
        "contact": doc_to_json(&updated)
    })))
}

async fn delete_contact(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let contact_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid contact ID"))?;
    let filter = doc! {
        "$and": [
            { "_id": contact_oid },
            oid_or_str_doc("userId", &user.id)
        ]
    };
    let res = state.db.col("contacts").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Contact not found"));
    }
    Ok(Json(json!({ "success": true })))
}

fn regex_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '.' | '+' | '*' | '?' | '(' | ')' | '|' | '[' | ']' | '{' | '}' | '^' | '$' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

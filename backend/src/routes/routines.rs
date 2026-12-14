use std::collections::HashMap;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, get_id_string, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::notifications::{
    get_user_timezone_or_default, local_date_time_to_utc, to_local_dt,
};
use crate::services::workspace::{
    resolve_active_workspace, verify_workspace_access, workspace_scope_filter, Role,
};
use crate::state::AppState;

const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/routines", get(list_routines).post(create_routine))
        .route(
            "/api/routines/{id}",
            get(get_routine).patch(update_routine).delete(delete_routine),
        )
        .route("/api/routines/{id}/complete", post(complete_routine))
        .route("/api/routines/{id}/history", get(get_routine_history))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoutineItemInput {
    title: String,
    duration_minutes: Option<i64>,
    start_time: Option<String>,
    end_time: Option<String>,
    #[serde(default)]
    remind_at_start: bool,
    #[serde(default)]
    remind_at_end: bool,
    #[serde(default)]
    is_completed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateRoutineBody {
    name: String,
    description: Option<String>,
    schedule: Option<Vec<String>>,
    start_date: Option<String>,
    start_time: Option<String>,
    end_time: Option<String>,
    recurrence: Option<String>,
    reminder_time: Option<String>,
    items: Option<Vec<RoutineItemInput>>,
    is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRoutineBody {
    name: Option<String>,
    description: Option<Value>,
    schedule: Option<Vec<String>>,
    start_date: Option<Value>,
    start_time: Option<Value>,
    end_time: Option<Value>,
    recurrence: Option<Value>,
    reminder_time: Option<Value>,
    items: Option<Vec<RoutineItemInput>>,
    is_active: Option<bool>,
    item_index: Option<usize>,
    is_completed: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct CompleteRoutineBody {
    item_index: Option<usize>,
    is_completed: Option<bool>,
    mark_all: Option<bool>,
}

fn parse_flexible_date(raw: &str) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
            return Some(Utc.from_utc_datetime(&ndt));
        }
    }
    None
}

fn parse_hhmm(raw: &str) -> Option<(u32, u32)> {
    let mut parts = raw.trim().split(':');
    let h: u32 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    if h < 24 && m < 60 {
        Some((h, m))
    } else {
        None
    }
}

fn items_to_bson(items: &[RoutineItemInput]) -> Vec<Bson> {
    items
        .iter()
        .map(|item| {
            let mut d = doc! {
                "_id": ObjectId::new(),
                "title": item.title.trim(),
                "remindAtStart": item.remind_at_start,
                "remindAtEnd": item.remind_at_end,
                "isCompleted": item.is_completed,
            };
            if let Some(dur) = item.duration_minutes {
                d.insert("durationMinutes", dur);
            }
            if let Some(st) = &item.start_time {
                d.insert("startTime", st);
            }
            if let Some(et) = &item.end_time {
                d.insert("endTime", et);
            }
            Bson::Document(d)
        })
        .collect()
}

fn compute_main_tick_time(
    reminder_time: Option<&str>,
    start_date: Option<DateTime<Utc>>,
    start_time: Option<&str>,
    tz: &str,
) -> BsonDateTime {
    let now = Utc::now();
    if let Some(rt) = reminder_time.and_then(parse_flexible_date) {
        return BsonDateTime::from_millis(rt.timestamp_millis());
    }
    let local_base_date = start_date
        .map(|d| to_local_dt(d, tz).date_naive())
        .unwrap_or_else(|| to_local_dt(now, tz).date_naive());
    let target = if let Some((h, m)) = start_time.and_then(parse_hhmm) {
        let mut dt = local_date_time_to_utc(tz, local_base_date, h, m);
        if dt < now {
            dt = local_date_time_to_utc(tz, local_base_date + Duration::days(1), h, m);
        }
        dt
    } else {
        let mut dt = local_date_time_to_utc(tz, local_base_date, 0, 0);
        if dt < now {
            dt = local_date_time_to_utc(tz, local_base_date + Duration::days(1), 0, 0);
        }
        dt
    };
    BsonDateTime::from_millis(target.timestamp_millis())
}

async fn schedule_routine_reminders(
    db: &Db,
    user_oid: ObjectId,
    routine_oid: ObjectId,
    reminder_time: Option<&str>,
    start_date: Option<DateTime<Utc>>,
    start_time: Option<&str>,
    items: &[RoutineItemInput],
) -> AppResult<()> {
    let now = now_bson();
    let reminders = db.col("reminders");
    let tz = get_user_timezone_or_default(db, &user_oid.to_hex()).await;
    let tick_time = compute_main_tick_time(reminder_time, start_date, start_time, &tz);

    reminders
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "entityType": "Routine",
            "entityId": routine_oid,
            "remindAt": tick_time,
            "status": "pending",
            "notificationType": "in-app",
            "metadata": {
                "isMainReminder": true,
                "skipNotification": reminder_time.map(|s| s.trim().is_empty()).unwrap_or(true)
            },
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let base_date = start_date
        .map(|sd| to_local_dt(sd, &tz).date_naive())
        .unwrap_or_else(|| to_local_dt(Utc::now(), &tz).date_naive());
    for (idx, item) in items.iter().enumerate() {
        if item.remind_at_start {
            if let Some((h, m)) = item.start_time.as_deref().and_then(parse_hhmm) {
                let dt = local_date_time_to_utc(&tz, base_date, h, m);
                let _ = reminders
                    .insert_one(doc! {
                        "_id": ObjectId::new(),
                        "userId": user_oid,
                        "entityType": "Routine",
                        "entityId": routine_oid,
                        "remindAt": BsonDateTime::from_millis(dt.timestamp_millis()),
                        "status": "pending",
                        "notificationType": "in-app",
                        "metadata": {
                            "isStepReminder": true,
                            "stepIndex": idx as i64,
                            "type": "start",
                            "title": &item.title,
                        },
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
        }
        if item.remind_at_end {
            if let Some((h, m)) = item.end_time.as_deref().and_then(parse_hhmm) {
                let dt = local_date_time_to_utc(&tz, base_date, h, m);
                let _ = reminders
                    .insert_one(doc! {
                        "_id": ObjectId::new(),
                        "userId": user_oid,
                        "entityType": "Routine",
                        "entityId": routine_oid,
                        "remindAt": BsonDateTime::from_millis(dt.timestamp_millis()),
                        "status": "pending",
                        "notificationType": "in-app",
                        "metadata": {
                            "isStepReminder": true,
                            "stepIndex": idx as i64,
                            "type": "end",
                            "title": &item.title,
                        },
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
        }
    }

    Ok(())
}

async fn attach_main_reminders(db: &Db, routines: Vec<Document>) -> AppResult<Vec<Value>> {
    if routines.is_empty() {
        return Ok(Vec::new());
    }
    let mut id_vals = Vec::with_capacity(routines.len() * 2);
    for r in &routines {
        if let Some(id_val) = r.get("_id") {
            id_vals.push(id_val.clone());
            if let Some(oid) = id_val.as_object_id() {
                id_vals.push(Bson::String(oid.to_hex()));
            }
        }
    }

    let mut reminder_map: HashMap<String, Value> = HashMap::new();
    let mut cursor = db
        .col("reminders")
        .find(doc! {
            "entityType": "Routine",
            "entityId": { "$in": id_vals },
            "status": "pending",
            "metadata.isMainReminder": true
        })
        .await?;
    while let Some(rem) = cursor.try_next().await? {
        if let Some(eid) = get_id_string(&rem, "entityId") {
            reminder_map.entry(eid).or_insert_with(|| doc_to_json(&rem));
        }
    }

    let mut out = Vec::with_capacity(routines.len());
    for r in &routines {
        let mut val = doc_to_json(r);
        if let Some(obj) = val.as_object_mut() {
            let rid = get_id_string(r, "_id").unwrap_or_default();
            obj.insert(
                "reminder".to_string(),
                reminder_map.get(&rid).cloned().unwrap_or(Value::Null),
            );
        }
        out.push(val);
    }
    Ok(out)
}

async fn sync_routine_history(db: &Db, routine: &Document, user_oid: ObjectId) -> AppResult<Option<Document>> {
    let routine_oid = routine.get_object_id("_id").map_err(|_| AppError::internal("Invalid routine ID"))?;
    let routine_name = routine.get_str("name").unwrap_or("Routine");
    let start_time = routine.get_str("startTime").ok();
    let now = Utc::now();
    let start_of_day = Utc
        .with_ymd_and_hms(now.year(), now.month(), now.day(), 0, 0, 0)
        .single()
        .unwrap_or(now);
    let occurrence_bson = BsonDateTime::from_millis(start_of_day.timestamp_millis());
    let now_b = now_bson();

    let items_arr = routine.get_array("items").ok();
    let all_completed = items_arr
        .map(|arr| {
            !arr.is_empty()
                && arr.iter().all(|i| {
                    i.as_document()
                        .and_then(|d| d.get_bool("isCompleted").ok())
                        .unwrap_or(false)
                })
        })
        .unwrap_or(false);

    let status = if all_completed { "Completed" } else { "Scheduled" };
    let history_items: Vec<Bson> = items_arr
        .map(|arr| {
            arr.iter()
                .filter_map(|i| {
                    let d = i.as_document()?;
                    Some(Bson::Document(doc! {
                        "title": d.get_str("title").unwrap_or(""),
                        "isCompleted": d.get_bool("isCompleted").unwrap_or(false),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let completed_at = if all_completed {
        Bson::DateTime(now_b)
    } else {
        Bson::Null
    };

    let mut set_doc = doc! {
        "routineName": routine_name,
        "status": status,
        "completedAt": completed_at,
        "items": history_items,
        "timestamp": now_b,
    };
    if let Some(st) = start_time {
        set_doc.insert("scheduledTime", st);
    } else {
        set_doc.insert("scheduledTime", Bson::Null);
    }

    let doc_res = db
        .col("routinehistories")
        .find_one_and_update(
            doc! {
                "routineId": routine_oid,
                "userId": user_oid,
                "occurrenceDate": occurrence_bson
            },
            doc! {
                "$set": set_doc,
                "$setOnInsert": {
                    "_id": ObjectId::new(),
                    "routineId": routine_oid,
                    "userId": user_oid,
                    "occurrenceDate": occurrence_bson,
                }
            },
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?;

    Ok(doc_res)
}

async fn list_routines(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let filter = doc! {
        "$and": [
            workspace_scope_filter(ws_oid, user_oid, is_personal),
            { "isDeleted": { "$ne": true } }
        ]
    };

    let routines: Vec<Document> = state
        .db
        .col("routines")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let formatted = attach_main_reminders(&state.db, routines).await?;
    Ok(Json(json!({
        "success": true,
        "routines": formatted
    })))
}

async fn create_routine(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateRoutineBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("Routine name is required"));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal");

    if ws_type == "team" {
        verify_workspace_access(
            &state.db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            Some(("routines", "manage")),
        )
        .await?;
    }

    let now = now_bson();
    let routine_oid = ObjectId::new();
    let items_vec = body.items.unwrap_or_default();
    let start_date_dt = body.start_date.as_deref().and_then(parse_flexible_date);

    let mut routine_doc = doc! {
        "_id": routine_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "name": name,
        "schedule": body.schedule.unwrap_or_default(),
        "items": items_to_bson(&items_vec),
        "isActive": body.is_active.unwrap_or(true),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(desc) = &body.description {
        routine_doc.insert("description", desc);
    }
    if let Some(sd) = start_date_dt {
        routine_doc.insert("startDate", BsonDateTime::from_millis(sd.timestamp_millis()));
    }
    if let Some(st) = &body.start_time {
        routine_doc.insert("startTime", st);
    }
    if let Some(et) = &body.end_time {
        routine_doc.insert("endTime", et);
    }
    if let Some(rec) = &body.recurrence {
        routine_doc.insert("recurrence", rec);
    }

    state.db.col("routines").insert_one(routine_doc.clone()).await?;

    schedule_routine_reminders(
        &state.db,
        user_oid,
        routine_oid,
        body.reminder_time.as_deref(),
        start_date_dt,
        body.start_time.as_deref(),
        &items_vec,
    )
    .await?;

    let mut list = attach_main_reminders(&state.db, vec![routine_doc]).await?;
    let routine_val = list.pop().unwrap_or(Value::Null);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "routine": routine_val
        })),
    ))
}

async fn find_routine_in_scope(db: &Db, user: &AuthUser, id: &str) -> AppResult<(ObjectId, ObjectId, String, Document)> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let routine_oid = parse_oid(id).ok_or_else(|| AppError::bad_request("Invalid routine ID"))?;
    let ws = resolve_active_workspace(db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal").to_string();
    let is_personal = ws_type == "personal";

    let filter = doc! {
        "$and": [
            { "_id": routine_oid, "isDeleted": { "$ne": true } },
            workspace_scope_filter(ws_oid, user_oid, is_personal)
        ]
    };

    let routine = db
        .col("routines")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Routine not found"))?;

    Ok((user_oid, ws_oid, ws_type, routine))
}

async fn get_routine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (_user_oid, _ws_oid, _ws_type, routine) = find_routine_in_scope(&state.db, &user, &id).await?;
    let mut list = attach_main_reminders(&state.db, vec![routine]).await?;
    let routine_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "routine": routine_val
    })))
}

async fn update_routine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateRoutineBody>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, existing) = find_routine_in_scope(&state.db, &user, &id).await?;
    let routine_oid = existing.get_object_id("_id").map_err(|_| AppError::internal("Invalid routine ID"))?;

    if ws_type == "team" {
        verify_workspace_access(
            &state.db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            Some(("routines", "manage")),
        )
        .await?;
    }

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(name) = &body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Routine name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(desc) = &body.description {
        match desc {
            Value::Null => {
                set_doc.insert("description", Bson::Null);
            }
            Value::String(s) => {
                set_doc.insert("description", s);
            }
            _ => {}
        }
    }
    if let Some(schedule) = &body.schedule {
        set_doc.insert("schedule", schedule.clone());
    }
    if let Some(is_active) = body.is_active {
        set_doc.insert("isActive", is_active);
    }

    let mut effective_start_date: Option<DateTime<Utc>> = existing
        .get_datetime("startDate")
        .ok()
        .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()));
    if let Some(sd_val) = &body.start_date {
        match sd_val {
            Value::Null => {
                set_doc.insert("startDate", Bson::Null);
                effective_start_date = None;
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("startDate", Bson::Null);
                effective_start_date = None;
            }
            Value::String(s) => {
                let parsed = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid startDate"))?;
                set_doc.insert("startDate", BsonDateTime::from_millis(parsed.timestamp_millis()));
                effective_start_date = Some(parsed);
            }
            _ => {}
        }
    }

    let mut effective_start_time = existing.get_str("startTime").ok().map(|s| s.to_string());
    if let Some(st_val) = &body.start_time {
        match st_val {
            Value::Null => {
                set_doc.insert("startTime", Bson::Null);
                effective_start_time = None;
            }
            Value::String(s) => {
                set_doc.insert("startTime", s);
                effective_start_time = Some(s.clone());
            }
            _ => {}
        }
    }

    if let Some(et_val) = &body.end_time {
        match et_val {
            Value::Null => {
                set_doc.insert("endTime", Bson::Null);
            }
            Value::String(s) => {
                set_doc.insert("endTime", s);
            }
            _ => {}
        }
    }

    if let Some(rec_val) = &body.recurrence {
        match rec_val {
            Value::Null => {
                set_doc.insert("recurrence", Bson::Null);
            }
            Value::String(s) => {
                set_doc.insert("recurrence", s);
            }
            _ => {}
        }
    }

    // Handle full items replacement or single item toggle
    let mut updated_items_for_reminders: Option<Vec<RoutineItemInput>> = None;
    if let Some(items) = &body.items {
        set_doc.insert("items", items_to_bson(items));
        updated_items_for_reminders = Some(items.clone());
    } else if let Some(idx) = body.item_index {
        let mut current_items = existing.get_array("items").cloned().unwrap_or_default();
        if let Some(Bson::Document(item_doc)) = current_items.get_mut(idx) {
            let new_val = body.is_completed.unwrap_or_else(|| {
                !item_doc.get_bool("isCompleted").unwrap_or(false)
            });
            item_doc.insert("isCompleted", new_val);
            set_doc.insert("items", current_items);
        } else {
            return Err(AppError::bad_request("Routine item index out of range"));
        }
    }

    let updated = state
        .db
        .col("routines")
        .find_one_and_update(
            doc! { "_id": routine_oid },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Routine not found"))?;

    let should_resync_reminders = body.reminder_time.is_some()
        || body.start_date.is_some()
        || body.start_time.is_some()
        || body.items.is_some();

    if should_resync_reminders {
        let mut prev_main_filter = oid_or_str_doc("entityId", &routine_oid.to_hex());
        prev_main_filter.insert("userId", user_oid);
        prev_main_filter.insert("entityType", "Routine");
        prev_main_filter.insert("status", "pending");
        prev_main_filter.insert("metadata.isMainReminder", true);
        let prev_main = state
            .db
            .col("reminders")
            .find_one(prev_main_filter)
            .await
            .ok()
            .flatten();
        let preserved_rem_iso = prev_main
            .as_ref()
            .filter(|d| {
                !d.get_document("metadata")
                    .ok()
                    .and_then(|m| m.get_bool("skipNotification").ok())
                    .unwrap_or(true)
            })
            .and_then(|d| d.get_datetime("remindAt").ok())
            .and_then(|dt| DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()))
            .map(|dt| dt.to_rfc3339());

        let mut del_filter = oid_or_str_doc("entityId", &routine_oid.to_hex());
        del_filter.insert("userId", user_oid);
        del_filter.insert("entityType", "Routine");
        del_filter.insert("status", "pending");
        state.db.col("reminders").delete_many(del_filter).await?;

        let rem_owned: Option<String> = match &body.reminder_time {
            Some(Value::Null) => Some(String::new()),
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => None,
            None => preserved_rem_iso,
        };
        let rem_str = rem_owned.as_deref();
        let step_items = updated_items_for_reminders.unwrap_or_else(|| {
            updated
                .get_array("items")
                .map(|arr| {
                    arr.iter()
                        .filter_map(|b| {
                            let d = b.as_document()?;
                            Some(RoutineItemInput {
                                title: d.get_str("title").unwrap_or("").to_string(),
                                duration_minutes: d.get_i64("durationMinutes").ok(),
                                start_time: d.get_str("startTime").ok().map(|s| s.to_string()),
                                end_time: d.get_str("endTime").ok().map(|s| s.to_string()),
                                remind_at_start: d.get_bool("remindAtStart").unwrap_or(false),
                                remind_at_end: d.get_bool("remindAtEnd").unwrap_or(false),
                                is_completed: d.get_bool("isCompleted").unwrap_or(false),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default()
        });

        schedule_routine_reminders(
            &state.db,
            user_oid,
            routine_oid,
            rem_str,
            effective_start_date,
            effective_start_time.as_deref(),
            &step_items,
        )
        .await?;
    }

    if body.item_index.is_some() || body.items.is_some() {
        let _ = sync_routine_history(&state.db, &updated, user_oid).await;
    }

    let mut list = attach_main_reminders(&state.db, vec![updated]).await?;
    let routine_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "routine": routine_val
    })))
}

async fn delete_routine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (user_oid, ws_oid, ws_type, existing) = find_routine_in_scope(&state.db, &user, &id).await?;
    let routine_oid = existing.get_object_id("_id").map_err(|_| AppError::internal("Invalid routine ID"))?;

    if ws_type == "team" && get_id_string(&existing, "userId").as_deref() != Some(&user.id) {
        verify_workspace_access(
            &state.db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            Some(("routines", "manage")),
        )
        .await?;
    }

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = existing.get_str("name").unwrap_or("Routine Item").to_string();

    state
        .db
        .col("routines")
        .update_one(
            doc! { "_id": routine_oid },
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

    state
        .db
        .col("trashitems")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "workspaceId": existing.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "Routine",
            "entityId": routine_oid,
            "title": title,
            "module": "Routines",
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

    let mut rem_del = oid_or_str_doc("entityId", &routine_oid.to_hex());
    rem_del.insert("entityType", "Routine");
    let _ = state.db.col("reminders").delete_many(rem_del).await;

    Ok(Json(json!({ "success": true })))
}

async fn complete_routine(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    body: Option<Json<CompleteRoutineBody>>,
) -> AppResult<Json<Value>> {
    let (user_oid, _ws_oid, _ws_type, existing) = find_routine_in_scope(&state.db, &user, &id).await?;
    let routine_oid = existing.get_object_id("_id").map_err(|_| AppError::internal("Invalid routine ID"))?;
    let payload = body.map(|b| b.0).unwrap_or_default();

    let mut items = existing.get_array("items").cloned().unwrap_or_default();
    if let Some(idx) = payload.item_index {
        let Some(Bson::Document(item_doc)) = items.get_mut(idx) else {
            return Err(AppError::bad_request("Routine item index out of range"));
        };
        let next_state = payload.is_completed.unwrap_or(true);
        item_doc.insert("isCompleted", next_state);
    } else {
        let mark = payload.mark_all.unwrap_or(true);
        for item in &mut items {
            if let Bson::Document(d) = item {
                d.insert("isCompleted", mark);
            }
        }
    }

    let now = now_bson();
    let updated = state
        .db
        .col("routines")
        .find_one_and_update(
            doc! { "_id": routine_oid },
            doc! { "$set": { "items": items, "updatedAt": now } },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Routine not found"))?;

    let history_doc = sync_routine_history(&state.db, &updated, user_oid).await?;

    // If routine has no steps and user called /complete directly, record Completed explicitly
    let final_history = if updated
        .get_array("items")
        .map(|a| a.is_empty())
        .unwrap_or(true)
    {
        let now_utc = Utc::now();
        let start_of_day = Utc
            .with_ymd_and_hms(now_utc.year(), now_utc.month(), now_utc.day(), 0, 0, 0)
            .single()
            .unwrap_or(now_utc);
        let occurrence_bson = BsonDateTime::from_millis(start_of_day.timestamp_millis());
        let mark_done = payload.mark_all.unwrap_or(true);
        let status_str = if mark_done { "Completed" } else { "Scheduled" };
        state
            .db
            .col("routinehistories")
            .find_one_and_update(
                doc! {
                    "routineId": routine_oid,
                    "userId": user_oid,
                    "occurrenceDate": occurrence_bson
                },
                doc! {
                    "$set": {
                        "routineName": updated.get_str("name").unwrap_or("Routine"),
                        "status": status_str,
                        "completedAt": if mark_done { Bson::DateTime(now) } else { Bson::Null },
                        "items": [],
                        "timestamp": now,
                    },
                    "$setOnInsert": {
                        "_id": ObjectId::new(),
                        "routineId": routine_oid,
                        "userId": user_oid,
                        "occurrenceDate": occurrence_bson,
                    }
                },
            )
            .upsert(true)
            .return_document(ReturnDocument::After)
            .await?
    } else {
        history_doc
    };

    let mut list = attach_main_reminders(&state.db, vec![updated]).await?;
    let routine_val = list.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "routine": routine_val,
        "history": final_history.as_ref().map(doc_to_json).unwrap_or(Value::Null),
    })))
}

async fn get_routine_history(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let (_user_oid, _ws_oid, _ws_type, existing) = find_routine_in_scope(&state.db, &user, &id).await?;
    let routine_oid = existing.get_object_id("_id").map_err(|_| AppError::internal("Invalid routine ID"))?;

    let history_docs: Vec<Document> = state
        .db
        .col("routinehistories")
        .find(oid_or_str_doc("routineId", &routine_oid.to_hex()))
        .sort(doc! { "occurrenceDate": -1 })
        .await?
        .try_collect()
        .await?;

    // Compute stats matching getRoutineStats
    let total = history_docs.len();
    let completed = history_docs
        .iter()
        .filter(|h| h.get_str("status").ok() == Some("Completed"))
        .count();
    let missed = history_docs
        .iter()
        .filter(|h| h.get_str("status").ok() == Some("Missed"))
        .count();
    let pending = history_docs
        .iter()
        .filter(|h| h.get_str("status").ok() == Some("Scheduled"))
        .count();
    let completion_rate = if total > 0 {
        ((completed as f64 / total as f64) * 100.0).round() as i64
    } else {
        0
    };

    let mut sorted_completed: Vec<(i64, &Document)> = history_docs
        .iter()
        .filter(|h| h.get_str("status").ok() == Some("Completed"))
        .filter_map(|h| {
            h.get_datetime("occurrenceDate")
                .ok()
                .map(|dt| (dt.timestamp_millis(), h))
        })
        .collect();
    sorted_completed.sort_by_key(|(ts, _)| *ts);

    let mut current_streak = 0i64;
    let mut best_streak = 0i64;
    let mut temp_streak = 0i64;
    for i in 0..sorted_completed.len() {
        if i == 0 {
            temp_streak = 1;
        } else {
            let diff_days = ((sorted_completed[i].0 - sorted_completed[i - 1].0) as f64
                / (1000.0 * 60.0 * 60.0 * 24.0))
                .round() as i64;
            if diff_days <= 1 {
                temp_streak += 1;
            } else {
                temp_streak = 1;
            }
        }
        if temp_streak > best_streak {
            best_streak = temp_streak;
        }
    }

    if let Some((last_ts, _)) = sorted_completed.last() {
        let now = Utc::now();
        let today = Utc
            .with_ymd_and_hms(now.year(), now.month(), now.day(), 0, 0, 0)
            .single()
            .unwrap_or(now);
        let yesterday_ms = (today - Duration::days(1)).timestamp_millis();
        if let Some(last_dt) = DateTime::<Utc>::from_timestamp_millis(*last_ts) {
            let last_norm = Utc
                .with_ymd_and_hms(last_dt.year(), last_dt.month(), last_dt.day(), 0, 0, 0)
                .single()
                .unwrap_or(last_dt);
            if last_norm.timestamp_millis() >= yesterday_ms {
                current_streak = temp_streak;
            }
        }
    }

    let last_completed = sorted_completed.last().map(|(_, d)| doc_to_json(d));
    let next_scheduled = history_docs
        .iter()
        .rev()
        .find(|h| h.get_str("status").ok() == Some("Scheduled"))
        .map(doc_to_json);

    let history: Vec<Value> = history_docs.iter().map(doc_to_json).collect();

    Ok(Json(json!({
        "success": true,
        "history": history,
        "stats": {
            "total": total,
            "completed": completed,
            "missed": missed,
            "pending": pending,
            "completionRate": completion_rate,
            "currentStreak": current_streak,
            "bestStreak": best_streak,
            "lastCompleted": last_completed,
            "nextScheduled": next_scheduled,
        }
    })))
}

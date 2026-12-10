use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Datelike, Duration, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, DateTime as BsonDateTime, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, docs_to_json, get_id_string, oid_or_str_doc, parse_oid};
use crate::error::{AppError, AppResult};
use crate::services::finance::{to_cents, to_decimal};
use crate::services::workspace::{resolve_active_workspace, workspace_scope_filter};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/dashboard/summary", get(dashboard_summary))
        .route("/api/dashboard/today", get(dashboard_today))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TodayQuery {
    tz_offset_minutes: Option<i64>,
}

fn bson_to_f64(val: Option<&Bson>) -> f64 {
    match val {
        Some(Bson::Double(v)) => *v,
        Some(Bson::Int32(i)) => *i as f64,
        Some(Bson::Int64(i)) => *i as f64,
        Some(Bson::Decimal128(d)) => d.to_string().parse::<f64>().unwrap_or(0.0),
        Some(Bson::String(s)) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn is_task_done(status: &str) -> bool {
    status == "Completed" || status == "Done"
}

fn is_task_cancelled(status: &str) -> bool {
    status == "Cancelled"
}

fn is_task_pending(status: &str) -> bool {
    !is_task_done(status) && !is_task_cancelled(status) && status != "Archived"
}

fn weekday_name_from_chrono(w: chrono::Weekday) -> &'static str {
    match w {
        chrono::Weekday::Mon => "Monday",
        chrono::Weekday::Tue => "Tuesday",
        chrono::Weekday::Wed => "Wednesday",
        chrono::Weekday::Thu => "Thursday",
        chrono::Weekday::Fri => "Friday",
        chrono::Weekday::Sat => "Saturday",
        chrono::Weekday::Sun => "Sunday",
    }
}

fn is_routine_due_on_weekday(routine: &Document, weekday_name: &str) -> bool {
    let Ok(schedule) = routine.get_array("schedule") else {
        return true;
    };
    if schedule.is_empty() {
        return true;
    }
    let target = weekday_name.to_lowercase();
    let short = &target[..3.min(target.len())];
    schedule.iter().any(|item| {
        let Some(s) = item.as_str() else {
            return false;
        };
        let norm = s.trim().to_lowercase();
        norm == "daily" || norm == "every day" || norm == target || norm == short
    })
}

fn priority_rank(p: &str) -> u8 {
    match p {
        "Urgent" => 0,
        "High" => 1,
        "Medium" => 2,
        _ => 3,
    }
}

async fn dashboard_summary(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let ws_scope = workspace_scope_filter(ws_oid, user_oid, is_personal);

    let ws_active_filter = doc! {
        "$and": [
            ws_scope.clone(),
            { "isDeleted": { "$ne": true } }
        ]
    };

    // 1. Tasks
    let tasks: Vec<Document> = state
        .db
        .col("tasks")
        .find(ws_active_filter.clone())
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let mut pending_tasks: Vec<&Document> = Vec::new();
    let mut completed_count = 0usize;
    let mut cancelled_count = 0usize;

    for t in &tasks {
        let st = t.get_str("status").unwrap_or("Backlog");
        if is_task_done(st) {
            completed_count += 1;
        } else if is_task_cancelled(st) {
            cancelled_count += 1;
        } else if is_task_pending(st) {
            pending_tasks.push(t);
        }
    }

    pending_tasks.sort_by_key(|t| priority_rank(t.get_str("priority").unwrap_or("Medium")));
    let priority_tasks: Vec<Value> = pending_tasks.iter().take(10).map(|d| doc_to_json(d)).collect();

    let total_tasks = tasks.len();
    let pending_count = pending_tasks.len();
    let completion_rate = if total_tasks > 0 {
        ((completed_count as f64 / total_tasks as f64) * 100.0).round() as i64
    } else {
        0
    };

    // 2. Routines
    let mut routines_filter = ws_active_filter.clone();
    routines_filter.insert("isActive", true);
    let routines: Vec<Document> = state
        .db
        .col("routines")
        .find(routines_filter)
        .await?
        .try_collect()
        .await?;

    let today_weekday = weekday_name_from_chrono(Utc::now().weekday());
    let mut routines_due_today = 0usize;
    let mut routines_completed_today = 0usize;
    for r in &routines {
        if is_routine_due_on_weekday(r, today_weekday) {
            routines_due_today += 1;
            let all_done = r
                .get_array("items")
                .map(|arr| {
                    !arr.is_empty()
                        && arr.iter().all(|i| {
                            i.as_document()
                                .and_then(|d| d.get_bool("isCompleted").ok())
                                .unwrap_or(false)
                        })
                })
                .unwrap_or(false);
            if all_done {
                routines_completed_today += 1;
            }
        }
    }

    // 3. Pending reminders (next 24h + total pending)
    let user_filter = oid_or_str_doc("userId", &user.id);
    let now_utc = Utc::now();
    let next_24h = BsonDateTime::from_millis((now_utc + Duration::hours(24)).timestamp_millis());
    let pending_reminders: Vec<Document> = state
        .db
        .col("reminders")
        .find(doc! {
            "$and": [
                user_filter.clone(),
                { "status": "pending" }
            ]
        })
        .sort(doc! { "remindAt": 1 })
        .await?
        .try_collect()
        .await?;

    let upcoming_reminders: Vec<Value> = pending_reminders
        .iter()
        .filter(|r| {
            r.get_datetime("remindAt")
                .map(|dt| *dt <= next_24h)
                .unwrap_or(false)
        })
        .take(20)
        .map(doc_to_json)
        .collect();

    // 4. Notes, NoteGroups, Ideas, Custom Sections
    let notes_count = state
        .db
        .col("notes")
        .count_documents(ws_active_filter.clone())
        .await?;
    let note_groups_count = state
        .db
        .col("notegroups")
        .count_documents(ws_active_filter.clone())
        .await?;
    let ideas_count = state
        .db
        .col("ideas")
        .count_documents(ws_active_filter.clone())
        .await?;

    let mut sec_filter = ws_active_filter.clone();
    sec_filter.insert("isActive", true);
    let custom_sections: Vec<Document> = state
        .db
        .col("customsections")
        .find(sec_filter)
        .sort(doc! { "sortOrder": 1 })
        .await?
        .try_collect()
        .await?;

    // 5. Personal Finance overview (strictly userId-scoped)
    let user_doc = state.db.col("users").find_one(doc! { "_id": user_oid }).await?;
    let currency = user_doc
        .as_ref()
        .and_then(|u| u.get_document("preferences").ok())
        .and_then(|p| p.get_str("currency").ok())
        .unwrap_or("BDT")
        .to_string();

    let accounts: Vec<Document> = state
        .db
        .col("accounts")
        .find(doc! {
            "$and": [
                user_filter.clone(),
                { "isDeleted": { "$ne": true }, "isActive": { "$ne": false } }
            ]
        })
        .await?
        .try_collect()
        .await?;

    let total_balance_cents: i64 = accounts
        .iter()
        .map(|a| to_cents(bson_to_f64(a.get("balance"))))
        .sum();

    let month_start = Utc
        .with_ymd_and_hms(now_utc.year(), now_utc.month(), 1, 0, 0, 0)
        .single()
        .unwrap_or(now_utc);
    let month_start_bson = BsonDateTime::from_millis(month_start.timestamp_millis());
    let month_txs: Vec<Document> = state
        .db
        .col("transactions")
        .find(doc! {
            "$and": [
                user_filter.clone(),
                { "isDeleted": { "$ne": true }, "date": { "$gte": month_start_bson } }
            ]
        })
        .await?
        .try_collect()
        .await?;

    let mut month_income_cents = 0i64;
    let mut month_expense_cents = 0i64;
    for tx in &month_txs {
        let amt_cents = to_cents(bson_to_f64(tx.get("amount")));
        match tx.get_str("type").unwrap_or("") {
            "income" => month_income_cents += amt_cents,
            "expense" => month_expense_cents += amt_cents,
            _ => {}
        }
    }

    let upcoming_fin_reminders = state
        .db
        .col("financialreminders")
        .count_documents(doc! {
            "$and": [
                user_filter.clone(),
                { "isDeleted": { "$ne": true }, "status": "active" }
            ]
        })
        .await?;

    let active_goals_count = state
        .db
        .col("goals")
        .count_documents(doc! {
            "$and": [
                user_filter.clone(),
                { "status": { "$in": ["Not Started", "In Progress"] } }
            ]
        })
        .await?;
    let active_habits_count = state
        .db
        .col("habits")
        .count_documents(doc! {
            "$and": [
                user_filter.clone(),
                { "isDeleted": { "$ne": true }, "isActive": true }
            ]
        })
        .await?;
    let active_projects_count = state
        .db
        .col("projects")
        .count_documents(doc! {
            "$and": [
                user_filter.clone(),
                { "isDeleted": { "$ne": true }, "status": { "$in": ["Planning", "Active"] } }
            ]
        })
        .await?;
    let documents_count = state
        .db
        .col("documents")
        .count_documents(doc! {
            "$and": [
                user_filter,
                { "isDeleted": { "$ne": true } }
            ]
        })
        .await?;

    Ok(Json(json!({
        "success": true,
        "summary": {
            "workspace": {
                "_id": ws_oid.to_hex(),
                "name": ws.get_str("name").unwrap_or("Personal Workspace"),
                "type": ws.get_str("type").unwrap_or("personal"),
            },
            "tasks": {
                "total": total_tasks,
                "pending": pending_count,
                "completed": completed_count,
                "cancelled": cancelled_count,
                "completionRate": completion_rate,
                "priorityTasks": priority_tasks,
            },
            "routines": {
                "totalActive": routines.len(),
                "dueToday": routines_due_today,
                "completedToday": routines_completed_today,
            },
            "reminders": {
                "pendingCount": pending_reminders.len(),
                "upcomingCount": upcoming_reminders.len(),
                "upcoming": upcoming_reminders,
            },
            "notes": {
                "notesCount": notes_count,
                "noteGroupsCount": note_groups_count,
            },
            "ideas": {
                "ideasCount": ideas_count,
            },
            "customSections": {
                "count": custom_sections.len(),
                "sections": docs_to_json(&custom_sections),
            },
            "finance": {
                "currency": currency,
                "accountCount": accounts.len(),
                "totalBalance": to_decimal(total_balance_cents),
                "monthlyIncome": to_decimal(month_income_cents),
                "monthlyExpense": to_decimal(month_expense_cents),
                "monthlyNet": to_decimal(month_income_cents - month_expense_cents),
                "activeFinancialReminders": upcoming_fin_reminders,
            },
            "life": {
                "activeGoalsCount": active_goals_count,
                "activeHabitsCount": active_habits_count,
                "activeProjectsCount": active_projects_count,
                "documentsCount": documents_count,
            }
        }
    })))
}

async fn dashboard_today(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<TodayQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let ws_scope = workspace_scope_filter(ws_oid, user_oid, is_personal);

    let offset_mins = query.tz_offset_minutes.unwrap_or(0).clamp(-720, 840);
    let now_utc = Utc::now();
    let local_now = now_utc + Duration::minutes(offset_mins);
    let local_start = Utc
        .with_ymd_and_hms(local_now.year(), local_now.month(), local_now.day(), 0, 0, 0)
        .single()
        .unwrap_or(local_now);
    let utc_start = local_start - Duration::minutes(offset_mins);
    let utc_end = utc_start + Duration::days(1) - Duration::milliseconds(1);

    let start_bson = BsonDateTime::from_millis(utc_start.timestamp_millis());
    let end_bson = BsonDateTime::from_millis(utc_end.timestamp_millis());
    let today_weekday = weekday_name_from_chrono(local_now.weekday());

    // 1. Today's tasks & overdue tasks
    let all_ws_tasks: Vec<Document> = state
        .db
        .col("tasks")
        .find(doc! {
            "$and": [
                ws_scope.clone(),
                { "isDeleted": { "$ne": true } }
            ]
        })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let start_ms = start_bson.timestamp_millis();
    let end_ms = end_bson.timestamp_millis();

    let mut today_tasks: Vec<Document> = Vec::new();
    let mut overdue_tasks: Vec<Document> = Vec::new();
    let mut today_completed = 0usize;

    for t in &all_ws_tasks {
        let status = t.get_str("status").unwrap_or("Backlog");
        let due_ms = t.get_datetime("dueDate").ok().map(|dt| dt.timestamp_millis());
        let created_ms = t.get_datetime("createdAt").ok().map(|dt| dt.timestamp_millis());

        if let Some(dm) = due_ms {
            if dm >= start_ms && dm <= end_ms {
                if is_task_done(status) {
                    today_completed += 1;
                }
                today_tasks.push(t.clone());
            } else if dm < start_ms && is_task_pending(status) {
                overdue_tasks.push(t.clone());
            }
        } else if let Some(cm) = created_ms {
            if cm >= start_ms && cm <= end_ms {
                if is_task_done(status) {
                    today_completed += 1;
                }
                today_tasks.push(t.clone());
            }
        }
    }

    // 2. Today's routines
    let all_routines: Vec<Document> = state
        .db
        .col("routines")
        .find(doc! {
            "$and": [
                ws_scope,
                { "isDeleted": { "$ne": true }, "isActive": true }
            ]
        })
        .sort(doc! { "startTime": 1, "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let today_routines: Vec<Document> = all_routines
        .into_iter()
        .filter(|r| is_routine_due_on_weekday(r, today_weekday))
        .collect();

    // 3. Today's reminders (user-scoped)
    let user_filter = oid_or_str_doc("userId", &user.id);
    let today_reminders: Vec<Document> = state
        .db
        .col("reminders")
        .find(doc! {
            "$and": [
                user_filter.clone(),
                {
                    "status": "pending",
                    "remindAt": { "$lte": end_bson }
                }
            ]
        })
        .sort(doc! { "remindAt": 1 })
        .await?
        .try_collect()
        .await?;

    // 4. Today's calendar events (overlapping [utc_start, utc_end])
    let today_events: Vec<Document> = state
        .db
        .col("calendarevents")
        .find(doc! {
            "$and": [
                user_filter.clone(),
                {
                    "isDeleted": { "$ne": true },
                    "startAt": { "$lte": end_bson },
                    "endAt": { "$gte": start_bson }
                }
            ]
        })
        .sort(doc! { "startAt": 1 })
        .await?
        .try_collect()
        .await?;

    // 5. Today's & overdue financial reminders (strictly userId-scoped)
    let fin_reminders: Vec<Document> = state
        .db
        .col("financialreminders")
        .find(doc! {
            "$and": [
                user_filter,
                {
                    "isDeleted": { "$ne": true },
                    "status": "active",
                    "nextDueDate": { "$lte": end_bson }
                }
            ]
        })
        .sort(doc! { "nextDueDate": 1 })
        .await?
        .try_collect()
        .await?;

    let fin_serialized: Vec<Value> = fin_reminders
        .iter()
        .map(|fr| {
            let mut val = doc_to_json(fr);
            let is_overdue = fr
                .get_datetime("nextDueDate")
                .map(|dt| dt.timestamp_millis() < start_ms)
                .unwrap_or(false);
            if let Some(obj) = val.as_object_mut() {
                obj.insert("isOverdue".to_string(), json!(is_overdue));
                obj.insert(
                    "_id".to_string(),
                    json!(get_id_string(fr, "_id").unwrap_or_default()),
                );
            }
            val
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "date": local_now.format("%Y-%m-%d").to_string(),
        "weekday": today_weekday,
        "today": {
            "tasks": docs_to_json(&today_tasks),
            "overdueTasks": docs_to_json(&overdue_tasks),
            "routines": docs_to_json(&today_routines),
            "reminders": docs_to_json(&today_reminders),
            "calendarEvents": docs_to_json(&today_events),
            "financialReminders": fin_serialized,
            "summary": {
                "tasksDueToday": today_tasks.len(),
                "tasksCompletedToday": today_completed,
                "overdueTasksCount": overdue_tasks.len(),
                "routinesDueToday": today_routines.len(),
                "pendingRemindersCount": today_reminders.len(),
                "calendarEventsCount": today_events.len(),
                "financialRemindersCount": fin_reminders.len(),
            }
        }
    })))
}

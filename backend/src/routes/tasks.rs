use std::collections::{HashMap, HashSet};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{bson_to_json, doc_to_json, get_id_string, json_to_bson, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::notifications::{
    filter_push_allowed_users, get_user_timezone_or_default, local_date_time_to_utc,
    send_push_to_users, to_local_dt,
};
use crate::services::cloudinary::delete_attachments_list;
use crate::services::workspace::{
    has_module_permission, resolve_active_workspace, verify_workspace_access, workspace_scope_filter,
    Role,
};
use crate::state::AppState;

const VALID_STATUSES: &[&str] = &[
    "Inbox",
    "Planned",
    "In Progress",
    "Completed",
    "Cancelled",
    "Backlog",
    "To Do",
    "In Review",
    "Done",
    "Blocked",
    "Problem/Error",
];

const VALID_PRIORITIES: &[&str] = &["Low", "Medium", "High", "Urgent"];
const SEVEN_DAYS_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/tasks", get(list_tasks).post(create_task))
        .route(
            "/api/tasks/{id}",
            get(get_task).patch(update_task).delete(delete_task),
        )
        .route(
            "/api/tasks/{id}/comments",
            get(list_task_comments).post(add_task_comment),
        )
        .route(
            "/api/tasks/{id}/comments/{comment_id}",
            delete(delete_task_comment),
        )
        .route("/api/tasks/{id}/history", get(get_task_history))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TaskListQuery {
    status: Option<String>,
    priority: Option<String>,
    timeframe: Option<String>,
    #[serde(alias = "date_start")]
    date_start: Option<String>,
    #[serde(alias = "date_end")]
    date_end: Option<String>,
    project_id: Option<String>,
    assignee_id: Option<String>,
    search: Option<String>,
    limit: Option<i64>,
    skip: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInput {
    url: String,
    public_id: String,
    #[serde(default)]
    resource_type: Option<String>,
    #[serde(default)]
    original_filename: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTaskBody {
    title: String,
    description: Option<String>,
    notes: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    due_time: Option<String>,
    start_date: Option<String>,
    start_time: Option<String>,
    recurring_schedule: Option<String>,
    project_id: Option<String>,
    related_goal_id: Option<String>,
    tags: Option<Vec<String>>,
    reminder_time: Option<String>,
    assignee_id: Option<String>,
    attachments: Option<Vec<AttachmentInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskBody {
    title: Option<String>,
    description: Option<Value>,
    notes: Option<Value>,
    status: Option<String>,
    priority: Option<String>,
    due_date: Option<Value>,
    due_time: Option<Value>,
    start_date: Option<Value>,
    start_time: Option<Value>,
    recurring_schedule: Option<Value>,
    project_id: Option<Value>,
    related_goal_id: Option<Value>,
    tags: Option<Vec<String>>,
    reminder_time: Option<Value>,
    assignee_id: Option<Value>,
    attachments: Option<Vec<AttachmentInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCommentBody {
    content: String,
    attachments: Option<Vec<AttachmentInput>>,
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
            let dt = Utc.from_utc_datetime(&ndt);
            return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
        }
    }
    None
}

fn slugify(input: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_dash = true;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

async fn generate_unique_task_slug(db: &Db, ws_oid: ObjectId, title: &str) -> AppResult<String> {
    let base = slugify(title, "task");
    let col = db.col("tasks");
    let mut slug = base.clone();
    let mut counter = 1u32;
    loop {
        let exists = col
            .find_one(doc! {
                "workspaceId": ws_oid,
                "slug": &slug,
                "isDeleted": { "$ne": true }
            })
            .await?;
        if exists.is_none() {
            return Ok(slug);
        }
        if counter > 20 {
            let suffix = ObjectId::new().to_hex();
            return Ok(format!("{base}-{}", &suffix[suffix.len().saturating_sub(6)..]));
        }
        slug = format!("{base}-{counter}");
        counter += 1;
    }
}

fn format_attachments_bson(atts: &[AttachmentInput]) -> Vec<Bson> {
    atts.iter()
        .map(|a| {
            let mut d = doc! {
                "url": &a.url,
                "publicId": &a.public_id,
            };
            if let Some(rt) = &a.resource_type {
                d.insert("resourceType", rt);
            }
            if let Some(fname) = &a.original_filename {
                d.insert("originalFilename", fname);
            }
            Bson::Document(d)
        })
        .collect()
}

fn extract_attachments_meta(doc: &Document) -> Vec<(String, Option<String>)> {
    let Ok(arr) = doc.get_array("attachments") else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let d = item.as_document()?;
            let pid = d.get_str("publicId").ok()?.trim().to_string();
            if pid.is_empty() {
                return None;
            }
            let rtype = d.get_str("resourceType").ok().map(|s| s.to_string());
            Some((pid, rtype))
        })
        .collect()
}

fn format_populated_user(user_doc: &Document) -> Value {
    let id = get_id_string(user_doc, "_id").unwrap_or_default();
    let name = user_doc.get_str("name").unwrap_or("Team Member");
    let email = user_doc.get_str("email").unwrap_or("");
    let avatar_pub = user_doc
        .get_str("avatarPublicId")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let avatar_url = user_doc
        .get_str("avatarUrl")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let raw_image = user_doc
        .get_str("image")
        .ok()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let resolved_image = if let Some(pid) = avatar_pub {
        format!("/api/assets/{pid}?resourceType=image")
    } else if let Some(url) = avatar_url {
        url.to_string()
    } else if let Some(img) = raw_image {
        img.to_string()
    } else {
        String::new()
    };

    json!({
        "_id": id,
        "name": name,
        "email": email,
        "image": resolved_image,
        "avatarUrl": avatar_url,
        "avatarPublicId": avatar_pub,
    })
}

async fn populate_tasks_with_assignees_and_reminders(
    db: &Db,
    tasks: Vec<Document>,
) -> AppResult<Vec<Value>> {
    if tasks.is_empty() {
        return Ok(Vec::new());
    }

    let mut assignee_oids: Vec<ObjectId> = Vec::new();
    let mut task_id_values: Vec<Bson> = Vec::new();

    for t in &tasks {
        if let Some(tid) = t.get("_id") {
            task_id_values.push(tid.clone());
            if let Some(oid) = tid.as_object_id() {
                task_id_values.push(Bson::String(oid.to_hex()));
            }
        }
        if let Some(aid_str) = get_id_string(t, "assigneeId") {
            if let Some(oid) = parse_oid(&aid_str) {
                if !assignee_oids.contains(&oid) {
                    assignee_oids.push(oid);
                }
            }
        }
    }

    let mut user_map: HashMap<String, Value> = HashMap::new();
    if !assignee_oids.is_empty() {
        let mut cursor = db
            .col("users")
            .find(doc! { "_id": { "$in": assignee_oids } })
            .await?;
        while let Some(u) = cursor.try_next().await? {
            if let Some(uid) = get_id_string(&u, "_id") {
                user_map.insert(uid, format_populated_user(&u));
            }
        }
    }

    let mut reminder_map: HashMap<String, Value> = HashMap::new();
    if !task_id_values.is_empty() {
        let mut cursor = db
            .col("reminders")
            .find(doc! {
                "entityType": "Task",
                "entityId": { "$in": task_id_values },
                "status": "pending"
            })
            .await?;
        while let Some(r) = cursor.try_next().await? {
            if let Some(eid) = get_id_string(&r, "entityId") {
                reminder_map.entry(eid).or_insert_with(|| doc_to_json(&r));
            }
        }
    }

    let mut out = Vec::with_capacity(tasks.len());
    for t in &tasks {
        let mut val = doc_to_json(t);
        if let Some(obj) = val.as_object_mut() {
            let tid = get_id_string(t, "_id").unwrap_or_default();
            obj.insert(
                "reminder".to_string(),
                reminder_map.get(&tid).cloned().unwrap_or(Value::Null),
            );
            if let Some(aid) = get_id_string(t, "assigneeId") {
                if let Some(u_val) = user_map.get(&aid) {
                    obj.insert("assigneeId".to_string(), u_val.clone());
                }
            }
        }
        out.push(val);
    }

    Ok(out)
}

fn task_find_filter(id_or_slug: &str, scope: &Document) -> Document {
    let mut base = scope.clone();
    base.insert("isDeleted", doc! { "$ne": true });
    if let Some(oid) = parse_oid(id_or_slug) {
        base.insert("_id", oid);
    } else {
        base.insert("slug", id_or_slug);
    }
    base
}

fn is_done_status(s: &str) -> bool {
    s == "Completed" || s == "Done"
}

async fn eod_congrats_date(db: &Db, user_oid: ObjectId) -> BsonDateTime {
    let now = Utc::now();
    let tz = get_user_timezone_or_default(db, &user_oid.to_hex()).await;
    let local_date = to_local_dt(now, &tz).date_naive();
    let eod = local_date_time_to_utc(&tz, local_date, 23, 50);
    let target = if now > eod {
        now + Duration::minutes(10)
    } else {
        eod
    };
    BsonDateTime::from_millis(target.timestamp_millis())
}

async fn sync_task_reminder_on_update(
    db: &Db,
    user_oid: ObjectId,
    task_oid: ObjectId,
    status_opt: Option<&str>,
    reminder_time_opt: Option<&Value>,
) -> AppResult<()> {
    let reminders = db.col("reminders");
    let entity_match = oid_or_str_doc("entityId", &task_oid.to_hex());

    if let Some(st) = status_opt {
        if is_done_status(st) || st == "Cancelled" {
            let mut del_filter = entity_match.clone();
            del_filter.insert("userId", user_oid);
            del_filter.insert("entityType", "Task");
            reminders.delete_many(del_filter).await?;

            if is_done_status(st) {
                let now = now_bson();
                let remind_at = eod_congrats_date(db, user_oid).await;
                let _ = reminders
                    .insert_one(doc! {
                        "_id": ObjectId::new(),
                        "userId": user_oid,
                        "entityType": "Task",
                        "entityId": task_oid,
                        "remindAt": remind_at,
                        "status": "pending",
                        "notificationType": "in-app",
                        "metadata": { "isCompletionCongrats": true },
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
            return Ok(());
        }
    }

    if let Some(rt_val) = reminder_time_opt {
        match rt_val {
            Value::Null => {
                let mut del_filter = entity_match;
                del_filter.insert("userId", user_oid);
                del_filter.insert("entityType", "Task");
                reminders.delete_many(del_filter).await?;
            }
            Value::String(s) if s.trim().is_empty() => {
                let mut del_filter = entity_match;
                del_filter.insert("userId", user_oid);
                del_filter.insert("entityType", "Task");
                reminders.delete_many(del_filter).await?;
            }
            Value::String(s) => {
                let dt = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid reminderTime format"))?;
                let mut find_filter = entity_match;
                find_filter.insert("userId", user_oid);
                find_filter.insert("entityType", "Task");
                find_filter.insert("status", "pending");

                let now = now_bson();
                let updated = reminders
                    .find_one_and_update(
                        find_filter,
                        doc! { "$set": { "remindAt": dt, "updatedAt": now } },
                    )
                    .await?;
                if updated.is_none() {
                    reminders
                        .insert_one(doc! {
                            "_id": ObjectId::new(),
                            "userId": user_oid,
                            "entityType": "Task",
                            "entityId": task_oid,
                            "remindAt": dt,
                            "status": "pending",
                            "notificationType": "in-app",
                            "createdAt": now,
                            "updatedAt": now,
                        })
                        .await?;
                }
            }
            _ => {}
        }
    }

    Ok(())
}

async fn list_tasks(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<TaskListQuery>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";

    let mut and_clauses = vec![
        workspace_scope_filter(ws_oid, user_oid, is_personal),
        doc! { "isDeleted": { "$ne": true } },
    ];

    if let Some(status) = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        and_clauses.push(doc! { "status": status });
    }
    if let Some(priority) = query.priority.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "Any") {
        and_clauses.push(doc! { "priority": priority });
    }
    if let Some(proj) = query.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(oid_or_str_doc("projectId", proj));
    }
    if let Some(assignee) = query.assignee_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        and_clauses.push(oid_or_str_doc("assigneeId", assignee));
    }
    if let Some(search) = query.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let escaped = regex_escape(search);
        let rx = mongodb::bson::Regex {
            pattern: escaped,
            options: "i".to_string(),
        };
        and_clauses.push(doc! {
            "$or": [
                { "title": rx.clone() },
                { "description": rx.clone() },
                { "tags": rx }
            ]
        });
    }

    // Timeframe / date range filter matching filterTranslators.ts
    let (start_dt, end_dt) = resolve_date_range(
        query.timeframe.as_deref(),
        query.date_start.as_deref(),
        query.date_end.as_deref(),
    );
    if start_dt.is_some() || end_dt.is_some() {
        let mut due_cond = doc! { "$exists": true };
        let mut created_cond = Document::new();
        if let Some(s) = start_dt {
            due_cond.insert("$gte", s);
            created_cond.insert("$gte", s);
        }
        if let Some(e) = end_dt {
            due_cond.insert("$lt", e);
            created_cond.insert("$lt", e);
        }
        and_clauses.push(doc! {
            "$or": [
                { "dueDate": due_cond },
                { "dueDate": { "$exists": false }, "createdAt": created_cond.clone() },
                { "dueDate": Bson::Null, "createdAt": created_cond }
            ]
        });
    }

    let filter = doc! { "$and": and_clauses };
    let tasks_col = state.db.col("tasks");
    let mut find = tasks_col.find(filter).sort(doc! { "createdAt": -1 });
    if let Some(skip) = query.skip {
        find = find.skip(skip);
    }
    if let Some(limit) = query.limit.filter(|l| *l > 0) {
        find = find.limit(limit.min(500));
    }

    let raw_tasks: Vec<Document> = find.await?.try_collect().await?;
    let populated = populate_tasks_with_assignees_and_reminders(&state.db, raw_tasks).await?;

    Ok(Json(json!({
        "success": true,
        "tasks": populated
    })))
}

async fn create_task(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateTaskBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body.title.trim();
    if title.is_empty() || title.len() > 500 {
        return Err(AppError::bad_request("Title must be between 1 and 500 characters"));
    }
    if let Some(desc) = &body.description {
        if desc.len() > 5000 {
            return Err(AppError::bad_request("Description cannot exceed 5000 characters"));
        }
    }
    if let Some(notes) = &body.notes {
        if notes.len() > 10000 {
            return Err(AppError::bad_request("Notes cannot exceed 10000 characters"));
        }
    }

    let status = body.status.as_deref().unwrap_or("Backlog");
    if !VALID_STATUSES.contains(&status) {
        return Err(AppError::bad_request("Invalid task status"));
    }
    let priority = body.priority.as_deref().unwrap_or("Medium");
    if !VALID_PRIORITIES.contains(&priority) {
        return Err(AppError::bad_request("Invalid task priority"));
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
            Some(("tasks", "create")),
        )
        .await?;
    }

    let mut assignee_oid: Option<ObjectId> = None;
    if let Some(aid) = body.assignee_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let oid = parse_oid(aid).ok_or_else(|| AppError::bad_request("Invalid assigneeId"))?;
        if aid != user.id && ws_type == "team" {
            let member = state
                .db
                .col("workspacememberships")
                .find_one(doc! {
                    "workspaceId": ws_oid,
                    "userId": oid,
                    "status": { "$ne": "suspended" }
                })
                .await?;
            if member.is_none() {
                return Err(AppError::bad_request(
                    "Assignee is not an active member of this workspace",
                ));
            }
        }
        assignee_oid = Some(oid);
    }

    let slug = generate_unique_task_slug(&state.db, ws_oid, title).await?;
    let now = now_bson();
    let task_oid = ObjectId::new();

    let mut task_doc = doc! {
        "_id": task_oid,
        "userId": user_oid,
        "workspaceId": ws_oid,
        "slug": &slug,
        "title": title,
        "status": status,
        "priority": priority,
        "tags": body.tags.unwrap_or_default(),
        "attachments": body.attachments.as_deref().map(format_attachments_bson).unwrap_or_default(),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(aid) = assignee_oid {
        task_doc.insert("assigneeId", aid);
    }
    if let Some(desc) = &body.description {
        task_doc.insert("description", desc);
    }
    if let Some(notes) = &body.notes {
        task_doc.insert("notes", notes);
    }
    if let Some(dd) = body.due_date.as_deref().and_then(parse_flexible_date) {
        task_doc.insert("dueDate", dd);
    }
    if let Some(dt) = &body.due_time {
        task_doc.insert("dueTime", dt);
    }
    if let Some(sd) = body.start_date.as_deref().and_then(parse_flexible_date) {
        task_doc.insert("startDate", sd);
    }
    if let Some(st) = &body.start_time {
        task_doc.insert("startTime", st);
    }
    if let Some(rs) = &body.recurring_schedule {
        task_doc.insert("recurringSchedule", rs);
    }
    if let Some(pid) = body.project_id.as_deref().and_then(parse_oid) {
        task_doc.insert("projectId", pid);
    }
    if let Some(gid) = body.related_goal_id.as_deref().and_then(parse_oid) {
        task_doc.insert("relatedGoalId", gid);
    }
    if is_done_status(status) {
        task_doc.insert("completedAt", now);
    }

    state.db.col("tasks").insert_one(task_doc.clone()).await?;

    let _ = state
        .db
        .col("taskhistories")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "taskId": task_oid,
            "taskTitle": title,
            "action": "Created task",
            "timestamp": now,
        })
        .await;

    if let Some(aid) = assignee_oid {
        if aid != user_oid {
            let notif_id = ObjectId::new();
            let link = format!("/dashboard/tasks/{slug}");
            let _ = state
                .db
                .col("notifications")
                .insert_one(doc! {
                    "_id": notif_id,
                    "userId": aid,
                    "type": "TASK_ASSIGNED",
                    "title": "New Task Assigned",
                    "body": format!("You have been assigned to task: {title}"),
                    "entityType": "TASK",
                    "entityId": task_oid.to_hex(),
                    "url": &link,
                    "status": "SENT",
                    "sentAt": now,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await;
            state.hub.notify_user(
                &aid.to_hex(),
                json!({
                    "type": "task_assigned",
                    "notificationId": notif_id.to_hex(),
                    "title": "New Task Assigned",
                    "message": format!("You have been assigned to task: {title}"),
                    "link": &link,
                }),
            );
            let push_state = state.clone();
            let push_uid = aid.to_hex();
            let push_body = format!("You have been assigned to task: {title}");
            let push_link = link.clone();
            let push_eid = task_oid.to_hex();
            let push_nid = notif_id.to_hex();
            tokio::spawn(async move {
                let allowed = filter_push_allowed_users(
                    &push_state.db,
                    std::slice::from_ref(&push_uid),
                    false,
                )
                .await;
                if !allowed.is_empty() {
                    let _ = send_push_to_users(
                        &push_state.http,
                        &push_state.config,
                        &push_state.db,
                        &allowed,
                        "New Task Assigned",
                        &push_body,
                        Some(&push_link),
                        Some("TASK_ASSIGNED"),
                        Some(&push_eid),
                        Some(&push_nid),
                        None,
                    )
                    .await;
                }
            });
        }
    }

    if let Some(rt) = body.reminder_time.as_deref().filter(|s| !s.trim().is_empty()) {
        if let Some(dt) = parse_flexible_date(rt) {
            let rem_user_oid = assignee_oid.unwrap_or(user_oid);
            let _ = state
                .db
                .col("reminders")
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "userId": rem_user_oid,
                    "entityType": "Task",
                    "entityId": task_oid,
                    "remindAt": dt,
                    "status": "pending",
                    "notificationType": "in-app",
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await;
        }
    }

    let mut populated = populate_tasks_with_assignees_and_reminders(&state.db, vec![task_doc]).await?;
    let task_val = populated.pop().unwrap_or(Value::Null);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "task": task_val
        })),
    ))
}

async fn get_task(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let is_personal = ws.get_str("type").unwrap_or("personal") == "personal";
    let scope = workspace_scope_filter(ws_oid, user_oid, is_personal);

    let filter = task_find_filter(&id, &scope);
    let task = state
        .db
        .col("tasks")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Task not found"))?;

    let mut populated = populate_tasks_with_assignees_and_reminders(&state.db, vec![task]).await?;
    let task_val = populated.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "task": task_val
    })))
}

async fn update_task(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateTaskBody>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal");
    let is_personal = ws_type == "personal";
    let scope = workspace_scope_filter(ws_oid, user_oid, is_personal);

    let filter = task_find_filter(&id, &scope);
    let old_task = state
        .db
        .col("tasks")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Task not found or access denied"))?;
    let task_oid = old_task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;

    if ws_type == "team" {
        let access = verify_workspace_access(
            &state.db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            None,
        )
        .await?;
        let is_creator = get_id_string(&old_task, "userId").as_deref() == Some(&user.id);
        if !is_creator && !has_module_permission(&access.membership, "tasks", "edit") {
            return Err(AppError::forbidden(
                "Insufficient permissions: cannot edit tasks",
            ));
        }
    }

    let now = now_bson();
    let mut set_doc = doc! { "updatedAt": now };

    if let Some(title) = &body.title {
        let t = title.trim();
        if t.is_empty() || t.len() > 500 {
            return Err(AppError::bad_request("Title must be between 1 and 500 characters"));
        }
        set_doc.insert("title", t);
    }
    if let Some(desc) = &body.description {
        match desc {
            Value::Null => {
                set_doc.insert("description", Bson::Null);
            }
            Value::String(s) => {
                if s.len() > 5000 {
                    return Err(AppError::bad_request("Description cannot exceed 5000 characters"));
                }
                set_doc.insert("description", s);
            }
            _ => {}
        }
    }
    if let Some(notes) = &body.notes {
        match notes {
            Value::Null => {
                set_doc.insert("notes", Bson::Null);
            }
            Value::String(s) => {
                if s.len() > 10000 {
                    return Err(AppError::bad_request("Notes cannot exceed 10000 characters"));
                }
                set_doc.insert("notes", s);
            }
            _ => {}
        }
    }
    if let Some(status) = &body.status {
        if !VALID_STATUSES.contains(&status.as_str()) {
            return Err(AppError::bad_request("Invalid task status"));
        }
        set_doc.insert("status", status);
        if is_done_status(status) {
            set_doc.insert("completedAt", now);
        } else {
            set_doc.insert("completedAt", Bson::Null);
        }
    }
    if let Some(priority) = &body.priority {
        if !VALID_PRIORITIES.contains(&priority.as_str()) {
            return Err(AppError::bad_request("Invalid task priority"));
        }
        set_doc.insert("priority", priority);
    }
    if let Some(dd) = &body.due_date {
        match dd {
            Value::Null => {
                set_doc.insert("dueDate", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("dueDate", Bson::Null);
            }
            Value::String(s) => {
                let parsed = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid dueDate"))?;
                set_doc.insert("dueDate", parsed);
            }
            _ => {}
        }
    }
    if let Some(dt) = &body.due_time {
        set_doc.insert("dueTime", json_to_bson(dt));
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
                let parsed = parse_flexible_date(s)
                    .ok_or_else(|| AppError::bad_request("Invalid startDate"))?;
                set_doc.insert("startDate", parsed);
            }
            _ => {}
        }
    }
    if let Some(st) = &body.start_time {
        set_doc.insert("startTime", json_to_bson(st));
    }
    if let Some(rs) = &body.recurring_schedule {
        set_doc.insert("recurringSchedule", json_to_bson(rs));
    }
    if let Some(pid) = &body.project_id {
        match pid {
            Value::Null => {
                set_doc.insert("projectId", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("projectId", Bson::Null);
            }
            Value::String(s) => {
                let oid = parse_oid(s).ok_or_else(|| AppError::bad_request("Invalid projectId"))?;
                set_doc.insert("projectId", oid);
            }
            _ => {}
        }
    }
    if let Some(gid) = &body.related_goal_id {
        match gid {
            Value::Null => {
                set_doc.insert("relatedGoalId", Bson::Null);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("relatedGoalId", Bson::Null);
            }
            Value::String(s) => {
                let oid = parse_oid(s).ok_or_else(|| AppError::bad_request("Invalid relatedGoalId"))?;
                set_doc.insert("relatedGoalId", oid);
            }
            _ => {}
        }
    }
    if let Some(tags) = &body.tags {
        set_doc.insert(
            "tags",
            Bson::Array(tags.iter().map(|t| Bson::String(t.clone())).collect()),
        );
    }

    let mut new_assignee_str: Option<Option<String>> = None;
    if let Some(aid_val) = &body.assignee_id {
        match aid_val {
            Value::Null => {
                set_doc.insert("assigneeId", Bson::Null);
                new_assignee_str = Some(None);
            }
            Value::String(s) if s.trim().is_empty() => {
                set_doc.insert("assigneeId", Bson::Null);
                new_assignee_str = Some(None);
            }
            Value::String(s) => {
                let aid_oid = parse_oid(s).ok_or_else(|| AppError::bad_request("Invalid assigneeId"))?;
                if s != &user.id && ws_type == "team" {
                    let member = state
                        .db
                        .col("workspacememberships")
                        .find_one(doc! {
                            "workspaceId": ws_oid,
                            "userId": aid_oid,
                            "status": { "$ne": "suspended" }
                        })
                        .await?;
                    if member.is_none() {
                        return Err(AppError::bad_request(
                            "Assignee is not an active member of this workspace",
                        ));
                    }
                }
                set_doc.insert("assigneeId", aid_oid);
                new_assignee_str = Some(Some(aid_oid.to_hex()));
            }
            _ => {}
        }
    }

    if let Some(atts) = &body.attachments {
        set_doc.insert("attachments", Bson::Array(format_attachments_bson(atts)));
    }

    let updated_task = state
        .db
        .col("tasks")
        .find_one_and_update(
            doc! { "_id": task_oid },
            doc! { "$set": set_doc },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Task not found"))?;

    // Background Cloudinary attachment diff cleanup
    if body.attachments.is_some() {
        let old_atts = extract_attachments_meta(&old_task);
        let new_ids: HashSet<String> = extract_attachments_meta(&updated_task)
            .into_iter()
            .map(|(pid, _)| pid)
            .collect();
        let removed: Vec<(String, Option<String>)> = old_atts
            .into_iter()
            .filter(|(pid, _)| !new_ids.contains(pid))
            .collect();
        if !removed.is_empty() {
            let http = state.http.clone();
            let cfg = state.config.clone();
            tokio::spawn(async move {
                let refs: Vec<(&str, Option<&str>)> = removed
                    .iter()
                    .map(|(p, r)| (p.as_str(), r.as_deref()))
                    .collect();
                delete_attachments_list(&http, &cfg, &refs).await;
            });
        }
    }

    // Record TaskHistory diffs
    let histories = state.db.col("taskhistories");
    let new_title = updated_task.get_str("title").unwrap_or("");
    let old_title = old_task.get_str("title").unwrap_or("");
    if old_title != new_title {
        let _ = histories
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "taskId": task_oid,
                "taskTitle": new_title,
                "action": "Title changed",
                "field": "title",
                "previousValue": old_title,
                "newValue": new_title,
                "timestamp": now,
            })
            .await;
    }

    let old_priority = old_task.get_str("priority").unwrap_or("");
    let new_priority = updated_task.get_str("priority").unwrap_or("");
    if old_priority != new_priority {
        let _ = histories
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "taskId": task_oid,
                "taskTitle": new_title,
                "action": format!("Priority changed to {new_priority}"),
                "field": "priority",
                "previousValue": old_priority,
                "newValue": new_priority,
                "timestamp": now,
            })
            .await;
    }

    let old_status = old_task.get_str("status").unwrap_or("");
    let new_status = updated_task.get_str("status").unwrap_or("");
    let slug = updated_task.get_str("slug").unwrap_or("");
    if old_status != new_status {
        let _ = histories
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "taskId": task_oid,
                "taskTitle": new_title,
                "action": format!("Status changed to {new_status}"),
                "field": "status",
                "previousValue": old_status,
                "newValue": new_status,
                "timestamp": now,
            })
            .await;

        let creator_id = get_id_string(&old_task, "userId");
        let current_assignee = get_id_string(&updated_task, "assigneeId");
        let notify_uid = if current_assignee.as_deref() == Some(&user.id) {
            creator_id
        } else {
            current_assignee
        };
        if let Some(target_uid) = notify_uid.filter(|s| s != &user.id) {
            if let Some(target_oid) = parse_oid(&target_uid) {
                let link = format!("/dashboard/tasks/{slug}");
                let notif_id = ObjectId::new();
                let _ = state
                    .db
                    .col("notifications")
                    .insert_one(doc! {
                        "_id": notif_id,
                        "userId": target_oid,
                        "type": "TASK_STATUS_CHANGED",
                        "title": "Task Status Updated",
                        "body": format!("Task \"{new_title}\" is now {new_status}"),
                        "entityType": "TASK",
                        "entityId": task_oid.to_hex(),
                        "url": &link,
                        "status": "SENT",
                        "sentAt": now,
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
                state.hub.notify_user(
                    &target_uid,
                    json!({
                        "type": "task_status_changed",
                        "notificationId": notif_id.to_hex(),
                        "title": "Task Status Updated",
                        "message": format!("Task \"{new_title}\" is now {new_status}"),
                        "link": &link,
                    }),
                );
                let push_state = state.clone();
                let push_uid = target_uid.clone();
                let push_body = format!("Task \"{new_title}\" is now {new_status}");
                let push_link = link.clone();
                let push_eid = task_oid.to_hex();
                let push_nid = notif_id.to_hex();
                tokio::spawn(async move {
                    let allowed = filter_push_allowed_users(
                        &push_state.db,
                        std::slice::from_ref(&push_uid),
                        false,
                    )
                    .await;
                    if !allowed.is_empty() {
                        let _ = send_push_to_users(
                            &push_state.http,
                            &push_state.config,
                            &push_state.db,
                            &allowed,
                            "Task Status Updated",
                            &push_body,
                            Some(&push_link),
                            Some("TASK_STATUS_CHANGED"),
                            Some(&push_eid),
                            Some(&push_nid),
                            None,
                        )
                        .await;
                    }
                });
            }
        }
    }

    if let Some(next_assignee) = new_assignee_str {
        let prev_assignee = get_id_string(&old_task, "assigneeId");
        if prev_assignee != next_assignee {
            let action_msg = if next_assignee.is_some() {
                "Task reassigned"
            } else {
                "Task unassigned"
            };
            let _ = histories
                .insert_one(doc! {
                    "_id": ObjectId::new(),
                    "userId": user_oid,
                    "taskId": task_oid,
                    "taskTitle": new_title,
                    "action": action_msg,
                    "timestamp": now,
                })
                .await;

            if let Some(aid_str) = next_assignee.filter(|s| s != &user.id) {
                if let Some(aid_oid) = parse_oid(&aid_str) {
                    let link = format!("/dashboard/tasks/{slug}");
                    let notif_id = ObjectId::new();
                    let _ = state
                        .db
                        .col("notifications")
                        .insert_one(doc! {
                            "_id": notif_id,
                            "userId": aid_oid,
                            "type": "TASK_ASSIGNED",
                            "title": "Task Assigned to You",
                            "body": format!("You have been assigned to task \"{new_title}\""),
                            "message": format!("You have been assigned to task \"{new_title}\""),
                            "entityType": "TASK",
                            "entityId": task_oid.to_hex(),
                            "url": &link,
                            "link": &link,
                            "status": "SENT",
                            "sentAt": now,
                            "createdAt": now,
                            "updatedAt": now,
                        })
                        .await;
                    state.hub.notify_user(
                        &aid_str,
                        json!({
                            "type": "task_assigned",
                            "notificationId": notif_id.to_hex(),
                            "title": "Task Assigned to You",
                            "message": format!("You have been assigned to task \"{new_title}\""),
                            "link": &link,
                        }),
                    );
                    let push_state = state.clone();
                    let push_uid = aid_str.clone();
                    let push_body = format!("You have been assigned to task \"{new_title}\"");
                    let push_link = link.clone();
                    let push_eid = task_oid.to_hex();
                    let push_nid = notif_id.to_hex();
                    tokio::spawn(async move {
                        let allowed = filter_push_allowed_users(
                            &push_state.db,
                            std::slice::from_ref(&push_uid),
                            false,
                        )
                        .await;
                        if !allowed.is_empty() {
                            let _ = send_push_to_users(
                                &push_state.http,
                                &push_state.config,
                                &push_state.db,
                                &allowed,
                                "Task Assigned to You",
                                &push_body,
                                Some(&push_link),
                                Some("TASK_ASSIGNED"),
                                Some(&push_eid),
                                Some(&push_nid),
                                None,
                            )
                            .await;
                        }
                    });
                }
            }
        }
    }

    sync_task_reminder_on_update(
        &state.db,
        user_oid,
        task_oid,
        body.status.as_deref(),
        body.reminder_time.as_ref(),
    )
    .await?;

    let mut populated = populate_tasks_with_assignees_and_reminders(&state.db, vec![updated_task]).await?;
    let task_val = populated.pop().unwrap_or(Value::Null);

    Ok(Json(json!({
        "success": true,
        "task": task_val
    })))
}

async fn delete_task(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref()).await?;
    let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let ws_type = ws.get_str("type").unwrap_or("personal");
    let is_personal = ws_type == "personal";
    let scope = workspace_scope_filter(ws_oid, user_oid, is_personal);

    let filter = task_find_filter(&id, &scope);
    let task = state
        .db
        .col("tasks")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Task not found or access denied"))?;
    let task_oid = task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;

    if ws_type == "team" && get_id_string(&task, "userId").as_deref() != Some(&user.id) {
        verify_workspace_access(
            &state.db,
            &user.id,
            &ws_oid.to_hex(),
            Role::Member,
            Some(("tasks", "delete")),
        )
        .await?;
    }

    let now = now_bson();
    let purge_at = BsonDateTime::from_millis(now.timestamp_millis() + SEVEN_DAYS_MS);
    let batch_id = ObjectId::new().to_hex();
    let title = task.get_str("title").unwrap_or("Task Item").to_string();

    let trash_attachments: Vec<Bson> = extract_attachments_meta(&task)
        .into_iter()
        .map(|(pid, rtype)| {
            let mut d = doc! {
                "publicId": pid,
                "cleanupStatus": "pending"
            };
            if let Some(rt) = rtype {
                d.insert("resourceType", rt);
            }
            Bson::Document(d)
        })
        .collect();

    state
        .db
        .col("tasks")
        .update_one(
            doc! { "_id": task_oid },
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
            "workspaceId": task.get("workspaceId").cloned().unwrap_or(Bson::ObjectId(ws_oid)),
            "entityType": "Task",
            "entityId": task_oid,
            "title": &title,
            "module": "Tasks & Projects",
            "deletedAt": now,
            "purgeAt": purge_at,
            "deletedBy": user_oid,
            "deletionBatchId": &batch_id,
            "status": "active",
            "attachments": trash_attachments,
            "metadata": doc! {},
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let mut rem_del = oid_or_str_doc("entityId", &task_oid.to_hex());
    rem_del.insert("entityType", "Task");
    let _ = state.db.col("reminders").delete_many(rem_del).await;

    let _ = state
        .db
        .col("taskhistories")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "taskId": task_oid,
            "taskTitle": title,
            "action": "Moved task to trash",
            "timestamp": now,
        })
        .await;

    Ok(Json(json!({ "success": true })))
}

async fn resolve_task_for_comments_or_history(
    db: &Db,
    user: &AuthUser,
    id_or_slug: &str,
) -> AppResult<Document> {
    let task_filter = if let Some(oid) = parse_oid(id_or_slug) {
        doc! { "_id": oid }
    } else {
        let ws = resolve_active_workspace(db, &user.id, user.active_workspace_id.as_deref()).await?;
        let ws_oid = ws.get_object_id("_id").map_err(|_| AppError::internal("Invalid workspace ID"))?;
        doc! { "slug": id_or_slug, "workspaceId": ws_oid, "isDeleted": { "$ne": true } }
    };

    let task = db
        .col("tasks")
        .find_one(task_filter)
        .await?
        .ok_or_else(|| AppError::not_found("Task not found"))?;

    let creator_match = get_id_string(&task, "userId").as_deref() == Some(&user.id);
    if !creator_match {
        if let Some(ws_id) = get_id_string(&task, "workspaceId") {
            verify_workspace_access(db, &user.id, &ws_id, Role::Viewer, None).await?;
        } else {
            return Err(AppError::forbidden("Access denied"));
        }
    }

    Ok(task)
}

async fn list_task_comments(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let task = resolve_task_for_comments_or_history(&state.db, &user, &id).await?;
    let task_oid = task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;

    let comments: Vec<Document> = state
        .db
        .col("taskcomments")
        .find(doc! { "taskId": task_oid })
        .sort(doc! { "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    let mut user_oids: Vec<ObjectId> = Vec::new();
    for c in &comments {
        if let Some(uid) = get_id_string(c, "userId").and_then(|s| parse_oid(&s)) {
            if !user_oids.contains(&uid) {
                user_oids.push(uid);
            }
        }
    }

    let mut user_map: HashMap<String, Value> = HashMap::new();
    if !user_oids.is_empty() {
        let mut cursor = state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": user_oids } })
            .await?;
        while let Some(u) = cursor.try_next().await? {
            if let Some(uid) = get_id_string(&u, "_id") {
                user_map.insert(uid, format_populated_user(&u));
            }
        }
    }

    let formatted: Vec<Value> = comments
        .iter()
        .map(|c| {
            let uid = get_id_string(c, "userId").unwrap_or_default();
            let u_val = user_map.get(&uid).cloned().unwrap_or_else(|| {
                json!({
                    "_id": uid,
                    "name": "Team Member",
                    "email": "",
                    "image": "",
                    "avatarUrl": Value::Null,
                    "avatarPublicId": Value::Null,
                })
            });
            json!({
                "_id": get_id_string(c, "_id").unwrap_or_default(),
                "taskId": task_oid.to_hex(),
                "content": c.get_str("content").unwrap_or(""),
                "attachments": c.get("attachments").map(bson_to_json).unwrap_or_else(|| json!([])),
                "createdAt": c.get("createdAt").map(bson_to_json).unwrap_or_else(|| json!(Utc::now().to_rfc3339())),
                "user": u_val,
            })
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "comments": formatted
    })))
}

async fn add_task_comment(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<CreateCommentBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let content = body.content.trim();
    if content.is_empty() || content.len() > 5000 {
        return Err(AppError::bad_request(
            "Comment content must be between 1 and 5000 characters",
        ));
    }

    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let task = resolve_task_for_comments_or_history(&state.db, &user, &id).await?;
    let task_oid = task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;
    let ws_oid = task
        .get_object_id("workspaceId")
        .unwrap_or_else(|_| ObjectId::new());
    let task_title = task.get_str("title").unwrap_or("Task").to_string();
    let task_slug = task.get_str("slug").unwrap_or("").to_string();

    let now = now_bson();
    let comment_oid = ObjectId::new();
    let atts_bson = body
        .attachments
        .as_deref()
        .map(format_attachments_bson)
        .unwrap_or_default();

    let comment_doc = doc! {
        "_id": comment_oid,
        "taskId": task_oid,
        "workspaceId": ws_oid,
        "userId": user_oid,
        "content": content,
        "attachments": atts_bson,
        "createdAt": now,
        "updatedAt": now,
    };
    state.db.col("taskcomments").insert_one(comment_doc.clone()).await?;

    let _ = state
        .db
        .col("taskhistories")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": user_oid,
            "taskId": task_oid,
            "taskTitle": &task_title,
            "action": "Commented on task",
            "timestamp": now,
        })
        .await;

    // Notify creator and assignee (excluding commenter)
    let mut recipients = HashSet::new();
    if let Some(cid) = get_id_string(&task, "userId") {
        if cid != user.id {
            recipients.insert(cid);
        }
    }
    if let Some(aid) = get_id_string(&task, "assigneeId") {
        if aid != user.id {
            recipients.insert(aid);
        }
    }

    let snippet: String = content.chars().take(80).collect();
    let push_snippet: String = content.chars().take(100).collect();
    let link = format!("/dashboard/tasks/{task_slug}");
    let sender_name = if user.name.is_empty() {
        "A teammate"
    } else {
        user.name.as_str()
    };

    for recipient_id in recipients {
        if let Some(rec_oid) = parse_oid(&recipient_id) {
            let notif_id = ObjectId::new();
            let notif_body = format!("{sender_name}: \"{snippet}\"");
            let _ = state
                .db
                .col("notifications")
                .insert_one(doc! {
                    "_id": notif_id,
                    "userId": rec_oid,
                    "type": "TASK_COMMENT",
                    "title": format!("New Comment on \"{task_title}\""),
                    "body": &notif_body,
                    "message": &notif_body,
                    "url": &link,
                    "link": &link,
                    "status": "SENT",
                    "sentAt": now,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await;

            state.hub.notify_user(
                &recipient_id,
                json!({
                    "type": "task_comment",
                    "notificationId": notif_id.to_hex(),
                    "title": format!("Comment on \"{task_title}\""),
                    "message": notif_body,
                    "link": &link,
                }),
            );

            // Respect pushEnabled/quietHours and cleanup invalid tokens via send_push_to_users
            let push_state = state.clone();
            let push_uid = recipient_id.clone();
            let title_p = format!("Comment on \"{task_title}\"");
            let body_p = format!("{sender_name}: \"{push_snippet}\"");
            let link_p = link.clone();
            let eid_p = task_oid.to_hex();
            let nid_p = notif_id.to_hex();
            tokio::spawn(async move {
                let allowed = filter_push_allowed_users(
                    &push_state.db,
                    std::slice::from_ref(&push_uid),
                    false,
                )
                .await;
                if !allowed.is_empty() {
                    let _ = send_push_to_users(
                        &push_state.http,
                        &push_state.config,
                        &push_state.db,
                        &allowed,
                        &title_p,
                        &body_p,
                        Some(&link_p),
                        Some("task_comment"),
                        Some(&eid_p),
                        Some(&nid_p),
                        None,
                    )
                    .await;
                }
            });
        }
    }

    let u_val = if let Ok(Some(u_doc)) = state.db.col("users").find_one(doc! { "_id": user_oid }).await {
        format_populated_user(&u_doc)
    } else {
        json!({
            "_id": user.id,
            "name": user.name,
            "email": user.email,
            "image": "",
            "avatarUrl": Value::Null,
            "avatarPublicId": Value::Null,
        })
    };

    let formatted = json!({
        "_id": comment_oid.to_hex(),
        "taskId": task_oid.to_hex(),
        "content": content,
        "attachments": comment_doc.get("attachments").map(bson_to_json).unwrap_or_else(|| json!([])),
        "createdAt": comment_doc.get("createdAt").map(bson_to_json).unwrap_or_else(|| json!(Utc::now().to_rfc3339())),
        "user": u_val,
    });

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "comment": formatted
        })),
    ))
}

async fn delete_task_comment(
    State(state): State<AppState>,
    user: AuthUser,
    Path((id, comment_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let comment_oid = parse_oid(&comment_id).ok_or_else(|| AppError::bad_request("Invalid comment ID"))?;
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let comment = state
        .db
        .col("taskcomments")
        .find_one(doc! { "_id": comment_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Comment not found"))?;

    let task = resolve_task_for_comments_or_history(&state.db, &user, &id).await?;
    let task_oid = task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;

    if get_id_string(&comment, "taskId").as_deref() != Some(&task_oid.to_hex()) {
        return Err(AppError::not_found("Comment does not belong to this task"));
    }

    let is_author = get_id_string(&comment, "userId").as_deref() == Some(&user.id);
    let is_task_owner = get_id_string(&task, "userId").as_deref() == Some(&user.id);
    let mut is_ws_manager = false;
    if let Ok(ws_oid) = task.get_object_id("workspaceId") {
        if let Ok(Some(mem)) = state
            .db
            .col("workspacememberships")
            .find_one(doc! { "workspaceId": ws_oid, "userId": user_oid })
            .await
        {
            let role = mem.get_str("role").unwrap_or("viewer");
            if role == "owner" || role == "admin" {
                is_ws_manager = true;
            }
        }
    }

    if !is_author && !is_task_owner && !is_ws_manager {
        return Err(AppError::forbidden(
            "You do not have permission to delete this comment",
        ));
    }

    let atts = extract_attachments_meta(&comment);
    if !atts.is_empty() {
        let http = state.http.clone();
        let cfg = state.config.clone();
        tokio::spawn(async move {
            let refs: Vec<(&str, Option<&str>)> = atts
                .iter()
                .map(|(p, r)| (p.as_str(), r.as_deref()))
                .collect();
            delete_attachments_list(&http, &cfg, &refs).await;
        });
    }

    state
        .db
        .col("taskcomments")
        .delete_one(doc! { "_id": comment_oid })
        .await?;

    Ok(Json(json!({ "success": true })))
}

async fn get_task_history(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let task = resolve_task_for_comments_or_history(&state.db, &user, &id).await?;
    let task_oid = task.get_object_id("_id").map_err(|_| AppError::internal("Invalid task ID"))?;

    let history_docs: Vec<Document> = state
        .db
        .col("taskhistories")
        .find(oid_or_str_doc("taskId", &task_oid.to_hex()))
        .sort(doc! { "timestamp": -1 })
        .await?
        .try_collect()
        .await?;

    let history: Vec<Value> = history_docs.iter().map(doc_to_json).collect();
    Ok(Json(json!({
        "success": true,
        "history": history
    })))
}

fn resolve_date_range(
    timeframe: Option<&str>,
    date_start: Option<&str>,
    date_end: Option<&str>,
) -> (Option<BsonDateTime>, Option<BsonDateTime>) {
    let now = Utc::now();
    let today_start = Utc
        .with_ymd_and_hms(now.year(), now.month(), now.day(), 0, 0, 0)
        .single()
        .unwrap_or(now);

    match timeframe {
        Some("today") => {
            let end = today_start + Duration::days(1);
            (
                Some(BsonDateTime::from_millis(today_start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        Some("week") => {
            let weekday_num = today_start.weekday().num_days_from_sunday() as i64;
            let start = today_start - Duration::days(weekday_num);
            let end = start + Duration::days(7);
            (
                Some(BsonDateTime::from_millis(start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        Some("month") => {
            let start = Utc
                .with_ymd_and_hms(now.year(), now.month(), 1, 0, 0, 0)
                .single()
                .unwrap_or(today_start);
            let (next_y, next_m) = if now.month() == 12 {
                (now.year() + 1, 1)
            } else {
                (now.year(), now.month() + 1)
            };
            let end = Utc
                .with_ymd_and_hms(next_y, next_m, 1, 0, 0, 0)
                .single()
                .unwrap_or(start + Duration::days(30));
            (
                Some(BsonDateTime::from_millis(start.timestamp_millis())),
                Some(BsonDateTime::from_millis(end.timestamp_millis())),
            )
        }
        _ => {
            let s = date_start.and_then(parse_flexible_date);
            let e = date_end.and_then(|raw| {
                let trimmed = raw.trim();
                if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
                    return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
                }
                if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
                    if let Some(ndt) = nd.and_hms_milli_opt(23, 59, 59, 999) {
                        let dt = Utc.from_utc_datetime(&ndt);
                        return Some(BsonDateTime::from_millis(dt.timestamp_millis()));
                    }
                }
                None
            });
            (s, e)
        }
    }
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

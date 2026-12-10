use std::collections::HashSet;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{AuthUser, OptionalAuthUser};
use crate::bson_helpers::{doc_to_json, get_id_string, json_to_bson, now_bson, parse_oid};
use crate::crypto::hash_sha256_hex;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::notifications::send_push_to_users;
use crate::state::AppState;

static PROCESS_START_EPOCH: std::sync::OnceLock<u64> = std::sync::OnceLock::new();

fn process_uptime_seconds() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let start = *PROCESS_START_EPOCH.get_or_init(|| now);
    now.saturating_sub(start)
}

pub fn router() -> Router<AppState> {
    let _ = process_uptime_seconds();
    Router::new()
        .route("/api/incidents", get(list_incidents).post(create_incident))
        .route(
            "/api/incidents/config",
            get(get_incident_config)
                .put(update_incident_config)
                .patch(update_incident_config),
        )
        .route(
            "/api/incidents/health",
            get(check_health_get).post(check_health_post),
        )
        .route("/api/incidents/{id}", get(get_incident).patch(update_incident))
}

fn verify_incident_webhook_secret(headers: &HeaderMap) -> bool {
    let configured = std::env::var("INCIDENT_WEBHOOK_SECRET")
        .unwrap_or_default()
        .trim()
        .to_string();
    if configured.is_empty() {
        return false;
    }
    let raw = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    if raw.is_empty() {
        return false;
    }
    let token = raw.strip_prefix("Bearer ").unwrap_or(raw).trim();
    let a = token.as_bytes();
    let b = configured.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn is_user_platform_admin(db: &Db, user_id: &str) -> AppResult<bool> {
    let Some(oid) = parse_oid(user_id) else {
        return Ok(false);
    };
    let doc = db
        .col("users")
        .find_one(doc! { "_id": oid })
        .projection(doc! { "isPlatformAdmin": 1 })
        .await?;
    Ok(doc
        .and_then(|u| u.get_bool("isPlatformAdmin").ok())
        .unwrap_or(false))
}

async fn get_or_create_incident_config(db: &Db) -> AppResult<Document> {
    let col = db.col("incidentwatchconfigs");
    if let Some(cfg) = col.find_one(doc! { "key": "default" }).await? {
        return Ok(cfg);
    }
    let now = now_bson();
    let new_cfg = doc! {
        "_id": ObjectId::new(),
        "key": "default",
        "enabled": true,
        "includePlatformAdmins": true,
        "recipientUserIds": [],
        "autoCallSeverities": ["critical", "high"],
        "cooldownSeconds": 300i64,
        "voiceLang": "en-US",
        "memoryThresholdPct": 85i64,
        "dbLatencyThresholdMs": 1500i64,
        "createdAt": now,
        "updatedAt": now,
    };
    let _ = col.insert_one(new_cfg.clone()).await;
    Ok(col
        .find_one(doc! { "key": "default" })
        .await?
        .unwrap_or(new_cfg))
}

async fn resolve_incident_recipients(db: &Db, config: &Document) -> AppResult<Vec<String>> {
    let mut ids = HashSet::new();
    if let Ok(arr) = config.get_array("recipientUserIds") {
        for b in arr {
            match b {
                Bson::ObjectId(o) => {
                    ids.insert(o.to_hex());
                }
                Bson::String(s) if !s.trim().is_empty() => {
                    ids.insert(s.trim().to_string());
                }
                _ => {}
            }
        }
    }

    if config.get_bool("includePlatformAdmins").unwrap_or(true) {
        let admins: Vec<Document> = db
            .col("users")
            .find(doc! {
                "isPlatformAdmin": true,
                "isSuspended": { "$ne": true },
                "status": { "$ne": "suspended" },
            })
            .projection(doc! { "_id": 1 })
            .await?
            .try_collect()
            .await?;
        for a in admins {
            if let Some(uid) = get_id_string(&a, "_id") {
                ids.insert(uid);
            }
        }
    }

    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let oids: Vec<ObjectId> = ids.iter().filter_map(|id| parse_oid(id)).collect();
    if oids.is_empty() {
        return Ok(Vec::new());
    }

    let active_users: Vec<Document> = db
        .col("users")
        .find(doc! {
            "_id": { "$in": oids },
            "isSuspended": { "$ne": true },
            "status": { "$ne": "suspended" },
        })
        .projection(doc! { "_id": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(active_users
        .iter()
        .filter_map(|u| get_id_string(u, "_id"))
        .collect())
}

fn build_spoken_briefing(
    title: &str,
    severity: &str,
    summary: &str,
    suggested_fix: &str,
    route: Option<&str>,
    lang: &str,
) -> String {
    if lang == "bn-BD" {
        let sev_label = match severity {
            "critical" => "জরুরি ক্রিটিক্যাল",
            "high" => "গুরুত্বপূর্ণ",
            _ => "সতর্কতামূলক",
        };
        let route_part = route
            .filter(|r| !r.is_empty())
            .map(|r| format!(" রুট {r}-এ সমস্যা ধরা পড়েছে।"))
            .unwrap_or_default();
        let fix_part = if suggested_fix.is_empty() {
            String::new()
        } else {
            format!(" করণীয়: {suggested_fix}")
        };
        return format!(
            "ম্যানেজিও এআই সিস্টেম অ্যালার্ট। একটি {sev_label} সমস্যা পাওয়া গেছে: {title}। {summary}{route_part}{fix_part}"
        );
    }

    let route_part = route
        .filter(|r| !r.is_empty())
        .map(|r| format!(" Affected route: {r}."))
        .unwrap_or_default();
    let fix_part = if suggested_fix.is_empty() {
        String::new()
    } else {
        format!(" Recommended action: {suggested_fix}")
    };
    format!(
        "Manageo AI Watchdog Alert. Severity {severity}. {title}. {summary}{route_part}{fix_part}"
    )
}

async fn check_system_health(
    state: &AppState,
    config_opt: Option<&Document>,
    probe_target_url: Option<&str>,
) -> Value {
    let start = Instant::now();
    let db_connected = state
        .db
        .database
        .run_command(doc! { "ping": 1 })
        .await
        .is_ok();
    let db_latency_ms = if db_connected {
        start.elapsed().as_millis() as i64
    } else {
        -1
    };

    let cfg_owned;
    let cfg = match config_opt {
        Some(c) => Some(c),
        None if db_connected => {
            cfg_owned = state
                .db
                .col("incidentwatchconfigs")
                .find_one(doc! { "key": "default" })
                .await
                .ok()
                .flatten();
            cfg_owned.as_ref()
        }
        None => None,
    };

    let db_threshold = cfg
        .and_then(|c| {
            c.get_i64("dbLatencyThresholdMs")
                .or_else(|_| c.get_i32("dbLatencyThresholdMs").map(|v| v as i64))
                .ok()
        })
        .unwrap_or(1500);

    let mut target_probe_ok = true;
    let mut target_probe_status: Option<u16> = None;
    let mut target_probe_error: Option<String> = None;
    if let Some(target_url) = probe_target_url.filter(|s| !s.trim().is_empty()) {
        match state
            .http
            .get(target_url)
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await
        {
            Ok(resp) => {
                let code = resp.status().as_u16();
                target_probe_status = Some(code);
                if !resp.status().is_success() {
                    target_probe_ok = false;
                    target_probe_error = Some(format!("Target probe returned HTTP {code}"));
                }
            }
            Err(e) => {
                target_probe_ok = false;
                target_probe_error = Some(format!("Target probe failed: {e}"));
            }
        }
    }

    let status = if !db_connected
        || !target_probe_ok
        || (db_latency_ms >= 0 && db_latency_ms > db_threshold * 2)
    {
        "critical"
    } else if db_latency_ms >= 0 && db_latency_ms > db_threshold {
        "degraded"
    } else {
        "healthy"
    };

    let ok = db_connected && target_probe_ok && status != "critical";

    let mut out = json!({
        "ok": ok,
        "status": status,
        "dbConnected": db_connected,
        "dbLatencyMs": db_latency_ms,
        "heapUsedMb": 0,
        "heapTotalMb": 0,
        "heapUsedPct": 0,
        "rssMb": 0,
        "uptimeSeconds": process_uptime_seconds(),
        "activeSseUsers": state.hub.sse_clients.len(),
        "checkedAt": Utc::now().to_rfc3339(),
    });
    if let Some(code) = target_probe_status {
        out["targetStatus"] = json!(code);
    }
    if let Some(err) = target_probe_error {
        out["targetError"] = json!(err);
    }
    out
}

struct TriggerIncidentInput<'a> {
    title: &'a str,
    severity: &'a str,
    source: &'a str,
    summary: &'a str,
    diagnosis: Option<&'a str>,
    suggested_fix: Option<&'a str>,
    route: Option<&'a str>,
    metrics: Option<&'a Value>,
    fingerprint: Option<&'a str>,
    force_call: bool,
}

async fn trigger_incident_alert(
    state: &AppState,
    input: TriggerIncidentInput<'_>,
) -> AppResult<(Document, usize, bool)> {
    let config = get_or_create_incident_config(&state.db).await?;
    let alerts_col = state.db.col("incidentalerts");

    let fingerprint = match input.fingerprint {
        Some(fp) if !fp.trim().is_empty() => fp.trim().to_string(),
        _ => {
            let raw = format!(
                "{}:{}:{}",
                input.source,
                input.route.unwrap_or(""),
                input.title
            );
            hash_sha256_hex(&raw).chars().take(24).collect()
        }
    };

    let cooldown_secs = config
        .get_i64("cooldownSeconds")
        .or_else(|_| config.get_i32("cooldownSeconds").map(|v| v as i64))
        .unwrap_or(300);
    let cutoff_ms = Utc::now().timestamp_millis() - cooldown_secs * 1000;
    let cutoff_dt = BsonDateTime::from_millis(cutoff_ms);

    if !input.force_call {
        if let Some(existing) = alerts_col
            .find_one(doc! {
                "fingerprint": &fingerprint,
                "status": { "$ne": "resolved" },
                "lastOccurredAt": { "$gte": cutoff_dt },
            })
            .await?
        {
            let ex_oid = existing.get_object_id("_id")?;
            let now = now_bson();
            let mut set_doc = doc! {
                "lastOccurredAt": now,
                "summary": input.summary.chars().take(1200).collect::<String>(),
                "updatedAt": now,
            };
            if let Some(m) = input.metrics {
                set_doc.insert("metrics", json_to_bson(m));
            }
            let updated = alerts_col
                .find_one_and_update(
                    doc! { "_id": ex_oid },
                    doc! { "$inc": { "occurrences": 1i64 }, "$set": set_doc },
                )
                .return_document(mongodb::options::ReturnDocument::After)
                .await?
                .unwrap_or(existing);
            return Ok((updated, 0, true));
        }
    }

    let recipient_ids = resolve_incident_recipients(&state.db, &config).await?;
    let recipient_oids: Vec<ObjectId> = recipient_ids
        .iter()
        .filter_map(|id| parse_oid(id))
        .collect();
    let recipient_bson: Vec<Bson> = recipient_oids.iter().copied().map(Bson::ObjectId).collect();

    let title: String = input.title.chars().take(180).collect();
    let summary: String = input.summary.chars().take(1200).collect();
    let diagnosis: String = input
        .diagnosis
        .unwrap_or(input.summary)
        .chars()
        .take(1200)
        .collect();
    let suggested_fix: String = input
        .suggested_fix
        .unwrap_or("Inspect /admin System Diagnostics and server logs.")
        .chars()
        .take(1200)
        .collect();
    let metrics_bson = input
        .metrics
        .map(json_to_bson)
        .unwrap_or_else(|| Bson::Document(Document::new()));

    let now = now_bson();
    let inc_oid = ObjectId::new();
    let mut incident_doc = doc! {
        "_id": inc_oid,
        "title": &title,
        "severity": input.severity,
        "source": input.source,
        "summary": &summary,
        "diagnosis": &diagnosis,
        "suggestedFix": &suggested_fix,
        "metrics": metrics_bson,
        "status": "active",
        "fingerprint": &fingerprint,
        "occurrences": 1i64,
        "notifiedUserIds": recipient_bson,
        "acknowledgedBy": Bson::Null,
        "acknowledgedAt": Bson::Null,
        "resolvedAt": Bson::Null,
        "lastOccurredAt": now,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(r) = input.route {
        incident_doc.insert("route", r);
    }

    alerts_col.insert_one(incident_doc.clone()).await?;

    let inc_id_str = inc_oid.to_hex();
    if !recipient_oids.is_empty() {
        let notif_docs: Vec<Document> = recipient_oids
            .iter()
            .map(|uid| {
                doc! {
                    "_id": ObjectId::new(),
                    "userId": *uid,
                    "type": "SYSTEM_ALERT",
                    "title": format!("AI Alert ({}): {}", input.severity.to_uppercase(), title),
                    "body": &summary,
                    "url": "/admin",
                    "entityType": "SYSTEM",
                    "entityId": &inc_id_str,
                    "status": "SENT",
                    "sentAt": now,
                    "metadata": { "incidentId": &inc_id_str, "severity": input.severity },
                    "createdAt": now,
                    "updatedAt": now,
                }
            })
            .collect();
        let _ = state.db.col("notifications").insert_many(notif_docs).await;
    }

    let enabled = config.get_bool("enabled").unwrap_or(true);
    let auto_sevs: Vec<String> = config
        .get_array("autoCallSeverities")
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_else(|_| vec!["critical".to_string(), "high".to_string()]);
    let should_call = enabled && (input.force_call || auto_sevs.iter().any(|s| s == input.severity));

    let mut notified_count = 0usize;
    if should_call && !recipient_ids.is_empty() {
        let voice_lang = config.get_str("voiceLang").unwrap_or("en-US");
        let spoken = build_spoken_briefing(
            &title,
            input.severity,
            &summary,
            &suggested_fix,
            input.route,
            voice_lang,
        );
        let dto = json!({
            "incidentId": inc_id_str,
            "title": title,
            "severity": input.severity,
            "source": input.source,
            "summary": summary,
            "diagnosis": diagnosis,
            "suggestedFix": suggested_fix,
            "route": input.route,
            "metrics": input.metrics.cloned().unwrap_or_else(|| json!({})),
            "spokenBriefing": spoken,
            "voiceLang": voice_lang,
            "occurrences": 1,
            "createdAt": Utc::now().to_rfc3339(),
        });

        state.hub.publish_comm_to_many(
            &recipient_ids,
            json!({
                "type": "ai:incident_call",
                "incident": dto,
            }),
            None,
        );

        let offline: Vec<String> = recipient_ids
            .iter()
            .filter(|uid| !state.hub.is_sse_connected(uid))
            .cloned()
            .collect();
        if !offline.is_empty() {
            let state_clone = state.clone();
            let ptitle = format!("Incident Alert ({}): {}", input.severity.to_uppercase(), title);
            let pbody: String = summary.chars().take(140).collect();
            let iid = inc_id_str.clone();
            tokio::spawn(async move {
                let _ = send_push_to_users(
                    &state_clone.http,
                    &state_clone.config,
                    &state_clone.db,
                    &offline,
                    &ptitle,
                    &pbody,
                    Some("/admin"),
                    Some("SYSTEM_ALERT"),
                    Some(&iid),
                    Some(&iid),
                    None,
                )
                .await;
            });
        }

        notified_count = recipient_ids.len();
    }

    Ok((incident_doc, notified_count, false))
}

async fn list_incidents(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let is_admin = is_user_platform_admin(&state.db, &user.id).await?;
    let config = get_or_create_incident_config(&state.db).await?;
    let is_added_responder = config
        .get_array("recipientUserIds")
        .map(|arr| {
            arr.iter().any(|b| match b {
                Bson::ObjectId(o) => o.to_hex() == user.id,
                Bson::String(s) => s == &user.id,
                _ => false,
            })
        })
        .unwrap_or(false);

    if !is_admin && !is_added_responder {
        return Err(AppError::forbidden("Forbidden"));
    }

    let incidents: Vec<Document> = state
        .db
        .col("incidentalerts")
        .find(doc! {})
        .sort(doc! { "lastOccurredAt": -1 })
        .limit(30)
        .await?
        .try_collect()
        .await?;

    let health = check_system_health(&state, Some(&config), None).await;
    let incidents_json: Vec<Value> = incidents.iter().map(doc_to_json).collect();

    Ok(Json(json!({
        "incidents": incidents_json,
        "config": doc_to_json(&config),
        "health": health,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateIncidentBody {
    title: String,
    severity: Option<String>,
    source: Option<String>,
    summary: String,
    diagnosis: Option<String>,
    suggested_fix: Option<String>,
    route: Option<String>,
    metrics: Option<Value>,
    #[serde(default)]
    force_call: bool,
}

async fn create_incident(
    State(state): State<AppState>,
    headers: HeaderMap,
    OptionalAuthUser(opt_user): OptionalAuthUser,
    Json(body): Json<CreateIncidentBody>,
) -> AppResult<impl IntoResponse> {
    let has_secret = verify_incident_webhook_secret(&headers);
    let mut is_admin = false;
    let mut session_user_id: Option<String> = None;

    if !has_secret {
        let user = opt_user.ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
        is_admin = is_user_platform_admin(&state.db, &user.id).await?;
        session_user_id = Some(user.id);
    }

    let title = body.title.trim();
    let summary = body.summary.trim();
    if title.len() < 2 || title.len() > 180 || summary.len() < 2 || summary.len() > 1200 {
        return Err(AppError::bad_request("Invalid incident payload"));
    }

    let severity = body.severity.as_deref().unwrap_or("high");
    if !matches!(severity, "critical" | "high" | "warning") {
        return Err(AppError::bad_request("Invalid severity"));
    }
    let source = body.source.as_deref().unwrap_or("manual");
    if !matches!(
        source,
        "health_check" | "server_error" | "client_error" | "script" | "manual"
    ) {
        return Err(AppError::bad_request("Invalid source"));
    }

    if !has_secret && !is_admin {
        if source != "client_error" {
            return Err(AppError::forbidden(
                "Only administrators or watchdog scripts can raise server incidents",
            ));
        }
        if let Some(ref uid) = session_user_id {
            let (allowed, _) = state
                .hub
                .check_rate_limit(&format!("incident-client:{uid}"), 3, 300_000);
            if !allowed {
                return Err(AppError::too_many(
                    "Too many crash reports. Please try again later.",
                ));
            }
        }
    }

    let force_call = if has_secret || is_admin {
        body.force_call
    } else {
        false
    };

    let (incident_doc, notified_count, deduplicated) = trigger_incident_alert(
        &state,
        TriggerIncidentInput {
            title,
            severity,
            source,
            summary,
            diagnosis: body.diagnosis.as_deref(),
            suggested_fix: body.suggested_fix.as_deref(),
            route: body.route.as_deref(),
            metrics: body.metrics.as_ref(),
            fingerprint: None,
            force_call,
        },
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "incident": doc_to_json(&incident_doc),
            "notifiedCount": notified_count,
            "deduplicated": deduplicated,
        })),
    ))
}

async fn get_incident(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let inc_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid incident ID"))?;
    let incident = state
        .db
        .col("incidentalerts")
        .find_one(doc! { "_id": inc_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Incident not found"))?;

    let is_admin = is_user_platform_admin(&state.db, &user.id).await?;
    let is_notified = incident
        .get_array("notifiedUserIds")
        .map(|arr| {
            arr.iter().any(|b| match b {
                Bson::ObjectId(o) => o.to_hex() == user.id,
                Bson::String(s) => s == &user.id,
                _ => false,
            })
        })
        .unwrap_or(false);

    if !is_admin && !is_notified {
        return Err(AppError::forbidden("Forbidden"));
    }

    Ok(Json(json!({ "incident": doc_to_json(&incident) })))
}

#[derive(Deserialize)]
struct UpdateIncidentBody {
    action: String,
}

async fn update_incident(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateIncidentBody>,
) -> AppResult<Json<Value>> {
    let inc_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid incident ID"))?;
    let next_status = match body.action.as_str() {
        "acknowledge" => "acknowledged",
        "resolve" => "resolved",
        _ => return Err(AppError::bad_request("Invalid action")),
    };

    let is_admin = is_user_platform_admin(&state.db, &user.id).await?;
    let incident = state
        .db
        .col("incidentalerts")
        .find_one(doc! { "_id": inc_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Incident not found"))?;

    let is_notified = incident
        .get_array("notifiedUserIds")
        .map(|arr| {
            arr.iter().any(|b| match b {
                Bson::ObjectId(o) => o.to_hex() == user.id,
                Bson::String(s) => s == &user.id,
                _ => false,
            })
        })
        .unwrap_or(false);
    if !is_admin && !is_notified {
        return Err(AppError::forbidden("Forbidden"));
    }

    let now = now_bson();
    let mut set_doc = doc! {
        "status": next_status,
        "updatedAt": now,
    };
    if matches!(
        incident.get("acknowledgedBy"),
        None | Some(Bson::Null | Bson::Undefined)
    ) {
        if let Some(uoid) = parse_oid(&user.id) {
            set_doc.insert("acknowledgedBy", uoid);
            set_doc.insert("acknowledgedAt", now);
        }
    }
    if next_status == "resolved" {
        set_doc.insert("resolvedAt", now);
    }

    let updated = state
        .db
        .col("incidentalerts")
        .find_one_and_update(doc! { "_id": inc_oid }, doc! { "$set": set_doc })
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .unwrap_or(incident);

    let recipient_ids: Vec<String> = updated
        .get_array("notifiedUserIds")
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

    state.hub.publish_comm_to_many(
        &recipient_ids,
        json!({
            "type": "ai:incident_resolved",
            "incidentId": id,
            "status": next_status,
        }),
        None,
    );

    Ok(Json(json!({ "incident": doc_to_json(&updated) })))
}

async fn get_incident_config(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    if !is_user_platform_admin(&state.db, &user.id).await? {
        return Err(AppError::forbidden("Admin access required"));
    }
    let config = get_or_create_incident_config(&state.db).await?;
    Ok(Json(json!({ "config": doc_to_json(&config) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateIncidentConfigBody {
    enabled: Option<bool>,
    include_platform_admins: Option<bool>,
    recipient_user_ids: Option<Vec<String>>,
    auto_call_severities: Option<Vec<String>>,
    cooldown_seconds: Option<i64>,
    voice_lang: Option<String>,
    memory_threshold_pct: Option<i64>,
    db_latency_threshold_ms: Option<i64>,
}

async fn update_incident_config(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UpdateIncidentConfigBody>,
) -> AppResult<Json<Value>> {
    if !is_user_platform_admin(&state.db, &user.id).await? {
        return Err(AppError::forbidden("Admin access required"));
    }

    let config = get_or_create_incident_config(&state.db).await?;
    let cfg_oid = config.get_object_id("_id")?;
    let mut set_doc = doc! { "updatedAt": now_bson() };

    if let Some(en) = body.enabled {
        set_doc.insert("enabled", en);
    }
    if let Some(inc) = body.include_platform_admins {
        set_doc.insert("includePlatformAdmins", inc);
    }
    if let Some(ref rids) = body.recipient_user_ids {
        if rids.len() > 30 {
            return Err(AppError::bad_request("Too many recipientUserIds"));
        }
        let mut seen = HashSet::new();
        let oids: Vec<Bson> = rids
            .iter()
            .filter_map(|id| parse_oid(id))
            .filter(|o| seen.insert(o.to_hex()))
            .map(Bson::ObjectId)
            .collect();
        set_doc.insert("recipientUserIds", oids);
    }
    if let Some(ref sevs) = body.auto_call_severities {
        if sevs.is_empty()
            || sevs
                .iter()
                .any(|s| !matches!(s.as_str(), "critical" | "high" | "warning"))
        {
            return Err(AppError::bad_request("Invalid autoCallSeverities"));
        }
        set_doc.insert("autoCallSeverities", sevs.clone());
    }
    if let Some(cd) = body.cooldown_seconds {
        if !(15..=86400).contains(&cd) {
            return Err(AppError::bad_request(
                "cooldownSeconds must be between 15 and 86400",
            ));
        }
        set_doc.insert("cooldownSeconds", cd);
    }
    if let Some(ref vl) = body.voice_lang {
        if vl != "en-US" && vl != "bn-BD" {
            return Err(AppError::bad_request("Invalid voiceLang"));
        }
        set_doc.insert("voiceLang", vl.as_str());
    }
    if let Some(mem) = body.memory_threshold_pct {
        if !(50..=99).contains(&mem) {
            return Err(AppError::bad_request(
                "memoryThresholdPct must be between 50 and 99",
            ));
        }
        set_doc.insert("memoryThresholdPct", mem);
    }
    if let Some(db_ms) = body.db_latency_threshold_ms {
        if !(200..=20000).contains(&db_ms) {
            return Err(AppError::bad_request(
                "dbLatencyThresholdMs must be between 200 and 20000",
            ));
        }
        set_doc.insert("dbLatencyThresholdMs", db_ms);
    }

    let updated = state
        .db
        .col("incidentwatchconfigs")
        .find_one_and_update(doc! { "_id": cfg_oid }, doc! { "$set": set_doc })
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .unwrap_or(config);

    Ok(Json(json!({ "config": doc_to_json(&updated) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthQuery {
    auto_alert: Option<String>,
    target_url: Option<String>,
}

async fn check_health_get(
    State(state): State<AppState>,
    headers: HeaderMap,
    OptionalAuthUser(opt_user): OptionalAuthUser,
    Query(query): Query<HealthQuery>,
) -> impl IntoResponse {
    run_health_probe(
        state,
        headers,
        opt_user,
        query.auto_alert.as_deref() == Some("1"),
        query.target_url.as_deref(),
    )
    .await
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct HealthPostBody {
    auto_alert: Option<bool>,
    target_url: Option<String>,
}

async fn check_health_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    OptionalAuthUser(opt_user): OptionalAuthUser,
    Query(query): Query<HealthQuery>,
    body: axum::body::Bytes,
) -> impl IntoResponse {
    let body_val = serde_json::from_slice::<HealthPostBody>(&body).unwrap_or_default();
    let auto_alert =
        query.auto_alert.as_deref() == Some("1") || body_val.auto_alert.unwrap_or(true);
    let target = body_val.target_url.or(query.target_url);
    run_health_probe(state, headers, opt_user, auto_alert, target.as_deref()).await
}

async fn run_health_probe(
    state: AppState,
    headers: HeaderMap,
    opt_user: Option<AuthUser>,
    auto_alert: bool,
    target_url: Option<&str>,
) -> Response {
    let has_secret = verify_incident_webhook_secret(&headers);
    let is_admin = if !has_secret {
        if let Some(ref u) = opt_user {
            is_user_platform_admin(&state.db, &u.id)
                .await
                .unwrap_or(false)
        } else {
            false
        }
    } else {
        false
    };

    let health = check_system_health(&state, None, target_url).await;
    let status_str = health
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("critical");
    let ok = health.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let db_connected = health
        .get("dbConnected")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let db_latency_ms = health
        .get("dbLatencyMs")
        .and_then(|v| v.as_i64())
        .unwrap_or(-1);

    if auto_alert && (has_secret || is_admin) && status_str != "healthy" {
        if let Ok(cfg) = get_or_create_incident_config(&state.db).await {
            let db_thresh = cfg
                .get_i64("dbLatencyThresholdMs")
                .or_else(|_| cfg.get_i32("dbLatencyThresholdMs").map(|v| v as i64))
                .unwrap_or(1500);
            let mut issues = Vec::new();
            if !db_connected {
                issues.push("MongoDB unreachable".to_string());
            }
            if db_latency_ms > db_thresh {
                issues.push(format!("DB latency elevated ({db_latency_ms}ms)"));
            }
            if let Some(err) = health.get("targetError").and_then(|v| v.as_str()) {
                issues.push(err.to_string());
            }
            if !issues.is_empty() {
                let sev = if status_str == "critical" {
                    "critical"
                } else {
                    "high"
                };
                let inc_title = if status_str == "critical" {
                    "Critical Server Health Degradation"
                } else {
                    "High Resource / Latency Warning"
                };
                let summary = issues.join("; ");
                let diagnosis = format!("Runtime health check detected: {}.", issues.join(", "));
                let suggested_fix = if !db_connected {
                    "Check MongoDB URI connectivity and Atlas cluster health."
                } else {
                    "Inspect active heavy queries or restart app worker if latency remains elevated."
                };
                let _ = trigger_incident_alert(
                    &state,
                    TriggerIncidentInput {
                        title: inc_title,
                        severity: sev,
                        source: "health_check",
                        summary: &summary,
                        diagnosis: Some(&diagnosis),
                        suggested_fix: Some(suggested_fix),
                        route: Some("/api/incidents/health"),
                        metrics: Some(&health),
                        fingerprint: None,
                        force_call: false,
                    },
                )
                .await;
            }
        }
    }

    let http_status = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    if !has_secret && !is_admin {
        return (
            http_status,
            Json(json!({
                "ok": ok,
                "status": status_str,
                "checkedAt": health.get("checkedAt").cloned().unwrap_or_else(|| json!(Utc::now().to_rfc3339())),
            })),
        )
            .into_response();
    }

    (http_status, Json(health)).into_response()
}

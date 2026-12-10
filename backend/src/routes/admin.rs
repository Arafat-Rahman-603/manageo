use std::collections::{HashMap, HashSet};
use std::str::FromStr;

use axum::extract::{Path, Query, State};
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Decimal128, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{
    bson_to_json, doc_to_json, docs_to_json, get_id_string, now_bson, parse_oid,
    sanitize_user_for_client,
};
use crate::crypto::encrypt_server_secret;
use crate::error::{AppError, AppResult};
use crate::routes::support::ensure_default_plans;
use crate::services::finance::calculate_new_balance;
use crate::services::llm::validate_llm_base_url;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/overview", get(admin_overview))
        .route("/api/admin/users", get(admin_users))
        .route(
            "/api/admin/users/{id}",
            get(admin_user_detail)
                .patch(admin_patch_user)
                .delete(admin_delete_user),
        )
        .route("/api/admin/workspaces", get(admin_workspaces))
        .route(
            "/api/admin/workspaces/{id}",
            get(admin_workspace_detail).patch(admin_patch_workspace),
        )
        .route("/api/admin/plans", get(admin_list_plans).post(admin_upsert_plan))
        .route(
            "/api/admin/plans/{id}",
            patch(admin_patch_plan).delete(admin_delete_plan),
        )
        .route("/api/admin/upgrade-requests", get(admin_list_upgrade_requests))
        .route("/api/admin/upgrade-requests/{id}", patch(admin_patch_upgrade_request))
        .route("/api/admin/ai-config", get(admin_get_ai_config).put(admin_put_ai_config))
        .route("/api/admin/tickets", get(admin_list_tickets))
        .route("/api/test-crud", get(test_crud))
}

async fn require_platform_admin(state: &AppState, user: &AuthUser) -> AppResult<Document> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let u = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    if !u.get_bool("isPlatformAdmin").unwrap_or(false) {
        return Err(AppError::forbidden(
            "Forbidden: Platform Admin access required",
        ));
    }
    Ok(u)
}

async fn require_support_or_admin(state: &AppState, user: &AuthUser) -> AppResult<Document> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let u = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .await?
        .ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    if !u.get_bool("isPlatformAdmin").unwrap_or(false)
        && !u.get_bool("isSupportTeam").unwrap_or(false)
    {
        return Err(AppError::forbidden(
            "Forbidden: Support team or Admin access required",
        ));
    }
    Ok(u)
}

fn escape_regex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn decimal128_from_f64(val: f64) -> Decimal128 {
    Decimal128::from_str(&format!("{val:.2}"))
        .unwrap_or_else(|_| Decimal128::from_str("0").expect("0 decimal"))
}

fn bson_to_f64(val: Option<&Bson>) -> f64 {
    match val {
        Some(Bson::Double(d)) => *d,
        Some(Bson::Int32(i)) => *i as f64,
        Some(Bson::Int64(i)) => *i as f64,
        Some(Bson::Decimal128(d)) => d.to_string().parse::<f64>().unwrap_or(0.0),
        Some(Bson::String(s)) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    }
}

async fn write_audit_log(
    db: &crate::db::Db,
    admin_oid: ObjectId,
    action: &str,
    entity_type: &str,
    entity_id: Option<ObjectId>,
    details: Document,
) {
    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": admin_oid,
        "action": action,
        "entityType": entity_type,
        "details": details,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(eid) = entity_id {
        doc.insert("entityId", eid);
    }
    let _ = db.col("auditlogs").insert_one(doc).await;
}

// ============================================================================
// GET /api/admin/overview
// ============================================================================

async fn admin_overview(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    ensure_default_plans(&state.db).await?;

    let users_col = state.db.col("users");
    let ws_col = state.db.col("workspaces");
    let upg_col = state.db.col("upgraderequests");

    // Auto-heal legacy Google OAuth users with null emailVerified
    let _ = users_col
        .update_many(
            doc! { "provider": { "$regex": "google", "$options": "i" }, "emailVerified": Bson::Null },
            doc! { "$set": { "emailVerified": now_bson() } },
        )
        .await;

    let tasks_col = state.db.col("tasks");
    let invoices_col = state.db.col("invoices");
    let tx_col = state.db.col("transactions");
    let contact_col = state.db.col("contactmessages");
    let (
        total_users,
        verified_users,
        admin_users,
        individual_users,
        team_owners,
        total_workspaces,
        team_workspaces,
        personal_workspaces,
        pending_upgrades,
        approved_upgrades,
        rejected_upgrades,
        total_tasks,
        total_invoices,
        total_transactions,
        free_plan_users,
        pro_plan_users,
        enterprise_plan_users,
        unread_messages,
    ) = tokio::join!(
        users_col.count_documents(doc! {}),
        users_col.count_documents(doc! { "emailVerified": { "$exists": true, "$ne": Bson::Null } }),
        users_col.count_documents(doc! { "isPlatformAdmin": true }),
        users_col.count_documents(doc! { "accountType": "individual" }),
        users_col.count_documents(doc! { "accountType": "team_owner" }),
        ws_col.count_documents(doc! {}),
        ws_col.count_documents(doc! { "type": "team" }),
        ws_col.count_documents(doc! { "type": "personal" }),
        upg_col.count_documents(doc! { "status": "pending" }),
        upg_col.count_documents(doc! { "status": "approved" }),
        upg_col.count_documents(doc! { "status": "rejected" }),
        tasks_col.count_documents(doc! { "isDeleted": { "$ne": true } }),
        invoices_col.count_documents(doc! { "isDeleted": { "$ne": true } }),
        tx_col.count_documents(doc! { "isDeleted": { "$ne": true } }),
        users_col.count_documents(doc! { "subscription.plan": { "$in": [Bson::String("free".into()), Bson::Null, Bson::String("".into())] } }),
        users_col.count_documents(doc! { "subscription.plan": "pro" }),
        users_col.count_documents(doc! { "subscription.plan": "enterprise" }),
        contact_col.count_documents(doc! { "status": "unread" }),
    );

    let recent_users: Vec<Document> = users_col
        .find(doc! {})
        .sort(doc! { "createdAt": -1 })
        .limit(8)
        .await?
        .try_collect()
        .await?;
    let recent_users_json: Vec<Value> = recent_users.iter().map(sanitize_user_for_client).collect();

    let recent_audit: Vec<Document> = state
        .db
        .col("auditlogs")
        .find(doc! {})
        .sort(doc! { "createdAt": -1 })
        .limit(10)
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "metrics": {
            "totalUsers": total_users.unwrap_or(0),
            "verifiedUsers": verified_users.unwrap_or(0),
            "adminUsers": admin_users.unwrap_or(0),
            "individualUsers": individual_users.unwrap_or(0),
            "teamOwners": team_owners.unwrap_or(0),
            "totalWorkspaces": total_workspaces.unwrap_or(0),
            "teamWorkspaces": team_workspaces.unwrap_or(0),
            "personalWorkspaces": personal_workspaces.unwrap_or(0),
            "pendingUpgrades": pending_upgrades.unwrap_or(0),
            "approvedUpgrades": approved_upgrades.unwrap_or(0),
            "rejectedUpgrades": rejected_upgrades.unwrap_or(0),
            "totalTasks": total_tasks.unwrap_or(0),
            "totalInvoices": total_invoices.unwrap_or(0),
            "totalTransactions": total_transactions.unwrap_or(0),
            "unreadMessages": unread_messages.unwrap_or(0),
            "planDistribution": {
                "free": free_plan_users.unwrap_or(0),
                "pro": pro_plan_users.unwrap_or(0),
                "enterprise": enterprise_plan_users.unwrap_or(0),
            }
        },
        "recentUsers": recent_users_json,
        "recentAuditLogs": docs_to_json(&recent_audit),
    })))
}

// ============================================================================
// GET /api/admin/users & GET/PATCH/DELETE /api/admin/users/{id}
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminUsersQuery {
    search: Option<String>,
    plan: Option<String>,
    account_type: Option<String>,
    admin_only: Option<bool>,
}

async fn admin_users(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AdminUsersQuery>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let mut filter = doc! {};

    if let Some(s) = q.search.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let esc = escape_regex(s);
        filter.insert(
            "$or",
            vec![
                doc! { "name": { "$regex": &esc, "$options": "i" } },
                doc! { "email": { "$regex": &esc, "$options": "i" } },
            ],
        );
    }
    if let Some(p) = q.plan.as_deref().filter(|s| *s != "all") {
        if p == "free" {
            filter.insert(
                "subscription.plan",
                doc! { "$in": [Bson::String("free".into()), Bson::Null, Bson::String("".into())] },
            );
        } else {
            filter.insert("subscription.plan", p);
        }
    }
    if let Some(at) = q.account_type.as_deref().filter(|s| *s != "all") {
        filter.insert("accountType", at);
    }
    if q.admin_only == Some(true) {
        filter.insert("isPlatformAdmin", true);
    }

    let users: Vec<Document> = state
        .db
        .col("users")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let user_oids: Vec<Bson> = users
        .iter()
        .filter_map(|u| u.get_object_id("_id").ok().map(Bson::ObjectId))
        .collect();

    let memberships: Vec<Document> = if user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspacememberships")
            .find(doc! { "userId": { "$in": user_oids } })
            .await?
            .try_collect()
            .await?
    };

    let ws_oids: Vec<Bson> = memberships
        .iter()
        .filter_map(|m| m.get_object_id("workspaceId").ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::ObjectId)
        .collect();
    let ws_docs: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspaces")
            .find(doc! { "_id": { "$in": &ws_oids } })
            .await?
            .try_collect()
            .await?
    };

    let member_counts: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspacememberships")
            .aggregate(vec![
                doc! { "$match": { "workspaceId": { "$in": &ws_oids } } },
                doc! { "$group": { "_id": "$workspaceId", "count": { "$sum": 1 } } },
            ])
            .await?
            .try_collect()
            .await?
    };

    let mut mc_map = HashMap::new();
    for mc in member_counts {
        if let Some(wid) = get_id_string(&mc, "_id") {
            let cnt = mc.get_i32("count").or_else(|_| mc.get_i64("count").map(|v| v as i32)).unwrap_or(1);
            mc_map.insert(wid, cnt);
        }
    }
    let ws_map: HashMap<String, &Document> = ws_docs
        .iter()
        .filter_map(|w| get_id_string(w, "_id").map(|id| (id, w)))
        .collect();

    let mut user_ws_map: HashMap<String, Vec<Value>> = HashMap::new();
    for m in memberships {
        if let (Some(uid), Some(wid)) = (get_id_string(&m, "userId"), get_id_string(&m, "workspaceId")) {
            if let Some(ws) = ws_map.get(&wid) {
                let plan = ws
                    .get_document("subscription")
                    .ok()
                    .and_then(|s| s.get_str("plan").ok())
                    .unwrap_or("free");
                user_ws_map.entry(uid).or_default().push(json!({
                    "workspaceId": wid,
                    "name": ws.get_str("name").unwrap_or("Workspace"),
                    "type": ws.get_str("type").unwrap_or("personal"),
                    "role": m.get_str("role").unwrap_or("member"),
                    "memberCount": mc_map.get(&wid).copied().unwrap_or(1),
                    "plan": plan,
                }));
            }
        }
    }

    let enriched: Vec<Value> = users
        .iter()
        .map(|u| {
            let mut val = sanitize_user_for_client(u);
            let uid = get_id_string(u, "_id").unwrap_or_default();
            let ws_list = user_ws_map.get(&uid).cloned().unwrap_or_default();
            let plan = u
                .get_document("subscription")
                .ok()
                .and_then(|s| s.get_str("plan").ok())
                .unwrap_or("free")
                .to_string();
            if let Some(obj) = val.as_object_mut() {
                obj.insert("workspaceCount".to_string(), json!(ws_list.len()));
                obj.insert("workspaces".to_string(), Value::Array(ws_list));
                obj.insert("plan".to_string(), json!(plan));
            }
            val
        })
        .collect();

    Ok(Json(json!({ "users": enriched })))
}

async fn admin_user_detail(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let target_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let target = state
        .db
        .col("users")
        .find_one(doc! { "_id": target_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let memberships: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "userId": target_oid })
        .await?
        .try_collect()
        .await?;
    let owned_ws: Vec<Document> = state
        .db
        .col("workspaces")
        .find(doc! { "ownerId": target_oid })
        .await?
        .try_collect()
        .await?;
    let upgrade_reqs: Vec<Document> = state
        .db
        .col("upgraderequests")
        .find(doc! { "requestedBy": target_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;
    let transactions: Vec<Document> = state
        .db
        .col("transactions")
        .find(doc! { "userId": target_oid, "isDeleted": { "$ne": true } })
        .sort(doc! { "date": -1, "createdAt": -1 })
        .limit(20)
        .await?
        .try_collect()
        .await?;
    let task_count = state
        .db
        .col("tasks")
        .count_documents(doc! { "userId": target_oid, "isDeleted": { "$ne": true } })
        .await
        .unwrap_or(0);
    let invoice_count = state
        .db
        .col("invoices")
        .count_documents(doc! { "userId": target_oid, "isDeleted": { "$ne": true } })
        .await
        .unwrap_or(0);
    let audit_logs: Vec<Document> = state
        .db
        .col("auditlogs")
        .find(doc! { "userId": target_oid })
        .sort(doc! { "createdAt": -1 })
        .limit(15)
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({
        "user": sanitize_user_for_client(&target),
        "memberships": docs_to_json(&memberships),
        "ownedWorkspaces": docs_to_json(&owned_ws),
        "upgradeRequests": docs_to_json(&upgrade_reqs),
        "transactions": docs_to_json(&transactions),
        "metrics": {
            "taskCount": task_count,
            "invoiceCount": invoice_count,
            "transactionCount": transactions.len(),
            "workspaceCount": memberships.len(),
            "ownedWorkspaceCount": owned_ws.len(),
        },
        "auditLogs": docs_to_json(&audit_logs),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminPatchUserBody {
    is_platform_admin: Option<bool>,
    is_support_team: Option<bool>,
    is_suspended: Option<bool>,
    suspension_reason: Option<String>,
    plan: Option<String>,
    duration_days: Option<i64>,
}

async fn admin_patch_user(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<AdminPatchUserBody>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();
    let target_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let target = state
        .db
        .col("users")
        .find_one(doc! { "_id": target_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let mut set_doc = doc! { "updatedAt": now_bson() };

    if let Some(make_admin) = body.is_platform_admin {
        if admin_oid == target_oid && !make_admin {
            return Err(AppError::bad_request(
                "You cannot remove platform admin rights from yourself.",
            ));
        }
        set_doc.insert("isPlatformAdmin", make_admin);
        write_audit_log(
            &state.db,
            admin_oid,
            "UPDATE",
            "User",
            Some(target_oid),
            doc! { "field": "isPlatformAdmin", "newValue": make_admin },
        )
        .await;
    }

    if let Some(make_support) = body.is_support_team {
        set_doc.insert("isSupportTeam", make_support);
        write_audit_log(
            &state.db,
            admin_oid,
            "UPDATE",
            "User",
            Some(target_oid),
            doc! { "action": if make_support { "GRANT_SUPPORT_ROLE" } else { "REVOKE_SUPPORT_ROLE" } },
        )
        .await;
    }

    if let Some(suspended) = body.is_suspended {
        if admin_oid == target_oid && suspended {
            return Err(AppError::bad_request(
                "You cannot suspend your own admin account.",
            ));
        }
        set_doc.insert("isSuspended", suspended);
        set_doc.insert("status", if suspended { "suspended" } else { "active" });
        write_audit_log(
            &state.db,
            admin_oid,
            "UPDATE",
            "User",
            Some(target_oid),
            doc! {
                "action": if suspended { "SUSPEND" } else { "REACTIVATE" },
                "email": target.get_str("email").unwrap_or(""),
                "reason": body.suspension_reason.unwrap_or_default(),
            },
        )
        .await;
    }

    if let Some(ref plan) = body.plan {
        let days = body.duration_days.unwrap_or(30).max(1);
        let expiry_bson = if plan == "free" {
            Bson::Null
        } else {
            Bson::DateTime(BsonDateTime::from_millis(
                Utc::now().timestamp_millis() + days * 86_400_000,
            ))
        };
        set_doc.insert("subscription.plan", plan);
        set_doc.insert("subscription.status", "active");
        set_doc.insert("subscription.currentPeriodEnd", expiry_bson.clone());

        let _ = state
            .db
            .col("workspaces")
            .update_one(
                doc! { "ownerId": target_oid, "type": "personal" },
                doc! {
                    "$set": {
                        "subscription.plan": plan,
                        "subscription.status": "active",
                        "subscription.currentPeriodEnd": expiry_bson,
                        "updatedAt": now_bson(),
                    }
                },
            )
            .await;

        write_audit_log(
            &state.db,
            admin_oid,
            "UPDATE",
            "User",
            Some(target_oid),
            doc! { "field": "subscription.plan", "newPlan": plan },
        )
        .await;
    }

    let updated = state
        .db
        .col("users")
        .find_one_and_update(doc! { "_id": target_oid }, doc! { "$set": set_doc })
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    Ok(Json(json!({
        "success": true,
        "user": sanitize_user_for_client(&updated),
    })))
}

async fn admin_delete_user(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();
    let target_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    if admin_oid == target_oid {
        return Err(AppError::bad_request(
            "You cannot delete your own account while logged in.",
        ));
    }

    let target = state
        .db
        .col("users")
        .find_one(doc! { "_id": target_oid })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let personal_ws: Vec<Document> = state
        .db
        .col("workspaces")
        .find(doc! { "ownerId": target_oid, "type": "personal" })
        .await?
        .try_collect()
        .await?;
    let ws_oids: Vec<Bson> = personal_ws
        .iter()
        .filter_map(|w| w.get_object_id("_id").ok().map(Bson::ObjectId))
        .collect();

    if !ws_oids.is_empty() {
        let _ = state
            .db
            .col("workspacememberships")
            .delete_many(doc! { "workspaceId": { "$in": &ws_oids } })
            .await;
        let _ = state
            .db
            .col("workspaces")
            .delete_many(doc! { "_id": { "$in": &ws_oids } })
            .await;
    }
    let _ = state
        .db
        .col("workspacememberships")
        .delete_many(doc! { "userId": target_oid })
        .await;
    state
        .db
        .col("users")
        .delete_one(doc! { "_id": target_oid })
        .await?;

    write_audit_log(
        &state.db,
        admin_oid,
        "DELETE",
        "User",
        Some(target_oid),
        doc! {
            "email": target.get_str("email").unwrap_or(""),
            "name": target.get_str("name").unwrap_or(""),
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// GET /api/admin/workspaces & GET/PATCH /api/admin/workspaces/{id}
// ============================================================================

#[derive(Debug, Deserialize)]
struct AdminWorkspacesQuery {
    search: Option<String>,
    #[serde(rename = "type")]
    ws_type: Option<String>,
}

async fn admin_workspaces(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AdminWorkspacesQuery>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let mut filter = doc! {};
    if let Some(t) = q.ws_type.as_deref().filter(|s| *s != "all") {
        filter.insert("type", t);
    }

    let workspaces: Vec<Document> = state
        .db
        .col("workspaces")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let owner_oids: Vec<Bson> = workspaces
        .iter()
        .filter_map(|w| w.get_object_id("ownerId").ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::ObjectId)
        .collect();
    let owners: Vec<Document> = if owner_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": owner_oids } })
            .await?
            .try_collect()
            .await?
    };
    let owner_map: HashMap<String, Value> = owners
        .iter()
        .filter_map(|u| {
            get_id_string(u, "_id").map(|id| {
                (
                    id.clone(),
                    json!({
                        "_id": id,
                        "name": u.get_str("name").unwrap_or(""),
                        "email": u.get_str("email").unwrap_or(""),
                        "isPlatformAdmin": u.get_bool("isPlatformAdmin").unwrap_or(false),
                    }),
                )
            })
        })
        .collect();

    let search_lower = q
        .search
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let filtered_ws: Vec<&Document> = workspaces
        .iter()
        .filter(|ws| {
            let Some(ref s) = search_lower else { return true };
            let name_match = ws.get_str("name").unwrap_or("").to_lowercase().contains(s);
            let oid = get_id_string(ws, "ownerId").unwrap_or_default();
            let owner_match = owner_map
                .get(&oid)
                .map(|o| {
                    o.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase().contains(s)
                        || o.get("email").and_then(|v| v.as_str()).unwrap_or("").to_lowercase().contains(s)
                })
                .unwrap_or(false);
            name_match || owner_match
        })
        .collect();

    let ws_oids: Vec<Bson> = filtered_ws
        .iter()
        .filter_map(|w| w.get_object_id("_id").ok().map(Bson::ObjectId))
        .collect();
    let all_members: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspacememberships")
            .find(doc! { "workspaceId": { "$in": ws_oids } })
            .await?
            .try_collect()
            .await?
    };

    let mem_user_oids: Vec<Bson> = all_members
        .iter()
        .filter_map(|m| m.get_object_id("userId").ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::ObjectId)
        .collect();
    let mem_users: Vec<Document> = if mem_user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": mem_user_oids } })
            .await?
            .try_collect()
            .await?
    };
    let mem_user_map: HashMap<String, &Document> = mem_users
        .iter()
        .filter_map(|u| get_id_string(u, "_id").map(|id| (id, u)))
        .collect();

    let mut members_by_ws: HashMap<String, Vec<Value>> = HashMap::new();
    for m in all_members {
        if let Some(wid) = get_id_string(&m, "workspaceId") {
            let uid = get_id_string(&m, "userId").unwrap_or_default();
            let u = mem_user_map.get(&uid);
            members_by_ws.entry(wid).or_default().push(json!({
                "userId": uid,
                "name": u.and_then(|d| d.get_str("name").ok()).unwrap_or("Unknown"),
                "email": u.and_then(|d| d.get_str("email").ok()).unwrap_or("N/A"),
                "role": m.get_str("role").unwrap_or("member"),
                "joinedAt": m.get("joinedAt").or_else(|| m.get("createdAt")).map(bson_to_json),
            }));
        }
    }

    let enriched: Vec<Value> = filtered_ws
        .iter()
        .map(|ws| {
            let mut val = doc_to_json(ws);
            let wid = get_id_string(ws, "_id").unwrap_or_default();
            let oid = get_id_string(ws, "ownerId").unwrap_or_default();
            let mlist = members_by_ws.get(&wid).cloned().unwrap_or_default();
            let plan = ws
                .get_document("subscription")
                .ok()
                .and_then(|s| s.get_str("plan").ok())
                .unwrap_or("free")
                .to_string();
            if let Some(obj) = val.as_object_mut() {
                if let Some(ojson) = owner_map.get(&oid) {
                    obj.insert("ownerId".to_string(), ojson.clone());
                }
                obj.insert("memberCount".to_string(), json!(mlist.len()));
                obj.insert("members".to_string(), Value::Array(mlist));
                obj.insert("plan".to_string(), json!(plan));
            }
            val
        })
        .collect();

    Ok(Json(json!({ "workspaces": enriched })))
}

async fn admin_workspace_detail(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;

    let ws = state
        .db
        .col("workspaces")
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found"))?;

    let members: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "joinedAt": 1, "createdAt": 1 })
        .await?
        .try_collect()
        .await?;
    let invitations: Vec<Document> = state
        .db
        .col("workspaceinvitations")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;
    let upgrade_reqs: Vec<Document> = state
        .db
        .col("upgraderequests")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;
    let task_count = state
        .db
        .col("tasks")
        .count_documents(doc! { "workspaceId": ws_oid, "isDeleted": { "$ne": true } })
        .await
        .unwrap_or(0);

    Ok(Json(json!({
        "workspace": doc_to_json(&ws),
        "members": docs_to_json(&members),
        "invitations": docs_to_json(&invitations),
        "upgradeRequests": docs_to_json(&upgrade_reqs),
        "metrics": {
            "memberCount": members.len(),
            "invitationCount": invitations.len(),
            "taskCount": task_count,
        }
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminPatchWorkspaceBody {
    plan: String,
    valid_until_days: Option<i64>,
}

async fn admin_patch_workspace(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<AdminPatchWorkspaceBody>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;

    let days = body.valid_until_days.unwrap_or(30).max(1);
    let expiry_bson = if body.plan == "free" {
        Bson::Null
    } else {
        Bson::DateTime(BsonDateTime::from_millis(
            Utc::now().timestamp_millis() + days * 86_400_000,
        ))
    };

    let updated = state
        .db
        .col("workspaces")
        .find_one_and_update(
            doc! { "_id": ws_oid },
            doc! {
                "$set": {
                    "subscription.plan": &body.plan,
                    "subscription.status": "active",
                    "subscription.currentPeriodEnd": expiry_bson,
                    "updatedAt": now_bson(),
                }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found"))?;

    write_audit_log(
        &state.db,
        admin_oid,
        "UPDATE",
        "Workspace",
        Some(ws_oid),
        doc! { "field": "subscription.plan", "newPlan": &body.plan },
    )
    .await;

    Ok(Json(json!({ "success": true, "workspace": doc_to_json(&updated) })))
}

// ============================================================================
// GET/POST /api/admin/plans & PATCH/DELETE /api/admin/plans/{id}
// ============================================================================

async fn admin_list_plans(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    ensure_default_plans(&state.db).await?;

    let plans: Vec<Document> = state
        .db
        .col("platformplans")
        .find(doc! {})
        .sort(doc! { "sortOrder": 1, "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    Ok(Json(json!({ "plans": docs_to_json(&plans) })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertPlanBody {
    slug: Option<String>,
    name: String,
    price: String,
    price_num: f64,
    period: String,
    description: String,
    target: String,
    max_members: i32,
    max_custom_sections: i32,
    #[serde(rename = "maxStorageMB")]
    max_storage_mb: i32,
    feature_labels: Vec<String>,
    is_active: Option<bool>,
}

fn slugify(s: &str) -> String {
    let base: String = s
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    base.split('-')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

async fn admin_upsert_plan(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<UpsertPlanBody>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();
    let slug = body
        .slug
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| slugify(&body.name));
    if slug.is_empty() {
        return Err(AppError::bad_request("Plan name or slug is required"));
    }

    let plans_col = state.db.col("platformplans");
    let existing = plans_col.find_one(doc! { "slug": &slug }).await?;
    let labels_bson: Vec<Bson> = body.feature_labels.into_iter().map(Bson::String).collect();
    let now = now_bson();

    if let Some(ex) = existing {
        let mut set_doc = doc! {
            "name": &body.name,
            "price": &body.price,
            "priceNum": body.price_num,
            "period": &body.period,
            "description": &body.description,
            "target": &body.target,
            "maxMembers": body.max_members,
            "maxCustomSections": body.max_custom_sections,
            "maxStorageMB": body.max_storage_mb,
            "featureLabels": labels_bson,
            "updatedAt": now,
        };
        if let Some(act) = body.is_active {
            set_doc.insert("isActive", act);
        }
        plans_col
            .update_one(doc! { "_id": ex.get_object_id("_id").unwrap() }, doc! { "$set": set_doc })
            .await?;
        write_audit_log(
            &state.db,
            admin_oid,
            "UPDATE",
            "PlatformPlan",
            None,
            doc! { "slug": &slug, "name": &body.name },
        )
        .await;
    } else {
        let count = plans_col.count_documents(doc! {}).await.unwrap_or(0) as i32;
        plans_col
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "slug": &slug,
                "name": &body.name,
                "price": &body.price,
                "priceNum": body.price_num,
                "period": &body.period,
                "description": &body.description,
                "target": &body.target,
                "maxMembers": body.max_members,
                "maxCustomSections": body.max_custom_sections,
                "maxStorageMB": body.max_storage_mb,
                "featureLabels": labels_bson,
                "isCustom": true,
                "isActive": body.is_active.unwrap_or(true),
                "sortOrder": count + 1,
                "createdAt": now,
                "updatedAt": now,
            })
            .await?;
        write_audit_log(
            &state.db,
            admin_oid,
            "CREATE",
            "PlatformPlan",
            None,
            doc! { "slug": &slug, "name": &body.name },
        )
        .await;
    }

    Ok(Json(json!({ "success": true, "slug": slug })))
}

async fn admin_patch_plan(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let filter = if let Some(oid) = parse_oid(&id) {
        doc! { "_id": oid }
    } else {
        doc! { "slug": id.trim() }
    };
    let mut set_doc = doc! { "updatedAt": now_bson() };
    if let Some(obj) = body.as_object() {
        for (k, v) in obj {
            if k != "_id" && k != "slug" {
                set_doc.insert(k, crate::bson_helpers::json_to_bson(v));
            }
        }
    }
    let updated = state
        .db
        .col("platformplans")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Plan not found"))?;
    Ok(Json(json!({ "success": true, "plan": doc_to_json(&updated) })))
}

async fn admin_delete_plan(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    if matches!(id.trim(), "free" | "pro" | "enterprise") {
        return Err(AppError::bad_request("Cannot delete base system plans"));
    }
    let filter = if let Some(oid) = parse_oid(&id) {
        doc! { "_id": oid, "isCustom": true }
    } else {
        doc! { "slug": id.trim(), "isCustom": true }
    };
    let res = state.db.col("platformplans").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Custom plan not found"));
    }
    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// GET /api/admin/upgrade-requests & PATCH /api/admin/upgrade-requests/{id}
// ============================================================================

async fn admin_list_upgrade_requests(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let requests: Vec<Document> = state
        .db
        .col("upgraderequests")
        .find(doc! {})
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let ws_oids: Vec<Bson> = requests
        .iter()
        .filter_map(|r| r.get_object_id("workspaceId").ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::ObjectId)
        .collect();
    let user_oids: Vec<Bson> = requests
        .iter()
        .filter_map(|r| r.get_object_id("requestedBy").ok())
        .collect::<HashSet<_>>()
        .into_iter()
        .map(Bson::ObjectId)
        .collect();

    let ws_docs: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("workspaces")
            .find(doc! { "_id": { "$in": ws_oids } })
            .await?
            .try_collect()
            .await?
    };
    let user_docs: Vec<Document> = if user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": user_oids } })
            .await?
            .try_collect()
            .await?
    };

    let ws_map: HashMap<String, Value> = ws_docs
        .iter()
        .filter_map(|w| {
            get_id_string(w, "_id").map(|id| {
                (
                    id.clone(),
                    json!({
                        "_id": id,
                        "name": w.get_str("name").unwrap_or("Workspace"),
                        "type": w.get_str("type").unwrap_or("personal"),
                        "subscription": w.get("subscription").map(bson_to_json),
                    }),
                )
            })
        })
        .collect();
    let user_map: HashMap<String, Value> = user_docs
        .iter()
        .filter_map(|u| {
            get_id_string(u, "_id").map(|id| {
                (
                    id.clone(),
                    json!({
                        "_id": id,
                        "name": u.get_str("name").unwrap_or("User"),
                        "email": u.get_str("email").unwrap_or(""),
                    }),
                )
            })
        })
        .collect();

    let enriched: Vec<Value> = requests
        .iter()
        .map(|r| {
            let mut val = doc_to_json(r);
            if let Some(obj) = val.as_object_mut() {
                if let Some(wid) = get_id_string(r, "workspaceId") {
                    if let Some(wjson) = ws_map.get(&wid) {
                        obj.insert("workspaceId".to_string(), wjson.clone());
                    }
                }
                if let Some(uid) = get_id_string(r, "requestedBy") {
                    if let Some(ujson) = user_map.get(&uid) {
                        obj.insert("requestedBy".to_string(), ujson.clone());
                    }
                }
            }
            val
        })
        .collect();

    Ok(Json(json!({ "requests": enriched })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchUpgradeRequestBody {
    status: String,
    admin_notes: Option<String>,
    plan: Option<String>,
    price_num: Option<f64>,
    duration_days: Option<i64>,
}

async fn admin_patch_upgrade_request(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchUpgradeRequestBody>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();
    let req_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid request ID"))?;

    if body.status != "approved" && body.status != "rejected" {
        return Err(AppError::bad_request(
            "status must be 'approved' or 'rejected'",
        ));
    }

    let req_doc = state
        .db
        .col("upgraderequests")
        .find_one(doc! { "_id": req_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Request not found"))?;

    let mut set_doc = doc! {
        "status": &body.status,
        "updatedAt": now_bson(),
    };
    if let Some(ref notes) = body.admin_notes {
        set_doc.insert("adminNotes", notes);
    }
    if let Some(ref plan) = body.plan {
        set_doc.insert("requestedPlan", plan);
    }
    if let Some(p) = body.price_num {
        set_doc.insert("priceNum", p);
    }

    state
        .db
        .col("upgraderequests")
        .update_one(doc! { "_id": req_oid }, doc! { "$set": set_doc })
        .await?;

    let assigned_plan = body
        .plan
        .clone()
        .unwrap_or_else(|| req_doc.get_str("requestedPlan").unwrap_or("pro").to_string());

    if body.status == "approved" {
        let days = body.duration_days.unwrap_or(30).max(1);
        let period_end_ms = Utc::now().timestamp_millis() + days * 86_400_000;
        let period_end = BsonDateTime::from_millis(period_end_ms);
        let period_date_str = DateTime::<Utc>::from_timestamp_millis(period_end_ms)
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default();

        let mut amount_num = body
            .price_num
            .unwrap_or_else(|| bson_to_f64(req_doc.get("priceNum")));
        if amount_num == 0.0 {
            let p_low = assigned_plan.to_lowercase();
            if p_low.contains("pro") || p_low.contains("professional") {
                amount_num = 3.69;
            } else if p_low.contains("enterprise") {
                amount_num = 49.0;
            } else if let Some(idx) = assigned_plan.find('$') {
                let num_str: String = assigned_plan[idx + 1..]
                    .chars()
                    .take_while(|c| c.is_ascii_digit() || *c == '.')
                    .collect();
                if let Ok(parsed) = num_str.parse::<f64>() {
                    amount_num = parsed;
                }
            }
        }

        if let Ok(ws_oid) = req_doc.get_object_id("workspaceId") {
            let _ = state
                .db
                .col("workspaces")
                .update_one(
                    doc! { "_id": ws_oid },
                    doc! {
                        "$set": {
                            "subscription.plan": &assigned_plan,
                            "subscription.status": "active",
                            "subscription.currentPeriodEnd": period_end,
                            "updatedAt": now_bson(),
                        }
                    },
                )
                .await;
        }

        let mut req_user_name = "Customer".to_string();
        let mut req_user_email = String::new();
        if let Ok(req_user_oid) = req_doc.get_object_id("requestedBy") {
            let _ = state
                .db
                .col("users")
                .update_one(
                    doc! { "_id": req_user_oid },
                    doc! {
                        "$set": {
                            "subscription.plan": &assigned_plan,
                            "subscription.status": "active",
                            "subscription.currentPeriodEnd": period_end,
                            "updatedAt": now_bson(),
                        }
                    },
                )
                .await;
            if let Ok(Some(ru)) = state
                .db
                .col("users")
                .find_one(doc! { "_id": req_user_oid })
                .await
            {
                req_user_name = ru.get_str("name").unwrap_or("Customer").to_string();
                req_user_email = ru.get_str("email").unwrap_or("").to_string();
            }

            let nid = ObjectId::new();
            let now = now_bson();
            let _ = state
                .db
                .col("notifications")
                .insert_one(doc! {
                    "_id": nid,
                    "userId": req_user_oid,
                    "type": "SYSTEM_ALERT",
                    "title": "Subscription Upgrade Approved!",
                    "body": format!("Your subscription has been upgraded to {assigned_plan}. Validity is active until {period_date_str}."),
                    "message": format!("Your subscription has been upgraded to {assigned_plan}. Validity is active until {period_date_str}."),
                    "link": "/dashboard/profile",
                    "url": "/dashboard/profile",
                    "isRead": false,
                    "createdAt": now,
                    "updatedAt": now,
                })
                .await;
        }

        if amount_num > 0.0 {
            let accounts_col = state.db.col("accounts");
            let mut acc_opt = accounts_col
                .find_one(doc! { "userId": admin_oid, "isDeleted": { "$ne": true } })
                .await
                .ok()
                .flatten();
            if acc_opt.is_none() {
                acc_opt = accounts_col
                    .find_one(doc! { "isDeleted": { "$ne": true } })
                    .await
                    .ok()
                    .flatten();
            }
            let acc_doc = match acc_opt {
                Some(a) => a,
                None => {
                    let new_aid = ObjectId::new();
                    let now = now_bson();
                    let new_acc = doc! {
                        "_id": new_aid,
                        "userId": admin_oid,
                        "name": "Platform Subscription Revenue",
                        "type": "cash",
                        "currency": "USD",
                        "balance": decimal128_from_f64(0.0),
                        "isActive": true,
                        "isDeleted": false,
                        "createdAt": now,
                        "updatedAt": now,
                    };
                    let _ = accounts_col.insert_one(new_acc.clone()).await;
                    new_acc
                }
            };
            if let Ok(acc_oid) = acc_doc.get_object_id("_id") {
                let cur_bal = bson_to_f64(acc_doc.get("balance"));
                let new_bal = calculate_new_balance(cur_bal, amount_num, "income");
                let _ = accounts_col
                    .update_one(
                        doc! { "_id": acc_oid },
                        doc! { "$set": { "balance": decimal128_from_f64(new_bal), "updatedAt": now_bson() } },
                    )
                    .await;
                let now = now_bson();
                let _ = state
                    .db
                    .col("transactions")
                    .insert_one(doc! {
                        "_id": ObjectId::new(),
                        "userId": admin_oid,
                        "amount": decimal128_from_f64(amount_num),
                        "currency": "USD",
                        "date": now,
                        "accountId": acc_oid,
                        "description": format!("Subscription Income: {assigned_plan} - {req_user_name} ({req_user_email})"),
                        "type": "income",
                        "tags": ["Subscription", "Platform Revenue", "Upgrade"],
                        "isDeleted": false,
                        "createdAt": now,
                        "updatedAt": now,
                    })
                    .await;
            }
        }
    }

    write_audit_log(
        &state.db,
        admin_oid,
        "UPDATE",
        "UpgradeRequest",
        Some(req_oid),
        doc! {
            "status": &body.status,
            "requestedPlan": &assigned_plan,
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// GET / PUT /api/admin/ai-config (platformaiconfigs)
// ============================================================================

async fn admin_get_ai_config(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let _admin = require_platform_admin(&state, &user).await?;
    let cfg = state
        .db
        .col("platformaiconfigs")
        .find_one(doc! { "key": "default" })
        .await?;

    let c = cfg.as_ref();
    let or_fallbacks: Vec<String> = c
        .and_then(|d| d.get_array("openrouterFallbackModels").ok())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| {
            vec![
                "google/gemma-4-26b-a4b-it:free".into(),
                "google/gemma-4-31b-it:free".into(),
                "inclusionai/ling-3.2-flash:free".into(),
                "openrouter/free".into(),
            ]
        });
    let gem_fallbacks: Vec<String> = c
        .and_then(|d| d.get_array("geminiFallbackModels").ok())
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| vec!["gemini-4-hydrogen".into(), "gemini-3.5-flash-lite".into()]);

    Ok(Json(json!({
        "config": {
            "activeProvider": c.and_then(|d| d.get_str("activeProvider").ok()).unwrap_or("openrouter"),
            "openrouterModel": c.and_then(|d| d.get_str("openrouterModel").ok()).unwrap_or("nvidia/nemotron-3.5-lightning:free"),
            "openrouterFallbackModels": or_fallbacks,
            "hasOpenrouterDbKey": c.and_then(|d| d.get_str("encryptedOpenrouterApiKey").ok()).map(|s| !s.is_empty()).unwrap_or(false),
            "hasOpenrouterEnvKey": !state.config.openrouter_api_key.is_empty(),
            "geminiModel": c.and_then(|d| d.get_str("geminiModel").ok()).unwrap_or("gemini-4-argon"),
            "geminiFallbackModels": gem_fallbacks,
            "hasGeminiDbKey": c.and_then(|d| d.get_str("encryptedGeminiApiKey").ok()).map(|s| !s.is_empty()).unwrap_or(false),
            "hasGeminiEnvKey": !state.config.gemini_api_key.is_empty(),
            "openaiModel": c.and_then(|d| d.get_str("openaiModel").ok()).unwrap_or("gpt-4o-mini"),
            "hasOpenaiDbKey": c.and_then(|d| d.get_str("encryptedOpenaiApiKey").ok()).map(|s| !s.is_empty()).unwrap_or(false),
            "hasOpenaiEnvKey": !state.config.openai_api_key.is_empty(),
            "groqModel": c.and_then(|d| d.get_str("groqModel").ok()).unwrap_or("llama-3.3-70b-versatile"),
            "hasGroqDbKey": c.and_then(|d| d.get_str("encryptedGroqApiKey").ok()).map(|s| !s.is_empty()).unwrap_or(false),
            "hasGroqEnvKey": !std::env::var("GROQ_API_KEY").unwrap_or_default().is_empty(),
            "customBaseUrl": c.and_then(|d| d.get_str("customBaseUrl").ok()).unwrap_or(""),
            "customModel": c.and_then(|d| d.get_str("customModel").ok()).unwrap_or(""),
            "hasCustomDbKey": c.and_then(|d| d.get_str("encryptedCustomApiKey").ok()).map(|s| !s.is_empty()).unwrap_or(false),
        }
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutAiConfigBody {
    active_provider: String,
    openrouter_model: String,
    openrouter_fallback_models: Vec<String>,
    openrouter_api_key: Option<String>,
    clear_openrouter_api_key: Option<bool>,
    gemini_model: String,
    gemini_fallback_models: Vec<String>,
    gemini_api_key: Option<String>,
    clear_gemini_api_key: Option<bool>,
    openai_model: Option<String>,
    openai_api_key: Option<String>,
    clear_openai_api_key: Option<bool>,
    groq_model: Option<String>,
    groq_api_key: Option<String>,
    clear_groq_api_key: Option<bool>,
    custom_base_url: Option<String>,
    custom_model: Option<String>,
    custom_api_key: Option<String>,
    clear_custom_api_key: Option<bool>,
}

async fn admin_put_ai_config(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<PutAiConfigBody>,
) -> AppResult<Json<Value>> {
    let admin = require_platform_admin(&state, &user).await?;
    let admin_oid = admin.get_object_id("_id").unwrap();

    if !matches!(
        body.active_provider.as_str(),
        "openrouter" | "gemini" | "openai" | "groq" | "custom"
    ) {
        return Err(AppError::bad_request("Invalid platform AI provider"));
    }

    if let Some(ref cbu) = body.custom_base_url {
        if !cbu.trim().is_empty() {
            validate_llm_base_url(cbu)?;
        }
    }

    let secret = &state.config.nextauth_secret;
    let or_fb: Vec<Bson> = body
        .openrouter_fallback_models
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(5)
        .map(Bson::String)
        .collect();
    let gem_fb: Vec<Bson> = body
        .gemini_fallback_models
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(5)
        .map(Bson::String)
        .collect();

    let mut set_doc = doc! {
        "key": "default",
        "activeProvider": &body.active_provider,
        "openrouterModel": body.openrouter_model.trim(),
        "openrouterFallbackModels": or_fb,
        "geminiModel": body.gemini_model.trim(),
        "geminiFallbackModels": gem_fb,
        "updatedBy": admin_oid,
        "updatedAt": now_bson(),
    };

    if body.clear_openrouter_api_key == Some(true) {
        set_doc.insert("encryptedOpenrouterApiKey", Bson::Null);
    } else if let Some(k) = body.openrouter_api_key.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("encryptedOpenrouterApiKey", encrypt_server_secret(k, secret)?);
    }

    if body.clear_gemini_api_key == Some(true) {
        set_doc.insert("encryptedGeminiApiKey", Bson::Null);
    } else if let Some(k) = body.gemini_api_key.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("encryptedGeminiApiKey", encrypt_server_secret(k, secret)?);
    }

    if let Some(m) = body.openai_model.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("openaiModel", m);
    }
    if body.clear_openai_api_key == Some(true) {
        set_doc.insert("encryptedOpenaiApiKey", Bson::Null);
    } else if let Some(k) = body.openai_api_key.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("encryptedOpenaiApiKey", encrypt_server_secret(k, secret)?);
    }

    if let Some(m) = body.groq_model.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("groqModel", m);
    }
    if body.clear_groq_api_key == Some(true) {
        set_doc.insert("encryptedGroqApiKey", Bson::Null);
    } else if let Some(k) = body.groq_api_key.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("encryptedGroqApiKey", encrypt_server_secret(k, secret)?);
    }

    if let Some(cbu) = body.custom_base_url {
        set_doc.insert("customBaseUrl", cbu.trim());
    }
    if let Some(cm) = body.custom_model {
        set_doc.insert("customModel", cm.trim());
    }
    if body.clear_custom_api_key == Some(true) {
        set_doc.insert("encryptedCustomApiKey", Bson::Null);
    } else if let Some(k) = body.custom_api_key.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        set_doc.insert("encryptedCustomApiKey", encrypt_server_secret(k, secret)?);
    }

    state
        .db
        .col("platformaiconfigs")
        .update_one(
            doc! { "key": "default" },
            doc! {
                "$set": set_doc,
                "$setOnInsert": { "createdAt": now_bson() }
            },
        )
        .upsert(true)
        .await?;

    Ok(Json(json!({ "success": true })))
}

// ============================================================================
// GET /api/admin/tickets (Staff Ticket Queue)
// ============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdminTicketsQuery {
    status: Option<String>,
    priority: Option<String>,
    category: Option<String>,
    assigned_to: Option<String>,
    search: Option<String>,
}

async fn admin_list_tickets(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AdminTicketsQuery>,
) -> AppResult<Json<Value>> {
    let staff_doc = require_support_or_admin(&state, &user).await?;
    let staff_oid = staff_doc.get_object_id("_id").unwrap();
    let tickets_col = state.db.col("supporttickets");

    let mut filter = doc! {};
    if let Some(st) = q.status.as_deref().filter(|s| *s != "all") {
        filter.insert("status", st);
    }
    if let Some(pr) = q.priority.as_deref().filter(|s| *s != "all") {
        filter.insert("priority", pr);
    }
    if let Some(cat) = q.category.as_deref().filter(|s| *s != "all") {
        filter.insert("category", cat);
    }
    if let Some(at) = q.assigned_to.as_deref().filter(|s| *s != "all") {
        if at == "unassigned" {
            filter.insert(
                "$or",
                vec![
                    doc! { "assignedTo": { "$exists": false } },
                    doc! { "assignedTo": Bson::Null },
                ],
            );
        } else if let Some(aoid) = parse_oid(at) {
            filter.insert("assignedTo", aoid);
        }
    }
    if let Some(s) = q.search.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let esc = escape_regex(s);
        filter.insert(
            "$or",
            vec![
                doc! { "ticketNumber": { "$regex": &esc, "$options": "i" } },
                doc! { "subject": { "$regex": &esc, "$options": "i" } },
            ],
        );
    }

    let tickets: Vec<Document> = tickets_col
        .find(filter)
        .sort(doc! { "lastReplyAt": -1 })
        .await?
        .try_collect()
        .await?;

    let (
        total_cnt,
        open_cnt,
        in_prog_cnt,
        resolved_cnt,
        closed_cnt,
        my_assigned_cnt,
        my_open_cnt,
        unassigned_cnt,
        staff_unread_cnt,
    ) = tokio::join!(
        tickets_col.count_documents(doc! {}),
        tickets_col.count_documents(doc! { "status": "open" }),
        tickets_col.count_documents(doc! { "status": "in_progress" }),
        tickets_col.count_documents(doc! { "status": "resolved" }),
        tickets_col.count_documents(doc! { "status": "closed" }),
        tickets_col.count_documents(doc! { "assignedTo": staff_oid }),
        tickets_col.count_documents(doc! { "assignedTo": staff_oid, "status": { "$in": ["open", "in_progress"] } }),
        tickets_col.count_documents(doc! { "$or": [{ "assignedTo": { "$exists": false } }, { "assignedTo": Bson::Null }] }),
        tickets_col.count_documents(doc! { "staffHasUnread": true, "status": { "$in": ["open", "in_progress"] } }),
    );

    let agents: Vec<Document> = state
        .db
        .col("users")
        .find(doc! { "$or": [{ "isPlatformAdmin": true }, { "isSupportTeam": true }] })
        .sort(doc! { "name": 1 })
        .await?
        .try_collect()
        .await?;
    let agents_json: Vec<Value> = agents.iter().map(sanitize_user_for_client).collect();

    Ok(Json(json!({
        "tickets": docs_to_json(&tickets),
        "agents": agents_json,
        "metrics": {
            "total": total_cnt.unwrap_or(0),
            "open": open_cnt.unwrap_or(0),
            "inProgress": in_prog_cnt.unwrap_or(0),
            "resolved": resolved_cnt.unwrap_or(0),
            "closed": closed_cnt.unwrap_or(0),
            "myAssigned": my_assigned_cnt.unwrap_or(0),
            "myOpen": my_open_cnt.unwrap_or(0),
            "unassigned": unassigned_cnt.unwrap_or(0),
            "staffUnread": staff_unread_cnt.unwrap_or(0),
        }
    })))
}

// ============================================================================
// GET /api/test-crud
// ============================================================================

async fn test_crud(State(state): State<AppState>, user: AuthUser) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&user.id).ok_or_else(|| AppError::unauthorized("Unauthorized"))?;
    let ping_ok = state
        .db
        .database
        .run_command(doc! { "ping": 1 })
        .await
        .is_ok();
    let sections_count = state
        .db
        .col("customsections")
        .count_documents(doc! { "userId": user_oid, "isDeleted": { "$ne": true } })
        .await
        .unwrap_or(0);

    Ok(Json(json!({
        "ok": ping_ok,
        "userId": user.id,
        "customSectionsCount": sections_count,
        "timestamp": Utc::now().to_rfc3339(),
    })))
}

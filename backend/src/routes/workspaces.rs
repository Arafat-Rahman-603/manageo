use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, SecondsFormat, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, DateTime as BsonDateTime, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{verify_cron_header, AuthUser, OptionalAuthUser};
use crate::bson_helpers::{
    bson_to_json, doc_to_json, get_id_string, json_to_bson, now_bson, parse_oid,
};
use crate::crypto::{generate_random_hex, hash_sha256_hex};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::routes::navigation::extract_active_ws_cookie;
use crate::services::email::send_email;
use crate::services::workspace::{
    ensure_personal_workspace, get_default_permissions, verify_workspace_access, Role,
};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/workspaces", get(list_workspaces).post(create_workspace))
        .route(
            "/api/workspaces/active",
            get(get_active_workspace).post(set_active_workspace),
        )
        .route(
            "/api/workspaces/{id}",
            get(get_workspace).patch(patch_workspace).delete(delete_workspace),
        )
        .route(
            "/api/workspaces/{id}/members",
            get(list_members)
                .post(post_members)
                .patch(patch_members)
                .delete(delete_members),
        )
        .route(
            "/api/workspaces/{id}/roles",
            get(list_roles)
                .post(create_role)
                .patch(update_role_body)
                .delete(delete_role_query_or_body),
        )
        .route(
            "/api/workspaces/{id}/roles/{roleId}",
            get(get_single_role)
                .patch(update_role_path)
                .delete(delete_role_path),
        )
        .route(
            "/api/workspaces/{id}/invitations",
            get(list_invitations)
                .post(create_or_resend_invitation)
                .delete(revoke_invitation_handler),
        )
        .route(
            "/api/invitations/{token}",
            get(get_invitation_details).post(respond_to_invitation),
        )
        .route("/api/workspaces/{id}/audit-logs", get(get_audit_logs))
        .route("/api/workspaces/{id}/analytics", get(get_workspace_analytics))
        .route("/api/migrate-workspaces", post(migrate_workspaces))
}

fn active_ws_cookie_header(ws_id: &str) -> Option<HeaderValue> {
    HeaderValue::from_str(&format!(
        "activeWorkspaceId={ws_id}; Path=/; HttpOnly; SameSite=Lax"
    ))
    .ok()
}

fn json_with_ws_cookie(status: StatusCode, ws_id: Option<&str>, body: Value) -> Response {
    let mut resp = (status, Json(body)).into_response();
    if let Some(id) = ws_id {
        if let Some(hdr) = active_ws_cookie_header(id) {
            resp.headers_mut().append(SET_COOKIE, hdr);
        }
    }
    resp
}

fn bson_to_millis(val: Option<&Bson>) -> Option<i64> {
    match val? {
        Bson::DateTime(dt) => Some(dt.timestamp_millis()),
        Bson::String(s) => DateTime::parse_from_rfc3339(s.trim())
            .ok()
            .map(|dt| dt.timestamp_millis()),
        _ => None,
    }
}

fn millis_to_iso(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn resolve_member_avatar(user_doc: Option<&Document>) -> Option<String> {
    let u = user_doc?;
    if let Ok(pub_id) = u.get_str("avatarPublicId") {
        let trimmed = pub_id.trim();
        if !trimmed.is_empty() {
            return Some(format!("/api/assets/{trimmed}?resourceType=image"));
        }
    }
    if let Ok(url) = u.get_str("avatarUrl") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Ok(img) = u.get_str("image") {
        let trimmed = img.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
async fn write_audit_log(
    db: &Db,
    user_oid: ObjectId,
    workspace_oid: ObjectId,
    action: &str,
    entity_type: &str,
    entity_id: Option<ObjectId>,
    details: Document,
) {
    let now = now_bson();
    let mut d = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "workspaceId": workspace_oid,
        "action": action,
        "entityType": entity_type,
        "details": details,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(eid) = entity_id {
        d.insert("entityId", eid);
    }
    let _ = db.col("auditlogs").insert_one(d).await;
}

pub async fn get_active_workspace_info_for_user(
    db: &Db,
    user_id: &str,
    requested_ws_id: Option<&str>,
) -> AppResult<(Vec<Value>, Option<Value>)> {
    let user_oid =
        parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let mem_col = db.col("workspacememberships");
    let ws_col = db.col("workspaces");

    let mut memberships: Vec<Document> = mem_col
        .find(doc! { "userId": user_oid })
        .await?
        .try_collect()
        .await?;

    let mut ws_oids: Vec<ObjectId> = memberships
        .iter()
        .filter_map(|m| m.get_object_id("workspaceId").ok())
        .collect();

    let mut ws_docs: Vec<Document> = if ws_oids.is_empty() {
        Vec::new()
    } else {
        ws_col
            .find(doc! { "_id": { "$in": &ws_oids } })
            .await?
            .try_collect()
            .await?
    };

    let has_personal = ws_docs
        .iter()
        .any(|w| w.get_str("type").ok() == Some("personal"));
    if !has_personal {
        let _ = ensure_personal_workspace(db, user_id).await?;
        memberships = mem_col
            .find(doc! { "userId": user_oid })
            .await?
            .try_collect()
            .await?;
        ws_oids = memberships
            .iter()
            .filter_map(|m| m.get_object_id("workspaceId").ok())
            .collect();
        ws_docs = if ws_oids.is_empty() {
            Vec::new()
        } else {
            ws_col
                .find(doc! { "_id": { "$in": &ws_oids } })
                .await?
                .try_collect()
                .await?
        };
    }

    let ws_map: HashMap<String, Document> = ws_docs
        .into_iter()
        .filter_map(|w| get_id_string(&w, "_id").map(|id| (id, w)))
        .collect();

    let mut workspaces: Vec<Value> = Vec::new();
    for m in &memberships {
        if m.get_str("status").unwrap_or("active") == "suspended" {
            continue;
        }
        let Some(ws_id) = get_id_string(m, "workspaceId") else {
            continue;
        };
        let Some(ws) = ws_map.get(&ws_id) else {
            continue;
        };
        if ws.get_bool("isArchived").unwrap_or(false) {
            continue;
        }
        let sub_val = ws
            .get_document("subscription")
            .ok()
            .map(doc_to_json)
            .unwrap_or_else(|| json!({ "plan": "free" }));
        let perms_val = m
            .get_document("permissions")
            .ok()
            .map(doc_to_json)
            .unwrap_or(Value::Null);

        workspaces.push(json!({
            "_id": ws_id,
            "name": ws.get_str("name").unwrap_or("Workspace"),
            "type": ws.get_str("type").unwrap_or("personal"),
            "role": m.get_str("role").unwrap_or("member"),
            "customRoleId": get_id_string(m, "customRoleId"),
            "customRoleName": m.get_str("customRoleName").ok(),
            "permissions": perms_val,
            "subscription": sub_val,
            "ownerId": get_id_string(ws, "ownerId"),
            "description": ws.get_str("description").ok(),
        }));
    }

    let req_id = requested_ws_id.map(|s| s.trim()).filter(|s| !s.is_empty());
    let active = req_id
        .and_then(|rid| {
            workspaces
                .iter()
                .find(|w| w.get("_id").and_then(|v| v.as_str()) == Some(rid))
                .cloned()
        })
        .or_else(|| {
            workspaces
                .iter()
                .find(|w| w.get("type").and_then(|v| v.as_str()) == Some("personal"))
                .cloned()
        })
        .or_else(|| workspaces.first().cloned());

    Ok((workspaces, active))
}

async fn list_workspaces(
    State(state): State<AppState>,
    auth_user: AuthUser,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let requested = auth_user
        .active_workspace_id
        .clone()
        .or_else(|| extract_active_ws_cookie(&headers));

    let (workspaces, active) =
        get_active_workspace_info_for_user(&state.db, &auth_user.id, requested.as_deref()).await?;

    Ok(Json(json!({
        "success": true,
        "workspaces": workspaces,
        "activeWorkspace": active,
    })))
}

#[derive(Deserialize)]
struct CreateWorkspacePayload {
    name: Option<String>,
    description: Option<String>,
}

async fn create_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<CreateWorkspacePayload>,
) -> AppResult<Response> {
    let name = body
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Workspace name is required"))?;

    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let ws_oid = ObjectId::new();
    let now = now_bson();

    let mut ws_doc = doc! {
        "_id": ws_oid,
        "name": name,
        "type": "team",
        "ownerId": user_oid,
        "isArchived": false,
        "subscription": {
            "plan": "free",
            "status": "active",
        },
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(ref desc) = body.description {
        let trimmed = desc.trim();
        if !trimmed.is_empty() {
            ws_doc.insert("description", trimmed);
        }
    }

    state.db.col("workspaces").insert_one(ws_doc.clone()).await?;
    state
        .db
        .col("workspacememberships")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "workspaceId": ws_oid,
            "userId": user_oid,
            "role": "owner",
            "permissions": get_default_permissions(Role::Owner),
            "status": "active",
            "joinedAt": now,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    let ws_id = ws_oid.to_hex();
    Ok(json_with_ws_cookie(
        StatusCode::CREATED,
        Some(&ws_id),
        json!({
            "success": true,
            "workspaceId": ws_id,
            "workspace": doc_to_json(&ws_doc),
        }),
    ))
}

async fn get_active_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let requested = auth_user
        .active_workspace_id
        .clone()
        .or_else(|| extract_active_ws_cookie(&headers));

    let (workspaces, active) =
        get_active_workspace_info_for_user(&state.db, &auth_user.id, requested.as_deref()).await?;

    Ok(Json(json!({
        "success": true,
        "workspaces": workspaces,
        "activeWorkspace": active,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetActiveWorkspacePayload {
    workspace_id: Option<String>,
}

async fn set_active_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<SetActiveWorkspacePayload>,
) -> AppResult<Response> {
    let ws_id = body
        .workspace_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("workspaceId is required"))?;

    let access =
        verify_workspace_access(&state.db, &auth_user.id, ws_id, Role::Viewer, None).await?;
    if access.workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::bad_request("Workspace is archived"));
    }

    Ok(json_with_ws_cookie(
        StatusCode::OK,
        Some(ws_id),
        json!({
            "success": true,
            "workspaceId": ws_id,
            "activeWorkspace": doc_to_json(&access.workspace),
        }),
    ))
}

async fn get_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Viewer, None).await?;
    Ok(Json(json!({
        "success": true,
        "workspace": doc_to_json(&access.workspace),
        "membership": doc_to_json(&access.membership),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchWorkspacePayload {
    action: Option<String>,
    name: Option<String>,
    description: Option<String>,
    is_archived: Option<bool>,
    settings: Option<Value>,
}

async fn patch_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchWorkspacePayload>,
) -> AppResult<Response> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Owner, None).await?;

    let ws_col = state.db.col("workspaces");
    let now = now_bson();

    if body.is_archived == Some(true) || body.action.as_deref() == Some("archive") {
        if access.workspace.get_str("type").unwrap_or("") == "personal" {
            return Err(AppError::bad_request(
                "Personal Workspace cannot be archived or deleted.",
            ));
        }
        if get_id_string(&access.workspace, "ownerId").as_deref() != Some(&auth_user.id) {
            return Err(AppError::forbidden(
                "Only the workspace owner can archive this workspace.",
            ));
        }

        ws_col
            .update_one(
                doc! { "_id": ws_oid },
                doc! { "$set": { "isArchived": true, "archivedAt": now, "updatedAt": now } },
            )
            .await?;

        write_audit_log(
            &state.db,
            user_oid,
            ws_oid,
            "WORKSPACE_ARCHIVE",
            "Workspace",
            Some(ws_oid),
            doc! { "name": access.workspace.get_str("name").unwrap_or("") },
        )
        .await;

        let personal = ensure_personal_workspace(&state.db, &auth_user.id).await?;
        let fallback_id = get_id_string(&personal, "_id");

        return Ok(json_with_ws_cookie(
            StatusCode::OK,
            fallback_id.as_deref(),
            json!({
                "success": true,
                "switchedToWorkspaceId": fallback_id,
            }),
        ));
    }

    let mut set_doc = Document::new();
    let mut renamed_to: Option<String> = None;
    if let Some(ref raw_name) = body.name {
        let trimmed = raw_name.trim();
        if trimmed.len() < 2 || trimmed.len() > 60 {
            return Err(AppError::bad_request(
                "Workspace name must be between 2 and 60 characters.",
            ));
        }
        set_doc.insert("name", trimmed);
        renamed_to = Some(trimmed.to_string());
    }
    if let Some(ref desc) = body.description {
        set_doc.insert("description", desc.trim());
    }
    if let Some(ref settings) = body.settings {
        set_doc.insert("settings", json_to_bson(settings));
    }

    if set_doc.is_empty() {
        return Err(AppError::bad_request("No valid workspace update fields provided"));
    }
    set_doc.insert("updatedAt", now);

    ws_col
        .update_one(doc! { "_id": ws_oid }, doc! { "$set": set_doc })
        .await?;

    if let Some(ref new_name) = renamed_to {
        write_audit_log(
            &state.db,
            user_oid,
            ws_oid,
            "WORKSPACE_RENAME",
            "Workspace",
            Some(ws_oid),
            doc! { "newName": new_name },
        )
        .await;
    }

    let updated = ws_col
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found"))?;

    Ok(Json(json!({
        "success": true,
        "name": renamed_to.unwrap_or_else(|| updated.get_str("name").unwrap_or("").to_string()),
        "workspace": doc_to_json(&updated),
    }))
    .into_response())
}

async fn delete_workspace(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let ws_col = state.db.col("workspaces");
    let workspace = ws_col
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found."))?;

    if workspace.get_str("type").unwrap_or("") == "personal" {
        return Err(AppError::bad_request(
            "Personal Workspace cannot be archived or deleted.",
        ));
    }

    if get_id_string(&workspace, "ownerId").as_deref() != Some(&auth_user.id) {
        return Err(AppError::forbidden(
            "Only the workspace owner can delete this workspace.",
        ));
    }

    state
        .db
        .col("workspacememberships")
        .delete_many(doc! { "workspaceId": ws_oid })
        .await?;
    state
        .db
        .col("workspaceinvitations")
        .delete_many(doc! { "workspaceId": ws_oid })
        .await?;
    state
        .db
        .col("workspaceroles")
        .delete_many(doc! { "workspaceId": ws_oid })
        .await?;
    ws_col.delete_one(doc! { "_id": ws_oid }).await?;

    let personal = ensure_personal_workspace(&state.db, &auth_user.id).await?;
    let fallback_id = get_id_string(&personal, "_id");

    Ok(json_with_ws_cookie(
        StatusCode::OK,
        fallback_id.as_deref(),
        json!({
            "success": true,
            "switchedToWorkspaceId": fallback_id,
        }),
    ))
}

async fn list_members(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Viewer, None).await?;

    let members: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "role": 1, "joinedAt": 1 })
        .await?
        .try_collect()
        .await?;

    let user_oids: Vec<ObjectId> = members
        .iter()
        .filter_map(|m| m.get_object_id("userId").ok())
        .collect();

    let user_docs: Vec<Document> = if user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": &user_oids } })
            .projection(doc! {
                "name": 1,
                "email": 1,
                "image": 1,
                "avatarUrl": 1,
                "avatarPublicId": 1,
            })
            .await?
            .try_collect()
            .await?
    };

    let user_map: HashMap<String, Document> = user_docs
        .into_iter()
        .filter_map(|u| get_id_string(&u, "_id").map(|uid| (uid, u)))
        .collect();

    let flattened: Vec<Value> = members
        .iter()
        .map(|m| {
            let mut obj = match doc_to_json(m) {
                Value::Object(map) => map,
                _ => serde_json::Map::new(),
            };
            let uid = get_id_string(m, "userId").unwrap_or_default();
            let u_doc = user_map.get(&uid);
            let resolved_avatar = resolve_member_avatar(u_doc);
            let status = m.get_str("status").unwrap_or("active");

            obj.insert("status".to_string(), json!(status));
            if let Some(u) = u_doc {
                let u_name = u.get_str("name").ok();
                let u_email = u.get_str("email").ok();
                let u_avatar_url = u.get_str("avatarUrl").ok();
                let u_avatar_pid = u.get_str("avatarPublicId").ok();

                obj.insert("name".to_string(), json!(u_name));
                obj.insert("email".to_string(), json!(u_email));
                obj.insert("image".to_string(), json!(resolved_avatar));
                obj.insert("avatarUrl".to_string(), json!(u_avatar_url));
                obj.insert("avatarPublicId".to_string(), json!(u_avatar_pid));
                obj.insert(
                    "userId".to_string(),
                    json!({
                        "_id": uid,
                        "name": u_name,
                        "email": u_email,
                        "image": resolved_avatar,
                        "avatarUrl": u_avatar_url,
                        "avatarPublicId": u_avatar_pid,
                    }),
                );
            }
            Value::Object(obj)
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "members": flattened,
    })))
}

async fn perform_ownership_transfer(
    db: &Db,
    ws_oid: ObjectId,
    current_user_id: &str,
    new_owner_user_id: &str,
) -> AppResult<()> {
    if current_user_id == new_owner_user_id {
        return Err(AppError::bad_request(
            "You are already the owner of this workspace",
        ));
    }
    let current_oid = parse_oid(current_user_id)
        .ok_or_else(|| AppError::bad_request("Invalid current user ID"))?;
    let new_owner_oid = parse_oid(new_owner_user_id)
        .ok_or_else(|| AppError::bad_request("Invalid target user ID"))?;

    let ws_col = db.col("workspaces");
    let workspace = ws_col
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found or archived"))?;
    if workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::not_found("Workspace not found or archived"));
    }
    if get_id_string(&workspace, "ownerId").as_deref() != Some(current_user_id) {
        return Err(AppError::forbidden(
            "Only the current workspace owner can transfer ownership",
        ));
    }

    let mem_col = db.col("workspacememberships");
    let target_mem = mem_col
        .find_one(doc! { "workspaceId": ws_oid, "userId": new_owner_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Target user is not a member of this workspace"))?;

    if target_mem.get_str("status").unwrap_or("active") == "suspended" {
        return Err(AppError::bad_request(
            "Cannot transfer ownership to a suspended member",
        ));
    }

    let now = now_bson();
    ws_col
        .update_one(
            doc! { "_id": ws_oid },
            doc! { "$set": { "ownerId": new_owner_oid, "updatedAt": now } },
        )
        .await?;

    mem_col
        .update_one(
            doc! { "workspaceId": ws_oid, "userId": current_oid },
            doc! {
                "$set": {
                    "role": "admin",
                    "permissions": get_default_permissions(Role::Admin),
                    "customRoleId": Bson::Null,
                    "customRoleName": Bson::Null,
                    "updatedAt": now,
                }
            },
        )
        .await?;

    mem_col
        .update_one(
            doc! { "workspaceId": ws_oid, "userId": new_owner_oid },
            doc! {
                "$set": {
                    "role": "owner",
                    "permissions": get_default_permissions(Role::Owner),
                    "customRoleId": Bson::Null,
                    "customRoleName": Bson::Null,
                    "updatedAt": now,
                }
            },
        )
        .await?;

    write_audit_log(
        db,
        current_oid,
        ws_oid,
        "SETTINGS_CHANGE",
        "Workspace",
        Some(ws_oid),
        doc! {
            "action": "WORKSPACE_OWNERSHIP_TRANSFERRED",
            "previousOwnerId": current_user_id,
            "newOwnerId": new_owner_user_id,
        },
    )
    .await;

    let ws_name = workspace.get_str("name").unwrap_or("Workspace");
    let msg = format!("You are now the Owner of \"{ws_name}\".");
    let _ = db
        .col("notifications")
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "userId": new_owner_oid,
            "type": "SYSTEM_ALERT",
            "title": "Workspace Ownership Transferred",
            "body": &msg,
            "message": &msg,
            "url": "/dashboard/settings",
            "link": "/dashboard/settings",
            "status": "SENT",
            "sentAt": now,
            "isRead": false,
            "createdAt": now,
            "updatedAt": now,
        })
        .await;

    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PostMembersPayload {
    action: Option<String>,
    new_owner_user_id: Option<String>,
    user_id: Option<String>,
    role: Option<String>,
    custom_role_id: Option<String>,
    permissions: Option<Value>,
}

async fn post_members(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PostMembersPayload>,
) -> AppResult<Response> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;

    if body.action.as_deref() == Some("transfer_ownership") {
        let new_owner = body
            .new_owner_user_id
            .as_deref()
            .or(body.user_id.as_deref())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("newOwnerUserId is required"))?;
        perform_ownership_transfer(&state.db, ws_oid, &auth_user.id, new_owner).await?;
        return Ok(Json(json!({ "success": true })).into_response());
    }

    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;
    if access.workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::not_found("Workspace not found or archived"));
    }

    let target_uid = body
        .user_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("userId is required"))?;
    let target_oid =
        parse_oid(target_uid).ok_or_else(|| AppError::bad_request("Invalid target user ID"))?;

    let target_user = state
        .db
        .col("users")
        .find_one(doc! { "_id": target_oid })
        .await?;
    if target_user.is_none() {
        return Err(AppError::not_found("User not found"));
    }

    let mem_col = state.db.col("workspacememberships");
    if mem_col
        .find_one(doc! { "workspaceId": ws_oid, "userId": target_oid })
        .await?
        .is_some()
    {
        return Err(AppError::conflict("User is already a member of this workspace"));
    }

    let mut assigned_role = match body.role.as_deref() {
        Some("admin") => "admin",
        Some("viewer") => "viewer",
        _ => "member",
    };
    let mut custom_role_oid: Option<ObjectId> = None;
    let mut custom_role_name: Option<String> = None;
    let mut assigned_perms = body
        .permissions
        .as_ref()
        .map(json_to_bson)
        .unwrap_or_else(|| Bson::Document(get_default_permissions(Role::from_str_lossy(assigned_role))));

    if let Some(ref cr_id) = body.custom_role_id {
        if let Some(cr_oid) = parse_oid(cr_id) {
            if let Some(role_doc) = state
                .db
                .col("workspaceroles")
                .find_one(doc! { "_id": cr_oid, "workspaceId": ws_oid })
                .await?
            {
                assigned_role = match role_doc.get_str("baseRole").unwrap_or("member") {
                    "admin" => "admin",
                    "viewer" => "viewer",
                    _ => "member",
                };
                custom_role_oid = Some(cr_oid);
                custom_role_name = role_doc.get_str("name").ok().map(|s| s.to_string());
                if let Some(p) = role_doc.get("permissions") {
                    assigned_perms = p.clone();
                }
            }
        }
    }

    let now = now_bson();
    let mem_doc = doc! {
        "_id": ObjectId::new(),
        "workspaceId": ws_oid,
        "userId": target_oid,
        "role": assigned_role,
        "customRoleId": custom_role_oid.map(Bson::ObjectId).unwrap_or(Bson::Null),
        "customRoleName": custom_role_name.map(Bson::String).unwrap_or(Bson::Null),
        "permissions": assigned_perms,
        "status": "active",
        "joinedAt": now,
        "createdAt": now,
        "updatedAt": now,
    };
    mem_col.insert_one(mem_doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "member": doc_to_json(&mem_doc),
        })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchMembersPayload {
    action: Option<String>,
    target_user_id: Option<String>,
    user_id: Option<String>,
    new_owner_user_id: Option<String>,
    role: Option<String>,
    custom_role_id: Option<String>,
    custom_permissions: Option<Value>,
    permissions: Option<Value>,
    status: Option<String>,
}

async fn patch_members(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<PatchMembersPayload>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let current_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    if body.action.as_deref() == Some("transfer_ownership") {
        let new_owner = body
            .new_owner_user_id
            .as_deref()
            .or(body.target_user_id.as_deref())
            .or(body.user_id.as_deref())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("newOwnerUserId is required"))?;
        perform_ownership_transfer(&state.db, ws_oid, &auth_user.id, new_owner).await?;
        return Ok(Json(json!({ "success": true })));
    }

    let target_uid = body
        .target_user_id
        .as_deref()
        .or(body.user_id.as_deref())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("targetUserId is required"))?;

    if target_uid == auth_user.id {
        return Err(AppError::bad_request(
            "You cannot modify your own role or membership status",
        ));
    }

    let target_oid =
        parse_oid(target_uid).ok_or_else(|| AppError::bad_request("Invalid target user ID"))?;
    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;

    if access.workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::not_found("Workspace not found or archived"));
    }

    if get_id_string(&access.workspace, "ownerId").as_deref() == Some(target_uid) {
        return Err(AppError::forbidden(
            "The workspace owner's role or status cannot be modified",
        ));
    }

    let mem_col = state.db.col("workspacememberships");
    let target_mem = mem_col
        .find_one(doc! { "workspaceId": ws_oid, "userId": target_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Member not found in this workspace"))?;

    let target_current_role = target_mem.get_str("role").unwrap_or("member");
    if access.role == Role::Admin && (target_current_role == "owner" || target_current_role == "admin") {
        return Err(AppError::forbidden(
            "Admins cannot modify other admins or the workspace owner",
        ));
    }

    let now = now_bson();

    if let Some(ref status_str) = body.status {
        let new_status = match status_str.trim().to_lowercase().as_str() {
            "active" => "active",
            "suspended" => "suspended",
            _ => return Err(AppError::bad_request("Status must be 'active' or 'suspended'")),
        };

        let target_mem_oid = target_mem
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid membership ID"))?;
        mem_col
            .update_one(
                doc! { "_id": target_mem_oid },
                doc! { "$set": { "status": new_status, "updatedAt": now } },
            )
            .await?;

        write_audit_log(
            &state.db,
            current_oid,
            ws_oid,
            "UPDATE",
            "WorkspaceMembership",
            target_mem.get_object_id("_id").ok(),
            doc! {
                "action": "MEMBER_STATUS_CHANGE",
                "targetUserId": target_uid,
                "newStatus": new_status,
            },
        )
        .await;

        return Ok(Json(json!({ "success": true, "status": new_status })));
    }

    let mut set_doc = Document::new();
    let new_role_str: String;
    let mut applied_custom_role_id: Option<ObjectId> = None;
    let mut applied_custom_role_name: Option<String> = None;

    if let Some(ref cr_id) = body.custom_role_id {
        let cr_oid =
            parse_oid(cr_id).ok_or_else(|| AppError::bad_request("Invalid customRoleId"))?;
        let role_doc = state
            .db
            .col("workspaceroles")
            .find_one(doc! { "_id": cr_oid, "workspaceId": ws_oid })
            .await?
            .ok_or_else(|| AppError::not_found("Custom role not found"))?;
        let base_role = role_doc.get_str("baseRole").unwrap_or("member").to_string();
        let role_name = role_doc.get_str("name").unwrap_or("").to_string();
        let perms = role_doc
            .get("permissions")
            .cloned()
            .unwrap_or_else(|| Bson::Document(get_default_permissions(Role::from_str_lossy(&base_role))));

        set_doc.insert("role", &base_role);
        set_doc.insert("customRoleId", cr_oid);
        set_doc.insert("customRoleName", &role_name);
        set_doc.insert("permissions", perms);
        new_role_str = base_role;
        applied_custom_role_id = Some(cr_oid);
        applied_custom_role_name = Some(role_name);
    } else {
        let role_in = body
            .role
            .as_deref()
            .ok_or_else(|| AppError::bad_request("role or customRoleId or status is required"))?;
        let parsed_role = match role_in.trim().to_lowercase().as_str() {
            "owner" => {
                if access.role != Role::Owner {
                    return Err(AppError::forbidden(
                        "Only the current workspace owner can transfer ownership",
                    ));
                }
                Role::Owner
            }
            "admin" => Role::Admin,
            "member" => Role::Member,
            "viewer" => Role::Viewer,
            _ => return Err(AppError::bad_request("Invalid role")),
        };
        new_role_str = parsed_role.as_str().to_string();
        let custom_perms = body.custom_permissions.as_ref().or(body.permissions.as_ref());
        let perms_bson = custom_perms
            .map(json_to_bson)
            .unwrap_or_else(|| Bson::Document(get_default_permissions(parsed_role)));

        set_doc.insert("role", &new_role_str);
        set_doc.insert("customRoleId", Bson::Null);
        set_doc.insert("customRoleName", Bson::Null);
        set_doc.insert("permissions", perms_bson);
    }

    set_doc.insert("updatedAt", now);
    let target_mem_oid = target_mem
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid membership ID"))?;
    mem_col
        .update_one(doc! { "_id": target_mem_oid }, doc! { "$set": set_doc })
        .await?;

    write_audit_log(
        &state.db,
        current_oid,
        ws_oid,
        "MEMBER_ROLE_UPDATE",
        "WorkspaceMembership",
        Some(target_mem_oid),
        doc! {
            "targetUserId": target_uid,
            "previousRole": target_current_role,
            "newRole": &new_role_str,
            "customRoleId": applied_custom_role_id.map(Bson::ObjectId).unwrap_or(Bson::Null),
            "customRoleName": applied_custom_role_name.map(Bson::String).unwrap_or(Bson::Null),
            "hasCustomPermissions": body.custom_permissions.is_some() || body.permissions.is_some(),
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteMemberQuery {
    user_id: Option<String>,
    target_user_id: Option<String>,
}

async fn delete_members(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<DeleteMemberQuery>,
    body: Option<Json<DeleteMemberQuery>>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let current_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let target_uid = query
        .target_user_id
        .or(query.user_id)
        .or_else(|| body.as_ref().and_then(|b| b.target_user_id.clone().or_else(|| b.user_id.clone())))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("targetUserId or userId is required"))?;

    let target_oid =
        parse_oid(&target_uid).ok_or_else(|| AppError::bad_request("Invalid target user ID"))?;

    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Viewer, None).await?;
    if access.workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::not_found("Workspace not found or archived"));
    }

    if get_id_string(&access.workspace, "ownerId").as_deref() == Some(target_uid.as_str()) {
        return Err(AppError::bad_request(
            "The workspace owner cannot be removed from their workspace",
        ));
    }

    let is_self_leaving = target_uid == auth_user.id;
    if !is_self_leaving && access.role < Role::Admin {
        return Err(AppError::forbidden(
            "Unauthorized: Only workspace owners and admins can remove members",
        ));
    }

    let mem_col = state.db.col("workspacememberships");
    let target_mem = mem_col
        .find_one(doc! { "workspaceId": ws_oid, "userId": target_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Member not found in this workspace"))?;

    if !is_self_leaving
        && access.role == Role::Admin
        && target_mem.get_str("role").unwrap_or("member") == "admin"
    {
        return Err(AppError::forbidden("Admins cannot remove other admins"));
    }

    let target_mem_oid = target_mem
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid membership ID"))?;
    mem_col
        .delete_one(doc! { "_id": target_mem_oid })
        .await?;

    write_audit_log(
        &state.db,
        current_oid,
        ws_oid,
        "MEMBER_REMOVE",
        "WorkspaceMembership",
        None,
        doc! {
            "targetUserId": target_uid,
            "isSelfLeaving": is_self_leaving,
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

async fn list_roles(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Viewer, None).await?;

    let roles: Vec<Document> = state
        .db
        .col("workspaceroles")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "createdAt": 1 })
        .await?
        .try_collect()
        .await?;

    let creator_oids: Vec<ObjectId> = roles
        .iter()
        .filter_map(|r| r.get_object_id("createdBy").ok())
        .collect();

    let creators: Vec<Document> = if creator_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": &creator_oids } })
            .projection(doc! { "name": 1, "email": 1 })
            .await?
            .try_collect()
            .await?
    };
    let creator_map: HashMap<String, Value> = creators
        .into_iter()
        .filter_map(|u| get_id_string(&u, "_id").map(|uid| (uid, doc_to_json(&u))))
        .collect();

    let mem_col = state.db.col("workspacememberships");
    let mut out_roles = Vec::with_capacity(roles.len());
    for r in &roles {
        let Ok(role_oid) = r.get_object_id("_id") else {
            continue;
        };
        let count = mem_col
            .count_documents(doc! {
                "workspaceId": ws_oid,
                "customRoleId": role_oid,
                "status": { "$ne": "suspended" }
            })
            .await?;
        let mut r_json = match doc_to_json(r) {
            Value::Object(m) => m,
            _ => serde_json::Map::new(),
        };
        r_json.insert("memberCount".to_string(), json!(count));
        if let Some(cid) = get_id_string(r, "createdBy") {
            if let Some(creator) = creator_map.get(&cid) {
                r_json.insert("createdBy".to_string(), creator.clone());
            }
        }
        out_roles.push(Value::Object(r_json));
    }

    Ok(Json(json!({
        "success": true,
        "roles": out_roles,
    })))
}

async fn get_single_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((id, role_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let role_oid = parse_oid(&role_id).ok_or_else(|| AppError::bad_request("Invalid role ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Viewer, None).await?;

    let role = state
        .db
        .col("workspaceroles")
        .find_one(doc! { "_id": role_oid, "workspaceId": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Custom role not found"))?;

    Ok(Json(json!({
        "success": true,
        "role": doc_to_json(&role),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RolePayload {
    role_id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    color: Option<String>,
    base_role: Option<String>,
    permissions: Option<Value>,
}

fn escape_regex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "\\.^$|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

async fn create_role(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<RolePayload>,
) -> AppResult<Response> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;

    let trimmed_name = body
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 50)
        .ok_or_else(|| {
            AppError::bad_request("Role name must be between 1 and 50 characters")
        })?;

    let roles_col = state.db.col("workspaceroles");
    let dup_pattern = format!("^{}$", escape_regex(trimmed_name));
    if roles_col
        .find_one(doc! {
            "workspaceId": ws_oid,
            "name": { "$regex": dup_pattern, "$options": "i" }
        })
        .await?
        .is_some()
    {
        return Err(AppError::conflict(format!(
            "A role named \"{trimmed_name}\" already exists in this workspace"
        )));
    }

    let base_role = match body.base_role.as_deref() {
        Some("admin") => "admin",
        Some("viewer") => "viewer",
        _ => "member",
    };
    let color = body
        .color
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("emerald");
    let perms_bson = body
        .permissions
        .as_ref()
        .map(json_to_bson)
        .unwrap_or_else(|| Bson::Document(get_default_permissions(Role::from_str_lossy(base_role))));

    let now = now_bson();
    let role_oid = ObjectId::new();
    let role_doc = doc! {
        "_id": role_oid,
        "workspaceId": ws_oid,
        "name": trimmed_name,
        "description": body.description.as_deref().unwrap_or("").trim(),
        "color": color,
        "baseRole": base_role,
        "permissions": perms_bson,
        "createdBy": user_oid,
        "createdAt": now,
        "updatedAt": now,
    };

    roles_col.insert_one(role_doc.clone()).await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "ROLE_CREATE",
        "WorkspaceRole",
        Some(role_oid),
        doc! {
            "roleName": trimmed_name,
            "baseRole": base_role,
            "color": color,
        },
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "role": doc_to_json(&role_doc),
        })),
    )
        .into_response())
}

async fn update_role_inner(
    state: &AppState,
    auth_user: &AuthUser,
    ws_id: &str,
    role_id: &str,
    body: RolePayload,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(ws_id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let role_oid =
        parse_oid(role_id).ok_or_else(|| AppError::bad_request("Invalid role ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, ws_id, Role::Admin, None).await?;

    let roles_col = state.db.col("workspaceroles");
    let existing = roles_col
        .find_one(doc! { "_id": role_oid, "workspaceId": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Custom role not found"))?;

    let trimmed_name = body
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 50)
        .ok_or_else(|| {
            AppError::bad_request("Role name must be between 1 and 50 characters")
        })?;

    if existing.get_str("name").unwrap_or("").to_lowercase() != trimmed_name.to_lowercase() {
        let dup_pattern = format!("^{}$", escape_regex(trimmed_name));
        if roles_col
            .find_one(doc! {
                "workspaceId": ws_oid,
                "name": { "$regex": dup_pattern, "$options": "i" },
                "_id": { "$ne": role_oid }
            })
            .await?
            .is_some()
        {
            return Err(AppError::conflict(format!(
                "A role named \"{trimmed_name}\" already exists"
            )));
        }
    }

    let now = now_bson();
    let mut set_doc = doc! {
        "name": trimmed_name,
        "description": body.description.as_deref().unwrap_or("").trim(),
        "updatedAt": now,
    };
    if let Some(ref color) = body.color {
        let c = color.trim();
        if !c.is_empty() {
            set_doc.insert("color", c);
        }
    }
    let perms_bson = body
        .permissions
        .as_ref()
        .map(json_to_bson)
        .unwrap_or_else(|| existing.get("permissions").cloned().unwrap_or(Bson::Document(doc! {})));
    set_doc.insert("permissions", perms_bson.clone());

    roles_col
        .update_one(doc! { "_id": role_oid }, doc! { "$set": set_doc })
        .await?;

    state
        .db
        .col("workspacememberships")
        .update_many(
            doc! { "workspaceId": ws_oid, "customRoleId": role_oid },
            doc! {
                "$set": {
                    "customRoleName": trimmed_name,
                    "permissions": perms_bson,
                    "updatedAt": now,
                }
            },
        )
        .await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "ROLE_UPDATE",
        "WorkspaceRole",
        Some(role_oid),
        doc! { "roleName": trimmed_name },
    )
    .await;

    let updated = roles_col
        .find_one(doc! { "_id": role_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Custom role not found"))?;

    Ok(Json(json!({
        "success": true,
        "role": doc_to_json(&updated),
    })))
}

async fn update_role_body(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<RolePayload>,
) -> AppResult<Json<Value>> {
    let role_id = body
        .role_id
        .clone()
        .ok_or_else(|| AppError::bad_request("roleId is required"))?;
    update_role_inner(&state, &auth_user, &id, &role_id, body).await
}

async fn update_role_path(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((id, role_id)): Path<(String, String)>,
    Json(body): Json<RolePayload>,
) -> AppResult<Json<Value>> {
    update_role_inner(&state, &auth_user, &id, &role_id, body).await
}

async fn delete_role_inner(
    state: &AppState,
    auth_user: &AuthUser,
    ws_id: &str,
    role_id: &str,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(ws_id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let role_oid =
        parse_oid(role_id).ok_or_else(|| AppError::bad_request("Invalid role ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, ws_id, Role::Admin, None).await?;

    let roles_col = state.db.col("workspaceroles");
    let role = roles_col
        .find_one(doc! { "_id": role_oid, "workspaceId": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Custom role not found"))?;

    let base_role_str = role.get_str("baseRole").unwrap_or("member");
    let fallback_perms = get_default_permissions(Role::from_str_lossy(base_role_str));

    state
        .db
        .col("workspacememberships")
        .update_many(
            doc! { "workspaceId": ws_oid, "customRoleId": role_oid },
            doc! {
                "$set": {
                    "role": base_role_str,
                    "permissions": fallback_perms,
                    "updatedAt": now_bson(),
                },
                "$unset": {
                    "customRoleId": 1,
                    "customRoleName": 1,
                }
            },
        )
        .await?;

    roles_col.delete_one(doc! { "_id": role_oid }).await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "ROLE_DELETE",
        "WorkspaceRole",
        Some(role_oid),
        doc! {
            "deletedRoleName": role.get_str("name").unwrap_or(""),
            "fallbackRole": base_role_str,
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoleIdQuery {
    role_id: Option<String>,
}

async fn delete_role_query_or_body(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<RoleIdQuery>,
    body: Option<Json<RoleIdQuery>>,
) -> AppResult<Json<Value>> {
    let role_id = query
        .role_id
        .or_else(|| body.and_then(|b| b.0.role_id))
        .ok_or_else(|| AppError::bad_request("roleId is required"))?;
    delete_role_inner(&state, &auth_user, &id, &role_id).await
}

async fn delete_role_path(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path((id, role_id)): Path<(String, String)>,
) -> AppResult<Json<Value>> {
    delete_role_inner(&state, &auth_user, &id, &role_id).await
}

async fn list_invitations(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;

    let now = now_bson();
    let invites: Vec<Document> = state
        .db
        .col("workspaceinvitations")
        .find(doc! {
            "workspaceId": ws_oid,
            "isRevoked": { "$ne": true },
            "expiresAt": { "$gt": now },
            "$expr": {
                "$or": [
                    { "$eq": ["$maxUses", null] },
                    { "$lt": ["$uses", "$maxUses"] }
                ]
            }
        })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let creator_oids: Vec<ObjectId> = invites
        .iter()
        .filter_map(|i| i.get_object_id("createdBy").ok())
        .collect();
    let creators: Vec<Document> = if creator_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": &creator_oids } })
            .projection(doc! { "name": 1, "email": 1 })
            .await?
            .try_collect()
            .await?
    };
    let creator_map: HashMap<String, Value> = creators
        .into_iter()
        .filter_map(|u| get_id_string(&u, "_id").map(|uid| (uid, doc_to_json(&u))))
        .collect();

    let enriched: Vec<Value> = invites
        .iter()
        .map(|inv| {
            let mut obj = match doc_to_json(inv) {
                Value::Object(m) => m,
                _ => serde_json::Map::new(),
            };
            if let Some(cid) = get_id_string(inv, "createdBy") {
                if let Some(c) = creator_map.get(&cid) {
                    obj.insert("createdBy".to_string(), c.clone());
                }
            }
            Value::Object(obj)
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "invitations": enriched,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvitationPayload {
    action: Option<String>,
    invitation_id: Option<String>,
    role: Option<String>,
    email: Option<String>,
    permissions: Option<Value>,
    custom_role_id: Option<String>,
    custom_role_name: Option<String>,
    max_uses: Option<i32>,
    expires_in_days: Option<i64>,
}

#[allow(clippy::too_many_arguments)]
async fn send_invite_email(
    state: &AppState,
    ws_name: &str,
    inviter_name: &str,
    to_email: &str,
    token: &str,
    role_display: &str,
    days: i64,
    is_reminder: bool,
) -> bool {
    let invite_url = format!("{}/invite/{}", state.config.app_url, token);
    let subject = if is_reminder {
        format!("Reminder: You've been invited to join {ws_name} on Manageo")
    } else {
        format!("You've been invited to join {ws_name} on Manageo")
    };
    let html = format!(
        r#"<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 540px; margin: 0 auto; background-color: #030712; color: #e2e8f0; padding: 40px 24px; border-radius: 16px; border: 1px solid #1e293b;">
          <div style="text-align: center; margin-bottom: 24px;">
            <span style="display: inline-block; color: #7dd3fc; font-size: 24px; font-weight: 800; letter-spacing: 2px;">MANAGEO</span>
            <p style="color: #64748b; font-size: 12px; margin: 4px 0 0 0; text-transform: uppercase; letter-spacing: 1px;">Workspace Invitation</p>
          </div>
          <div style="background-color: #0c1322; border: 1px solid #1e293b; border-radius: 14px; padding: 32px 24px; text-align: center;">
            <h2 style="color: #ffffff; font-size: 22px; font-weight: 700; margin: 0 0 12px 0;">Join {ws_name}</h2>
            <p style="color: #94a3b8; font-size: 14px; line-height: 1.6; margin: 0 0 24px 0;">
              <strong style="color: #ffffff;">{inviter_name}</strong> has invited you to collaborate in <strong style="color: #ffffff;">{ws_name}</strong> on Manageo as a <strong style="color: #38bdf8;">{role_display}</strong>.
            </p>
            <div style="margin: 28px 0;">
              <a href="{invite_url}" style="background-color: #38bdf8; color: #000000; font-size: 14px; font-weight: 700; text-decoration: none; padding: 14px 32px; border-radius: 12px; display: inline-block;">Accept Invitation &amp; Join</a>
            </div>
            <p style="color: #64748b; font-size: 12px; line-height: 1.5; margin: 0;">
              Expires in {days} days. Link: <a href="{invite_url}" style="color: #38bdf8;">{invite_url}</a>
            </p>
          </div>
        </div>"#
    );
    send_email(&state.http, &state.config, to_email, &subject, &html, None)
        .await
        .is_ok()
}

async fn create_or_resend_invitation(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<InvitationPayload>,
) -> AppResult<Response> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;

    let inv_col = state.db.col("workspaceinvitations");
    let ws_name = access.workspace.get_str("name").unwrap_or("Team Workspace");

    if body.action.as_deref() == Some("resend") {
        let inv_id = body
            .invitation_id
            .as_deref()
            .and_then(parse_oid)
            .ok_or_else(|| AppError::bad_request("Valid invitationId is required"))?;
        let inv = inv_col
            .find_one(doc! { "_id": inv_id, "workspaceId": ws_oid })
            .await?
            .ok_or_else(|| AppError::not_found("Invitation not found"))?;
        if inv.get_bool("isRevoked").unwrap_or(false) {
            return Err(AppError::bad_request("This invitation has been revoked"));
        }
        let target_email = inv
            .get_str("email")
            .ok()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::bad_request(
                    "Cannot resend email for a general invitation link without a recipient email",
                )
            })?;

        let token = generate_random_hex(32);
        let token_hash = hash_sha256_hex(&token);
        let new_expires =
            BsonDateTime::from_millis((Utc::now() + Duration::days(7)).timestamp_millis());
        inv_col
            .update_one(
                doc! { "_id": inv_id },
                doc! { "$set": { "tokenHash": token_hash, "expiresAt": new_expires, "updatedAt": now_bson() } },
            )
            .await?;

        let role_display = inv
            .get_str("customRoleName")
            .ok()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| inv.get_str("role").unwrap_or("member").to_uppercase());

        let email_sent = send_invite_email(
            &state,
            ws_name,
            &auth_user.name,
            target_email,
            &token,
            &role_display,
            7,
            true,
        )
        .await;

        return Ok(Json(json!({
            "success": true,
            "token": token,
            "emailSent": email_sent,
        }))
        .into_response());
    }

    let token = generate_random_hex(32);
    let token_hash = hash_sha256_hex(&token);
    let days = body.expires_in_days.unwrap_or(7).clamp(1, 90);
    let expires_at =
        BsonDateTime::from_millis((Utc::now() + Duration::days(days)).timestamp_millis());
    let max_uses = body.max_uses.unwrap_or(1).max(1);
    let normalized_email = body
        .email
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let mut assigned_role = match body.role.as_deref() {
        Some("admin") => "admin".to_string(),
        Some("viewer") => "viewer".to_string(),
        _ => "member".to_string(),
    };
    let mut custom_role_oid = body.custom_role_id.as_deref().and_then(parse_oid);
    let mut custom_role_name = body.custom_role_name.clone();
    let mut assigned_perms = body
        .permissions
        .as_ref()
        .map(json_to_bson)
        .unwrap_or(Bson::Null);

    if let Some(cr_oid) = custom_role_oid {
        if let Some(role_doc) = state
            .db
            .col("workspaceroles")
            .find_one(doc! { "_id": cr_oid, "workspaceId": ws_oid })
            .await?
        {
            assigned_role = role_doc.get_str("baseRole").unwrap_or("member").to_string();
            custom_role_oid = Some(cr_oid);
            custom_role_name = role_doc.get_str("name").ok().map(|s| s.to_string());
            if let Some(p) = role_doc.get("permissions") {
                assigned_perms = p.clone();
            }
        }
    }

    let now = now_bson();
    let inv_oid = ObjectId::new();
    let mut inv_doc = doc! {
        "_id": inv_oid,
        "workspaceId": ws_oid,
        "tokenHash": token_hash,
        "role": &assigned_role,
        "customRoleId": custom_role_oid.map(Bson::ObjectId).unwrap_or(Bson::Null),
        "customRoleName": custom_role_name.as_deref().map(str::to_string).map(Bson::String).unwrap_or(Bson::Null),
        "permissions": assigned_perms,
        "expiresAt": expires_at,
        "createdBy": user_oid,
        "maxUses": max_uses,
        "uses": 0_i32,
        "isRevoked": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(ref em) = normalized_email {
        inv_doc.insert("email", em);
    }

    inv_col.insert_one(inv_doc).await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "INVITE_CREATE",
        "WorkspaceInvitation",
        Some(inv_oid),
        doc! {
            "role": &assigned_role,
            "email": normalized_email.as_deref().map(str::to_string).map(Bson::String).unwrap_or(Bson::Null),
            "expiresAt": expires_at,
            "maxUses": max_uses,
        },
    )
    .await;

    let mut email_sent = false;
    if let Some(ref em) = normalized_email {
        let role_display = custom_role_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| assigned_role.to_uppercase());
        email_sent = send_invite_email(
            &state,
            ws_name,
            &auth_user.name,
            em,
            &token,
            &role_display,
            days,
            false,
        )
        .await;
    }

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "token": token,
            "invitationId": inv_oid.to_hex(),
            "emailSent": email_sent,
        })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvitationIdQuery {
    invitation_id: Option<String>,
}

async fn revoke_invitation_handler(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<InvitationIdQuery>,
    body: Option<Json<InvitationIdQuery>>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let _access =
        verify_workspace_access(&state.db, &auth_user.id, &id, Role::Admin, None).await?;

    let inv_id_str = query
        .invitation_id
        .or_else(|| body.and_then(|b| b.0.invitation_id))
        .ok_or_else(|| AppError::bad_request("invitationId is required"))?;
    let inv_oid =
        parse_oid(&inv_id_str).ok_or_else(|| AppError::bad_request("Invalid invitationId"))?;

    let inv_col = state.db.col("workspaceinvitations");
    let invite = inv_col
        .find_one(doc! { "_id": inv_oid, "workspaceId": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Invitation not found"))?;

    let now = now_bson();
    inv_col
        .update_one(
            doc! { "_id": inv_oid },
            doc! { "$set": { "isRevoked": true, "revokedAt": now, "revokedBy": user_oid, "updatedAt": now } },
        )
        .await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "INVITE_REVOKE",
        "WorkspaceInvitation",
        Some(inv_oid),
        doc! {
            "role": invite.get_str("role").unwrap_or("member"),
            "email": invite.get("email").cloned().unwrap_or(Bson::Null),
        },
    )
    .await;

    Ok(Json(json!({ "success": true })))
}

async fn get_invitation_details(
    State(state): State<AppState>,
    OptionalAuthUser(opt_user): OptionalAuthUser,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Ok(Json(json!({ "valid": false, "reason": "NOT_FOUND" })));
    }

    let token_hash = hash_sha256_hex(trimmed);
    let Some(invitation) = state
        .db
        .col("workspaceinvitations")
        .find_one(doc! { "tokenHash": token_hash })
        .await?
    else {
        return Ok(Json(json!({ "valid": false, "reason": "NOT_FOUND" })));
    };

    let Ok(ws_oid) = invitation.get_object_id("workspaceId") else {
        return Ok(Json(json!({ "valid": false, "reason": "NOT_FOUND" })));
    };

    let Some(ws) = state
        .db
        .col("workspaces")
        .find_one(doc! { "_id": ws_oid })
        .await?
    else {
        return Ok(Json(json!({ "valid": false, "reason": "NOT_FOUND" })));
    };

    if ws.get_bool("isArchived").unwrap_or(false) {
        return Ok(Json(json!({ "valid": false, "reason": "NOT_FOUND" })));
    }

    let ws_stub = json!({
        "id": ws_oid.to_hex(),
        "name": ws.get_str("name").unwrap_or("Workspace"),
        "type": ws.get_str("type").unwrap_or("team"),
        "memberCount": 0,
    });

    if invitation.get_bool("isRevoked").unwrap_or(false) {
        return Ok(Json(json!({
            "valid": false,
            "reason": "REVOKED",
            "workspace": ws_stub,
        })));
    }

    let now_ms = Utc::now().timestamp_millis();
    if let Some(exp_ms) = bson_to_millis(invitation.get("expiresAt")) {
        if exp_ms < now_ms {
            return Ok(Json(json!({
                "valid": false,
                "reason": "EXPIRED",
                "workspace": ws_stub,
            })));
        }
    }

    let uses = invitation.get_i32("uses").unwrap_or(0);
    if let Ok(max_uses) = invitation.get_i32("maxUses") {
        if max_uses > 0 && uses >= max_uses {
            return Ok(Json(json!({
                "valid": false,
                "reason": "MAX_USES_REACHED",
                "workspace": ws_stub,
            })));
        }
    }

    let member_count = state
        .db
        .col("workspacememberships")
        .count_documents(doc! { "workspaceId": ws_oid })
        .await?;

    let inviter_doc = match invitation.get_object_id("createdBy") {
        Ok(cid) => state
            .db
            .col("users")
            .find_one(doc! { "_id": cid })
            .projection(doc! { "name": 1, "email": 1 })
            .await?,
        Err(_) => None,
    };

    let mut is_member = false;
    let mut current_role: Option<String> = None;
    if let Some(ref u) = opt_user {
        if let Some(u_oid) = parse_oid(&u.id) {
            if let Some(mem) = state
                .db
                .col("workspacememberships")
                .find_one(doc! { "workspaceId": ws_oid, "userId": u_oid })
                .await?
            {
                if mem.get_str("status").unwrap_or("active") != "suspended" {
                    is_member = true;
                    current_role = mem.get_str("role").ok().map(|s| s.to_string());
                }
            }
        }
    }

    let intended_email = invitation.get_str("email").ok().map(|s| s.to_string());
    let email_mismatch = match (&intended_email, &opt_user) {
        (Some(inv_em), Some(u)) => inv_em.to_lowercase() != u.email.to_lowercase(),
        _ => false,
    };

    let expires_iso = bson_to_millis(invitation.get("expiresAt"))
        .map(millis_to_iso)
        .unwrap_or_else(|| millis_to_iso(now_ms));

    Ok(Json(json!({
        "valid": true,
        "invitation": {
            "role": invitation.get_str("role").unwrap_or("member"),
            "expiresAt": expires_iso,
            "intendedEmail": intended_email,
            "email": intended_email,
            "permissions": invitation.get("permissions").map(bson_to_json).unwrap_or(Value::Null),
        },
        "workspace": {
            "id": ws_oid.to_hex(),
            "name": ws.get_str("name").unwrap_or("Workspace"),
            "type": ws.get_str("type").unwrap_or("team"),
            "description": ws.get_str("description").ok(),
            "memberCount": member_count,
        },
        "inviter": {
            "name": inviter_doc.as_ref().and_then(|d| d.get_str("name").ok()).unwrap_or("A team member"),
            "email": inviter_doc.as_ref().and_then(|d| d.get_str("email").ok()),
        },
        "userState": {
            "isLoggedIn": opt_user.is_some(),
            "user": opt_user.as_ref().map(|u| json!({ "name": u.name, "email": u.email })),
            "isMember": is_member,
            "currentRole": current_role,
            "emailMismatch": email_mismatch,
            "intendedEmail": intended_email,
        }
    })))
}

#[derive(Deserialize)]
struct RespondInvitationPayload {
    action: Option<String>,
}

async fn respond_to_invitation(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(token): Path<String>,
    body: Option<Json<RespondInvitationPayload>>,
) -> AppResult<Response> {
    let action = body
        .and_then(|b| b.0.action)
        .unwrap_or_else(|| "accept".to_string())
        .trim()
        .to_lowercase();

    let token_hash = hash_sha256_hex(token.trim());
    let inv_col = state.db.col("workspaceinvitations");
    let invitation = inv_col
        .find_one(doc! { "tokenHash": token_hash })
        .await?
        .ok_or_else(|| AppError::bad_request("Invalid or expired invitation."))?;

    let inv_oid = invitation
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid invitation ID"))?;
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let user_email = auth_user.email.trim().to_lowercase();

    if let Ok(inv_email) = invitation.get_str("email") {
        if !inv_email.is_empty() && inv_email.to_lowercase() != user_email {
            return Err(AppError::forbidden(format!(
                "This invitation was sent specifically to {inv_email}. You are currently signed in as {user_email}."
            )));
        }
    }

    if action == "decline" {
        let now = now_bson();
        let mut set_doc = doc! {
            "declinedAt": now,
            "declinedBy": user_oid,
            "updatedAt": now,
        };
        if invitation.get_str("email").map(|s| !s.is_empty()).unwrap_or(false) {
            set_doc.insert("isRevoked", true);
            set_doc.insert("revokedAt", now);
            set_doc.insert("revokedBy", user_oid);
        }
        inv_col
            .update_one(doc! { "_id": inv_oid }, doc! { "$set": set_doc })
            .await?;
        return Ok(Json(json!({ "success": true, "declined": true })).into_response());
    }

    if invitation.get_bool("isRevoked").unwrap_or(false) {
        return Err(AppError::bad_request(
            "This invitation has been revoked by the workspace owner.",
        ));
    }

    let uses = invitation.get_i32("uses").unwrap_or(0);
    if let Ok(max_uses) = invitation.get_i32("maxUses") {
        if max_uses > 0 && uses >= max_uses {
            return Err(AppError::bad_request("Invitation usage limit reached."));
        }
    }

    let now_ms = Utc::now().timestamp_millis();
    if let Some(exp_ms) = bson_to_millis(invitation.get("expiresAt")) {
        if exp_ms < now_ms {
            return Err(AppError::bad_request("Invitation has expired."));
        }
    }

    let ws_oid = invitation
        .get_object_id("workspaceId")
        .map_err(|_| AppError::internal("Invalid workspace ID"))?;
    let workspace = state
        .db
        .col("workspaces")
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::bad_request("This workspace is no longer active."))?;
    if workspace.get_bool("isArchived").unwrap_or(false) {
        return Err(AppError::bad_request("This workspace is no longer active."));
    }

    let ws_id_hex = ws_oid.to_hex();
    let mem_col = state.db.col("workspacememberships");
    let now = now_bson();

    if let Some(existing) = mem_col
        .find_one(doc! { "workspaceId": ws_oid, "userId": user_oid })
        .await?
    {
        if existing.get_str("status").unwrap_or("active") == "suspended" {
            let existing_oid = existing
                .get_object_id("_id")
                .map_err(|_| AppError::internal("Invalid membership ID"))?;
            mem_col
                .update_one(
                    doc! { "_id": existing_oid },
                    doc! {
                        "$set": {
                            "status": "active",
                            "role": invitation.get_str("role").unwrap_or("member"),
                            "customRoleId": invitation.get("customRoleId").cloned().unwrap_or(Bson::Null),
                            "customRoleName": invitation.get("customRoleName").cloned().unwrap_or(Bson::Null),
                            "permissions": invitation.get("permissions").cloned().unwrap_or(Bson::Null),
                            "updatedAt": now,
                        }
                    },
                )
                .await?;
        }
        return Ok(json_with_ws_cookie(
            StatusCode::OK,
            Some(&ws_id_hex),
            json!({
                "success": true,
                "workspaceId": ws_id_hex,
                "message": "You are already a member of this workspace.",
            }),
        ));
    }

    let current_members = mem_col
        .count_documents(doc! { "workspaceId": ws_oid, "status": "active" })
        .await?;
    let sub_doc = workspace.get_document("subscription").ok();
    let plan = sub_doc
        .and_then(|s| s.get_str("plan").ok())
        .unwrap_or("free");
    let custom_max_members = sub_doc
        .and_then(|s| s.get_document("limits").ok())
        .and_then(|l| l.get_i32("maxMembers").ok().map(|v| v as u64));
    let plan_limit: u64 = custom_max_members.unwrap_or(match plan {
        "pro" => 10,
        "enterprise" => 99999,
        _ => 5,
    });

    if current_members >= plan_limit {
        return Err(AppError::forbidden(
            "Workspace member limit reached for current plan.",
        ));
    }

    let inv_role = invitation.get_str("role").unwrap_or("member");
    mem_col
        .insert_one(doc! {
            "_id": ObjectId::new(),
            "workspaceId": ws_oid,
            "userId": user_oid,
            "role": inv_role,
            "customRoleId": invitation.get("customRoleId").cloned().unwrap_or(Bson::Null),
            "customRoleName": invitation.get("customRoleName").cloned().unwrap_or(Bson::Null),
            "permissions": invitation.get("permissions").cloned().unwrap_or(Bson::Null),
            "status": "active",
            "joinedAt": now,
            "createdAt": now,
            "updatedAt": now,
        })
        .await?;

    inv_col
        .update_one(
            doc! { "_id": inv_oid },
            doc! {
                "$inc": { "uses": 1_i32 },
                "$set": { "acceptedAt": now, "acceptedBy": user_oid, "updatedAt": now }
            },
        )
        .await?;

    write_audit_log(
        &state.db,
        user_oid,
        ws_oid,
        "INVITE_ACCEPT",
        "WorkspaceMembership",
        None,
        doc! { "role": inv_role, "acceptedByEmail": &user_email },
    )
    .await;

    if let Ok(owner_oid) = workspace.get_object_id("ownerId") {
        let ws_name = workspace.get_str("name").unwrap_or("Workspace");
        let who = if auth_user.name.is_empty() {
            &auth_user.email
        } else {
            &auth_user.name
        };
        let _ = state
            .db
            .col("notifications")
            .insert_one(doc! {
                "_id": ObjectId::new(),
                "userId": owner_oid,
                "type": "WORKSPACE_INVITE",
                "title": "New Workspace Member",
                "body": format!("{who} has joined your workspace: {ws_name}"),
                "entityType": "SYSTEM",
                "isRead": false,
                "createdAt": now,
                "updatedAt": now,
            })
            .await;
    }

    Ok(json_with_ws_cookie(
        StatusCode::OK,
        Some(&ws_id_hex),
        json!({
            "success": true,
            "workspaceId": ws_id_hex,
        }),
    ))
}

#[derive(Deserialize)]
struct AuditLogsQuery {
    limit: Option<i64>,
}

async fn get_audit_logs(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<AuditLogsQuery>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let _access = verify_workspace_access(
        &state.db,
        &auth_user.id,
        &id,
        Role::Member,
        Some(("auditLogs", "view")),
    )
    .await?;

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let logs: Vec<Document> = state
        .db
        .col("auditlogs")
        .find(doc! { "workspaceId": ws_oid })
        .sort(doc! { "createdAt": -1 })
        .limit(limit)
        .await?
        .try_collect()
        .await?;

    let user_oids: Vec<ObjectId> = logs
        .iter()
        .filter_map(|l| l.get_object_id("userId").ok())
        .collect();
    let users: Vec<Document> = if user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": &user_oids } })
            .projection(doc! { "name": 1, "email": 1, "image": 1, "avatarUrl": 1, "avatarPublicId": 1 })
            .await?
            .try_collect()
            .await?
    };
    let user_map: HashMap<String, Document> = users
        .into_iter()
        .filter_map(|u| get_id_string(&u, "_id").map(|uid| (uid, u)))
        .collect();

    let formatted: Vec<Value> = logs
        .iter()
        .map(|log| {
            let uid = get_id_string(log, "userId").unwrap_or_default();
            let u = user_map.get(&uid);
            let resolved_avatar = resolve_member_avatar(u).unwrap_or_default();
            let created_iso = bson_to_millis(log.get("createdAt"))
                .map(millis_to_iso)
                .unwrap_or_else(|| millis_to_iso(Utc::now().timestamp_millis()));

            json!({
                "_id": get_id_string(log, "_id").unwrap_or_default(),
                "action": log.get_str("action").unwrap_or(""),
                "entityType": log.get_str("entityType").unwrap_or(""),
                "details": log.get("details").map(bson_to_json).unwrap_or_else(|| json!({})),
                "createdAt": created_iso,
                "user": {
                    "_id": uid,
                    "name": u.and_then(|d| d.get_str("name").ok()).unwrap_or("System"),
                    "email": u.and_then(|d| d.get_str("email").ok()).unwrap_or(""),
                    "image": resolved_avatar,
                    "avatarUrl": u.and_then(|d| d.get_str("avatarUrl").ok()),
                    "avatarPublicId": u.and_then(|d| d.get_str("avatarPublicId").ok()),
                }
            })
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "logs": formatted,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyticsQuery {
    time_range: Option<String>,
    user_id: Option<String>,
}

fn end_of_day_millis(ms: i64) -> i64 {
    let dt = DateTime::<Utc>::from_timestamp_millis(ms).unwrap_or_else(Utc::now);
    let eod = Utc
        .with_ymd_and_hms(dt.year(), dt.month(), dt.day(), 23, 59, 59)
        .single()
        .unwrap_or(dt);
    eod.timestamp_millis() + 999
}

use chrono::Datelike;

async fn get_workspace_analytics(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Query(query): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let ws_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let required_role = if query.user_id.is_some() {
        Role::Viewer
    } else {
        Role::Admin
    };
    let access =
        verify_workspace_access(&state.db, &auth_user.id, &id, required_role, None).await?;

    let mut date_filter = doc! {
        "workspaceId": ws_oid,
        "isDeleted": { "$ne": true },
    };
    let time_range = query.time_range.as_deref().unwrap_or("all");
    let now_ms = Utc::now().timestamp_millis();
    if time_range == "7d" {
        let cutoff = BsonDateTime::from_millis((Utc::now() - Duration::days(7)).timestamp_millis());
        date_filter.insert("createdAt", doc! { "$gte": cutoff });
    } else if time_range == "30d" {
        let cutoff = BsonDateTime::from_millis((Utc::now() - Duration::days(30)).timestamp_millis());
        date_filter.insert("createdAt", doc! { "$gte": cutoff });
    }

    let raw_members: Vec<Document> = state
        .db
        .col("workspacememberships")
        .find(doc! { "workspaceId": ws_oid, "status": "active" })
        .await?
        .try_collect()
        .await?;

    let tasks: Vec<Document> = state
        .db
        .col("tasks")
        .find(date_filter)
        .projection(doc! {
            "title": 1,
            "slug": 1,
            "status": 1,
            "priority": 1,
            "dueDate": 1,
            "completedAt": 1,
            "createdAt": 1,
            "updatedAt": 1,
            "assigneeId": 1,
        })
        .sort(doc! { "createdAt": -1 })
        .await?
        .try_collect()
        .await?;

    let member_user_oids: Vec<ObjectId> = raw_members
        .iter()
        .filter_map(|m| m.get_object_id("userId").ok())
        .collect();
    let users: Vec<Document> = if member_user_oids.is_empty() {
        Vec::new()
    } else {
        state
            .db
            .col("users")
            .find(doc! { "_id": { "$in": &member_user_oids } })
            .projection(doc! { "name": 1, "email": 1, "image": 1, "avatarUrl": 1, "avatarPublicId": 1 })
            .await?
            .try_collect()
            .await?
    };
    let user_map: HashMap<String, Document> = users
        .into_iter()
        .filter_map(|u| get_id_string(&u, "_id").map(|uid| (uid, u)))
        .collect();

    let is_done = |s: &str| s == "Completed" || s == "Done";
    let is_cancelled = |s: &str| s == "Cancelled";

    let eval_perf = |t: &Document| -> &'static str {
        let status = t.get_str("status").unwrap_or("Pending");
        if is_cancelled(status) {
            return "cancelled";
        }
        let due_ms = bson_to_millis(t.get("dueDate"));
        if is_done(status) {
            let Some(due) = due_ms else {
                return "on_time";
            };
            let finish = bson_to_millis(t.get("completedAt"))
                .or_else(|| bson_to_millis(t.get("updatedAt")))
                .unwrap_or(0);
            return if finish <= end_of_day_millis(due) {
                "on_time"
            } else {
                "late"
            };
        }
        if let Some(due) = due_ms {
            if end_of_day_millis(due) < now_ms {
                return "overdue";
            }
        }
        "pending"
    };

    let mut total_on_time_all: i64 = 0;
    let mut total_late_all: i64 = 0;
    let mut total_overdue_all: i64 = 0;
    let mut total_completed_all: i64 = 0;
    let mut total_pending_all: i64 = 0;
    let mut total_cancelled_all: i64 = 0;

    let mut member_metrics: Vec<Value> = Vec::with_capacity(raw_members.len());

    for m in &raw_members {
        let uid = get_id_string(m, "userId").unwrap_or_default();
        let u_doc = user_map.get(&uid);
        let resolved_avatar = resolve_member_avatar(u_doc);

        let assigned: Vec<&Document> = tasks
            .iter()
            .filter(|t| get_id_string(t, "assigneeId").as_deref() == Some(uid.as_str()))
            .collect();

        let mut on_time: i64 = 0;
        let mut late: i64 = 0;
        let mut overdue: i64 = 0;
        let mut completed: i64 = 0;
        let mut pending: i64 = 0;
        let mut cancelled: i64 = 0;
        let mut total_hours = 0.0_f64;
        let mut hours_count: i64 = 0;
        let mut details: Vec<Value> = Vec::with_capacity(assigned.len());

        for t in &assigned {
            let status = t.get_str("status").unwrap_or("Pending");
            let perf = eval_perf(t);
            match perf {
                "on_time" => on_time += 1,
                "late" => late += 1,
                "overdue" => overdue += 1,
                "cancelled" => cancelled += 1,
                _ => {}
            }
            if is_done(status) {
                completed += 1;
                if let (Some(created_ms), Some(fin_ms)) = (
                    bson_to_millis(t.get("createdAt")),
                    bson_to_millis(t.get("completedAt")).or_else(|| bson_to_millis(t.get("updatedAt"))),
                ) {
                    let diff_h = ((fin_ms - created_ms) as f64 / 3_600_000.0).max(0.0);
                    total_hours += diff_h;
                    hours_count += 1;
                }
            } else if !is_cancelled(status) {
                pending += 1;
            }

            details.push(json!({
                "_id": get_id_string(t, "_id").unwrap_or_default(),
                "title": t.get_str("title").unwrap_or(""),
                "slug": t.get_str("slug").unwrap_or(""),
                "status": status,
                "priority": t.get_str("priority").unwrap_or("Medium"),
                "dueDate": bson_to_millis(t.get("dueDate")).map(millis_to_iso),
                "completedAt": bson_to_millis(t.get("completedAt")).map(millis_to_iso),
                "performanceStatus": perf,
            }));
        }

        total_on_time_all += on_time;
        total_late_all += late;
        total_overdue_all += overdue;
        total_completed_all += completed;
        total_pending_all += pending;
        total_cancelled_all += cancelled;

        let evaluated = on_time + late;
        let on_time_rate: Option<i64> = if evaluated > 0 {
            Some(((on_time as f64 / evaluated as f64) * 100.0).round() as i64)
        } else if completed > 0 {
            Some(100)
        } else {
            None
        };

        let completion_rate = if assigned.is_empty() {
            0
        } else {
            ((completed as f64 / assigned.len() as f64) * 100.0).round() as i64
        };

        let avg_hours = if hours_count > 0 {
            Some(((total_hours / hours_count as f64) * 10.0).round() / 10.0)
        } else {
            None
        };

        let productivity_status = if assigned.is_empty() {
            "No Tasks"
        } else if overdue >= 2 || on_time_rate.map(|r| r < 60).unwrap_or(false) {
            "Needs Attention"
        } else if on_time_rate.map(|r| r >= 85).unwrap_or(false) && overdue == 0 && completed >= 2
        {
            "Top Performer"
        } else {
            "On Track"
        };

        member_metrics.push(json!({
            "userId": uid,
            "name": u_doc.and_then(|d| d.get_str("name").ok()).unwrap_or("Team Member"),
            "email": u_doc.and_then(|d| d.get_str("email").ok()).unwrap_or(""),
            "avatarUrl": resolved_avatar,
            "role": m.get_str("role").unwrap_or("member"),
            "customRoleName": m.get_str("customRoleName").ok(),
            "assignedCount": assigned.len(),
            "completedCount": completed,
            "pendingCount": pending,
            "cancelledCount": cancelled,
            "completionRate": completion_rate,
            "onTimeCompletedCount": on_time,
            "lateCompletedCount": late,
            "currentlyOverdueCount": overdue,
            "onTimeRate": on_time_rate,
            "avgCompletionHours": avg_hours,
            "productivityStatus": productivity_status,
            "tasks": details,
        }));
    }

    for t in &tasks {
        if get_id_string(t, "assigneeId").is_none() {
            let status = t.get_str("status").unwrap_or("Pending");
            if eval_perf(t) == "overdue" {
                total_overdue_all += 1;
            }
            if is_done(status) {
                total_completed_all += 1;
            } else if !is_cancelled(status) {
                total_pending_all += 1;
            }
        }
    }

    member_metrics.sort_by(|a, b| {
        let ca = a.get("completedCount").and_then(|v| v.as_i64()).unwrap_or(0);
        let cb = b.get("completedCount").and_then(|v| v.as_i64()).unwrap_or(0);
        cb.cmp(&ca).then_with(|| {
            let oa = a.get("onTimeRate").and_then(|v| v.as_i64()).unwrap_or(0);
            let ob = b.get("onTimeRate").and_then(|v| v.as_i64()).unwrap_or(0);
            ob.cmp(&oa)
        })
    });

    if let Some(ref target_uid) = query.user_id {
        let matched = member_metrics
            .into_iter()
            .find(|m| m.get("userId").and_then(|v| v.as_str()) == Some(target_uid.as_str()))
            .ok_or_else(|| AppError::not_found("Member not found in this workspace"))?;

        let target_mem = raw_members
            .iter()
            .find(|m| get_id_string(m, "userId").as_deref() == Some(target_uid.as_str()));

        let eff_role_str = target_mem
            .and_then(|m| m.get_str("role").ok())
            .unwrap_or("member");
        let eff_role = Role::from_str_lossy(eff_role_str);
        let custom_role_name = target_mem.and_then(|m| m.get_str("customRoleName").ok());
        let perms = target_mem
            .and_then(|m| m.get_document("permissions").ok())
            .map(doc_to_json)
            .unwrap_or_else(|| doc_to_json(&get_default_permissions(eff_role)));

        let perm_source = if let Some(crn) = custom_role_name {
            format!("Custom Role ({crn})")
        } else if target_mem
            .and_then(|m| m.get_document("permissions").ok())
            .map(|d| !d.is_empty())
            .unwrap_or(false)
        {
            "Individual Overrides".to_string()
        } else {
            format!("Default {} Policy", eff_role_str.to_uppercase())
        };

        let joined_at = target_mem
            .and_then(|m| bson_to_millis(m.get("createdAt")))
            .map(millis_to_iso)
            .unwrap_or_else(|| millis_to_iso(now_ms));

        return Ok(Json(json!({
            "success": true,
            "data": {
                "member": matched,
                "joinedAt": joined_at,
                "status": target_mem.and_then(|m| m.get_str("status").ok()).unwrap_or("active"),
                "workspaceName": access.workspace.get_str("name").unwrap_or("Workspace"),
                "permissions": perms,
                "permissionSource": perm_source,
            }
        })));
    }

    let evaluated_all = total_on_time_all + total_late_all;
    let overall_on_time_rate = if evaluated_all > 0 {
        ((total_on_time_all as f64 / evaluated_all as f64) * 100.0).round() as i64
    } else if total_completed_all > 0 {
        100
    } else {
        0
    };
    let overall_completion_rate = if tasks.is_empty() {
        0
    } else {
        ((total_completed_all as f64 / tasks.len() as f64) * 100.0).round() as i64
    };

    let top_performer_name = member_metrics
        .iter()
        .find(|m| {
            m.get("productivityStatus").and_then(|v| v.as_str()) == Some("Top Performer")
                && m.get("completedCount").and_then(|v| v.as_i64()).unwrap_or(0) >= 2
        })
        .or_else(|| {
            member_metrics.first().filter(|m| {
                m.get("completedCount")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
                    > 0
            })
        })
        .and_then(|m| m.get("name").and_then(|v| v.as_str()))
        .map(|s| s.to_string());

    Ok(Json(json!({
        "success": true,
        "data": {
            "totalTasks": tasks.len(),
            "totalCompleted": total_completed_all,
            "totalPending": total_pending_all,
            "totalCancelled": total_cancelled_all,
            "overallCompletionRate": overall_completion_rate,
            "totalOnTime": total_on_time_all,
            "totalLate": total_late_all,
            "overallOnTimeRate": overall_on_time_rate,
            "totalCurrentlyOverdue": total_overdue_all,
            "activeMembersCount": raw_members.len(),
            "topPerformerName": top_performer_name,
            "members": member_metrics,
        }
    })))
}

async fn migrate_workspaces(
    State(state): State<AppState>,
    OptionalAuthUser(opt_user): OptionalAuthUser,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let cron_ok = verify_cron_header(&headers, &state.config.cron_secret).is_ok();
    let is_global_admin = cron_ok
        || opt_user
            .as_ref()
            .map(|u| u.is_platform_admin)
            .unwrap_or(false);

    if !cron_ok && opt_user.is_none() {
        return Err(AppError::unauthorized("Unauthorized"));
    }

    let mut results: Vec<String> = Vec::new();
    let mut created_workspaces: usize = 0;

    if is_global_admin {
        let users: Vec<Document> = state
            .db
            .col("users")
            .find(doc! {})
            .projection(doc! { "_id": 1 })
            .await?
            .try_collect()
            .await?;

        for u in &users {
            if let Some(uid) = get_id_string(u, "_id") {
                let Ok(u_oid) = u.get_object_id("_id") else {
                    continue;
                };
                let had_ws = state
                    .db
                    .col("workspaces")
                    .find_one(doc! { "ownerId": u_oid, "type": "personal" })
                    .await?
                    .is_some();
                let _ = ensure_personal_workspace(&state.db, &uid).await?;
                if !had_ws {
                    created_workspaces += 1;
                }
            }
        }
    } else if let Some(ref auth_user) = opt_user {
        let u_oid = parse_oid(&auth_user.id)
            .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
        let had_ws = state
            .db
            .col("workspaces")
            .find_one(doc! { "ownerId": u_oid, "type": "personal" })
            .await?
            .is_some();
        let _ = ensure_personal_workspace(&state.db, &auth_user.id).await?;
        if !had_ws {
            created_workspaces += 1;
        }
    }

    results.push(format!("Created {created_workspaces} personal workspaces."));

    let models = [
        ("Task", "tasks"),
        ("NoteGroup", "notegroups"),
        ("Note", "notes"),
        ("Idea", "ideas"),
        ("Routine", "routines"),
        ("CustomSection", "customsections"),
        ("CustomRecord", "customrecords"),
        ("TaskHistory", "taskhistories"),
        ("RoutineHistory", "routinehistories"),
    ];

    let mut ws_cache: HashMap<String, ObjectId> = HashMap::new();

    for (label, col_name) in models {
        let col = state.db.col(col_name);
        let mut filter = doc! {
            "$or": [
                { "workspaceId": { "$exists": false } },
                { "workspaceId": Bson::Null }
            ]
        };
        if !is_global_admin {
            if let Some(ref auth_user) = opt_user {
                if let Some(u_oid) = parse_oid(&auth_user.id) {
                    filter.insert("userId", u_oid);
                }
            }
        }

        let records: Vec<Document> = col
            .find(filter)
            .projection(doc! { "_id": 1, "userId": 1 })
            .await?
            .try_collect()
            .await?;

        let mut migrated_count: usize = 0;
        for rec in &records {
            let Some(uid) = get_id_string(rec, "userId") else {
                continue;
            };
            let ws_oid = if let Some(cached) = ws_cache.get(&uid) {
                *cached
            } else if let Some(u_oid) = parse_oid(&uid) {
                if let Some(ws) = state
                    .db
                    .col("workspaces")
                    .find_one(doc! { "ownerId": u_oid, "type": "personal" })
                    .await?
                {
                    let Ok(oid) = ws.get_object_id("_id") else {
                        continue;
                    };
                    ws_cache.insert(uid.clone(), oid);
                    oid
                } else {
                    continue;
                }
            } else {
                continue;
            };

            if let Ok(rec_oid) = rec.get_object_id("_id") {
                col.update_one(
                    doc! { "_id": rec_oid },
                    doc! { "$set": { "workspaceId": ws_oid } },
                )
                .await?;
                migrated_count += 1;
            }
        }
        results.push(format!("Migrated {migrated_count} {label} records."));
    }

    Ok(Json(json!({
        "success": true,
        "results": results,
    })))
}

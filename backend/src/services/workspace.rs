use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::{Deserialize, Serialize};

use crate::bson_helpers::{now_bson, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer = 1,
    Member = 2,
    Admin = 3,
    Owner = 4,
}

impl Role {
    pub fn from_str_lossy(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "owner" => Role::Owner,
            "admin" => Role::Admin,
            "member" => Role::Member,
            _ => Role::Viewer,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Owner => "owner",
            Role::Admin => "admin",
            Role::Member => "member",
            Role::Viewer => "viewer",
        }
    }
}

pub fn has_permission(user_role: Role, required_role: Role) -> bool {
    user_role >= required_role
}

pub fn get_default_permissions(role: Role) -> Document {
    match role {
        Role::Owner | Role::Admin => doc! {
            "tasks": { "view": true, "create": true, "edit": true, "delete": true, "assign": true },
            "projects": { "view": true, "create": true, "edit": true, "delete": true },
            "routines": { "view": true, "manage": true },
            "customSections": { "view": true, "manage": true },
            "files": { "view": true, "upload": true },
            "members": { "view": true, "manage": true },
            "finance": { "view": true, "manage": true },
            "settings": { "manage": role == Role::Owner },
            "auditLogs": { "view": true }
        },
        Role::Member => doc! {
            "tasks": { "view": true, "create": true, "edit": true, "delete": false, "assign": true },
            "projects": { "view": true, "create": true, "edit": true, "delete": false },
            "routines": { "view": true, "manage": true },
            "customSections": { "view": true, "manage": true },
            "files": { "view": true, "upload": true },
            "members": { "view": true, "manage": false },
            "finance": { "view": false, "manage": false },
            "settings": { "manage": false },
            "auditLogs": { "view": false }
        },
        Role::Viewer => doc! {
            "tasks": { "view": true, "create": false, "edit": false, "delete": false, "assign": false },
            "projects": { "view": true, "create": false, "edit": false, "delete": false },
            "routines": { "view": true, "manage": false },
            "customSections": { "view": true, "manage": false },
            "files": { "view": true, "upload": false },
            "members": { "view": true, "manage": false },
            "finance": { "view": false, "manage": false },
            "settings": { "manage": false },
            "auditLogs": { "view": false }
        },
    }
}

pub fn has_module_permission(membership: &Document, module: &str, action: &str) -> bool {
    let role_str = membership.get_str("role").unwrap_or("viewer");
    let role = Role::from_str_lossy(role_str);
    if role == Role::Owner {
        return true;
    }

    if let Ok(perms) = membership.get_document("permissions") {
        if let Ok(mod_perms) = perms.get_document(module) {
            if let Ok(flag) = mod_perms.get_bool(action) {
                return flag;
            }
        }
    }

    let defaults = get_default_permissions(role);
    defaults
        .get_document(module)
        .ok()
        .and_then(|d| d.get_bool(action).ok())
        .unwrap_or(false)
}

pub async fn ensure_personal_workspace(db: &Db, user_id: &str) -> AppResult<Document> {
    let user_oid = parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let workspaces = db.col("workspaces");
    let memberships = db.col("workspacememberships");

    let mut ws = workspaces
        .find_one(doc! { "ownerId": user_oid, "type": "personal" })
        .await?;

    if ws.is_none() {
        let now = now_bson();
        let new_ws = doc! {
            "_id": ObjectId::new(),
            "name": "Personal Workspace",
            "type": "personal",
            "ownerId": user_oid,
            "createdAt": now,
            "updatedAt": now,
        };
        let _ = workspaces.insert_one(new_ws.clone()).await;
        ws = workspaces
            .find_one(doc! { "ownerId": user_oid, "type": "personal" })
            .await?
            .or(Some(new_ws));
    }

    let ws_doc = ws.ok_or_else(|| AppError::internal("Failed to provision personal workspace"))?;
    let ws_id = ws_doc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid personal workspace ID"))?;

    let existing_mem = memberships
        .find_one(doc! { "workspaceId": ws_id, "userId": user_oid })
        .await?;

    if existing_mem.is_none() {
        let now = now_bson();
        let mem_doc = doc! {
            "_id": ObjectId::new(),
            "workspaceId": ws_id,
            "userId": user_oid,
            "role": "owner",
            "permissions": get_default_permissions(Role::Owner),
            "status": "active",
            "createdAt": now,
            "updatedAt": now,
        };
        let _ = memberships.insert_one(mem_doc).await;
    }

    Ok(ws_doc)
}

pub struct WorkspaceAccess {
    pub workspace: Document,
    pub membership: Document,
    pub role: Role,
}

pub async fn verify_workspace_access(
    db: &Db,
    user_id: &str,
    workspace_id: &str,
    required_role: Role,
    required_module: Option<(&str, &str)>,
) -> AppResult<WorkspaceAccess> {
    let ws_oid = parse_oid(workspace_id)
        .ok_or_else(|| AppError::bad_request("Invalid workspace ID"))?;
    let user_oid =
        parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;

    let membership = db
        .col("workspacememberships")
        .find_one(doc! { "workspaceId": ws_oid, "userId": user_oid })
        .await?
        .ok_or_else(|| AppError::forbidden("Not a member of this workspace"))?;

    if membership.get_str("status").unwrap_or("active") == "suspended" {
        return Err(AppError::forbidden("Workspace membership is suspended"));
    }

    let role = Role::from_str_lossy(membership.get_str("role").unwrap_or("viewer"));
    if !has_permission(role, required_role) {
        return Err(AppError::forbidden("Insufficient role permissions"));
    }

    if let Some((module, action)) = required_module {
        if !has_module_permission(&membership, module, action) {
            return Err(AppError::forbidden(format!(
                "Insufficient permissions: cannot {action} on {module}"
            )));
        }
    }

    let workspace = db
        .col("workspaces")
        .find_one(doc! { "_id": ws_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Workspace not found"))?;

    Ok(WorkspaceAccess {
        workspace,
        membership,
        role,
    })
}

pub async fn resolve_active_workspace(
    db: &Db,
    user_id: &str,
    requested_workspace_id: Option<&str>,
) -> AppResult<Document> {
    if let Some(ws_id) = requested_workspace_id.filter(|s| !s.trim().is_empty()) {
        if let Ok(access) = verify_workspace_access(db, user_id, ws_id, Role::Viewer, None).await {
            return Ok(access.workspace);
        }
    }
    ensure_personal_workspace(db, user_id).await
}

pub fn workspace_scope_filter(workspace_id: ObjectId, user_oid: ObjectId, is_personal: bool) -> Document {
    if is_personal {
        doc! {
            "$or": [
                { "workspaceId": workspace_id },
                { "workspaceId": { "$exists": false }, "userId": user_oid },
                { "workspaceId": Bson::Null, "userId": user_oid }
            ]
        }
    } else {
        doc! { "workspaceId": workspace_id }
    }
}


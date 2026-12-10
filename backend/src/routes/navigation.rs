use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, Document};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{doc_to_json, docs_to_json, now_bson, oid_or_str_doc, parse_oid};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::workspace::resolve_active_workspace;
use crate::state::AppState;

pub struct SystemModuleDef {
    pub id: &'static str,
    pub label: &'static str,
    pub route: &'static str,
    pub category: &'static str,
    pub default_enabled: bool,
    pub implemented: bool,
}

pub const SYSTEM_MODULES: &[SystemModuleDef] = &[
    SystemModuleDef {
        id: "dashboard",
        label: "Dashboard",
        route: "/dashboard",
        category: "System",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "today",
        label: "Today",
        route: "/dashboard/today",
        category: "System",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "tasks",
        label: "Tasks",
        route: "/dashboard/tasks",
        category: "Productivity",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "projects",
        label: "Projects",
        route: "/dashboard/projects",
        category: "Productivity",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "calendar",
        label: "Calendar",
        route: "/dashboard/calendar",
        category: "Productivity",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "routines",
        label: "Routines",
        route: "/dashboard/routines",
        category: "Productivity",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "habits",
        label: "Habits",
        route: "/dashboard/habits",
        category: "Productivity",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "goals",
        label: "Goals",
        route: "/dashboard/goals",
        category: "Productivity",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "ideas",
        label: "Ideas",
        route: "/dashboard/ideas",
        category: "Productivity",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "notes",
        label: "Notes",
        route: "/dashboard/notes",
        category: "Productivity",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "journal",
        label: "Journal",
        route: "/dashboard/journal",
        category: "Productivity",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "money",
        label: "Money",
        route: "/dashboard/money",
        category: "Money",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "investments",
        label: "Investments",
        route: "/dashboard/investments",
        category: "Money",
        default_enabled: false,
        implemented: false,
    },
    SystemModuleDef {
        id: "reports",
        label: "Reports",
        route: "/dashboard/reports",
        category: "Money",
        default_enabled: true,
        implemented: false,
    },
    SystemModuleDef {
        id: "documents",
        label: "Documents",
        route: "/dashboard/documents",
        category: "Personal",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "contacts",
        label: "Contacts",
        route: "/dashboard/contacts",
        category: "Personal",
        default_enabled: false,
        implemented: false,
    },
    SystemModuleDef {
        id: "vault",
        label: "Vault",
        route: "/dashboard/vault",
        category: "Personal",
        default_enabled: true,
        implemented: true,
    },
    SystemModuleDef {
        id: "messages",
        label: "Messages & Meet",
        route: "/dashboard/messages",
        category: "Productivity",
        default_enabled: true,
        implemented: true,
    },
];

pub fn find_system_module(id: &str) -> Option<&'static SystemModuleDef> {
    SYSTEM_MODULES.iter().find(|m| m.id == id)
}

pub fn is_module_enabled(
    module_id: &str,
    user_modules: &HashMap<String, bool>,
) -> (bool, bool) {
    if let Some(m) = find_system_module(module_id) {
        let enabled = user_modules
            .get(module_id)
            .copied()
            .unwrap_or(m.default_enabled);
        (enabled, m.implemented)
    } else {
        (user_modules.get(module_id).copied().unwrap_or(false), false)
    }
}

pub fn extract_user_modules_map(user_doc: &Document) -> HashMap<String, bool> {
    let mut map = HashMap::new();
    if let Ok(prefs) = user_doc.get_document("preferences") {
        if let Ok(mods) = prefs.get_document("modules") {
            for (k, v) in mods.iter() {
                if let Bson::Boolean(b) = v {
                    map.insert(k.clone(), *b);
                }
            }
        }
    }
    map
}

pub fn extract_active_ws_cookie(headers: &HeaderMap) -> Option<String> {
    let cookie_hdr = headers.get("cookie")?.to_str().ok()?;
    for part in cookie_hdr.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim() == "activeWorkspaceId" {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/navigation", get(get_navigation))
        .route("/api/nav-groups", get(list_nav_groups).post(create_or_batch_nav_groups))
        .route("/api/nav-groups/reorder", post(reorder_nav_groups))
        .route(
            "/api/nav-groups/{id}",
            patch(update_nav_group).delete(delete_nav_group),
        )
}

pub async fn resolve_navigation_for_user(
    db: &Db,
    user_id: &str,
    active_workspace_oid: ObjectId,
    user_modules_map: &HashMap<String, bool>,
) -> AppResult<Vec<Value>> {
    let groups_col = db.col("navigationgroups");
    let sections_col = db.col("customsections");

    let groups_fut = async {
        let cursor = groups_col
            .find(oid_or_str_doc("userId", user_id))
            .sort(doc! { "sortOrder": 1 })
            .await?;
        cursor.try_collect::<Vec<Document>>().await
    };

    let sections_fut = async {
        let cursor = sections_col
            .find(doc! {
                "workspaceId": active_workspace_oid,
                "isActive": true,
                "isDeleted": { "$ne": true },
            })
            .sort(doc! { "sortOrder": 1 })
            .await?;
        cursor.try_collect::<Vec<Document>>().await
    };

    let (groups_res, sections_res) = tokio::join!(groups_fut, sections_fut);
    let groups = groups_res?;
    let sections = sections_res?;

    if groups.is_empty() {
        let mut default_groups: Vec<(String, Vec<Value>)> = vec![
            ("System".to_string(), Vec::new()),
            ("Productivity".to_string(), Vec::new()),
            ("Money".to_string(), Vec::new()),
            ("Personal".to_string(), Vec::new()),
            ("My Sections".to_string(), Vec::new()),
        ];

        for m in SYSTEM_MODULES {
            if !m.implemented {
                continue;
            }
            let enabled = user_modules_map
                .get(m.id)
                .copied()
                .unwrap_or(m.default_enabled);
            if !enabled {
                continue;
            }
            if let Some((_, items)) = default_groups.iter_mut().find(|(name, _)| name == m.category)
            {
                items.push(json!({
                    "id": m.id,
                    "type": "module",
                    "label": m.label,
                    "href": m.route,
                    "isHidden": false,
                }));
            }
        }

        for sec in &sections {
            let group_name = sec
                .get_str("group")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("My Sections")
                .to_string();
            let slug = sec.get_str("slug").unwrap_or("");
            let sec_name = sec.get_str("name").unwrap_or(slug);
            if slug.is_empty() {
                continue;
            }
            let item = json!({
                "id": slug,
                "type": "custom",
                "label": sec_name,
                "href": format!("/dashboard/custom/{slug}"),
                "isHidden": false,
            });
            if let Some((_, items)) = default_groups.iter_mut().find(|(name, _)| name == &group_name) {
                items.push(item);
            } else {
                default_groups.push((group_name, vec![item]));
            }
        }

        let resolved: Vec<Value> = default_groups
            .into_iter()
            .filter(|(_, items)| !items.is_empty())
            .enumerate()
            .map(|(i, (name, items))| {
                json!({
                    "_id": format!("default-{i}"),
                    "name": name,
                    "isCollapsed": false,
                    "items": items,
                })
            })
            .collect();

        return Ok(resolved);
    }

    let mut assigned_module_ids: HashSet<String> = HashSet::new();
    let mut hydrated_groups: Vec<serde_json::Map<String, Value>> = Vec::with_capacity(groups.len());

    for g in &groups {
        let mut g_json = match doc_to_json(g) {
            Value::Object(m) => m,
            _ => continue,
        };

        let mut active_items: Vec<Value> = Vec::new();
        if let Ok(items_arr) = g.get_array("items") {
            for raw_item in items_arr {
                let Bson::Document(item_doc) = raw_item else {
                    continue;
                };
                let item_id = item_doc.get_str("id").unwrap_or("");
                let item_type = item_doc.get_str("type").unwrap_or("link");
                let mut item_json = match doc_to_json(item_doc) {
                    Value::Object(m) => m,
                    _ => continue,
                };

                if item_type == "module" {
                    let Some(m) = find_system_module(item_id) else {
                        continue;
                    };
                    if !m.implemented {
                        continue;
                    }
                    let enabled = user_modules_map
                        .get(m.id)
                        .copied()
                        .unwrap_or(m.default_enabled);
                    if !enabled {
                        continue;
                    }
                    assigned_module_ids.insert(m.id.to_string());
                    let has_label = item_json
                        .get("label")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.is_empty())
                        .unwrap_or(false);
                    if !has_label {
                        item_json.insert("label".to_string(), json!(m.label));
                    }
                    item_json.insert("href".to_string(), json!(m.route));
                    active_items.push(Value::Object(item_json));
                } else if item_type == "custom" {
                    let Some(sec) = sections
                        .iter()
                        .find(|s| s.get_str("slug").ok() == Some(item_id))
                    else {
                        continue;
                    };
                    let sec_slug = sec.get_str("slug").unwrap_or(item_id);
                    let sec_name = sec.get_str("name").unwrap_or(sec_slug);
                    let has_label = item_json
                        .get("label")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.is_empty())
                        .unwrap_or(false);
                    if !has_label {
                        item_json.insert("label".to_string(), json!(sec_name));
                    }
                    item_json.insert(
                        "href".to_string(),
                        json!(format!("/dashboard/custom/{sec_slug}")),
                    );
                    active_items.push(Value::Object(item_json));
                } else {
                    active_items.push(Value::Object(item_json));
                }
            }
        }

        g_json.insert("items".to_string(), Value::Array(active_items));
        hydrated_groups.push(g_json);
    }

    for m in SYSTEM_MODULES {
        if !m.implemented || assigned_module_ids.contains(m.id) {
            continue;
        }
        let enabled = user_modules_map
            .get(m.id)
            .copied()
            .unwrap_or(m.default_enabled);
        if !enabled {
            continue;
        }

        let target_idx = hydrated_groups
            .iter()
            .position(|g| g.get("name").and_then(|v| v.as_str()) == Some(m.category))
            .or_else(|| (!hydrated_groups.is_empty()).then_some(0));

        if let Some(idx) = target_idx {
            if let Some(Value::Array(items)) = hydrated_groups[idx].get_mut("items") {
                items.push(json!({
                    "id": m.id,
                    "type": "module",
                    "label": m.label,
                    "href": m.route,
                    "isHidden": false,
                }));
            }
            assigned_module_ids.insert(m.id.to_string());
        }
    }

    Ok(hydrated_groups.into_iter().map(Value::Object).collect())
}

async fn get_navigation(
    State(state): State<AppState>,
    auth_user: AuthUser,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::unauthorized("Unauthorized"))?;

    let user_doc = state
        .db
        .col("users")
        .find_one(doc! { "_id": user_oid })
        .projection(doc! { "preferences.modules": 1 })
        .await?
        .ok_or_else(|| AppError::not_found("User not found"))?;

    let user_modules_map = extract_user_modules_map(&user_doc);
    let requested_ws = auth_user
        .active_workspace_id
        .clone()
        .or_else(|| extract_active_ws_cookie(&headers));

    let active_ws =
        resolve_active_workspace(&state.db, &auth_user.id, requested_ws.as_deref()).await?;
    let active_ws_oid = active_ws
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid active workspace ID"))?;

    let groups = resolve_navigation_for_user(
        &state.db,
        &auth_user.id,
        active_ws_oid,
        &user_modules_map,
    )
    .await?;

    Ok(Json(json!({
        "success": true,
        "groups": groups,
    })))
}

async fn list_nav_groups(
    State(state): State<AppState>,
    auth_user: AuthUser,
) -> AppResult<Json<Value>> {
    let cursor = state
        .db
        .col("navigationgroups")
        .find(oid_or_str_doc("userId", &auth_user.id))
        .sort(doc! { "sortOrder": 1 })
        .await?;
    let groups: Vec<Document> = cursor.try_collect().await?;

    Ok(Json(json!({
        "success": true,
        "groups": docs_to_json(&groups),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NavGroupItemInput {
    id: String,
    #[serde(rename = "type")]
    item_type: Option<String>,
    label: String,
    icon: Option<String>,
    href: Option<String>,
    is_hidden: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NavGroupInput {
    name: String,
    icon: Option<String>,
    is_collapsed: Option<bool>,
    #[serde(default)]
    items: Vec<NavGroupItemInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NavGroupCreateOrBatchPayload {
    action: Option<String>,
    groups: Option<Vec<NavGroupInput>>,
    name: Option<String>,
    icon: Option<String>,
    is_collapsed: Option<bool>,
    items: Option<Vec<NavGroupItemInput>>,
}

fn build_nav_items_bson(items: &[NavGroupItemInput]) -> Vec<Bson> {
    items
        .iter()
        .enumerate()
        .map(|(idx, item)| {
            let item_type = match item.item_type.as_deref() {
                Some("module") | Some("custom") | Some("link") => {
                    item.item_type.as_deref().unwrap()
                }
                _ => "link",
            };
            let mut d = doc! {
                "id": item.id.trim(),
                "type": item_type,
                "label": item.label.trim(),
                "href": item.href.as_deref().unwrap_or("#"),
                "sortOrder": idx as i32,
                "isHidden": item.is_hidden.unwrap_or(false),
            };
            if let Some(ref ic) = item.icon {
                d.insert("icon", ic.trim());
            }
            Bson::Document(d)
        })
        .collect()
}

async fn apply_nav_groups_batch(
    db: &Db,
    user_id: &str,
    groups: Vec<NavGroupInput>,
) -> AppResult<Vec<Document>> {
    let user_oid =
        parse_oid(user_id).ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let col = db.col("navigationgroups");

    col.delete_many(oid_or_str_doc("userId", user_id)).await?;

    if groups.is_empty() {
        return Ok(Vec::new());
    }

    let now = now_bson();
    let docs: Vec<Document> = groups
        .iter()
        .enumerate()
        .map(|(i, g)| {
            let mut d = doc! {
                "_id": ObjectId::new(),
                "userId": user_oid,
                "name": g.name.trim(),
                "sortOrder": i as i32,
                "isCollapsed": g.is_collapsed.unwrap_or(false),
                "items": build_nav_items_bson(&g.items),
                "createdAt": now,
                "updatedAt": now,
            };
            if let Some(ref ic) = g.icon {
                d.insert("icon", ic.trim());
            }
            d
        })
        .collect();

    col.insert_many(docs.clone()).await?;
    Ok(docs)
}

async fn create_or_batch_nav_groups(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<NavGroupCreateOrBatchPayload>,
) -> AppResult<Response> {
    let col = state.db.col("navigationgroups");

    if body.action.as_deref() == Some("reset") {
        col.delete_many(oid_or_str_doc("userId", &auth_user.id))
            .await?;
        return Ok(Json(json!({ "success": true })).into_response());
    }

    if let Some(groups) = body.groups {
        let inserted = apply_nav_groups_batch(&state.db, &auth_user.id, groups).await?;
        return Ok(Json(json!({
            "success": true,
            "groups": docs_to_json(&inserted),
        }))
        .into_response());
    }

    let name = body
        .name
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Group name is required"))?;

    let user_oid = parse_oid(&auth_user.id)
        .ok_or_else(|| AppError::bad_request("Invalid user ID"))?;
    let count = col
        .count_documents(oid_or_str_doc("userId", &auth_user.id))
        .await?;
    let now = now_bson();

    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_oid,
        "name": name,
        "sortOrder": count as i32,
        "isCollapsed": body.is_collapsed.unwrap_or(false),
        "items": build_nav_items_bson(body.items.as_deref().unwrap_or(&[])),
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(ref ic) = body.icon {
        doc.insert("icon", ic.trim());
    }

    col.insert_one(doc.clone()).await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "group": doc_to_json(&doc),
        })),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNavGroupPayload {
    name: Option<String>,
    icon: Option<String>,
    sort_order: Option<i32>,
    is_collapsed: Option<bool>,
    items: Option<Vec<NavGroupItemInput>>,
}

async fn update_nav_group(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateNavGroupPayload>,
) -> AppResult<Json<Value>> {
    let group_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid group ID"))?;
    let mut filter = oid_or_str_doc("userId", &auth_user.id);
    filter.insert("_id", group_oid);

    let mut set_doc = Document::new();
    if let Some(ref name) = body.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(AppError::bad_request("Group name cannot be empty"));
        }
        set_doc.insert("name", trimmed);
    }
    if let Some(ref icon) = body.icon {
        set_doc.insert("icon", icon.trim());
    }
    if let Some(sort_order) = body.sort_order {
        set_doc.insert("sortOrder", sort_order);
    }
    if let Some(is_collapsed) = body.is_collapsed {
        set_doc.insert("isCollapsed", is_collapsed);
    }
    if let Some(ref items) = body.items {
        set_doc.insert("items", build_nav_items_bson(items));
    }

    if set_doc.is_empty() {
        return Err(AppError::bad_request("No fields provided to update"));
    }
    set_doc.insert("updatedAt", now_bson());

    let col = state.db.col("navigationgroups");
    let res = col
        .update_one(filter.clone(), doc! { "$set": set_doc })
        .await?;
    if res.matched_count == 0 {
        return Err(AppError::not_found("Navigation group not found"));
    }

    let updated = col
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Navigation group not found"))?;

    Ok(Json(json!({
        "success": true,
        "group": doc_to_json(&updated),
    })))
}

async fn delete_nav_group(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let col = state.db.col("navigationgroups");
    if id == "reset" || id == "all" {
        col.delete_many(oid_or_str_doc("userId", &auth_user.id))
            .await?;
        return Ok(Json(json!({ "success": true })));
    }

    let group_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid group ID"))?;
    let mut filter = oid_or_str_doc("userId", &auth_user.id);
    filter.insert("_id", group_oid);

    col.delete_one(filter).await?;
    Ok(Json(json!({ "success": true })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReorderNavGroupsPayload {
    action: Option<String>,
    groups: Option<Vec<NavGroupInput>>,
    ordered_ids: Option<Vec<String>>,
    group_ids: Option<Vec<String>>,
}

async fn reorder_nav_groups(
    State(state): State<AppState>,
    auth_user: AuthUser,
    Json(body): Json<ReorderNavGroupsPayload>,
) -> AppResult<Json<Value>> {
    let col = state.db.col("navigationgroups");

    if body.action.as_deref() == Some("reset") {
        col.delete_many(oid_or_str_doc("userId", &auth_user.id))
            .await?;
        return Ok(Json(json!({ "success": true })));
    }

    if let Some(groups) = body.groups {
        let inserted = apply_nav_groups_batch(&state.db, &auth_user.id, groups).await?;
        return Ok(Json(json!({
            "success": true,
            "groups": docs_to_json(&inserted),
        })));
    }

    let ids = body
        .ordered_ids
        .or(body.group_ids)
        .ok_or_else(|| AppError::bad_request("groups or orderedIds is required"))?;

    let now = now_bson();
    for (idx, raw_id) in ids.iter().enumerate() {
        let Some(oid) = parse_oid(raw_id) else {
            continue;
        };
        let mut filter = oid_or_str_doc("userId", &auth_user.id);
        filter.insert("_id", oid);
        col.update_one(
            filter,
            doc! { "$set": { "sortOrder": idx as i32, "updatedAt": now } },
        )
        .await?;
    }

    Ok(Json(json!({ "success": true })))
}

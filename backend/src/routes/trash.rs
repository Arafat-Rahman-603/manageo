use std::str::FromStr;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use futures::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Bson, Decimal128, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{verify_cron_header, AuthUser};
use crate::bson_helpers::{bson_to_json, get_id_string, now_bson, oid_or_str_doc, parse_oid};
use crate::config::Config;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::destroy_cloudinary_asset;
use crate::services::finance::calculate_new_balance;
use crate::services::workspace::{resolve_active_workspace, verify_workspace_access, Role};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/trash", get(list_trash))
        .route("/api/trash/empty", delete(empty_trash))
        .route("/api/trash/{id}/restore", post(restore_trash_item))
        .route("/api/trash/{id}", delete(permanently_delete_trash_item))
        .route(
            "/api/cron/trash-purge",
            get(cron_trash_purge).post(cron_trash_purge),
        )
}

#[derive(Debug, Deserialize, Default)]
struct TrashListQuery {
    module: Option<String>,
    page: Option<u64>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize, Default)]
struct EmptyTrashQuery {
    module: Option<String>,
}

fn collection_for_entity_type(entity_type: &str) -> Option<&'static str> {
    match entity_type {
        "Task" => Some("tasks"),
        "Project" => Some("projects"),
        "Routine" => Some("routines"),
        "Habit" => Some("habits"),
        "Note" => Some("notes"),
        "NoteGroup" => Some("notegroups"),
        "Idea" => Some("ideas"),
        "Document" => Some("documents"),
        "CustomSection" => Some("customsections"),
        "CustomRecord" => Some("customrecords"),
        "DashboardBlock" => Some("dashboardblocks"),
        "Transaction" => Some("transactions"),
        "Account" => Some("accounts"),
        "Debt" => Some("debts"),
        "Investment" => Some("investments"),
        "FinancialReminder" => Some("financialreminders"),
        "Invoice" => Some("invoices"),
        "VaultItem" => Some("vaultitems"),
        "CalendarEvent" => Some("calendarevents"),
        _ => None,
    }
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

fn f64_to_decimal_bson(val: f64) -> Bson {
    Decimal128::from_str(&val.to_string())
        .map(Bson::Decimal128)
        .unwrap_or_else(|_| Bson::Double(val))
}

async fn is_asset_referenced_across_models(
    db: &Db,
    public_id: &str,
    exclude_entity_id: Option<ObjectId>,
) -> AppResult<bool> {
    if public_id.trim().is_empty() {
        return Ok(false);
    }

    let mut base = doc! { "isDeleted": { "$ne": true } };
    if let Some(ex) = exclude_entity_id {
        base.insert("_id", doc! { "$ne": ex });
    }

    // 1. Document
    let mut f1 = base.clone();
    f1.insert("publicId", public_id);
    if db.col("documents").find_one(f1).await?.is_some() {
        return Ok(true);
    }

    // 2. Task
    let mut f2 = base.clone();
    f2.insert(
        "$or",
        vec![
            doc! { "attachments.publicId": public_id },
            doc! { "imageId": public_id },
        ],
    );
    if db.col("tasks").find_one(f2).await?.is_some() {
        return Ok(true);
    }

    // 3. TaskComment
    let mut f3 = doc! { "attachments.publicId": public_id };
    if let Some(ex) = exclude_entity_id {
        f3.insert("_id", doc! { "$ne": ex });
    }
    if db.col("taskcomments").find_one(f3).await?.is_some() {
        return Ok(true);
    }

    // 4. Note
    let mut f4 = base.clone();
    f4.insert(
        "$or",
        vec![
            doc! { "attachments.publicId": public_id },
            doc! { "imageId": public_id },
        ],
    );
    if db.col("notes").find_one(f4).await?.is_some() {
        return Ok(true);
    }

    // 5. Idea
    let mut f5 = base.clone();
    f5.insert(
        "$or",
        vec![
            doc! { "attachments.publicId": public_id },
            doc! { "imageId": public_id },
        ],
    );
    if db.col("ideas").find_one(f5).await?.is_some() {
        return Ok(true);
    }

    // 6. Transaction
    let mut f6 = base.clone();
    f6.insert(
        "$or",
        vec![
            doc! { "attachments.publicId": public_id },
            doc! { "receiptPublicId": public_id },
            doc! { "imageId": public_id },
        ],
    );
    if db.col("transactions").find_one(f6).await?.is_some() {
        return Ok(true);
    }

    // 7. VaultItem
    let mut f7 = base.clone();
    f7.insert(
        "$or",
        vec![
            doc! { "attachments.publicId": public_id },
            doc! { "imageId": public_id },
        ],
    );
    if db.col("vaultitems").find_one(f7).await?.is_some() {
        return Ok(true);
    }

    // 8. SupportTicket
    let mut f8 = doc! { "messages.attachments.publicId": public_id };
    if let Some(ex) = exclude_entity_id {
        f8.insert("_id", doc! { "$ne": ex });
    }
    if db.col("supporttickets").find_one(f8).await?.is_some() {
        return Ok(true);
    }

    // 9. CustomRecord
    let mut cursor = db.col("customrecords").find(base).await?;
    while let Some(cr) = cursor.try_next().await? {
        if let Ok(data_doc) = cr.get_document("data") {
            for (_k, v) in data_doc.iter() {
                match v {
                    Bson::Array(arr) => {
                        for item in arr {
                            if let Some(d) = item.as_document() {
                                if d.get_str("publicId").ok() == Some(public_id)
                                    || d.get_str("imageId").ok() == Some(public_id)
                                {
                                    return Ok(true);
                                }
                            }
                        }
                    }
                    Bson::Document(d) if d.get_str("publicId").ok() == Some(public_id) => {
                        return Ok(true);
                    }
                    _ => {}
                }
            }
        }
    }

    Ok(false)
}

async fn verify_trash_access(db: &Db, user: &AuthUser, trash_item: &Document) -> AppResult<()> {
    let is_owner = get_id_string(trash_item, "userId").as_deref() == Some(&user.id);
    if is_owner {
        return Ok(());
    }
    if let Some(ws_id) = get_id_string(trash_item, "workspaceId") {
        verify_workspace_access(db, &user.id, &ws_id, Role::Member, None).await?;
        return Ok(());
    }
    Err(AppError::forbidden("Access denied"))
}

async fn cleanup_trash_attachments_permanently(
    http: &reqwest::Client,
    config: &Config,
    db: &Db,
    trash_item: &Document,
) -> AppResult<()> {
    let Ok(atts) = trash_item.get_array("attachments") else {
        return Ok(());
    };
    let entity_oid = trash_item.get_object_id("entityId").ok();
    for att in atts {
        let Some(d) = att.as_document() else {
            continue;
        };
        let pid = d.get_str("publicId").unwrap_or("").trim();
        if pid.is_empty() {
            continue;
        }
        let is_shared = is_asset_referenced_across_models(db, pid, entity_oid).await?;
        if !is_shared {
            let rtype = d.get_str("resourceType").ok().or(Some("image"));
            let _ = destroy_cloudinary_asset(http, config, pid, rtype).await;
        }
    }
    Ok(())
}

async fn hard_delete_trash_item_record(
    http: &reqwest::Client,
    config: &Config,
    db: &Db,
    trash_item: &Document,
) -> AppResult<()> {
    cleanup_trash_attachments_permanently(http, config, db, trash_item).await?;

    let entity_type = trash_item.get_str("entityType").unwrap_or("");
    if let Some(col_name) = collection_for_entity_type(entity_type) {
        if let Ok(entity_oid) = trash_item.get_object_id("entityId") {
            db.col(col_name).delete_one(doc! { "_id": entity_oid }).await?;
        }
    }

    if let Ok(trash_oid) = trash_item.get_object_id("_id") {
        db.col("trashitems")
            .delete_one(doc! { "_id": trash_oid })
            .await?;
    }

    Ok(())
}

async fn list_trash(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<TrashListQuery>,
) -> AppResult<Json<Value>> {
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref())
        .await
        .ok();
    let now = now_bson();

    let mut and_clauses = vec![doc! {
        "status": "active",
        "purgeAt": { "$gt": now }
    }];

    if let Some(ws_doc) = ws {
        let ws_type = ws_doc.get_str("type").unwrap_or("personal");
        if ws_type == "team" {
            if let Ok(ws_oid) = ws_doc.get_object_id("_id") {
                and_clauses.push(doc! {
                    "$or": [
                        oid_or_str_doc("workspaceId", &ws_oid.to_hex()),
                        oid_or_str_doc("userId", &user.id)
                    ]
                });
            } else {
                and_clauses.push(oid_or_str_doc("userId", &user.id));
            }
        } else {
            and_clauses.push(oid_or_str_doc("userId", &user.id));
        }
    } else {
        and_clauses.push(oid_or_str_doc("userId", &user.id));
    }

    if let Some(module_name) = query.module.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        and_clauses.push(doc! { "module": module_name });
    }

    let filter = doc! { "$and": and_clauses };
    let page = query.page.unwrap_or(1).max(1);
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let skip = (page - 1) * (limit as u64);

    let total = state.db.col("trashitems").count_documents(filter.clone()).await?;
    let items: Vec<Document> = state
        .db
        .col("trashitems")
        .find(filter)
        .sort(doc! { "deletedAt": -1 })
        .skip(skip)
        .limit(limit)
        .await?
        .try_collect()
        .await?;

    let now_ms = Utc::now().timestamp_millis();
    let formatted: Vec<Value> = items
        .iter()
        .map(|i| {
            let purge_ms = i
                .get_datetime("purgeAt")
                .map(|dt| dt.timestamp_millis())
                .unwrap_or(now_ms);
            let ms_rem = (purge_ms - now_ms).max(0);
            let days_rem = ms_rem / (24 * 60 * 60 * 1000);
            let hours_rem = (ms_rem % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000);
            let expires_label = if days_rem > 0 {
                format!("{days_rem}d {hours_rem}h left")
            } else {
                format!("{hours_rem}h left")
            };

            json!({
                "_id": get_id_string(i, "_id").unwrap_or_default(),
                "entityId": get_id_string(i, "entityId").unwrap_or_default(),
                "title": i.get_str("title").unwrap_or("Untitled"),
                "module": i.get_str("module").unwrap_or("General"),
                "entityType": i.get_str("entityType").unwrap_or(""),
                "deletedAt": i.get("deletedAt").map(bson_to_json).unwrap_or(Value::Null),
                "purgeAt": i.get("purgeAt").map(bson_to_json).unwrap_or(Value::Null),
                "daysRemaining": days_rem,
                "hoursRemaining": hours_rem,
                "expiresLabel": expires_label,
                "attachments": i.get("attachments").map(bson_to_json).unwrap_or_else(|| json!([])),
                "userId": get_id_string(i, "userId"),
                "workspaceId": get_id_string(i, "workspaceId"),
                "status": i.get_str("status").unwrap_or("active"),
                "deletionBatchId": i.get_str("deletionBatchId").ok(),
            })
        })
        .collect();

    Ok(Json(json!({
        "success": true,
        "items": formatted,
        "total": total
    })))
}

async fn restore_trash_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let trash_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid trash item ID"))?;
    let trash_col = state.db.col("trashitems");

    let trash_item = trash_col
        .find_one(doc! { "_id": trash_oid })
        .await?
        .ok_or_else(|| AppError::not_found("Trash item not found or already purged"))?;

    let now_ms = Utc::now().timestamp_millis();
    let purge_ms = trash_item
        .get_datetime("purgeAt")
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0);
    if purge_ms <= now_ms {
        return Err(AppError::bad_request(
            "This item has exceeded the 7-day retention period and cannot be restored.",
        ));
    }

    let status = trash_item.get_str("status").unwrap_or("active");
    if status == "purging" || status == "purged" {
        return Err(AppError::not_found("Trash item not found or already purged"));
    }
    if status == "failed" {
        let any_deleted = trash_item
            .get_array("attachments")
            .map(|arr| {
                arr.iter().any(|a| {
                    a.as_document()
                        .and_then(|d| d.get_str("cleanupStatus").ok())
                        == Some("deleted")
                })
            })
            .unwrap_or(false);
        if any_deleted {
            return Err(AppError::conflict(
                "This item cannot be restored because its associated assets were already permanently cleaned up.",
            ));
        }
        return Err(AppError::conflict(
            "This item entered purge processing and cannot be restored.",
        ));
    }
    if status != "active" {
        return Err(AppError::bad_request(format!(
            "Item in status '{status}' cannot be restored"
        )));
    }

    verify_trash_access(&state.db, &user, &trash_item).await?;

    let claimed = trash_col
        .find_one_and_update(
            doc! { "_id": trash_oid, "status": "active" },
            doc! { "$set": { "status": "restored", "updatedAt": now_bson() } },
        )
        .return_document(ReturnDocument::After)
        .await?;
    if claimed.is_none() {
        return Err(AppError::conflict(
            "Trash item not found or already locked for purge",
        ));
    }

    let entity_type = trash_item.get_str("entityType").unwrap_or("");
    let col_name = collection_for_entity_type(entity_type)
        .ok_or_else(|| AppError::bad_request(format!("Unsupported entity type: {entity_type}")))?;
    let entity_oid = get_id_string(&trash_item, "entityId")
        .and_then(|s| parse_oid(&s))
        .ok_or_else(|| AppError::internal("Invalid entity ID"))?;

    let item = state
        .db
        .col(col_name)
        .find_one(doc! { "_id": entity_oid })
        .await?
        .ok_or_else(|| {
            AppError::not_found("Original document could not be found or was permanently purged")
        })?;

    // If Note: ensure parent NoteGroup exists (and auto-restore if soft-deleted)
    if entity_type == "Note" {
        if let Ok(group_oid) = item.get_object_id("groupId") {
            let parent_group = state
                .db
                .col("notegroups")
                .find_one(doc! { "_id": group_oid })
                .await?
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Parent note group was permanently removed. Cannot restore note.",
                    )
                })?;
            if parent_group.get_bool("isDeleted").unwrap_or(false) {
                state
                    .db
                    .col("notegroups")
                    .update_one(
                        doc! { "_id": group_oid },
                        doc! {
                            "$set": {
                                "isDeleted": false,
                                "deletedAt": Bson::Null,
                                "purgeAt": Bson::Null,
                                "deletedBy": Bson::Null,
                            }
                        },
                    )
                    .await?;
                let _ = trash_col
                    .update_many(
                        doc! { "entityId": group_oid, "entityType": "NoteGroup" },
                        doc! { "$set": { "status": "restored" } },
                    )
                    .await;
            }
        }
    }

    // If CustomRecord: ensure parent CustomSection exists (and auto-restore if soft-deleted)
    if entity_type == "CustomRecord" {
        if let Ok(sec_oid) = item.get_object_id("sectionId") {
            let parent_sec = state
                .db
                .col("customsections")
                .find_one(doc! { "_id": sec_oid })
                .await?
                .ok_or_else(|| {
                    AppError::bad_request(
                        "Parent database section was permanently removed. Cannot restore record.",
                    )
                })?;
            if parent_sec.get_bool("isDeleted").unwrap_or(false) {
                state
                    .db
                    .col("customsections")
                    .update_one(
                        doc! { "_id": sec_oid },
                        doc! {
                            "$set": {
                                "isDeleted": false,
                                "deletedAt": Bson::Null,
                                "purgeAt": Bson::Null,
                                "deletedBy": Bson::Null,
                            }
                        },
                    )
                    .await?;
                let _ = trash_col
                    .update_many(
                        doc! { "entityId": sec_oid, "entityType": "CustomSection" },
                        doc! { "$set": { "status": "restored" } },
                    )
                    .await;
            }
        }
    }

    // Financial Transaction balance re-application on restore
    if entity_type == "Transaction" {
        let tx_amount = bson_to_f64(item.get("amount"));
        let tx_type = item.get_str("type").unwrap_or("expense");
        let tx_col = state.db.col("transactions");
        let acc_col = state.db.col("accounts");

        if tx_type == "transfer" {
            let linked_tx = if let Ok(tid) = item.get_object_id("transferId") {
                tx_col.find_one(doc! { "_id": tid }).await?
            } else {
                tx_col.find_one(doc! { "transferId": entity_oid }).await?
            };

            if let Some(linked) = linked_tx {
                let is_sender = !item
                    .get_str("description")
                    .unwrap_or("")
                    .starts_with("Transfer from:");
                let (sender_tx, receiver_tx) = if is_sender {
                    (&item, &linked)
                } else {
                    (&linked, &item)
                };

                if let Ok(sender_acc_oid) = sender_tx.get_object_id("accountId") {
                    if let Some(sender_acc) = acc_col.find_one(doc! { "_id": sender_acc_oid }).await? {
                        let cur_bal = bson_to_f64(sender_acc.get("balance"));
                        let new_bal = calculate_new_balance(cur_bal, tx_amount, "expense");
                        acc_col
                            .update_one(
                                doc! { "_id": sender_acc_oid },
                                doc! { "$set": { "balance": f64_to_decimal_bson(new_bal), "updatedAt": now_bson() } },
                            )
                            .await?;
                    }
                }
                if let Ok(recv_acc_oid) = receiver_tx.get_object_id("accountId") {
                    if let Some(recv_acc) = acc_col.find_one(doc! { "_id": recv_acc_oid }).await? {
                        let cur_bal = bson_to_f64(recv_acc.get("balance"));
                        let new_bal = calculate_new_balance(cur_bal, tx_amount, "income");
                        acc_col
                            .update_one(
                                doc! { "_id": recv_acc_oid },
                                doc! { "$set": { "balance": f64_to_decimal_bson(new_bal), "updatedAt": now_bson() } },
                            )
                            .await?;
                    }
                }

                if let Ok(linked_oid) = linked.get_object_id("_id") {
                    tx_col
                        .update_one(
                            doc! { "_id": linked_oid },
                            doc! {
                                "$set": {
                                    "isDeleted": false,
                                    "deletedAt": Bson::Null,
                                    "purgeAt": Bson::Null,
                                    "deletedBy": Bson::Null,
                                }
                            },
                        )
                        .await?;
                }
            }
        } else if let Ok(acc_oid) = item.get_object_id("accountId") {
            if let Some(acc) = acc_col.find_one(doc! { "_id": acc_oid }).await? {
                let cur_bal = bson_to_f64(acc.get("balance"));
                let new_bal = calculate_new_balance(cur_bal, tx_amount, tx_type);
                acc_col
                    .update_one(
                        doc! { "_id": acc_oid },
                        doc! { "$set": { "balance": f64_to_decimal_bson(new_bal), "updatedAt": now_bson() } },
                    )
                    .await?;
            }
        }
    }

    // Cascade restore for NoteGroup & CustomSection batches
    if let Ok(batch_id) = trash_item.get_str("deletionBatchId") {
        if !batch_id.is_empty() {
            if entity_type == "NoteGroup" {
                let _ = state
                    .db
                    .col("notes")
                    .update_many(
                        doc! { "deletionBatchId": batch_id },
                        doc! {
                            "$set": {
                                "isDeleted": false,
                                "deletedAt": Bson::Null,
                                "purgeAt": Bson::Null,
                                "deletedBy": Bson::Null,
                            }
                        },
                    )
                    .await;
                let _ = trash_col
                    .update_many(
                        doc! { "deletionBatchId": batch_id },
                        doc! { "$set": { "status": "restored" } },
                    )
                    .await;
            } else if entity_type == "CustomSection" {
                let _ = state
                    .db
                    .col("customrecords")
                    .update_many(
                        doc! { "deletionBatchId": batch_id },
                        doc! {
                            "$set": {
                                "isDeleted": false,
                                "deletedAt": Bson::Null,
                                "purgeAt": Bson::Null,
                                "deletedBy": Bson::Null,
                            }
                        },
                    )
                    .await;
                let _ = trash_col
                    .update_many(
                        doc! { "deletionBatchId": batch_id },
                        doc! { "$set": { "status": "restored" } },
                    )
                    .await;
            }
        }
    }

    state
        .db
        .col(col_name)
        .update_one(
            doc! { "_id": entity_oid },
            doc! {
                "$set": {
                    "isDeleted": false,
                    "deletedAt": Bson::Null,
                    "purgeAt": Bson::Null,
                    "deletedBy": Bson::Null,
                    "deletionBatchId": Bson::Null,
                    "updatedAt": now_bson(),
                }
            },
        )
        .await?;

    trash_col.delete_one(doc! { "_id": trash_oid }).await?;

    Ok(Json(json!({ "success": true })))
}

async fn permanently_delete_trash_item(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let trash_oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid trash item ID"))?;
    let Some(trash_item) = state
        .db
        .col("trashitems")
        .find_one(doc! { "_id": trash_oid })
        .await?
    else {
        return Ok(Json(json!({ "success": true })));
    };

    verify_trash_access(&state.db, &user, &trash_item).await?;
    hard_delete_trash_item_record(&state.http, &state.config, &state.db, &trash_item).await?;

    Ok(Json(json!({ "success": true })))
}

async fn empty_trash(
    State(state): State<AppState>,
    user: AuthUser,
    Query(query): Query<EmptyTrashQuery>,
) -> AppResult<Json<Value>> {
    let ws = resolve_active_workspace(&state.db, &user.id, user.active_workspace_id.as_deref())
        .await
        .ok();

    let mut and_clauses = vec![doc! { "status": "active" }];
    if let Some(ws_doc) = ws {
        let ws_type = ws_doc.get_str("type").unwrap_or("personal");
        if ws_type == "team" {
            if let Ok(ws_oid) = ws_doc.get_object_id("_id") {
                and_clauses.push(doc! {
                    "$or": [
                        oid_or_str_doc("workspaceId", &ws_oid.to_hex()),
                        oid_or_str_doc("userId", &user.id)
                    ]
                });
            } else {
                and_clauses.push(oid_or_str_doc("userId", &user.id));
            }
        } else {
            and_clauses.push(oid_or_str_doc("userId", &user.id));
        }
    } else {
        and_clauses.push(oid_or_str_doc("userId", &user.id));
    }

    if let Some(module_name) = query.module.as_deref().map(str::trim).filter(|s| !s.is_empty() && *s != "All") {
        and_clauses.push(doc! { "module": module_name });
    }

    let items: Vec<Document> = state
        .db
        .col("trashitems")
        .find(doc! { "$and": and_clauses })
        .await?
        .try_collect()
        .await?;

    let mut purged_count = 0usize;
    for item in &items {
        if verify_trash_access(&state.db, &user, item).await.is_ok() {
            hard_delete_trash_item_record(&state.http, &state.config, &state.db, item).await?;
            purged_count += 1;
        }
    }

    Ok(Json(json!({
        "success": true,
        "purgedCount": purged_count
    })))
}

async fn cron_trash_purge(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> AppResult<Json<Value>> {
    verify_cron_header(&headers, &state.config.cron_secret)?;

    let now = now_bson();
    let trash_col = state.db.col("trashitems");
    let expired_items: Vec<Document> = trash_col
        .find(doc! {
            "status": { "$in": ["active", "failed"] },
            "purgeAt": { "$lte": now }
        })
        .limit(100)
        .await?
        .try_collect()
        .await?;

    let mut purged_count = 0usize;
    let mut errors: Vec<String> = Vec::new();

    for trash_item in expired_items {
        let Ok(trash_oid) = trash_item.get_object_id("_id") else {
            continue;
        };
        let Some(mut locked) = trash_col
            .find_one_and_update(
                doc! { "_id": trash_oid, "status": { "$in": ["active", "failed"] } },
                doc! { "$set": { "status": "purging", "updatedAt": now_bson() } },
            )
            .return_document(ReturnDocument::After)
            .await?
        else {
            continue;
        };

        let entity_oid = locked.get_object_id("entityId").ok();
        let mut has_asset_failure = false;
        let mut last_error_msg = String::from("Partial or complete Cloudinary asset purge failure");

        if let Ok(atts) = locked.get_array_mut("attachments") {
            for att in atts.iter_mut() {
                let Some(d) = att.as_document_mut() else {
                    continue;
                };
                let pid = d.get_str("publicId").unwrap_or("").trim().to_string();
                if pid.is_empty() {
                    continue;
                }
                let cleanup_status = d.get_str("cleanupStatus").unwrap_or("pending");
                if cleanup_status == "deleted" || cleanup_status == "retained_shared" {
                    continue;
                }

                match is_asset_referenced_across_models(&state.db, &pid, entity_oid).await {
                    Ok(true) => {
                        d.insert("cleanupStatus", "retained_shared");
                        continue;
                    }
                    Ok(false) => {}
                    Err(e) => {
                        d.insert("cleanupStatus", "failed");
                        d.insert("error", e.to_string());
                        last_error_msg = e.to_string();
                        has_asset_failure = true;
                        continue;
                    }
                }

                let rtype = d.get_str("resourceType").ok().map(|s| s.to_string());
                match destroy_cloudinary_asset(&state.http, &state.config, &pid, rtype.as_deref()).await {
                    Ok(_) => {
                        d.insert("cleanupStatus", "deleted");
                        d.remove("error");
                    }
                    Err(e) => {
                        d.insert("cleanupStatus", "failed");
                        d.insert("error", e.to_string());
                        last_error_msg = e.to_string();
                        has_asset_failure = true;
                    }
                }
            }

            let updated_atts = locked.get_array("attachments").cloned().unwrap_or_default();
            let _ = trash_col
                .update_one(
                    doc! { "_id": trash_oid },
                    doc! { "$set": { "attachments": updated_atts } },
                )
                .await;

            if has_asset_failure {
                let _ = trash_col
                    .update_one(
                        doc! { "_id": trash_oid },
                        doc! {
                            "$set": {
                                "status": "failed",
                                "lastPurgeError": &last_error_msg,
                                "updatedAt": now_bson(),
                            },
                            "$inc": { "purgeAttempts": 1 }
                        },
                    )
                    .await;
                errors.push(format!("Failed asset purge for item {trash_oid}: {last_error_msg}"));
                continue;
            }
        }

        let entity_type = locked.get_str("entityType").unwrap_or("");
        if let Some(col_name) = collection_for_entity_type(entity_type) {
            if let Some(eoid) = entity_oid {
                let _ = state.db.col(col_name).delete_one(doc! { "_id": eoid }).await;
            }
        }

        trash_col.delete_one(doc! { "_id": trash_oid }).await?;
        purged_count += 1;
    }

    Ok(Json(json!({
        "success": true,
        "purgedCount": purged_count,
        "errors": errors,
        "timestamp": Utc::now().to_rfc3339(),
    })))
}

use std::collections::{BTreeMap, HashMap, HashSet};
use std::str::FromStr;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::oid::ObjectId;
use mongodb::bson::{doc, Bson, DateTime as BsonDateTime, Decimal128, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{
    bson_to_json, doc_to_json, docs_to_json, get_id_string, now_bson, oid_or_str_doc, parse_oid,
};
use crate::error::{AppError, AppResult};
use crate::routes::notifications::{
    get_user_timezone_or_default, local_date_time_to_utc, to_local_dt,
};
use crate::services::cloudinary::{delete_attachments_list, destroy_cloudinary_asset};
use crate::services::finance::{
    calculate_net_worth, calculate_new_balance, calculate_transfer, to_cents, to_decimal,
};
use crate::state::AppState;

const ACCOUNT_TYPES: &[&str] = &[
    "checking",
    "savings",
    "credit",
    "investment",
    "cash",
    "mobile",
];
const ASSET_TYPES: &[&str] = &["Stock", "Bond", "Crypto", "Mutual Fund", "ETF", "Other"];
const REMINDER_CATEGORIES: &[&str] = &[
    "bill",
    "bill_utility",
    "rent_housing",
    "insurance_premium",
    "subscription",
    "loan",
    "loan_installment",
    "credit_card",
    "investment_contribution",
    "investment_maturity",
    "dividend",
    "dividend_interest",
    "portfolio_review",
    "watchlist_review",
    "savings_goal",
    "planned_transfer",
    "income",
    "salary_income",
    "receivable_followup",
    "tax",
    "tax_deadline",
    "document_expiry",
    "custom",
];
const REMINDER_RECURRENCES: &[&str] = &[
    "none",
    "daily",
    "weekly",
    "biweekly",
    "monthly",
    "quarterly",
    "semi_annually",
    "yearly",
    "custom",
    "custom_days",
];

/// Builds the Axum router for all strictly userId-scoped Finance routes.
pub fn router() -> Router<AppState> {
    Router::new()
        // Accounts
        .route(
            "/api/finance/accounts",
            get(list_accounts).post(create_account),
        )
        .route(
            "/api/finance/accounts/{id}",
            get(get_account).patch(update_account).delete(delete_account),
        )
        // Transactions
        .route(
            "/api/finance/transactions",
            get(list_transactions).post(create_transaction),
        )
        .route(
            "/api/finance/transactions/{id}",
            get(get_transaction)
                .patch(update_transaction)
                .delete(delete_transaction),
        )
        // Investments
        .route(
            "/api/finance/investments",
            get(list_investments).post(create_investment),
        )
        .route(
            "/api/finance/investments/{id}",
            get(get_investment)
                .patch(update_investment)
                .delete(delete_investment),
        )
        .route(
            "/api/finance/investments/{id}/transactions",
            get(list_investment_transactions).post(create_investment_transaction),
        )
        .route(
            "/api/finance/investments/transactions/{txId}",
            delete(delete_investment_transaction),
        )
        // Debts
        .route("/api/finance/debts", get(list_debts).post(create_debt))
        .route(
            "/api/finance/debts/{id}",
            patch(update_debt).delete(delete_debt),
        )
        // Financial Reminders
        .route(
            "/api/finance/reminders",
            get(list_reminders).post(create_reminder),
        )
        .route(
            "/api/finance/reminders/{id}",
            patch(update_reminder).delete(delete_reminder),
        )
        .route("/api/finance/reminders/{id}/pay", post(pay_reminder))
        // Analytics
        .route("/api/finance/analytics", get(get_analytics))
}

// ---------------------------------------------------------------------------
// Shared Helpers
// ---------------------------------------------------------------------------

fn user_active_filter(user_id: &str) -> Document {
    let mut filter = oid_or_str_doc("userId", user_id);
    filter.insert("isDeleted", doc! { "$ne": true });
    filter
}

fn user_id_bson(user_id: &str) -> AppResult<Bson> {
    parse_oid(user_id)
        .map(Bson::ObjectId)
        .ok_or_else(|| AppError::unauthorized("Invalid user ID"))
}

fn require_oid(id: &str, label: &str) -> AppResult<ObjectId> {
    parse_oid(id).ok_or_else(|| AppError::bad_request(format!("Invalid {label} ID")))
}

fn to_dec128_str(s: &str) -> Bson {
    Decimal128::from_str(s)
        .map(Bson::Decimal128)
        .unwrap_or_else(|_| Bson::String(s.to_string()))
}

fn to_dec128(val: f64) -> Bson {
    let clean = if !val.is_finite() || val.abs() < 1e-12 {
        0.0
    } else {
        val
    };
    to_dec128_str(&format!("{clean}"))
}

fn doc_opt_f64(doc: &Document, field: &str) -> Option<f64> {
    match doc.get(field) {
        Some(Bson::Double(v)) if v.is_finite() => Some(*v),
        Some(Bson::Int32(i)) => Some(*i as f64),
        Some(Bson::Int64(i)) => Some(*i as f64),
        Some(Bson::Decimal128(d)) => d.to_string().parse::<f64>().ok().filter(|v| v.is_finite()),
        Some(Bson::String(s)) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn doc_f64(doc: &Document, field: &str) -> f64 {
    doc_opt_f64(doc, field).unwrap_or(0.0)
}

fn doc_date_chrono(doc: &Document, field: &str) -> Option<DateTime<Utc>> {
    match doc.get(field) {
        Some(Bson::DateTime(dt)) => DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis()),
        Some(Bson::String(s)) => parse_datetime_str(s),
        _ => None,
    }
}

fn parse_datetime_str(raw: &str) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(nd) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        return nd
            .and_hms_opt(0, 0, 0)
            .map(|ndt| Utc.from_utc_datetime(&ndt));
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S") {
        return Some(Utc.from_utc_datetime(&ndt));
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Some(Utc.from_utc_datetime(&ndt));
    }
    None
}

fn parse_bson_datetime(raw: &str, field_name: &str) -> AppResult<BsonDateTime> {
    let dt = parse_datetime_str(raw)
        .ok_or_else(|| AppError::bad_request(format!("Invalid {field_name}")))?;
    Ok(BsonDateTime::from_millis(dt.timestamp_millis()))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInput {
    url: String,
    public_id: String,
    resource_type: Option<String>,
    original_filename: Option<String>,
}

fn attachments_to_bson(atts: &[AttachmentInput]) -> Bson {
    let items: Vec<Bson> = atts
        .iter()
        .map(|a| {
            let mut d = doc! {
                "url": &a.url,
                "publicId": &a.public_id,
            };
            if let Some(rt) = &a.resource_type {
                d.insert("resourceType", rt);
            }
            if let Some(name) = &a.original_filename {
                d.insert("originalFilename", name);
            }
            Bson::Document(d)
        })
        .collect();
    Bson::Array(items)
}

fn extract_attachment_pairs(doc: &Document) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    if let Ok(arr) = doc.get_array("attachments") {
        for item in arr {
            if let Some(d) = item.as_document() {
                let pid = d.get_str("publicId").unwrap_or("").trim().to_string();
                if !pid.is_empty() {
                    let rtype = d.get_str("resourceType").ok().map(|s| s.to_string());
                    out.push((pid, rtype));
                }
            }
        }
    }
    out
}

async fn cleanup_attachment_pairs(state: &AppState, pairs: &[(String, Option<String>)]) {
    if pairs.is_empty() {
        return;
    }
    let refs: Vec<(&str, Option<&str>)> = pairs
        .iter()
        .map(|(pid, rt)| (pid.as_str(), rt.as_deref()))
        .collect();
    delete_attachments_list(&state.http, &state.config, &refs).await;
}

async fn fetch_user_accounts_map(
    state: &AppState,
    user_id: &str,
) -> AppResult<HashMap<String, Document>> {
    let cursor = state
        .db
        .col("accounts")
        .find(user_active_filter(user_id))
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    let mut map = HashMap::with_capacity(docs.len());
    for d in docs {
        if let Some(id) = get_id_string(&d, "_id") {
            map.insert(id, d);
        }
    }
    Ok(map)
}

fn account_summary_json(acc: &Document) -> Value {
    json!({
        "_id": get_id_string(acc, "_id").unwrap_or_default(),
        "name": acc.get_str("name").unwrap_or(""),
        "type": acc.get_str("type").unwrap_or("cash"),
        "currency": acc.get_str("currency").unwrap_or("BDT"),
    })
}

fn serialize_transaction_populated(
    tx: &Document,
    accounts_map: &HashMap<String, Document>,
) -> Value {
    let mut val = doc_to_json(tx);
    if let Some(obj) = val.as_object_mut() {
        if let Some(acc_id) = get_id_string(tx, "accountId") {
            if let Some(acc) = accounts_map.get(&acc_id) {
                obj.insert("accountId".to_string(), account_summary_json(acc));
            }
        }
        if let Some(to_id) = get_id_string(tx, "toAccountId") {
            if let Some(acc) = accounts_map.get(&to_id) {
                obj.insert("toAccountId".to_string(), account_summary_json(acc));
            }
        }
    }
    val
}

async fn check_account_low_balance(
    state: &AppState,
    user_id: &str,
    account_id: &str,
    current_balance: f64,
) {
    let Ok(acc_oid) = parse_oid(account_id).ok_or(()) else {
        return;
    };
    let mut filter = user_active_filter(user_id);
    filter.insert("_id", acc_oid);

    let Ok(Some(acc)) = state.db.col("accounts").find_one(filter).await else {
        return;
    };
    let Some(threshold) = doc_opt_f64(&acc, "lowBalanceThreshold") else {
        return;
    };
    if threshold <= 0.0 || current_balance > threshold {
        return;
    }

    let today_str = Utc::now().format("%Y-%m-%d").to_string();
    let idempotency_key = format!("low_balance_{account_id}_{today_str}");
    let user_bson = match user_id_bson(user_id) {
        Ok(b) => b,
        Err(_) => return,
    };

    let mut dup_filter = oid_or_str_doc("userId", user_id);
    dup_filter.insert("metadata.idempotencyKey", &idempotency_key);
    if let Ok(Some(_)) = state.db.col("notifications").find_one(dup_filter).await {
        return;
    }

    let acc_name = acc.get_str("name").unwrap_or("Account");
    let currency = acc.get_str("currency").unwrap_or("BDT");
    let notif_id = ObjectId::new();
    let now = now_bson();
    let body = format!(
        "Your account “{acc_name}” balance ({currency} {current_balance:.2}) has fallen below your threshold of {currency} {threshold:.2}."
    );

    let notif = doc! {
        "_id": notif_id,
        "userId": user_bson,
        "type": "BUDGET_ALERT",
        "title": "Low Balance Warning ⚠️",
        "body": body,
        "url": "/dashboard/money",
        "entityType": "BUDGET",
        "entityId": account_id,
        "status": "SENT",
        "sentAt": now,
        "metadata": {
            "idempotencyKey": idempotency_key,
            "accountId": account_id,
            "currentBalance": current_balance,
            "threshold": threshold,
        },
        "createdAt": now,
        "updatedAt": now,
    };

    if state.db.col("notifications").insert_one(notif).await.is_ok() {
        state.hub.notify_user(
            user_id,
            json!({
                "type": "NOTIFICATION_CREATED",
                "notificationId": notif_id.to_hex(),
            }),
        );
    }
}

// ---------------------------------------------------------------------------
// 1. ACCOUNTS
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAccountBody {
    name: String,
    #[serde(rename = "type")]
    account_type: String,
    currency: Option<String>,
    balance: Option<f64>,
    low_balance_threshold: Option<f64>,
    is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAccountBody {
    name: Option<String>,
    #[serde(rename = "type")]
    account_type: Option<String>,
    currency: Option<String>,
    balance: Option<f64>,
    low_balance_threshold: Option<Value>,
    is_active: Option<bool>,
}

async fn list_accounts(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let cursor = state
        .db
        .col("accounts")
        .find(user_active_filter(&user.id))
        .sort(doc! { "createdAt": -1 })
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    Ok(Json(json!({
        "success": true,
        "accounts": docs_to_json(&docs),
    })))
}

async fn create_account(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateAccountBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let name = body.name.trim();
    if name.is_empty() || name.len() > 120 {
        return Err(AppError::bad_request(
            "Account name must be between 1 and 120 characters",
        ));
    }
    if !ACCOUNT_TYPES.contains(&body.account_type.as_str()) {
        return Err(AppError::bad_request("Invalid account type"));
    }
    let balance = body.balance.unwrap_or(0.0);
    if !balance.is_finite() {
        return Err(AppError::bad_request("Account balance must be finite"));
    }
    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 10)
        .unwrap_or("BDT");

    let user_bson = user_id_bson(&user.id)?;
    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_bson,
        "name": name,
        "type": &body.account_type,
        "currency": currency,
        "balance": to_dec128(balance),
        "isActive": body.is_active.unwrap_or(true),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(thresh) = body.low_balance_threshold {
        if !thresh.is_finite() || thresh < 0.0 {
            return Err(AppError::bad_request(
                "lowBalanceThreshold must be a non-negative finite number",
            ));
        }
        doc.insert("lowBalanceThreshold", to_dec128(thresh));
    }

    state.db.col("accounts").insert_one(doc.clone()).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "account": doc_to_json(&doc),
        })),
    ))
}

async fn get_account(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "account")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let doc = state
        .db
        .col("accounts")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Account not found"))?;
    Ok(Json(json!({
        "success": true,
        "account": doc_to_json(&doc),
    })))
}

async fn update_account(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateAccountBody>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "account")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);

    let mut set_doc = doc! { "updatedAt": now_bson() };
    let mut unset_doc = Document::new();

    if let Some(raw_name) = body.name {
        let name = raw_name.trim();
        if name.is_empty() || name.len() > 120 {
            return Err(AppError::bad_request(
                "Account name must be between 1 and 120 characters",
            ));
        }
        set_doc.insert("name", name);
    }
    if let Some(t) = body.account_type {
        if !ACCOUNT_TYPES.contains(&t.as_str()) {
            return Err(AppError::bad_request("Invalid account type"));
        }
        set_doc.insert("type", t);
    }
    if let Some(c) = body.currency {
        let trimmed = c.trim();
        if trimmed.is_empty() || trimmed.len() > 10 {
            return Err(AppError::bad_request("Invalid currency"));
        }
        set_doc.insert("currency", trimmed);
    }
    if let Some(bal) = body.balance {
        if !bal.is_finite() {
            return Err(AppError::bad_request("Balance must be finite"));
        }
        set_doc.insert("balance", to_dec128(bal));
    }
    if let Some(val) = body.low_balance_threshold {
        if val.is_null() {
            unset_doc.insert("lowBalanceThreshold", "");
        } else if let Some(n) = val.as_f64() {
            if !n.is_finite() || n < 0.0 {
                return Err(AppError::bad_request(
                    "lowBalanceThreshold must be non-negative",
                ));
            }
            set_doc.insert("lowBalanceThreshold", to_dec128(n));
        } else {
            return Err(AppError::bad_request("Invalid lowBalanceThreshold"));
        }
    }
    if let Some(active) = body.is_active {
        set_doc.insert("isActive", active);
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }

    let updated = state
        .db
        .col("accounts")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Account not found"))?;

    Ok(Json(json!({
        "success": true,
        "account": doc_to_json(&updated),
    })))
}

async fn delete_account(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "account")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let res = state.db.col("accounts").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Account not found"));
    }
    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// 2. TRANSACTIONS
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListTransactionsQuery {
    account_id: Option<String>,
    #[serde(rename = "type")]
    tx_type: Option<String>,
    limit: Option<i64>,
    start_date: Option<String>,
    end_date: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTransactionBody {
    amount: Option<f64>,
    new_value: Option<f64>,
    currency: Option<String>,
    date: String,
    account_id: String,
    to_account_id: Option<String>,
    category_id: Option<String>,
    description: Option<String>,
    #[serde(rename = "type")]
    tx_type: String,
    investment_action: Option<String>,
    tags: Option<Vec<String>>,
    receipt_url: Option<String>,
    receipt_public_id: Option<String>,
    attachments: Option<Vec<AttachmentInput>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTransactionBody {
    amount: Option<f64>,
    currency: Option<String>,
    date: Option<String>,
    account_id: Option<String>,
    to_account_id: Option<String>,
    category_id: Option<Value>,
    description: Option<String>,
    #[serde(rename = "type")]
    tx_type: Option<String>,
    investment_action: Option<Value>,
    tags: Option<Vec<String>>,
    receipt_url: Option<Value>,
    receipt_public_id: Option<Value>,
    attachments: Option<Vec<AttachmentInput>>,
}

async fn find_user_account(
    state: &AppState,
    user_id: &str,
    account_id: &str,
) -> AppResult<Document> {
    let oid = require_oid(account_id, "account")?;
    let mut filter = user_active_filter(user_id);
    filter.insert("_id", oid);
    state
        .db
        .col("accounts")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Account not found or access denied"))
}

async fn set_account_balance(
    state: &AppState,
    user_id: &str,
    account_oid: ObjectId,
    new_balance: f64,
) -> AppResult<()> {
    let mut filter = user_active_filter(user_id);
    filter.insert("_id", account_oid);
    state
        .db
        .col("accounts")
        .update_one(
            filter,
            doc! { "$set": { "balance": to_dec128(new_balance), "updatedAt": now_bson() } },
        )
        .await?;
    Ok(())
}

fn normalize_non_transfer_tx(
    account_type: &str,
    raw_type: &str,
    raw_inv_action: Option<&str>,
) -> AppResult<(&'static str, Option<&'static str>)> {
    let mut resolved_type = match raw_type {
        "income" => "income",
        "expense" => "expense",
        _ => return Err(AppError::bad_request("Invalid transaction type")),
    };
    let mut resolved_action: Option<&'static str> = match raw_inv_action {
        Some("deposit") => Some("deposit"),
        Some("return") => Some("return"),
        Some("withdraw") => Some("withdraw"),
        Some("loss") => Some("loss"),
        Some(_) => return Err(AppError::bad_request("Invalid investmentAction")),
        None => None,
    };

    if account_type == "investment" {
        match resolved_action {
            Some("deposit") | Some("return") => resolved_type = "income",
            Some("withdraw") | Some("loss") => resolved_type = "expense",
            None => {
                resolved_action = Some(if resolved_type == "income" {
                    "deposit"
                } else {
                    "withdraw"
                });
            }
            _ => {}
        }
    }
    Ok((resolved_type, resolved_action))
}

async fn list_transactions(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListTransactionsQuery>,
) -> AppResult<Json<Value>> {
    let mut filter = user_active_filter(&user.id);
    if let Some(acc_id) = q.account_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let oid = require_oid(acc_id, "account")?;
        filter.insert("accountId", oid);
    }
    if let Some(t) = q.tx_type.as_deref().filter(|s| !s.trim().is_empty()) {
        filter.insert("type", t);
    }
    if q.start_date.is_some() || q.end_date.is_some() {
        let mut date_range = Document::new();
        if let Some(s) = q.start_date.as_deref().filter(|s| !s.trim().is_empty()) {
            date_range.insert("$gte", parse_bson_datetime(s, "startDate")?);
        }
        if let Some(e) = q.end_date.as_deref().filter(|s| !s.trim().is_empty()) {
            date_range.insert("$lte", parse_bson_datetime(e, "endDate")?);
        }
        if !date_range.is_empty() {
            filter.insert("date", date_range);
        }
    }

    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let cursor = state
        .db
        .col("transactions")
        .find(filter)
        .sort(doc! { "date": -1, "createdAt": -1 })
        .limit(limit)
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    let serialized: Vec<Value> = docs
        .iter()
        .map(|d| serialize_transaction_populated(d, &accounts_map))
        .collect();

    Ok(Json(json!({
        "success": true,
        "transactions": serialized,
    })))
}

async fn create_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateTransactionBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let account = find_user_account(&state, &user.id, &body.account_id).await?;
    let acc_oid = account
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid account document"))?;
    let acc_type = account.get_str("type").unwrap_or("cash");
    let acc_currency = account.get_str("currency").unwrap_or("BDT");
    let current_balance = doc_f64(&account, "balance");
    let tx_date = parse_bson_datetime(&body.date, "date")?;
    let user_bson = user_id_bson(&user.id)?;
    let now = now_bson();

    // Handle investment market value revaluation shortcut
    if body.tx_type == "revalue" {
        if acc_type != "investment" {
            return Err(AppError::bad_request(
                "Market value updates are only available for investment accounts",
            ));
        }
        let new_value = body
            .new_value
            .ok_or_else(|| AppError::bad_request("newValue is required for revalue"))?;
        if !new_value.is_finite() || new_value < 0.0 {
            return Err(AppError::bad_request("Current value cannot be negative"));
        }
        let diff_cents = to_cents(new_value) - to_cents(current_balance);
        if diff_cents == 0 {
            return Ok((
                StatusCode::OK,
                Json(json!({ "success": true, "unchanged": true, "difference": 0 })),
            ));
        }
        let is_gain = diff_cents > 0;
        let diff = to_decimal(diff_cents.abs());
        let resolved_type = if is_gain { "income" } else { "expense" };
        let new_balance = calculate_new_balance(current_balance, diff, resolved_type);
        let desc = body
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(if is_gain {
                "Market value gain (revaluation)"
            } else {
                "Market value loss (revaluation)"
            });

        let tx_doc = doc! {
            "_id": ObjectId::new(),
            "userId": user_bson,
            "amount": to_dec128(diff),
            "currency": body.currency.as_deref().unwrap_or(acc_currency),
            "date": tx_date,
            "accountId": acc_oid,
            "description": desc,
            "type": resolved_type,
            "investmentAction": if is_gain { "return" } else { "loss" },
            "tags": ["revaluation"],
            "isDeleted": false,
            "createdAt": now,
            "updatedAt": now,
        };
        state.db.col("transactions").insert_one(tx_doc.clone()).await?;
        set_account_balance(&state, &user.id, acc_oid, new_balance).await?;

        let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({
                "success": true,
                "unchanged": false,
                "difference": if is_gain { diff } else { -diff },
                "transaction": serialize_transaction_populated(&tx_doc, &accounts_map),
            })),
        ));
    }

    let amount = body
        .amount
        .ok_or_else(|| AppError::bad_request("Amount is required"))?;
    if !amount.is_finite() || amount <= 0.0 {
        return Err(AppError::bad_request("Amount must be positive"));
    }
    let description = body
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Description is required"))?;

    let tags_bson: Vec<Bson> = body
        .tags
        .unwrap_or_default()
        .into_iter()
        .map(Bson::String)
        .collect();

    if body.tx_type == "transfer" {
        let to_acc_id = body
            .to_account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("toAccountId is required for transfer"))?;
        if to_acc_id == body.account_id.trim() {
            return Err(AppError::bad_request(
                "Source and destination accounts must be different",
            ));
        }

        let to_account = find_user_account(&state, &user.id, to_acc_id).await?;
        let to_oid = to_account
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid destination account"))?;
        let to_currency = to_account.get_str("currency").unwrap_or("BDT");
        let to_balance = doc_f64(&to_account, "balance");

        let (new_src_bal, new_dst_bal) = calculate_transfer(current_balance, to_balance, amount);
        let tx_out_id = ObjectId::new();
        let tx_in_id = ObjectId::new();

        let mut tx_out = doc! {
            "_id": tx_out_id,
            "userId": user_bson.clone(),
            "amount": to_dec128(amount),
            "currency": body.currency.as_deref().unwrap_or(acc_currency),
            "date": tx_date,
            "accountId": acc_oid,
            "toAccountId": to_oid,
            "description": description,
            "type": "transfer",
            "transferId": tx_in_id,
            "tags": tags_bson.clone(),
            "isDeleted": false,
            "createdAt": now,
            "updatedAt": now,
        };
        if let Some(cat_id) = body.category_id.as_deref().filter(|s| !s.trim().is_empty()) {
            tx_out.insert("categoryId", require_oid(cat_id, "category")?);
        }

        let tx_in = doc! {
            "_id": tx_in_id,
            "userId": user_bson,
            "amount": to_dec128(amount),
            "currency": body.currency.as_deref().unwrap_or(to_currency),
            "date": tx_date,
            "accountId": to_oid,
            "toAccountId": acc_oid,
            "description": format!("Transfer from: {description}"),
            "type": "transfer",
            "transferId": tx_out_id,
            "tags": tags_bson,
            "isDeleted": false,
            "createdAt": now,
            "updatedAt": now,
        };

        state
            .db
            .col("transactions")
            .insert_many([tx_out.clone(), tx_in])
            .await?;
        set_account_balance(&state, &user.id, acc_oid, new_src_bal).await?;
        set_account_balance(&state, &user.id, to_oid, new_dst_bal).await?;

        check_account_low_balance(&state, &user.id, &acc_oid.to_hex(), new_src_bal).await;

        let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({
                "success": true,
                "transaction": serialize_transaction_populated(&tx_out, &accounts_map),
            })),
        ));
    }

    let (resolved_type, resolved_action) = normalize_non_transfer_tx(
        acc_type,
        &body.tx_type,
        body.investment_action.as_deref(),
    )?;
    let new_balance = calculate_new_balance(current_balance, amount, resolved_type);

    let mut tx_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_bson,
        "amount": to_dec128(amount),
        "currency": body.currency.as_deref().unwrap_or(acc_currency),
        "date": tx_date,
        "accountId": acc_oid,
        "description": description,
        "type": resolved_type,
        "tags": tags_bson,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(cat_id) = body.category_id.as_deref().filter(|s| !s.trim().is_empty()) {
        tx_doc.insert("categoryId", require_oid(cat_id, "category")?);
    }
    if let Some(act) = resolved_action {
        tx_doc.insert("investmentAction", act);
    }
    if let Some(r_url) = body.receipt_url.as_deref().filter(|s| !s.trim().is_empty()) {
        tx_doc.insert("receiptUrl", r_url);
    }
    if let Some(r_pid) = body
        .receipt_public_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        tx_doc.insert("receiptPublicId", r_pid);
    }
    if let Some(atts) = body.attachments {
        tx_doc.insert("attachments", attachments_to_bson(&atts));
    }

    state.db.col("transactions").insert_one(tx_doc.clone()).await?;
    set_account_balance(&state, &user.id, acc_oid, new_balance).await?;

    if resolved_type == "expense" {
        check_account_low_balance(&state, &user.id, &acc_oid.to_hex(), new_balance).await;
    }

    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "transaction": serialize_transaction_populated(&tx_doc, &accounts_map),
        })),
    ))
}

async fn get_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "transaction")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let doc = state
        .db
        .col("transactions")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Transaction not found"))?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    Ok(Json(json!({
        "success": true,
        "transaction": serialize_transaction_populated(&doc, &accounts_map),
    })))
}

async fn find_linked_transfer(
    state: &AppState,
    user_id: &str,
    tx: &Document,
) -> AppResult<Option<Document>> {
    let tx_oid = tx
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid transaction ID"))?;
    let mut filter = user_active_filter(user_id);
    if let Ok(transfer_oid) = tx.get_object_id("transferId") {
        filter.insert("_id", transfer_oid);
    } else {
        filter.insert("transferId", tx_oid);
    }
    Ok(state.db.col("transactions").find_one(filter).await?)
}

/// Reverses the balance impact of an existing transaction on its account(s).
async fn reverse_transaction_balance(
    state: &AppState,
    user_id: &str,
    tx: &Document,
    linked_tx: Option<&Document>,
) -> AppResult<()> {
    let amount = doc_f64(tx, "amount");
    let tx_type = tx.get_str("type").unwrap_or("expense");

    if tx_type == "transfer" {
        if let Some(linked) = linked_tx {
            let is_sender = !tx.get_str("description").unwrap_or("").starts_with("Transfer from:");
            let (sender_tx, receiver_tx) = if is_sender { (tx, linked) } else { (linked, tx) };

            if let Ok(sender_oid) = sender_tx.get_object_id("accountId") {
                if let Ok(acc) = find_user_account(state, user_id, &sender_oid.to_hex()).await {
                    let cur = doc_f64(&acc, "balance");
                    let rev = calculate_new_balance(cur, amount, "income");
                    set_account_balance(state, user_id, sender_oid, rev).await?;
                }
            }
            if let Ok(receiver_oid) = receiver_tx.get_object_id("accountId") {
                if let Ok(acc) = find_user_account(state, user_id, &receiver_oid.to_hex()).await {
                    let cur = doc_f64(&acc, "balance");
                    let rev = calculate_new_balance(cur, amount, "expense");
                    set_account_balance(state, user_id, receiver_oid, rev).await?;
                }
            }
        }
        return Ok(());
    }

    if let Ok(acc_oid) = tx.get_object_id("accountId") {
        if let Ok(acc) = find_user_account(state, user_id, &acc_oid.to_hex()).await {
            let cur = doc_f64(&acc, "balance");
            let reverse_type = if tx_type == "income" { "expense" } else { "income" };
            let rev = calculate_new_balance(cur, amount, reverse_type);
            set_account_balance(state, user_id, acc_oid, rev).await?;
        }
    }
    Ok(())
}

async fn update_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateTransactionBody>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "transaction")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let old_tx = state
        .db
        .col("transactions")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Transaction not found"))?;

    let old_type = old_tx.get_str("type").unwrap_or("expense").to_string();
    let old_amount = doc_f64(&old_tx, "amount");
    let old_acc_id = get_id_string(&old_tx, "accountId").unwrap_or_default();
    let old_to_id = get_id_string(&old_tx, "toAccountId");
    let old_inv_action = old_tx.get_str("investmentAction").ok().map(|s| s.to_string());

    let new_amount = body.amount.unwrap_or(old_amount);
    if !new_amount.is_finite() || new_amount <= 0.0 {
        return Err(AppError::bad_request("Amount must be positive"));
    }

    let new_raw_type = body.tx_type.unwrap_or_else(|| old_type.clone());
    let new_acc_id = body
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| old_acc_id.clone());

    let new_to_id = match body.to_account_id {
        Some(ref s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(_) => None,
        None => old_to_id.clone(),
    };

    let new_inv_action_opt = match &body.investment_action {
        Some(Value::Null) => None,
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::String(_)) => None,
        Some(_) => return Err(AppError::bad_request("Invalid investmentAction")),
        None => old_inv_action.clone(),
    };

    let new_desc = match body.description {
        Some(d) => {
            let trimmed = d.trim();
            if trimmed.is_empty() {
                return Err(AppError::bad_request("Description cannot be empty"));
            }
            trimmed.to_string()
        }
        None => old_tx.get_str("description").unwrap_or("").to_string(),
    };

    let affects_balance = body.amount.is_some()
        || new_raw_type != old_type
        || new_acc_id != old_acc_id
        || new_to_id != old_to_id
        || new_inv_action_opt != old_inv_action;

    // Validate new account(s) up front before reversing old balances
    let target_acc = find_user_account(&state, &user.id, &new_acc_id).await?;
    let target_acc_oid = target_acc
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid account"))?;
    let target_acc_type = target_acc.get_str("type").unwrap_or("cash").to_string();

    let linked_old = if old_type == "transfer" {
        find_linked_transfer(&state, &user.id, &old_tx).await?
    } else {
        None
    };

    let mut set_doc = doc! {
        "description": &new_desc,
        "updatedAt": now_bson(),
    };
    let mut unset_doc = Document::new();

    if let Some(cur) = body.currency {
        set_doc.insert("currency", cur);
    }
    if let Some(d_str) = body.date {
        set_doc.insert("date", parse_bson_datetime(&d_str, "date")?);
    }
    if let Some(tags) = body.tags {
        set_doc.insert(
            "tags",
            Bson::Array(tags.into_iter().map(Bson::String).collect()),
        );
    }
    if let Some(cat_val) = body.category_id {
        if cat_val.is_null() || cat_val.as_str() == Some("") {
            unset_doc.insert("categoryId", "");
        } else if let Some(s) = cat_val.as_str() {
            set_doc.insert("categoryId", require_oid(s, "category")?);
        }
    }

    // Track Cloudinary cleanups on receipt / attachments replacement
    let old_attachments = extract_attachment_pairs(&old_tx);
    let mut removed_attachments: Vec<(String, Option<String>)> = Vec::new();
    if let Some(new_atts) = body.attachments {
        let new_ids: HashSet<String> = new_atts.iter().map(|a| a.public_id.clone()).collect();
        for (pid, rt) in old_attachments {
            if !new_ids.contains(&pid) {
                removed_attachments.push((pid, rt));
            }
        }
        set_doc.insert("attachments", attachments_to_bson(&new_atts));
    }

    let old_receipt_pid = old_tx.get_str("receiptPublicId").ok().map(|s| s.to_string());
    let mut removed_receipt_pid: Option<String> = None;
    if let Some(r_url) = body.receipt_url {
        if r_url.is_null() || r_url.as_str() == Some("") {
            unset_doc.insert("receiptUrl", "");
        } else if let Some(s) = r_url.as_str() {
            set_doc.insert("receiptUrl", s);
        }
    }
    if let Some(r_pid) = body.receipt_public_id {
        let next_pid = r_pid.as_str().map(str::trim).filter(|s| !s.is_empty());
        if let Some(prev) = &old_receipt_pid {
            if next_pid != Some(prev.as_str()) {
                removed_receipt_pid = Some(prev.clone());
            }
        }
        if let Some(s) = next_pid {
            set_doc.insert("receiptPublicId", s);
        } else {
            unset_doc.insert("receiptPublicId", "");
        }
    }

    if affects_balance {
        if new_raw_type == "transfer" {
            let dst_id = new_to_id
                .as_deref()
                .ok_or_else(|| AppError::bad_request("toAccountId is required for transfer"))?;
            if dst_id == new_acc_id {
                return Err(AppError::bad_request(
                    "Source and destination accounts must be different",
                ));
            }
            let dst_acc = find_user_account(&state, &user.id, dst_id).await?;
            let dst_oid = dst_acc
                .get_object_id("_id")
                .map_err(|_| AppError::internal("Invalid destination account"))?;

            // Reverse old balance first
            reverse_transaction_balance(&state, &user.id, &old_tx, linked_old.as_ref()).await?;

            // Re-fetch balances after reversal
            let src_fresh = find_user_account(&state, &user.id, &new_acc_id).await?;
            let dst_fresh = find_user_account(&state, &user.id, dst_id).await?;
            let (new_src_bal, new_dst_bal) = calculate_transfer(
                doc_f64(&src_fresh, "balance"),
                doc_f64(&dst_fresh, "balance"),
                new_amount,
            );
            set_account_balance(&state, &user.id, target_acc_oid, new_src_bal).await?;
            set_account_balance(&state, &user.id, dst_oid, new_dst_bal).await?;

            set_doc.insert("amount", to_dec128(new_amount));
            set_doc.insert("type", "transfer");
            set_doc.insert("accountId", target_acc_oid);
            set_doc.insert("toAccountId", dst_oid);
            unset_doc.insert("investmentAction", "");

            if let Some(linked) = &linked_old {
                let linked_oid = linked
                    .get_object_id("_id")
                    .map_err(|_| AppError::internal("Invalid linked transfer"))?;
                let mut linked_filter = user_active_filter(&user.id);
                linked_filter.insert("_id", linked_oid);
                let linked_desc = if new_desc.starts_with("Transfer from:") {
                    new_desc.clone()
                } else {
                    format!("Transfer from: {new_desc}")
                };
                state
                    .db
                    .col("transactions")
                    .update_one(
                        linked_filter,
                        doc! {
                            "$set": {
                                "amount": to_dec128(new_amount),
                                "accountId": dst_oid,
                                "toAccountId": target_acc_oid,
                                "description": linked_desc,
                                "updatedAt": now_bson(),
                            }
                        },
                    )
                    .await?;
            } else {
                // Converted from income/expense to transfer: create linked receiver leg
                let tx_in_id = ObjectId::new();
                let user_bson = user_id_bson(&user.id)?;
                let tx_date = set_doc
                    .get("date")
                    .cloned()
                    .or_else(|| old_tx.get("date").cloned())
                    .unwrap_or_else(|| Bson::DateTime(now_bson()));
                let tx_in = doc! {
                    "_id": tx_in_id,
                    "userId": user_bson,
                    "amount": to_dec128(new_amount),
                    "currency": dst_fresh.get_str("currency").unwrap_or("BDT"),
                    "date": tx_date,
                    "accountId": dst_oid,
                    "toAccountId": target_acc_oid,
                    "description": format!("Transfer from: {new_desc}"),
                    "type": "transfer",
                    "transferId": oid,
                    "tags": [],
                    "isDeleted": false,
                    "createdAt": now_bson(),
                    "updatedAt": now_bson(),
                };
                state.db.col("transactions").insert_one(tx_in).await?;
                set_doc.insert("transferId", tx_in_id);
            }
        } else {
            let (resolved_type, resolved_action) = normalize_non_transfer_tx(
                &target_acc_type,
                &new_raw_type,
                new_inv_action_opt.as_deref(),
            )?;

            // Reverse old balance first
            reverse_transaction_balance(&state, &user.id, &old_tx, linked_old.as_ref()).await?;

            // If converting away from transfer, delete linked leg
            if let Some(linked) = &linked_old {
                if let Ok(linked_oid) = linked.get_object_id("_id") {
                    let mut lf = user_active_filter(&user.id);
                    lf.insert("_id", linked_oid);
                    let _ = state.db.col("transactions").delete_one(lf).await;
                }
                unset_doc.insert("transferId", "");
                unset_doc.insert("toAccountId", "");
            }

            let fresh_acc = find_user_account(&state, &user.id, &new_acc_id).await?;
            let new_bal = calculate_new_balance(
                doc_f64(&fresh_acc, "balance"),
                new_amount,
                resolved_type,
            );
            set_account_balance(&state, &user.id, target_acc_oid, new_bal).await?;

            set_doc.insert("amount", to_dec128(new_amount));
            set_doc.insert("type", resolved_type);
            set_doc.insert("accountId", target_acc_oid);
            if let Some(act) = resolved_action {
                set_doc.insert("investmentAction", act);
            } else {
                unset_doc.insert("investmentAction", "");
            }
        }
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }

    let updated = state
        .db
        .col("transactions")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Transaction not found"))?;

    cleanup_attachment_pairs(&state, &removed_attachments).await;
    if let Some(pid) = removed_receipt_pid {
        let _ = destroy_cloudinary_asset(&state.http, &state.config, &pid, Some("image")).await;
    }

    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    Ok(Json(json!({
        "success": true,
        "transaction": serialize_transaction_populated(&updated, &accounts_map),
    })))
}

async fn delete_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "transaction")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let tx = state
        .db
        .col("transactions")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Transaction not found"))?;

    let linked_tx = if tx.get_str("type").unwrap_or("") == "transfer" {
        find_linked_transfer(&state, &user.id, &tx).await?
    } else {
        None
    };

    reverse_transaction_balance(&state, &user.id, &tx, linked_tx.as_ref()).await?;

    if let Some(linked) = &linked_tx {
        if let Ok(linked_oid) = linked.get_object_id("_id") {
            let mut lf = user_active_filter(&user.id);
            lf.insert("_id", linked_oid);
            let _ = state.db.col("transactions").delete_one(lf).await;
        }
    }
    state.db.col("transactions").delete_one(filter).await?;

    let atts = extract_attachment_pairs(&tx);
    cleanup_attachment_pairs(&state, &atts).await;
    if let Ok(r_pid) = tx.get_str("receiptPublicId") {
        if !r_pid.trim().is_empty() {
            let _ =
                destroy_cloudinary_asset(&state.http, &state.config, r_pid, Some("image")).await;
        }
    }

    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// 3. INVESTMENTS & INVESTMENT TRANSACTIONS
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInvestmentBody {
    asset_name: String,
    asset_type: Option<String>,
    quantity: f64,
    average_cost: f64,
    current_price: Option<f64>,
    currency: Option<String>,
    source_account_id: Option<String>,
    notes: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInvestmentBody {
    asset_name: Option<String>,
    asset_type: Option<String>,
    quantity: Option<f64>,
    average_cost: Option<f64>,
    current_price: Option<f64>,
    currency: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInvestmentTxBody {
    #[serde(rename = "type")]
    tx_type: String,
    quantity: Option<f64>,
    price: Option<f64>,
    unit_price: Option<f64>,
    fee: Option<f64>,
    fees: Option<f64>,
    date: Option<String>,
    notes: Option<String>,
    cash_account_id: Option<String>,
    account_id: Option<String>,
}

fn serialize_investment(doc: &Document) -> Value {
    let mut val = doc_to_json(doc);
    if let Some(obj) = val.as_object_mut() {
        obj.insert("quantity".to_string(), json!(doc_f64(doc, "quantity")));
        obj.insert("averageCost".to_string(), json!(doc_f64(doc, "averageCost")));
        obj.insert("currentPrice".to_string(), json!(doc_f64(doc, "currentPrice")));
    }
    val
}

fn serialize_investment_tx(
    doc: &Document,
    investments_map: Option<&HashMap<String, Document>>,
    accounts_map: Option<&HashMap<String, Document>>,
) -> Value {
    let mut val = doc_to_json(doc);
    if let Some(obj) = val.as_object_mut() {
        obj.insert("quantity".to_string(), json!(doc_f64(doc, "quantity")));
        obj.insert("unitPrice".to_string(), json!(doc_f64(doc, "unitPrice")));
        obj.insert("fees".to_string(), json!(doc_f64(doc, "fees")));
        obj.insert("amount".to_string(), json!(doc_f64(doc, "amount")));

        if let Some(inv_map) = investments_map {
            if let Some(inv_id) = get_id_string(doc, "investmentId") {
                if let Some(inv) = inv_map.get(&inv_id) {
                    obj.insert(
                        "investmentId".to_string(),
                        json!({
                            "_id": inv_id,
                            "assetName": inv.get_str("assetName").unwrap_or(""),
                            "assetType": inv.get_str("assetType").unwrap_or("Stock"),
                            "currency": inv.get_str("currency").unwrap_or("BDT"),
                        }),
                    );
                }
            }
        }
        if let Some(acc_map) = accounts_map {
            if let Some(acc_id) = get_id_string(doc, "accountId") {
                if let Some(acc) = acc_map.get(&acc_id) {
                    obj.insert("accountId".to_string(), account_summary_json(acc));
                }
            }
        }
    }
    val
}

async fn list_investments(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Value>> {
    let inv_cursor = state
        .db
        .col("investments")
        .find(user_active_filter(&user.id))
        .sort(doc! { "createdAt": -1 })
        .await?;
    let investments: Vec<Document> = inv_cursor.try_collect().await?;

    let mut inv_map = HashMap::with_capacity(investments.len());
    for inv in &investments {
        if let Some(id) = get_id_string(inv, "_id") {
            inv_map.insert(id, inv.clone());
        }
    }

    let itx_cursor = state
        .db
        .col("investmenttransactions")
        .find(oid_or_str_doc("userId", &user.id))
        .sort(doc! { "date": -1, "createdAt": -1 })
        .limit(100)
        .await?;
    let itxs: Vec<Document> = itx_cursor.try_collect().await?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;

    let ser_invs: Vec<Value> = investments.iter().map(serialize_investment).collect();
    let ser_itxs: Vec<Value> = itxs
        .iter()
        .map(|d| serialize_investment_tx(d, Some(&inv_map), Some(&accounts_map)))
        .collect();

    Ok(Json(json!({
        "success": true,
        "investments": ser_invs,
        "investmentTransactions": ser_itxs,
    })))
}

async fn create_investment(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateInvestmentBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let asset_name = body.asset_name.trim();
    if asset_name.is_empty() || asset_name.len() > 120 {
        return Err(AppError::bad_request(
            "Asset name must be between 1 and 120 characters",
        ));
    }
    let asset_type = body.asset_type.as_deref().unwrap_or("Stock");
    if !ASSET_TYPES.contains(&asset_type) {
        return Err(AppError::bad_request("Invalid assetType"));
    }
    if !body.quantity.is_finite() || body.quantity <= 0.0 {
        return Err(AppError::bad_request("Quantity must be positive"));
    }
    if !body.average_cost.is_finite() || body.average_cost < 0.0 {
        return Err(AppError::bad_request("Unit cost cannot be negative"));
    }
    let current_price = body.current_price.unwrap_or(body.average_cost);
    if !current_price.is_finite() || current_price < 0.0 {
        return Err(AppError::bad_request("Current price cannot be negative"));
    }
    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 10)
        .unwrap_or("BDT");

    let total_cost = to_decimal((body.quantity * body.average_cost * 100.0).round() as i64);
    let mut linked_acc_oid: Option<ObjectId> = None;

    if let Some(src_id) = body
        .source_account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let account = find_user_account(&state, &user.id, src_id).await?;
        let acc_oid = account
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid source account"))?;
        if total_cost > 0.0 {
            let new_bal =
                calculate_new_balance(doc_f64(&account, "balance"), total_cost, "expense");
            set_account_balance(&state, &user.id, acc_oid, new_bal).await?;
        }
        linked_acc_oid = Some(acc_oid);
    }

    let user_bson = user_id_bson(&user.id)?;
    let now = now_bson();
    let inv_id = ObjectId::new();
    let inv_doc = doc! {
        "_id": inv_id,
        "userId": user_bson.clone(),
        "assetName": asset_name,
        "assetType": asset_type,
        "quantity": to_dec128(body.quantity),
        "averageCost": to_dec128(body.average_cost),
        "currentPrice": to_dec128(current_price),
        "currency": currency,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    state.db.col("investments").insert_one(inv_doc.clone()).await?;

    let mut itx_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_bson,
        "investmentId": inv_id,
        "type": "BUY",
        "quantity": to_dec128(body.quantity),
        "unitPrice": to_dec128(body.average_cost),
        "fees": to_dec128(0.0),
        "amount": to_dec128(total_cost),
        "currency": currency,
        "date": now,
        "notes": body.notes.as_deref().unwrap_or("Initial holding position"),
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(acc_oid) = linked_acc_oid {
        itx_doc.insert("accountId", acc_oid);
    }
    state
        .db
        .col("investmenttransactions")
        .insert_one(itx_doc)
        .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "investment": serialize_investment(&inv_doc),
        })),
    ))
}

async fn get_investment(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "investment")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let inv = state
        .db
        .col("investments")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Holding not found"))?;

    let mut tx_filter = oid_or_str_doc("userId", &user.id);
    tx_filter.insert("investmentId", oid);
    let cursor = state
        .db
        .col("investmenttransactions")
        .find(tx_filter)
        .sort(doc! { "date": -1, "createdAt": -1 })
        .await?;
    let txs: Vec<Document> = cursor.try_collect().await?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    let ser_txs: Vec<Value> = txs
        .iter()
        .map(|d| serialize_investment_tx(d, None, Some(&accounts_map)))
        .collect();

    Ok(Json(json!({
        "success": true,
        "investment": serialize_investment(&inv),
        "transactions": ser_txs,
    })))
}

async fn update_investment(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateInvestmentBody>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "investment")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);

    let mut set_doc = doc! { "updatedAt": now_bson() };
    if let Some(raw_name) = body.asset_name {
        let name = raw_name.trim();
        if name.is_empty() || name.len() > 120 {
            return Err(AppError::bad_request("Invalid assetName"));
        }
        set_doc.insert("assetName", name);
    }
    if let Some(at) = body.asset_type {
        if !ASSET_TYPES.contains(&at.as_str()) {
            return Err(AppError::bad_request("Invalid assetType"));
        }
        set_doc.insert("assetType", at);
    }
    if let Some(q) = body.quantity {
        if !q.is_finite() || q < 0.0 {
            return Err(AppError::bad_request("Quantity cannot be negative"));
        }
        set_doc.insert("quantity", to_dec128(q));
    }
    if let Some(c) = body.average_cost {
        if !c.is_finite() || c < 0.0 {
            return Err(AppError::bad_request("Average cost cannot be negative"));
        }
        set_doc.insert("averageCost", to_dec128(c));
    }
    if let Some(p) = body.current_price {
        if !p.is_finite() || p < 0.0 {
            return Err(AppError::bad_request("Price cannot be negative"));
        }
        set_doc.insert("currentPrice", to_dec128(p));
    }
    if let Some(cur) = body.currency {
        let trimmed = cur.trim();
        if trimmed.is_empty() || trimmed.len() > 10 {
            return Err(AppError::bad_request("Invalid currency"));
        }
        set_doc.insert("currency", trimmed);
    }

    let updated = state
        .db
        .col("investments")
        .find_one_and_update(filter, doc! { "$set": set_doc })
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Holding not found"))?;

    Ok(Json(json!({
        "success": true,
        "investment": serialize_investment(&updated),
    })))
}

async fn delete_investment(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "investment")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let res = state.db.col("investments").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Holding not found"));
    }

    let mut tx_filter = oid_or_str_doc("userId", &user.id);
    tx_filter.insert("investmentId", oid);
    let _ = state.db.col("investmenttransactions").delete_many(tx_filter).await;

    Ok(Json(json!({ "success": true })))
}

async fn list_investment_transactions(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "investment")?;
    let mut inv_filter = user_active_filter(&user.id);
    inv_filter.insert("_id", oid);
    if state.db.col("investments").find_one(inv_filter).await?.is_none() {
        return Err(AppError::not_found("Holding not found"));
    }

    let mut tx_filter = oid_or_str_doc("userId", &user.id);
    tx_filter.insert("investmentId", oid);
    let cursor = state
        .db
        .col("investmenttransactions")
        .find(tx_filter)
        .sort(doc! { "date": -1, "createdAt": -1 })
        .await?;
    let txs: Vec<Document> = cursor.try_collect().await?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    let ser: Vec<Value> = txs
        .iter()
        .map(|d| serialize_investment_tx(d, None, Some(&accounts_map)))
        .collect();

    Ok(Json(json!({
        "success": true,
        "transactions": ser,
    })))
}

async fn create_investment_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<CreateInvestmentTxBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let inv_oid = require_oid(&id, "investment")?;
    let mut inv_filter = user_active_filter(&user.id);
    inv_filter.insert("_id", inv_oid);
    let holding = state
        .db
        .col("investments")
        .find_one(inv_filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Holding not found"))?;

    let prev_qty = doc_f64(&holding, "quantity");
    let prev_avg_cost = doc_f64(&holding, "averageCost");
    let quantity = body.quantity.unwrap_or(1.0);
    let price = body.price.or(body.unit_price).unwrap_or(0.0);
    let fee = body.fee.or(body.fees).unwrap_or(0.0);

    if !quantity.is_finite() || quantity < 0.0 || !price.is_finite() || price < 0.0 || !fee.is_finite() || fee < 0.0 {
        return Err(AppError::bad_request(
            "quantity, price, and fee must be non-negative finite numbers",
        ));
    }

    let mut new_qty = prev_qty;
    let mut new_avg_cost = prev_avg_cost;
    let mut new_current_price = doc_f64(&holding, "currentPrice");
    let total_amount: f64;

    match body.tx_type.as_str() {
        "BUY" => {
            if quantity <= 0.0 {
                return Err(AppError::bad_request("Quantity must be positive for BUY"));
            }
            let gross_cents = (quantity * price * 100.0).round() as i64 + to_cents(fee);
            total_amount = to_decimal(gross_cents);
            new_qty = prev_qty + quantity;
            new_avg_cost = if new_qty > 0.0 {
                (prev_qty * prev_avg_cost + quantity * price) / new_qty
            } else {
                price
            };
            new_current_price = price;
        }
        "SELL" => {
            if quantity <= 0.0 || quantity > prev_qty + 1e-8 {
                return Err(AppError::bad_request(
                    "Sell quantity exceeds current holding quantity",
                ));
            }
            let net_cents = ((quantity * price * 100.0).round() as i64 - to_cents(fee)).max(0);
            total_amount = to_decimal(net_cents);
            new_qty = (prev_qty - quantity).max(0.0);
            if price > 0.0 {
                new_current_price = price;
            }
        }
        "DIVIDEND" => {
            let eff_qty = if quantity > 0.0 { quantity } else { 1.0 };
            let div_cents = (to_cents(price * eff_qty) - to_cents(fee)).max(0);
            total_amount = to_decimal(div_cents);
            if total_amount <= 0.0 {
                return Err(AppError::bad_request("Dividend amount must be positive"));
            }
        }
        "FEE" => {
            let fee_cents = to_cents(if fee > 0.0 { fee } else { price });
            total_amount = to_decimal(fee_cents);
            if total_amount <= 0.0 {
                return Err(AppError::bad_request("Fee amount must be positive"));
            }
        }
        "SPLIT" => {
            if quantity <= 0.0 {
                return Err(AppError::bad_request("Split ratio must be positive"));
            }
            total_amount = 0.0;
            new_qty = prev_qty * quantity;
            new_avg_cost = prev_avg_cost / quantity;
            new_current_price /= quantity;
        }
        _ => return Err(AppError::bad_request("Invalid investment transaction type")),
    }

    let account_id_str = body
        .cash_account_id
        .as_deref()
        .or(body.account_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut linked_acc_oid: Option<ObjectId> = None;
    if let Some(acc_id) = account_id_str {
        let account = find_user_account(&state, &user.id, acc_id).await?;
        let acc_oid = account
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid cash account"))?;
        if total_amount > 0.0 {
            let bal_dir = if body.tx_type == "SELL" || body.tx_type == "DIVIDEND" {
                "income"
            } else {
                "expense"
            };
            let new_bal =
                calculate_new_balance(doc_f64(&account, "balance"), total_amount, bal_dir);
            set_account_balance(&state, &user.id, acc_oid, new_bal).await?;
        }
        linked_acc_oid = Some(acc_oid);
    }

    let now = now_bson();
    let updated_holding = state
        .db
        .col("investments")
        .find_one_and_update(
            inv_filter,
            doc! {
                "$set": {
                    "quantity": to_dec128_str(&format!("{new_qty:.6}")),
                    "averageCost": to_dec128_str(&format!("{new_avg_cost:.4}")),
                    "currentPrice": to_dec128(new_current_price),
                    "updatedAt": now,
                }
            },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Holding not found"))?;

    let tx_date = match body.date.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(d) => parse_bson_datetime(d, "date")?,
        None => now,
    };

    let mut itx_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_id_bson(&user.id)?,
        "investmentId": inv_oid,
        "type": &body.tx_type,
        "quantity": to_dec128(quantity),
        "unitPrice": to_dec128(price),
        "fees": to_dec128(fee),
        "amount": to_dec128(total_amount),
        "currency": holding.get_str("currency").unwrap_or("BDT"),
        "date": tx_date,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(acc_oid) = linked_acc_oid {
        itx_doc.insert("accountId", acc_oid);
    }
    if let Some(notes) = body.notes.as_deref().filter(|s| !s.trim().is_empty()) {
        itx_doc.insert("notes", notes);
    }

    state
        .db
        .col("investmenttransactions")
        .insert_one(itx_doc.clone())
        .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "investment": serialize_investment(&updated_holding),
            "transaction": serialize_investment_tx(&itx_doc, None, None),
        })),
    ))
}

async fn delete_investment_transaction(
    State(state): State<AppState>,
    user: AuthUser,
    Path(tx_id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&tx_id, "investment transaction")?;
    let mut filter = oid_or_str_doc("userId", &user.id);
    filter.insert("_id", oid);

    let itx = state
        .db
        .col("investmenttransactions")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Investment transaction not found"))?;

    let tx_type = itx.get_str("type").unwrap_or("");
    let amount = doc_f64(&itx, "amount");
    let qty = doc_f64(&itx, "quantity");

    // Reverse cash account balance if linked
    if let Ok(acc_oid) = itx.get_object_id("accountId") {
        if amount > 0.0 {
            if let Ok(acc) = find_user_account(&state, &user.id, &acc_oid.to_hex()).await {
                let rev_dir = if tx_type == "SELL" || tx_type == "DIVIDEND" {
                    "expense"
                } else {
                    "income"
                };
                let new_bal = calculate_new_balance(doc_f64(&acc, "balance"), amount, rev_dir);
                set_account_balance(&state, &user.id, acc_oid, new_bal).await?;
            }
        }
    }

    // Reverse holding quantity for BUY/SELL
    if let Ok(inv_oid) = itx.get_object_id("investmentId") {
        let mut inv_filter = user_active_filter(&user.id);
        inv_filter.insert("_id", inv_oid);
        if let Ok(Some(holding)) = state.db.col("investments").find_one(inv_filter.clone()).await {
            let cur_qty = doc_f64(&holding, "quantity");
            let next_qty = match tx_type {
                "BUY" => Some((cur_qty - qty).max(0.0)),
                "SELL" => Some(cur_qty + qty),
                _ => None,
            };
            if let Some(q) = next_qty {
                let _ = state
                    .db
                    .col("investments")
                    .update_one(
                        inv_filter,
                        doc! { "$set": { "quantity": to_dec128_str(&format!("{q:.6}")), "updatedAt": now_bson() } },
                    )
                    .await;
            }
        }
    }

    state.db.col("investmenttransactions").delete_one(filter).await?;
    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// 4. DEBTS
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListDebtsQuery {
    #[serde(rename = "type")]
    debt_type: Option<String>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDebtBody {
    #[serde(rename = "type")]
    debt_type: String,
    name: String,
    principal_amount: f64,
    outstanding_amount: Option<f64>,
    currency: Option<String>,
    interest_rate: Option<f64>,
    due_date: Option<String>,
    notes: Option<String>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DebtPaymentInput {
    amount: f64,
    date: Option<String>,
    notes: Option<String>,
    account_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDebtBody {
    #[serde(rename = "type")]
    debt_type: Option<String>,
    name: Option<String>,
    principal_amount: Option<f64>,
    outstanding_amount: Option<f64>,
    currency: Option<String>,
    interest_rate: Option<f64>,
    due_date: Option<Value>,
    notes: Option<String>,
    status: Option<String>,
    payment: Option<DebtPaymentInput>,
}

async fn list_debts(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListDebtsQuery>,
) -> AppResult<Json<Value>> {
    let mut filter = user_active_filter(&user.id);
    if let Some(t) = q.debt_type.as_deref().filter(|s| !s.is_empty()) {
        filter.insert("type", t);
    }
    if let Some(s) = q.status.as_deref().filter(|s| !s.is_empty()) {
        filter.insert("status", s);
    }
    let cursor = state
        .db
        .col("debts")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    Ok(Json(json!({
        "success": true,
        "debts": docs_to_json(&docs),
    })))
}

async fn create_debt(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateDebtBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    if body.debt_type != "OWED_BY_ME" && body.debt_type != "OWED_TO_ME" {
        return Err(AppError::bad_request(
            "Debt type must be OWED_BY_ME or OWED_TO_ME",
        ));
    }
    let name = body.name.trim();
    if name.is_empty() || name.len() > 160 {
        return Err(AppError::bad_request("Debt name is required"));
    }
    if !body.principal_amount.is_finite() || body.principal_amount <= 0.0 {
        return Err(AppError::bad_request("principalAmount must be positive"));
    }
    let outstanding = body.outstanding_amount.unwrap_or(body.principal_amount);
    if !outstanding.is_finite() || outstanding < 0.0 {
        return Err(AppError::bad_request(
            "outstandingAmount cannot be negative",
        ));
    }
    let status = body.status.as_deref().unwrap_or("Active");
    if !["Active", "Paid", "Forgiven"].contains(&status) {
        return Err(AppError::bad_request("Invalid debt status"));
    }

    let now = now_bson();
    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_id_bson(&user.id)?,
        "type": &body.debt_type,
        "name": name,
        "principalAmount": to_dec128(body.principal_amount),
        "outstandingAmount": to_dec128(outstanding),
        "currency": body.currency.as_deref().unwrap_or("BDT"),
        "payments": [],
        "status": status,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };
    if let Some(ir) = body.interest_rate {
        doc.insert("interestRate", ir);
    }
    if let Some(dd) = body.due_date.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("dueDate", parse_bson_datetime(dd, "dueDate")?);
    }
    if let Some(notes) = body.notes {
        doc.insert("notes", notes);
    }

    state.db.col("debts").insert_one(doc.clone()).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "debt": doc_to_json(&doc),
        })),
    ))
}

async fn update_debt(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateDebtBody>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "debt")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let existing = state
        .db
        .col("debts")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Debt not found"))?;

    let mut set_doc = doc! { "updatedAt": now_bson() };
    let mut unset_doc = Document::new();
    let mut push_doc = Document::new();

    if let Some(t) = body.debt_type {
        if t != "OWED_BY_ME" && t != "OWED_TO_ME" {
            return Err(AppError::bad_request("Invalid debt type"));
        }
        set_doc.insert("type", t);
    }
    if let Some(raw_name) = body.name {
        let name = raw_name.trim();
        if name.is_empty() || name.len() > 160 {
            return Err(AppError::bad_request("Debt name cannot be empty"));
        }
        set_doc.insert("name", name);
    }
    if let Some(p) = body.principal_amount {
        if !p.is_finite() || p <= 0.0 {
            return Err(AppError::bad_request("principalAmount must be positive"));
        }
        set_doc.insert("principalAmount", to_dec128(p));
    }
    if let Some(o) = body.outstanding_amount {
        if !o.is_finite() || o < 0.0 {
            return Err(AppError::bad_request(
                "outstandingAmount cannot be negative",
            ));
        }
        set_doc.insert("outstandingAmount", to_dec128(o));
    }
    if let Some(cur) = body.currency {
        set_doc.insert("currency", cur);
    }
    if let Some(ir) = body.interest_rate {
        set_doc.insert("interestRate", ir);
    }
    if let Some(dd_val) = body.due_date {
        if dd_val.is_null() || dd_val.as_str() == Some("") {
            unset_doc.insert("dueDate", "");
        } else if let Some(s) = dd_val.as_str() {
            set_doc.insert("dueDate", parse_bson_datetime(s, "dueDate")?);
        }
    }
    if let Some(notes) = body.notes {
        set_doc.insert("notes", notes);
    }
    if let Some(st) = body.status {
        if !["Active", "Paid", "Forgiven"].contains(&st.as_str()) {
            return Err(AppError::bad_request("Invalid debt status"));
        }
        set_doc.insert("status", st);
    }

    if let Some(pay) = body.payment {
        if !pay.amount.is_finite() || pay.amount <= 0.0 {
            return Err(AppError::bad_request("Payment amount must be positive"));
        }
        let cur_out = doc_f64(&existing, "outstandingAmount");
        let new_out = calculate_new_balance(cur_out, pay.amount, "expense").max(0.0);
        set_doc.insert("outstandingAmount", to_dec128(new_out));
        if to_cents(new_out) <= 0 {
            set_doc.insert("status", "Paid");
        }
        let pay_date = match pay.date.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(d) => parse_bson_datetime(d, "payment.date")?,
            None => now_bson(),
        };
        let mut payment_entry = doc! {
            "_id": ObjectId::new(),
            "date": pay_date,
            "amount": to_dec128(pay.amount),
        };
        if let Some(n) = pay.notes.as_deref().filter(|s| !s.trim().is_empty()) {
            payment_entry.insert("notes", n);
        }
        push_doc.insert("payments", payment_entry);

        if let Some(acc_id) = pay.account_id.as_deref().filter(|s| !s.trim().is_empty()) {
            let acc = find_user_account(&state, &user.id, acc_id).await?;
            let acc_oid = acc
                .get_object_id("_id")
                .map_err(|_| AppError::internal("Invalid account"))?;
            let debt_type = existing.get_str("type").unwrap_or("OWED_BY_ME");
            let tx_type = if debt_type == "OWED_TO_ME" {
                "income"
            } else {
                "expense"
            };
            let new_bal = calculate_new_balance(doc_f64(&acc, "balance"), pay.amount, tx_type);
            set_account_balance(&state, &user.id, acc_oid, new_bal).await?;

            let now = now_bson();
            let debt_name = existing.get_str("name").unwrap_or("Debt");
            let tx_doc = doc! {
                "_id": ObjectId::new(),
                "userId": user_id_bson(&user.id)?,
                "amount": to_dec128(pay.amount),
                "currency": existing.get_str("currency").unwrap_or("BDT"),
                "date": pay_date,
                "accountId": acc_oid,
                "description": format!("Debt payment: {debt_name}"),
                "type": tx_type,
                "tags": ["debt"],
                "isDeleted": false,
                "createdAt": now,
                "updatedAt": now,
            };
            state.db.col("transactions").insert_one(tx_doc).await?;
        }
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }
    if !push_doc.is_empty() {
        update_doc.insert("$push", push_doc);
    }

    let updated = state
        .db
        .col("debts")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Debt not found"))?;

    Ok(Json(json!({
        "success": true,
        "debt": doc_to_json(&updated),
    })))
}

async fn delete_debt(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "debt")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let res = state.db.col("debts").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Debt not found"));
    }
    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// 5. FINANCIAL REMINDERS
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListRemindersQuery {
    category: Option<String>,
    status: Option<String>,
    date_range: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PayReminderBody {
    amount_paid: Option<f64>,
    actual_amount: Option<f64>,
    transaction_account_id: Option<String>,
    account_id: Option<String>,
    create_transaction_record: Option<bool>,
    record_transaction: Option<bool>,
    paid_date: Option<String>,
    notes: Option<String>,
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_y, next_m) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(next_y, next_m, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

fn add_months_clamped(dt: DateTime<Utc>, months: i32) -> DateTime<Utc> {
    let total_months = dt.year() * 12 + (dt.month0() as i32) + months;
    let new_year = total_months.div_euclid(12);
    let new_month0 = total_months.rem_euclid(12) as u32;
    let new_month = new_month0 + 1;
    let max_day = days_in_month(new_year, new_month);
    let new_day = dt.day().min(max_day);
    let date = NaiveDate::from_ymd_opt(new_year, new_month, new_day).unwrap_or_else(|| dt.date_naive());
    Utc.from_utc_datetime(&date.and_time(dt.time()))
}

fn calculate_next_due_date(current: DateTime<Utc>, frequency: &str, interval: i32) -> DateTime<Utc> {
    let iv = interval.max(1) as i64;
    match frequency {
        "daily" | "custom" | "custom_days" => current + ChronoDuration::days(iv),
        "weekly" => current + ChronoDuration::days(7 * iv),
        "biweekly" => current + ChronoDuration::days(14 * iv),
        "monthly" => add_months_clamped(current, interval.max(1)),
        "quarterly" => add_months_clamped(current, 3 * interval.max(1)),
        "semi_annually" => add_months_clamped(current, 6 * interval.max(1)),
        "yearly" => add_months_clamped(current, 12 * interval.max(1)),
        _ => current,
    }
}

fn apply_due_time(dt: DateTime<Utc>, due_time: Option<&str>, tz: &str) -> DateTime<Utc> {
    let (h, m) = if let Some(t) = due_time.map(str::trim).filter(|s| !s.is_empty()) {
        let parts: Vec<&str> = t.split(':').collect();
        if parts.len() == 2 {
            let hh = parts[0].parse::<u32>().ok().filter(|&x| x < 24);
            let mm = parts[1].parse::<u32>().ok().filter(|&x| x < 60);
            match (hh, mm) {
                (Some(h), Some(m)) => (h, m),
                _ => (9, 0),
            }
        } else {
            (9, 0)
        }
    } else {
        (9, 0)
    };
    let local_date = to_local_dt(dt, tz).date_naive();
    local_date_time_to_utc(tz, local_date, h, m)
}

fn normalize_channels(val: Option<&Value>) -> Vec<String> {
    match val {
        Some(Value::Array(arr)) => {
            let list: Vec<String> = arr
                .iter()
                .filter_map(|v| v.as_str())
                .filter(|s| ["in-app", "push", "email"].contains(s))
                .map(|s| s.to_string())
                .collect();
            if list.is_empty() {
                vec!["in-app".to_string(), "push".to_string()]
            } else {
                list
            }
        }
        Some(Value::Object(obj)) => {
            let mut list = Vec::new();
            if obj.get("inApp").and_then(|v| v.as_bool()) != Some(false) {
                list.push("in-app".to_string());
            }
            if obj.get("push").and_then(|v| v.as_bool()) == Some(true) {
                list.push("push".to_string());
            }
            if obj.get("email").and_then(|v| v.as_bool()) == Some(true) {
                list.push("email".to_string());
            }
            list
        }
        _ => vec!["in-app".to_string(), "push".to_string()],
    }
}

async fn sync_scheduled_reminders(state: &AppState, reminder: &Document) -> AppResult<()> {
    let user_bson = reminder
        .get("userId")
        .cloned()
        .unwrap_or_else(|| Bson::Null);
    let rem_oid = reminder
        .get_object_id("_id")
        .map_err(|_| AppError::internal("Invalid financial reminder ID"))?;

    state
        .db
        .col("reminders")
        .delete_many(doc! {
            "userId": &user_bson,
            "entityType": "FinancialReminder",
            "entityId": rem_oid,
            "status": "pending",
        })
        .await?;

    if reminder.get_str("status").unwrap_or("active") != "active" {
        return Ok(());
    }

    let Some(due_dt) = doc_date_chrono(reminder, "nextDueDate") else {
        return Ok(());
    };
    let due_time = reminder.get_str("dueTime").ok();
    let advance_days: Vec<i64> = reminder
        .get_array("advanceDays")
        .ok()
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_i64().or_else(|| b.as_i32().map(|i| i as i64)))
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| vec![0]);

    let has_push = reminder
        .get_array("notificationChannels")
        .ok()
        .map(|arr| arr.iter().any(|b| b.as_str() == Some("push")))
        .unwrap_or(false);
    let notif_type = if has_push { "push" } else { "in-app" };
    let category = reminder.get_str("category").unwrap_or("custom");
    let title = reminder.get_str("title").unwrap_or("");
    let cutoff = Utc::now() - ChronoDuration::minutes(15);
    let now = now_bson();

    let mut to_insert = Vec::new();
    let tz = match get_id_string(reminder, "userId") {
        Some(uid) => get_user_timezone_or_default(&state.db, &uid).await,
        None => "UTC".to_string(),
    };
    for days_before in advance_days {
        let target = apply_due_time(due_dt - ChronoDuration::days(days_before), due_time, &tz);
        if target > cutoff {
            to_insert.push(doc! {
                "_id": ObjectId::new(),
                "userId": &user_bson,
                "entityType": "FinancialReminder",
                "entityId": rem_oid,
                "remindAt": BsonDateTime::from_millis(target.timestamp_millis()),
                "status": "pending",
                "notificationType": notif_type,
                "metadata": {
                    "daysBefore": days_before,
                    "isAdvance": days_before > 0,
                    "category": category,
                    "title": title,
                },
                "createdAt": now,
                "updatedAt": now,
            });
        }
    }

    if !to_insert.is_empty() {
        state.db.col("reminders").insert_many(to_insert).await?;
    }
    Ok(())
}

fn serialize_financial_reminder(
    doc: &Document,
    accounts_map: &HashMap<String, Document>,
) -> Value {
    let mut val = doc_to_json(doc);
    if let Some(obj) = val.as_object_mut() {
        if let Some(acc_id) = get_id_string(doc, "accountId") {
            if let Some(acc) = accounts_map.get(&acc_id) {
                obj.insert(
                    "accountId".to_string(),
                    json!({
                        "_id": acc_id,
                        "name": acc.get_str("name").unwrap_or(""),
                        "currency": acc.get_str("currency").unwrap_or("BDT"),
                        "balance": doc_f64(acc, "balance"),
                    }),
                );
            }
        }
    }
    val
}

async fn verify_linked_entity(
    state: &AppState,
    user_id: &str,
    entity_type: &str,
    entity_id: &str,
) -> AppResult<ObjectId> {
    let oid = require_oid(entity_id, "linkedEntityId")?;
    let col_name = match entity_type {
        "Account" => "accounts",
        "Investment" => "investments",
        "Debt" => "debts",
        "Goal" => "goals",
        "Transaction" => "transactions",
        "Subscription" => "subscriptions",
        _ => return Err(AppError::bad_request("Invalid linkedEntityType")),
    };
    let mut filter = oid_or_str_doc("userId", user_id);
    filter.insert("_id", oid);
    if col_name != "goals" && col_name != "subscriptions" {
        filter.insert("isDeleted", doc! { "$ne": true });
    }
    if state.db.col(col_name).find_one(filter).await?.is_none() {
        return Err(AppError::forbidden(format!(
            "Unauthorized linked {entity_type}"
        )));
    }
    Ok(oid)
}

async fn list_reminders(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListRemindersQuery>,
) -> AppResult<Json<Value>> {
    let mut filter = user_active_filter(&user.id);
    if let Some(cat) = q.category.as_deref().filter(|s| !s.is_empty() && *s != "all") {
        filter.insert("category", cat);
    }
    if let Some(st) = q.status.as_deref().filter(|s| !s.is_empty() && *s != "all") {
        filter.insert("status", st);
    }

    let now = Utc::now();
    let today_start = Utc
        .from_utc_datetime(&now.date_naive().and_hms_opt(0, 0, 0).unwrap());
    let today_end = Utc
        .from_utc_datetime(&now.date_naive().and_hms_opt(23, 59, 59).unwrap())
        + ChronoDuration::milliseconds(999);

    match q.date_range.as_deref() {
        Some("today") => {
            filter.insert(
                "nextDueDate",
                doc! {
                    "$gte": BsonDateTime::from_millis(today_start.timestamp_millis()),
                    "$lte": BsonDateTime::from_millis(today_end.timestamp_millis()),
                },
            );
            if q.status.is_none() {
                filter.insert("status", "active");
            }
        }
        Some("overdue") => {
            filter.insert(
                "nextDueDate",
                doc! { "$lt": BsonDateTime::from_millis(today_start.timestamp_millis()) },
            );
            filter.insert("status", "active");
        }
        Some("upcoming_7") => {
            let end = now + ChronoDuration::days(7);
            filter.insert(
                "nextDueDate",
                doc! {
                    "$gte": BsonDateTime::from_millis(today_start.timestamp_millis()),
                    "$lte": BsonDateTime::from_millis(end.timestamp_millis()),
                },
            );
            if q.status.is_none() {
                filter.insert("status", "active");
            }
        }
        Some("upcoming_30") => {
            let end = now + ChronoDuration::days(30);
            filter.insert(
                "nextDueDate",
                doc! {
                    "$gte": BsonDateTime::from_millis(today_start.timestamp_millis()),
                    "$lte": BsonDateTime::from_millis(end.timestamp_millis()),
                },
            );
            if q.status.is_none() {
                filter.insert("status", "active");
            }
        }
        Some("completed") => {
            filter.insert("status", "completed");
        }
        _ => {}
    }

    let cursor = state
        .db
        .col("financialreminders")
        .find(filter)
        .sort(doc! { "nextDueDate": 1 })
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    let serialized: Vec<Value> = docs
        .iter()
        .map(|d| serialize_financial_reminder(d, &accounts_map))
        .collect();

    Ok(Json(json!({
        "success": true,
        "reminders": serialized,
    })))
}

async fn create_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<Value>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let title = body
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 120)
        .ok_or_else(|| AppError::bad_request("Title is required (max 120 chars)"))?;

    let category = body
        .get("category")
        .and_then(|v| v.as_str())
        .filter(|s| REMINDER_CATEGORIES.contains(s))
        .ok_or_else(|| AppError::bad_request("Invalid financial reminder category"))?;

    let due_date_raw = body
        .get("dueDate")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AppError::bad_request("dueDate is required"))?;
    let parsed_due = parse_datetime_str(due_date_raw)
        .ok_or_else(|| AppError::bad_request("Invalid dueDate"))?;
    let due_time = body
        .get("dueTime")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let user_tz = get_user_timezone_or_default(&state.db, &user.id).await;
    let due_dt = apply_due_time(parsed_due, due_time, &user_tz);

    let recurrence = body
        .get("recurrence")
        .and_then(|v| v.as_str())
        .unwrap_or("none");
    if !REMINDER_RECURRENCES.contains(&recurrence) {
        return Err(AppError::bad_request("Invalid recurrence frequency"));
    }
    let recurrence_interval = body
        .get("recurrenceInterval")
        .and_then(|v| v.as_i64())
        .unwrap_or(1)
        .max(1) as i32;

    let mut acc_oid: Option<ObjectId> = None;
    if let Some(acc_str) = body
        .get("accountId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let acc = find_user_account(&state, &user.id, acc_str).await?;
        acc_oid = acc.get_object_id("_id").ok();
    }

    let linked_obj = body.get("linkedEntity").and_then(|v| v.as_object());
    let linked_type = body
        .get("linkedEntityType")
        .and_then(|v| v.as_str())
        .or_else(|| linked_obj.and_then(|o| o.get("entityType").and_then(|v| v.as_str())));
    let linked_id_str = body
        .get("linkedEntityId")
        .and_then(|v| v.as_str())
        .or_else(|| linked_obj.and_then(|o| o.get("entityId").and_then(|v| v.as_str())))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut linked_oid: Option<ObjectId> = None;
    if let (Some(lt), Some(lid)) = (linked_type, linked_id_str) {
        linked_oid = Some(verify_linked_entity(&state, &user.id, lt, lid).await?);
    }

    let rec_end_obj = body.get("recurrenceEnd").and_then(|v| v.as_object());
    let rec_end_type = body
        .get("recurrenceEndType")
        .and_then(|v| v.as_str())
        .or_else(|| rec_end_obj.and_then(|o| o.get("type").and_then(|v| v.as_str())))
        .unwrap_or("never");
    let rec_end_occ = body
        .get("recurrenceEndOccurrences")
        .and_then(|v| v.as_i64())
        .or_else(|| rec_end_obj.and_then(|o| o.get("occurrences").and_then(|v| v.as_i64())));
    let rec_end_date_str = body
        .get("recurrenceEndDate")
        .and_then(|v| v.as_str())
        .or_else(|| rec_end_obj.and_then(|o| o.get("endDate").and_then(|v| v.as_str())));

    let mut rec_end_doc = doc! { "type": rec_end_type };
    if let Some(occ) = rec_end_occ {
        rec_end_doc.insert("occurrences", occ as i32);
    }
    if let Some(ed) = rec_end_date_str.filter(|s| !s.trim().is_empty()) {
        rec_end_doc.insert("endDate", parse_bson_datetime(ed, "recurrenceEndDate")?);
    }

    let advance_days: Vec<Bson> = body
        .get("advanceDays")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_i64())
                .filter(|&d| (0..=60).contains(&d))
                .map(|d| Bson::Int32(d as i32))
                .collect()
        })
        .filter(|v: &Vec<Bson>| !v.is_empty())
        .unwrap_or_else(|| vec![Bson::Int32(0), Bson::Int32(1)]);

    let channels: Vec<Bson> = normalize_channels(body.get("notificationChannels"))
        .into_iter()
        .map(Bson::String)
        .collect();

    let now = now_bson();
    let due_bson = BsonDateTime::from_millis(due_dt.timestamp_millis());
    let mut rem_doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_id_bson(&user.id)?,
        "title": title,
        "category": category,
        "isEstimatedAmount": body.get("isEstimatedAmount").and_then(|v| v.as_bool()).unwrap_or(false),
        "currency": body.get("currency").and_then(|v| v.as_str()).unwrap_or("BDT"),
        "dueDate": due_bson,
        "nextDueDate": due_bson,
        "recurrence": recurrence,
        "recurrenceInterval": recurrence_interval,
        "recurrenceEnd": rec_end_doc,
        "advanceDays": advance_days,
        "notificationChannels": channels,
        "status": "active",
        "history": [],
        "occurrenceCount": 0i32,
        "autoCreateTransaction": body.get("autoCreateTransaction").and_then(|v| v.as_bool()).unwrap_or(false),
        "timezone": body.get("timezone").and_then(|v| v.as_str()).unwrap_or(&user.timezone),
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(sub) = body
        .get("subCategory")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        rem_doc.insert("subCategory", sub);
    }
    if let Some(amt) = body.get("amount").and_then(|v| v.as_f64()) {
        if !amt.is_finite() || amt < 0.0 {
            return Err(AppError::bad_request("Amount cannot be negative"));
        }
        rem_doc.insert("amount", to_dec128(amt));
    }
    if let Some(dt_str) = due_time {
        rem_doc.insert("dueTime", dt_str);
    }
    if let Some(aoid) = acc_oid {
        rem_doc.insert("accountId", aoid);
    }
    if let Some(lt) = linked_type {
        rem_doc.insert("linkedEntityType", lt);
    }
    if let Some(loid) = linked_oid {
        rem_doc.insert("linkedEntityId", loid);
    }
    if let Some(notes) = body.get("notes").and_then(|v| v.as_str()) {
        rem_doc.insert("notes", notes);
    }

    state
        .db
        .col("financialreminders")
        .insert_one(rem_doc.clone())
        .await?;
    let _ = sync_scheduled_reminders(&state, &rem_doc).await;

    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "reminder": serialize_financial_reminder(&rem_doc, &accounts_map),
        })),
    ))
}

async fn update_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "financial reminder")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let existing = state
        .db
        .col("financialreminders")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Financial reminder not found"))?;

    let mut set_doc = doc! { "updatedAt": now_bson() };
    let mut unset_doc = Document::new();
    let mut push_doc = Document::new();

    // Optional action shortcuts: snooze, skip, toggle_pause
    if let Some(action) = body.get("action").and_then(|v| v.as_str()) {
        let cur_next = doc_date_chrono(&existing, "nextDueDate").unwrap_or_else(Utc::now);
        let rec = existing.get_str("recurrence").unwrap_or("none");
        let iv = existing.get_i32("recurrenceInterval").unwrap_or(1);

        match action {
            "snooze" => {
                let next_dt = if let Some(until) = body.get("untilDate").and_then(|v| v.as_str()) {
                    parse_datetime_str(until)
                        .ok_or_else(|| AppError::bad_request("Invalid untilDate"))?
                } else {
                    let days = body
                        .get("daysToSnooze")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(1)
                        .max(1);
                    cur_next + ChronoDuration::days(days)
                };
                set_doc.insert(
                    "nextDueDate",
                    BsonDateTime::from_millis(next_dt.timestamp_millis()),
                );
            }
            "skip" => {
                if rec == "none" {
                    set_doc.insert("status", "completed");
                } else {
                    let next_dt = calculate_next_due_date(cur_next, rec, iv);
                    set_doc.insert(
                        "nextDueDate",
                        BsonDateTime::from_millis(next_dt.timestamp_millis()),
                    );
                    let occ = existing.get_i32("occurrenceCount").unwrap_or(0) + 1;
                    set_doc.insert("occurrenceCount", occ);
                    push_doc.insert(
                        "history",
                        doc! {
                            "occurrenceDate": BsonDateTime::from_millis(cur_next.timestamp_millis()),
                            "completedAt": now_bson(),
                            "status": "skipped",
                        },
                    );
                }
            }
            "toggle_pause" => {
                let st = existing.get_str("status").unwrap_or("active");
                if st == "active" {
                    set_doc.insert("status", "paused");
                } else if st == "paused" {
                    set_doc.insert("status", "active");
                    let mut next_dt = cur_next;
                    let now = Utc::now();
                    if rec != "none" {
                        let mut guard = 0;
                        while next_dt < now && guard < 1000 {
                            next_dt = calculate_next_due_date(next_dt, rec, iv);
                            guard += 1;
                        }
                    }
                    set_doc.insert(
                        "nextDueDate",
                        BsonDateTime::from_millis(next_dt.timestamp_millis()),
                    );
                }
            }
            _ => return Err(AppError::bad_request("Unsupported reminder action")),
        }
    }

    if let Some(title) = body.get("title").and_then(|v| v.as_str()) {
        let t = title.trim();
        if t.is_empty() || t.len() > 120 {
            return Err(AppError::bad_request("Title must be 1-120 chars"));
        }
        set_doc.insert("title", t);
    }
    if let Some(cat) = body.get("category").and_then(|v| v.as_str()) {
        if !REMINDER_CATEGORIES.contains(&cat) {
            return Err(AppError::bad_request("Invalid category"));
        }
        set_doc.insert("category", cat);
    }
    if let Some(amt_val) = body.get("amount") {
        if amt_val.is_null() {
            unset_doc.insert("amount", "");
        } else if let Some(amt) = amt_val.as_f64() {
            if !amt.is_finite() || amt < 0.0 {
                return Err(AppError::bad_request("Amount cannot be negative"));
            }
            set_doc.insert("amount", to_dec128(amt));
        }
    }
    if let Some(est) = body.get("isEstimatedAmount").and_then(|v| v.as_bool()) {
        set_doc.insert("isEstimatedAmount", est);
    }
    if let Some(cur) = body.get("currency").and_then(|v| v.as_str()) {
        set_doc.insert("currency", cur);
    }
    if let Some(acc_val) = body.get("accountId") {
        if acc_val.is_null() || acc_val.as_str() == Some("") {
            unset_doc.insert("accountId", "");
        } else if let Some(s) = acc_val.as_str() {
            let acc = find_user_account(&state, &user.id, s).await?;
            if let Ok(aoid) = acc.get_object_id("_id") {
                set_doc.insert("accountId", aoid);
            }
        }
    }
    if let Some(dt_str) = body.get("dueTime").and_then(|v| v.as_str()) {
        if dt_str.trim().is_empty() {
            unset_doc.insert("dueTime", "");
        } else {
            set_doc.insert("dueTime", dt_str.trim());
        }
    }
    if let Some(d_str) = body.get("dueDate").and_then(|v| v.as_str()) {
        let parsed = parse_datetime_str(d_str)
            .ok_or_else(|| AppError::bad_request("Invalid dueDate"))?;
        let eff_time = body
            .get("dueTime")
            .and_then(|v| v.as_str())
            .or_else(|| existing.get_str("dueTime").ok());
        let user_tz = get_user_timezone_or_default(&state.db, &user.id).await;
        let dt = apply_due_time(parsed, eff_time, &user_tz);
        let bdt = BsonDateTime::from_millis(dt.timestamp_millis());
        set_doc.insert("dueDate", bdt);
        set_doc.insert("nextDueDate", bdt);
    }
    if let Some(rec) = body.get("recurrence").and_then(|v| v.as_str()) {
        if !REMINDER_RECURRENCES.contains(&rec) {
            return Err(AppError::bad_request("Invalid recurrence"));
        }
        set_doc.insert("recurrence", rec);
    }
    if let Some(iv) = body.get("recurrenceInterval").and_then(|v| v.as_i64()) {
        set_doc.insert("recurrenceInterval", iv.max(1) as i32);
    }
    if let Some(adv) = body.get("advanceDays").and_then(|v| v.as_array()) {
        let list: Vec<Bson> = adv
            .iter()
            .filter_map(|v| v.as_i64())
            .filter(|&d| (0..=60).contains(&d))
            .map(|d| Bson::Int32(d as i32))
            .collect();
        set_doc.insert("advanceDays", list);
    }
    if let Some(nc) = body.get("notificationChannels") {
        let list: Vec<Bson> = normalize_channels(Some(nc))
            .into_iter()
            .map(Bson::String)
            .collect();
        set_doc.insert("notificationChannels", list);
    }
    if let Some(notes) = body.get("notes").and_then(|v| v.as_str()) {
        set_doc.insert("notes", notes);
    }
    if let Some(st) = body.get("status").and_then(|v| v.as_str()) {
        if !["active", "completed", "paused", "cancelled"].contains(&st) {
            return Err(AppError::bad_request("Invalid status"));
        }
        set_doc.insert("status", st);
    }
    if let Some(auto_tx) = body.get("autoCreateTransaction").and_then(|v| v.as_bool()) {
        set_doc.insert("autoCreateTransaction", auto_tx);
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }
    if !push_doc.is_empty() {
        update_doc.insert("$push", push_doc);
    }

    let updated = state
        .db
        .col("financialreminders")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Financial reminder not found"))?;

    let _ = sync_scheduled_reminders(&state, &updated).await;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;
    Ok(Json(json!({
        "success": true,
        "reminder": serialize_financial_reminder(&updated, &accounts_map),
    })))
}

async fn delete_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let oid = require_oid(&id, "financial reminder")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let res = state.db.col("financialreminders").delete_one(filter).await?;
    if res.deleted_count == 0 {
        return Err(AppError::not_found("Financial reminder not found"));
    }

    let mut rem_filter = oid_or_str_doc("userId", &user.id);
    rem_filter.insert("entityType", "FinancialReminder");
    rem_filter.insert("entityId", oid);
    let _ = state.db.col("reminders").delete_many(rem_filter).await;

    Ok(Json(json!({ "success": true })))
}

async fn pay_reminder(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    body_opt: Option<Json<PayReminderBody>>,
) -> AppResult<Json<Value>> {
    let body = body_opt.map(|Json(b)| b).unwrap_or(PayReminderBody {
        amount_paid: None,
        actual_amount: None,
        transaction_account_id: None,
        account_id: None,
        create_transaction_record: None,
        record_transaction: None,
        paid_date: None,
        notes: None,
    });

    let oid = require_oid(&id, "financial reminder")?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let reminder = state
        .db
        .col("financialreminders")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Reminder not found or access denied"))?;

    let should_create_tx = body
        .create_transaction_record
        .or(body.record_transaction)
        .unwrap_or(false);
    let target_account_id = body
        .transaction_account_id
        .as_deref()
        .or(body.account_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let payment_amount = body
        .amount_paid
        .or(body.actual_amount)
        .unwrap_or_else(|| doc_f64(&reminder, "amount"));

    let mut created_tx_oid: Option<ObjectId> = None;
    if should_create_tx {
        if let Some(acc_id) = target_account_id {
            let acc = find_user_account(&state, &user.id, acc_id).await?;
            if payment_amount > 0.0 {
                let acc_oid = acc
                    .get_object_id("_id")
                    .map_err(|_| AppError::internal("Invalid account"))?;
                let cat = reminder.get_str("category").unwrap_or("bill");
                let tx_type = if cat == "income" || cat == "salary_income" {
                    "income"
                } else {
                    "expense"
                };
                let new_bal =
                    calculate_new_balance(doc_f64(&acc, "balance"), payment_amount, tx_type);
                let tx_oid = ObjectId::new();
                let now = now_bson();
                let tx_date = match body.paid_date.as_deref().filter(|s| !s.trim().is_empty()) {
                    Some(d) => parse_bson_datetime(d, "paidDate")?,
                    None => now,
                };
                let title = reminder.get_str("title").unwrap_or("Reminder");
                let desc = body
                    .notes
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("Payment: {title}"));

                let tx_doc = doc! {
                    "_id": tx_oid,
                    "userId": user_id_bson(&user.id)?,
                    "amount": to_dec128(payment_amount),
                    "currency": reminder.get_str("currency").unwrap_or("BDT"),
                    "date": tx_date,
                    "accountId": acc_oid,
                    "description": desc,
                    "type": tx_type,
                    "tags": [],
                    "isDeleted": false,
                    "createdAt": now,
                    "updatedAt": now,
                };
                state.db.col("transactions").insert_one(tx_doc).await?;
                set_account_balance(&state, &user.id, acc_oid, new_bal).await?;
                if tx_type == "expense" {
                    check_account_low_balance(&state, &user.id, &acc_oid.to_hex(), new_bal).await;
                }
                created_tx_oid = Some(tx_oid);
            }
        }
    }

    let now = now_bson();
    let occ_date = reminder
        .get("nextDueDate")
        .cloned()
        .unwrap_or_else(|| Bson::DateTime(now));
    let mut history_entry = doc! {
        "occurrenceDate": occ_date,
        "completedAt": now,
        "status": "paid",
    };
    if let Some(tx_oid) = created_tx_oid {
        history_entry.insert("transactionId", tx_oid);
    }
    if payment_amount > 0.0 {
        history_entry.insert("amountPaid", to_dec128(payment_amount));
    } else if let Some(amt) = reminder.get("amount") {
        history_entry.insert("amountPaid", amt.clone());
    }
    if let Some(notes) = body.notes.as_deref().filter(|s| !s.trim().is_empty()) {
        history_entry.insert("notes", notes);
    }

    let new_occ_count = reminder.get_i32("occurrenceCount").unwrap_or(0) + 1;
    let rec = reminder.get_str("recurrence").unwrap_or("none");
    let iv = reminder.get_i32("recurrenceInterval").unwrap_or(1);

    let mut set_doc = doc! {
        "occurrenceCount": new_occ_count,
        "updatedAt": now,
    };

    if rec == "none" {
        set_doc.insert("status", "completed");
    } else {
        let cur_next = doc_date_chrono(&reminder, "nextDueDate").unwrap_or_else(Utc::now);
        let next_dt = calculate_next_due_date(cur_next, rec, iv);
        let mut is_ended = false;
        if let Ok(end_doc) = reminder.get_document("recurrenceEnd") {
            match end_doc.get_str("type").unwrap_or("never") {
                "after_occurrences" => {
                    if let Ok(max_occ) = end_doc.get_i32("occurrences") {
                        if new_occ_count >= max_occ {
                            is_ended = true;
                        }
                    }
                }
                "on_date" => {
                    if let Some(end_dt) = doc_date_chrono(end_doc, "endDate") {
                        if next_dt > end_dt {
                            is_ended = true;
                        }
                    }
                }
                _ => {}
            }
        }

        if is_ended {
            set_doc.insert("status", "completed");
        } else {
            set_doc.insert(
                "nextDueDate",
                BsonDateTime::from_millis(next_dt.timestamp_millis()),
            );
        }
    }

    let updated = state
        .db
        .col("financialreminders")
        .find_one_and_update(
            filter,
            doc! {
                "$set": set_doc,
                "$push": { "history": history_entry },
            },
        )
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Reminder not found"))?;

    let _ = sync_scheduled_reminders(&state, &updated).await;
    let accounts_map = fetch_user_accounts_map(&state, &user.id).await?;

    Ok(Json(json!({
        "success": true,
        "reminder": serialize_financial_reminder(&updated, &accounts_map),
        "transactionId": created_tx_oid.map(|o| o.to_hex()),
    })))
}

// ---------------------------------------------------------------------------
// 6. ANALYTICS (Parity with frontend/src/lib/money-analytics.ts)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyticsQuery {
    account_id: Option<String>,
}

fn month_key_and_label(dt: DateTime<Utc>) -> (String, String) {
    let key = format!("{:04}-{:02}", dt.year(), dt.month());
    let label = dt.format("%b %y").to_string();
    (key, label)
}

fn build_last_months_window(count: usize) -> Vec<(String, String)> {
    let now = Utc::now();
    let cur_month_start =
        Utc.from_utc_datetime(&NaiveDate::from_ymd_opt(now.year(), now.month(), 1).unwrap().and_hms_opt(0, 0, 0).unwrap());
    let mut out = Vec::with_capacity(count);
    for i in (0..count).rev() {
        let dt = add_months_clamped(cur_month_start, -(i as i32));
        out.push(month_key_and_label(dt));
    }
    out
}

fn classify_investment_tx_kind(tx: &Document) -> &'static str {
    let tx_type = tx.get_str("type").unwrap_or("");
    if tx_type == "transfer" {
        return "transfer";
    }
    if let Ok(act) = tx.get_str("investmentAction") {
        match act {
            "deposit" => return "deposit",
            "return" => return "return",
            "withdraw" => return "withdraw",
            "loss" => return "loss",
            _ => {}
        }
    }
    let desc = tx.get_str("description").unwrap_or("").to_lowercase();
    if tx_type == "income" {
        if ["dividend", "profit", "return", "yield", "interest", "gain", "bonus", "coupon"]
            .iter()
            .any(|k| desc.contains(k))
        {
            return "return";
        }
        return "deposit";
    }
    if ["fee", "loss", "commission", "tax", "charge", "drawdown"]
        .iter()
        .any(|k| desc.contains(k))
    {
        return "loss";
    }
    "withdraw"
}

fn round_one_decimal(val: f64) -> f64 {
    (val * 10.0).round() / 10.0
}

async fn get_analytics(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    // Account-specific analytics mode
    if let Some(acc_id) = q.account_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let account = find_user_account(&state, &user.id, acc_id).await?;
        let acc_oid = account
            .get_object_id("_id")
            .map_err(|_| AppError::internal("Invalid account"))?;

        let mut tx_filter = user_active_filter(&user.id);
        tx_filter.insert("accountId", acc_oid);
        let cursor = state
            .db
            .col("transactions")
            .find(tx_filter)
            .sort(doc! { "date": -1, "createdAt": -1 })
            .await?;
        let txs: Vec<Document> = cursor.try_collect().await?;

        let result = compute_account_analytics(&account, &txs);
        let mut obj = match result {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        obj.insert("success".to_string(), Value::Bool(true));
        return Ok(Json(Value::Object(obj)));
    }

    // Overview analytics across all user accounts, transactions, holdings, and debts
    let acc_cursor = state
        .db
        .col("accounts")
        .find(user_active_filter(&user.id))
        .sort(doc! { "createdAt": -1 })
        .await?;
    let accounts: Vec<Document> = acc_cursor.try_collect().await?;

    let tx_cursor = state
        .db
        .col("transactions")
        .find(user_active_filter(&user.id))
        .sort(doc! { "date": -1, "createdAt": -1 })
        .await?;
    let transactions: Vec<Document> = tx_cursor.try_collect().await?;

    let inv_cursor = state
        .db
        .col("investments")
        .find(user_active_filter(&user.id))
        .await?;
    let investments: Vec<Document> = inv_cursor.try_collect().await?;

    let itx_cursor = state
        .db
        .col("investmenttransactions")
        .find(oid_or_str_doc("userId", &user.id))
        .await?;
    let inv_txs: Vec<Document> = itx_cursor.try_collect().await?;

    let debt_cursor = state
        .db
        .col("debts")
        .find(user_active_filter(&user.id))
        .await?;
    let debts: Vec<Document> = debt_cursor.try_collect().await?;

    let primary_currency = accounts
        .first()
        .and_then(|a| a.get_str("currency").ok())
        .or_else(|| investments.first().and_then(|i| i.get_str("currency").ok()))
        .unwrap_or("BDT")
        .to_string();

    let mut account_type_map: HashMap<String, String> = HashMap::with_capacity(accounts.len());
    let mut liquid_cents: i64 = 0;
    let mut credit_cents: i64 = 0;
    let mut inv_accounts_cents: i64 = 0;
    let mut asset_values: Vec<f64> = Vec::new();
    let mut liability_values: Vec<f64> = Vec::new();

    for acc in &accounts {
        let id = get_id_string(acc, "_id").unwrap_or_default();
        let acc_type = acc.get_str("type").unwrap_or("cash").to_string();
        let bal = doc_f64(acc, "balance");
        let bal_cents = to_cents(bal);
        account_type_map.insert(id, acc_type.clone());

        if acc_type == "investment" {
            inv_accounts_cents += bal_cents;
            asset_values.push(bal);
        } else if acc_type == "credit" {
            credit_cents += bal_cents;
            if bal < 0.0 {
                liability_values.push(bal.abs());
            } else {
                asset_values.push(bal);
            }
        } else {
            liquid_cents += bal_cents;
            asset_values.push(bal);
        }
    }

    let mut holdings_current_cents: i64 = 0;
    let mut holdings_basis_cents: i64 = 0;
    for inv in &investments {
        let qty = doc_f64(inv, "quantity");
        let avg_cost = doc_f64(inv, "averageCost");
        let cur_price = doc_f64(inv, "currentPrice");
        let cur_val = to_decimal((qty * cur_price * 100.0).round() as i64);
        holdings_current_cents += to_cents(cur_val);
        holdings_basis_cents += (qty * avg_cost * 100.0).round() as i64;
        asset_values.push(cur_val);
    }

    let total_investment_cents = inv_accounts_cents + holdings_current_cents;
    let total_gross_positive_cents =
        (liquid_cents + credit_cents).max(0) + total_investment_cents.max(0);

    let mut liquid_accounts = Vec::new();
    let mut investment_accounts = Vec::new();
    let mut credit_accounts = Vec::new();
    let mut all_accounts_series = Vec::new();

    for acc in &accounts {
        let id = get_id_string(acc, "_id").unwrap_or_default();
        let name = acc.get_str("name").unwrap_or("").to_string();
        let acc_type = acc.get_str("type").unwrap_or("cash").to_string();
        let currency = acc.get_str("currency").unwrap_or(&primary_currency).to_string();
        let balance = doc_f64(acc, "balance");
        let bucket = if acc_type == "investment" {
            "investment"
        } else if acc_type == "credit" {
            "credit"
        } else {
            "liquid"
        };
        let share_percent = if total_gross_positive_cents > 0 {
            round_one_decimal(
                (to_cents(balance).abs() as f64 / total_gross_positive_cents as f64) * 100.0,
            )
            .max(0.0)
        } else {
            0.0
        };
        let point = json!({
            "id": id,
            "name": name,
            "type": acc_type,
            "bucket": bucket,
            "currency": currency,
            "balance": balance,
            "sharePercent": share_percent,
        });
        match bucket {
            "liquid" => liquid_accounts.push(point.clone()),
            "investment" => investment_accounts.push(point.clone()),
            _ => credit_accounts.push(point.clone()),
        }
        all_accounts_series.push(point);
    }

    let mut liquid_income_cents: i64 = 0;
    let mut liquid_expense_cents: i64 = 0;
    let mut inv_deposit_cents: i64 = 0;
    let mut inv_return_cents: i64 = 0;
    let mut inv_withdraw_cents: i64 = 0;
    let mut inv_loss_cents: i64 = 0;

    let mut monthly_map: BTreeMap<String, (String, i64, i64)> = BTreeMap::new();
    for (mk, lbl) in build_last_months_window(6) {
        monthly_map.insert(mk, (lbl, 0, 0));
    }

    for tx in &transactions {
        let acc_id = get_id_string(tx, "accountId").unwrap_or_default();
        let acc_type = account_type_map
            .get(&acc_id)
            .map(String::as_str)
            .unwrap_or("cash");
        let tx_type = tx.get_str("type").unwrap_or("");
        let amt_cents = to_cents(doc_f64(tx, "amount"));
        let desc = tx.get_str("description").unwrap_or("");

        if tx_type == "transfer" {
            if acc_type == "investment" {
                if desc.starts_with("Transfer from:") {
                    inv_deposit_cents += amt_cents;
                } else {
                    inv_withdraw_cents += amt_cents;
                }
            }
            continue;
        }

        if acc_type == "investment" {
            match classify_investment_tx_kind(tx) {
                "deposit" => inv_deposit_cents += amt_cents,
                "return" => inv_return_cents += amt_cents,
                "withdraw" => inv_withdraw_cents += amt_cents,
                "loss" => inv_loss_cents += amt_cents,
                _ => {}
            }
            continue;
        }

        if acc_type == "credit" && tx_type == "income" {
            continue;
        }

        if tx_type == "income" {
            liquid_income_cents += amt_cents;
        } else if tx_type == "expense" {
            liquid_expense_cents += amt_cents;
        }

        if let Some(dt) = doc_date_chrono(tx, "date") {
            let (mk, lbl) = month_key_and_label(dt);
            let entry = monthly_map.entry(mk).or_insert((lbl, 0, 0));
            if tx_type == "income" {
                entry.1 += amt_cents;
            } else if tx_type == "expense" {
                entry.2 += amt_cents;
            }
        }
    }

    for itx in &inv_txs {
        let amt_cents = to_cents(doc_f64(itx, "amount"));
        match itx.get_str("type").unwrap_or("") {
            "DIVIDEND" => inv_return_cents += amt_cents,
            "FEE" => inv_loss_cents += amt_cents,
            _ => {}
        }
    }

    let monthly_entries: Vec<(String, String, i64, i64)> = monthly_map
        .into_iter()
        .map(|(k, (lbl, inc, exp))| (k, lbl, inc, exp))
        .collect();
    let start_idx = monthly_entries.len().saturating_sub(6);
    let monthly_cashflow: Vec<Value> = monthly_entries[start_idx..]
        .iter()
        .map(|(mk, lbl, inc, exp)| {
            json!({
                "monthKey": mk,
                "label": lbl,
                "income": to_decimal(*inc),
                "expense": to_decimal(*exp),
                "net": to_decimal(*inc - *exp),
            })
        })
        .collect();

    let holdings_unrealized_gain_cents = holdings_current_cents - holdings_basis_cents;
    let total_invested_capital_cents = inv_deposit_cents + holdings_basis_cents;
    let total_net_return_cents = holdings_unrealized_gain_cents + inv_return_cents - inv_loss_cents;
    let roi_base_cents = if total_invested_capital_cents > 0 {
        total_invested_capital_cents
    } else {
        inv_accounts_cents
    };
    let investment_roi_percent = if roi_base_cents > 0 {
        round_one_decimal((total_net_return_cents as f64 / roi_base_cents as f64) * 100.0)
    } else {
        0.0
    };

    let liquid_and_credit_cents = liquid_cents + credit_cents;
    let net_worth = calculate_net_worth(&asset_values, &liability_values);

    let split_denom = liquid_and_credit_cents.max(0) + total_investment_cents.max(0);
    let liquid_percent = if split_denom > 0 {
        round_one_decimal((liquid_and_credit_cents.max(0) as f64 / split_denom as f64) * 100.0)
    } else {
        0.0
    };
    let investment_percent = if split_denom > 0 {
        round_one_decimal(100.0 - liquid_percent)
    } else {
        0.0
    };

    // Investment allocation items
    let mut inv_alloc_raw: Vec<(f64, Value)> = Vec::new();
    let mut total_inv_alloc_cents: i64 = 0;

    for acc in accounts.iter().filter(|a| a.get_str("type").ok() == Some("investment")) {
        let val = doc_f64(acc, "balance");
        total_inv_alloc_cents += to_cents(val).max(0);
        inv_alloc_raw.push((
            val,
            json!({
                "id": get_id_string(acc, "_id").unwrap_or_default(),
                "name": acc.get_str("name").unwrap_or(""),
                "kind": "account",
                "category": "Investment Account",
                "currency": acc.get_str("currency").unwrap_or(&primary_currency),
                "currentValue": val,
                "costBasis": val,
                "gainLoss": 0.0,
                "roiPercent": 0.0,
            }),
        ));
    }

    for inv in &investments {
        let qty = doc_f64(inv, "quantity");
        let cur = to_decimal((qty * doc_f64(inv, "currentPrice") * 100.0).round() as i64);
        let basis = to_decimal((qty * doc_f64(inv, "averageCost") * 100.0).round() as i64);
        let gain = to_decimal(to_cents(cur) - to_cents(basis));
        let roi = if basis > 0.0 {
            round_one_decimal((gain / basis) * 100.0)
        } else {
            0.0
        };
        total_inv_alloc_cents += to_cents(cur).max(0);
        inv_alloc_raw.push((
            cur,
            json!({
                "id": get_id_string(inv, "_id").unwrap_or_default(),
                "name": inv.get_str("assetName").unwrap_or(""),
                "kind": "holding",
                "category": inv.get_str("assetType").unwrap_or("Stock"),
                "currency": inv.get_str("currency").unwrap_or(&primary_currency),
                "currentValue": cur,
                "costBasis": basis,
                "gainLoss": gain,
                "roiPercent": roi,
            }),
        ));
    }

    inv_alloc_raw.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let investment_allocation: Vec<Value> = inv_alloc_raw
        .into_iter()
        .map(|(cur, mut v)| {
            let share = if total_inv_alloc_cents > 0 {
                round_one_decimal(
                    (to_cents(cur).max(0) as f64 / total_inv_alloc_cents as f64) * 100.0,
                )
            } else {
                0.0
            };
            if let Some(obj) = v.as_object_mut() {
                obj.insert("sharePercent".to_string(), json!(share));
            }
            v
        })
        .collect();

    let net_cashflow_cents = liquid_income_cents - liquid_expense_cents;
    let savings_rate_percent = if liquid_income_cents > 0 {
        round_one_decimal((net_cashflow_cents as f64 / liquid_income_cents as f64) * 100.0)
            .clamp(-100.0, 100.0)
    } else {
        0.0
    };

    let mut owed_by_me_cents: i64 = 0;
    let mut owed_to_me_cents: i64 = 0;
    for d in &debts {
        if d.get_str("status").unwrap_or("Active") != "Active" {
            continue;
        }
        let amt = to_cents(doc_f64(d, "outstandingAmount"));
        if d.get_str("type").unwrap_or("") == "OWED_BY_ME" {
            owed_by_me_cents += amt;
        } else if d.get_str("type").unwrap_or("") == "OWED_TO_ME" {
            owed_to_me_cents += amt;
        }
    }

    Ok(Json(json!({
        "success": true,
        "primaryCurrency": primary_currency,
        "liquidCashTotal": to_decimal(liquid_and_credit_cents),
        "creditBalanceTotal": to_decimal(credit_cents),
        "investmentAccountsTotal": to_decimal(inv_accounts_cents),
        "holdingsCurrentValue": to_decimal(holdings_current_cents),
        "holdingsCostBasis": to_decimal(holdings_basis_cents),
        "totalPortfolioValue": to_decimal(total_investment_cents),
        "netWorth": net_worth,
        "liquidIncome": to_decimal(liquid_income_cents),
        "liquidExpense": to_decimal(liquid_expense_cents),
        "netCashflow": to_decimal(net_cashflow_cents),
        "savingsRatePercent": savings_rate_percent,
        "investmentCapitalDeposited": to_decimal(total_invested_capital_cents),
        "investmentReturnsEarned": to_decimal(inv_return_cents),
        "investmentWithdrawals": to_decimal(inv_withdraw_cents),
        "investmentLossesAndFees": to_decimal(inv_loss_cents),
        "holdingsUnrealizedGain": to_decimal(holdings_unrealized_gain_cents),
        "totalInvestmentNetReturn": to_decimal(total_net_return_cents),
        "investmentRoiPercent": investment_roi_percent,
        "liquidAccounts": liquid_accounts,
        "investmentAccounts": investment_accounts,
        "creditAccounts": credit_accounts,
        "allAccountsSeries": all_accounts_series,
        "wealthSplit": {
            "liquidPercent": liquid_percent,
            "investmentPercent": investment_percent,
            "liquidTotal": to_decimal(liquid_and_credit_cents),
            "investmentTotal": to_decimal(total_investment_cents),
        },
        "monthlyCashflow": monthly_cashflow,
        "investmentAllocation": investment_allocation,
        "debtsSummary": {
            "totalOwedByMe": to_decimal(owed_by_me_cents),
            "totalOwedToMe": to_decimal(owed_to_me_cents),
            "netDebt": to_decimal(owed_to_me_cents - owed_by_me_cents),
        }
    })))
}

fn compute_account_analytics(account: &Document, transactions: &[Document]) -> Value {
    let acc_type = account.get_str("type").unwrap_or("cash");
    let mode = if acc_type == "investment" {
        "investment"
    } else {
        "cashflow"
    };
    let current_balance = doc_f64(account, "balance");
    let mut running_cents = to_cents(current_balance);

    let mut total_income_cents: i64 = 0;
    let mut total_expense_cents: i64 = 0;
    let mut capital_invested_cents: i64 = 0;
    let mut returns_earned_cents: i64 = 0;
    let mut withdrawals_cents: i64 = 0;
    let mut losses_and_fees_cents: i64 = 0;
    let mut transfer_in_count: i64 = 0;
    let mut transfer_out_count: i64 = 0;

    let mut monthly_map: BTreeMap<String, (String, i64, i64, i64)> = BTreeMap::new();
    for (mk, lbl) in build_last_months_window(6) {
        monthly_map.insert(mk, (lbl, 0, 0, 0));
    }

    let mut reverse_points: Vec<Value> = Vec::with_capacity(transactions.len());
    for tx in transactions {
        let tx_type = tx.get_str("type").unwrap_or("");
        let amt_cents = to_cents(doc_f64(tx, "amount"));
        let desc = tx.get_str("description").unwrap_or("");
        let is_incoming_transfer = tx_type == "transfer" && desc.starts_with("Transfer from:");

        let delta_cents: i64;
        let kind_label: &str;

        if tx_type == "transfer" {
            if is_incoming_transfer {
                delta_cents = amt_cents;
                transfer_in_count += 1;
                kind_label = "transfer_in";
                if mode == "investment" {
                    capital_invested_cents += amt_cents;
                }
            } else {
                delta_cents = -amt_cents;
                transfer_out_count += 1;
                kind_label = "transfer_out";
                if mode == "investment" {
                    withdrawals_cents += amt_cents;
                }
            }
        } else if tx_type == "income" {
            delta_cents = amt_cents;
            if mode == "investment" {
                let inv_kind = classify_investment_tx_kind(tx);
                kind_label = inv_kind;
                if inv_kind == "return" {
                    returns_earned_cents += amt_cents;
                } else {
                    capital_invested_cents += amt_cents;
                }
            } else {
                total_income_cents += amt_cents;
                kind_label = "income";
            }
        } else {
            delta_cents = -amt_cents;
            if mode == "investment" {
                let inv_kind = classify_investment_tx_kind(tx);
                kind_label = inv_kind;
                if inv_kind == "loss" {
                    losses_and_fees_cents += amt_cents;
                } else {
                    withdrawals_cents += amt_cents;
                }
            } else {
                total_expense_cents += amt_cents;
                kind_label = "expense";
            }
        }

        let dt_opt = doc_date_chrono(tx, "date");
        let short_date = dt_opt
            .map(|d| d.format("%b %d").to_string())
            .unwrap_or_else(|| "N/A".to_string());
        let date_json = tx
            .get("date")
            .map(bson_to_json)
            .unwrap_or(Value::Null);

        reverse_points.push(json!({
            "id": get_id_string(tx, "_id").unwrap_or_default(),
            "date": date_json,
            "shortDate": short_date,
            "label": desc,
            "delta": to_decimal(delta_cents),
            "balanceAfter": to_decimal(running_cents),
            "kind": kind_label,
        }));

        running_cents -= delta_cents;

        if let Some(dt) = dt_opt {
            let (mk, lbl) = month_key_and_label(dt);
            let entry = monthly_map.entry(mk).or_insert((lbl, 0, 0, 0));
            if tx_type != "transfer" {
                if mode == "investment" {
                    if kind_label == "return" {
                        entry.2 += amt_cents;
                    } else if kind_label == "deposit" {
                        entry.1 += amt_cents;
                    } else {
                        entry.3 += amt_cents;
                    }
                } else if tx_type == "income" {
                    entry.1 += amt_cents;
                } else {
                    entry.3 += amt_cents;
                }
            } else if mode == "investment" {
                if is_incoming_transfer {
                    entry.1 += amt_cents;
                } else {
                    entry.3 += amt_cents;
                }
            }
        }
    }

    reverse_points.reverse();
    if reverse_points.len() == 1 {
        let first = &reverse_points[0];
        let bal_after = first.get("balanceAfter").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let delta = first.get("delta").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let start_bal = to_decimal(to_cents(bal_after) - to_cents(delta));
        let acc_id = get_id_string(account, "_id").unwrap_or_default();
        reverse_points.insert(
            0,
            json!({
                "id": format!("{acc_id}-opening"),
                "date": first.get("date").cloned().unwrap_or(Value::Null),
                "shortDate": "Start",
                "label": "Before first entry",
                "delta": 0.0,
                "balanceAfter": start_bal,
                "kind": "opening",
            }),
        );
    }

    let monthly_entries: Vec<(String, String, i64, i64, i64)> = monthly_map
        .into_iter()
        .map(|(k, (lbl, p_in, s_in, out))| (k, lbl, p_in, s_in, out))
        .collect();
    let start_idx = monthly_entries.len().saturating_sub(6);
    let monthly_series: Vec<Value> = monthly_entries[start_idx..]
        .iter()
        .map(|(mk, lbl, p_in, s_in, out)| {
            json!({
                "monthKey": mk,
                "label": lbl,
                "primaryIn": to_decimal(*p_in),
                "secondaryIn": to_decimal(*s_in),
                "out": to_decimal(*out),
            })
        })
        .collect();

    let net_return_cents = returns_earned_cents - losses_and_fees_cents;
    let roi_base_cents = if capital_invested_cents > 0 {
        capital_invested_cents
    } else {
        to_cents(current_balance)
    };
    let roi_percent = if roi_base_cents > 0 {
        round_one_decimal((net_return_cents as f64 / roi_base_cents as f64) * 100.0)
    } else {
        0.0
    };

    json!({
        "mode": mode,
        "currency": account.get_str("currency").unwrap_or("BDT"),
        "currentBalance": current_balance,
        "totalIncome": to_decimal(total_income_cents),
        "totalExpense": to_decimal(total_expense_cents),
        "netFlow": to_decimal(total_income_cents - total_expense_cents),
        "capitalInvested": to_decimal(capital_invested_cents),
        "returnsEarned": to_decimal(returns_earned_cents),
        "withdrawals": to_decimal(withdrawals_cents),
        "lossesAndFees": to_decimal(losses_and_fees_cents),
        "netReturn": to_decimal(net_return_cents),
        "roiPercent": roi_percent,
        "transferInCount": transfer_in_count,
        "transferOutCount": transfer_out_count,
        "balanceSeries": reverse_points,
        "monthlySeries": monthly_series,
    })
}

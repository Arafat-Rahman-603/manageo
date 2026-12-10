use std::str::FromStr;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use futures::TryStreamExt;
use mongodb::bson::oid::ObjectId;
use mongodb::bson::{doc, Bson, DateTime as BsonDateTime, Decimal128, Document};
use mongodb::options::ReturnDocument;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::AuthUser;
use crate::bson_helpers::{
    bson_to_json, doc_to_json, docs_to_json, get_id_string, now_bson, oid_or_str_doc, parse_oid,
};
use crate::crypto::generate_random_hex;
use crate::error::{AppError, AppResult};
use crate::services::cloudinary::{
    destroy_cloudinary_asset, generate_signed_asset_url, upload_bytes_to_cloudinary,
};
use crate::services::finance::{to_cents, to_decimal};
use crate::services::pdf::{generate_invoice_pdf_bytes, InvoicePdfData, InvoicePdfItem};
use crate::state::AppState;

const INVOICE_STATUSES: &[&str] = &["draft", "issued", "paid", "voided"];

/// Builds the Axum router for Invoices (userId-scoped CRUD + PDF + public verification).
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/invoices", get(list_invoices).post(create_invoice))
        .route(
            "/api/invoices/{id}",
            get(get_invoice).patch(update_invoice).delete(delete_invoice),
        )
        .route("/api/invoices/{id}/pdf", get(get_invoice_pdf))
        .route("/api/invoices/verify/{token}", get(verify_invoice_token))
}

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

fn to_dec128(val: f64) -> Bson {
    let clean = if !val.is_finite() || val.abs() < 1e-12 {
        0.0
    } else {
        val
    };
    Decimal128::from_str(&format!("{clean}"))
        .map(Bson::Decimal128)
        .unwrap_or_else(|_| Bson::String(clean.to_string()))
}

fn doc_f64(doc: &Document, field: &str) -> f64 {
    match doc.get(field) {
        Some(Bson::Double(v)) if v.is_finite() => *v,
        Some(Bson::Int32(i)) => *i as f64,
        Some(Bson::Int64(i)) => *i as f64,
        Some(Bson::Decimal128(d)) => d.to_string().parse::<f64>().unwrap_or(0.0),
        Some(Bson::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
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
    None
}

fn parse_bson_datetime(raw: &str, field: &str) -> AppResult<BsonDateTime> {
    let dt = parse_datetime_str(raw)
        .ok_or_else(|| AppError::bad_request(format!("Invalid {field}")))?;
    Ok(BsonDateTime::from_millis(dt.timestamp_millis()))
}

fn format_date_yyyy_mm_dd(doc: &Document, field: &str) -> Option<String> {
    match doc.get(field) {
        Some(Bson::DateTime(dt)) => DateTime::<Utc>::from_timestamp_millis(dt.timestamp_millis())
            .map(|d| d.format("%Y-%m-%d").to_string()),
        Some(Bson::String(s)) => parse_datetime_str(s).map(|d| d.format("%Y-%m-%d").to_string()),
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListInvoicesQuery {
    status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvoiceItemInput {
    description: String,
    quantity: f64,
    unit_price: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateInvoiceBody {
    transaction_id: Option<String>,
    client_name: String,
    client_email: Option<String>,
    client_address: Option<String>,
    items: Vec<InvoiceItemInput>,
    tax_rate: Option<f64>,
    discount_amount: Option<f64>,
    currency: Option<String>,
    notes: Option<String>,
    due_date: Option<String>,
    issue_date: Option<String>,
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInvoiceBody {
    action: Option<String>,
    status: Option<String>,
    client_name: Option<String>,
    client_email: Option<Value>,
    client_address: Option<Value>,
    items: Option<Vec<InvoiceItemInput>>,
    tax_rate: Option<f64>,
    discount_amount: Option<f64>,
    currency: Option<String>,
    notes: Option<Value>,
    due_date: Option<Value>,
}

struct ComputedInvoiceTotals {
    items_bson: Vec<Bson>,
    subtotal: f64,
    tax_rate: f64,
    tax_amount: f64,
    discount_amount: f64,
    total_amount: f64,
}

fn compute_invoice_totals(
    items: &[InvoiceItemInput],
    tax_rate: f64,
    discount_amount: f64,
) -> AppResult<ComputedInvoiceTotals> {
    if items.is_empty() {
        return Err(AppError::bad_request(
            "Invoice must contain at least one line item",
        ));
    }
    if !tax_rate.is_finite() || tax_rate < 0.0 {
        return Err(AppError::bad_request("taxRate cannot be negative"));
    }
    if !discount_amount.is_finite() || discount_amount < 0.0 {
        return Err(AppError::bad_request("discountAmount cannot be negative"));
    }

    let mut subtotal_cents: i64 = 0;
    let mut items_bson = Vec::with_capacity(items.len());

    for item in items {
        let desc = item.description.trim();
        if desc.is_empty() {
            return Err(AppError::bad_request("Item description is required"));
        }
        if !item.quantity.is_finite() || item.quantity < 1.0 {
            return Err(AppError::bad_request(
                "Item quantity must be at least 1",
            ));
        }
        if !item.unit_price.is_finite() || item.unit_price < 0.0 {
            return Err(AppError::bad_request(
                "Item unitPrice cannot be negative",
            ));
        }
        let line_cents = (item.quantity * item.unit_price * 100.0).round() as i64;
        subtotal_cents += line_cents;
        let line_amount = to_decimal(line_cents);

        items_bson.push(Bson::Document(doc! {
            "_id": ObjectId::new(),
            "description": desc,
            "quantity": item.quantity,
            "unitPrice": to_dec128(item.unit_price),
            "amount": to_dec128(line_amount),
        }));
    }

    let subtotal = to_decimal(subtotal_cents);
    let tax_cents = ((subtotal_cents as f64) * tax_rate / 100.0).round() as i64;
    let tax_amount = to_decimal(tax_cents);
    let discount_cents = to_cents(discount_amount);
    let total_cents = subtotal_cents + tax_cents - discount_cents;
    if total_cents < 0 {
        return Err(AppError::bad_request("Total amount cannot be negative"));
    }

    Ok(ComputedInvoiceTotals {
        items_bson,
        subtotal,
        tax_rate,
        tax_amount,
        discount_amount: to_decimal(discount_cents),
        total_amount: to_decimal(total_cents),
    })
}

async fn next_invoice_number(state: &AppState) -> AppResult<String> {
    let counter_doc = state
        .db
        .col("counters")
        .find_one_and_update(
            doc! { "_id": "invoiceNumber" },
            doc! { "$inc": { "seq": 1i32 } },
        )
        .upsert(true)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::internal("Failed to allocate invoice sequence number"))?;

    let seq = counter_doc
        .get_i64("seq")
        .or_else(|_| counter_doc.get_i32("seq").map(|v| v as i64))
        .unwrap_or(1);
    Ok(format!("INV-{seq:05}"))
}

async fn list_invoices(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ListInvoicesQuery>,
) -> AppResult<Json<Value>> {
    let mut filter = user_active_filter(&user.id);
    if let Some(st) = q.status.as_deref().filter(|s| !s.is_empty() && *s != "all") {
        filter.insert("status", st);
    }
    let cursor = state
        .db
        .col("invoices")
        .find(filter)
        .sort(doc! { "createdAt": -1 })
        .await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    Ok(Json(json!({
        "success": true,
        "invoices": docs_to_json(&docs),
    })))
}

async fn create_invoice(
    State(state): State<AppState>,
    user: AuthUser,
    Json(body): Json<CreateInvoiceBody>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let client_name = body.client_name.trim();
    if client_name.is_empty() {
        return Err(AppError::bad_request("clientName is required"));
    }

    let status = body.status.as_deref().unwrap_or("draft");
    if !INVOICE_STATUSES.contains(&status) {
        return Err(AppError::bad_request("Invalid invoice status"));
    }

    let mut tx_oid: Option<ObjectId> = None;
    if let Some(tx_id) = body
        .transaction_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let oid = parse_oid(tx_id)
            .ok_or_else(|| AppError::bad_request("Invalid transactionId"))?;
        let mut tx_filter = user_active_filter(&user.id);
        tx_filter.insert("_id", oid);
        if state
            .db
            .col("transactions")
            .find_one(tx_filter)
            .await?
            .is_none()
        {
            return Err(AppError::not_found(
                "Transaction not found or unauthorized",
            ));
        }
        tx_oid = Some(oid);
    }

    let computed = compute_invoice_totals(
        &body.items,
        body.tax_rate.unwrap_or(0.0),
        body.discount_amount.unwrap_or(0.0),
    )?;
    let invoice_number = next_invoice_number(&state).await?;
    let qr_token = generate_random_hex(32);

    let now = now_bson();
    let issue_date = match body.issue_date.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(s) => parse_bson_datetime(s, "issueDate")?,
        None => now,
    };

    let mut doc = doc! {
        "_id": ObjectId::new(),
        "userId": user_id_bson(&user.id)?,
        "invoiceNumber": invoice_number,
        "status": status,
        "issueDate": issue_date,
        "clientName": client_name,
        "items": computed.items_bson,
        "subtotal": to_dec128(computed.subtotal),
        "taxRate": computed.tax_rate,
        "taxAmount": to_dec128(computed.tax_amount),
        "discountAmount": to_dec128(computed.discount_amount),
        "totalAmount": to_dec128(computed.total_amount),
        "currency": body.currency.as_deref().unwrap_or("BDT"),
        "qrVerificationToken": qr_token,
        "isDeleted": false,
        "createdAt": now,
        "updatedAt": now,
    };

    if let Some(toid) = tx_oid {
        doc.insert("transactionId", toid);
    }
    if let Some(dd) = body.due_date.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("dueDate", parse_bson_datetime(dd, "dueDate")?);
    }
    if let Some(ce) = body.client_email.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("clientEmail", ce.trim());
    }
    if let Some(ca) = body
        .client_address
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        doc.insert("clientAddress", ca.trim());
    }
    if let Some(notes) = body.notes.as_deref().filter(|s| !s.trim().is_empty()) {
        doc.insert("notes", notes);
    }

    state.db.col("invoices").insert_one(doc.clone()).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "invoice": doc_to_json(&doc),
        })),
    ))
}

fn invoice_lookup_filter(user_id: &str, id_or_number: &str) -> AppResult<Document> {
    let mut filter = user_active_filter(user_id);
    if let Some(oid) = parse_oid(id_or_number) {
        filter.insert("_id", oid);
    } else {
        filter.insert("invoiceNumber", id_or_number.trim());
    }
    Ok(filter)
}

async fn get_invoice(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let filter = invoice_lookup_filter(&user.id, &id)?;
    let doc = state
        .db
        .col("invoices")
        .find_one(filter)
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found"))?;
    Ok(Json(json!({
        "success": true,
        "invoice": doc_to_json(&doc),
    })))
}

async fn update_invoice(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<UpdateInvoiceBody>,
) -> AppResult<Json<Value>> {
    let filter = invoice_lookup_filter(&user.id, &id)?;
    let existing = state
        .db
        .col("invoices")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found"))?;

    let current_status = existing.get_str("status").unwrap_or("draft");
    let mut set_doc = doc! { "updatedAt": now_bson() };
    let mut unset_doc = Document::new();
    let mut pdf_invalidated = false;

    if let Some(action) = body.action.as_deref() {
        match action {
            "issue" => {
                if current_status != "draft" {
                    return Err(AppError::bad_request(
                        "Invoice not found or cannot be issued",
                    ));
                }
                set_doc.insert("status", "issued");
                pdf_invalidated = true;
            }
            "void" => {
                if current_status != "draft" && current_status != "issued" {
                    return Err(AppError::bad_request(
                        "Invoice not found or cannot be voided",
                    ));
                }
                set_doc.insert("status", "voided");
                pdf_invalidated = true;
            }
            _ => return Err(AppError::bad_request("Unsupported invoice action")),
        }
    } else if let Some(st) = body.status.as_deref() {
        if !INVOICE_STATUSES.contains(&st) {
            return Err(AppError::bad_request("Invalid invoice status"));
        }
        set_doc.insert("status", st);
        if st != current_status {
            pdf_invalidated = true;
        }
    }

    if let Some(raw_name) = body.client_name {
        let name = raw_name.trim();
        if name.is_empty() {
            return Err(AppError::bad_request("clientName cannot be empty"));
        }
        set_doc.insert("clientName", name);
        pdf_invalidated = true;
    }
    if let Some(ce) = body.client_email {
        if ce.is_null() || ce.as_str().map(str::trim) == Some("") {
            unset_doc.insert("clientEmail", "");
        } else if let Some(s) = ce.as_str() {
            set_doc.insert("clientEmail", s.trim());
        }
        pdf_invalidated = true;
    }
    if let Some(ca) = body.client_address {
        if ca.is_null() || ca.as_str().map(str::trim) == Some("") {
            unset_doc.insert("clientAddress", "");
        } else if let Some(s) = ca.as_str() {
            set_doc.insert("clientAddress", s.trim());
        }
        pdf_invalidated = true;
    }
    if let Some(notes) = body.notes {
        if notes.is_null() || notes.as_str().map(str::trim) == Some("") {
            unset_doc.insert("notes", "");
        } else if let Some(s) = notes.as_str() {
            set_doc.insert("notes", s);
        }
        pdf_invalidated = true;
    }
    if let Some(dd) = body.due_date {
        if dd.is_null() || dd.as_str().map(str::trim) == Some("") {
            unset_doc.insert("dueDate", "");
        } else if let Some(s) = dd.as_str() {
            set_doc.insert("dueDate", parse_bson_datetime(s, "dueDate")?);
        }
        pdf_invalidated = true;
    }
    if let Some(cur) = body.currency {
        set_doc.insert("currency", cur);
        pdf_invalidated = true;
    }

    if body.items.is_some() || body.tax_rate.is_some() || body.discount_amount.is_some() {
        let items: Vec<InvoiceItemInput> = match body.items {
            Some(it) => it,
            None => existing
                .get_array("items")
                .map(|arr| {
                    arr.iter()
                        .filter_map(|b| b.as_document())
                        .map(|d| InvoiceItemInput {
                            description: d.get_str("description").unwrap_or("").to_string(),
                            quantity: doc_f64(d, "quantity"),
                            unit_price: doc_f64(d, "unitPrice"),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        };
        let tax_rate = body
            .tax_rate
            .unwrap_or_else(|| doc_f64(&existing, "taxRate"));
        let discount_amount = body
            .discount_amount
            .unwrap_or_else(|| doc_f64(&existing, "discountAmount"));

        let computed = compute_invoice_totals(&items, tax_rate, discount_amount)?;
        set_doc.insert("items", computed.items_bson);
        set_doc.insert("subtotal", to_dec128(computed.subtotal));
        set_doc.insert("taxRate", computed.tax_rate);
        set_doc.insert("taxAmount", to_dec128(computed.tax_amount));
        set_doc.insert("discountAmount", to_dec128(computed.discount_amount));
        set_doc.insert("totalAmount", to_dec128(computed.total_amount));
        pdf_invalidated = true;
    }

    let old_pdf_pid = existing
        .get_str("pdfPublicId")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if pdf_invalidated && old_pdf_pid.is_some() {
        unset_doc.insert("pdfPublicId", "");
    }

    let mut update_doc = doc! { "$set": set_doc };
    if !unset_doc.is_empty() {
        update_doc.insert("$unset", unset_doc);
    }

    let updated = state
        .db
        .col("invoices")
        .find_one_and_update(filter, update_doc)
        .return_document(ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found"))?;

    if pdf_invalidated {
        if let Some(pid) = old_pdf_pid {
            let _ = destroy_cloudinary_asset(&state.http, &state.config, &pid, Some("image")).await;
        }
    }

    Ok(Json(json!({
        "success": true,
        "invoice": doc_to_json(&updated),
    })))
}

async fn delete_invoice(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let filter = invoice_lookup_filter(&user.id, &id)?;
    let existing = state
        .db
        .col("invoices")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found"))?;

    state.db.col("invoices").delete_one(filter).await?;

    if let Ok(pid) = existing.get_str("pdfPublicId") {
        if !pid.trim().is_empty() {
            let _ = destroy_cloudinary_asset(&state.http, &state.config, pid, Some("image")).await;
        }
    }

    Ok(Json(json!({ "success": true })))
}

async fn get_invoice_pdf(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let oid = parse_oid(&id).ok_or_else(|| AppError::bad_request("Invalid invoice ID"))?;
    let mut filter = user_active_filter(&user.id);
    filter.insert("_id", oid);
    let invoice = state
        .db
        .col("invoices")
        .find_one(filter.clone())
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found or unauthorized"))?;

    if let Ok(tx_oid) = invoice.get_object_id("transactionId") {
        let mut tx_filter = user_active_filter(&user.id);
        tx_filter.insert("_id", tx_oid);
        if state
            .db
            .col("transactions")
            .find_one(tx_filter)
            .await?
            .is_none()
        {
            return Err(AppError::forbidden(
                "Unauthorized access to underlying transaction",
            ));
        }
    }

    if let Ok(pdf_pid) = invoice.get_str("pdfPublicId") {
        let trimmed = pdf_pid.trim();
        if !trimmed.is_empty() {
            let signed_url = generate_signed_asset_url(
                &state.config,
                trimmed,
                Some("image"),
                "authenticated",
            );
            let mut resp = Redirect::temporary(&signed_url).into_response();
            resp.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("no-store, max-age=0"),
            );
            return Ok(resp);
        }
    }

    let invoice_number = invoice
        .get_str("invoiceNumber")
        .unwrap_or("INV")
        .to_string();
    let qr_token = invoice
        .get_str("qrVerificationToken")
        .unwrap_or("")
        .to_string();
    let verification_url = format!("{}/api/invoices/verify/{}", state.config.app_url, qr_token);

    let items: Vec<InvoicePdfItem> = invoice
        .get_array("items")
        .map(|arr| {
            arr.iter()
                .filter_map(|b| b.as_document())
                .map(|d| InvoicePdfItem {
                    description: d.get_str("description").unwrap_or("").to_string(),
                    quantity: doc_f64(d, "quantity"),
                    unit_price: doc_f64(d, "unitPrice"),
                    total: doc_f64(d, "amount"),
                })
                .collect()
        })
        .unwrap_or_default();

    let pdf_data = InvoicePdfData {
        invoice_number: invoice_number.clone(),
        status: invoice.get_str("status").unwrap_or("draft").to_string(),
        currency: invoice.get_str("currency").unwrap_or("BDT").to_string(),
        subtotal: doc_f64(&invoice, "subtotal"),
        tax_rate: doc_f64(&invoice, "taxRate"),
        tax_amount: doc_f64(&invoice, "taxAmount"),
        discount_amount: doc_f64(&invoice, "discountAmount"),
        total_amount: doc_f64(&invoice, "totalAmount"),
        client_name: invoice.get_str("clientName").unwrap_or("").to_string(),
        client_email: invoice
            .get_str("clientEmail")
            .ok()
            .map(|s| s.to_string()),
        client_address: invoice
            .get_str("clientAddress")
            .ok()
            .map(|s| s.to_string()),
        issue_date: format_date_yyyy_mm_dd(&invoice, "issueDate")
            .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string()),
        due_date: format_date_yyyy_mm_dd(&invoice, "dueDate"),
        notes: invoice.get_str("notes").ok().map(|s| s.to_string()),
        verification_url,
        items,
    };

    let pdf_bytes = generate_invoice_pdf_bytes(&pdf_data);
    let inv_id_hex = get_id_string(&invoice, "_id").unwrap_or_else(|| oid.to_hex());

    // Upload to Cloudinary if configured and persist pdfPublicId
    if !state.config.cloudinary_cloud_name.is_empty()
        && !state.config.cloudinary_api_key.is_empty()
        && !state.config.cloudinary_api_secret.is_empty()
    {
        match upload_bytes_to_cloudinary(
            &state.http,
            &state.config,
            pdf_bytes.clone(),
            &format!("{invoice_number}.pdf"),
            "manageo/invoices",
            "image",
            Some(&inv_id_hex),
            "authenticated",
        )
        .await
        {
            Ok(uploaded) => {
                if !uploaded.public_id.is_empty() {
                    let _ = state
                        .db
                        .col("invoices")
                        .update_one(
                            filter,
                            doc! {
                                "$set": {
                                    "pdfPublicId": uploaded.public_id,
                                    "updatedAt": now_bson(),
                                }
                            },
                        )
                        .await;
                }
            }
            Err(err) => {
                tracing::warn!("Failed to upload invoice PDF to Cloudinary: {err}");
            }
        }
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("application/pdf"),
    );
    if let Ok(cd) = header::HeaderValue::from_str(&format!(
        "attachment; filename=\"{invoice_number}.pdf\""
    )) {
        headers.insert(header::CONTENT_DISPOSITION, cd);
    }
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store, max-age=0"),
    );

    Ok((StatusCode::OK, headers, Body::from(pdf_bytes)).into_response())
}

async fn verify_invoice_token(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> AppResult<Json<Value>> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err(AppError::bad_request("Missing token"));
    }

    let invoice = state
        .db
        .col("invoices")
        .find_one(doc! {
            "qrVerificationToken": trimmed,
            "isDeleted": { "$ne": true },
        })
        .await?
        .ok_or_else(|| AppError::not_found("Invoice not found or invalid token"))?;

    let issue_date = invoice
        .get("issueDate")
        .map(bson_to_json)
        .unwrap_or(Value::Null);

    Ok(Json(json!({
        "invoiceNumber": invoice.get_str("invoiceNumber").unwrap_or(""),
        "status": invoice.get_str("status").unwrap_or("draft"),
        "issueDate": issue_date,
        "clientName": invoice.get_str("clientName").unwrap_or(""),
        "totalAmount": doc_f64(&invoice, "totalAmount").to_string(),
        "currency": invoice.get_str("currency").unwrap_or("BDT"),
    })))
}

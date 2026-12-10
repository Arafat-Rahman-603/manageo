use std::collections::BTreeMap;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::Utc;
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha1::{Digest, Sha1};

use crate::config::Config;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadedAsset {
    pub url: String,
    pub public_id: String,
    pub resource_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

pub fn normalize_asset_resource_type(resource_type: Option<&str>, public_id: &str) -> String {
    let raw = resource_type.unwrap_or("").trim().to_lowercase();
    if raw == "image" || raw == "video" || raw == "raw" {
        return raw;
    }
    let lower = public_id.to_lowercase();
    if lower.ends_with(".mp4")
        || lower.ends_with(".webm")
        || lower.ends_with(".mov")
        || lower.ends_with(".mp3")
        || lower.ends_with(".m4a")
        || lower.ends_with(".wav")
        || lower.ends_with(".ogg")
        || lower.ends_with(".aac")
        || lower.contains("/ringtones/")
    {
        return "video".to_string();
    }
    if lower.ends_with(".pdf")
        || lower.ends_with(".doc")
        || lower.ends_with(".docx")
        || lower.ends_with(".xls")
        || lower.ends_with(".xlsx")
        || lower.ends_with(".txt")
        || lower.ends_with(".csv")
        || lower.ends_with(".zip")
    {
        return "raw".to_string();
    }
    "image".to_string()
}

pub fn sign_cloudinary_params(params: &BTreeMap<String, String>, api_secret: &str) -> String {
    let mut parts = Vec::with_capacity(params.len());
    for (k, v) in params {
        if !v.is_empty() {
            parts.push(format!("{k}={v}"));
        }
    }
    let payload = format!("{}{}", parts.join("&"), api_secret);
    let mut hasher = Sha1::new();
    hasher.update(payload.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generates a Cloudinary signed delivery URL compatible with Cloudinary Node SDK `cloudinary.url(..., { type: "authenticated", sign_url: true })`.
pub fn generate_signed_asset_url(
    config: &Config,
    public_id: &str,
    resource_type: Option<&str>,
    delivery_type: &str,
) -> String {
    let cloud = if config.cloudinary_cloud_name.is_empty() {
        "demo"
    } else {
        config.cloudinary_cloud_name.as_str()
    };
    let secret = config.cloudinary_api_secret.as_str();
    let rtype = normalize_asset_resource_type(resource_type, public_id);
    let clean_id = public_id.trim_start_matches('/');

    if delivery_type == "authenticated" && !secret.is_empty() {
        let to_sign = format!("{clean_id}{secret}");
        let mut hasher = Sha1::new();
        hasher.update(to_sign.as_bytes());
        let digest = hasher.finalize();
        // Cloudinary URL signature takes first 8 chars of base64url(sha1_bytes) with + -> - / -> _ (URL_SAFE_NO_PAD already uses - and _)
        let b64 = URL_SAFE_NO_PAD.encode(digest);
        let sig = &b64[..8.min(b64.len())];
        format!("https://res.cloudinary.com/{cloud}/{rtype}/authenticated/s--{sig}--/{clean_id}")
    } else {
        format!("https://res.cloudinary.com/{cloud}/{rtype}/{delivery_type}/{clean_id}")
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn upload_bytes_to_cloudinary(
    http: &reqwest::Client,
    config: &Config,
    bytes: Vec<u8>,
    filename: &str,
    folder: &str,
    resource_type: &str,
    public_id_override: Option<&str>,
    delivery_type: &str,
) -> AppResult<UploadedAsset> {
    if config.cloudinary_cloud_name.is_empty()
        || config.cloudinary_api_key.is_empty()
        || config.cloudinary_api_secret.is_empty()
    {
        return Err(AppError::internal(
            "Cloudinary credentials are not configured on backend",
        ));
    }

    let timestamp = Utc::now().timestamp().to_string();
    let mut sign_params = BTreeMap::new();
    sign_params.insert("folder".to_string(), folder.to_string());
    sign_params.insert("timestamp".to_string(), timestamp.clone());
    sign_params.insert("type".to_string(), delivery_type.to_string());
    if let Some(pid) = public_id_override {
        sign_params.insert("public_id".to_string(), pid.to_string());
    } else {
        sign_params.insert("unique_filename".to_string(), "true".to_string());
        sign_params.insert("use_filename".to_string(), "true".to_string());
    }

    let signature = sign_cloudinary_params(&sign_params, &config.cloudinary_api_secret);

    let file_part = Part::bytes(bytes).file_name(filename.to_string());
    let mut form = Form::new()
        .part("file", file_part)
        .text("api_key", config.cloudinary_api_key.clone())
        .text("timestamp", timestamp)
        .text("signature", signature)
        .text("folder", folder.to_string())
        .text("type", delivery_type.to_string());

    if let Some(pid) = public_id_override {
        form = form.text("public_id", pid.to_string());
    } else {
        form = form
            .text("unique_filename", "true".to_string())
            .text("use_filename", "true".to_string());
    }

    let url = format!(
        "https://api.cloudinary.com/v1_1/{}/{}/upload",
        config.cloudinary_cloud_name, resource_type
    );

    let res = http
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| AppError::internal(format!("Cloudinary request failed: {e}")))?;

    let status = res.status();
    let body: Value = res
        .json()
        .await
        .map_err(|e| AppError::internal(format!("Invalid Cloudinary response: {e}")))?;

    if !status.is_success() {
        let msg = body
            .pointer("/error/message")
            .and_then(|v| v.as_str())
            .unwrap_or("Cloudinary upload failed");
        return Err(AppError::internal(msg));
    }

    let public_id = body
        .get("public_id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let secure_url = body
        .get("secure_url")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let rtype = body
        .get("resource_type")
        .and_then(|v| v.as_str())
        .unwrap_or(resource_type)
        .to_string();

    Ok(UploadedAsset {
        url: secure_url,
        public_id,
        resource_type: rtype,
        original_filename: Some(filename.to_string()),
        bytes: body.get("bytes").and_then(|v| v.as_u64()),
        format: body
            .get("format")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

pub async fn destroy_cloudinary_asset(
    http: &reqwest::Client,
    config: &Config,
    public_id: &str,
    resource_type: Option<&str>,
) -> AppResult<()> {
    if public_id.trim().is_empty()
        || config.cloudinary_cloud_name.is_empty()
        || config.cloudinary_api_key.is_empty()
        || config.cloudinary_api_secret.is_empty()
    {
        return Ok(());
    }

    let rtype = normalize_asset_resource_type(resource_type, public_id);
    for delivery_type in ["authenticated", "upload"] {
        let timestamp = Utc::now().timestamp().to_string();
        let mut sign_params = BTreeMap::new();
        sign_params.insert("invalidate".to_string(), "true".to_string());
        sign_params.insert("public_id".to_string(), public_id.to_string());
        sign_params.insert("timestamp".to_string(), timestamp.clone());
        sign_params.insert("type".to_string(), delivery_type.to_string());
        let signature = sign_cloudinary_params(&sign_params, &config.cloudinary_api_secret);

        let url = format!(
            "https://api.cloudinary.com/v1_1/{}/{}/destroy",
            config.cloudinary_cloud_name, rtype
        );
        let res = http
            .post(&url)
            .form(&[
                ("public_id", public_id),
                ("timestamp", timestamp.as_str()),
                ("api_key", config.cloudinary_api_key.as_str()),
                ("signature", signature.as_str()),
                ("type", delivery_type),
                ("invalidate", "true"),
            ])
            .send()
            .await;

        if let Ok(resp) = res {
            if let Ok(json) = resp.json::<Value>().await {
                if json.get("result").and_then(|v| v.as_str()) == Some("ok") {
                    return Ok(());
                }
            }
        }
    }
    Ok(())
}

pub async fn delete_attachments_list(
    http: &reqwest::Client,
    config: &Config,
    attachments: &[(&str, Option<&str>)],
) {
    for (public_id, rtype) in attachments {
        if !public_id.trim().is_empty() {
            let _ = destroy_cloudinary_asset(http, config, public_id, *rtype).await;
        }
    }
}


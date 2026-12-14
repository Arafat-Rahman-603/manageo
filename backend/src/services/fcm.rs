use std::time::{Duration, Instant};

use chrono::Utc;
use futures::stream::{self, StreamExt};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{OnceCell, RwLock};

use crate::config::Config;

#[derive(Clone, Debug)]
pub struct PushTarget {
    pub token: String,
    pub is_android_native: bool,
}

#[derive(Serialize)]
struct FcmJwtClaims<'a> {
    iss: &'a str,
    scope: &'a str,
    aud: &'a str,
    iat: i64,
    exp: i64,
}

static OAUTH_CACHE: OnceCell<RwLock<Option<(String, Instant)>>> = OnceCell::const_new();

async fn oauth_cache() -> &'static RwLock<Option<(String, Instant)>> {
    OAUTH_CACHE.get_or_init(|| async { RwLock::new(None) }).await
}

fn is_permanent_token_error(err_body: &str) -> bool {
    err_body.contains("UNREGISTERED")
        || err_body.contains("NOT_FOUND")
        || err_body.contains("Requested entity was not found")
        || err_body.contains("not a valid FCM registration token")
}

async fn get_fcm_access_token(http: &reqwest::Client, config: &Config) -> Option<String> {
    if config.firebase_client_email.is_empty()
        || config.firebase_private_key.is_empty()
        || config.firebase_project_id.is_empty()
    {
        return None;
    }

    let cache = oauth_cache().await;
    {
        let guard = cache.read().await;
        if let Some((tok, expires_at)) = guard.as_ref() {
            if Instant::now() + Duration::from_secs(300) < *expires_at {
                return Some(tok.clone());
            }
        }
    }

    let now = Utc::now().timestamp();
    let claims = FcmJwtClaims {
        iss: &config.firebase_client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3500,
    };

    let key = match EncodingKey::from_rsa_pem(config.firebase_private_key.as_bytes()) {
        Ok(k) => k,
        Err(err) => {
            tracing::error!(error = %err, "Failed to parse FIREBASE_PRIVATE_KEY PEM for FCM OAuth");
            return None;
        }
    };
    let jwt = match encode(&Header::new(Algorithm::RS256), &claims, &key) {
        Ok(j) => j,
        Err(err) => {
            tracing::error!(error = %err, "Failed to sign FCM JWT");
            return None;
        }
    };

    let res = match http
        .post("https://oauth2.googleapis.com/token")
        .timeout(Duration::from_secs(10))
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", jwt.as_str()),
        ])
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::error!(error = %err, "FCM OAuth HTTP request failed");
            return None;
        }
    };

    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        tracing::error!(
            status = %status,
            body = %body.chars().take(240).collect::<String>(),
            "FCM OAuth token endpoint returned non-success status"
        );
        return None;
    }

    let body: Value = match res.json().await {
        Ok(b) => b,
        Err(err) => {
            tracing::error!(error = %err, "Failed to parse FCM OAuth JSON response");
            return None;
        }
    };

    let token = body
        .get("access_token")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())?;
    let expires_in = body
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(3600);
    let expires_at = Instant::now() + Duration::from_secs(expires_in.max(60));

    let mut guard = cache.write().await;
    *guard = Some((token.clone(), expires_at));
    Some(token)
}

pub async fn send_fcm_push_to_tokens(
    http: &reqwest::Client,
    config: &Config,
    targets: &[PushTarget],
    title: &str,
    body_text: &str,
    link: Option<&str>,
    data: Value,
) -> (usize, usize, Vec<String>) {
    if targets.is_empty() {
        return (0, 0, Vec::new());
    }
    let Some(access_token) = get_fcm_access_token(http, config).await else {
        tracing::warn!(
            "FCM access token unavailable (check FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY / PROJECT_ID)"
        );
        return (0, targets.len(), Vec::new());
    };

    let url = format!(
        "https://fcm.googleapis.com/v1/projects/{}/messages:send",
        config.firebase_project_id
    );

    let mut string_data = serde_json::Map::new();
    if let Some(obj) = data.as_object() {
        for (k, v) in obj {
            string_data.insert(
                k.clone(),
                Value::String(
                    v.as_str()
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| v.to_string()),
                ),
            );
        }
    }
    string_data
        .entry("title".to_string())
        .or_insert_with(|| Value::String(title.to_string()));
    string_data
        .entry("body".to_string())
        .or_insert_with(|| Value::String(body_text.to_string()));
    if let Some(l) = link {
        string_data.insert("link".to_string(), Value::String(l.to_string()));
        string_data.insert("url".to_string(), Value::String(l.to_string()));
    }

    let notif_type = string_data
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let is_call = notif_type == "comm_call" || notif_type == "ai_incident";
    let channel_id = if is_call {
        "calls"
    } else if notif_type == "comm_message" || notif_type == "bubble_test" {
        "messages"
    } else {
        "reminders"
    };
    string_data.insert(
        "channelId".to_string(),
        Value::String(channel_id.to_string()),
    );

    let android_ttl = if notif_type == "comm_call" {
        "45s"
    } else {
        "86400s"
    };
    let webpush_ttl = if notif_type == "comm_call" {
        "45"
    } else {
        "86400"
    };

    let results = stream::iter(targets.iter().cloned())
        .map(|target| {
            let http = http.clone();
            let url = url.clone();
            let access_token = access_token.clone();
            let string_data = string_data.clone();
            let title = title.to_string();
            let body_text = body_text.to_string();
            let link = link.map(|s| s.to_string());
            let channel_id = channel_id.to_string();
            async move {
                let payload = if target.is_android_native {
                    // Data-only high-priority message so Android invokes FirebaseMessagingService.onMessageReceived even when app is closed
                    json!({
                        "message": {
                            "token": target.token,
                            "data": Value::Object(string_data),
                            "android": {
                                "priority": "high",
                                "ttl": android_ttl
                            }
                        }
                    })
                } else {
                    let mut webpush = json!({
                        "headers": {
                            "Urgency": "high",
                            "TTL": webpush_ttl
                        },
                        "notification": {
                            "title": title,
                            "body": body_text,
                            "icon": "/icon-192x192.png",
                            "badge": "/monochrome-icon.png",
                            "requireInteraction": is_call
                        }
                    });
                    if let Some(l) = link.as_deref() {
                        webpush["fcm_options"] = json!({ "link": l });
                    }

                    json!({
                        "message": {
                            "token": target.token,
                            "notification": {
                                "title": title,
                                "body": body_text
                            },
                            "data": Value::Object(string_data),
                            "android": {
                                "priority": "high",
                                "notification": {
                                    "channel_id": channel_id,
                                    "sound": "default"
                                }
                            },
                            "webpush": webpush
                        }
                    })
                };

                match http
                    .post(&url)
                    .timeout(Duration::from_secs(10))
                    .bearer_auth(&access_token)
                    .json(&payload)
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => (true, None),
                    Ok(resp) => {
                        let status = resp.status();
                        let err_body = resp.text().await.unwrap_or_default();
                        let invalid = if is_permanent_token_error(&err_body) {
                            Some(target.token.clone())
                        } else {
                            None
                        };
                        tracing::warn!(
                            status = %status,
                            android_native = target.is_android_native,
                            error_snippet = %err_body.chars().take(180).collect::<String>(),
                            "FCM send failed"
                        );
                        (false, invalid)
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "FCM HTTP request error");
                        (false, None)
                    }
                }
            }
        })
        .buffer_unordered(10)
        .collect::<Vec<(bool, Option<String>)>>()
        .await;

    let mut sent = 0;
    let mut failed = 0;
    let mut invalid_tokens: Vec<String> = Vec::new();
    for (ok, inv) in results {
        if ok {
            sent += 1;
        } else {
            failed += 1;
        }
        if let Some(tok) = inv {
            invalid_tokens.push(tok);
        }
    }

    (sent, failed, invalid_tokens)
}

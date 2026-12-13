use chrono::Utc;
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::Serialize;
use serde_json::{json, Value};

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

async fn get_fcm_access_token(http: &reqwest::Client, config: &Config) -> Option<String> {
    if config.firebase_client_email.is_empty()
        || config.firebase_private_key.is_empty()
        || config.firebase_project_id.is_empty()
    {
        return None;
    }

    let now = Utc::now().timestamp();
    let claims = FcmJwtClaims {
        iss: &config.firebase_client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3500,
    };

    let key = EncodingKey::from_rsa_pem(config.firebase_private_key.as_bytes()).ok()?;
    let jwt = encode(&Header::new(Algorithm::RS256), &claims, &key).ok()?;

    let res = http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
            ("assertion", jwt.as_str()),
        ])
        .send()
        .await
        .ok()?;
    let body: Value = res.json().await.ok()?;
    body.get("access_token")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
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
    let mut sent = 0;
    let mut failed = 0;
    let mut invalid_tokens: Vec<String> = Vec::new();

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

    for target in targets {
        let payload = if target.is_android_native {
            // Data-only high-priority message so Android always invokes FirebaseMessagingService.onMessageReceived even when app is closed
            json!({
                "message": {
                    "token": target.token,
                    "data": Value::Object(string_data.clone()),
                    "android": {
                        "priority": "high",
                        "ttl": "86400s"
                    }
                }
            })
        } else {
            let mut webpush = json!({
                "headers": {
                    "Urgency": "high",
                    "TTL": "86400"
                },
                "notification": {
                    "title": title,
                    "body": body_text,
                    "icon": "/icon-192x192.png",
                    "badge": "/monochrome-icon.png",
                    "requireInteraction": is_call
                }
            });
            if let Some(l) = link {
                webpush["fcm_options"] = json!({ "link": l });
            }

            json!({
                "message": {
                    "token": target.token,
                    "notification": {
                        "title": title,
                        "body": body_text
                    },
                    "data": Value::Object(string_data.clone()),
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
            .bearer_auth(&access_token)
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => sent += 1,
            Ok(resp) => {
                failed += 1;
                let status = resp.status();
                let err_body = resp.text().await.unwrap_or_default();
                if err_body.contains("UNREGISTERED") || err_body.contains("INVALID_ARGUMENT") {
                    invalid_tokens.push(target.token.clone());
                }
                tracing::warn!(
                    status = %status,
                    android_native = target.is_android_native,
                    error_snippet = %err_body.chars().take(180).collect::<String>(),
                    "FCM send failed"
                );
            }
            Err(err) => {
                failed += 1;
                tracing::warn!(error = %err, "FCM HTTP request error");
            }
        }
    }

    (sent, failed, invalid_tokens)
}


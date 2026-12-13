use chrono::Utc;
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::Serialize;
use serde_json::{json, Value};

use crate::config::Config;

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
    tokens: &[String],
    title: &str,
    body_text: &str,
    link: Option<&str>,
    data: Value,
) -> (usize, usize) {
    if tokens.is_empty() {
        return (0, 0);
    }
    let Some(access_token) = get_fcm_access_token(http, config).await else {
        return (0, tokens.len());
    };

    let url = format!(
        "https://fcm.googleapis.com/v1/projects/{}/messages:send",
        config.firebase_project_id
    );
    let mut sent = 0;
    let mut failed = 0;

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
    if let Some(l) = link {
        string_data.insert("link".to_string(), Value::String(l.to_string()));
        string_data.insert("url".to_string(), Value::String(l.to_string()));
    }

    let notif_type = string_data
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let is_call = notif_type == "comm_call" || notif_type == "ai_incident";
    let channel_id = if is_call {
        "calls"
    } else if notif_type == "comm_message" {
        "messages"
    } else {
        "reminders"
    };

    for token in tokens {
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

        let payload = json!({
            "message": {
                "token": token,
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
        });
        match http
            .post(&url)
            .bearer_auth(&access_token)
            .json(&payload)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => sent += 1,
            _ => failed += 1,
        }
    }

    (sent, failed)
}


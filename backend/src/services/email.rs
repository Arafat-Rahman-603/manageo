use serde_json::json;

use crate::config::Config;

pub async fn send_email(
    http: &reqwest::Client,
    config: &Config,
    to: &str,
    subject: &str,
    html: &str,
    text: Option<&str>,
) -> Result<(), String> {
    if config.resend_api_key.is_empty() {
        tracing::warn!(
            "RESEND_API_KEY not configured; skipping email to '{}' with subject '{}'",
            to,
            subject
        );
        return Ok(());
    }

    let mut body = json!({
        "from": config.resend_sender_email,
        "to": [to],
        "subject": subject,
        "html": html,
    });
    if let Some(txt) = text {
        body["text"] = json!(txt);
    }

    let res = http
        .post("https://api.resend.com/emails")
        .bearer_auth(&config.resend_api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Resend HTTP request failed: {e}"))?;

    if !res.status().is_success() {
        let status = res.status();
        let err_text = res.text().await.unwrap_or_default();
        return Err(format!("Resend error ({status}): {err_text}"));
    }

    Ok(())
}


use std::env;
use std::path::Path;

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub mongodb_uri: String,
    pub nextauth_secret: String,
    pub app_url: String,
    pub cron_secret: String,
    pub cloudinary_cloud_name: String,
    pub cloudinary_api_key: String,
    pub cloudinary_api_secret: String,
    pub resend_api_key: String,
    pub resend_sender_email: String,
    #[allow(dead_code)]
    pub resend_sender_name: String,
    pub contact_receiver_email: String,
    pub ai_default_provider: String,
    pub openrouter_api_key: String,
    pub openrouter_default_model: String,
    pub openrouter_fallback_models: Vec<String>,
    pub openai_api_key: String,
    pub gemini_api_key: String,
    pub firebase_project_id: String,
    pub firebase_client_email: String,
    pub firebase_private_key: String,
    pub coturn_urls: Vec<String>,
    pub coturn_secret: String,
}

/// Parse `.env` files literally (matching Node.js `dotenv`, without bash `$VAR` expansion).
fn load_env_file_tolerant(path: &Path) {
    if !path.exists() {
        return;
    }
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cleaned = trimmed
            .strip_prefix("export ")
            .map(str::trim_start)
            .unwrap_or(trimmed);
        let Some((key_raw, val_raw)) = cleaned.split_once('=') else {
            continue;
        };
        let key = key_raw.trim();
        let valid_key = !key.is_empty()
            && key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !valid_key {
            continue;
        }
        if env::var_os(key).is_some() {
            continue;
        }
        let val = val_raw.trim();
        let parsed = if val.starts_with('"') && val.ends_with('"') && val.len() >= 2 {
            val[1..val.len() - 1].replace("\\n", "\n")
        } else if val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2 {
            val[1..val.len() - 1].to_string()
        } else {
            val.to_string()
        };
        env::set_var(key, parsed);
    }
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        for candidate in [
            ".env.local",
            ".env",
            "backend/.env.local",
            "backend/.env",
            "../.env.local",
            "../.env",
        ] {
            load_env_file_tolerant(Path::new(candidate));
        }

        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("RUST_BACKEND_PORT")
            .ok()
            .or_else(|| env::var("PORT").ok())
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(4000);

        let mongodb_uri = env::var("MONGODB_URI")
            .unwrap_or_else(|_| "mongodb://127.0.0.1:27017/manageo".to_string())
            .trim()
            .to_string();

        let nextauth_secret = env::var("NEXTAUTH_SECRET")
            .unwrap_or_default()
            .trim()
            .to_string();
        if nextauth_secret.is_empty() {
            return Err("NEXTAUTH_SECRET is required and cannot be empty".to_string());
        }

        let app_url = env::var("NEXT_PUBLIC_APP_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| env::var("NEXTAUTH_URL").ok().filter(|s| !s.trim().is_empty()))
            .unwrap_or_else(|| "http://localhost:3000".to_string())
            .trim_end_matches('/')
            .to_string();

        let fallback_models_raw = env::var("OPENROUTER_FALLBACK_MODELS").unwrap_or_else(|_| {
            "google/gemma-2-9b-it:free,qwen/qwen-2.5-72b-instruct:free".to_string()
        });
        let openrouter_fallback_models = fallback_models_raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        Ok(Self {
            host,
            port,
            mongodb_uri,
            nextauth_secret,
            app_url,
            cron_secret: env::var("CRON_SECRET").unwrap_or_default().trim().to_string(),
            cloudinary_cloud_name: env::var("CLOUDINARY_CLOUD_NAME")
                .unwrap_or_default()
                .trim()
                .to_string(),
            cloudinary_api_key: env::var("CLOUDINARY_API_KEY")
                .unwrap_or_default()
                .trim()
                .to_string(),
            cloudinary_api_secret: env::var("CLOUDINARY_API_SECRET")
                .unwrap_or_default()
                .trim()
                .to_string(),
            resend_api_key: env::var("RESEND_API_KEY")
                .unwrap_or_default()
                .trim()
                .to_string(),
            resend_sender_email: env::var("RESEND_SENDER_EMAIL")
                .unwrap_or_else(|_| "Manageo <noreply@manageo.app>".to_string()),
            resend_sender_name: env::var("RESEND_SENDER_NAME")
                .unwrap_or_else(|_| "Manageo".to_string()),
            contact_receiver_email: env::var("CONTACT_RECEIVER_EMAIL")
                .unwrap_or_default()
                .trim()
                .to_string(),
            ai_default_provider: env::var("AI_DEFAULT_PROVIDER")
                .unwrap_or_else(|_| "openrouter".to_string())
                .trim()
                .to_lowercase(),
            openrouter_api_key: env::var("OPENROUTER_API_KEY")
                .unwrap_or_default()
                .trim()
                .to_string(),
            openrouter_default_model: env::var("OPENROUTER_DEFAULT_MODEL")
                .unwrap_or_else(|_| "meta-llama/llama-3.3-70b-instruct:free".to_string())
                .trim()
                .to_string(),
            openrouter_fallback_models,
            openai_api_key: env::var("OPENAI_API_KEY")
                .unwrap_or_default()
                .trim()
                .to_string(),
            gemini_api_key: env::var("GEMINI_API_KEY")
                .unwrap_or_default()
                .trim()
                .to_string(),
            firebase_project_id: env::var("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
                .unwrap_or_default()
                .trim()
                .to_string(),
            firebase_client_email: env::var("FIREBASE_ADMIN_CLIENT_EMAIL")
                .unwrap_or_default()
                .trim()
                .to_string(),
            firebase_private_key: env::var("FIREBASE_ADMIN_PRIVATE_KEY")
                .unwrap_or_default()
                .replace("\\n", "\n"),
            coturn_urls: env::var("COTURN_URLS")
                .or_else(|_| env::var("NEXT_PUBLIC_TURN_URL"))
                .unwrap_or_default()
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            coturn_secret: env::var("COTURN_SECRET")
                .unwrap_or_default()
                .trim()
                .to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::load_env_file_tolerant;
    use std::env;

    #[test]
    fn parses_unquoted_dollar_secrets_literally() {
        let tmp_path = env::temp_dir().join(format!("manageo_env_test_{}.env", std::process::id()));
        let key_dollar = "MANAGEO_TEST_DOLLAR_SECRET_UNIT";
        let key_export = "MANAGEO_TEST_EXPORTED_KEY_UNIT";
        let key_quoted = "MANAGEO_TEST_QUOTED_KEY_UNIT";
        env::remove_var(key_dollar);
        env::remove_var(key_export);
        env::remove_var(key_quoted);

        let content = format!(
            "# comment line\n{key_dollar}=abc$def$123xyz\nexport {key_export}=val_export\n{key_quoted}='literal$single'\n"
        );
        std::fs::write(&tmp_path, content).unwrap();

        load_env_file_tolerant(&tmp_path);
        let _ = std::fs::remove_file(&tmp_path);

        assert_eq!(env::var(key_dollar).unwrap(), "abc$def$123xyz");
        assert_eq!(env::var(key_export).unwrap(), "val_export");
        assert_eq!(env::var(key_quoted).unwrap(), "literal$single");

        env::remove_var(key_dollar);
        env::remove_var(key_export);
        env::remove_var(key_quoted);
    }
}


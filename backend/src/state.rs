use std::sync::Arc;

use crate::config::Config;
use crate::db::Db;
use crate::services::realtime_hub::RealtimeHub;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Db,
    pub http: reqwest::Client,
    pub hub: Arc<RealtimeHub>,
}

impl AppState {
    pub fn new(config: Config, db: Db) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(45))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            config: Arc::new(config),
            db,
            http,
            hub: Arc::new(RealtimeHub::new()),
        }
    }
}


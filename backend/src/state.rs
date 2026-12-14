use std::sync::atomic::AtomicI64;
use std::sync::Arc;

use chrono::Utc;
use dashmap::DashMap;

use crate::config::Config;
use crate::db::Db;
use crate::services::realtime_hub::RealtimeHub;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Db,
    pub http: reqwest::Client,
    pub hub: Arc<RealtimeHub>,
    pub rate_limits: Arc<DashMap<String, Vec<i64>>>,
    pub last_daily_summary_epoch: Arc<AtomicI64>,
}

/// Pure sliding-window rate limiter helper operating on a shared DashMap.
pub fn check_sliding_rate_limit(
    rate_limits: &DashMap<String, Vec<i64>>,
    key: &str,
    max_requests: usize,
    window_secs: i64,
) -> bool {
    let now = Utc::now().timestamp();
    let cutoff = now - window_secs;
    let mut entry = rate_limits.entry(key.to_string()).or_default();
    entry.retain(|&ts| ts > cutoff);
    if entry.len() >= max_requests {
        return false;
    }
    entry.push(now);
    true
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
            rate_limits: Arc::new(DashMap::new()),
            last_daily_summary_epoch: Arc::new(AtomicI64::new(0)),
        }
    }

    /// Sliding-window in-memory rate limiter for sensitive auth/OTP endpoints.
    pub fn check_rate_limit(&self, key: &str, max_requests: usize, window_secs: i64) -> bool {
        check_sliding_rate_limit(&self.rate_limits, key, max_requests, window_secs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sliding_rate_limit_enforces_cap_and_separates_keys() {
        let map: DashMap<String, Vec<i64>> = DashMap::new();
        assert!(check_sliding_rate_limit(&map, "login:ip1", 3, 60));
        assert!(check_sliding_rate_limit(&map, "login:ip1", 3, 60));
        assert!(check_sliding_rate_limit(&map, "login:ip1", 3, 60));
        assert!(!check_sliding_rate_limit(&map, "login:ip1", 3, 60));
        assert!(check_sliding_rate_limit(&map, "login:ip2", 3, 60));
    }
}

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use mongodb::bson::doc;
use serde_json::{json, Value};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health_check))
        .route("/api/health", get(health_check))
}

async fn health_check(State(state): State<AppState>) -> Json<Value> {
    let mongo_ok = state
        .db
        .database
        .run_command(doc! { "ping": 1 })
        .await
        .is_ok();

    Json(json!({
        "status": if mongo_ok { "ok" } else { "degraded" },
        "service": "manageo-backend-rust",
        "mongodb": mongo_ok,
        "timestamp": chrono::Utc::now().to_rfc3339()
    }))
}


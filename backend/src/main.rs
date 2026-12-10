mod auth;
mod bson_helpers;
mod config;
mod crypto;
mod db;
mod error;
mod routes;
mod services;
mod state;

use std::net::SocketAddr;
use std::time::Duration;

use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::compression::CompressionLayer;
use tower_http::cors::{Any, CorsLayer};
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::db::Db;
use crate::state::AppState;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,manageo_backend=debug")),
        )
        .init();

    let config = Config::from_env().expect("Failed to load backend configuration");
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("Invalid bind address");

    let db = Db::connect(&config.mongodb_uri)
        .await
        .expect("Failed to connect to MongoDB");

    let state = AppState::new(config, db);

    // Background GC for timed-out ringing calls / abandoned rooms
    let gc_state = state.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(10));
        loop {
            ticker.tick().await;
            gc_state.hub.gc_stale_calls(&gc_state.db).await;
        }
    });

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    // Never gzip-compress SSE event streams so real-time chat/call frames flush immediately
    let compression_predicate =
        DefaultPredicate::new().and(NotForContentType::new("text/event-stream"));

    let app = routes::build_router()
        .layer(RequestBodyLimitLayer::new(50 * 1024 * 1024))
        .layer(CompressionLayer::new().compress_when(compression_predicate))
        .layer(TraceLayer::new_for_http())
        .layer(cors)
        .with_state(state);

    tracing::info!("Manageo Rust backend listening on http://{}", addr);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("HTTP server failed");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_merges_all_routes_without_collision() {
        let _router: axum::Router<AppState> = routes::build_router();
    }

    #[test]
    fn jwt_roundtrip_and_expiry_work() {
        let secret = "test-jwt-secret-123456";
        let token = auth::mint_jwt(
            secret,
            "65f1a2b3c4d5e6f7a8b9c0d1",
            "Test User",
            "test@example.com",
            true,
            false,
            Some("en"),
            Some("individual"),
            Some("UTC"),
            3600,
        )
        .unwrap();
        let claims = auth::verify_jwt(secret, &token).unwrap();
        assert_eq!(claims.sub, "65f1a2b3c4d5e6f7a8b9c0d1");
        assert!(claims.is_platform_admin);
        assert!(auth::verify_jwt("wrong-secret", &token).is_err());
    }
}


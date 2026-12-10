pub mod admin;
pub mod ai;
pub mod assets;
pub mod auth;
pub mod calls;
pub mod comm;
pub mod custom_sections;
pub mod dashboard;
pub mod documents;
pub mod finance;
pub mod health;
pub mod ideas;
pub mod incidents;
pub mod invoices;
pub mod mcp;
pub mod navigation;
pub mod notes;
pub mod notifications;
pub mod oauth;
pub mod reminders;
pub mod routines;
pub mod support;
pub mod tasks;
pub mod trash;
pub mod users;
pub mod vault;
pub mod workspaces;

use axum::Router;

use crate::state::AppState;

pub fn build_router() -> Router<AppState> {
    Router::new()
        .merge(health::router())
        .merge(auth::router())
        .merge(users::router())
        .merge(workspaces::router())
        .merge(navigation::router())
        .merge(tasks::router())
        .merge(routines::router())
        .merge(notes::router())
        .merge(ideas::router())
        .merge(reminders::router())
        .merge(documents::router())
        .merge(trash::router())
        .merge(custom_sections::router())
        .merge(dashboard::router())
        .merge(finance::router())
        .merge(invoices::router())
        .merge(vault::router())
        .merge(comm::router())
        .merge(calls::router())
        .merge(notifications::router())
        .merge(assets::router())
        .merge(incidents::router())
        .merge(ai::router())
        .merge(mcp::router())
        .merge(oauth::router())
        .merge(support::router())
        .merge(admin::router())
}

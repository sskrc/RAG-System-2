//! Who a request is from (architecture-review-identity-2026-10-17.md,
//! AR-25). The auth middleware puts one [`Principal`] in the request's
//! extensions, and the handlers take it through the extractors here. No
//! identity is read from, or written into, a header: the middleware used to
//! write the uid into `X-User-ID`, each handler parsed it back (four ways),
//! and the internal token let its holder choose the uid.

use crate::api::error::AppError;
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

/// Who a request is from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Principal {
    /// A user: a session, a WebDAV login, or the no-auth operator.
    User(u32),
    /// A worker of this machine with the internal token. It acts as the
    /// system (uid 0), and cannot speak for a user.
    Worker,
    /// An AI node with its own token: no identity at all.
    AiNode,
}

impl Principal {
    /// The uid the request acts as; `None` for an AI node.
    pub fn uid(self) -> Option<u32> {
        match self {
            Principal::User(uid) => Some(uid),
            Principal::Worker => Some(0),
            Principal::AiNode => None,
        }
    }

    /// The principal the middleware left on a request, if any.
    pub fn of(parts: &Parts) -> Option<Principal> {
        parts.extensions.get::<Principal>().copied()
    }
}

/// Extractor: the uid the request acts as, or `401` (no principal: a route
/// outside the middleware; an AI node).
///
/// ```ignore
/// async fn handler(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) { .. }
/// ```
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuthUid(pub u32);

#[axum::async_trait]
impl<S: Send + Sync> axum::extract::FromRequestParts<S> for AuthUid {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Principal::of(parts)
            .and_then(Principal::uid)
            .map(AuthUid)
            .ok_or_else(|| AppError::new(StatusCode::UNAUTHORIZED, "Not signed in").into_response())
    }
}

#[cfg(test)]
mod tests {
    use crate::common::source_scan::{production_lines, rust_sources};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    /// What the workers' middleware lets through as whom: the uid a handler
    /// sees, or the refusal.
    async fn as_worker(state: &std::sync::Arc<crate::api::ApiState>, path: &str, token: &str) -> (StatusCode, String) {
        let app = axum::Router::new()
            .route("/api/v1/worker/*rest", axum::routing::get(|super::AuthUid(uid): super::AuthUid| async move { uid.to_string() }))
            .layer(axum::middleware::from_fn_with_state(state.clone(), crate::api::middleware::worker_middleware))
            .with_state(state.clone());
        let request = Request::get(path)
            .header("X-Internal-Token", token)
            .header("X-User-ID", "10001")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    /// AR-25・AR-26: the internal token acts as the system on the workers'
    /// routes and cannot choose a user; a uid the caller writes in a header
    /// is nobody's business. The AI node's token is no identity at all, and
    /// reaches only its one path. Neither token opens a user's route.
    #[tokio::test]
    async fn a_token_cannot_choose_who_it_is() {
        let mut state = crate::api::test_support::test_state();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer { auth_enabled: Some(true), ..Default::default() })
            .unwrap();
        crate::api::test_support::app_mut(&mut state).ai_internal_token = Some("ai-token".to_string());
        std::sync::Arc::get_mut(&mut state).unwrap().internal_token = Some("worker-token".to_string());
        assert_eq!(as_worker(&state, "/api/v1/worker/tasks/claim", "worker-token").await, (StatusCode::OK, "0".to_string()));
        assert_eq!(as_worker(&state, "/api/v1/worker/tasks/claim", "ai-token").await.0, StatusCode::FORBIDDEN);
        // On its own path the AI node is let in, as nobody.
        assert_eq!(as_worker(&state, "/api/v1/worker/ai/worker-config", "ai-token").await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(as_worker(&state, "/api/v1/worker/tasks/claim", "wrong").await.0, StatusCode::FORBIDDEN);
        for token in ["worker-token", "ai-token"] {
            let request = Request::get("/api/fs/user/info").header("X-Internal-Token", token).body(Body::empty()).unwrap();
            let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{token}");
        }
    }

    /// AR-25: the identity is the middleware's `Principal`, never a header.
    /// No production code names the old headers, so a handler cannot read
    /// a uid a caller wrote, and nothing passes one on as a header.
    #[test]
    fn no_identity_travels_in_a_header() {
        let header = regex::Regex::new(r#"(?i)"x-user-(?:id|is-admin)"|"x-role""#).unwrap();
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if header.is_match(line) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "take the caller from the Principal:\n{}", found.join("\n"));
    }
}

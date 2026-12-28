use crate::api::error::{AppError, ErrorCode};
use crate::common::settings::{Invalid, SettingError, Settings, SettingsLayer};
use axum::{
    extract::{Multipart, Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Json},
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone)]
struct SetupState {
    /// What the settings are before the wizard: the environment's and what
    /// was saved. The form is laid over it.
    configured: SettingsLayer,
    payload_tx: Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Sender<SettingsLayer>>>>,
    shutdown_tx: tokio::sync::mpsc::Sender<()>,
    branding_assets: Arc<crate::api::branding::BrandingAssets>,
    /// What the wizard has to send in [`SETUP_TOKEN_HEADER`] to change
    /// anything (SR-7).
    setup_token: String,
    /// Where it was written, for the wizard to name.
    setup_token_file: PathBuf,
    /// Third parties (Google's code exchange): `Clients::external`.
    external: reqwest::Client,
    /// The identity provider's discovery: `Clients::identity`.
    identity: reqwest::Client,
}

/// How long the wizard waits for the identity provider to answer.
const ISSUER_CHECK_LIMIT: std::time::Duration = std::time::Duration::from_secs(5);

/// The header carrying the one-time setup token. Whoever sent the first
/// POST used to decide the whole configuration — auth off, any host path as
/// a backend — while the setup server was up (SR-7). Caddy also refuses
/// /api/setup from anywhere but the server itself; the token is what still
/// holds when that is not in front.
pub const SETUP_TOKEN_HEADER: &str = "x-setup-token";

/// A fresh token, written to `path` readable by its owner only (the backend
/// runs as root). An old file is replaced, never followed.
fn write_setup_token(path: &std::path::Path) -> std::io::Result<String> {
    use rand::RngCore;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    writeln!(file, "{token}")?;
    Ok(token)
}

/// The routes that change something take the setup token; reading the
/// defaults and the status do not.
async fn require_setup_token(
    State(state): State<Arc<SetupState>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let presented = request
        .headers()
        .get(SETUP_TOKEN_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    if !crate::common::util::constant_time_eq(presented.as_bytes(), state.setup_token.as_bytes()) {
        return AppError::forbidden(format!(
                "Setup token required: the value in {} on the server",
                state.setup_token_file.display()
            ))
            .into_response();
    }
    next.run(request).await
}

/// Serve the first-time setup wizard until it is submitted, over the
/// settings `configured` gives. Returns them with the form's laid over.
/// `config_dir` holds the branding assets and, while this runs, the setup
/// token.
pub async fn start_setup_server(config_dir: PathBuf, configured: SettingsLayer) -> Option<SettingsLayer> {
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::mpsc::channel(1);
    let (payload_tx, payload_rx) = tokio::sync::oneshot::channel();
    let branding_assets = Arc::new(crate::api::branding::BrandingAssets::new(config_dir.join("branding")));
    let setup_token_file = config_dir.join("setup-token");
    let setup_token = match write_setup_token(&setup_token_file) {
        Ok(token) => token,
        Err(error) => {
            tracing::error!(file = %setup_token_file.display(), %error, "could not write the setup token");
            return None;
        }
    };
    tracing::info!(
        file = %setup_token_file.display(),
        "the setup wizard asks for the token in this file (root only)"
    );
    // No tokens yet: the setup is what writes them.
    let clients = match crate::common::http::Clients::new(None) {
        Ok(clients) => clients,
        Err(error) => {
            tracing::error!(%error, "could not build the HTTP clients");
            return None;
        }
    };

    let port = configured.resolve().api_port;
    let state = Arc::new(SetupState {
        configured,
        payload_tx: Arc::new(tokio::sync::Mutex::new(Some(payload_tx))),
        shutdown_tx,
        branding_assets,
        setup_token,
        setup_token_file: setup_token_file.clone(),
        external: clients.external,
        identity: clients.identity,
    });
    let app = setup_router(state);

    let bind_host = crate::common::deployment::api_bind_host();
    let addr: SocketAddr = format!("{}:{}", bind_host, port)
        .parse()
        .unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], port)));

    tracing::info!(url = %format!("http://{addr}"), "starting the first-time setup wizard");

    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();

    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        shutdown_rx.recv().await;
        tracing::info!("setup complete; shutting down the setup server to start the main system");
    });

    let _ = server.await;
    let _ = std::fs::remove_file(&setup_token_file);

    payload_rx.await.ok()
}

fn setup_router(state: Arc<SetupState>) -> Router {
    let token_gate = axum::middleware::from_fn_with_state(state.clone(), require_setup_token);
    // Status names the token file so the wizard can say where to look.
    let status = |State(state): State<Arc<SetupState>>| async move {
        Json(serde_json::json!({
            "status": "setup_required",
            "setup_token_file": state.setup_token_file,
        }))
    };
    // The sign-ins with Google the wizard starts, for its callback.
    let google_sign_ins = crate::api::google_oauth::PendingSignIns::new(state.external.clone());
    Router::new()
        .route("/api/setup", post(handle_setup).layer(token_gate.clone()))
        .route("/api/setup/favicon", post(handle_favicon_upload).layer(token_gate.clone()))
        .route("/api/setup/status", get(status))
        .route("/api/setup/defaults", get(get_setup_defaults))
        .merge(public_branding_router().with_state(state.clone()))
        .merge(crate::api::google_oauth::setup_start_router(google_sign_ins.clone()).route_layer(token_gate))
        .merge(crate::api::google_oauth::callback_router(google_sign_ins))
        .route(
            "/api/fs/config",
            get(|| async { setup_required() }),
        )
        .route(
            "/api/v1/public/config/shell",
            get(|| async { setup_required() }),
        )
        .fallback(|| async {
            AppError::coded(StatusCode::SERVICE_UNAVAILABLE, ErrorCode::SetupInProgress, "")
        })
        .with_state(state)
}

/// What the app's own config routes answer before setup: the page shows the
/// setup screen on this code.
fn setup_required() -> AppError {
    AppError::coded(StatusCode::NOT_FOUND, ErrorCode::SetupRequired, "")
}

/// Whether the sign-in will find the identity provider at `issuer`: the same
/// discovery it does, so an issuer that differs by a slash is found here too.
/// The address is the setup token holder's to choose, as the rest of the form
/// is (a host path as a backend, SR-7), and the answer says only yes or no.
async fn issuer_answers(issuer: &str, client: &reqwest::Client) -> bool {
    let Ok(url) = openidconnect::IssuerUrl::new(issuer.to_string()) else {
        return false;
    };
    let discovery = crate::api::auth::OidcDiscovery::default();
    match tokio::time::timeout(ISSUER_CHECK_LIMIT, discovery.discover(url, client)).await {
        Ok(Ok(_)) => true,
        Ok(Err(error)) => {
            tracing::warn!(issuer, error, "the identity provider was not found at the setup's issuer URL");
            false
        }
        Err(_) => {
            tracing::warn!(issuer, "the identity provider did not answer the setup in time");
            false
        }
    }
}

#[derive(Deserialize)]
struct SetupQuery {
    /// Take the issuer as it is: the identity provider is started later.
    #[serde(default)]
    issuer_unchecked: bool,
}

/// The form, laid over the configured settings (a secret left blank keeps
/// the configured one): refused, with each wrong value named, when the
/// result is not settings the server takes. With sign-in on, an issuer that does
/// not answer is refused too, unless told to take it (`issuer_unchecked`): the
/// wizard closes for good once it is through, and nobody could sign in to correct
/// it (feature-gaps-2026-12-28.md 59).
async fn handle_setup(
    State(state): State<Arc<SetupState>>,
    Query(query): Query<SetupQuery>,
    axum::extract::Json(form): axum::extract::Json<SettingsLayer>,
) -> impl IntoResponse {
    let configured = state.configured.resolve();
    let settings = state.configured.clone().overlay(form.or_configured(&configured));
    let resolved = settings.resolve();
    let errors = resolved.validate();
    if !errors.is_empty() {
        return AppError::invalid_settings(&errors).into_response();
    }
    if resolved.auth_enabled && !query.issuer_unchecked && !issuer_answers(&resolved.oidc_issuer_url, &state.identity).await {
        return AppError::invalid_settings(&[SettingError::new("oidc_issuer_url", Invalid::IssuerUnanswered)]).into_response();
    }
    let mut tx_lock = state.payload_tx.lock().await;
    if let Some(tx) = tx_lock.take() {
        let _ = tx.send(settings);
    }

    let _ = state.shutdown_tx.try_send(());

    (StatusCode::OK, "Configuration saved").into_response()
}

fn public_branding_router() -> Router<Arc<SetupState>> {
    Router::new().route("/api/v1/public/branding/:name", get(get_branding_asset))
}

async fn get_branding_asset(
    State(state): State<Arc<SetupState>>,
    AxumPath(name): AxumPath<String>,
) -> impl IntoResponse {
    match crate::api::branding::read_asset_response(&state.branding_assets, &name).await {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

async fn handle_favicon_upload(
    State(state): State<Arc<SetupState>>,
    multipart: Multipart,
) -> axum::response::Response {
    crate::api::branding::receive_favicon(&state.branding_assets, multipart).await
}

/// What the wizard starts from: the configured settings, the secrets taken
/// out (this answers before any sign-in exists; the chat server's address
/// down to its origin) and named in `configured_secrets` instead.
/// Authentication is on where the environment configures OIDC and does not say.
#[derive(Serialize)]
struct SetupDefaults {
    #[serde(flatten)]
    settings: Settings,
    configured_secrets: Vec<&'static str>,
}

async fn get_setup_defaults(State(state): State<Arc<SetupState>>) -> impl IntoResponse {
    let mut settings = state.configured.resolve();
    if state.configured.auth_enabled.is_none() {
        settings.auth_enabled = [&settings.oidc_issuer_url, &settings.oidc_client_id, &settings.oidc_client_secret]
            .iter()
            .any(|value| !value.trim().is_empty());
    }
    Json(SetupDefaults { configured_secrets: settings.configured_secrets(), settings: settings.redacted() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tower::ServiceExt;

    fn state_in(dir: &std::path::Path) -> (Arc<SetupState>, tokio::sync::oneshot::Receiver<SettingsLayer>) {
        state_over(dir, SettingsLayer::default())
    }

    fn state_over(dir: &std::path::Path, configured: SettingsLayer) -> (Arc<SetupState>, tokio::sync::oneshot::Receiver<SettingsLayer>) {
        let (shutdown_tx, _shutdown_rx) = tokio::sync::mpsc::channel(1);
        let (payload_tx, payload_rx) = tokio::sync::oneshot::channel();
        let setup_token_file = dir.join("setup-token");
        let setup_token = write_setup_token(&setup_token_file).unwrap();
        let clients = crate::common::http::Clients::new(None).unwrap();
        let state = Arc::new(SetupState {
            configured,
            payload_tx: Arc::new(tokio::sync::Mutex::new(Some(payload_tx))),
            shutdown_tx,
            branding_assets: Arc::new(crate::api::branding::BrandingAssets::new(dir.join("branding"))),
            setup_token,
            setup_token_file,
            external: clients.external,
            identity: clients.identity,
        });
        (state, payload_rx)
    }

    /// A form with the auth switched off and a host path as a backend:
    /// what the first unauthenticated POST could decide before SR-7.
    fn payload_json() -> String {
        serde_json::json!({
            "mount_point": "/mnt/rag", "auth_enabled": false,
            "backends": [{"name": "", "backend_type": "object", "storage_pools": [{"path": "/", "group": "default"}]}]
        })
        .to_string()
    }

    async fn post(state: &Arc<SetupState>, uri: &str, token: Option<&str>, body: String) -> StatusCode {
        let mut request = axum::http::Request::post(uri).header("content-type", "application/json");
        if let Some(token) = token {
            request = request.header(SETUP_TOKEN_HEADER, token);
        }
        setup_router(state.clone())
            .oneshot(request.body(axum::body::Body::from(body)).unwrap())
            .await
            .unwrap()
            .status()
    }

    /// SR-7: the token sits in a root-only file; without it neither the
    /// configuration, the favicon nor Google Drive's start is accepted.
    #[tokio::test]
    async fn setup_changes_need_the_one_time_token() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("rag-setup-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (state, mut payload_rx) = state_in(&dir);
        let file = std::fs::metadata(&state.setup_token_file).unwrap();
        assert_eq!(file.permissions().mode() & 0o777, 0o600);
        let written = std::fs::read_to_string(&state.setup_token_file).unwrap();
        assert_eq!(written.trim(), state.setup_token);
        assert_eq!(state.setup_token.len(), 64);

        for uri in ["/api/setup", "/api/setup/favicon", "/api/google-drive/oauth/start"] {
            assert_eq!(post(&state, uri, None, payload_json()).await, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(post(&state, uri, Some("guess"), payload_json()).await, StatusCode::FORBIDDEN, "{uri}");
        }
        assert!(payload_rx.try_recv().is_err(), "nothing was handed to main");

        // Reading stays open: the wizard needs it before the token is typed.
        let status = setup_router(state.clone())
            .oneshot(axum::http::Request::get("/api/setup/status").body(axum::body::Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(status.status(), StatusCode::OK);

        let token = state.setup_token.clone();
        assert_eq!(post(&state, "/api/setup", Some(&token), payload_json()).await, StatusCode::OK);
        assert_eq!(payload_rx.try_recv().unwrap().mount_point.as_deref(), Some("/mnt/rag"));

        // A form the checks refuse is answered with what is wrong, and the
        // wizard stays (a second start of this state would hand nothing over).
        let (state, mut payload_rx) = state_in(&dir);
        let token = state.setup_token.clone();
        let relative = serde_json::json!({"mount_point": "mnt", "backends": []}).to_string();
        assert_eq!(post(&state, "/api/setup", Some(&token), relative).await, StatusCode::BAD_REQUEST);
        assert!(payload_rx.try_recv().is_err());

        // A second start replaces the token (and the file) instead of reusing it.
        let (again, _rx) = state_in(&dir);
        assert_ne!(again.setup_token, token);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An identity provider that says it is `issuer` (its own address when `None`).
    async fn identity_provider(issuer: Option<&str>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let said = issuer.unwrap_or(&address).to_string();
        let document = serde_json::json!({
            "issuer": said,
            "authorization_endpoint": format!("{address}/authorize"),
            "token_endpoint": format!("{address}/token"),
            "jwks_uri": format!("{address}/jwks"),
            "response_types_supported": ["code"],
            "subject_types_supported": ["public"],
            "id_token_signing_alg_values_supported": ["RS256"],
        });
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(move || async move { Json(document) }))
            .route("/jwks", get(|| async { Json(serde_json::json!({"keys": []})) }));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        address
    }

    /// feature-gaps 59: with sign-in on, an issuer the sign-in would not find
    /// keeps the wizard open; the operator may take it as it is.
    #[tokio::test]
    async fn an_issuer_that_does_not_answer_is_the_forms_error() {
        let dir = std::env::temp_dir().join(format!("rag-setup-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let form = |issuer: &str| {
            serde_json::json!({
                "auth_enabled": true, "oidc_issuer_url": issuer, "oidc_client_id": "id", "oidc_client_secret": "secret",
                "backends": [{"name": "", "backend_type": "object", "storage_pools": [{"path": "/srv/pool", "group": "g"}]}]
            })
            .to_string()
        };
        // A port nothing listens on: bound, then given back.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let (state, mut payload_rx) = state_in(&dir);
        let token = state.setup_token.clone();
        for issuer in [format!("http://{closed}"), identity_provider(Some("https://elsewhere.example.com")).await, "not a url".to_string()] {
            let request = axum::http::Request::post("/api/setup")
                .header("content-type", "application/json")
                .header(SETUP_TOKEN_HEADER, &token)
                .body(axum::body::Body::from(form(&issuer)))
                .unwrap();
            let answer = setup_router(state.clone()).oneshot(request).await.unwrap();
            assert_eq!(answer.status(), StatusCode::BAD_REQUEST, "{issuer}");
            let body = axum::body::to_bytes(answer.into_body(), 64 * 1024).await.unwrap();
            let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["fields"], serde_json::json!([{"field": "oidc_issuer_url", "code": "issuer_unanswered"}]), "{issuer}");
        }
        assert!(payload_rx.try_recv().is_err(), "the wizard stays");
        let taken = post(&state, "/api/setup?issuer_unchecked=true", Some(&token), form(&format!("http://{closed}"))).await;
        assert_eq!(taken, StatusCode::OK);
        assert!(payload_rx.try_recv().is_ok());

        let (state, mut payload_rx) = state_in(&dir);
        let token = state.setup_token.clone();
        assert_eq!(post(&state, "/api/setup", Some(&token), form(&identity_provider(None).await)).await, StatusCode::OK);
        assert!(payload_rx.try_recv().is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

}

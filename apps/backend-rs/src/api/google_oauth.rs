use axum::{
    extract::{Query, State},
    http::{header::HOST, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

/// The most of Google's token answer that is read (it is a few hundred bytes).
const GOOGLE_TOKEN_RESPONSE_MAX_BYTES: usize = 256 * 1024;

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive";
const OAUTH_STATE_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug)]
struct PendingGoogleOAuth {
    client_id: String,
    client_secret: String,
    redirect_uri: String,
    backend_name: Option<String>,
    created_at: Instant,
}

#[derive(Debug, Deserialize)]
pub struct GoogleOAuthStartRequest {
    pub client_id: String,
    pub client_secret: String,
    pub backend_name: Option<String>,
    pub redirect_uri: Option<String>,
}

#[derive(Debug, Serialize)]
struct GoogleOAuthStartResponse {
    auth_url: String,
    redirect_uri: String,
}

#[derive(Debug, Deserialize)]
struct GoogleOAuthCallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoogleTokenResponse {
    refresh_token: Option<String>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

/// The sign-ins with Google that were started and wait for Google's
/// redirect, by their `state`, and the client the code is exchanged with
/// (`Clients::external`). The API's state holds one; the setup server, which
/// runs before it, makes its own for its start and its callback.
#[derive(Clone)]
pub struct PendingSignIns {
    pending: Arc<Mutex<HashMap<String, PendingGoogleOAuth>>>,
    http: reqwest::Client,
}

impl PendingSignIns {
    pub fn new(http: reqwest::Client) -> Self {
        Self { pending: Arc::default(), http }
    }

    fn insert(&self, state: String, pending: PendingGoogleOAuth) {
        let mut sessions = self.pending.lock();
        sessions.retain(|_, pending| pending.created_at.elapsed() < OAUTH_STATE_TTL);
        sessions.insert(state, pending);
    }

    fn take(&self, state: &str) -> Option<PendingGoogleOAuth> {
        let mut sessions = self.pending.lock();
        sessions.retain(|_, pending| pending.created_at.elapsed() < OAUTH_STATE_TTL);
        sessions.remove(state)
    }
}

/// The setup wizard's start, before any user exists. The setup server puts
/// it behind the setup token (SR-7); the callback is Google's redirect and
/// is served by [`callback_router`] over the same `pending`.
pub fn setup_start_router<S>(pending: PendingSignIns) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new().route("/api/google-drive/oauth/start", post(start_oauth)).with_state(pending)
}

pub fn runtime_start_router() -> Router<Arc<crate::api::ApiState>> {
    Router::new().route("/api/google-drive/oauth/start", post(runtime_start_oauth))
}

pub fn callback_router<S>(pending: PendingSignIns) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new().route("/api/google-drive/oauth/callback", get(oauth_callback)).with_state(pending)
}

async fn start_oauth(
    State(pending): State<PendingSignIns>,
    headers: HeaderMap,
    Json(payload): Json<GoogleOAuthStartRequest>,
) -> Response {
    start_oauth_inner(&pending, headers, payload).await
}

async fn runtime_start_oauth(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid, headers: HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<GoogleOAuthStartRequest>,
) -> Response {
    if !state.is_admin_uid(uid) {
        return json_error(StatusCode::FORBIDDEN, "Admin privileges required");
    }
    start_oauth_inner(&state.google_sign_ins, headers, payload).await
}

async fn start_oauth_inner(pending: &PendingSignIns, headers: HeaderMap, payload: GoogleOAuthStartRequest) -> Response {
    let client_id = payload.client_id.trim().to_string();
    let client_secret = payload.client_secret.trim().to_string();
    if client_id.is_empty() || client_secret.is_empty() {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Google client ID and client secret are required",
        );
    }

    let redirect_uri = match payload.redirect_uri {
        Some(uri) if !uri.trim().is_empty() => uri.trim().to_string(),
        _ => match infer_redirect_uri(&headers) {
            Some(uri) => uri,
            None => {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Could not infer redirect URI from request headers",
                )
            }
        },
    };

    let state = random_state();
    pending.insert(
        state.clone(),
        PendingGoogleOAuth {
            client_id: client_id.clone(),
            client_secret,
            redirect_uri: redirect_uri.clone(),
            backend_name: payload.backend_name,
            created_at: Instant::now(),
        },
    );

    let mut auth_url = Url::parse(GOOGLE_AUTH_URL).expect("Google OAuth URL is valid");
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", GOOGLE_DRIVE_SCOPE)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("include_granted_scopes", "true")
        .append_pair("state", &state);

    (
        StatusCode::OK,
        Json(GoogleOAuthStartResponse {
            auth_url: auth_url.to_string(),
            redirect_uri,
        }),
    )
        .into_response()
}

async fn oauth_callback(
    State(pending): State<PendingSignIns>,
    Query(query): Query<GoogleOAuthCallbackQuery>,
) -> impl IntoResponse {
    if let Some(error) = query.error {
        let message = query.error_description.unwrap_or(error);
        return popup_response(false, Some(message), None, None, None);
    }

    let Some(state) = query.state else {
        return popup_response(
            false,
            Some("Missing OAuth state from Google callback".to_string()),
            None,
            None,
            None,
        );
    };
    let Some(code) = query.code else {
        return popup_response(
            false,
            Some("Missing OAuth authorization code from Google callback".to_string()),
            None,
            None,
            None,
        );
    };

    let http = pending.http.clone();
    let Some(pending) = pending.take(&state) else {
        return popup_response(
            false,
            Some("OAuth session expired. Please try again.".to_string()),
            None,
            None,
            None,
        );
    };

    let token_response = http
        .post(GOOGLE_TOKEN_URL)
        .timeout(std::time::Duration::from_secs(15))
        .form(&[
            ("code", code.as_str()),
            ("client_id", pending.client_id.as_str()),
            ("client_secret", pending.client_secret.as_str()),
            ("redirect_uri", pending.redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await;

    let resp = match token_response {
        Ok(resp) => resp,
        Err(e) => {
            return popup_response(
                false,
                Some(format!("Failed to contact Google token endpoint: {}", e)),
                None,
                pending.backend_name,
                None,
            )
        }
    };

    let status = resp.status();
    let body = match crate::common::http::read_text_capped(resp, GOOGLE_TOKEN_RESPONSE_MAX_BYTES).await {
        Ok(body) => body,
        Err(e) => {
            return popup_response(
                false,
                Some(format!("Failed to read Google token response: {}", e)),
                None,
                pending.backend_name,
                None,
            )
        }
    };
    if !status.is_success() {
        return popup_response(
            false,
            Some(format!("Google token exchange failed: {}", body)),
            None,
            pending.backend_name,
            None,
        );
    }

    let token: GoogleTokenResponse = match serde_json::from_str(&body) {
        Ok(token) => token,
        Err(e) => {
            return popup_response(
                false,
                Some(format!("Failed to parse Google token response: {}", e)),
                None,
                pending.backend_name,
                None,
            )
        }
    };
    if let Some(error) = token.error {
        return popup_response(
            false,
            Some(token.error_description.unwrap_or(error)),
            None,
            pending.backend_name,
            token.scope,
        );
    }

    let Some(refresh_token) = token.refresh_token else {
        return popup_response(
            false,
            Some(
                "Google did not return a refresh token. Revoke the previous grant and authorize again."
                    .to_string(),
            ),
            None,
            pending.backend_name,
            token.scope,
        );
    };

    popup_response(
        true,
        None,
        Some(refresh_token),
        pending.backend_name,
        token.scope,
    )
}

fn random_state() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn infer_redirect_uri(headers: &HeaderMap) -> Option<String> {
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(HOST))
        .and_then(|value| value.to_str().ok())?;
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("http");
    Some(format!(
        "{}://{}/api/google-drive/oauth/callback",
        proto, host
    ))
}

fn popup_response(
    ok: bool,
    error: Option<String>,
    refresh_token: Option<String>,
    backend_name: Option<String>,
    scope: Option<String>,
) -> Html<String> {
    // The callback is a public route and `error` can come straight from the
    // query string, so it is capped and the whole payload is escaped for the
    // inline <script> below.
    let error = error.map(|message| message.chars().take(300).collect::<String>());
    let payload = serde_json::json!({
        "type": "rag:gdrive-oauth",
        "ok": ok,
        "error": error,
        "refresh_token": refresh_token,
        "backend_name": backend_name,
        "scope": scope,
    });
    let payload_json = crate::common::util::json_for_script_tag(&payload);
    Html(format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Google Drive Authorization</title>
  <style>
    body {{
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #111827;
      color: #f9fafb;
      display: grid;
      min-height: 100vh;
      margin: 0;
      place-items: center;
    }}
    main {{
      max-width: 520px;
      padding: 32px;
      text-align: center;
    }}
  </style>
</head>
<body>
  <main>
    <h1>{}</h1>
    <p>{}</p>
  </main>
  <script>
    const payload = {};
    if (window.opener) {{
      window.opener.postMessage(payload, window.location.origin);
      window.close();
    }}
  </script>
</body>
</html>"#,
        if ok {
            "Google Drive authorized"
        } else {
            "Google Drive authorization failed"
        },
        if ok {
            "You can close this window."
        } else {
            "Please return to RAG-System and try again."
        },
        payload_json
    ))
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (
        status,
        Json(serde_json::json!({
            "error": message
        })),
    )
        .into_response()
}

//! What the turns read of AI-Router: what the backend's own round last heard it
//! say (`services::ai_router`, `GET /v1/capabilities`). The turn engine asks
//! nothing of AI-Router to know what it may use; it reads the register the
//! backend keeps for the whole app, with the one token of the settings.

use super::caller::RouterToken;
use ai_router_client::Capabilities;
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::Duration;

/// How long a turn's start waits for the first answer of the round.
pub const FIRST_ANSWER_WAIT: Duration = Duration::from_secs(3);

/// What stands for an AI-Router token in memory: its SHA-256, so the places of
/// its calls are told apart without keeping a second copy of the token.
pub fn fingerprint(token: &RouterToken) -> String {
    hex::encode(Sha256::digest(token.expose().as_bytes()))
}

/// What a request reads of AI-Router.
pub enum RouterNow {
    Heard { capabilities: Arc<Capabilities>, at_ms: i64 },
    /// AI-Router refused the AI-Router token lately.
    Refused,
    /// No round has asked it yet.
    NotYet,
    /// It answered before and is not answering now (`at_ms`), or never.
    Stale { at_ms: Option<i64> },
}

/// The register of the backend, read for the turns.
#[derive(Clone)]
pub struct Liveness {
    app: Arc<crate::services::liveness::Liveness>,
}

impl Liveness {
    pub fn new(app: Arc<crate::services::liveness::Liveness>) -> Self {
        Self { app }
    }

    /// What was heard of AI-Router: read, never asked.
    pub fn router(&self) -> RouterNow {
        let state = self.app.router();
        let at_ms = state.checked_at_ms().map(|at| at as i64);
        match state.capabilities() {
            Some(capabilities) if state.reach() != crate::services::liveness::Reach::Down => RouterNow::Heard { capabilities: Arc::new(capabilities.clone()), at_ms: at_ms.unwrap_or(0) },
            Some(_) => RouterNow::Stale { at_ms },
            None if state.token_refused() => RouterNow::Refused,
            None if state.reach() == crate::services::liveness::Reach::Unknown => RouterNow::NotYet,
            None => RouterNow::Stale { at_ms: None },
        }
    }

    /// The music engines AI-Router last said it has (`GET /v1/engines`), one per
    /// family: what the tools that make songs describe their `duration` by. None
    /// before it has said.
    pub fn music_engines(&self) -> Vec<ai_router_client::engines::MusicEngine> {
        self.app.router().engines().and_then(|engines| engines.music.as_ref()).map(|music| music.engines.clone()).unwrap_or_default()
    }

    /// What AI-Router last said a `mesh` job may ask for (`GET /v1/engines`,
    /// `mesh-gen`): the TRELLIS.2 engine's pipelines and ranges are what
    /// `generate_3d_hq` is described and held by. None before it has said.
    pub fn mesh_engines(&self) -> Option<ai_router_client::engines::MeshEngines> {
        self.app.router().engines().and_then(|engines| engines.mesh_gen.clone())
    }

    /// The separation models AI-Router last said (`GET /v1/engines`, `separation.models`),
    /// the first being its default: what `separate_audio` names. Empty before it has said.
    pub fn separation_models(&self) -> Vec<ai_contract::engine::SeparationModel> {
        self.app.router().separation_models()
    }

    /// The upscale models AI-Router last said (`GET /v1/engines`, `upscale.models`),
    /// the first being its default: what `image_upscale` names. Empty before it has said.
    pub fn upscale_models(&self) -> Vec<ai_router_client::engines::UpscaleModel> {
        self.app.router().upscale_models()
    }

    /// What AI-Router last said a background removal takes (`GET /v1/engines`,
    /// `background-removal`): what `image_remove_background` names. None before it has said.
    pub fn background_removal(&self) -> Option<ai_router_client::engines::BackgroundRemovalEngines> {
        self.app.router().engines().and_then(|engines| engines.background_removal.clone())
    }

    /// [`Self::router`], and while no round has asked yet, the first answer
    /// waited for `max` at most (a turn's start).
    pub async fn router_waiting(&self, max: Duration) -> RouterNow {
        let until = tokio::time::Instant::now() + max;
        loop {
            let now = self.router();
            if !matches!(now, RouterNow::NotYet) || tokio::time::Instant::now() >= until {
                return now;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}


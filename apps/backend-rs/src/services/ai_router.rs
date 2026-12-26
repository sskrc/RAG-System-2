//! AI-Router as this app sees it: where it is, whether it answers, and what
//! the token may use (ai-router-2026-11-01.md section 10, step C1).
//!
//! The liveness round asks `GET /v1/capabilities` (`services::liveness`) and
//! leaves the answer here as a [`RouterState`]. What the app offers of the AI
//! is read from it, in one place each:
//!
//! - which switches are in effect (`Settings::in_effect`) and which stages the
//!   index plans: [`RouterState::offered`], the kinds of work the token may use
//!   a row of;
//! - which tools and features are shown, and which rows take work now
//!   (`Liveness::answers`): [`RouterState::allows_engine`], the router found
//!   the engine up.
//!
//! Two answers, as the endpoint table's two were (a row exists; its server
//! answers): *offered* is a question of the token, and it holds while the
//! router is away, so work that waits in the index's queue goes on waiting;
//! *answers* is a question of the last round, and it does not, so the screens
//! and the chat show no AI feature that cannot be reached. What the app does
//! with the files does not ask the router anything.
//!
//! With no router set (no address or no token) nothing is offered: there are
//! no AI features, and the settings screen says so.

use ai_contract::ai_services::{Offered, ServiceKind};
use crate::services::context::AppContext;
use crate::services::liveness::{now_ms, Reach, ServiceHealth, PROBE_TIMEOUT};
use ai_router_client::engines::{Engines, SpeechEngines, UpscaleModel};
use ai_router_client::{Availability, Capabilities, RouterClient};
use ai_contract::engine::SeparationModel;
use serde::Serialize;
use std::time::Instant;

/// The client of AI-Router at `url`, asked with `token` through the `ai` HTTP
/// client (no redirect, no credential of this app's): the one place that gives
/// the client to AI-Router's, which takes a `reqwest::Client` and builds none.
pub fn router_client(clients: &crate::common::http::Clients, url: &str, token: &str) -> Option<RouterClient> {
    RouterClient::of(&clients.ai, url, token)
}

/// The most characters AI-Router reads of a name in `X-AI-End-User`.
pub const END_USER_MAX_CHARS: usize = 256;

/// The prefix of every name this server gives AI-Router for one of its users, so a
/// name is one of ours when AI-Router's tables are read, and never a bare number.
const END_USER_PREFIX: &str = "rag-user-";

/// A user as AI-Router is told of them (`X-AI-End-User`): the user the call is for,
/// among those the app's one token asks for. AI-Router reads it to give a place in its
/// queues to each user in turn (the compatible chat, as AI-Router's own
/// documentation says; the other routes take the header and leave it unread). It is a
/// name in the form AI-Router takes, or it is not made: a name is never mended (a
/// character taken out, a space trimmed) into one, since two users could be mended
/// into the same.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EndUser(String);

impl EndUser {
    /// `name` as it is, when AI-Router would read it as it is: 1 to
    /// [`END_USER_MAX_CHARS`] characters, visible ASCII (the header is read as text, and
    /// a name of any script goes in the body), with no space or other white space at either
    /// end and no control character.
    pub fn parse(name: &str) -> Result<Self, &'static str> {
        if name.is_empty() {
            return Err("the name is empty");
        }
        if name.chars().count() > END_USER_MAX_CHARS {
            return Err("the name is too long");
        }
        if name.trim() != name {
            return Err("the name has white space at an end");
        }
        if !name.chars().all(|character| character == ' ' || character.is_ascii_graphic()) {
            return Err("the name is not visible ASCII");
        }
        Ok(Self(name.to_string()))
    }

    /// The user `uid` of this server, as `rag-user-<uid>`: a number alone is not a name AI-Router can
    /// tell from another app's. The same rule as any name's ([`Self::parse`]) is applied, so what
    /// is sent is what was checked; a number always passes it (10 decimal digits at most).
    pub fn of_uid(uid: u32) -> Result<Self, &'static str> {
        Self::parse(&format!("{END_USER_PREFIX}{uid}"))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The headers that name the user to AI-Router (`X-AI-End-User`), for a call made
    /// without the typed client (the office assistant's: `api::office_ai`).
    pub(crate) fn headers(&self) -> reqwest::header::HeaderMap {
        self.header()
    }

    fn header(&self) -> reqwest::header::HeaderMap {
        let mut headers = reqwest::header::HeaderMap::new();
        // The name is visible ASCII, which a header value takes: a name that cannot be one is not sent.
        if let Ok(value) = reqwest::header::HeaderValue::from_str(self.as_str()) {
            headers.insert(reqwest::header::HeaderName::from_static(ai_router_client::extensions::END_USER), value);
        }
        headers
    }
}

/// The client of AI-Router at `url`, asked with the app's `token` for `user`: every call
/// it makes carries `user` in `X-AI-End-User`, and no other name. It is made for the one
/// user and not kept (a call asks for its user again), so it cannot be used for another.
/// The error is why no client could be made; `None` when the address or the token is blank.
pub fn router_client_for(url: &str, token: &str, user: &EndUser) -> Result<Option<RouterClient>, String> {
    let http = crate::common::http::Clients::ai_with(user.header())?;
    Ok(RouterClient::of(&http, url, token))
}

/// What the last round found of AI-Router.
#[derive(Debug, Clone)]
pub struct RouterState {
    /// The address asked, as the settings give it; empty when none.
    url: String,
    /// `Disabled`: not asked, since an address or a token is not set.
    reach: Reach,
    error: Option<String>,
    /// It answered, and does not know the token.
    token_refused: bool,
    latency_ms: Option<u64>,
    checked_at: Option<u64>,
    /// The router's last answer. It stays while the router is away for a
    /// while (a restart, a network that dropped), so what the app offers does
    /// not come and go with each lost round; a token it does not accept, or
    /// another address, takes it away.
    capabilities: Option<Capabilities>,
    /// What the router's engines said they can do (`GET /v1/engines`): the models
    /// and voices to offer, what a request is cut to. Taken with the capabilities
    /// each round and kept, and dropped, as they are. None until the router
    /// has said, or when it does not (an older router): the lists are then empty,
    /// and a job the app is asked for is the router's to refuse.
    engines: Option<Engines>,
    /// A test's: the router is not what the test is about, so every kind is
    /// offered and answers.
    #[cfg(test)]
    everything: bool,
}

/// What the engines of the test's router say they can do: the models, voices and
/// bounds of the engines the tests of the jobs are written against (the mock engine's
/// two models and two voices, YuE2's and YuE2-Turbo's songs, pictures of up to 1024 on a
/// side, four at a time, an upscaler of two models).
#[cfg(test)]
pub fn test_engines() -> Engines {
    use ai_router_client::engines::{ClipEngines, ImageEngines, MusicEngine, MusicEngines, SeparationEngines, UpscaleEngines};
    use ai_contract::music::MusicCapabilities;
    use ai_contract::engine::{EngineAbout, Voice};
    use ai_contract::ai_services::Family;
    let model = |id: &str, label: &str, stems: &[&str]| SeparationModel { id: id.to_string(), label: Some(label.to_string()), stems: stems.iter().map(|stem| stem.to_string()).collect() };
    let upscale_model = |id: &str, scale: u32, label: &str| UpscaleModel { id: id.to_string(), scale, label: label.to_string(), description: format!("{scale}x") };
    let voice = |id: &str, name: &str, lang: &str| Voice::plain(id, name, lang);
    let yue2 = serde_json::from_value::<MusicCapabilities>(ai_contract::testing::yue2_music()).expect("YuE2's abilities");
    Engines {
        checked_at: Some(1),
        separation: Some(SeparationEngines { models: vec![model("two-stems", "Two stems", &["vocals", "instrumental"]), model("four-stems", "Four stems", &["vocals", "drums", "bass", "other"])] }),
        tts: Some(SpeechEngines {
            about: Some(EngineAbout { engine: "mock".to_string(), version: Some("1".to_string()), model: None, license: Some("MIT".to_string()), credits: Vec::new() }),
            voices: vec![voice("jf_alpha", "Alpha", "ja"), voice("af_heart", "Heart", "en")],
            params: Default::default(),
        }),
        music: Some(MusicEngines {
            engines: vec![
                MusicEngine { service: "music-gen".to_string(), family: Family::MusicGen, capabilities: yue2.clone(), limit_seconds: 120 },
                MusicEngine { service: "yue2-turbo".to_string(), family: Family::Yue2Turbo, capabilities: MusicCapabilities::yue2_turbo(), limit_seconds: 120 },
            ],
        }),
        image_gen: Some(ImageEngines { max_side: 1024, max_count: 4, steps: None, negative: None, min_side: None, image_input: None }),
        upscale: Some(UpscaleEngines {
            models: vec![upscale_model("caidas/swin2SR-lightweight-x2-64", 2, "Lightweight x2"), upscale_model("caidas/swin2SR-classical-sr-x4-64", 4, "Classical x4")],
            max_megapixels: 16,
        }),
        clip: Some(ClipEngines { model: "google/siglip2-base-patch16-256".to_string() }),
        // video-gen and mesh-gen are the chat's tools (ai-router-v0-5-0-adoption-2026-11-15.md):
        // this system offers nothing that makes video or meshes, so the test's router
        // leaves them out.
        ..Default::default()
    }
}

/// The register starts with no router, and (in a test, which is not about it) with one that
/// offers everything.
impl Default for RouterState {
    fn default() -> Self {
        #[cfg(test)]
        return Self::everything();
        #[cfg(not(test))]
        Self::unconfigured("")
    }
}

impl RouterState {
    /// No router is set (or the token is missing): nothing is offered.
    pub fn unconfigured(url: &str) -> Self {
        Self {
            url: url.trim().to_string(),
            reach: Reach::Disabled,
            error: None,
            token_refused: false,
            latency_ms: None,
            checked_at: None,
            capabilities: None,
            engines: None,
            #[cfg(test)]
            everything: false,
        }
    }

    /// Set, and not asked yet.
    fn unknown(url: &str) -> Self {
        Self { reach: Reach::Unknown, ..Self::unconfigured(url) }
    }

    /// A router the test does not care about: it offers every kind and
    /// answers for all of them.
    #[cfg(test)]
    pub fn everything() -> Self {
        Self { everything: true, reach: Reach::Unknown, engines: Some(test_engines()), ..Self::unconfigured("http://router.test") }
    }

    /// A router that answered `capabilities`, in a test.
    #[cfg(test)]
    pub fn answered(url: &str, capabilities: Capabilities) -> Self {
        Self { reach: Reach::Up, capabilities: Some(capabilities), checked_at: Some(now_ms()), ..Self::unconfigured(url) }
    }

    /// A router the test does not care about, whose engines say `engines`: every kind
    /// is offered and answers.
    #[cfg(test)]
    pub fn with_engines(engines: Engines) -> Self {
        Self { engines: Some(engines), ..Self::everything() }
    }

    /// This router, which also said what its `engines` can do.
    #[cfg(test)]
    pub fn saying(self, engines: Engines) -> Self {
        Self { engines: Some(engines), ..self }
    }

    /// This router, which also said `capabilities` (the models a use is assigned
    /// are read from them).
    #[cfg(test)]
    pub fn with_capabilities(self, capabilities: Capabilities) -> Self {
        Self { capabilities: Some(capabilities), ..self }
    }

    /// An address and a token are set.
    pub fn configured(&self) -> bool {
        self.reach != Reach::Disabled
    }

    pub fn reach(&self) -> Reach {
        self.reach
    }

    /// When the last round ended, in milliseconds since the epoch.
    pub fn checked_at_ms(&self) -> Option<u64> {
        self.checked_at
    }

    /// The router's last answer, if it ever gave one.
    pub fn capabilities(&self) -> Option<&Capabilities> {
        self.capabilities.as_ref()
    }

    /// What the router's engines said they can do, if it has said.
    pub fn engines(&self) -> Option<&Engines> {
        self.engines.as_ref()
    }

    /// The models of a separation a person may choose from: what the engines have
    /// and their admins allow. Empty when the router has not said (or has no engine).
    pub fn separation_models(&self) -> Vec<SeparationModel> {
        self.engines.as_ref().and_then(|engines| engines.separation.as_ref()).map(|separation| separation.models.clone()).unwrap_or_default()
    }

    /// The models of an upscale a person may choose from, the first being the
    /// router's own default: what its upscaler lists (`GET /v1/engines`). Empty
    /// when the router has not said, or has no upscaler on its machine.
    pub fn upscale_models(&self) -> Vec<UpscaleModel> {
        self.engines.as_ref().and_then(|engines| engines.upscale.as_ref()).map(|upscale| upscale.models.clone()).unwrap_or_default()
    }

    /// The voices of a reading, and what the engine says of itself.
    pub fn speech(&self) -> Option<&SpeechEngines> {
        self.engines.as_ref()?.tts.as_ref()
    }

    /// The model the router's picture embedding makes its vectors with, when it
    /// has said (what it said stays while the router is away for a while).
    pub fn clip_model(&self) -> Option<String> {
        self.engines.as_ref().and_then(|engines| engines.clip.as_ref()).map(|clip| clip.model.clone())
    }

    /// The music engine of `family`, when one answers.
    #[cfg(test)]
    pub fn music(&self, family: ai_contract::ai_services::Family) -> Option<&ai_router_client::engines::MusicEngine> {
        self.engines.as_ref()?.music.as_ref()?.of(family)
    }

    /// Whether a separation may be asked for now: the router serves the kind and its
    /// engines offer a model.
    pub fn can_separate(&self) -> bool {
        self.serves(ServiceKind::Separation) && !self.separation_models().is_empty()
    }

    /// Whether an upscale may be asked for now: the router serves the kind and
    /// its upscaler lists a model (it lists none where the program is not installed).
    pub fn can_upscale(&self) -> bool {
        self.serves(ServiceKind::Upscale) && !self.upscale_models().is_empty()
    }

    /// Whether a text may be read aloud now: the router serves the kind and its
    /// engines have a voice.
    pub fn can_speak(&self) -> bool {
        self.serves(ServiceKind::Tts) && self.speech().is_some_and(|speech| !speech.voices.is_empty())
    }

    /// What a picture may be, when an engine answers.
    #[cfg(test)]
    pub fn image(&self) -> Option<ai_router_client::engines::ImageEngines> {
        self.engines.as_ref()?.image_gen.clone().filter(|image| image.max_side > 0 && image.max_count > 0)
    }

    /// Whether the token may use a row of `kind`.
    #[cfg(test)]
    pub fn offers(&self, kind: ServiceKind) -> bool {
        #[cfg(test)]
        if self.everything {
            return true;
        }
        self.capabilities.as_ref().is_some_and(|capabilities| capabilities.offers(kind))
    }

    /// The kinds the token may use a row of.
    pub fn offered(&self) -> Offered {
        #[cfg(test)]
        if self.everything {
            return Offered::all();
        }
        Offered::of(self.capabilities.iter().flat_map(Capabilities::offered))
    }

    /// Whether `kind` may be given work now: offered, the router answered the
    /// last round, and not every row of the kind is down.
    pub fn serves(&self, kind: ServiceKind) -> bool {
        #[cfg(test)]
        if self.everything {
            return true;
        }
        self.reach == Reach::Up && self.capabilities.as_ref().is_some_and(|capabilities| capabilities.answers(kind))
    }

    /// Whether the engine `service` (`yomitoku`, `music-gen`, `ollama`, ... as
    /// the endpoint table names it) may be given work now: its kind is served
    /// and a row of that engine is not found down. The LLM rows are told apart by
    /// the kind only: which models the app lists is the app's own table until
    /// the chat runs on the router's (C3), so a hosted API's row that the router's
    /// table does not have is not taken from the menu.
    pub fn allows_engine(&self, service: &str) -> bool {
        #[cfg(test)]
        if self.everything {
            return true;
        }
        let Some(kind) = ServiceKind::of_service(service) else {
            return false;
        };
        self.serves(kind) && (kind == ServiceKind::Llm || self.capabilities.as_ref().is_some_and(|capabilities| capabilities.engine_answers(service)))
    }

    /// Whether the router said it does not know the token.
    pub fn token_refused(&self) -> bool {
        self.token_refused
    }

    /// What the settings screen shows.
    pub fn status(&self) -> AiRouterStatus {
        let capabilities = self.capabilities.as_ref();
        AiRouterStatus {
            configured: self.configured(),
            reach: self.reach,
            error: self.error.clone(),
            checked_at: self.checked_at,
            version: capabilities.map(|capabilities| capabilities.router.version.clone()),
            token_name: capabilities.map(|capabilities| capabilities.token.name.clone()),
            external_providers: capabilities.map(|capabilities| capabilities.token.external_providers),
            services: capabilities
                .map(|capabilities| {
                    capabilities
                        .services
                        .iter()
                        .map(|service| AiRouterServiceStatus { kind: service.kind.as_str().to_string(), state: service.state, rows: service.rows, up: service.up })
                        .collect()
                })
                .unwrap_or_default(),
            embedding: None,
        }
    }

    /// The router as a line of `/system/services`: its status is the line's detail.
    pub(crate) fn health(&self) -> ServiceHealth {
        let mut health = ServiceHealth::new("ai-router", "ai-router", "ai", self.url.clone());
        health.state = self.reach;
        health.error = self.error.clone();
        health.latency_ms = self.latency_ms;
        health.checked_at = self.checked_at;
        health.version = self.capabilities.as_ref().map(|capabilities| capabilities.router.version.clone());
        health.detail = serde_json::to_value(self.status()).ok();
        health
    }

    /// What this has that `before` did not: a kind the token may now use a row of.
    pub fn offers_more_than(&self, before: &RouterState) -> bool {
        let was = before.offered();
        self.offered().kinds().any(|kind| !was.has(kind))
    }

    /// The line the register starts with, before anything was asked.
    pub(crate) fn starting(app: &AppContext) -> Self {
        let settings = app.settings.current();
        match router_client(&app.clients, &settings.ai_router_url, &settings.ai_router_token) {
            Some(client) => Self::unknown(client.base_url()),
            None => Self::unconfigured(&settings.ai_router_url),
        }
    }
}

/// Ask AI-Router what the token may use, as the settings now say, and
/// what came of it. `before` is the last state, whose answer is kept while the
/// router is away.
pub(crate) async fn ask(app: &AppContext, before: &RouterState) -> RouterState {
    let settings = app.settings.current();
    let Some(client) = router_client(&app.clients, &settings.ai_router_url, &settings.ai_router_token) else {
        return RouterState::unconfigured(&settings.ai_router_url);
    };
    let url = client.base_url().to_string();
    let started = Instant::now();
    let answer = tokio::time::timeout(PROBE_TIMEOUT, client.capabilities()).await;
    let latency_ms = Some(started.elapsed().as_millis() as u64);
    let checked_at = Some(now_ms());
    match answer {
        Ok(Ok(capabilities)) => {
            let engines = engines_of(&client, (before.url == url).then_some(before.engines.as_ref()).flatten()).await;
            RouterState { url, reach: Reach::Up, error: None, token_refused: false, latency_ms, checked_at, capabilities: Some(capabilities), engines, #[cfg(test)] everything: false }
        }
        Ok(Err(error)) => RouterState { token_refused: error.is_invalid_token(), ..down(before, url, error.to_string(), error.is_temporary(), latency_ms, checked_at) },
        Err(_) => down(before, url, "AI-Router did not answer in time".to_string(), true, latency_ms, checked_at),
    }
}

/// What the router's engines can do, asked after its capabilities answered. What
/// it said before (`previous`) stands while it is slow or away; a router that does
/// not have the route, or refuses it, has no engines to offer.
async fn engines_of(client: &RouterClient, previous: Option<&Engines>) -> Option<Engines> {
    match tokio::time::timeout(PROBE_TIMEOUT, client.engines()).await {
        Ok(Ok(engines)) => Some(engines),
        Ok(Err(error)) if !error.is_temporary() => None,
        _ => previous.cloned(),
    }
}

/// What the token may use, for a process that keeps no register of its own
/// (the index worker asks the router itself, with the address and the token of
/// the settings it reads from the backend). `previous` stays while the router is
/// away; no router set, or a token it refuses, has nothing.
pub async fn capabilities_of(clients: &crate::common::http::Clients, settings: &crate::common::settings::Settings, previous: &Option<Capabilities>) -> Option<Capabilities> {
    // The index workers' (the one caller): what their token may use, which is the token of their own when there is one (RS-12).
    let client = router_client(clients, &settings.ai_router_url, settings.worker_router_token())?;
    match tokio::time::timeout(PROBE_TIMEOUT, client.capabilities()).await {
        Ok(Ok(capabilities)) => Some(capabilities),
        Ok(Err(error)) if !error.is_temporary() => None,
        _ => previous.clone(),
    }
}

/// The kinds of work `capabilities` lets the token use.
pub fn offered_of(capabilities: &Option<Capabilities>) -> Offered {
    Offered::of(capabilities.iter().flat_map(Capabilities::offered))
}

/// The router did not give its answer. What it said before stays when it is
/// the same router and the failure is one that passes; a token it refuses is
/// no token.
fn down(before: &RouterState, url: String, error: String, temporary: bool, latency_ms: Option<u64>, checked_at: Option<u64>) -> RouterState {
    let capabilities = (temporary && before.url == url).then(|| before.capabilities.clone()).flatten();
    let engines = (temporary && before.url == url).then(|| before.engines.clone()).flatten();
    RouterState { url, reach: Reach::Down, error: Some(error), token_refused: false, latency_ms, checked_at, capabilities, engines, #[cfg(test)] everything: false }
}

/// AI-Router as the settings screen and the dashboard show it
/// (`/config/ai-backends`, `/system/services`).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct AiRouterStatus {
    /// An address and a token are set. Without them nothing is offered.
    pub configured: bool,
    /// What the last round found: `up`, `down`, `unknown` (not asked yet) or
    /// `disabled` (not set).
    pub reach: Reach,
    /// Why it was not reached: no address of it, which is the operator's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// When it was last asked (ms since the epoch).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The name of the token the router knows this app by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_name: Option<String>,
    /// Whether the token may use a hosted API (what is sent to it leaves the network).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_providers: Option<bool>,
    /// What the token can use, by kind of work. Empty before the router first answered.
    pub services: Vec<AiRouterServiceStatus>,
    /// Whether the router's embedding is the model the index holds
    /// (`services::index_router`). The handler of the screen sets it: it is
    /// the backend's record, not the router's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedding: Option<crate::services::index_router::EmbeddingIndexStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AiRouterServiceStatus {
    /// `llm`, `embedding`, `whisper`, `ocr`, `faces`, `clip`, `tts`,
    /// `separation`, `upscale`, `image-gen`, `music`, `search`.
    pub kind: String,
    /// `unavailable`: the token may use no row of it.
    #[cfg_attr(test, ts(type = "'up' | 'down' | 'unknown' | 'unavailable'"))]
    pub state: Availability,
    pub rows: usize,
    pub up: usize,
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_contract::ai_services::Offered;
    use crate::common::settings::SettingsLayer;
    use axum::extract::State as AxumState;
    use axum::http::{HeaderMap, StatusCode};
    use axum::response::IntoResponse;
    use parking_lot::Mutex;
    use serde_json::{json, Value};
    use std::sync::Arc;
    use std::time::Duration;

    /// A name is taken as it is, when AI-Router would read it as it is, or not at all: never
    /// mended (two users mended into one name would share a place in the queue and, of the
    /// files, a holder).
    #[test]
    fn a_name_is_taken_as_it_is_or_not_at_all() {
        let long = "a".repeat(END_USER_MAX_CHARS);
        for name in ["rag-user-1", "a b", "a/b", "x", "0", long.as_str()] {
            assert_eq!(EndUser::parse(name).as_ref().map(EndUser::as_str), Ok(name), "{name:?}");
        }
        let too_long = "a".repeat(END_USER_MAX_CHARS + 1);
        for name in ["", " ", " a", "a ", "\ta", "a\n", "a\nb", "a\r\nX-Other: 1", "a\0b", "a\u{7f}", "太郎", "é", "a\u{a0}", "\u{a0}a", "a\u{200b}b", too_long.as_str()] {
            assert!(EndUser::parse(name).is_err(), "{name:?} is not a name AI-Router reads as it is");
        }
        assert_eq!(EndUser::parse("").unwrap_err(), "the name is empty");
    }

    /// A user of ours is a valid name, whatever the number, and two users are two names:
    /// `1` is not `11`, and a number is never a bare name.
    #[test]
    fn a_user_of_ours_is_a_valid_name_of_its_own() {
        for uid in [0, 1, 11, 1000, 65_534, u32::MAX] {
            let user = EndUser::of_uid(uid).unwrap();
            assert_eq!(EndUser::parse(user.as_str()).as_ref(), Ok(&user), "{uid}");
            assert_eq!(user.as_str(), format!("rag-user-{uid}"));
        }
        assert_ne!(EndUser::of_uid(1).unwrap(), EndUser::of_uid(11).unwrap());
        assert!(EndUser::of_uid(1000).unwrap().as_str().chars().any(|c| c.is_ascii_alphabetic()), "not a bare number");
    }

    /// A client for a user names that user in every call it makes and no other, whatever calls
    /// were made for others before; the token is the app's and nothing else is sent in its place.
    /// A blank address or token is no client (not an error).
    #[tokio::test]
    async fn a_client_for_a_user_names_that_user_in_every_call() {
        let router = crate::services::fake_router::FakeRouter::start().await;
        let options = ai_router_client::CallOptions::class(ai_router_client::LeaseClass::Interactive);
        let (a, b) = (EndUser::of_uid(1000).unwrap(), EndUser::of_uid(1001).unwrap());
        let for_a = router_client_for(&router.url, crate::services::fake_router::TOKEN, &a).unwrap().unwrap();
        let for_b = router_client_for(&router.url, crate::services::fake_router::TOKEN, &b).unwrap().unwrap();
        for_a.clip_text(&["x".to_string()], None, &options).await.unwrap();
        for_b.clip_text(&["x".to_string()], None, &options).await.unwrap();
        for_a.clip_text(&["y".to_string()], None, &options).await.unwrap();
        let named: Vec<Option<String>> = router.asked("clip_text").into_iter().map(|asked| asked.end_user).collect();
        assert_eq!(named, [Some(a.as_str().to_string()), Some(b.as_str().to_string()), Some(a.as_str().to_string())]);
        // The app's own client, which names no one, names no one.
        let app = router_client(&crate::common::http::Clients::new(None).unwrap(), &router.url, crate::services::fake_router::TOKEN).unwrap();
        app.clip_text(&["z".to_string()], None, &options).await.unwrap();
        assert_eq!(router.asked("clip_text").last().unwrap().end_user, None);
        assert!(router_client_for("", "air_x", &a).unwrap().is_none() && router_client_for(&router.url, "  ", &a).unwrap().is_none());
        assert!(!format!("{for_a:?}").contains(crate::services::fake_router::TOKEN), "the token is not printed");
    }

    /// What a router answers `GET /v1/capabilities` with, to a token it knows.
    fn answer(services: Value, rows: Value) -> Value {
        json!({
            "router": {"version": "0.1.0"},
            "token": {"id": "t", "name": "rag-system", "default_class": "interactive", "max_class": "batch",
                      "classes": ["interactive", "user_job", "batch"], "concurrency": {"interactive": 4, "user_job": 2, "batch": 2},
                      "rate_per_minute": 600, "external_providers": false, "jobs": true, "memo": false},
            "services": services,
            "rows": rows
        })
    }

    fn service(kind: &str, state: &str) -> Value {
        json!({"kind": kind, "state": state, "rows": 1, "up": usize::from(state == "up")})
    }

    fn row(service: &str, kind: &str, state: &str) -> Value {
        json!({"id": service, "service": service, "kind": kind, "state": state, "external": false})
    }

    fn capabilities(services: Value, rows: Value) -> Capabilities {
        serde_json::from_value(answer(services, rows)).unwrap()
    }

    /// What the router says now, and the status it says it with.
    #[derive(Clone)]
    struct Router {
        said: Arc<Mutex<(u16, Value)>>,
        asked: Arc<Mutex<usize>>,
    }

    async fn capabilities_route(AxumState(router): AxumState<Router>, headers: HeaderMap) -> axum::response::Response {
        *router.asked.lock() += 1;
        if headers.get("authorization").and_then(|value| value.to_str().ok()) != Some("Bearer air_good") {
            return (StatusCode::UNAUTHORIZED, axum::Json(json!({"type": "error", "error": {"type": "authentication_error", "code": "invalid_token"}}))).into_response();
        }
        let (status, body) = router.said.lock().clone();
        (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
    }

    async fn fake_router(first: Value) -> (String, Router) {
        let router = Router { said: Arc::new(Mutex::new((200, first))), asked: Arc::default() };
        let app = axum::Router::new().route("/v1/capabilities", axum::routing::get(capabilities_route)).with_state(router.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}"), router)
    }

    async fn settle(app: &AppContext, until: impl Fn(&RouterState) -> bool) -> Arc<RouterState> {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let state = app.liveness.router();
                if until(&state) {
                    return state;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the register did not come to what the test waits for")
    }

    /// What the router's engines can do is asked with its capabilities: it is what the
    /// models, voices and bounds offered are read from; it stays while the router is
    /// slow or away; a router that has no such route, or refuses it, has none to offer.
    #[tokio::test]
    async fn the_engines_are_asked_with_the_capabilities_and_kept_while_the_router_is_slow() {
        let said: Arc<Mutex<(u16, Value)>> = Arc::new(Mutex::new((200, serde_json::to_value(test_engines()).unwrap())));
        let engines_said = said.clone();
        let app = axum::Router::new()
            .route("/v1/capabilities", axum::routing::get(|| async { axum::Json(answer(json!([service("separation", "up"), service("tts", "up"), service("upscale", "up")]), json!([]))) }))
            .route(
                "/v1/engines",
                axum::routing::get(move || {
                    let (status, body) = engines_said.lock().clone();
                    async move { (StatusCode::from_u16(status).unwrap(), axum::Json(body)) }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = crate::api::test_support::test_state();
        state.settings.save(&SettingsLayer { ai_router_url: Some(url.clone()), ai_router_token: Some("air_good".to_string()), ..Default::default() }).unwrap();
        let app: Arc<AppContext> = Arc::new((**state).clone());

        let first = ask(&app, &RouterState::unknown(&url)).await;
        assert_eq!(first.separation_models().iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["two-stems", "four-stems"]);
        assert!(first.can_separate() && first.can_speak());
        assert_eq!(first.speech().map(|speech| speech.voices.len()), Some(2));
        assert_eq!(first.image().map(|image| (image.max_side, image.max_count)), Some((1024, 4)));
        assert_eq!(first.upscale_models().iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["caidas/swin2SR-lightweight-x2-64", "caidas/swin2SR-classical-sr-x4-64"]);
        assert!(first.can_upscale());

        // Slow or failing for a while: what it said stands.
        *said.lock() = (503, json!({"type": "error", "error": {"code": "unavailable"}}));
        let kept = ask(&app, &first).await;
        assert_eq!(kept.separation_models().len(), 2);
        assert_eq!(kept.upscale_models().len(), 2);
        // A router without the route, or one that refuses it: nothing to offer.
        *said.lock() = (404, json!({"type": "error", "error": {"code": "not_found"}}));
        let none = ask(&app, &first).await;
        assert!(none.separation_models().is_empty() && !none.can_separate() && !none.can_speak() && none.image().is_none() && none.upscale_models().is_empty() && !none.can_upscale() && none.music(ai_contract::ai_services::Family::MusicGen).is_none());
        assert_eq!(none.reach(), Reach::Up, "the router answers; it has no engines to say");
    }

    /// AI-Router v0.5.0 added video-gen, mesh-gen and the tts-wrapper family (and v0.8.0
    /// TRELLIS.2, another engine of mesh-gen: github-issues-12-18-2026-11-30.md). They are the
    /// chat's tools (`src/ai_chat/turns/`): the rest of this system does not make video or meshes and does not name them
    /// (ai-router-v0-5-0-adoption-2026-11-15.md). A router that offers them changes nothing
    /// here: no state of ours holds them, and no code of ours matches on them.
    #[test]
    fn video_and_mesh_generation_are_not_used_here() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let engines = test_engines();
        assert!(engines.video_gen.is_none() && engines.mesh_gen.is_none(), "the test's router has no video or mesh engine");
        let named = regex::Regex::new(r"\b(VideoGen|MeshGen|TtsWrapper|Triposr|Trellis2|Hyperflow|video_gen|mesh_gen|trellis2)\b|JobKind::(Video|Mesh)\b").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            // The chat's tools are in the process again (ai-chat-move-back-2026-11-20.md): a song, a video
            // and a 3D model are theirs, asked of the router as jobs.
            if rel.starts_with("src/ai_chat/turns/") {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if named.is_match(line) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "video or mesh generation used by the app:\n{}", found.join("\n"));
    }

    /// With no address or no token nothing is offered, and nothing is asked.
    #[test]
    fn without_an_address_and_a_token_there_is_no_ai() {
        for state in [RouterState::unconfigured(""), RouterState::unconfigured("http://127.0.0.1:8700")] {
            assert!(!state.configured());
            assert_eq!(state.offered(), Offered::default());
            assert!(!state.serves(ServiceKind::Llm) && !state.allows_engine("ollama"));
            let status = state.status();
            assert!(!status.configured && status.services.is_empty() && status.version.is_none());
            assert_eq!(state.health().state, Reach::Disabled);
        }
    }

    /// The token's answer is what is offered, and what answers is the router's finding of the engine.
    #[test]
    fn the_answer_decides_what_is_offered_and_what_answers() {
        let state = RouterState::answered(
            "http://router",
            capabilities(
                json!([service("ocr", "up"), service("whisper", "down"), service("music", "up"), service("tts", "unavailable")]),
                json!([row("yomitoku", "ocr", "up"), row("whisper", "whisper", "down"), row("yue2-turbo", "music", "up")]),
            ),
        );
        assert_eq!(state.offered(), Offered::of([ServiceKind::Ocr, ServiceKind::Whisper, ServiceKind::Music]));
        assert!(state.serves(ServiceKind::Ocr) && !state.serves(ServiceKind::Whisper) && !state.serves(ServiceKind::Tts));
        assert!(state.allows_engine("yomitoku") && !state.allows_engine("whisper"));
        assert!(state.allows_engine("yue2-turbo") && !state.allows_engine("music-gen"), "the other music engine is not the token's");
        assert!(!state.allows_engine("kokoro") && !state.allows_engine("not-a-service"));
        assert!(
            RouterState::answered("http://router", capabilities(json!([service("llm", "up")]), json!([row("ollama", "llm", "up")]))).allows_engine("anthropic"),
            "an LLM row is the kind's: the router's table is not the app's list of models"
        );
        assert!(!RouterState::answered("http://router", capabilities(json!([service("llm", "down")]), json!([row("ollama", "llm", "down")]))).allows_engine("ollama"));
        let status = state.status();
        assert_eq!((status.version.as_deref(), status.token_name.as_deref(), status.external_providers), (Some("0.1.0"), Some("rag-system"), Some(false)));
        assert_eq!(status.services.iter().map(|service| service.kind.as_str()).collect::<Vec<_>>(), ["ocr", "whisper", "music", "tts"]);
        assert_eq!(state.clip_model(), None, "no engines said");
        assert_eq!(RouterState::with_engines(test_engines()).clip_model().as_deref(), Some("google/siglip2-base-patch16-256"));
        assert_eq!(RouterState::unconfigured("").clip_model(), None);
        assert!(state.offers_more_than(&RouterState::unconfigured("")));
        assert!(!state.offers_more_than(&state.clone()));
    }

    /// The router's answer, over HTTP, is what the app offers; it follows the answer when it changes; a router that
    /// is away takes the AI features away from the screens and the chat and nothing else, and what was offered stays
    /// offered, so the index's work waits; a token it refuses takes the offer away.
    #[tokio::test]
    async fn the_features_follow_the_routers_answer_and_a_router_that_is_away_stops_the_ai_only() {
        let up = answer(json!([service("ocr", "up"), service("llm", "up")]), json!([row("yomitoku", "ocr", "up"), row("ollama", "llm", "up")]));
        let (url, router) = fake_router(up).await;
        let state = crate::api::test_support::test_state();
        let save = |url: &str, token: &str| {
            state
                .settings
                .save(&SettingsLayer { ai_router_url: Some(url.to_string()), ai_router_token: Some(token.to_string()), ..Default::default() })
                .unwrap()
        };
        save(&url, "air_good");
        let app: Arc<AppContext> = Arc::new((**state).clone());
        app.catch_ups.rag.take_pending();
        tokio::spawn(crate::services::liveness::run(app.clone()));

        // What the token may use is offered; the switches of what it may not use are off.
        let first = settle(&app, |state| state.reach() == Reach::Up).await;
        assert_eq!(first.offered(), Offered::of([ServiceKind::Ocr, ServiceKind::Llm]));
        let effective = app.settings.in_effect();
        assert!(effective.yomitoku_ocr_enabled && !effective.whisper_transcription_enabled && !effective.photo_face_detection_enabled);
        assert!(app.settings.current().whisper_transcription_enabled, "the screen shows the switch as saved");
        assert!(app.liveness.answers("yomitoku", "http://127.0.0.1:9") && !app.liveness.answers("whisper", "http://127.0.0.1:9"));
        assert!(app.catch_ups.rag.is_pending(), "a kind the token may now use asks for the files indexed without it");
        let health = |app: &AppContext| app.liveness.snapshot().services.iter().find(|health| health.service == "ai-router").cloned().expect("the router is a line of the services");
        let line = health(&app);
        assert_eq!((line.state, line.version.as_deref()), (Reach::Up, Some("0.1.0")));
        assert_eq!(line.detail.as_ref().unwrap()["services"][0]["kind"], "ocr");
        assert!(app.liveness.snapshot().services.iter().any(|health| health.service == "qdrant"), "the others are asked in the same round");

        // The answer changes: whisper is the token's now.
        *router.said.lock() = (200, answer(json!([service("ocr", "up"), service("whisper", "up")]), json!([row("yomitoku", "ocr", "up"), row("whisper", "whisper", "up")])));
        app.catch_ups.rag.take_pending();
        app.liveness.wake();
        settle(&app, |state| state.offers(ServiceKind::Whisper)).await;
        assert!(app.settings.in_effect().whisper_transcription_enabled);
        assert!(!app.settings.offered().has(ServiceKind::Llm), "the settings' view follows too");
        assert!(app.catch_ups.rag.is_pending());

        // The router is away: the AI features are not shown, the offer stays, the rest is as it was.
        *router.said.lock() = (503, json!({}));
        app.liveness.wake();
        let away = settle(&app, |state| state.reach() == Reach::Down).await;
        assert!(away.offers(ServiceKind::Ocr) && !away.serves(ServiceKind::Ocr), "offered, and not reached");
        assert!(!app.liveness.answers("yomitoku", "http://127.0.0.1:9"), "no tool, no feature of it is shown");
        let effective = app.settings.in_effect();
        assert!(effective.yomitoku_ocr_enabled, "what waits in the queue goes on waiting");
        assert!(effective.photo_explorer_enabled && effective.allow_sharing && effective.media_conversion_enabled, "the files go on");
        assert_eq!(health(&app).state, Reach::Down);
        assert!(health(&app).error.as_deref().is_some_and(|error| error.contains("503")), "{:?}", health(&app).error);
        assert!(!health(&app).error.unwrap().contains("127.0.0.1"), "the address is the operator's");
        assert!(app.liveness.snapshot().services.iter().any(|health| health.service == "qdrant" && health.checked_at.is_some()));

        // It comes back, and the AI is shown again without a restart.
        *router.said.lock() = (200, answer(json!([service("ocr", "up")]), json!([row("yomitoku", "ocr", "up")])));
        app.liveness.wake();
        settle(&app, |state| state.reach() == Reach::Up).await;
        assert!(app.liveness.answers("yomitoku", "http://127.0.0.1:9"));

        // A token the router refuses is no token: nothing is offered.
        save(&url, "air_revoked");
        app.liveness.wake();
        let refused = settle(&app, |state| state.reach() == Reach::Down).await;
        assert_eq!(refused.offered(), Offered::default());
        assert!(refused.token_refused());
        let turns = crate::ai_chat::turns::liveness::Liveness::new(app.liveness.clone());
        assert!(matches!(turns.router(), crate::ai_chat::turns::liveness::RouterNow::Refused), "the chat says the token is refused, not that the router is away");
        assert!(!app.settings.in_effect().yomitoku_ocr_enabled);
        assert!(app.settings.in_effect().photo_explorer_enabled);

        // And with no router set the AI is off, and it is said so rather than asked.
        let asked = *router.asked.lock();
        save("", "");
        app.liveness.wake();
        let none = settle(&app, |state| state.reach() == Reach::Disabled).await;
        assert!(!none.configured() && none.offered() == Offered::default());
        assert_eq!(*router.asked.lock(), asked, "a router that is not set is not asked");
    }

    /// A round does not wait for a router that does not answer: the others are
    /// published within the probe's time.
    #[tokio::test]
    async fn a_router_that_never_answers_does_not_hold_the_round() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        // It accepts and says nothing.
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                held.push(socket);
            }
        });
        let state = crate::api::test_support::test_state();
        state
            .settings
            .save(&SettingsLayer { ai_router_url: Some(format!("http://{address}")), ai_router_token: Some("air_good".into()), ..Default::default() })
            .unwrap();
        let app: Arc<AppContext> = Arc::new((**state).clone());
        tokio::spawn(crate::services::liveness::run(app.clone()));
        let down = settle(&app, |state| state.reach() == Reach::Down).await;
        assert!(down.status().error.as_deref().is_some_and(|error| error.contains("in time")), "{:?}", down.status().error);
    }
}

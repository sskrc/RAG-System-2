//! Reading a text aloud for the user in front of the screen
//! (chat-features-2026-10-22.md F): the relay between the web app and AI-Router,
//! whose speech engines speak the protocol of docs/ai-service-protocols.md.
//!
//! The browser never reaches the engine. A request is checked here (the text
//! is 1 to 4,096 characters, the voice one the router's engines offer, the speed
//! 0.5 to 2) and read by AI-Router (`POST /v1/audio/speech`, as an interactive call:
//! the router picks the engine that has the voice, cuts the text into the pieces
//! the engine takes, reads them in the GPU's order, and joins them into one WAV;
//! file-jobs-on-ai-router-2026-11-01.md, ai-router-engine-info-2026-11-01.md).
//! The WAV is looked at before it is given on (`wav`). A user has one request at
//! a time; the sound is sent and kept nowhere, and the text is not logged.
//!
//! The voices to offer, and the credits to show, are what the router's engines
//! said of themselves (`GET /v1/engines`, `RouterState::speech`): the app
//! asks no engine and keeps no row of the table.

mod wav;

/// Seconds of sound in a PCM WAV (for the benchmark's figure).
pub fn seconds_of(wav: &[u8]) -> Option<f64> {
    wav::seconds(wav)
}

use crate::common::ai_service_client::{EngineAbout, Voice};
use crate::common::ai_services::ServiceKind;
use crate::services::context::AppContext;
use ai_router_client::services::SpeechRequest;
use ai_router_client::{CallOptions, LeaseClass};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Semaphore;

/// The most text one request carries (AI-Router's: `input_too_long` past it);
/// the engine takes less and the router reads the text in pieces.
pub const TEXT_MAX_CHARS: usize = 4_096;

/// What the router's speech engines say of themselves, for the screens:
/// the voices to choose from (every engine's) and the credits to show (the
/// first engine's that answers). `available` is false where the router has
/// no speech engine that answers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct SpeechEngine {
    pub available: bool,
    pub about: Option<EngineAbout>,
    pub voices: Vec<Voice>,
}

impl SpeechEngine {
    fn unavailable() -> Self {
        Self { available: false, about: None, voices: Vec::new() }
    }
}

/// What a request is, as the web app sent it.
#[derive(Debug, Clone)]
pub struct SpeechInput {
    pub text: String,
    pub voice: String,
    pub speed: f32,
}

/// Why a text was not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpeechError {
    /// No `tts` row in the table, or the engine does not answer.
    Unavailable,
    /// The user's last request is not over.
    Busy,
    /// The text, the speed: not what is taken.
    Invalid(String),
    /// A voice the engine does not have.
    UnknownVoice,
    /// The group stayed with another job; try again.
    GroupBusy,
    /// The engine failed or sent what is not a sound.
    Failed,
}

#[derive(Default)]
pub struct Speech {
    /// A user's one request at a time.
    turns: Mutex<HashMap<u32, Arc<Semaphore>>>,
}

impl Speech {
    /// The speech engines of the router, as they answered its last round:
    /// every voice of those that answer, the first one's credits.
    pub fn engine(&self, app: &AppContext) -> SpeechEngine {
        let state = app.liveness.router();
        match state.speech() {
            Some(speech) if state.serves(ServiceKind::Tts) && !speech.voices.is_empty() => {
                SpeechEngine { available: true, about: speech.about.clone(), voices: speech.voices.clone() }
            }
            _ => SpeechEngine::unavailable(),
        }
    }

    /// The WAV of `input` read for `uid`.
    pub async fn speak(&self, app: &AppContext, uid: u32, input: &SpeechInput) -> Result<Vec<u8>, SpeechError> {
        let chars = input.text.chars().count();
        if input.text.trim().is_empty() || chars > TEXT_MAX_CHARS {
            return Err(SpeechError::Invalid(format!("the text is 1 to {TEXT_MAX_CHARS} characters")));
        }
        if !(0.5..=2.0).contains(&input.speed) {
            return Err(SpeechError::Invalid("the speed is 0.5 to 2".to_string()));
        }
        let turn = {
            let mut turns = self.turns.lock();
            turns.entry(uid).or_insert_with(|| Arc::new(Semaphore::new(1))).clone()
        };
        let Ok(_turn) = turn.try_acquire_owned() else {
            return Err(SpeechError::Busy);
        };
        let engine = self.engine(app);
        if !engine.available {
            return Err(SpeechError::Unavailable);
        }
        // A voice the router's engines do not offer is not sent (its language is
        // the router's to read from the engine's voices).
        if !engine.voices.iter().any(|voice| voice.id == input.voice) {
            return Err(SpeechError::UnknownVoice);
        }
        let router = crate::services::user_jobs::router_job::router_of(app).ok_or(SpeechError::Unavailable)?;

        // The user waits in front of the screen: an interactive call. No row is
        // named: the router reads it on an engine that has the voice.
        let started = Instant::now();
        let mut request = SpeechRequest::new(&input.text);
        request.voice = Some(&input.voice);
        request.speed = Some(input.speed);
        let sound = match router.speech(&request, &CallOptions::class(LeaseClass::Interactive)).await {
            Ok(sound) => sound,
            Err(error) => {
                // The router's words, for the logs; the user is told the
                // reading failed, not where the engine is (SR-51).
                tracing::warn!(uid, %error, "AI-Router did not read the text");
                return Err(refusal_of(&error));
            }
        };
        // What is given on is a WAV (the router checked it too).
        let Some(seconds) = wav::seconds(&sound) else {
            tracing::warn!(uid, "AI-Router's reading is not a WAV");
            return Err(SpeechError::Failed);
        };
        tracing::info!(uid, chars, seconds, took_ms = started.elapsed().as_millis() as u64, "a text was read aloud");
        Ok(sound)
    }
}

/// What AI-Router's refusal of a reading is to the user.
fn refusal_of(error: &ai_router_client::Error) -> SpeechError {
    match error.code() {
        Some("unknown_voice") => SpeechError::UnknownVoice,
        Some("input_too_long" | "invalid_speed" | "invalid_input") => SpeechError::Invalid(error.code().unwrap_or_default().to_string()),
        Some("model_busy" | "too_many_running") => SpeechError::GroupBusy,
        _ if error.is_unreachable() || matches!(error.status(), Some(401 | 403)) => SpeechError::Unavailable,
        _ if matches!(error.status(), Some(429 | 503 | 504)) => SpeechError::GroupBusy,
        _ => SpeechError::Failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::user_jobs::fake_router::{Behavior, FakeRouter};
    use ai_router_client::engines::{Engines, SpeechEngines};

    /// An app that reads through a fake router, which says its speech engine has the voices
    /// `jf_alpha` and `af_heart`.
    async fn app_with_router() -> (Arc<AppContext>, FakeRouter) {
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        router.attach(&state.settings);
        (state.app.clone(), router)
    }

    fn input(text: &str, voice: &str) -> SpeechInput {
        SpeechInput { text: text.to_string(), voice: voice.to_string(), speed: 1.0 }
    }

    #[tokio::test]
    async fn a_text_is_read_by_the_router_as_an_interactive_call_and_comes_back_as_one_sound() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        let sentence = "これは一つの文です。";
        let text = sentence.repeat(250); // 2,500 characters: the router cuts it, the app sends it whole
        let sound = speech.speak(&app, 7, &input(&text, "jf_alpha")).await.unwrap();
        assert_eq!(router.calls("speech").len(), 1);
        // The fake's sound is 2,400 samples a character: all the text is in it.
        let seconds = wav::seconds(&sound).unwrap();
        assert!((seconds - 2500.0 * 2400.0 / 24_000.0).abs() < 1.0, "{seconds}");
        let last = router.last("speech").unwrap();
        assert_eq!(last.class.as_deref(), Some("interactive"));
        assert_eq!((last.body["voice"].as_str(), last.body["speed"].as_f64(), last.body["response_format"].as_str()), (Some("jf_alpha"), Some(1.0), Some("wav")));
        assert_eq!(last.body["input"].as_str(), Some(text.as_str()));
        assert!(last.body["model"].is_null(), "no row is named: the router reads it on an engine that has the voice");
    }

    #[tokio::test]
    async fn what_is_not_taken_never_reaches_the_router() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        assert!(matches!(speech.speak(&app, 7, &input("", "jf_alpha")).await, Err(SpeechError::Invalid(_))));
        assert!(matches!(speech.speak(&app, 7, &input(&"あ".repeat(TEXT_MAX_CHARS + 1), "jf_alpha")).await, Err(SpeechError::Invalid(_))));
        let fast = SpeechInput { speed: 2.5, ..input("あ", "jf_alpha") };
        assert!(matches!(speech.speak(&app, 7, &fast).await, Err(SpeechError::Invalid(_))));
        assert_eq!(speech.speak(&app, 7, &input("あ", "nobody")).await, Err(SpeechError::UnknownVoice));
        assert!(router.calls("speech").is_empty());
    }

    #[tokio::test]
    async fn a_user_has_one_request_at_a_time() {
        let (app, _router) = app_with_router().await;
        let speech = Speech::default();
        let turn = speech.turns.lock().entry(7).or_insert_with(|| Arc::new(Semaphore::new(1))).clone();
        let held = turn.try_acquire_owned().unwrap();
        assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Busy));
        assert!(speech.speak(&app, 8, &input("あ", "jf_alpha")).await.is_ok(), "another user is not held up");
        drop(held);
        assert!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await.is_ok());
    }

    /// When the router has said nothing of a speech engine (it answers none, or has none
    /// for the token), there are no voices and no reading, and the router is not asked.
    #[tokio::test]
    async fn without_a_speech_engine_it_is_unavailable() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        for engines in [Engines::default(), Engines { tts: Some(SpeechEngines::default()), ..Default::default() }] {
            app.liveness.set_router(crate::services::ai_router::RouterState::with_engines(engines));
            assert!(!speech.engine(&app).available);
            assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
        }
        assert!(router.calls("speech").is_empty());
    }

    #[tokio::test]
    async fn the_engine_is_said_with_its_voices_and_credits() {
        let (app, _router) = app_with_router().await;
        let said = Speech::default().engine(&app);
        assert!(said.available);
        assert_eq!(said.about.as_ref().unwrap().engine, "mock");
        assert_eq!(said.voices.iter().map(|voice| voice.id.as_str()).collect::<Vec<_>>(), ["jf_alpha", "af_heart"]);
    }

    #[tokio::test]
    async fn the_routers_failure_is_not_the_users_to_read() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        router.set(Behavior { refuse_calls: Some((502, "upstream_error")), ..Default::default() });
        assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Failed));
        // A router that is busy is told as the GPU being busy, and one that does not let the app is not there.
        router.set(Behavior { refuse_calls: Some((429, "too_many_running")), ..Default::default() });
        assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::GroupBusy));
        router.set(Behavior { refuse_calls: Some((403, "model_not_allowed")), ..Default::default() });
        assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
        // The turn is let go: the user may ask again.
        router.set(Default::default());
        assert!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await.is_ok());
    }

    /// With no router set the reading is not there.
    #[tokio::test]
    async fn without_a_router_there_is_no_reading() {
        let state = crate::api::test_support::test_state();
        state.app.liveness.set_router(crate::services::ai_router::RouterState::unconfigured(""));
        let speech = Speech::default();
        assert!(!speech.engine(&state.app).available);
        assert_eq!(speech.speak(&state.app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
    }
}

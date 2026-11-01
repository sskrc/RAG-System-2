//! Reading a text aloud for the user in front of the screen
//! (chat-features-2026-10-22.md F): the relay between the web app and the
//! engine of a `tts` row, which speaks the protocol of
//! docs/ai-service-protocols.md.
//!
//! The browser never reaches the engine. A request is checked here (the text
//! is 1 to 4,096 characters, the voice one the engine lists, the speed 0.5 to
//! 2) and read by AI-Router (`POST /v1/audio/speech`, as an interactive call:
//! the router cuts it into the pieces the engine takes, reads them in the
//! GPU's order, and joins them into one WAV; file-jobs-on-ai-router-2026-11-01.md).
//! The WAV is looked at before it is given on (`wav`). A user has one request at
//! a time; the sound is sent and kept nowhere, and the text is not logged.
//!
//! Every `tts` row of the table reads: the voices offered are those of all
//! of them, and a request goes to one whose engine has its voice
//! (`common::row_choice` picks; ai-purpose-assignments-2026-10-26.md).

mod wav;

/// Seconds of sound in a PCM WAV (for the benchmark's figure).
pub fn seconds_of(wav: &[u8]) -> Option<f64> {
    wav::seconds(wav)
}

use crate::common::ai_service_client::{AiService, EngineAbout, Voice};
use crate::common::ai_services::Family;
use crate::common::config::AiEndpoint;
use crate::services::context::AppContext;
use ai_router_client::services::SpeechRequest;
use ai_router_client::{CallOptions, LeaseClass};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

/// The most text one request carries (AI-Router's: `input_too_long` past it);
/// the engine takes less and the router reads the text in pieces.
pub const TEXT_MAX_CHARS: usize = 4_096;
/// How long what the engine said of itself is kept.
const ENGINE_TTL: Duration = Duration::from_secs(30);
/// An engine that did not answer is asked again sooner: a table saved a moment
/// ago, or an engine just started, should not wait out the half minute.
const ENGINE_DOWN_TTL: Duration = Duration::from_secs(3);
const INFO_TIMEOUT: Duration = Duration::from_secs(10);

/// What the engines of the speech rows say of themselves, for the screens:
/// the voices to choose from (every engine's) and the credits to show (the
/// first engine's that answers). `available` is false where no row is set
/// or no engine answers.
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
    /// What each row's engine said of itself lately, by its URL.
    engines: Mutex<HashMap<String, (Instant, SpeechEngine)>>,
}

fn speech_rows(app: &AppContext) -> Vec<AiEndpoint> {
    app.settings.current().family_rows(Family::Tts)
}

impl Speech {
    /// What `row`'s engine said of itself lately; asked again when that is
    /// old. A row the liveness round found down is not asked.
    async fn row_engine(&self, app: &AppContext, row: &AiEndpoint) -> SpeechEngine {
        if let Some((at, engine)) = self.engines.lock().get(&row.url) {
            if at.elapsed() < if engine.available { ENGINE_TTL } else { ENGINE_DOWN_TTL } {
                return engine.clone();
            }
        }
        let engine = if !app.liveness.answers(&row.service, &row.url) {
            SpeechEngine::unavailable()
        } else {
            let service = AiService::for_row(app.clients.ai.clone(), row);
            match (service.about(INFO_TIMEOUT).await, service.voices(INFO_TIMEOUT).await) {
                (Ok(about), Ok(voices)) => SpeechEngine { available: true, about: Some(about), voices },
                (about, voices) => {
                    tracing::warn!(about = ?about.err(), voices = ?voices.err(), "the speech engine did not say what it is");
                    SpeechEngine::unavailable()
                }
            }
        };
        self.engines.lock().insert(row.url.clone(), (Instant::now(), engine.clone()));
        engine
    }

    /// Each row with what its engine said of itself, asked side by side.
    async fn row_engines(&self, app: &AppContext) -> Vec<(AiEndpoint, SpeechEngine)> {
        let rows = speech_rows(app);
        let engines = futures::future::join_all(rows.iter().map(|row| self.row_engine(app, row))).await;
        rows.into_iter().zip(engines).collect()
    }

    /// The speech engines of the table, as they answered lately: every
    /// voice of those that answer, the first one's credits.
    pub async fn engine(&self, app: &AppContext) -> SpeechEngine {
        let mut said = SpeechEngine::unavailable();
        for (_, engine) in self.row_engines(app).await.into_iter().filter(|(_, engine)| engine.available) {
            if !said.available {
                said = engine;
                continue;
            }
            for voice in engine.voices {
                if !said.voices.iter().any(|known| known.id == voice.id) {
                    said.voices.push(voice);
                }
            }
        }
        said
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
        let answering: Vec<(AiEndpoint, SpeechEngine)> =
            self.row_engines(app).await.into_iter().filter(|(_, engine)| engine.available).collect();
        if answering.is_empty() {
            return Err(SpeechError::Unavailable);
        }
        // The rows whose engine has the voice (its language is the router's to
        // read from the engine's voices).
        let rows: Vec<AiEndpoint> =
            answering.into_iter().filter(|(_, engine)| engine.voices.iter().any(|voice| voice.id == input.voice)).map(|(row, _)| row).collect();
        let Some((at, _row_use)) = app.row_choice.pick_index(&app.liveness, &rows) else {
            return Err(SpeechError::UnknownVoice);
        };
        let row = &rows[at];
        let router = crate::services::user_jobs::router_job::router_of(app).ok_or(SpeechError::Unavailable)?;
        // The router's row of the engine whose voice it is.
        let router_row = match crate::services::user_jobs::router_job::row_of(app, &row.service) {
            Ok(row) => row,
            Err(_) => return Err(SpeechError::Unavailable),
        };

        // The user waits in front of the screen: an interactive call.
        let started = Instant::now();
        let mut request = SpeechRequest::new(&input.text);
        request.model = router_row.as_deref();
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
    use crate::common::ai_service_client::mock::MockEngine;
    use crate::services::user_jobs::fake_router::{Behavior, FakeRouter};

    /// The table the settings hold is one `tts` row: `url`, in `group`.
    fn set_row(state: &crate::api::ApiState, url: &str, group: &str) {
        let row = serde_json::json!([{"service": "kokoro", "url": url, "group": group}]);
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&row.to_string()));
        state.settings.save(&config).unwrap();
    }

    /// An app whose table is a `tts` row on a mock engine (which says its
    /// voices), and which reads through a fake router.
    async fn app_with_row(group: &str) -> (Arc<AppContext>, MockEngine, FakeRouter) {
        let engine = MockEngine::start().await;
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        set_row(&state, &engine.url, group);
        router.attach(&state.settings);
        (state.app.clone(), engine, router)
    }

    fn input(text: &str, voice: &str) -> SpeechInput {
        SpeechInput { text: text.to_string(), voice: voice.to_string(), speed: 1.0 }
    }

    #[tokio::test]
    async fn a_text_is_read_by_the_router_as_an_interactive_call_and_comes_back_as_one_sound() {
        let (app, _engine, router) = app_with_row("speech-test-1").await;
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
        assert!(last.body["model"].is_null(), "the router has not said what it has: it takes the first");
    }

    #[tokio::test]
    async fn what_is_not_taken_never_reaches_the_engine() {
        let (app, _engine, router) = app_with_row("speech-test-2").await;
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
        let (app, _engine, _router) = app_with_row("speech-test-3").await;
        let speech = Speech::default();
        let turn = speech.turns.lock().entry(7).or_insert_with(|| Arc::new(Semaphore::new(1))).clone();
        let held = turn.try_acquire_owned().unwrap();
        assert_eq!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Busy));
        assert!(speech.speak(&app, 8, &input("あ", "jf_alpha")).await.is_ok(), "another user is not held up");
        drop(held);
        assert!(speech.speak(&app, 7, &input("あ", "jf_alpha")).await.is_ok());
    }

    #[tokio::test]
    async fn without_a_row_or_an_engine_it_is_unavailable() {
        let state = crate::api::test_support::test_state();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(Vec::new());
        state.settings.save(&config).unwrap();
        let speech = Speech::default();
        assert_eq!(speech.speak(&state.app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
        assert!(!speech.engine(&state.app).await.available);

        // A row whose engine is not there.
        set_row(&state, "http://127.0.0.1:9", "speech-test-4");
        let speech = Speech::default();
        assert_eq!(speech.speak(&state.app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
    }

    #[tokio::test]
    async fn the_engine_is_said_with_its_voices_and_credits_and_asked_again_only_after_a_while() {
        let (app, engine, _router) = app_with_row("speech-test-5").await;
        let speech = Speech::default();
        let said = speech.engine(&app).await;
        assert!(said.available);
        assert_eq!(said.about.as_ref().unwrap().engine, "mock");
        assert!(said.voices.iter().all(|voice| !voice.id.contains('/')), "a voice outside the protocol is dropped");
        speech.engine(&app).await;
        assert_eq!(engine.requests("about"), 1);
    }

    /// Two rows: one whose engine does not answer is passed over, the other
    /// reads; the voices offered are the answering engine's.
    #[tokio::test]
    async fn a_row_whose_engine_does_not_answer_is_passed_over() {
        let engine = MockEngine::start().await;
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        router.attach(&state.settings);
        let rows = serde_json::json!([
            {"service": "kokoro", "url": "http://127.0.0.1:9", "group": "speech-test-7a"},
            {"service": "kokoro", "url": engine.url, "group": "speech-test-7b"},
        ]);
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&rows.to_string()));
        state.settings.save(&config).unwrap();
        let speech = Speech::default();
        assert!(speech.engine(&state.app).await.voices.iter().any(|voice| voice.id == "jf_alpha"));
        assert!(speech.speak(&state.app, 7, &input("あ", "jf_alpha")).await.is_ok());
        assert_eq!(router.calls("speech").len(), 1);
        assert_eq!(speech.speak(&state.app, 7, &input("あ", "nobody")).await, Err(SpeechError::UnknownVoice));
    }

    #[tokio::test]
    async fn the_routers_failure_is_not_the_users_to_read() {
        let (app, _engine, router) = app_with_row("speech-test-6").await;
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

    /// With no router set the reading is not there, the voices are still told.
    #[tokio::test]
    async fn without_a_router_there_is_no_reading() {
        let engine = MockEngine::start().await;
        let state = crate::api::test_support::test_state();
        set_row(&state, &engine.url, "speech-test-8");
        let speech = Speech::default();
        assert_eq!(speech.speak(&state.app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
    }
}

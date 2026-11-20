//! Reading a text aloud for the user in front of the screen
//! (chat-features-2026-10-22.md F): the relay between the web app and AI-Router,
//! whose speech engines speak the protocol of ai-service-protocols.md in AI-Router's repository.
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

use ai_contract::engine::{EngineAbout, Voice};
use ai_contract::ai_services::ServiceKind;
use crate::services::context::AppContext;
use bytes::Bytes;
use futures::StreamExt;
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

    /// `input` read for `uid`, the sound handed on as it is made (`speech_stream`): a WAV
    /// whose head has been looked at, followed by its sound in the pieces AI-Router
    /// makes it in. Before the first byte reaches the screen everything that may be
    /// refused is (the text, the speed, the voice, a router that refuses, a sound that is
    /// no 16 bit PCM WAV), as the status it always was; after it, a reading that breaks
    /// off ends the body in an error.
    ///
    /// An engine that makes no stream (a `tts-wrapper` row whose wrapper has no
    /// `/tts/stream`, which AI-Router answers `502` for a streamed request) is read whole
    /// instead, once, and handed on as one piece. Each piece of the sound goes on as it comes. The
    /// user's one request at a time is held until AI-Router's sound has ended, and let go
    /// before the body ends: the screen asks for the next piece of the text as soon as the
    /// body of this one has ended.
    pub async fn speak_stream(&self, app: &AppContext, uid: u32, input: &SpeechInput) -> Result<SpeechStream, SpeechError> {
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
        let Ok(turn) = turn.try_acquire_owned() else {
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
        let options = CallOptions::class(LeaseClass::Interactive);
        let mut request = SpeechRequest::new(&input.text);
        request.voice = Some(&input.voice);
        request.speed = Some(input.speed);
        let mut upstream: Upstream = match router.speech_stream(&request, &options).await {
            Ok((_, pieces)) => Box::pin(pieces),
            Err(error) if error.status() == Some(502) => {
                // Not a stream: the engine has none. Read whole, as a reading always was.
                tracing::info!(uid, "AI-Router has no stream for this engine; the text is read whole");
                let sound = router.speech(&request, &options).await.map_err(|error| {
                    tracing::warn!(uid, %error, "AI-Router did not read the text");
                    refusal_of(&error)
                })?;
                Box::pin(futures::stream::once(std::future::ready(Ok(Bytes::from(sound)))))
            }
            Err(error) => {
                // The router's words, for the logs; the user is told the
                // reading failed, not where the engine is (SR-51).
                tracing::warn!(uid, %error, "AI-Router did not read the text");
                return Err(refusal_of(&error));
            }
        };

        // The head of the WAV is read before anything goes on: a sound that is not what the
        // screen plays is a failure now, with its status, and not a body that breaks.
        let mut head: Vec<u8> = Vec::new();
        let rate = loop {
            match wav::head(&head) {
                Ok(Some(found)) => break found.rate,
                Ok(None) => {}
                Err(reason) => {
                    tracing::warn!(uid, reason, "AI-Router's reading is not a WAV the screen plays");
                    return Err(SpeechError::Failed);
                }
            }
            if head.len() > wav::HEAD_MAX_BYTES {
                tracing::warn!(uid, "AI-Router's reading has no sound in its head");
                return Err(SpeechError::Failed);
            }
            match upstream.next().await {
                Some(Ok(piece)) => head.extend_from_slice(&piece),
                Some(Err(error)) => {
                    tracing::warn!(uid, %error, "AI-Router did not read the text");
                    return Err(refusal_of(&error));
                }
                None => {
                    tracing::warn!(uid, "AI-Router's reading ended before its sound began");
                    return Err(SpeechError::Failed);
                }
            }
        };

        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, SpeechError>>(PIECES_AHEAD);
        tokio::spawn(async move {
            let mut sent = head.len() as u64;
            // The head goes first, as it came; each piece after it goes at once, however AI-Router cut the sound
            // (a tail held for the next piece is a gap inside a word).
            if tx.send(Ok(Bytes::from(head))).await.is_err() {
                return;
            }
            let failed = loop {
                tokio::select! {
                    _ = tx.closed() => return,
                    next = upstream.next() => match next {
                        Some(Ok(piece)) => {
                            sent += piece.len() as u64;
                            if sent > ai_contract::engine::SPEECH_MAX_BYTES {
                                tracing::warn!(uid, "AI-Router's reading is past the limit for a reply");
                                break true;
                            }
                            if tx.send(Ok(piece)).await.is_err() {
                                return;
                            }
                        }
                        Some(Err(error)) => {
                            tracing::warn!(uid, %error, "AI-Router's reading broke off");
                            break true;
                        }
                        None => break false,
                    }
                }
            };
            // The user's turn is let go before the body ends: the screen asks for the next piece of the text the
            // moment the body of this one has ended, which is when `tx` is dropped, below.
            drop(turn);
            if failed {
                let _ = tx.send(Err(SpeechError::Failed)).await;
                return;
            }
            tracing::info!(uid, chars, rate, bytes = sent, took_ms = started.elapsed().as_millis() as u64, "a text was read aloud");
        });
        Ok(SpeechStream { content_type: "audio/wav", pieces: rx })
    }
}

/// How many pieces of a reading wait for the screen's connection before AI-Router is not read from.
const PIECES_AHEAD: usize = 8;

type Upstream = std::pin::Pin<Box<dyn futures::Stream<Item = Result<Bytes, ai_router_client::Error>> + Send>>;

/// A reading that is being handed on: its content type, and its sound in the order it is made.
/// The first piece holds the WAV's head, whose length fields may say `0xFFFFFFFF`.
pub struct SpeechStream {
    pub content_type: &'static str,
    pub pieces: tokio::sync::mpsc::Receiver<Result<Bytes, SpeechError>>,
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

    /// The pieces of a reading as they come, to their end (or the error that ended them).
    async fn pieces(mut stream: SpeechStream) -> Result<Vec<Vec<u8>>, SpeechError> {
        let mut pieces = Vec::new();
        while let Some(piece) = stream.pieces.recv().await {
            pieces.push(piece?.to_vec());
        }
        Ok(pieces)
    }

    /// A reading of `input` as one sound.
    async fn sound(speech: &Speech, app: &AppContext, uid: u32, input: &SpeechInput) -> Result<Vec<u8>, SpeechError> {
        Ok(pieces(speech.speak_stream(app, uid, input).await?).await?.concat())
    }

    #[tokio::test]
    async fn a_text_is_read_by_the_router_as_an_interactive_call_and_comes_back_as_one_sound() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        let sentence = "これは一つの文です。";
        let text = sentence.repeat(250); // 2,500 characters: the router cuts it, the app sends it whole
        let heard = sound(&speech, &app, 7, &input(&text, "jf_alpha")).await.unwrap();
        assert_eq!(router.calls("speech").len(), 1);
        // The fake's sound is 2,400 samples a character: all the text is in it.
        let seconds = wav::seconds(&heard).unwrap();
        assert!((seconds - 2500.0 * 2400.0 / 24_000.0).abs() < 1.0, "{seconds}");
        let last = router.last("speech").unwrap();
        assert_eq!(last.class.as_deref(), Some("interactive"));
        assert_eq!((last.body["voice"].as_str(), last.body["speed"].as_f64(), last.body["response_format"].as_str()), (Some("jf_alpha"), Some(1.0), Some("wav")));
        assert_eq!(last.body["input"].as_str(), Some(text.as_str()));
        assert!(last.body["model"].is_null(), "no row is named: the router reads it on an engine that has the voice");
    }

    /// A reading arrives in pieces, as AI-Router makes it: the head of the WAV first (its
    /// length fields say `0xFFFFFFFF`: it has no length yet), then the sound, cut anywhere;
    /// put together it is the sound of all the text.
    #[tokio::test]
    async fn a_reading_is_handed_on_in_the_pieces_it_is_made_in() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        let received = pieces(speech.speak_stream(&app, 7, &input(&"あ".repeat(100), "jf_alpha")).await.unwrap()).await.unwrap();
        assert!(received.len() >= 3, "{} pieces", received.len());
        assert_eq!(&received[0][..4], b"RIFF");
        assert_eq!(&received[0][4..8], &u32::MAX.to_le_bytes(), "no length yet");
        let whole = received.concat();
        assert_eq!(whole.len(), 44 + 100 * 2_400 * 2, "all the sound of the text, and no more");
        assert_eq!(router.last("speech").unwrap().body["stream"], true);
        assert_eq!(router.calls("speech").len(), 1);
    }

    /// A router that streams no reading for this engine (`502`) is asked once more, for the
    /// whole sound, and it is handed on as one piece: the reading that worked before still does.
    #[tokio::test]
    async fn an_engine_with_no_stream_is_read_whole_once() {
        let (app, router) = app_with_router().await;
        router.set(Behavior { speech_no_stream: true, ..Default::default() });
        let speech = Speech::default();
        let received = pieces(speech.speak_stream(&app, 7, &input("あいう", "jf_alpha")).await.unwrap()).await.unwrap();
        assert_eq!(received.len(), 1);
        assert_eq!(wav::head(&received[0]).unwrap().map(|head| head.rate), Some(24_000));
        let calls = router.calls("speech");
        assert_eq!(calls.len(), 2, "the stream, then the whole");
        assert_eq!((calls[0].body["stream"].as_bool(), calls[1].body["stream"].as_bool()), (Some(true), None));
    }

    /// What is not a WAV the screen plays is refused before a byte goes on, and a reading that
    /// breaks off after some sound ends the body in an error.
    #[tokio::test]
    async fn a_sound_that_is_not_a_wav_is_refused_and_one_that_breaks_off_ends_in_an_error() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        router.set(Behavior { speech_not_wav: true, ..Default::default() });
        assert_eq!(speech.speak_stream(&app, 7, &input("あ", "jf_alpha")).await.err(), Some(SpeechError::Failed));
        router.set(Behavior { speech_breaks: true, ..Default::default() });
        let stream = speech.speak_stream(&app, 7, &input(&"あ".repeat(50), "jf_alpha")).await.unwrap();
        assert_eq!(pieces(stream).await.err(), Some(SpeechError::Failed));
        // Either way the user may ask again.
        router.set(Default::default());
        assert!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await.is_ok());
    }

    /// The user's one request at a time lasts while AI-Router's sound is made, and is let go
    /// before the body ends, so the next piece of the text, which the screen asks for the moment
    /// the body of this one has ended, is not refused; and every piece of the sound is handed on
    /// at once, the last of them included.
    #[tokio::test]
    async fn the_user_is_let_go_before_the_body_ends_and_each_piece_goes_at_once() {
        let (app, _router) = app_with_router().await;
        let speech = Speech::default();
        let mut held = speech.speak_stream(&app, 7, &input(&"あ".repeat(100), "jf_alpha")).await.unwrap();
        // The first piece is here while the sound is still being made: the user is held.
        let first = held.pieces.recv().await.unwrap().unwrap();
        assert_eq!(&first[..4], b"RIFF");
        assert_eq!(speech.speak_stream(&app, 7, &input("い", "jf_alpha")).await.err(), Some(SpeechError::Busy), "while it is made");
        // The body ends: and at that moment the user is let go.
        let mut received = first.len();
        while let Some(piece) = held.pieces.recv().await {
            received += piece.unwrap().len();
        }
        assert_eq!(received, 44 + 100 * 2_400 * 2);
        let next = speech.speak_stream(&app, 7, &input("い", "jf_alpha")).await.expect("not refused the moment the body has ended");
        assert!(pieces(next).await.is_ok());
    }

    #[tokio::test]
    async fn what_is_not_taken_never_reaches_the_router() {
        let (app, router) = app_with_router().await;
        let speech = Speech::default();
        assert!(matches!(sound(&speech, &app, 7, &input("", "jf_alpha")).await, Err(SpeechError::Invalid(_))));
        assert!(matches!(sound(&speech, &app, 7, &input(&"あ".repeat(TEXT_MAX_CHARS + 1), "jf_alpha")).await, Err(SpeechError::Invalid(_))));
        let fast = SpeechInput { speed: 2.5, ..input("あ", "jf_alpha") };
        assert!(matches!(sound(&speech, &app, 7, &fast).await, Err(SpeechError::Invalid(_))));
        assert_eq!(sound(&speech, &app, 7, &input("あ", "nobody")).await, Err(SpeechError::UnknownVoice));
        assert!(router.calls("speech").is_empty());
    }

    #[tokio::test]
    async fn a_user_has_one_request_at_a_time() {
        let (app, _router) = app_with_router().await;
        let speech = Speech::default();
        let turn = speech.turns.lock().entry(7).or_insert_with(|| Arc::new(Semaphore::new(1))).clone();
        let held = turn.try_acquire_owned().unwrap();
        assert_eq!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Busy));
        assert!(sound(&speech, &app, 8, &input("あ", "jf_alpha")).await.is_ok(), "another user is not held up");
        drop(held);
        assert!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await.is_ok());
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
            assert_eq!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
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
        assert_eq!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Failed));
        // A router that is busy is told as the GPU being busy, and one that does not let the app is not there.
        router.set(Behavior { refuse_calls: Some((429, "too_many_running")), ..Default::default() });
        assert_eq!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::GroupBusy));
        router.set(Behavior { refuse_calls: Some((403, "model_not_allowed")), ..Default::default() });
        assert_eq!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
        // The turn is let go: the user may ask again.
        router.set(Default::default());
        assert!(sound(&speech, &app, 7, &input("あ", "jf_alpha")).await.is_ok());
    }

    /// With no router set the reading is not there.
    #[tokio::test]
    async fn without_a_router_there_is_no_reading() {
        let state = crate::api::test_support::test_state();
        state.app.liveness.set_router(crate::services::ai_router::RouterState::unconfigured(""));
        let speech = Speech::default();
        assert!(!speech.engine(&state.app).available);
        assert_eq!(sound(&speech, &state.app, 7, &input("あ", "jf_alpha")).await, Err(SpeechError::Unavailable));
    }
}

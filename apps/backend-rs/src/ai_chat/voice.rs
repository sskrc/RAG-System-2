//! Voice input: a few seconds of speech from the composer's microphone,
//! turned into words for the box (chat-media-input-2026-10-24.md, G1).
//!
//! Unlike an upload (`uploads.rs`), nothing is staged and nothing waits to be
//! polled: the recording comes in the request, is cut to a 16 kHz mono FLAC
//! by ffmpeg (the only thing here that reads the browser's container), goes
//! to the whisper service, and the words come back in the reply. The audio is
//! never kept: the scratch file is removed however the request ends.
//!
//! The group's priority follows the chat's (`InteractiveLease::for_tool`, held
//! under a holder named for the user), and whisper's model is used through
//! the arbiter's table (`gpu_group::use_endpoint`): a model another call is
//! using is waited for, never unloaded, and whisper is not unloaded while a
//! recording is in it. With no sizes known (ai-router-2026-11-01.md section
//! 3, rule 4) the idle chat model goes when whisper is loaded, which the old
//! rule of leaving both resident did not do: it saved the next answer 7 to 30
//! seconds on dev (voice-input-whisper-group-2026-10-24.md). Groups whose
//! sizes the router measures (a later step) take both again.

use super::*;
use crate::common::arbiter::media::MediaJobClass;
use crate::common::transcription::{extract_audio_for_transcription, TranscriptionResult};

/// The longest recording taken, in seconds.
pub(super) const MAX_VOICE_SECONDS: f64 = 60.0;
/// What ffmpeg is asked for: a little past the limit, so a recording over it
/// is seen to be over.
const EXTRACT_SECONDS: f64 = MAX_VOICE_SECONDS + 2.0;
/// The most bytes of a recording read (a minute of Opus or AAC is a fraction
/// of this).
pub(crate) const MAX_VOICE_BYTES: usize = 5 * 1024 * 1024;
/// How long a recording waits for the group when the index holds it.
const GROUP_WAIT: Duration = Duration::from_secs(20);
/// How long the whisper service may take for a minute of speech.
const WHISPER_TIMEOUT: Duration = Duration::from_secs(90);

/// The users with a recording being transcribed: one each.
#[derive(Default)]
pub(super) struct VoiceInputs {
    running: crate::common::keyed_locks::KeyedLocks<u32>,
}

/// What the box gets.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct VoiceTranscript {
    pub text: String,
    /// The language whisper heard, as it names it (`ja`, `en`); empty when it did not say.
    pub language: String,
}

/// Why a recording was not turned into words.
#[derive(Debug)]
pub(crate) enum VoiceRefusal {
    /// Voice input is off, or no whisper row is in the endpoint table.
    Unavailable(String),
    BadRequest(String),
    TooLarge(String),
    /// Longer than [`MAX_VOICE_SECONDS`].
    TooLong(String),
    /// This user's last recording is still being transcribed.
    Busy(String),
    /// The group is held by the index for longer than the wait.
    GroupBusy(String),
    /// The whisper service did not answer.
    Failed(String),
}

/// The whisper rows a recording may go to, while voice input is on.
fn whisper_rows(state: &ChatContext) -> Vec<crate::common::config::AiEndpoint> {
    let app = state.settings.current();
    if !app.whisper_transcription_enabled {
        return Vec::new();
    }
    crate::common::config::endpoints_for_service(&app.ai_endpoints, "whisper")
}

/// Whether the composer shows its microphone: voice input is on and a
/// whisper row answers (ai-feature-availability-2026-10-27.md).
pub(super) fn voice_input_available(state: &ChatContext) -> bool {
    state.liveness.serves(&whisper_rows(state))
}

/// The words of one recording of `uid`.
pub(crate) async fn transcribe_voice(state: &ChatContext, uid: u32, recording: Vec<u8>) -> Result<VoiceTranscript, VoiceRefusal> {
    if recording.is_empty() {
        return Err(VoiceRefusal::BadRequest("the recording is empty".to_string()));
    }
    if recording.len() > MAX_VOICE_BYTES {
        return Err(VoiceRefusal::TooLarge(format!("a recording is at most {MAX_VOICE_BYTES} bytes")));
    }
    let rows = whisper_rows(state);
    if rows.is_empty() {
        return Err(VoiceRefusal::Unavailable("voice input is not available".to_string()));
    }
    let Some(_one_at_a_time) = state.chat.voice_inputs.running.try_lock(uid) else {
        return Err(VoiceRefusal::Busy("the last recording is still being transcribed".to_string()));
    };

    // The browser's container (webm, ogg, mp4) is read by ffmpeg only, and
    // what whisper gets is the FLAC it makes. Both files go with this scope.
    let id = Uuid::new_v4().simple().to_string();
    let raw = crate::common::scratch::ScratchPath::new(std::env::temp_dir().join(format!("rag-voice-{id}.in")));
    let flac = crate::common::scratch::ScratchPath::new(std::env::temp_dir().join(format!("rag-voice-{id}.flac")));
    // The user's voice, in a directory every account of the machine may
    // list: for its owner alone, and never over a file or a link already
    // there.
    let written = async {
        use tokio::io::AsyncWriteExt;
        let mut file = tokio::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(raw.path()).await?;
        file.write_all(&recording).await?;
        file.flush().await
    };
    written.await.map_err(|error| VoiceRefusal::Failed(error.to_string()))?;
    drop(recording);
    extract_audio_for_transcription(raw.path(), flac.path(), Some((0.0, EXTRACT_SECONDS)), MediaJobClass::ConvertMedia)
        .await
        .map_err(|_| VoiceRefusal::BadRequest("the recording could not be read as audio".to_string()))?;
    drop(raw);
    // A browser's recording has no length in its header, so the length is
    // the FLAC's: more than the limit means the recording was.
    let seconds = crate::common::media_probe::probe_media(flac.path()).await.and_then(|probe| probe.duration).unwrap_or(0.0);
    if seconds > MAX_VOICE_SECONDS + 0.5 {
        return Err(VoiceRefusal::TooLong(format!("a recording is at most {MAX_VOICE_SECONDS} seconds")));
    }
    let audio = tokio::fs::read(flac.path()).await.map_err(|error| VoiceRefusal::Failed(error.to_string()))?;
    drop(flac);

    // The row, picked now as every use picks among rows: one found down
    // goes last, and recordings that come together go to the rows of
    // different groups (ai-row-parallelism-2026-10-27.md). Its use is held
    // for the request, so the next recording counts it.
    let Some((whisper, _row_use)) = state.row_choice.pick(&state.liveness, &rows) else {
        return Err(VoiceRefusal::Unavailable("voice input is not available".to_string()));
    };
    // Priority over the index on the group, under this user's name; held for
    // the request. Whisper's model is used through the arbiter's table: what
    // another is using is waited for, and what is idle makes room.
    let holder = format!("voice-input-{uid}");
    let Some(_turn) = crate::common::arbiter::gpu::InteractiveLease::for_tool(&whisper.group, &holder, GROUP_WAIT, || {}).await else {
        return Err(VoiceRefusal::GroupBusy("the GPU is busy with the index; try again in a moment".to_string()));
    };
    let Ok(_model) = crate::common::gpu_group::use_endpoint(whisper, crate::common::arbiter::gpu::LeaseClass::Interactive, GROUP_WAIT).await else {
        return Err(VoiceRefusal::GroupBusy("the GPU is busy with another model; try again in a moment".to_string()));
    };
    let started = Instant::now();
    let result: Result<TranscriptionResult, String> =
        crate::common::ai_service_client::AiService::for_row(state.clients.ai.clone(), whisper)
            .transcribe_bytes(audio, "voice.flac", WHISPER_TIMEOUT)
            .await;
    tracing::info!(uid, audio_seconds = seconds, elapsed_ms = started.elapsed().as_millis() as u64, ok = result.is_ok(), "voice input transcribed");
    let result = result.map_err(|error| VoiceRefusal::Failed(format!("whisper service failed: {error}")))?;
    Ok(VoiceTranscript { text: result.text.trim().to_string(), language: result.language })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::post;

    /// A recording of `seconds` of a tone, in a webm with no length in its
    /// header (as a browser makes it: the stream is not seekable).
    fn webm(seconds: f64) -> Vec<u8> {
        let output = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg(format!("sine=frequency=440:duration={seconds}"))
            .args(["-c:a", "libopus", "-f", "webm", "-"])
            .output()
            .unwrap();
        assert!(output.status.success());
        output.stdout
    }

    /// A whisper service that answers with a fixed text, and counts what it
    /// was sent.
    async fn whisper(sent: Arc<parking_lot::Mutex<Vec<usize>>>) -> String {
        let app = axum::Router::new().route(
            "/api/ai/transcribe",
            post(move |mut form: axum::extract::Multipart| {
                let sent = sent.clone();
                async move {
                    while let Some(field) = form.next_field().await.unwrap() {
                        if field.name() == Some("file") {
                            let length = field.bytes().await.unwrap().len();
                            sent.lock().push(length);
                        }
                    }
                    axum::Json(serde_json::json!({ "text": " こんにちは ", "language": "ja", "chunks": [] }))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }

    fn chat_with_whisper(url: &str) -> ChatContext {
        let state = crate::api::test_support::test_chat();
        state
            .app.settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints(&format!(
                    r#"[{{"service":"whisper","url":"{url}","group":"voice-test-{}"}}]"#,
                    Uuid::new_v4().simple()
                ))),
                whisper_transcription_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        state
    }

    /// ai-row-parallelism-2026-10-27.md: a recording goes to a whisper row
    /// picked as every use picks: a row found down is passed over, and so is
    /// the row whose group another recording is using.
    #[tokio::test]
    async fn a_recording_goes_to_a_whisper_that_answers_and_is_not_busy() {
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (to_a, to_b) = (Arc::new(parking_lot::Mutex::new(Vec::new())), Arc::new(parking_lot::Mutex::new(Vec::new())));
        let (a, b) = (whisper(to_a.clone()).await, whisper(to_b.clone()).await);
        let state = crate::api::test_support::test_chat();
        let run = Uuid::new_v4().simple().to_string();
        state
            .app.settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints(&format!(
                    r#"[{{"service":"whisper","url":"{a}","group":"voice-a-{run}"}},{{"service":"whisper","url":"{b}","group":"voice-b-{run}"}}]"#
                ))),
                whisper_transcription_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let rows = whisper_rows(&state);

        state.liveness.found("whisper", &a, crate::services::liveness::Reach::Down);
        transcribe_voice(&state, 1000, webm(1.0)).await.unwrap();
        assert_eq!((to_a.lock().len(), to_b.lock().len()), (0, 1), "the row found down is passed over");

        state.liveness.found("whisper", &a, crate::services::liveness::Reach::Up);
        transcribe_voice(&state, 1000, webm(1.0)).await.unwrap();
        assert_eq!((to_a.lock().len(), to_b.lock().len()), (1, 1), "both idle: the table's first");

        let busy = state.row_choice.use_row(&rows[0]);
        transcribe_voice(&state, 1001, webm(1.0)).await.unwrap();
        assert_eq!((to_a.lock().len(), to_b.lock().len()), (1, 2), "the busy group's row is passed over");
        drop(busy);
    }

    /// The tests that make recordings, one after the other: one counts
    /// the scratch files the others would be making.
    static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn a_short_recording_comes_back_as_words_and_is_not_kept() {
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let sent = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let state = chat_with_whisper(&whisper(sent.clone()).await);
        let words = transcribe_voice(&state, 1000, webm(2.0)).await.unwrap();
        assert_eq!((words.text.as_str(), words.language.as_str()), ("こんにちは", "ja"));
        assert_eq!(sent.lock().len(), 1);
        // Refused or answered, no audio is left behind (the other tests of
        // this module write none: they are refused before a file is made).
        assert!(transcribe_voice(&state, 1000, webm(65.0)).await.is_err());
        assert!(transcribe_voice(&state, 1000, b"not a recording at all".to_vec()).await.is_err());
        assert_eq!(scratch_files(), 0, "no audio is left behind");
    }

    fn scratch_files() -> usize {
        std::fs::read_dir(std::env::temp_dir())
            .unwrap()
            .filter(|entry| entry.as_ref().is_ok_and(|entry| entry.file_name().to_string_lossy().starts_with("rag-voice-")))
            .count()
    }

    /// Past the limit in bytes or in seconds nothing goes to whisper; not
    /// audio is refused; so is a second recording of the same user while one
    /// runs.
    #[tokio::test]
    async fn a_recording_over_the_limits_or_not_audio_is_refused() {
        // Its files are the first test's to count: one at a time.
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let sent = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let state = chat_with_whisper(&whisper(sent.clone()).await);
        assert!(matches!(transcribe_voice(&state, 1000, Vec::new()).await, Err(VoiceRefusal::BadRequest(_))));
        assert!(matches!(
            transcribe_voice(&state, 1000, vec![0; MAX_VOICE_BYTES + 1]).await,
            Err(VoiceRefusal::TooLarge(_))
        ));
        assert!(matches!(
            transcribe_voice(&state, 1000, b"not a recording at all".to_vec()).await,
            Err(VoiceRefusal::BadRequest(_))
        ));
        assert!(matches!(transcribe_voice(&state, 1000, webm(65.0)).await, Err(VoiceRefusal::TooLong(_))));
        assert!(sent.lock().is_empty(), "whisper was asked about none of them");

        let held = state.chat.voice_inputs.running.try_lock(1000).unwrap();
        assert!(matches!(transcribe_voice(&state, 1000, webm(1.0)).await, Err(VoiceRefusal::Busy(_))));
        assert!(transcribe_voice(&state, 1001, webm(1.0)).await.is_ok(), "another user is not held up");
        drop(held);
    }

    #[tokio::test]
    async fn without_a_whisper_row_or_with_voice_off_there_is_no_voice_input() {
        let state = crate::api::test_support::test_chat();
        state
            .app.settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints("[]")),
                ..Default::default()
            })
            .unwrap();
        assert!(!voice_input_available(&state));
        assert!(matches!(transcribe_voice(&state, 1000, vec![1; 10]).await, Err(VoiceRefusal::Unavailable(_))));
        let state = chat_with_whisper("http://127.0.0.1:9");
        assert!(voice_input_available(&state), "not asked yet counts as there");
        state.liveness.found("whisper", "http://127.0.0.1:9", crate::services::liveness::Reach::Down);
        assert!(!voice_input_available(&state), "a whisper found down hides the microphone");
        state.liveness.found("whisper", "http://127.0.0.1:9", crate::services::liveness::Reach::Up);
        assert!(voice_input_available(&state));
        state
            .app.settings
            .save(&crate::common::settings::SettingsLayer { whisper_transcription_enabled: Some(false), ..Default::default() })
            .unwrap();
        assert!(!voice_input_available(&state));
    }
}

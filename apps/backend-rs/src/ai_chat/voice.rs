//! Voice input: a few seconds of speech from the composer's microphone,
//! turned into words for the box (chat-media-input-2026-10-24.md, G1).
//!
//! Unlike an upload (`uploads.rs`), nothing is staged and nothing waits to be
//! polled: the recording comes in the request, is cut to a 16 kHz mono WAV
//! by ffmpeg (the only thing here that reads the browser's container), goes
//! to AI-Router's transcription (class `interactive`: the router puts it
//! before the index and loads whisper's model when it must), and the words
//! come back as AI-Router hears them (`transcribe_stream`: a window at a time
//! for a recording of 15 seconds or more, all at once for a shorter one). The
//! audio is never kept: the scratch file is removed however the request ends.

use super::*;
use crate::common::arbiter::media::MediaJobClass;
use crate::common::transcription::extract_audio_wav_for_transcription;
use ai_router_client::services::Upload;
use ai_router_client::CallOptions;

/// The longest recording taken, in seconds.
pub(super) const MAX_VOICE_SECONDS: f64 = 60.0;
/// What ffmpeg is asked for: a little past the limit, so a recording over it
/// is seen to be over.
const EXTRACT_SECONDS: f64 = MAX_VOICE_SECONDS + 2.0;
/// The most bytes of a recording read (a minute of Opus or AAC is a fraction
/// of this).
pub(crate) const MAX_VOICE_BYTES: usize = 5 * 1024 * 1024;

/// The users with a recording being transcribed: one each.
#[derive(Default)]
pub(super) struct VoiceInputs {
    running: crate::common::keyed_locks::KeyedLocks<u32>,
}

pub use ai_host_contract::chat_api::VoiceTranscript;

/// Why a recording was not turned into words.
#[derive(Debug)]
pub(crate) enum VoiceRefusal {
    /// Voice input is off, or AI-Router has no transcription to give.
    Unavailable(String),
    BadRequest(String),
    TooLarge(String),
    /// Longer than [`MAX_VOICE_SECONDS`].
    TooLong(String),
    /// This user's last recording is still being transcribed.
    Busy(String),
    /// AI-Router has no room for it just now (its queue or its model).
    RouterBusy(String),
    /// AI-Router did not transcribe it.
    Failed(String),
}

/// Whether the composer shows its microphone: voice input is on and AI-Router
/// can transcribe (ai-feature-availability-2026-10-27.md).
pub(super) fn voice_input_available(state: &ServerChat) -> bool {
    state.settings.current().whisper_transcription_enabled && state.liveness.router().serves(ai_contract::ai_services::ServiceKind::Whisper)
}

/// What a recording says as it is heard: words as they come (`Delta`: a window of a long recording, or
/// all of a short one at once), then the whole (`Done`).
#[derive(Debug)]
pub(crate) enum VoiceEvent {
    Delta(String),
    Done(VoiceTranscript),
}

/// The words of a recording, in the order they are heard. A broken off transcription ends in an `Err`
/// (what the user is told, never AI-Router's address).
pub(crate) type VoiceEvents = tokio::sync::mpsc::Receiver<Result<VoiceEvent, String>>;

/// The words of one recording of `uid`, handed on as AI-Router hears them
/// (`transcribe_stream`, ai-chat-move-back-c10 `audio-streaming-ui-2026-11-20.md`).
///
/// The recording is cut by ffmpeg to a 16 kHz mono PCM WAV (the one sound AI-Router hears window by
/// window: a recording of 15 seconds or more has its words come as they are heard, a shorter one has them
/// at once, in one `Delta`), and everything that may be refused is, as a status, before the first event:
/// the limits, the router's refusal (its first event is pulled here). The user's one recording at a time
/// lasts until the words end.
pub(crate) async fn transcribe_stream(state: &ServerChat, uid: u32, recording: Vec<u8>) -> Result<VoiceEvents, VoiceRefusal> {
    use futures::StreamExt;
    if recording.is_empty() {
        return Err(VoiceRefusal::BadRequest("the recording is empty".to_string()));
    }
    if recording.len() > MAX_VOICE_BYTES {
        return Err(VoiceRefusal::TooLarge(format!("a recording is at most {MAX_VOICE_BYTES} bytes")));
    }
    if !voice_input_available(state) {
        return Err(VoiceRefusal::Unavailable("voice input is not available".to_string()));
    }
    let Some(one_at_a_time) = state.chat.voice_inputs.running.try_lock(uid) else {
        return Err(VoiceRefusal::Busy("the last recording is still being transcribed".to_string()));
    };

    // The browser's container (webm, ogg, mp4) is read by ffmpeg only, and
    // what whisper gets is the WAV it makes. Both files go with this scope.
    let id = Uuid::new_v4().simple().to_string();
    let raw = crate::common::scratch::ScratchPath::new(std::env::temp_dir().join(format!("rag-voice-{id}.in")));
    let wav = crate::common::scratch::ScratchPath::new(std::env::temp_dir().join(format!("rag-voice-{id}.wav")));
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
    extract_audio_wav_for_transcription(raw.path(), wav.path(), Some((0.0, EXTRACT_SECONDS)), MediaJobClass::ConvertMedia)
        .await
        .map_err(|_| VoiceRefusal::BadRequest("the recording could not be read as audio".to_string()))?;
    drop(raw);
    // A browser's recording has no length in its header, so the length is
    // the WAV's: more than the limit means the recording was.
    let seconds = crate::common::media_probe::probe_media(wav.path()).await.and_then(|probe| probe.duration).unwrap_or(0.0);
    if seconds > MAX_VOICE_SECONDS + 0.5 {
        return Err(VoiceRefusal::TooLong(format!("a recording is at most {MAX_VOICE_SECONDS} seconds")));
    }
    let audio = tokio::fs::read(wav.path()).await.map_err(|error| VoiceRefusal::Failed(error.to_string()))?;
    drop(wav);

    // The router puts it before the index (`interactive`), the call naming this user
    // (`X-AI-End-User`), and whisper's model is its to load.
    let router = super::router_user::router_line(state, uid).map_err(VoiceRefusal::Failed)?;
    let started = Instant::now();
    let mut heard = router.transcribe_stream(Upload::bytes("voice.wav", audio), None, &CallOptions::class(ai_router_client::LeaseClass::Interactive));
    let trouble = |error: &ai_router_client::Error| {
        if error.is_temporary() || matches!(error.code(), Some("busy" | "model_busy" | "rows_busy" | "model_down")) {
            VoiceRefusal::RouterBusy(super::router_user::router_trouble(error))
        } else {
            VoiceRefusal::Failed(super::router_user::router_trouble(error))
        }
    };
    // What the router refuses before it hears anything is the first event.
    let first = match heard.next().await {
        Some(Ok(event)) => event,
        Some(Err(error)) => {
            tracing::info!(uid, audio_seconds = seconds, elapsed_ms = started.elapsed().as_millis() as u64, ok = false, "voice input transcribed");
            return Err(trouble(&error));
        }
        None => return Err(VoiceRefusal::Failed("AI-Router did not transcribe the recording".to_string())),
    };
    let (tx, rx) = tokio::sync::mpsc::channel(16);
    tokio::spawn(async move {
        // The user's one recording at a time lasts as long as the words come.
        let _one_at_a_time = one_at_a_time;
        let mut next = Some(Ok(first));
        let mut ok = false;
        while let Some(event) = next.take() {
            let event = match event {
                Ok(ai_router_client::services::TranscriptEvent::Delta(text)) => Ok(VoiceEvent::Delta(text)),
                Ok(ai_router_client::services::TranscriptEvent::Done(done)) => {
                    ok = true;
                    Ok(VoiceEvent::Done(VoiceTranscript { text: done.text.trim().to_string(), language: done.language.unwrap_or_default() }))
                }
                Err(error) => Err(super::router_user::router_trouble(&error)),
            };
            let over = ok || event.is_err();
            if tx.send(event).await.is_err() {
                break;
            }
            if over {
                break;
            }
            tokio::select! {
                _ = tx.closed() => break,
                more = heard.next() => next = more,
            }
        }
        tracing::info!(uid, audio_seconds = seconds, elapsed_ms = started.elapsed().as_millis() as u64, ok, "voice input transcribed");
    });
    Ok(rx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::fake_router::{capabilities, FakeRouter, TOKEN};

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

    /// The chat over a router that has `rows` (kind, id), the router set in
    /// the settings and answered the last round.
    fn chat_with_router(fake: &FakeRouter, rows: &[(&str, &str, Option<&str>)]) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        state
            .app
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_router_url: Some(fake.url.clone()),
                ai_router_token: Some(TOKEN.to_string()),
                whisper_transcription_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(capabilities(rows)).unwrap();
        state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
        state
    }

    /// The words of a recording: what came as it was heard, and the whole. What the router said of a
    /// transcription that broke off is a `Failed`.
    async fn heard(state: &ServerChat, uid: u32, recording: Vec<u8>) -> Result<(Vec<String>, VoiceTranscript), VoiceRefusal> {
        let mut events = transcribe_stream(state, uid, recording).await?;
        let mut deltas = Vec::new();
        while let Some(event) = events.recv().await {
            match event.map_err(VoiceRefusal::Failed)? {
                VoiceEvent::Delta(text) => deltas.push(text),
                VoiceEvent::Done(done) => return Ok((deltas, done)),
            }
        }
        Err(VoiceRefusal::Failed("the words ended before they were whole".to_string()))
    }

    async fn transcribe_voice(state: &ServerChat, uid: u32, recording: Vec<u8>) -> Result<VoiceTranscript, VoiceRefusal> {
        Ok(heard(state, uid, recording).await?.1)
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
        let fake = FakeRouter::start().await;
        fake.script.lock().transcript = "こんにちは".to_string();
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
        let words = transcribe_voice(&state, 1000, webm(2.0)).await.unwrap();
        assert_eq!((words.text.as_str(), words.language.as_str()), ("こんにちは", "en"));
        let asked = fake.asked("transcribe");
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].class.as_deref(), Some("interactive"), "before the index");
        assert_eq!(asked[0].end_user.as_deref(), Some("rag-user-1000"), "named as the user it is for, under the app's token");
        // Refused or answered, no audio is left behind (the other tests of
        // this module write none: they are refused before a file is made).
        assert!(transcribe_voice(&state, 1000, webm(65.0)).await.is_err());
        assert!(transcribe_voice(&state, 1000, b"not a recording at all".to_vec()).await.is_err());
        assert_eq!(scratch_files(), 0, "no audio is left behind");
    }

    /// The recording is sent to the router as a 16 kHz mono PCM WAV (the sound it hears window by window),
    /// and the words are handed on as they come: each window as a `Delta`, then the whole. The user's one
    /// recording at a time lasts until the last of them.
    #[tokio::test]
    async fn the_words_are_handed_on_as_they_are_heard() {
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let fake = FakeRouter::start().await;
        fake.script.lock().transcript_windows = vec!["こんにちは".to_string(), "世界".to_string()];
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
        let (deltas, whole) = heard(&state, 1000, webm(2.0)).await.unwrap();
        assert_eq!(deltas, ["こんにちは", "世界"]);
        assert_eq!(whole.text, "こんにちは世界");
        let asked = fake.asked("transcribe");
        assert_eq!((asked.len(), asked[0].class.as_deref()), (1, Some("interactive")));
        assert_eq!(fake.script.lock().heard_wav, Some(true), "a PCM WAV, which the router hears window by window");
        assert_eq!(fake.script.lock().streamed, Some(true), "and asked for as a stream");
        // A transcription that breaks off is told in words, after the words that came.
        fake.script.lock().break_off = true;
        let mut events = transcribe_stream(&state, 1000, webm(2.0)).await.unwrap();
        assert!(matches!(events.recv().await, Some(Ok(VoiceEvent::Delta(_)))));
        let mut last = None;
        while let Some(event) = events.recv().await {
            last = Some(event);
        }
        assert!(matches!(last, Some(Err(_))), "{last:?}");
        // And the user may record again.
        fake.script.lock().break_off = false;
        assert!(transcribe_voice(&state, 1000, webm(1.0)).await.is_ok());
        assert_eq!(scratch_files(), 0, "no audio is left behind");
    }

    /// One user's recording is asked in that user's name and no other's: two users, one after
    /// the other and at once, each under their own (the app's token is the only token there is:
    /// the stand-in takes no other), and a name AI-Router would not read is never sent.
    #[tokio::test]
    async fn each_recording_is_asked_in_the_name_of_its_own_user() {
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let fake = FakeRouter::start().await;
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
        transcribe_voice(&state, 1000, webm(1.0)).await.unwrap();
        transcribe_voice(&state, 1001, webm(1.0)).await.unwrap();
        let (a, b) = tokio::join!(transcribe_voice(&state, 7, webm(1.0)), transcribe_voice(&state, 4_294_967_295, webm(1.0)));
        a.unwrap();
        b.unwrap();
        let mut names: Vec<Option<String>> = fake.asked("transcribe").into_iter().map(|asked| asked.end_user).collect();
        assert_eq!(&names[..2], [Some("rag-user-1000".to_string()), Some("rag-user-1001".to_string())], "in order, each its own");
        names.drain(..2);
        names.sort();
        assert_eq!(names, [Some("rag-user-4294967295".to_string()), Some("rag-user-7".to_string())], "at once, none takes the other's");
    }

    /// A token AI-Router does not take is told in words (never the token, or the router's
    /// address), and nothing is transcribed.
    #[tokio::test]
    async fn a_token_the_router_refuses_is_told_in_words_without_the_token() {
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let fake = FakeRouter::start().await;
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
        state
            .app
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_router_url: Some(fake.url.clone()),
                ai_router_token: Some("air_not_the_token".to_string()),
                whisper_transcription_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        match transcribe_voice(&state, 1000, webm(1.0)).await {
            Err(VoiceRefusal::Failed(words)) => assert!(words.contains("トークンを受け付けません") && !words.contains("air_not_the_token") && !words.contains(&fake.url), "{words}"),
            other => panic!("{:?}", other.map(|words| words.text)),
        }
    }

    fn scratch_files() -> usize {
        std::fs::read_dir(std::env::temp_dir())
            .unwrap()
            .filter(|entry| entry.as_ref().is_ok_and(|entry| entry.file_name().to_string_lossy().starts_with("rag-voice-")))
            .count()
    }

    /// Past the limit in bytes or in seconds nothing goes to the router; not
    /// audio is refused; so is a second recording of the same user while one
    /// runs; a router with no room is told as busy.
    #[tokio::test]
    async fn a_recording_over_the_limits_or_not_audio_is_refused() {
        // Its files are the first test's to count: one at a time.
        let _alone = SERIAL.lock().await;
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let fake = FakeRouter::start().await;
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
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
        assert!(fake.asked("transcribe").is_empty(), "the router was asked about none of them");

        let held = state.chat.voice_inputs.running.try_lock(1000).unwrap();
        assert!(matches!(transcribe_voice(&state, 1000, webm(1.0)).await, Err(VoiceRefusal::Busy(_))));
        assert!(transcribe_voice(&state, 1001, webm(1.0)).await.is_ok(), "another user is not held up");
        drop(held);

        fake.script.lock().fail_with = Some(429);
        assert!(matches!(transcribe_voice(&state, 1002, webm(1.0)).await, Err(VoiceRefusal::RouterBusy(_))));
        // The router's limits are the app token's, shared by every user of this server: said so.
        for code in ["too_many_running", "rate_limited", "queue_full"] {
            fake.script.lock().fail_code = Some(code.to_string());
            match transcribe_voice(&state, 1002, webm(1.0)).await {
                Err(VoiceRefusal::RouterBusy(words)) => assert!(words.contains(code) && words.contains("上限") && words.contains("しばらく"), "{words}"),
                other => panic!("{code}: {:?}", other.map(|words| words.text)),
            }
        }
    }

    #[tokio::test]
    async fn without_a_whisper_or_with_voice_off_there_is_no_voice_input() {
        let fake = FakeRouter::start().await;
        let state = chat_with_router(&fake, &[("llm", "gemma", Some("gemma4:e4b"))]);
        assert!(!voice_input_available(&state), "the router has no transcription");
        assert!(matches!(transcribe_voice(&state, 1000, vec![1; 10]).await, Err(VoiceRefusal::Unavailable(_))));
        let state = chat_with_router(&fake, &[("whisper", "whisper", None)]);
        assert!(voice_input_available(&state));
        state.liveness.set_router(crate::services::ai_router::RouterState::unconfigured(""));
        assert!(!voice_input_available(&state), "with the router away there is no microphone");
        state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, serde_json::from_value(capabilities(&[("whisper", "whisper", None)])).unwrap()));
        state
            .app
            .settings
            .save(&crate::common::settings::SettingsLayer { whisper_transcription_enabled: Some(false), ..Default::default() })
            .unwrap();
        assert!(!voice_input_available(&state));
    }
}

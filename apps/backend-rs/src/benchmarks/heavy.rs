//! The benchmarks of the rows of the heavy AI services' protocols
//! (docs/ai-service-protocols.md): speech, separation, image and music
//! generation (chat-features-2026-10-22.md X). The row's switch decides
//! whether one is measured (`ai_backends::benchmarks`: speech and separation
//! are by default, the two generators only when the admin says), and each is
//! measured by one small request of its protocol:
//!
//! - speech: one sentence; the figure is how many times faster than the
//!   sound it is made;
//! - separation: 30 seconds of sound made here; the figure is the same;
//! - an image: one of 512 × 512; a piece of music: a verse (10 seconds of
//!   one that makes a length), without a score; the time.
//!
//! Music is measured on either of its protocols, a `music-gen` engine or
//! YuE2-Turbo, through the one `MusicEngine`.

use super::{result_with_metric, BenchmarkResult, StartupBenchmarkItem};
use crate::common::ai_service_client::music::{MusicAskWire, MusicEngine, MusicLength, MusicPlan};
use crate::common::ai_service_client::{AiService, ImageRequest, SeparationOptions};
use crate::common::ai_services::{self, Family};
use crate::common::config::AiEndpoint;
use crate::common::settings::Settings;
use crate::services::context::AppContext;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

/// How long the model may take to load, and a whole job to run.
const LOAD_TIMEOUT: Duration = Duration::from_secs(600);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
const JOB_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// What a separation is measured on.
const SEPARATION_SAMPLE_SECONDS: u32 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Speech,
    Separation,
    Image,
    Music,
}

impl Kind {
    fn of(family: Family) -> Option<Self> {
        match family {
            Family::Tts => Some(Kind::Speech),
            Family::Separation => Some(Kind::Separation),
            Family::ImageGen => Some(Kind::Image),
            Family::MusicGen | Family::Yue2Turbo => Some(Kind::Music),
            Family::Llm | Family::AiWorker | Family::Whisper | Family::Embedding => None,
        }
    }

    fn what(self) -> &'static str {
        match self {
            Kind::Speech => "Speech",
            Kind::Separation => "Separation",
            Kind::Image => "Image generation",
            Kind::Music => "Music generation",
        }
    }

    fn detail(self) -> &'static str {
        match self {
            Kind::Speech => "one sentence",
            Kind::Separation => "30 s of sound",
            Kind::Image => "one image of 512x512",
            Kind::Music => "a verse of music",
        }
    }
}

/// A row of a heavy service, to measure or to say it is not measured.
#[derive(Debug, Clone)]
pub(super) struct HeavyBenchmark {
    pub key: String,
    kind: Kind,
    label: String,
    pub enabled: bool,
    /// The row measured: its URL and its key.
    pub row: AiEndpoint,
}

/// Whether a row is of a heavy service, measured by its own item.
pub(super) fn measures(row: &AiEndpoint) -> bool {
    ai_services::family_of(&row.service).and_then(Kind::of).is_some()
}

/// The key of a heavy row's item: the service and the row's id, or its place
/// in the table for a row with none.
pub(super) fn item_key(row: &AiEndpoint, index: usize) -> String {
    format!("{}:{}", row.service, row.id.clone().unwrap_or_else(|| index.to_string()))
}

/// Every row of a heavy service in the table, in table order.
pub(super) fn resolve(app: &Settings) -> Vec<HeavyBenchmark> {
    app.ai_endpoints
        .iter()
        .enumerate()
        .filter_map(|(index, row): (usize, &AiEndpoint)| {
            let kind = Kind::of(ai_services::family_of(&row.service)?)?;
            Some(HeavyBenchmark {
                key: item_key(row, index),
                kind,
                label: format!("{} ({})", kind.what(), row.service),
                enabled: crate::common::ai_backends::benchmarks(row),
                row: row.clone(),
            })
        })
        .collect()
}

pub(super) fn seed_item(benchmark: &HeavyBenchmark) -> StartupBenchmarkItem {
    StartupBenchmarkItem {
        key: benchmark.key.clone(),
        label: Some(benchmark.label.clone()),
        enabled: benchmark.enabled,
        status: if benchmark.enabled { "pending" } else { "disabled" }.to_string(),
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(benchmark.kind.detail().to_string()),
        error: None,
        reason: (!benchmark.enabled).then(|| "off".to_string()),
        billed: None,
    }
}

/// 16-bit stereo PCM at 44.1 kHz: two tones and a little noise, the kind of
/// input a separation has something to do with.
fn test_wav(seconds: u32) -> Vec<u8> {
    const RATE: u32 = 44_100;
    let frames = RATE * seconds;
    let data = frames * 4;
    let mut wav = Vec::with_capacity(44 + data as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&RATE.to_le_bytes());
    wav.extend_from_slice(&(RATE * 4).to_le_bytes());
    wav.extend_from_slice(&4u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data.to_le_bytes());
    let mut noise = 12_345u32;
    for frame in 0..frames {
        let t = f64::from(frame) / f64::from(RATE);
        noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let hiss = (f64::from(noise >> 16) / 65_536.0 - 0.5) * 0.02;
        let left = ((t * 220.0 * std::f64::consts::TAU).sin() * 0.3 + hiss) * f64::from(i16::MAX);
        let right = ((t * 330.0 * std::f64::consts::TAU).sin() * 0.3 + hiss) * f64::from(i16::MAX);
        wav.extend_from_slice(&(left as i16).to_le_bytes());
        wav.extend_from_slice(&(right as i16).to_le_bytes());
    }
    wav
}

/// Measure the row `benchmark`: its model loaded first (the clock does not
/// run over that), one request of its protocol, its model let go of after.
pub(super) async fn run(state: &AppContext, benchmark: &HeavyBenchmark) -> Result<BenchmarkResult, String> {
    if benchmark.kind == Kind::Music {
        return measure_music(state, &benchmark.row).await;
    }
    let service = AiService::for_row(state.clients.ai.clone(), &benchmark.row);
    service.load(None, LOAD_TIMEOUT).await?;
    let measured = tokio::time::timeout(JOB_TIMEOUT, measure(&service, benchmark.kind)).await;
    let _ = service.unload(Duration::from_secs(120)).await;
    measured.map_err(|_| format!("{} took more than {} minutes", benchmark.kind.what(), JOB_TIMEOUT.as_secs() / 60))?
}

async fn measure(service: &AiService, kind: Kind) -> Result<BenchmarkResult, String> {
    match kind {
        Kind::Speech => {
            let voices = service.voices(Duration::from_secs(30)).await?;
            let voice = voices.iter().find(|voice| voice.lang == "ja").or(voices.first()).ok_or("the engine lists no voice")?;
            let text = if voice.lang == "ja" { "こんにちは。今日は良い天気ですね。" } else { "Hello. This is a short test." };
            let request = crate::common::ai_service_client::SpeechRequest { text, voice: &voice.id, speed: 1.0, lang: &voice.lang };
            let started = Instant::now();
            let sound = service.speech(&request, REQUEST_TIMEOUT).await?;
            let elapsed = started.elapsed();
            Ok(real_time(elapsed, crate::services::speech::seconds_of(&sound)))
        }
        Kind::Separation => {
            let model = service
                .separation_models(Duration::from_secs(30))
                .await?
                .into_iter()
                .next()
                .ok_or("the engine lists no model")?;
            let dir = crate::common::scratch::ScratchPath::directory_in(&crate::common::scratch::work_dir("benchmarks"), "separation")
                .map_err(|error| error.to_string())?;
            let path = dir.path().join("sample.wav");
            std::fs::write(&path, test_wav(SEPARATION_SAMPLE_SECONDS)).map_err(|error| error.to_string())?;
            let options = SeparationOptions { model: model.id, stems: None };
            let started = Instant::now();
            let job = service.separate(&path, &options, REQUEST_TIMEOUT).await?;
            let done = service.await_job(&job.id, &CancellationToken::new(), JOB_TIMEOUT, |_| {}).await;
            let elapsed = started.elapsed();
            let _ = service.delete_job(&job.id, Duration::from_secs(30)).await;
            done?;
            Ok(real_time(elapsed, Some(f64::from(SEPARATION_SAMPLE_SECONDS))))
        }
        Kind::Image => {
            let request = ImageRequest {
                prompt: "a red circle on a white background".to_string(),
                negative: None,
                width: 512,
                height: 512,
                count: 1,
                seed: Some(1),
                steps: None,
            };
            timed_job(service, service.generate_image(&request, REQUEST_TIMEOUT)).await
        }
        Kind::Music => Err("music is measured by its own engine".to_string()),
    }
}

/// A verse of music on the row's engine, without a score: a `music-gen`
/// engine's model is loaded first and let go of after; YuE2-Turbo's stays.
async fn measure_music(state: &AppContext, row: &AiEndpoint) -> Result<BenchmarkResult, String> {
    let engine = MusicEngine::for_row(state.clients.ai.clone(), row).ok_or("the row makes no music")?;
    if let Some(service) = engine.loadable() {
        service.load(None, LOAD_TIMEOUT).await?;
    }
    let measured = tokio::time::timeout(JOB_TIMEOUT, async {
        let capabilities = engine.capabilities(Duration::from_secs(30)).await?;
        let by_length = capabilities.length == MusicLength::Duration;
        let ask = MusicAskWire {
            tags: "piano, calm".to_string(),
            lyrics: (!by_length || !capabilities.instrumental).then(|| "[Verse]\nla la la, the morning light\n".to_string()),
            duration: by_length.then_some(10),
            seed: 1,
            plan: capabilities.scores().then_some(MusicPlan::Off),
            score: None,
            only_score: false,
            candidates: 1,
        };
        let cancel = CancellationToken::new();
        let started = Instant::now();
        let id = engine.start(&ask, &format!("benchmark-{}", uuid::Uuid::new_v4().simple()), &cancel).await?;
        let done = engine.await_done(&id, &cancel, |_| {}).await;
        let elapsed = started.elapsed();
        engine.finish(&id).await;
        done?;
        Ok(super::result_from_duration(elapsed.as_millis() as u64, None))
    })
    .await;
    if let Some(service) = engine.loadable() {
        let _ = service.unload(Duration::from_secs(120)).await;
    }
    measured.map_err(|_| format!("Music generation took more than {} minutes", JOB_TIMEOUT.as_secs() / 60))?
}

/// The time from the job's start to its end; the job is deleted after.
async fn timed_job(
    service: &AiService,
    start: impl std::future::Future<Output = Result<crate::common::ai_service_client::RemoteJob, String>>,
) -> Result<BenchmarkResult, String> {
    let started = Instant::now();
    let job = start.await?;
    let done = service.await_job(&job.id, &CancellationToken::new(), JOB_TIMEOUT, |_| {}).await;
    let elapsed = started.elapsed();
    let _ = service.delete_job(&job.id, Duration::from_secs(30)).await;
    done?;
    Ok(super::result_from_duration(elapsed.as_millis() as u64, None))
}

/// How many times faster than the sound the work was done; no figure for a
/// sound of no length. Whisper's benchmark says it the same way.
pub(super) fn real_time(elapsed: Duration, sound_seconds: Option<f64>) -> BenchmarkResult {
    let figure = sound_seconds.filter(|seconds| *seconds > 0.0).map(|seconds| (seconds / elapsed.as_secs_f64().max(0.001) * 10.0).round() / 10.0);
    result_with_metric(elapsed.as_millis() as u64, "x real time", figure, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_service_client::mock::{Behavior, MockEngine};

    fn settings_with(rows: serde_json::Value) -> Settings {
        Settings { ai_endpoints: crate::common::config::parse_ai_endpoints(&rows.to_string()), ..Settings::default() }
    }

    #[test]
    fn every_row_of_a_heavy_service_is_an_item_and_the_generators_are_off_by_default() {
        let settings = settings_with(serde_json::json!([
            {"service": "whisper", "url": "http://127.0.0.1:8604", "group": "gpu1"},
            {"service": "kokoro", "url": "http://127.0.0.1:8605", "group": "gpu1"},
            {"service": "separator", "url": "http://127.0.0.1:8606", "group": "gpu1"},
            {"service": "image-gen", "url": "http://10.0.0.5:9000", "group": "remote1"},
            {"service": "music-gen", "url": "http://10.0.0.5:9001", "group": "remote1", "benchmark": true},
        ]));
        let found = resolve(&settings);
        let seen: Vec<(&str, bool)> = found.iter().map(|item| (item.kind.what(), item.enabled)).collect();
        assert_eq!(
            seen,
            [("Speech", true), ("Separation", true), ("Image generation", false), ("Music generation", true)],
            "whisper is not a heavy service; the admin's switch beats the default"
        );
        let items: Vec<StartupBenchmarkItem> = found.iter().map(seed_item).collect();
        assert_eq!(items[2].status, "disabled");
        assert_eq!(items[2].reason.as_deref(), Some("off"));
        assert_eq!(items[0].status, "pending");
        assert!(items.iter().all(|item| item.label.is_some()), "the dashboard has no name of its own for these keys");
        let keys: std::collections::HashSet<_> = items.iter().map(|item| item.key.clone()).collect();
        assert_eq!(keys.len(), 4);
    }

    #[test]
    fn the_test_sound_is_a_stereo_wav_of_the_length_asked() {
        let wav = test_wav(2);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav.len(), 44 + 2 * 44_100 * 4);
        assert_eq!(crate::services::speech::seconds_of(&wav), Some(2.0));
    }

    #[test]
    fn a_sound_of_no_length_has_no_figure() {
        assert_eq!(real_time(Duration::from_secs(1), Some(0.0)).metric_value, None);
        assert_eq!(real_time(Duration::from_secs(2), Some(10.0)).metric_value, Some(5.0));
    }

    /// Each protocol is measured by its own request, on an engine that speaks
    /// them all; the engine's job is deleted and its model let go of.
    #[tokio::test]
    async fn each_kind_is_measured_by_a_request_of_its_protocol() {
        let engine = MockEngine::start().await;
        engine.set(Behavior { polls_to_finish: 1, ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        for (service, kind) in [("kokoro", Kind::Speech), ("separator", Kind::Separation), ("image-gen", Kind::Image), ("music-gen", Kind::Music)] {
            let benchmark = HeavyBenchmark { key: format!("{service}:x"), kind, label: String::new(), enabled: true, row: AiEndpoint::new(service, &engine.url, "gpu1") };
            let result = run(&state.app, &benchmark).await.unwrap_or_else(|error| panic!("{service}: {error}"));
            let figure = matches!(kind, Kind::Speech | Kind::Separation);
            assert_eq!(result.metric_value.is_some(), figure, "{service}");
            assert_eq!(result.metric_label.is_some(), figure, "{service}");
        }
        assert_eq!(engine.requests("speech"), 1);
        assert_eq!(engine.requests("separate"), 1);
        assert_eq!(engine.requests("generate"), 2);
        assert_eq!(engine.requests("load"), 4);
        assert_eq!(engine.requests("unload"), 4);
        assert_eq!(engine.jobs(), 0, "every job was deleted");
        assert_eq!(engine.last_body("generate").unwrap()["plan"], "off", "a verse without a score");
    }

    /// YuE2-Turbo is measured by a song of its own API; its model is never
    /// loaded or let go of.
    #[tokio::test]
    async fn yue2_turbo_is_measured_by_a_song() {
        let server = crate::common::ai_service_client::mock_turbo::MockTurbo::start("a-key-of-sixteen-chars").await;
        let state = crate::api::test_support::test_state();
        let row = AiEndpoint { api_key: Some(server.key().to_string()), ..AiEndpoint::new("yue2-turbo", &server.url, "h100") };
        let benchmark = HeavyBenchmark { key: "yue2-turbo:x".into(), kind: Kind::Music, label: String::new(), enabled: true, row };
        let result = run(&state.app, &benchmark).await.unwrap();
        assert!(result.metric_value.is_none());
        assert_eq!(server.requests("submit"), 1);
        assert_eq!(server.last_body("submit").unwrap()["cot"], "off");
    }

    #[tokio::test]
    async fn an_engine_that_fails_is_an_error_and_is_still_let_go_of() {
        let engine = MockEngine::start().await;
        engine.set(Behavior { fail_jobs: true, polls_to_finish: 1, ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let benchmark = HeavyBenchmark { key: "image-gen:x".into(), kind: Kind::Image, label: String::new(), enabled: true, row: AiEndpoint::new("image-gen", &engine.url, "gpu1") };
        let error = run(&state.app, &benchmark).await.err().expect("a failure");
        assert!(error.contains("failed"), "{error}");
        assert_eq!(engine.requests("unload"), 1);
    }
}

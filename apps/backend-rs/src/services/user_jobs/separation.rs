//! A separation: a recording's stems, as files beside it
//! (chat-features-2026-10-22.md U).
//!
//! The work has three parts, and only the middle one is AI-Router's
//! (file-jobs-on-ai-router-2026-11-01.md). ffmpeg, at the media gate, makes
//! a FLAC of the source's sound (a video is read for its audio, 44.1 kHz
//! stereo 16 bit, the shape the engines are given): the router is never given
//! the user's file or its container, and a recording is not sent whole as a
//! WAV. The router's `separation` job
//! ([`Remote`](super::router_job::Remote)) splits it, and the stems come
//! back to the job's directory. ffmpeg then writes each stem in the format
//! the user chose, into the job's outputs, which the job framework takes
//! into the source's folder one by one under free names
//! (`FileOps::create_unique`, so nothing is written over).

use super::conversion::{conversion_time_limit as time_limit, execute_ffmpeg, get_duration};
use super::router_job::{Expect, Remote};
use super::{JobRun, StartError};
use crate::common::ai_service_client::heavy::{separation_stem_max_bytes, OutputShape};
use crate::common::ai_service_client::SeparationModel;
use ai_router_client::jobs::{JobKind, JobRequest};
use ai_router_client::RouterClient;
use crate::common::arbiter::media::{self, MediaJobClass};
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// The WAV the router makes of the FLAC it is given, 16 bit, 44.1 kHz,
/// stereo (the protocol's), and the room a stem is expected to take.
const WAV_BYTES_PER_SECOND: u64 = 44_100 * 2 * 2;

/// The format a stem is written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StemFormat {
    Flac,
    Wav,
    Mp3,
}

impl StemFormat {
    pub const ALL: [StemFormat; 3] = [StemFormat::Flac, StemFormat::Wav, StemFormat::Mp3];

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "flac" => Some(Self::Flac),
            "wav" => Some(Self::Wav),
            "mp3" => Some(Self::Mp3),
            _ => None,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Flac => "flac",
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
        }
    }

    /// The encoder's options (the muxer is named by `output_format_args`).
    fn codec_args(self) -> &'static [&'static str] {
        match self {
            Self::Flac => &["-c:a", "flac"],
            Self::Wav => &["-c:a", "pcm_s16le"],
            Self::Mp3 => &["-c:a", "libmp3lame", "-q:a", "2"],
        }
    }
}

/// A stem's name for a file, in the screens' language: the stems an engine
/// names in the protocol's tokens (`vocals`, `drums`), a token it does not
/// know as it is.
pub fn stem_label(stem: &str) -> String {
    match stem {
        "vocals" => "ボーカル",
        "instrumental" | "no_vocals" | "accompaniment" => "伴奏",
        "drums" => "ドラム",
        "bass" => "ベース",
        "other" => "その他",
        "piano" => "ピアノ",
        "guitar" => "ギター",
        other => other,
    }
    .to_string()
}

/// The name of a stem's file: `<the source's name> (ボーカル).flac`.
pub fn stem_file_name(source_name: &str, stem: &str, format: StemFormat) -> String {
    let stem_of_source = Path::new(source_name).file_stem().and_then(|name| name.to_str()).filter(|name| !name.is_empty()).unwrap_or("audio");
    // A name has at most 255 bytes: the source's part gives way.
    let label = stem_label(stem);
    let room = 255usize.saturating_sub(label.len() + format.extension().len() + 4);
    let mut kept = String::new();
    for ch in stem_of_source.chars() {
        if kept.len() + ch.len_utf8() > room {
            break;
        }
        kept.push(ch);
    }
    format!("{kept} ({label}).{}", format.extension())
}

pub struct Separation {
    /// Held until the work is over (SR-93), as a conversion's.
    pub source: crate::storage::local_read::LocalRead,
    router: RouterClient,
    model: String,
    stems: Vec<String>,
    format: StemFormat,
    duration: f64,
    /// A chat turn waits for this job inside its turn: the router is asked
    /// in the chat's class (`router_job::class_of`).
    beside_turn: bool,
}

/// What a start found out before the job is made.
pub struct Plan {
    pub work: Separation,
    /// One file name per stem, in the stems' order.
    pub names: Vec<String>,
}

/// The models users may pick from for a separation.
pub struct SeparationOffer {
    models: Vec<SeparationModel>,
}

impl SeparationOffer {
    /// Every model the router's engines offer, once, in the router's order:
    /// what users pick from.
    pub fn models(&self) -> Vec<SeparationModel> {
        self.models.clone()
    }
}

/// What the router's separation engines offer: the models the engines have and
/// their admins allow (`GET /v1/engines`, asked of the engines by the router
/// and kept by the app's round, `RouterState::separation_models`). Which row
/// runs a model is the router's to find. None when the router has not said
/// or no engine of it answers.
pub async fn allowed_models(app: &crate::services::context::AppContext) -> Result<SeparationOffer, StartError> {
    let models = app.liveness.router().separation_models();
    if models.is_empty() {
        return Err(StartError::Failed("No separation engine offers a model".to_string()));
    }
    Ok(SeparationOffer { models })
}

/// The model of a request among `allowed`: the one named, or the first.
pub fn choose_model<'a>(allowed: &'a [SeparationModel], model: Option<&str>) -> Result<&'a SeparationModel, StartError> {
    match model.map(str::trim).filter(|model| !model.is_empty()) {
        Some(wanted) => allowed
            .iter()
            .find(|model| model.id == wanted)
            .ok_or_else(|| StartError::BadRequest(format!("The model {wanted} is not one that may be used"))),
        None => allowed.first().ok_or_else(|| StartError::Failed("The separation engine lists no model that may be used".to_string())),
    }
}

/// Check the request and make the work: the length (within the setting),
/// the model (one the router offers) and the stems that model makes, each with
/// its file name.
pub async fn plan(
    app: &crate::services::context::AppContext,
    source_name: &str,
    source: crate::storage::local_read::LocalRead,
    model: Option<&str>,
    format: StemFormat,
) -> Result<Plan, StartError> {
    let settings = app.settings.current();
    let duration = get_duration(source.path())
        .await
        .filter(|seconds| *seconds > 0.0)
        .ok_or_else(|| StartError::Unsupported("The file has no sound to separate".to_string()))?;
    let limit_minutes = settings.separation_max_minutes;
    if duration > limit_minutes as f64 * 60.0 {
        return Err(StartError::BadRequest(format!("The recording is longer than {limit_minutes} minutes, the most that is separated")));
    }
    let allowed = allowed_models(app).await?.models();
    let chosen = choose_model(&allowed, model)?;
    // The router picks the engine that has the model.
    let router = super::router_job::router_of(app).ok_or(StartError::Disabled)?;
    let names = chosen.stems.iter().map(|stem| stem_file_name(source_name, stem, format)).collect();
    let work = Separation {
        source,
        router,
        model: chosen.id.clone(),
        stems: chosen.stems.clone(),
        format,
        duration,
        beside_turn: false,
    };
    Ok(Plan { work, names })
}

impl Separation {
    /// Ask the router in the chat's class: a turn waits for this job.
    pub fn beside_turn(mut self) -> Self {
        self.beside_turn = true;
        self
    }

    /// About what the outputs take on the data disk: the WAV, each stem as
    /// the engine returns it, and each as it is written.
    pub(super) fn expected_bytes(&self) -> u64 {
        let wav = (self.duration * WAV_BYTES_PER_SECOND as f64) as u64;
        wav.saturating_mul(1 + 2 * self.stems.len() as u64)
    }

    pub(super) fn describe(&self) -> String {
        format!("Model: {}, format: {}", self.model, self.format.extension())
    }

    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        let flac = self.make_flac(run).await?;
        let sent_bytes = std::fs::metadata(&flac).map_err(|error| error.to_string())?.len();
        // The router is sent no more than the setting allows, whatever the
        // source's header said of its length (a FLAC is smaller than the WAV
        // of the same sound, so the WAV's size is a bound).
        let wav_limit = (self.duration * WAV_BYTES_PER_SECOND as f64) as u64 + WAV_BYTES_PER_SECOND;
        if sent_bytes > wav_limit {
            return Err("the sound is longer than its file said".to_string());
        }
        run.stage("sending");
        let stored = remote.upload(&flac, "input.flac").await?;
        let _ = std::fs::remove_file(&flac);
        run.progress(10.0);
        let mut request = JobRequest::new(JobKind::Separation);
        request.input_file_id = Some(stored.id);
        request.params = serde_json::json!({"separation_model": self.model, "stems": self.stems});
        let job = remote.job(request, 10.0, 85.0).await?;
        for warning in &job.warnings {
            run.warn(warning);
        }
        run.stage("receiving");
        let raw: Vec<PathBuf> = (0..self.stems.len()).map(|at| run.dir().join(format!("stem-{at}.raw"))).collect();
        // A stem is as long as the sound the router was given, in 16 bit
        // (a WAV, or FLAC), and may come back in more.
        let wav_bytes = (self.duration * WAV_BYTES_PER_SECOND as f64) as u64 + WAV_BYTES_PER_SECOND;
        let expect = Expect::new(OutputShape::Audio, separation_stem_max_bytes(wav_bytes));
        for (stem, to) in self.stems.iter().zip(&raw) {
            // A stem's file is named for it (`vocals.wav`, `vocals.flac`).
            let output = job
                .outputs
                .iter()
                .find(|output| output.name.rsplit_once('.').map_or(output.name.as_str(), |(name, _)| name) == stem)
                .ok_or_else(|| format!("the engine did not make the stem {stem}"))?;
            remote.fetch(output, expect, to).await?;
        }
        remote.clear().await;
        run.stage("converting");
        for (at, (from, to)) in raw.iter().zip(run.outputs()).enumerate() {
            self.write_stem(run, from, to).await?;
            let _ = std::fs::remove_file(from);
            run.progress(95.0 + 5.0 * (at + 1) as f32 / raw.len() as f32);
        }
        Ok(())
    }

    /// The source's sound as a FLAC in the job's directory: 44.1 kHz,
    /// stereo, 16 bit.
    async fn make_flac(&self, run: &JobRun) -> Result<PathBuf, String> {
        let _permit = tokio::select! {
            permit = media::acquire(MediaJobClass::ConvertMedia) => permit,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        run.running("extracting");
        let flac = run.dir().join("input.flac");
        let file = crate::common::converter::create_output(&flac).map_err(|error| format!("could not create the audio: {error}"))?;
        let mut cmd = crate::common::ffmpeg::ffmpeg();
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"]);
        cmd.ffmpeg_input(self.source.path());
        cmd.args(["-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "2", "-ar", "44100", "-sample_fmt", "s16", "-c:a", "flac"]);
        cmd.arg("-progress").arg("pipe:1");
        let format = crate::common::ffmpeg::output_format_args("flac").ok_or("no output format for flac")?;
        cmd.ffmpeg_output(&file, format);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        let (status, stderr) = execute_ffmpeg(run, cmd, self.duration, time_limit(self.duration), flac.parent()).await.map_err(|error| error.to_string())?;
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        if !status.success() {
            let reason = super::conversion_advanced::failure_reason(&stderr).unwrap_or_default();
            return Err(if reason.contains("matches no streams") { "The file has no audio track".to_string() } else { format!("FFMPEG exited with {status}: {reason}") });
        }
        Ok(flac)
    }

    /// One stem as the router returned it, written in the chosen format.
    async fn write_stem(&self, run: &JobRun, from: &Path, to: &Path) -> Result<(), String> {
        let _permit = tokio::select! {
            permit = media::acquire(MediaJobClass::ConvertMedia) => permit,
            _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
        };
        let file = crate::common::converter::create_output(to).map_err(|error| format!("could not create the output: {error}"))?;
        let mut cmd = crate::common::ffmpeg::ffmpeg();
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"]);
        cmd.ffmpeg_input(from);
        cmd.args(["-vn", "-map_metadata", "-1"]);
        cmd.args(self.format.codec_args());
        cmd.arg("-progress").arg("pipe:1");
        let format = crate::common::ffmpeg::output_format_args(self.format.extension()).ok_or("no output format")?;
        cmd.ffmpeg_output(&file, format);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        let (status, stderr) = execute_ffmpeg(run, cmd, self.duration, time_limit(self.duration), to.parent()).await.map_err(|error| error.to_string())?;
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        if !status.success() {
            let reason = super::conversion_advanced::failure_reason(&stderr).unwrap_or_default();
            return Err(format!("a stem could not be written: FFMPEG exited with {status}: {reason}"));
        }
        Ok(())
    }
}

super::router_job::runs_on_router!(Separation);

#[cfg(test)]
mod tests {
    use super::super::fake_router::FakeRouter;
    use super::super::{JobState, StartRequest, UserJob, WorkRequest, USER_JOBS_WORK_KIND};
    use super::*;
    use crate::common::ai_service_client::mock::wav_bytes;
    use crate::common::metadata::ROOT_INODE;
    use serde_json::json;

    const USER: u32 = 2000;

    /// A state whose router (the fake) offers the models `offered` (the router's
    /// engines say them; all of the test engine's when none are named), and a
    /// folder `/music` that is `USER`'s with a recording of `seconds` in it.
    async fn setup(offered: Option<Vec<&str>>, seconds: u32) -> (std::sync::Arc<crate::api::ApiState>, FakeRouter, std::sync::Arc<crate::common::inode::Inode>, u64, std::path::PathBuf) {
        let router = FakeRouter::start().await;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        router.attach(&state.settings);
        if let Some(ids) = offered {
            let mut engines = crate::services::ai_router::test_engines();
            engines.separation.as_mut().unwrap().models.retain(|model| ids.contains(&model.id.as_str()));
            state.app.liveness.set_router(crate::services::ai_router::RouterState::with_engines(engines));
        }
        let folder = state.files.mkdir(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "music", None).unwrap();
        state.metadata.update_inode(folder.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(USER), ..Default::default() }).unwrap();
        let upload = pool.join("upload.wav");
        std::fs::write(&upload, wav_bytes(24_000 * seconds)).unwrap();
        let source = state
            .files
            .sources()
            .native()
            .import_file(folder.id, "song.wav", &upload, USER, USER, 0o600, crate::common::inode::Acl::default())
            .unwrap();
        (state, router, source, folder.id, pool)
    }

    fn request(source: std::sync::Arc<crate::common::inode::Inode>, model: Option<&str>, format: StemFormat) -> StartRequest {
        StartRequest { source, work: WorkRequest::Separation { model: model.map(str::to_string), format }, save_to_storage: true, into: None }
    }

    async fn ended(state: &crate::api::ApiState, job: &UserJob) -> UserJob {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            let found = state.user_jobs.get(&job.id, USER, false).expect("the job");
            if found.state.is_over() {
                return found;
            }
            assert!(std::time::Instant::now() < deadline, "the job never ended: {found:?}");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }

    /// A stem's file name is the source's, the stem in the screens' words, and
    /// the format; a long name gives way, not the stem.
    #[test]
    fn the_stems_are_named_beside_the_source() {
        assert_eq!(stem_file_name("song.mp4", "vocals", StemFormat::Flac), "song (ボーカル).flac");
        assert_eq!(stem_file_name("song.wav", "no_vocals", StemFormat::Mp3), "song (伴奏).mp3");
        assert_eq!(stem_file_name("song.wav", "cello", StemFormat::Wav), "song (cello).wav");
        let long = format!("{}.wav", "あ".repeat(200));
        let name = stem_file_name(&long, "drums", StemFormat::Flac);
        assert!(name.len() <= 255 && name.ends_with(" (ドラム).flac"), "{} bytes: {name}", name.len());
        assert_eq!(StemFormat::parse(" FLAC "), Some(StemFormat::Flac));
        assert_eq!(StemFormat::parse("ogg"), None);
    }

    /// The job splits the recording: the router is asked for a `separation`
    /// job of the model that may be used (the engine's first when none is
    /// named), every stem comes back as a file beside the source in the format
    /// asked, and a name that is taken is not written over.
    #[tokio::test]
    async fn the_stems_are_written_beside_the_source_in_the_format_asked() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, router, source, folder, pool) = setup(None, 2).await;
        // A file already has the first stem's name.
        let taken = pool.join("taken");
        std::fs::write(&taken, b"already here").unwrap();
        let ctx = crate::fsops::OpCtx::user(USER, crate::fsops::Source::Web);
        state.files.create_unique(&ctx, folder, "song (ボーカル).flac", crate::fsops::Origin::Kept(&taken)).await.unwrap();

        let job = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, StemFormat::Flac)).await.unwrap();
        assert_eq!((job.kind, job.source_name.as_deref()), (crate::services::user_jobs::JobKind::Separation, Some("song.wav")));
        let done = ended(&state, &job).await;
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        let names: Vec<&str> = done.outputs.iter().map(|output| output.name.as_str()).collect();
        assert_eq!(names, ["song (ボーカル)_1.flac", "song (伴奏).flac"], "the taken name is not written over");
        for output in &done.outputs {
            let ino = state.metadata.lookup(folder, &output.name).unwrap().expect("in the folder");
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            assert!(inode.size > 0 && inode.owner_uid == USER);
            let bytes = std::fs::read(state.files.read(&inode).unwrap().path()).unwrap();
            assert!(bytes.starts_with(b"fLaC"), "{} is not FLAC", output.name);
        }
        let kept = state.metadata.get_inode(state.metadata.lookup(folder, "song (ボーカル).flac").unwrap().unwrap()).unwrap().unwrap();
        assert_eq!(kept.size, 12, "what was there is as it was");
        let asked = router.last("jobs").unwrap();
        assert_eq!((asked.body["kind"].as_str(), asked.class.as_deref()), (Some("separation"), Some("user_job")));
        assert_eq!(asked.body["params"], json!({"separation_model": "two-stems", "stems": ["vocals", "instrumental"]}));
        assert!(asked.body.get("model").is_none(), "no row is named: the router finds the engine that has the model");
        until_gone(&router).await;
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
        let _ = std::fs::remove_dir_all(pool);
    }

    async fn until_gone(router: &FakeRouter) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while router.jobs() != 0 || router.files() != 0 {
            assert!(std::time::Instant::now() < deadline, "the router's job and files were never taken out");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }

    /// A chat turn claims its group, which keeps every hold from it, and the
    /// separation the turn waits for is made all the same: the app holds no
    /// group for a job (AI-Router orders the GPU), so the claim of the turn
    /// keeps nothing waiting, and the router is asked in the chat's class for
    /// the job the turn waits for, a user's job's for the others
    /// (chat-jobs-beside-turn-2026-11-01.md, file-jobs-on-ai-router-2026-11-01.md).
    #[tokio::test]
    async fn a_separation_the_turn_waits_for_is_made_while_the_turn_claims_the_group() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        use crate::common::arbiter::gpu::InteractiveLease;
        use crate::services::user_jobs::{start_job_on, JobInput};
        let _env = crate::common::arbiter::gpu::POLICY_ENV_TEST.lock().await;
        let (state, router, source, _folder, pool) = setup(None, 1).await;
        let turn = InteractiveLease::for_turn("separation-test", "ai-chat");
        assert!(turn.claimed(), "the turn claims a group");
        let start = |beside_turn: bool| {
            let (state, source) = (state.clone(), source.clone());
            async move {
                let read = state.files.read(&source).unwrap();
                let input = JobInput { read, name: source.name.clone(), parent_ino: Some(source.parent_id) };
                let work = WorkRequest::Separation { model: None, format: StemFormat::Flac };
                start_job_on(&state, USER, input, work, false, None, beside_turn).await.unwrap()
            }
        };

        let beside = start(true).await;
        let done = ended(&state, &beside).await;
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        assert_eq!(router.last("jobs").unwrap().class.as_deref(), Some("interactive"), "the job a turn waits for is asked in the chat's class");

        let alone = start(false).await;
        let done = ended(&state, &alone).await;
        assert_eq!(done.state, JobState::Completed, "a job nobody waits for is not held behind the turn's claim either: {:?}", done.error);
        assert_eq!(router.last("jobs").unwrap().class.as_deref(), Some("user_job"));
        assert!(turn.claimed(), "the turn's claim was never needed to be let go");
        drop(turn);
        for job in [&beside, &alone] {
            let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// mp3 and wav stems are what they say too.
    #[tokio::test]
    async fn a_stem_can_be_mp3_or_wav() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, _router, source, folder, pool) = setup(None, 1).await;
        for (format, magic_ok) in [(StemFormat::Mp3, (|bytes: &[u8]| bytes.starts_with(b"ID3") || (bytes[0] == 0xFF && bytes[1] & 0xE0 == 0xE0)) as fn(&[u8]) -> bool), (StemFormat::Wav, |bytes: &[u8]| bytes.starts_with(b"RIFF"))] {
            let job = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, format)).await.unwrap();
            let done = ended(&state, &job).await;
            assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
            let ino = state.metadata.lookup(folder, &done.outputs[0].name).unwrap().unwrap();
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            assert!(done.outputs[0].name.ends_with(format.extension()));
            assert!(magic_ok(&std::fs::read(state.files.read(&inode).unwrap().path()).unwrap()), "{}", done.outputs[0].name);
        }
        let _ = std::fs::remove_dir_all(pool);
    }

    /// Only a model the router offers: a request for another is refused before
    /// anything is sent, and the first is the default.
    #[tokio::test]
    async fn only_a_model_the_router_offers_is_used() {
        let (state, router, source, _, pool) = setup(Some(vec!["four-stems"]), 1).await;
        let refused = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), Some("two-stems"), StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(refused, StartError::BadRequest(_)), "{refused}");
        let allowed = allowed_models(&state).await.unwrap().models();
        assert_eq!(allowed.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["four-stems"]);
        assert_eq!(choose_model(&allowed, None).unwrap().stems.len(), 4);
        assert!(router.last("jobs").is_none(), "a refused request sent nothing");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The models users pick from are all the router's engines offer, and the
    /// job names no row: the router finds the engine that has the model.
    #[tokio::test]
    async fn every_model_the_router_offers_is_offered_and_no_row_is_named() {
        let (state, _router, _source, _, pool) = setup(None, 1).await;
        let offer = allowed_models(&state).await.unwrap();
        assert_eq!(offer.models().iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["two-stems", "four-stems"]);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// With no model on offer (the router has said no engine answers, or has none), the
    /// models are an error and the job is not made; with the router gone, the job is off.
    #[tokio::test]
    async fn without_a_model_on_offer_there_is_no_separation() {
        use crate::services::ai_router::RouterState;
        let (state, router, source, _, pool) = setup(None, 1).await;
        state.app.liveness.set_router(RouterState::with_engines(Default::default()));
        assert!(matches!(allowed_models(&state).await, Err(StartError::Failed(_))));
        assert!(!crate::services::user_jobs::separation_offered(&state), "nothing offered is nothing to show");
        let off = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(off, StartError::Disabled), "{off}");
        state.app.liveness.set_router(RouterState::unconfigured(""));
        let off = crate::services::user_jobs::start_job(&state, USER, request(source, None, StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(off, StartError::Disabled), "{off}");
        assert!(router.last("jobs").is_none());
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A recording longer than the setting is refused before a job is made,
    /// and so is a file that is not a recording, another user's file, and a
    /// folder the user cannot write.
    #[tokio::test]
    async fn a_request_is_refused_before_a_job_is_made() {
        if !crate::common::converter::installed("ffprobe") {
            crate::common::converter::skipped("no ffprobe");
            return;
        }
        let (state, router, source, folder, pool) = setup(None, 61).await;
        let mut layer = state.settings.stored();
        layer.separation_max_minutes = Some(1);
        state.settings.save(&layer).unwrap();
        let long = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(&long, StartError::BadRequest(message) if message.contains("1 minutes")), "{long}");
        layer.separation_max_minutes = Some(30);
        state.settings.save(&layer).unwrap();

        let other = crate::services::user_jobs::start_job(&state, 3000, request(source.clone(), None, StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(other, StartError::NotFound(_)), "{other}");
        let upload = pool.join("notes.txt");
        std::fs::write(&upload, b"words").unwrap();
        let text = state.files.sources().native().import_file(folder, "notes.txt", &upload, USER, USER, 0o600, crate::common::inode::Acl::default()).unwrap();
        let not_sound = crate::services::user_jobs::start_job(&state, USER, request(text, None, StemFormat::Flac)).await.unwrap_err();
        assert!(matches!(not_sound, StartError::Unsupported(_)), "{not_sound}");
        assert!(state.user_jobs.list(USER).is_empty() && state.user_jobs.list(3000).is_empty(), "no job was made");
        assert!(router.last("jobs").is_none(), "nothing reached the router");

        let _ = std::fs::remove_dir_all(pool);
    }

    /// The router is given a FLAC and nothing else: what reaches it is made
    /// by the backend's ffmpeg from the source, not the source's bytes, in the
    /// shape the engines are given (44.1 kHz stereo 16 bit).
    #[tokio::test]
    async fn the_router_is_given_a_flac_made_from_the_source() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, router, source, _, pool) = setup(None, 1).await;
        // The source is a WAV of another kind (24 kHz mono); the router's is 44.1 kHz stereo 16 bit.
        let job = crate::services::user_jobs::start_job(&state, USER, request(source, None, StemFormat::Wav)).await.unwrap();
        assert_eq!(ended(&state, &job).await.state, JobState::Completed);
        let received = router.uploads().pop().expect("the router was given a file");
        assert_eq!(&received[..4], b"fLaC");
        // STREAMINFO: after the 4-byte block header, 10 bytes in, 20 bits of rate, 3 of channels - 1, 5 of bits - 1.
        let (rate, channels, bits) = ((u32::from(received[18]) << 12) | (u32::from(received[19]) << 4) | (u32::from(received[20]) >> 4), ((received[20] >> 1) & 7) + 1, (((received[20] & 1) << 4) | (received[21] >> 4)) + 1);
        assert_eq!((rate, channels, bits), (44_100, 2, 16), "made by ffmpeg, in the protocol's shape");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// A cancel deletes the router's job, takes the input out of its store and
    /// writes nothing beside the source.
    #[tokio::test]
    async fn a_cancel_deletes_the_routers_job() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let (state, router, source, folder, pool) = setup(None, 1).await;
        router.set(crate::services::user_jobs::fake_router::Behavior { polls_to_finish: 1_000, ..Default::default() });
        let job = crate::services::user_jobs::start_job(&state, USER, request(source, None, StemFormat::Flac)).await.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while router.calls("jobs").is_empty() {
            assert!(std::time::Instant::now() < deadline, "the router never got the job");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        state.user_jobs.cancel(&job.id);
        assert_eq!(ended(&state, &job).await.state, JobState::Cancelled);
        until_gone(&router).await;
        assert_eq!(router.deleted_jobs().len(), 1);
        assert!(state.metadata.lookup(folder, "song (ボーカル).flac").unwrap().is_none(), "nothing was written");
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
        let _ = std::fs::remove_dir_all(pool);
    }

    /// What the router says of a job that ran short or failed is the job's
    /// reason, in words, and its warning (a recording cut) reaches the user.
    #[tokio::test]
    async fn the_routers_failure_and_warning_reach_the_job() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        use crate::services::user_jobs::fake_router::Behavior;
        let (state, router, source, _, pool) = setup(None, 1).await;
        router.set(Behavior { warnings: vec!["truncated"], ..Default::default() });
        let job = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, StemFormat::Flac)).await.unwrap();
        let done = ended(&state, &job).await;
        assert_eq!((done.state, done.warnings.as_slice()), (JobState::Completed, ["truncated".to_string()].as_slice()), "{:?}", done.error);

        router.set(Behavior { fail_code: Some("engine_failed"), ..Default::default() });
        let job = crate::services::user_jobs::start_job(&state, USER, request(source.clone(), None, StemFormat::Flac)).await.unwrap();
        let done = ended(&state, &job).await;
        assert_eq!((done.state, done.error.as_deref()), (JobState::Failed, Some("The AI engine failed")));

        // A stem the router did not make fails the job.
        router.set(Behavior { outputs: Some(vec![("vocals.wav".to_string(), "audio/wav".to_string(), wav_bytes(100))]), ..Default::default() });
        let job = crate::services::user_jobs::start_job(&state, USER, request(source, None, StemFormat::Flac)).await.unwrap();
        let done = ended(&state, &job).await;
        assert_eq!(done.state, JobState::Failed);
        assert!(done.error.as_deref().unwrap_or_default().contains("instrumental"), "{:?}", done.error);
        let _ = std::fs::remove_dir_all(pool);
    }
}

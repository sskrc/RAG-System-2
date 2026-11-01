//! The first half of a dub: the instrumental of a video's sound, a minute
//! at a time (chat-features-2026-10-22.md I).
//!
//! A dub plays the translated lines in a voice over the film's sound with
//! the voices taken out. This job makes that sound: ffmpeg cuts the video's
//! audio into minutes (a WAV each, made here: the engine is never given the
//! user's file), the row's separation engine splits each into its stems, and
//! the instrumental of each is kept in the job's working directory as
//! `instrumental-0000.wav`, `-0001`, ... (24 hours, then the sweep takes
//! them: never the derivatives' place, nothing is made at a request). Each is
//! readable as soon as it is done (`JobOutput::ready`), so the dub plays from
//! the first minute while the rest is made. The translation and the voices
//! are not made here and are kept nowhere.
//!
//! A user waits for it in front of the screen, so the router is asked in
//! the chat's class (`interactive`): its engine's turn comes before the
//! batches' (file-jobs-on-ai-router-2026-11-01.md).

use super::router_job::{Expect, Remote};
use super::JobRun;
use crate::common::ai_service_client::heavy::separation_stem_max_bytes;
use crate::common::ai_service_client::OutputShape;
use crate::common::arbiter::media::{self, MediaJobClass};
use ai_router_client::jobs::{JobKind, JobRequest};
use ai_router_client::RouterClient;

/// How long of the sound one separation is asked for.
pub const SEGMENT_SECONDS: f64 = 60.0;
/// The longest sound a dub is made for: the same bound as a separation.
pub const MAX_SECONDS: f64 = 30.0 * 60.0;
/// 44.1 kHz, 16 bit, stereo: what a segment's WAV takes a second.
const WAV_BYTES_PER_SECOND: u64 = 44_100 * 4;

pub struct Dubbing {
    /// Held until the work is over (SR-93).
    pub source: crate::storage::local_read::LocalRead,
    pub duration: f64,
    pub segment_seconds: f64,
    pub router: RouterClient,
    /// A user waits for it in front of the screen: the router is asked in the
    /// chat's class.
    pub beside_turn: bool,
    /// The model that separates an instrumental: the first the rows' admins
    /// allow that has the stem (`instrumental_model`).
    pub model: String,
}

/// The model a dub separates with: the first of the models the separation
/// rows offer that has an `instrumental` stem (the default model unless the
/// admin said more).
pub async fn instrumental_model(app: &crate::services::context::AppContext) -> Result<String, super::StartError> {
    super::separation::allowed_models(app)
        .await?
        .models()
        .into_iter()
        .find(|model| model.stems.iter().any(|stem| stem == "instrumental"))
        .map(|model| model.id)
        .ok_or_else(|| super::StartError::Failed("the separation engine has no allowed model that makes an instrumental".to_string()))
}

/// The number of segments of `duration` seconds.
pub fn segment_count(duration: f64, segment_seconds: f64) -> usize {
    (duration / segment_seconds).ceil().max(1.0) as usize
}

/// The names of the instrumental of each segment.
pub fn segment_names(count: usize) -> Vec<String> {
    (0..count).map(|index| format!("instrumental-{index:04}.wav")).collect()
}

impl Dubbing {
    pub fn segments(&self) -> usize {
        segment_count(self.duration, self.segment_seconds)
    }

    /// About what the instrumentals take on the data disk, and the input of a
    /// segment on top of it.
    pub(super) fn expected_bytes(&self) -> u64 {
        (self.duration * WAV_BYTES_PER_SECOND as f64) as u64 + (self.segment_seconds * WAV_BYTES_PER_SECOND as f64) as u64
    }

    pub(super) fn describe(&self) -> String {
        format!("Model: {}, {} segment(s)", self.model, self.segments())
    }

    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        run.running("starting");
        let total = self.segments();
        for (index, target) in run.outputs().iter().enumerate().take(total) {
            if run.cancel().is_cancelled() {
                return Err("cancelled".to_string());
            }
            let start = index as f64 * self.segment_seconds;
            let length = (self.duration - start).min(self.segment_seconds);
            run.stage(format!("separating {}/{total}", index + 1));
            let input = run.dir().join(format!("segment-{index:04}.wav"));
            {
                // Only the cutting holds a slot of the media gate, not the
                // engine's work after it.
                let _permit = tokio::select! {
                    permit = media::acquire(MediaJobClass::ConvertMedia) => permit,
                    _ = run.cancel().cancelled() => return Err("cancelled".to_string()),
                };
                crate::common::transcription::extract_audio_section_wav(self.source.path(), &input, start, length, MediaJobClass::ConvertMedia).await?;
            }
            let input_bytes = std::fs::metadata(&input).map(|meta| meta.len()).unwrap_or(0);
            let stored = remote.upload(&input, "segment.wav").await;
            let _ = std::fs::remove_file(&input);
            let mut request = JobRequest::new(JobKind::Separation);
            request.input_file_id = Some(stored?.id);
            request.params = serde_json::json!({"separation_model": self.model, "stems": ["instrumental"]});
            let done = remote.job(request, index as f32 * 100.0 / total as f32, 100.0 / total as f32).await?;
            let output = done
                .outputs
                .iter()
                .find(|output| output.name.rsplit_once('.').map_or(output.name.as_str(), |(name, _)| name) == "instrumental")
                .ok_or("the engine did not make the instrumental")?;
            remote.fetch(output, Expect::new(OutputShape::Audio, separation_stem_max_bytes(input_bytes)), target).await?;
            remote.clear().await;
            run.output_ready(index);
            run.progress((index + 1) as f32 * 100.0 / total as f32);
        }
        Ok(())
    }
}

super::router_job::runs_on_router!(Dubbing);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::user_jobs::fake_router::{Behavior, FakeRouter};
    use crate::services::user_jobs::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn a_sound_is_cut_into_whole_minutes_and_a_rest() {
        assert_eq!(segment_count(1.0, 60.0), 1);
        assert_eq!(segment_count(60.0, 60.0), 1);
        assert_eq!(segment_count(60.1, 60.0), 2);
        assert_eq!(segment_count(MAX_SECONDS, SEGMENT_SECONDS), 30);
        assert_eq!(segment_count(0.0, 60.0), 1, "a sound of no length still asks once and fails there");
        assert_eq!(segment_names(3), ["instrumental-0000.wav", "instrumental-0001.wav", "instrumental-0002.wav"]);
    }

    /// A sound of `seconds` seconds made by ffmpeg.
    fn a_sound(seconds: u32) -> (crate::common::scratch::ScratchPath, std::path::PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-dub-test").unwrap();
        let path = dir.path().join("film.wav");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", &format!("sine=frequency=440:duration={seconds}")])
            .arg(&path)
            .status()
            .unwrap();
        assert!(made.success());
        (dir, path)
    }

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while !done() {
            assert!(std::time::Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    fn work(path: &std::path::Path, duration: f64, router: &FakeRouter) -> Dubbing {
        Dubbing {
            source: crate::storage::local_read::LocalRead::at(path.to_path_buf()),
            duration,
            segment_seconds: 2.0,
            router: router.client(),
            beside_turn: true,
            model: "two-stems".to_string(),
        }
    }

    /// The router's stem named `instrumental` is the segment's instrumental.
    fn instrumental_only() -> Behavior {
        Behavior { outputs: Some(vec![("instrumental.wav".to_string(), "audio/wav".to_string(), crate::common::ai_service_client::mock::wav_bytes(24_000))]), polls_to_finish: 1, ..Behavior::default() }
    }

    /// The sound is cut into its minutes (here two seconds), each separated
    /// for its instrumental alone by a job of the router's in the chat's
    /// class, kept in the job's directory under its name and ready as it is
    /// done; the cut sound and the router's job are gone after each; nothing
    /// is taken into a folder.
    #[tokio::test]
    async fn each_segment_is_separated_and_kept_for_download() {
        let router = FakeRouter::start().await;
        router.set(instrumental_only());
        let (_dir, path) = a_sound(5);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let dubbing = work(&path, 5.0, &router);
        assert_eq!(dubbing.segments(), 3);
        let names = segment_names(3);
        let job = manager.start(7, Some("film.wav".into()), Work::Dubbing(Box::new(dubbing)), Output { names, parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
        assert_eq!((job.kind, job.save_to_storage, job.outputs.len()), (crate::services::user_jobs::JobKind::Dubbing, false, 3));
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let done = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        assert!(done.outputs.iter().all(|output| output.ready && output.uuid.is_none()), "{:?}", done.outputs);
        for index in 0..3 {
            let (served, name) = manager.download(&job.id, index).expect("served");
            assert_eq!(name, format!("instrumental-{index:04}.wav"));
            let bytes = std::fs::read(served).unwrap();
            assert!(bytes.starts_with(b"RIFF") && bytes.len() > 44);
        }
        let asked = router.calls("jobs");
        assert_eq!(asked.len(), 3);
        assert!(asked.iter().all(|call| call.class.as_deref() == Some("interactive") && call.body["kind"] == "separation"));
        assert_eq!(asked[2].body["params"], serde_json::json!({"separation_model": "two-stems", "stems": ["instrumental"]}));
        until("the router's jobs and files were never taken out", || router.jobs() == 0 && router.files() == 0).await;
        assert_eq!(router.uploads().len(), 3);
        assert!(router.uploads().iter().all(|bytes| bytes.starts_with(b"RIFF")), "each segment is the cut sound, not the film");
        let dir = crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id);
        let mut kept: Vec<String> = std::fs::read_dir(&dir).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        kept.sort();
        assert_eq!(kept, segment_names(3), "the cut sound is not kept");
        manager.cancel(&job.id);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The first segment is served while the others are still being made.
    #[tokio::test]
    async fn the_first_minute_is_served_while_the_rest_is_made() {
        let router = FakeRouter::start().await;
        // Each separation takes a couple of answers, so the job outlasts the first.
        router.set(Behavior { polls_to_finish: 2, ..instrumental_only() });
        let (_dir, path) = a_sound(5);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let job = manager.start(7, None, Work::Dubbing(Box::new(work(&path, 5.0, &router))), Output { names: segment_names(3), parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
        until("the first segment never came", || manager.get(&job.id, 7, false).unwrap().outputs[0].ready).await;
        let early = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(early.state, JobState::Running);
        assert!(!early.outputs[2].ready, "the last is not made yet");
        assert!(manager.download(&job.id, 0).is_some() && manager.download(&job.id, 2).is_none());
        manager.cancel(&job.id);
        until("the router's job was never taken out", || router.jobs() == 0).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        assert!(manager.download(&job.id, 0).is_none(), "a cancelled job serves nothing");
    }

    /// A failure of the router's job ends the job with its reason, and a router
    /// that has no instrumental among the stems fails it.
    #[tokio::test]
    async fn a_job_that_fails_or_makes_no_instrumental_fails_the_job() {
        let router = FakeRouter::start().await;
        router.set(Behavior { polls_to_finish: 1, fail_code: Some("engine_failed"), ..Behavior::default() });
        let (_dir, path) = a_sound(3);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let start = |router: &FakeRouter| {
            manager.start(7, None, Work::Dubbing(Box::new(work(&path, 3.0, router))), Output { names: segment_names(2), parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap()
        };
        let job = start(&router);
        until("it never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let failed = manager.get(&job.id, 7, false).unwrap();
        assert_eq!((failed.state, failed.error.as_deref()), (JobState::Failed, Some("The AI engine failed")));
        assert!(!failed.outputs[0].ready);

        router.set(Behavior { polls_to_finish: 1, outputs: Some(vec![("vocals.wav".to_string(), "audio/wav".to_string(), crate::common::ai_service_client::mock::wav_bytes(100))]), ..Behavior::default() });
        let job = start(&router);
        until("it never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let refused = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(refused.state, JobState::Failed);
        assert!(refused.error.unwrap_or_default().contains("instrumental"));
    }
}

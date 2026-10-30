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
//! A user waits for it in front of the screen, so the row's group is held as
//! a chat turn holds it (`InteractiveLease`, holder `dub-<job>`): the index's
//! batches step aside, and the group's other services are let go of first.

use super::JobRun;
use crate::common::ai_service_client::heavy::separation_stem_max_bytes;
use crate::common::ai_service_client::{AiService, OutputShape, SeparationOptions};
use crate::common::arbiter::media::{self, MediaJobClass};
use crate::common::config::AiEndpoint;
use std::time::Duration;

/// How long of the sound one separation is asked for.
pub const SEGMENT_SECONDS: f64 = 60.0;
/// The longest sound a dub is made for: the same bound as a separation.
pub const MAX_SECONDS: f64 = 30.0 * 60.0;
/// How long the group may be busy before the job gives up waiting.
const GROUP_WAIT: Duration = Duration::from_secs(120);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
/// A minute of separation, however slow the engine is (a CPU takes about
/// twice the minute's length): past it the job fails and the slot is free.
const SEGMENT_MAX_WAIT: Duration = Duration::from_secs(20 * 60);
/// 44.1 kHz, 16 bit, stereo: what a segment's WAV takes a second.
const WAV_BYTES_PER_SECOND: u64 = 44_100 * 4;

pub struct Dubbing {
    /// Held until the work is over (SR-93).
    pub source: crate::storage::local_read::LocalRead,
    pub duration: f64,
    pub segment_seconds: f64,
    pub row: AiEndpoint,
    /// The job counts on the row's group from its start to its end
    /// (`services::row_choice`).
    pub row_use: Option<crate::services::row_choice::RowUse>,
    /// The table, for the other services of the row's group.
    pub endpoints: Vec<AiEndpoint>,
    pub clients: crate::common::http::Clients,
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
        format!("Service: {}, {} segment(s)", self.row.service, self.segments())
    }

    pub(super) async fn run(self, run: &JobRun) -> Result<(), String> {
        let waiting = || run.stage("waiting for the GPU");
        let Some(_lease) =
            crate::common::arbiter::gpu::InteractiveLease::for_tool(&self.row.group, &format!("dub-{}", run.id()), GROUP_WAIT, waiting).await
        else {
            return Err("the GPU is busy with the index; try again in a moment".to_string());
        };
        if run.cancel().is_cancelled() {
            return Err("cancelled".to_string());
        }
        run.running("starting");
        crate::common::gpu_group::unload_group_endpoints(
            &crate::common::llm::LlmHttp::of(&self.clients),
            &self.endpoints,
            &self.row.group,
            &[self.row.service.as_str()],
        )
        .await;
        let service = AiService::for_row(self.clients.ai.clone(), &self.row);
        let result = self.segments_by(&service, run).await;
        crate::common::gpu_group::unload_service(&self.clients.ai, &self.row).await;
        result
    }

    /// The model: the first of those the row allows that has an
    /// `instrumental` stem (the default model unless the admin said more).
    async fn model(&self, service: &AiService) -> Result<String, String> {
        let listed = service.separation_models(Duration::from_secs(30)).await?;
        self.row
            .permitted_models(&listed, |model| model.id.as_str())
            .into_iter()
            .find(|model| model.stems.iter().any(|stem| stem == "instrumental"))
            .map(|model| model.id.clone())
            .ok_or_else(|| "the separation engine has no allowed model that makes an instrumental".to_string())
    }

    async fn segments_by(&self, service: &AiService, run: &JobRun) -> Result<(), String> {
        let model = self.model(service).await?;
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
            let options = SeparationOptions { model: model.clone(), stems: Some(vec!["instrumental".to_string()]) };
            let job = service.separate(&input, &options, REQUEST_TIMEOUT).await;
            let _ = std::fs::remove_file(&input);
            let job = job?;
            let done = service.await_job(&job.id, run.cancel(), SEGMENT_MAX_WAIT, |_| {}).await?;
            let fetched = match done.outputs.iter().position(|output| output.name == "instrumental") {
                Some(place) => {
                    service
                        .fetch_job_output(&done.id, place, &done.outputs[place], OutputShape::Audio, target, separation_stem_max_bytes(input_bytes), REQUEST_TIMEOUT)
                        .await
                        .map(|_| ())
                }
                None => Err("the engine did not make the instrumental".to_string()),
            };
            let _ = service.delete_job(&done.id, Duration::from_secs(30)).await;
            fetched?;
            run.output_ready(index);
            run.progress((index + 1) as f32 * 100.0 / total as f32);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_service_client::mock::{Behavior, MockEngine};
    use crate::services::user_jobs::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};
    use std::sync::Arc;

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

    fn work(path: &std::path::Path, duration: f64, engine: &MockEngine, allowed: Option<Vec<&str>>) -> Dubbing {
        let mut row = AiEndpoint::new("separator", &engine.url, &format!("dub-test-{}", uuid::Uuid::new_v4().simple()));
        row.allowed_models = allowed.map(|ids| ids.into_iter().map(str::to_string).collect());
        Dubbing {
            source: crate::storage::local_read::LocalRead::at(path.to_path_buf()),
            duration,
            segment_seconds: 2.0,
            endpoints: vec![row.clone()],
            row,
            row_use: None,
            clients: crate::common::http::Clients::new(None).unwrap(),
        }
    }

    /// The sound is cut into its minutes (here two seconds), each separated
    /// for its instrumental alone, kept in the job's directory under its
    /// name and ready as it is done; the cut sound and the engine's job are
    /// gone after each; nothing is taken into a folder.
    #[tokio::test]
    async fn each_segment_is_separated_and_kept_for_download() {
        let engine = MockEngine::start().await;
        engine.set(Behavior { polls_to_finish: 1, ..Behavior::default() });
        let (_dir, path) = a_sound(5);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let dubbing = work(&path, 5.0, &engine, None);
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
        assert_eq!(engine.requests("separate"), 3);
        assert_eq!(engine.last_body("separate").unwrap()["stems"], serde_json::json!(["instrumental"]));
        assert_eq!(engine.jobs(), 0, "every engine job was deleted");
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
        let engine = MockEngine::start().await;
        // Each separation takes a few answers, so the job outlasts the first.
        engine.set(Behavior { polls_to_finish: 4, ..Behavior::default() });
        let (_dir, path) = a_sound(5);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let dubbing = work(&path, 5.0, &engine, None);
        let job = manager.start(7, None, Work::Dubbing(Box::new(dubbing)), Output { names: segment_names(3), parent_ino: crate::common::metadata::ROOT_INODE, save: false }).unwrap();
        until("the first segment never came", || manager.get(&job.id, 7, false).unwrap().outputs[0].ready).await;
        let early = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(early.state, JobState::Running);
        assert!(!early.outputs[2].ready, "the last is not made yet");
        assert!(manager.download(&job.id, 0).is_some() && manager.download(&job.id, 2).is_none());
        manager.cancel(&job.id);
        until("the engine's job was never stopped", || engine.jobs() == 0).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        assert!(manager.download(&job.id, 0).is_none(), "a cancelled job serves nothing");
    }

    /// A failure of the engine ends the job with its reason, and an engine
    /// whose allowed models have no instrumental is refused before a cut.
    #[tokio::test]
    async fn an_engine_that_fails_or_has_no_instrumental_model_fails_the_job() {
        let engine = MockEngine::start().await;
        engine.set(Behavior { polls_to_finish: 1, fail_jobs: true, ..Behavior::default() });
        let (_dir, path) = a_sound(3);
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let job = manager
            .start(7, None, Work::Dubbing(Box::new(work(&path, 3.0, &engine, None))), Output { names: segment_names(2), parent_ino: crate::common::metadata::ROOT_INODE, save: false })
            .unwrap();
        until("it never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let failed = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(failed.state, JobState::Failed);
        assert!(failed.error.unwrap_or_default().contains("failed"));
        assert!(!failed.outputs[0].ready);

        engine.set(Behavior { polls_to_finish: 1, ..Behavior::default() });
        let before = engine.requests("separate");
        let none_allowed = work(&path, 3.0, &engine, Some(vec!["not-a-model"]));
        let job = manager
            .start(7, None, Work::Dubbing(Box::new(none_allowed)), Output { names: segment_names(2), parent_ino: crate::common::metadata::ROOT_INODE, save: false })
            .unwrap();
        until("it never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let refused = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(refused.state, JobState::Failed);
        assert!(refused.error.unwrap_or_default().contains("allowed model"));
        assert_eq!(engine.requests("separate"), before, "nothing was sent");
    }
}

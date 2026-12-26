//! The one caller of AI-Router's jobs (`POST /v1/jobs`): what the chat's tools
//! (a song, a video, a 3D model, an upscale, a separation) and the files' jobs
//! (upscale, separation, dubbing) share (ai-chat-move-back-c8-2026-11-20.md,
//! AI-Router's router-holds-no-files-2026-11-20.md "取り決め").
//!
//! A job is one request. The input file goes in it, streamed from the disk; the
//! answer is a stream that tells the job's state, carries each file it made as it
//! is made, and ends with `Done` or `Failed`. AI-Router keeps nothing of it, so
//! there is nothing to fetch, to delete or to poll: a caller that goes away
//! (the future dropped, [`run`]'s `cancel`) ends the job there.
//!
//! What a caller says is how it is told ([`JobSink::progress`]) and where each
//! output goes ([`JobSink::open`]: a file it made, its room, and the shape the
//! bytes must be). An output is written to its file part by part as it arrives,
//! never held in memory, and nothing slow is done between two parts (AI-Router
//! gives up a stream nobody reads). **An output arrives before the job's end**:
//! it is provisional. A job that fails, or is cut, leaves none of the files it
//! wrote ([`run`] removes them); a caller that checks what the job made (how
//! many, of what type) does it after `Ok`.
//!
//! What goes wrong is a [`JobFault`], in codes; each caller says it in its own
//! words (the chat's `RouterFailure`, the files' jobs' `error_text`).

use ai_contract::engine::OutputShape;
use ai_router_client::jobs::{JobEvent, JobInput, JobRequest};
use ai_router_client::{Error, RouterClient};
use futures::StreamExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

pub use ai_router_client::jobs::JobState;

/// The file a job reads, streamed from the disk.
#[derive(Debug, Clone, Copy)]
pub struct InputFile<'a> {
    pub path: &'a Path,
    /// The name the part carries (the router does not keep it).
    pub filename: &'a str,
    pub content_type: &'a str,
}

/// Where the job is, as AI-Router says it: waiting (`ahead` jobs before it),
/// loading its model, or running (`fraction` 0 to 1 when the engine says).
#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    pub state: JobState,
    pub stage: Option<String>,
    pub fraction: Option<f64>,
    pub ahead: Option<usize>,
}

/// An output the stream announces, before its bytes.
#[derive(Debug, Clone, PartialEq)]
pub struct OutputHead {
    /// Its place among the outputs the job made, from 0.
    pub index: usize,
    /// The job's name for it (`vocals.wav`, `score-1.abc`).
    pub name: String,
    pub filename: String,
    pub content_type: String,
    /// The size the router says it is (`X-AI-Output-Meta`), when it says.
    pub bytes: Option<u64>,
}

/// Where an output is written: a file the caller made, how much may go in it,
/// and what the bytes must be.
pub struct Place {
    pub file: std::fs::File,
    /// The file's path: where it is removed from when the job does not end well.
    pub path: PathBuf,
    pub cap: u64,
    pub shape: Option<OutputShape>,
}

/// What a caller tells of itself to [`run`].
pub trait JobSink {
    /// The job's state changed. Quick: no waiting.
    fn progress(&mut self, _update: &Progress) {}

    /// Where `head` is written; `None` leaves it out (the router's output is
    /// dropped unread). `Err` ends the job.
    fn open(&mut self, head: &OutputHead) -> Result<Option<Place>, JobFault>;
}

/// An output of a job that ended well, written.
#[derive(Debug, Clone, PartialEq)]
pub struct Written {
    pub head: OutputHead,
    pub path: PathBuf,
    pub bytes: u64,
}

/// A job that ended well.
#[derive(Debug, Default)]
pub struct Finished {
    pub outputs: Vec<Written>,
    /// What the job says of how it went (`truncated`, `partial_failed`).
    pub warnings: Vec<String>,
}

/// Why a job did not give its outputs.
#[derive(Debug)]
pub enum JobFault {
    /// The caller's cancel came.
    Cancelled,
    /// The job did not end in the time the caller gave it.
    TimedOut,
    /// The request was refused, or the stream broke: the router's own word.
    Router(Error),
    /// The job failed: the router's code (`engine_failed`, `router_restarted`, ...).
    Failed { code: String },
    /// An output is larger than its room (or than it says it is).
    TooLarge { name: String },
    /// An output is not the kind of bytes it says it is.
    NotWhatItSays { name: String },
    /// An output is not the size the router said.
    WrongSize { name: String },
    /// The input could not be read, or an output could not be written.
    Disk,
    /// The caller's own refusal, with the code it gives.
    Refused(String),
}

/// How long the router may be silent is the client's (`ai_router_client::jobs`):
/// the router says it is alive every 15 seconds.
///
/// Run `request` (in the class it names), reading `input` when there is one, and
/// write what it makes where `sink` says. Ends when the job does, `limit` is
/// over, or `cancel` is; in each of the last two, and on a failure, the job is
/// ended at the router (its stream is dropped) and what was written is removed.
pub async fn run(client: &RouterClient, request: &JobRequest, input: Option<InputFile<'_>>, sink: &mut impl JobSink, limit: Duration, cancel: Option<&CancellationToken>) -> Result<Finished, JobFault> {
    let mut written: Vec<Written> = Vec::new();
    let mut warnings = Vec::new();
    let ended = {
        let work = drive(client, request, input, sink, &mut written, &mut warnings);
        tokio::select! {
            ended = tokio::time::timeout(limit, work) => ended.unwrap_or(Err(JobFault::TimedOut)),
            _ = cancelled(cancel) => Err(JobFault::Cancelled),
        }
    };
    match ended {
        Ok(()) => Ok(Finished { outputs: written, warnings }),
        Err(fault) => {
            for output in &written {
                let _ = std::fs::remove_file(&output.path);
            }
            Err(fault)
        }
    }
}

async fn cancelled(cancel: Option<&CancellationToken>) {
    match cancel {
        Some(cancel) => cancel.cancelled().await,
        None => std::future::pending().await,
    }
}

async fn drive(client: &RouterClient, request: &JobRequest, input: Option<InputFile<'_>>, sink: &mut impl JobSink, written: &mut Vec<Written>, warnings: &mut Vec<String>) -> Result<(), JobFault> {
    let mut inputs = Vec::new();
    if let Some(file) = input {
        let opened = tokio::fs::File::open(file.path).await.map_err(|_| JobFault::Disk)?;
        let body = reqwest::Body::wrap_stream(crate::services::zip::file_chunks(opened, None));
        inputs.push(JobInput::input(file.filename, file.content_type, body));
    }
    let mut events = client.job(request, inputs);
    let mut seen = 0usize;
    loop {
        let Some(event) = events.next().await else {
            // The client says a stream that ended before the job did; this is a stream that ended with nothing.
            return Err(JobFault::Failed { code: "router_restarted".to_string() });
        };
        match event.map_err(JobFault::Router)? {
            JobEvent::Progress { state, stage, progress, ahead } => sink.progress(&Progress { state, stage, fraction: progress, ahead }),
            JobEvent::Heartbeat => {}
            JobEvent::Warning { code } => warnings.push(code),
            JobEvent::Done => return Ok(()),
            JobEvent::Failed { code, .. } => {
                // The code only: the router's message may name what it was given.
                tracing::warn!(code = %code, "a job of AI-Router's failed");
                return Err(JobFault::Failed { code });
            }
            JobEvent::Output { name, filename, content_type, meta, mut body } => {
                let head = OutputHead { index: seen, name, filename, content_type, bytes: meta.get("bytes").and_then(serde_json::Value::as_u64) };
                seen += 1;
                // Not wanted: the body is dropped unread, and the client goes on to the next event.
                let Some(place) = sink.open(&head)? else { continue };
                written.push(Written { head: head.clone(), path: place.path.clone(), bytes: 0 });
                if head.bytes.is_some_and(|bytes| bytes > place.cap) {
                    return Err(JobFault::TooLarge { name: head.name });
                }
                let mut file = tokio::fs::File::from_std(place.file);
                let (mut total, mut first) = (0u64, Vec::with_capacity(16));
                while let Some(part) = body.next().await {
                    let part = part.map_err(JobFault::Router)?;
                    total += part.len() as u64;
                    if total > place.cap {
                        return Err(JobFault::TooLarge { name: head.name });
                    }
                    if first.len() < 16 {
                        first.extend_from_slice(&part[..part.len().min(16 - first.len())]);
                    }
                    file.write_all(&part).await.map_err(|_| JobFault::Disk)?;
                }
                file.flush().await.map_err(|_| JobFault::Disk)?;
                if place.shape.is_some_and(|shape| !shape.accepts(&head.content_type, &first)) {
                    return Err(JobFault::NotWhatItSays { name: head.name });
                }
                if head.bytes.is_some_and(|bytes| bytes != total) {
                    return Err(JobFault::WrongSize { name: head.name });
                }
                if let Some(last) = written.last_mut() {
                    last.bytes = total;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::user_jobs::fake_router::{Behavior, FakeRouter};
    use ai_router_client::jobs::JobKind;
    use ai_router_client::LeaseClass;

    /// A sink that writes each output into `dir` under its name, to the room
    /// `cap`, and keeps what it was told.
    struct Dir {
        dir: PathBuf,
        cap: u64,
        shape: Option<OutputShape>,
        only: Option<&'static str>,
        told: Vec<Progress>,
    }

    impl Dir {
        fn new(dir: &Path) -> Self {
            Self { dir: dir.to_path_buf(), cap: 1 << 20, shape: None, only: None, told: Vec::new() }
        }
    }

    impl JobSink for Dir {
        fn progress(&mut self, update: &Progress) {
            self.told.push(update.clone());
        }

        fn open(&mut self, head: &OutputHead) -> Result<Option<Place>, JobFault> {
            if self.only.is_some_and(|only| only != head.name) {
                return Ok(None);
            }
            let path = self.dir.join(&head.name);
            let file = std::fs::File::create(&path).map_err(|_| JobFault::Disk)?;
            Ok(Some(Place { file, path, cap: self.cap, shape: self.shape }))
        }
    }

    fn a_dir() -> crate::common::scratch::ScratchPath {
        crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-router-jobs").unwrap()
    }

    fn files_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().to_string()).collect();
        names.sort();
        names
    }

    /// A job's input goes in the request, its outputs come back into the files
    /// the sink made, and what the job says on the way is told.
    #[tokio::test]
    async fn the_input_goes_in_and_the_outputs_come_into_files() {
        let router = FakeRouter::start().await;
        let dir = a_dir();
        let input = dir.path().join("in.wav");
        std::fs::write(&input, ai_contract::testing::wav_bytes(100)).unwrap();
        let out = dir.path().join("out");
        std::fs::create_dir(&out).unwrap();
        let mut sink = Dir::new(&out);
        sink.shape = Some(OutputShape::Audio);
        let mut request = JobRequest::new(JobKind::Separation);
        request.class = Some(LeaseClass::UserJob);
        let done = run(&router.client(), &request, Some(InputFile { path: &input, filename: "in.wav", content_type: "audio/wav" }), &mut sink, Duration::from_secs(30), None).await.unwrap();
        assert_eq!(done.outputs.iter().map(|output| output.head.name.as_str()).collect::<Vec<_>>(), ["vocals.wav", "instrumental.wav"]);
        assert!(done.outputs.iter().all(|output| output.bytes > 0 && std::fs::metadata(&output.path).unwrap().len() == output.bytes));
        assert_eq!(router.uploads(), [std::fs::read(&input).unwrap()], "the input is in the request");
        assert_eq!(router.last("jobs").unwrap().class.as_deref(), Some("user_job"));
        assert!(sink.told.iter().any(|update| update.state == JobState::Running), "{:?}", sink.told);
    }

    /// An output the sink does not want is not written, and the next is.
    #[tokio::test]
    async fn an_output_left_out_is_dropped_unread() {
        let router = FakeRouter::start().await;
        let dir = a_dir();
        let mut sink = Dir::new(dir.path());
        sink.only = Some("instrumental.wav");
        let done = run(&router.client(), &JobRequest::new(JobKind::Separation), None, &mut sink, Duration::from_secs(30), None).await.unwrap();
        assert_eq!(done.outputs.len(), 1);
        assert_eq!(files_in(dir.path()), ["instrumental.wav"]);
    }

    /// A job that fails after it made outputs leaves none of them; one whose
    /// output is past its room, or not what it says, ends too.
    #[tokio::test]
    async fn what_a_job_that_does_not_end_well_wrote_is_removed() {
        let router = FakeRouter::start().await;
        let dir = a_dir();
        router.set(Behavior { fail_code: Some("engine_failed"), ..Behavior::default() });
        let fault = run(&router.client(), &JobRequest::new(JobKind::Separation), None, &mut Dir::new(dir.path()), Duration::from_secs(30), None).await.unwrap_err();
        assert!(matches!(&fault, JobFault::Failed { code } if code == "engine_failed"), "{fault:?}");
        assert!(files_in(dir.path()).is_empty(), "the outputs came before the failure and are gone");

        router.set(Behavior::default());
        let mut small = Dir::new(dir.path());
        small.cap = 100;
        let fault = run(&router.client(), &JobRequest::new(JobKind::Separation), None, &mut small, Duration::from_secs(30), None).await.unwrap_err();
        assert!(matches!(fault, JobFault::TooLarge { .. }), "{fault:?}");
        assert!(files_in(dir.path()).is_empty());

        router.set(Behavior { outputs: Some(vec![("a.wav".to_string(), "audio/wav".to_string(), b"not a wav at all".to_vec())]), ..Behavior::default() });
        let mut shaped = Dir::new(dir.path());
        shaped.shape = Some(OutputShape::Wav);
        let fault = run(&router.client(), &JobRequest::new(JobKind::Separation), None, &mut shaped, Duration::from_secs(30), None).await.unwrap_err();
        assert!(matches!(fault, JobFault::NotWhatItSays { .. }), "{fault:?}");
        assert!(files_in(dir.path()).is_empty());
    }

    /// What the router refuses before it starts is the router's own word; a cancel
    /// ends the job at the router (the stream is dropped) and leaves nothing.
    #[tokio::test]
    async fn a_refusal_is_the_routers_and_a_cancel_ends_the_job() {
        let router = FakeRouter::start().await;
        let dir = a_dir();
        router.set(Behavior { refuse_jobs: Some((403, "jobs_not_allowed")), ..Behavior::default() });
        let fault = run(&router.client(), &JobRequest::new(JobKind::Music), None, &mut Dir::new(dir.path()), Duration::from_secs(30), None).await.unwrap_err();
        assert!(matches!(&fault, JobFault::Router(error) if error.code() == Some("jobs_not_allowed")), "{fault:?}");

        router.set(Behavior { hold_job_answer: true, ..Behavior::default() });
        let cancel = CancellationToken::new();
        let client = router.client();
        let request = JobRequest::new(JobKind::Music);
        let mut sink = Dir::new(dir.path());
        let running = run(&client, &request, None, &mut sink, Duration::from_secs(30), Some(&cancel));
        let cancelling = async {
            router.job_made().await;
            cancel.cancel();
        };
        let (fault, ()) = tokio::join!(running, cancelling);
        assert!(matches!(fault.unwrap_err(), JobFault::Cancelled));
        assert!(files_in(dir.path()).is_empty());
    }

    /// A job that is not over in the time it was given is ended.
    #[tokio::test]
    async fn a_job_that_takes_too_long_is_ended() {
        let router = FakeRouter::start().await;
        router.set(Behavior { hold_job_answer: true, ..Behavior::default() });
        let dir = a_dir();
        let fault = run(&router.client(), &JobRequest::new(JobKind::Music), None, &mut Dir::new(dir.path()), Duration::from_millis(200), None).await.unwrap_err();
        assert!(matches!(fault, JobFault::TimedOut), "{fault:?}");
    }
}

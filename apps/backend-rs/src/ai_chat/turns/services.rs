//! What a turn's tools ask of AI-Router (chat-product-split-2026-11-07.md section
//! 2 and C3): its services, for the AI-Router token bound to the chat token, through
//! AI-Router's public API alone (`ai-router-client`). The models, the GPUs and
//! their order are AI-Router's; the chat asks and waits.
//!
//! - **What the token may use** is what the round last heard AI-Router say when
//!   the turn began (`GET /v1/capabilities`, `liveness`): a tool of a service the
//!   token may not use, or that AI-Router has not found up, is not offered
//!   (`ChatReach::router_service`).
//! - **Its places.** AI-Router counts the token's calls at once in a class, and a
//!   job's while it runs; a tool's call takes a place among the turns' calls of the
//!   same AI-Router token first (`Turns::router_places`), as a step of the model
//!   does, so none of them is refused in the middle of a turn.
//! - **The files.** AI-Router holds none (ai-chat-move-back-c8-2026-11-20.md): a
//!   job's input goes in its request, streamed from the disk, and what it makes
//!   comes back in the answer, written part by part into the chat's own store
//!   (`services::router_jobs`, the one caller of jobs, which the files' jobs
//!   share). A turn that is stopped drops the request, which ends the job there.
//! - **What is said.** The model and the logs are told AI-Router's code alone
//!   ([`RouterFailure`]): never its message, an address, a file's name or what
//!   it holds.

use ai_contract::lease::LeaseClass;
use crate::services::router_jobs::{self, InputFile, JobFault, JobSink};
use ai_router_client::jobs::JobRequest;
use ai_router_client::search::{SearchAnswer, SearchRequest};
use ai_router_client::services::{CutOutput, GeneratedImage, ImageRequest, SpeechRequest, Transcription, Upload};
use ai_router_client::{Availability, CallOptions, Capabilities, Error, Reach, RouterClient, ServiceKind};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// How long a job is waited for.
pub const JOB_TIMEOUT: Duration = Duration::from_secs(60 * 60);

/// The most outputs of one job that are taken in (a separation's stems, a pair of
/// songs and their scores).
pub const JOB_OUTPUTS_MAX: usize = 16;

/// The most of one generated picture that is taken (AI-Router answers the PNG's
/// bytes in its JSON, which its client reads to 64 MiB in all).
pub const PICTURE_MAX_BYTES: usize = 32 << 20;

/// What a turn's tools reach of AI-Router: its client with the AI-Router token
/// bound to the chat token, what the round last heard AI-Router say the token may
/// use when the turn began, the places of the token's calls and the class the
/// turn asks for.
pub struct RouterSide {
    client: RouterClient,
    capabilities: Arc<Capabilities>,
    places: Arc<Semaphore>,
    class: LeaseClass,
}

// The client carries the AI-Router token: it is not printed.
impl std::fmt::Debug for RouterSide {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RouterSide").field("class", &self.class).finish_non_exhaustive()
    }
}

/// Why AI-Router did not do what a tool asked, as the model is told it: the code
/// AI-Router gave (`files_full`, `rate_limited`, `engine_failed`, ...), or the
/// chat's own word when no answer came (`router_unavailable`), and whether trying
/// again later may do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouterFailure {
    pub code: String,
    pub temporary: bool,
}

impl RouterFailure {
    fn of(error: &Error) -> Self {
        let code = match error {
            // AI-Router's code when it is one (`ai_harness::plain_code`), else the status.
            Error::Status { status, code, .. } => ai_harness::plain_code(code).map(str::to_string).unwrap_or_else(|| format!("http_{status}")),
            Error::Unreachable(_) => "router_unavailable".to_string(),
            Error::Unreadable(_) => "unreadable_answer".to_string(),
        };
        // The status and the code: not the error's text, which may name the address.
        tracing::warn!(status = error.status(), code = %code, unreachable = error.is_unreachable(), "AI-Router did not do what a tool asked");
        Self { code, temporary: error.is_temporary() }
    }

    fn own(code: &str, temporary: bool) -> Self {
        Self { code: code.to_string(), temporary }
    }

    /// What a job that failed or was cut says: AI-Router's code when it is one,
    /// else the chat's own word for it. Never AI-Router's message.
    pub fn of_job(fault: &JobFault) -> Self {
        match fault {
            JobFault::Router(error) => Self::of(error),
            JobFault::Failed { code } => {
                let code = ai_harness::plain_code(code).unwrap_or("job_failed").to_string();
                tracing::warn!(code = %code, "a job of AI-Router's failed");
                // The router stopped meanwhile: another try may do.
                Self { temporary: code == "router_restarted", code }
            }
            JobFault::Cancelled => Self::own("cancelled", false),
            JobFault::TimedOut => Self::own("job_timed_out", false),
            JobFault::TooLarge { .. } => Self::own("output_too_large", false),
            JobFault::NotWhatItSays { .. } | JobFault::WrongSize { .. } => Self::own("unreadable_answer", false),
            JobFault::Disk => Self::own("no_room_to_write", false),
            JobFault::Refused(code) => Self::own(ai_harness::plain_code(code).unwrap_or("job_failed"), false),
        }
    }

    /// What the model reads: the code, and nothing of AI-Router's message.
    pub fn told(&self) -> String {
        format!("AI-Router でできませんでした ({})", self.code)
    }
}

impl RouterSide {
    pub fn new(client: RouterClient, capabilities: Arc<Capabilities>, places: Arc<Semaphore>, class: LeaseClass) -> Self {
        Self { client, capabilities, places, class }
    }

    /// What AI-Router last said the token may use, when the turn began (heard by
    /// the round: nothing here asks it).
    pub fn said(&self) -> &Capabilities {
        &self.capabilities
    }

    /// The places of the token's calls in the class the turn is served in, which
    /// the turn's model steps take too.
    pub fn places(&self) -> Arc<Semaphore> {
        self.places.clone()
    }

    /// Whether the token may use `kind` and AI-Router found a row of it up. One
    /// AI-Router has not asked yet (`unknown`) is not offered: what is not known is
    /// not offered (C6), where AI-Router's own reading would try it
    /// (`Availability::answers`).
    pub fn answers(&self, kind: ServiceKind) -> bool {
        self.capabilities.service(kind).is_some_and(|service| service.state == Availability::Up)
    }

    /// Whether AI-Router found a row of the engine `service` (`music-gen`,
    /// `yue2-turbo`) the token may use up (not merely not found down, as
    /// `Capabilities::engine_answers` reads it).
    pub fn engine_answers(&self, service: &str) -> bool {
        self.capabilities.rows.iter().any(|row| row.service == service && row.state == Reach::Up)
    }

    /// Whether the token may ask for jobs (`POST /v1/jobs`: a song, a video, a 3D
    /// model, an upscale, a separation).
    pub fn runs_jobs(&self) -> bool {
        self.capabilities.token.jobs
    }

    /// A place among the calls of the token in the turn's class, waited for. A turn
    /// stopped meanwhile drops the wait and sends nothing.
    async fn place(&self) -> OwnedSemaphorePermit {
        // The semaphore is never closed: an error would be a place for nobody.
        self.places.clone().acquire_owned().await.expect("the places of an AI-Router token are never closed")
    }

    fn options(&self) -> CallOptions {
        CallOptions::class(self.class)
    }

    /// The transcription of a recording given as its bytes (`POST
    /// /v1/audio/transcriptions`), with the times of its parts. AI-Router keeps
    /// what it made of the same content and does not make it again.
    pub async fn transcribe(&self, name: &str, bytes: Vec<u8>) -> Result<Transcription, RouterFailure> {
        let _place = self.place().await;
        self.client.transcribe(Upload::bytes(name, bytes), None, &self.options()).await.map_err(|error| RouterFailure::of(&error))
    }

    /// Pictures made from `request` (`POST /v1/images/generations`), as their PNG
    /// bytes: AI-Router keeps nothing of them.
    pub async fn pictures(&self, request: &ImageRequest<'_>) -> Result<Vec<Vec<u8>>, RouterFailure> {
        let _place = self.place().await;
        let made = self.client.generate_images(request, &self.options()).await.map_err(|error| RouterFailure::of(&error))?;
        // No more than were asked for, whatever AI-Router answers.
        made.into_iter()
            .take(request.count as usize)
            .map(|picture| match picture {
                GeneratedImage::Png(bytes) if bytes.len() <= PICTURE_MAX_BYTES => Ok(bytes),
                GeneratedImage::Png(_) => Err(RouterFailure::own("picture_too_large", false)),
            })
            .collect()
    }

    /// `request.input` said aloud (`POST /v1/audio/speech`), as the WAV's bytes: AI-Router
    /// keeps nothing of it. Past AI-Router's own limit for a reply it is not taken
    /// (what the bytes are is the tool's to check).
    pub async fn speech(&self, request: &SpeechRequest<'_>) -> Result<Vec<u8>, RouterFailure> {
        let _place = self.place().await;
        let bytes = self.client.speech(request, &self.options()).await.map_err(|error| RouterFailure::of(&error))?;
        if bytes.len() as u64 > ai_contract::engine::SPEECH_MAX_BYTES {
            return Err(RouterFailure::own("speech_too_large", false));
        }
        Ok(bytes)
    }

    /// The picture `name` (its bytes) with its background taken away (`POST
    /// /v1/images/background-removal`), as the PNG's bytes: AI-Router keeps nothing of
    /// it. The client takes only a PNG; what is no larger than `cap` is taken
    /// (the room the tool writes it into).
    pub async fn remove_background(&self, name: &str, bytes: Vec<u8>, model: Option<&str>, output: CutOutput, cap: u64) -> Result<Vec<u8>, RouterFailure> {
        let _place = self.place().await;
        let cut = self.client.remove_background(Upload::bytes(name, bytes), model, output, None, &self.options()).await.map_err(|error| RouterFailure::of(&error))?;
        if cut.len() as u64 > cap {
            return Err(RouterFailure::own("output_too_large", false));
        }
        Ok(cut)
    }

    /// A job (`POST /v1/jobs`) asked for in the turn's class and waited for until
    /// it is done, or [`JOB_TIMEOUT`]. Its place is held while it runs: AI-Router
    /// counts a running job among the token's calls. `input` goes in the request
    /// and what the job makes is written where `sink` says (`services::router_jobs`);
    /// a turn that is stopped drops the request, which ends the job.
    pub async fn run_job(&self, mut request: JobRequest, input: Option<InputFile<'_>>, sink: &mut impl JobSink) -> Result<router_jobs::Finished, RouterFailure> {
        request.class = Some(self.class);
        let _place = self.place().await;
        router_jobs::run(&self.client, &request, input, sink, JOB_TIMEOUT, None).await.map_err(|fault| RouterFailure::of_job(&fault))
    }
}

#[async_trait::async_trait]
impl ai_harness::RouterSearch for RouterSide {
    async fn search(&self, request: &SearchRequest) -> Result<SearchAnswer, String> {
        let _place = self.place().await;
        self.client.search_answer(request, &self.options()).await.map_err(|error| RouterFailure::of(&error).code)
    }
}

/// What a job's state is as the `tool_progress` event of its call: the state in
/// the screen's codes (`queued`, `loading`, `running`) and how many are ahead of a
/// queued one, and `message`, which is only what the job says while it runs
/// (`42%`, `42% working`): a queued or loading job says none, whatever stage the
/// router names (its words are not the screen's).
pub fn job_progress_event(call_id: &str, update: &router_jobs::Progress) -> serde_json::Value {
    use router_jobs::JobState;
    let stage = update.stage.as_deref().map(str::trim).filter(|stage| !stage.is_empty());
    let (state, message) = match update.state {
        JobState::Queued => ("queued", String::new()),
        JobState::Loading => ("loading", String::new()),
        JobState::Running => (
            "running",
            match update.fraction.filter(|fraction| fraction.is_finite()) {
                Some(fraction) => {
                    let percent = (fraction.clamp(0.0, 1.0) * 100.0).round() as u32;
                    match stage {
                        Some(stage) => format!("{percent}% {stage}"),
                        None => format!("{percent}%"),
                    }
                }
                None => stage.unwrap_or_default().to_string(),
            },
        ),
    };
    let mut event = serde_json::json!({"type": "tool_progress", "call_id": call_id, "message": message, "state": state});
    if let Some(ahead) = update.ahead.filter(|_| update.state == JobState::Queued) {
        event["ahead"] = serde_json::json!(ahead);
    }
    event
}

#[cfg(test)]
mod tests {
    use super::*;
    use router_jobs::{JobState, Progress};

    /// A job's state reaches the screen as codes, not sentences: queued with how
    /// many are ahead, loading, and running with what the job says of itself.
    #[test]
    fn a_jobs_state_is_told_to_the_screen_as_codes() {
        let said = |state, stage: Option<&str>, fraction, ahead| job_progress_event("c1", &Progress { state, stage: stage.map(str::to_string), fraction, ahead });
        assert_eq!(said(JobState::Queued, Some("queued"), None, Some(2)), serde_json::json!({"type": "tool_progress", "call_id": "c1", "message": "", "state": "queued", "ahead": 2}));
        assert_eq!(said(JobState::Queued, None, None, None), serde_json::json!({"type": "tool_progress", "call_id": "c1", "message": "", "state": "queued"}), "the first, with none counted");
        assert_eq!(said(JobState::Loading, Some("loading"), None, Some(1)), serde_json::json!({"type": "tool_progress", "call_id": "c1", "message": "", "state": "loading"}), "a loading model has no one ahead");
        assert_eq!(said(JobState::Running, Some("生成中"), Some(0.426), None)["message"], "43% 生成中");
        // TRELLIS.2 says its stage and how far it is (generate_3d_hq, issue #18), as AI-Router passes them on.
        assert_eq!(said(JobState::Running, Some("sparse_structure"), Some(0.12), None)["message"], "12% sparse_structure");
        assert_eq!(said(JobState::Running, Some("bake"), None, None)["message"], "bake");
        assert_eq!(said(JobState::Running, None, Some(1.0), None)["message"], "100%");
        assert_eq!(said(JobState::Running, None, None, None)["message"], "");
        assert_eq!(said(JobState::Running, None, Some(0.5), Some(3)).get("ahead"), None, "only a queued job counts those ahead");
    }

    /// What a job that did not end well says is AI-Router's code when it is
    /// one, and the chat's own word when it is not; the router stopping is the
    /// one a second try may mend.
    #[test]
    fn a_job_that_did_not_end_well_says_a_code() {
        let said = |fault: JobFault| {
            let failure = RouterFailure::of_job(&fault);
            (failure.code, failure.temporary)
        };
        assert_eq!(said(JobFault::Failed { code: "engine_failed".into() }), ("engine_failed".to_string(), false));
        assert_eq!(said(JobFault::Failed { code: "router_restarted".into() }), ("router_restarted".to_string(), true));
        assert_eq!(said(JobFault::Failed { code: "has an address http://x/".into() }), ("job_failed".to_string(), false));
        assert_eq!(said(JobFault::TooLarge { name: "a.wav".into() }).0, "output_too_large");
        assert_eq!(said(JobFault::TimedOut).0, "job_timed_out");
    }
}

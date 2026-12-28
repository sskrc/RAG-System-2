//! The RAG index's stages for the shared runner (`workers::stage_batch`):
//! what each stage's window is asked for, and the batches themselves
//! (captions, OCR, transcription), which go to AI-Router under it.

use super::*;
use crate::workers::stage_batch::{fail_batch, StageProcessor, StageWork, WindowTurn};
use ai_router_client::windows::WindowWork;
use ai_router_client::{Capabilities, Reach, ServiceKind};

/// The kind of service a stage runs on. Captions are an LLM's.
fn kind_of(stage: Stage) -> ServiceKind {
    match stage {
        Stage::Caption => ServiceKind::Llm,
        Stage::Ocr => ServiceKind::Ocr,
        Stage::Transcription => ServiceKind::Whisper,
        Stage::Face => ServiceKind::Faces,
        Stage::Clip => ServiceKind::Clip,
    }
}

/// Whether the stage's switch is on: an off stage needs no service, so its
/// batch completes with a disabled result rather than waiting for a server
/// nobody is running.
fn switched_on(flags: &RemoteFlags, stage: Stage) -> bool {
    match stage {
        Stage::Ocr => flags.settings.yomitoku_ocr_enabled,
        Stage::Caption => flags.settings.image_ai_processing_enabled,
        Stage::Transcription => flags.settings.whisper_transcription_enabled,
        Stage::Face | Stage::Clip => true,
    }
}

/// What a window is asked for to run `stage`, from what the router said the
/// token has.
///
/// The router's rows are the token's. A row that answers is asked first; the
/// router decides when and for how long it is loaded. Captions are the one
/// stage with a choice of model: the settings' `ai_assignments.caption`, ids of
/// the router's own models (a row or a bundle), the first that is not found down
/// and takes images (`caption_work`).
pub(super) fn stage_work(flags: &RemoteFlags, stage: Stage) -> StageWork {
    if !switched_on(flags, stage) {
        return StageWork::NoRow;
    }
    let Some(capabilities) = &flags.capabilities else {
        return StageWork::Down;
    };
    if stage == Stage::Caption {
        return caption_work(flags, capabilities);
    }
    let mut rows = capabilities.rows_of(kind_of(stage)).peekable();
    if rows.peek().is_none() {
        return StageWork::NoRow;
    }
    match rows.find(|row| row.state != Reach::Down) {
        Some(row) => StageWork::Window(WindowWork::Row(row.id.clone())),
        None => StageWork::Down,
    }
}

/// The models the captions are assigned to, as the router has them
/// (`services::assignments`): what `ai_assignments.caption` saves, an id of the
/// router's `/v1/models` (a row or a bundle), else the default. Empty while the
/// router has said nothing.
pub(super) fn caption_models(flags: &RemoteFlags) -> Vec<String> {
    crate::services::assignments::for_work(crate::common::ai_backends::Purpose::Caption, &flags.settings.ai_assignments, flags.capabilities.as_ref())
}

/// The caption model: the first of the assigned that the router has up and
/// that reads images. It is named to the window as it is saved; the router
/// resolves a bundle to one of its rows, and the window says which.
fn caption_work(flags: &RemoteFlags, capabilities: &Capabilities) -> StageWork {
    if crate::workers::rag_index_state::captions_off(&flags.settings) {
        return StageWork::NoRow;
    }
    let ids = caption_models(flags);
    let listed = crate::services::assignments::models(capabilities);
    match crate::services::assignments::first_answering(&ids, &listed) {
        Some(id) => StageWork::Window(WindowWork::Model(id)),
        None => {
            if ids.is_empty() {
                tracing::warn!("no model of AI-Router's can caption (none is assigned, and none is a row off the hosted APIs); the captions wait");
            }
            StageWork::Down
        }
    }
}

/// The caption row a window holds, as the batch reports it.
pub(super) fn active_caption(flags: &RemoteFlags, row: &str) -> Option<ActiveCaption> {
    let info = flags.capabilities.as_ref()?.rows_of(ServiceKind::Llm).find(|info| info.id == row)?;
    Some(ActiveCaption { row: info.id.clone(), model: info.model.clone().unwrap_or_else(|| info.id.clone()), external: info.external })
}

/// Whether AI-Router answers for `kind` now: the router, and a row of it that
/// is not down. Asked after a call failed, to tell a service that is away from
/// an image it cannot read.
pub(super) async fn router_answers(flags: &RemoteFlags, kind: ServiceKind) -> bool {
    let Some(router) = &flags.router else {
        return false;
    };
    // The window was asked back, maybe while the call waited for a place
    // (`index_router::with_a_place`): it goes again under the next one.
    if must_stop(flags) {
        return false;
    }
    matches!(tokio::time::timeout(Duration::from_secs(5), router.capabilities()).await, Ok(Ok(capabilities)) if capabilities.answers(kind))
}

/// The RAG stages, as the runner sees them: one per pass of the loop, with
/// the settings of that pass.
pub(super) struct RagStages {
    pub(super) backend: BackendClient,
    pub(super) flags: RemoteFlags,
}

#[async_trait::async_trait]
impl StageProcessor for RagStages {
    fn name(&self) -> &'static str {
        "RAG index worker"
    }

    fn router(&self) -> Option<ai_router_client::RouterClient> {
        self.flags.router.clone()
    }

    fn work(&self, stage: Stage) -> StageWork {
        stage_work(&self.flags, stage)
    }

    /// No row checked for captions is indexing without them, a setting and
    /// not a failure (llm-model-rows-2026-09-20.md). A video's words without
    /// a whisper row are what whisper switched off gives: its subtitle track,
    /// read with no model (PA-92); the switch is off in `in_effect`, so the
    /// batch asks no service (ai-feature-availability-2026-10-27.md). OCR
    /// switched off reports its disabled result; OCR with no row has no
    /// service: its tasks are left from before the row went, and end here
    /// (AR-40).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>) {
        match stage {
            Stage::Caption => {
                let mut flags = self.flags.clone();
                flags.active_caption = None;
                process_caption_batch(&self.backend, &batch, &flags).await;
            }
            Stage::Transcription => process_whisper_batch(&self.backend, &batch, &self.flags).await,
            Stage::Ocr if !self.flags.settings.yomitoku_ocr_enabled => process_yomitoku_batch(&self.backend, &batch, &self.flags).await,
            Stage::Ocr | Stage::Face | Stage::Clip => {
                tracing::error!(%stage, "the router has no row for the stage; failing the batch");
                fail_batch(&self.backend, &batch, &format!("AI-Router has no row for {stage}")).await;
            }
        }
    }

    async fn run(&self, stage: Stage, turn: std::sync::Arc<WindowTurn>, batch: Vec<Task>) {
        let mut flags = self.flags.clone();
        if stage == Stage::Caption {
            flags.active_caption = active_caption(&self.flags, turn.row());
        }
        flags.turn = Some(turn);
        match stage {
            Stage::Caption => process_caption_batch(&self.backend, &batch, &flags).await,
            Stage::Ocr => process_yomitoku_batch(&self.backend, &batch, &flags).await,
            Stage::Transcription => process_whisper_batch(&self.backend, &batch, &flags).await,
            Stage::Face | Stage::Clip => {}
        }
    }
}



#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::fake_router::{capabilities, FakeRouter, TOKEN};
    use crate::services::index_router::HeldWindow;
    use ai_router_client::windows::Demand;

    /// Flags as the index worker has them: every switch on, the router's answer
    /// as given, the captions assigned to the models as named (`None`: nothing is
    /// assigned, the default).
    fn flags(answer: Value, assigned: Option<&[&str]>) -> RemoteFlags {
        RemoteFlags {
            settings: crate::common::settings::Settings {
                image_ai_processing_enabled: true,
                yomitoku_ocr_enabled: true,
                whisper_transcription_enabled: true,
                ai_assignments: crate::common::ai_backends::AiAssignments { caption: assigned.map(|ids| ids.iter().map(|id| id.to_string()).collect()), ..Default::default() },
                ..Default::default()
            },
            capabilities: serde_json::from_value(answer).ok(),
            ..Default::default()
        }
    }

    fn what(work: StageWork) -> String {
        match work {
            StageWork::Window(WindowWork::Row(row)) => format!("row {row}"),
            StageWork::Window(WindowWork::Model(model)) => format!("model {model}"),
            StageWork::NoRow => "no row".to_string(),
            StageWork::Down => "down".to_string(),
        }
    }

    /// A stage's window is asked for the router's row of its kind. A row
    /// found down holds the work back; none at all, or the stage switched
    /// off, is the worker's to deal with; with no answer of the router yet the
    /// work waits.
    #[test]
    fn a_stage_asks_for_the_row_of_its_kind() {
        let answer = capabilities(&[("ocr", "yomitoku", None), ("whisper", "whisper", None), ("llm", "gemma", Some("gemma4:e4b"))]);
        let on = flags(answer.clone(), Some(&["gemma"]));
        assert_eq!(what(stage_work(&on, Stage::Ocr)), "row yomitoku");
        assert_eq!(what(stage_work(&on, Stage::Transcription)), "row whisper");
        assert_eq!(what(stage_work(&on, Stage::Face)), "no row", "the token has no faces");

        let mut off = flags(answer.clone(), Some(&["gemma"]));
        off.settings.yomitoku_ocr_enabled = false;
        assert_eq!(what(stage_work(&off, Stage::Ocr)), "no row", "switched off: no model, no window");

        let mut down = answer.clone();
        down["rows"][0]["state"] = json!("down");
        assert_eq!(what(stage_work(&flags(down, None), Stage::Ocr)), "down");
        assert_eq!(what(stage_work(&flags(json!(null), None), Stage::Ocr)), "down", "the router has not answered");
    }

    /// The caption model is the first the assignment names that the router has,
    /// up and reading images (a row, a bundle too, named as saved); an old id the
    /// router lacks is passed over, and none left is the default.
    #[test]
    fn the_caption_model_is_one_the_assignment_names_and_the_router_has() {
        let rows = |state: &str, images: bool| {
            let mut answer = capabilities(&[("llm", "gemma", Some("gemma4:e4b")), ("llm", "text-only", None)]);
            answer["rows"][0]["state"] = json!(state);
            answer["rows"][1]["images"] = json!(images);
            // A bundle of rows is one row to a caller.
            answer["rows"].as_array_mut().unwrap().push(json!({"id": "pair", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "label": "Pair", "images": true}));
            answer
        };
        assert_eq!(what(stage_work(&flags(rows("up", true), Some(&["gemma"])), Stage::Caption)), "model gemma");
        assert_eq!(what(stage_work(&flags(rows("up", true), Some(&["unknown", "gemma"])), Stage::Caption)), "model gemma", "an id the router does not have is passed over");
        assert_eq!(what(stage_work(&flags(rows("down", true), Some(&["gemma"])), Stage::Caption)), "down");
        assert_eq!(what(stage_work(&flags(rows("down", true), Some(&["gemma", "pair"])), Stage::Caption)), "model pair", "the first that answers");
        assert_eq!(what(stage_work(&flags(rows("up", true), Some(&["text-only"])), Stage::Caption)), "model text-only");
        assert_eq!(what(stage_work(&flags(rows("up", false), Some(&["text-only"])), Stage::Caption)), "model gemma", "a model that does not read images is passed over: the default");
        assert_eq!(what(stage_work(&flags(rows("up", true), Some(&["old-row-id"])), Stage::Caption)), "model gemma", "an old id: the default, the first row off the hosted APIs");
        assert_eq!(what(stage_work(&flags(rows("up", true), None), Stage::Caption)), "model gemma", "nothing assigned: the default");
        assert_eq!(what(stage_work(&flags(rows("up", true), Some(&[])), Stage::Caption)), "no row", "turned off: the index goes on without captions");
        let mut hosted = rows("up", true);
        hosted["rows"][0]["external"] = json!(true);
        hosted["rows"][1]["external"] = json!(true);
        hosted["rows"][2]["external"] = json!(true);
        assert_eq!(what(stage_work(&flags(hosted, None), Stage::Caption)), "down", "only hosted APIs and none assigned: the captions wait");
        assert_eq!(active_caption(&flags(rows("up", true), Some(&["gemma"])), "gemma").map(|active| (active.row, active.model, active.external)), Some(("gemma".to_string(), "gemma4:e4b".to_string(), false)));
    }

    /// Flags with a window of the fake router in hand, as a batch has them.
    async fn under_window(fake: &FakeRouter, stage: Stage) -> RemoteFlags {
        let window = HeldWindow::open(&fake.client(), &WindowWork::Row("row".to_string()), Demand::default(), Duration::ZERO, Duration::from_secs(20)).await.unwrap().unwrap();
        let mut flags = flags(fake.script.lock().capabilities.clone(), Some(&["gemma"]));
        flags.settings.ai_router_url = fake.url.clone();
        flags.settings.ai_router_token = TOKEN.to_string();
        flags.router = Some(fake.client());
        flags.turn = Some(std::sync::Arc::new(WindowTurn::new(window, stage)));
        flags
    }

    async fn backend_that_takes_anything() -> BackendClient {
        let app = axum::Router::new().fallback(|| async { (axum::http::StatusCode::OK, "{}") });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        BackendClient::new(url, reqwest::Client::new())
    }

    /// What a batch sends (a caption, an OCR, a transcription) goes to
    /// AI-Router as `batch`, under the window the batch holds.
    #[tokio::test]
    async fn what_a_batch_sends_goes_under_its_window() {
        let fake = FakeRouter::start().await;
        let flags = under_window(&fake, Stage::Caption).await;
        let window = flags.turn.as_ref().unwrap().window_id().to_string();
        let under = |route: &str| {
            let asked = fake.asked(route);
            assert_eq!(asked.len(), 1, "{route}: {asked:?}");
            assert_eq!((asked[0].class.as_deref(), asked[0].window.as_deref()), (Some("batch"), Some(window.as_str())), "{route}");
        };

        let caption = analyze_image(&flags, "gemma", b"png", "name=a.png", crate::common::language::Language::Ja).await.unwrap();
        assert_eq!(caption, "a cat on a sofa");
        under("chat");

        let backend = backend_that_takes_anything().await;
        let ocr = ocr_image_payload(&backend, flags.router.as_ref().unwrap(), flags.turn.as_ref().unwrap(), "u1", "a.png", b"png", "image/png", "auto", 1).await;
        assert!(ocr.failure.is_none(), "{:?}", ocr.warnings);
        assert_eq!(ocr.text, "a page of words");
        under("ocr");

        let audio = std::env::temp_dir().join(format!("c2-audio-{}.flac", uuid::Uuid::new_v4().simple()));
        std::fs::write(&audio, b"flac").unwrap();
        let transcription = super::super::whisper::transcribe_through_router(&flags, &audio).await.unwrap();
        std::fs::remove_file(&audio).ok();
        assert_eq!((transcription.text.as_str(), transcription.chunks.len(), transcription.provider.as_str()), ("hello world", 1, "ai-router"));
        under("transcribe");

        // With no window in hand there is nothing to send under.
        let mut bare = flags.clone();
        bare.turn = None;
        assert!(analyze_image(&bare, "gemma", b"png", "ctx", crate::common::language::Language::Ja).await.is_err());
    }

    /// A picture whose text a person corrected is not read by the model
    /// again, and what they wrote is what the index gets, none included
    /// (word-corrections-2026-12-28.md).
    #[tokio::test]
    async fn a_corrected_text_is_indexed_without_running_the_ocr() {
        for said in ["第三埠頭", ""] {
            let reported: std::sync::Arc<parking_lot::Mutex<Vec<Value>>> = Default::default();
            let log = reported.clone();
            let app = axum::Router::new()
                .route(
                    "/files/u1/metadata/transcription/fresh",
                    axum::routing::get(move || async move { axum::Json(json!({"text": said, "layout": {}, "corrected": true})) }),
                )
                .fallback(move |body: String| async move {
                    log.lock().push(serde_json::from_str(&body).unwrap_or_default());
                    axum::Json(json!({}))
                });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let backend = BackendClient::new(url, reqwest::Client::new());

            let fake = FakeRouter::start().await;
            let mut flags = under_window(&fake, Stage::Ocr).await;
            flags.settings.yomitoku_ocr_enabled = true;
            let staged = RagStagePayload {
                file: RagFilePayload { uuid: "u1".to_string(), filename: "sign.jpg".to_string(), path: "/sign.jpg".to_string(), force: false },
                media: StageMedia::Image,
                analyzed_version: 0,
            };
            let task = Task::new(TaskKind::Stage(Stage::Ocr), "rag_index:u1-ocr", &staged);
            super::super::ocr::process_yomitoku_batch(&backend, &[task], &flags).await;
            assert!(fake.asked("ocr").is_empty());
            let sent = serde_json::to_string(&*reported.lock()).unwrap();
            assert!(sent.contains("corrected") && sent.contains(said), "{sent}");
        }
    }

    /// A call that fails while the router's service is down is tried again
    /// without being counted; while it is up the failure is the item's.
    #[tokio::test]
    async fn the_router_answering_tells_a_service_that_is_away_from_an_image_it_cannot_read() {
        let fake = FakeRouter::start().await;
        let flags = flags_for_router(&fake);
        assert!(router_answers(&flags, ServiceKind::Ocr).await && router_answers(&flags, ServiceKind::Llm).await);
        assert!(!router_answers(&flags, ServiceKind::Tts).await, "the token has no speech");
        fake.script.lock().capabilities["services"][0]["state"] = json!("down");
        assert!(!router_answers(&flags, ServiceKind::Llm).await, "the LLM is found down");
        assert!(router_answers(&flags, ServiceKind::Ocr).await);
        assert!(!router_answers(&RemoteFlags::default(), ServiceKind::Ocr).await, "no router set");
    }

    fn flags_for_router(fake: &FakeRouter) -> RemoteFlags {
        RemoteFlags { router: Some(fake.client()), ..Default::default() }
    }
}

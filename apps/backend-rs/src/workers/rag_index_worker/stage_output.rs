//! What a RAG stage child reports, as a type: the children write it and
//! phase 2 reads it back (architecture-review-stage-results-2026-10-17.md AR-48). The
//! results were untyped JSON the parent read by its keys
//! (`caption_text`・`frame_units`・`error`), and a child that gave up wrote an
//! `{"error"}` that phase 2 read as an image's caption, a video's included.

use super::*;

/// A stage child's result: the content version it read (phase 2 drops a
/// result of bytes the file no longer has, PA-35) and what its stage made.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct StageReportBody {
    pub(super) analyzed_version: u64,
    pub(super) output: StageOutput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum StageOutput {
    ImageCaption(ImageCaption),
    FrameCaptions(FrameCaptions),
    Ocr(OcrOutcome),
    Transcription(TranscriptionOutput),
}

/// An image's caption. No model (none checked, or captions off) is a
/// caption with no text, not a failure.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct ImageCaption {
    pub(super) model: Option<String>,
    pub(super) text: String,
    pub(super) warnings: Vec<String>,
    pub(super) selection_warnings: Vec<String>,
    /// Replayed from the RDB instead of running the model (PA-93): phase 2
    /// does not write it back.
    pub(super) reused: bool,
    /// The model call failed: the file is recorded as `partial` (PA-95).
    pub(super) failure: Option<String>,
}

/// A video's frame captions.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct FrameCaptions {
    pub(super) frame_units: Vec<IndexUnit>,
    /// Where the moments came from (`None`: nothing was captioned).
    #[serde(default)]
    pub(super) frame_source: Option<crate::common::video_frames::FrameSource>,
    pub(super) selection_warnings: Vec<String>,
    /// Same as [`ImageCaption::reused`].
    pub(super) reused: bool,
    pub(super) failure: Option<String>,
}

/// Audio's or a video's words: from the RDB, a subtitle track or whisper.
/// None with no failure is "nothing to read" (whisper off, no subtitles).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct TranscriptionOutput {
    pub(super) transcription: Option<TranscriptionResult>,
    /// Replayed from the RDB: phase 2 does not write it back.
    pub(super) reused: bool,
    pub(super) failure: Option<String>,
}

/// Report a child's output with the content version its task was spawned
/// for.
pub(super) async fn complete_child_for(backend: &BackendClient, task: &Task, output: StageOutput) -> Result<(), String> {
    let staged = task.payload::<RagStagePayload>()?;
    let body = StageReportBody { analyzed_version: staged.analyzed_version, output };
    let result = serde_json::to_value(&body).map_err(|error| error.to_string())?;
    backend.complete_child(&task.claim(), &result).await
}

/// Report a child's output, logging when the report does not go through.
pub(super) async fn report_stage(backend: &BackendClient, task: &Task, output: StageOutput) {
    if let Err(error) = complete_child_for(backend, task, output).await {
        tracing::error!(task_id = task.id, %error, "RAG index worker failed to report a stage result");
    }
}

impl StageOutput {
    /// The stage's own failure.
    fn failure(&self) -> Option<&str> {
        match self {
            Self::ImageCaption(caption) => caption.failure.as_deref(),
            Self::FrameCaptions(frames) => frames.failure.as_deref(),
            Self::Ocr(ocr) => ocr.failure.as_deref(),
            Self::Transcription(words) => words.failure.as_deref(),
        }
    }
}

/// [`report_stage`], unless the output is a failure and the stage's service
/// no longer answers (`answers`, asked only then): that failure is the
/// service's, not the file's. The task goes back to the queue's retries
/// instead of leaving the file `partial` while the service is down
/// (ai-feature-availability-2026-10-27.md). The retry is counted, as OCR's
/// is: a file that takes the service down must not go round for ever
/// (SE-56). The batch's next item finds the service down and hands the rest
/// back uncounted.
pub(super) async fn report_stage_unless_down(
    backend: &BackendClient,
    task: &Task,
    output: StageOutput,
    answers: impl std::future::Future<Output = bool>,
) {
    if let Some(failure) = output.failure() {
        if !answers.await {
            if let Err(error) = backend.fail(&task.claim(), &StageFailure::processing(failure), true).await {
                tracing::error!(task_id = task.id, %error, "RAG index worker failed to requeue a stage task");
            }
            return;
        }
    }
    report_stage(backend, task, output).await;
}

/// Phase 2's inputs, from the children's reports. A stage that failed (its
/// own failure, or the queue's when it gave up) is named in `failures`, and
/// leaves its part unset: nothing runs it again here (AR-44).
pub(super) fn stage_results(results: Vec<ChildResult>) -> PrecomputedMedia {
    fn failed(pre: &mut PrecomputedMedia, stage: Stage, failure: Option<&str>) {
        if let Some(failure) = failure {
            pre.failures.push(format!("{stage}: {failure}"));
        }
    }
    let mut pre = PrecomputedMedia::default();
    for child in results {
        let body = match child.read::<StageReportBody>() {
            Ok(body) => body,
            Err(failure) => {
                failed(&mut pre, child.stage, Some(&failure.error));
                continue;
            }
        };
        pre.analyzed_version = Some(body.analyzed_version);
        match body.output {
            StageOutput::ImageCaption(caption) => {
                failed(&mut pre, child.stage, caption.failure.as_deref());
                pre.image.get_or_insert_with(PrecomputedImage::default).caption = caption;
            }
            StageOutput::FrameCaptions(frames) => {
                failed(&mut pre, child.stage, frames.failure.as_deref());
                pre.video = Some(frames);
            }
            StageOutput::Ocr(ocr) => {
                pre.image.get_or_insert_with(PrecomputedImage::default).ocr = ocr;
            }
            StageOutput::Transcription(words) => {
                failed(&mut pre, child.stage, words.failure.as_deref());
                pre.transcription = Some(words);
            }
        }
    }
    pre
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::task_kind::{StageFailure, StageReport};

    fn done(stage: Stage, output: StageOutput) -> ChildResult {
        let body = StageReportBody { analyzed_version: 7, output };
        ChildResult { stage, report: StageReport::Done(serde_json::to_value(body).unwrap()) }
    }

    /// PA-95: a stage that failed is remembered, so the ack says `partial`;
    /// stages that worked are not. PA-35: the content version the children
    /// read comes back with their results.
    #[test]
    fn failed_stages_are_collected_for_a_partial_ack() {
        let pre = stage_results(vec![
            done(
                Stage::Caption,
                StageOutput::ImageCaption(ImageCaption { failure: Some("model returned 500".into()), ..Default::default() }),
            ),
            ChildResult { stage: Stage::Ocr, report: StageReport::Failed(StageFailure::processing("OCR worker returned 500")) },
        ]);
        assert_eq!(pre.failures, ["caption: model returned 500", "ocr: OCR worker returned 500"]);
        assert_eq!(pre.analyzed_version, Some(7));
        let pre = stage_results(vec![
            done(Stage::Caption, StageOutput::ImageCaption(ImageCaption { text: "a cat".into(), ..Default::default() })),
            done(Stage::Ocr, StageOutput::Ocr(OcrOutcome { text: "hello".into(), ..Default::default() })),
        ]);
        assert!(pre.failures.is_empty());
        let image = pre.image.unwrap();
        assert_eq!((image.caption.text.as_str(), image.ocr.text.as_str()), ("a cat", "hello"));
    }

    /// AR-44: a caption child of a video that gave up is a failure of the
    /// caption stage, not an image's caption; a result that does not read
    /// is a failure too.
    #[test]
    fn a_stage_that_gave_up_is_not_read_as_an_image() {
        let pre = stage_results(vec![
            ChildResult { stage: Stage::Caption, report: StageReport::Failed(StageFailure::abandoned("lease expired repeatedly")) },
            ChildResult { stage: Stage::Transcription, report: StageReport::Done(serde_json::json!({"error": "old shape"})) },
        ]);
        assert!(pre.image.is_none() && pre.video.is_none() && pre.transcription.is_none());
        assert_eq!(pre.failures.len(), 2, "{:?}", pre.failures);
        assert!(pre.failures[0].starts_with("caption: lease expired"));
        assert!(pre.failures[1].starts_with("transcription: an unreadable transcription result"));
    }

    /// PA-93: replayed captions are marked, so phase 2 does not write them
    /// back.
    #[test]
    fn replayed_captions_are_marked_as_reused() {
        let pre = stage_results(vec![done(
            Stage::Caption,
            StageOutput::ImageCaption(ImageCaption { model: Some("m".into()), text: "a cat".into(), reused: true, ..Default::default() }),
        )]);
        assert!(pre.image.unwrap().caption.reused);
        let pre = stage_results(vec![done(Stage::Caption, StageOutput::FrameCaptions(FrameCaptions { reused: true, ..Default::default() }))]);
        assert!(pre.video.unwrap().reused);
    }

    /// ai-feature-availability-2026-10-27.md: a failure after which the
    /// service no longer answers goes back to the queue's retries; one while
    /// it answers is the file's, reported; a result that did not fail is
    /// reported without asking the service.
    #[tokio::test]
    async fn a_failure_while_the_service_is_down_is_retried() {
        use crate::stores::task_kind::{RagFilePayload, RagStagePayload, StageMedia};
        let posted = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let record = posted.clone();
        let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
            let record = record.clone();
            async move {
                record.lock().unwrap().push(uri.path().to_string());
                "{}"
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let backend = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(None).unwrap().support);
        let file = RagFilePayload { uuid: "a1".to_string(), filename: "talk.m4a".to_string(), path: "/talk.m4a".to_string(), force: false };
        let task = Task::new(TaskKind::Stage(Stage::Transcription), "p-transcription", &RagStagePayload { file, media: StageMedia::Audio, analyzed_version: 1 });
        let failed = || StageOutput::Transcription(TranscriptionOutput { failure: Some("connection reset".to_string()), ..Default::default() });
        let last = || posted.lock().unwrap().last().cloned().unwrap_or_default();

        report_stage_unless_down(&backend, &task, failed(), async { false }).await;
        assert!(last().ends_with("tasks/fail"), "{:?}", posted.lock().unwrap());
        report_stage_unless_down(&backend, &task, failed(), async { true }).await;
        assert!(last().ends_with("tasks/complete-child"), "{:?}", posted.lock().unwrap());
        let unasked = async { panic!("the service is asked only after a failure") };
        report_stage_unless_down(&backend, &task, StageOutput::Transcription(TranscriptionOutput::default()), unasked).await;
        assert!(last().ends_with("tasks/complete-child"));
    }
}

//! The RAG index's stages for the shared runner (`workers::stage_batch`):
//! the endpoints each stage runs on, what this worker knows of their
//! reachability, and the batches themselves (captions, OCR, transcription).

use super::*;
use crate::common::config::AiEndpoint;
use crate::workers::stage_batch::{fail_batch, GroupTurn, StageProcessor};

/// How long a reachability answer is reused. A stage rescans every time a
/// batch anywhere finishes, and a box that is down costs a 5 s timeout per
/// probe, so without this a dead endpoint would be probed again and again
/// — and its stage would claim a batch each time only to hand it back.
const REACHABILITY_TTL: Duration = Duration::from_secs(30);

fn cache_key(endpoint: &AiEndpoint) -> String {
    format!("{}|{}", endpoint.service, endpoint.url)
}

/// `endpoint_reachable` with that short cache (`AiServices::reachability`).
/// Only the scheduler uses it: the batches keep probing fresh before each
/// item, which is what catches a service that dies mid-batch.
async fn endpoint_reachable_cached(http: &AiServices, endpoint: &AiEndpoint) -> bool {
    let key = cache_key(endpoint);
    if let Ok(cache) = http.reachability.lock() {
        if let Some((at, reachable)) = cache.get(&key) {
            if at.elapsed() < REACHABILITY_TTL {
                return *reachable;
            }
        }
    }
    let reachable = endpoint_reachable(http, endpoint).await;
    if let Ok(mut cache) = http.reachability.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < REACHABILITY_TTL);
        }
        cache.insert(key, (Instant::now(), reachable));
    }
    reachable
}

/// Whether the cache already says this endpoint is down. Unknown counts as
/// up, so a stage is never held back by something we have not asked about.
fn known_unreachable(ai: &AiServices, endpoint: &AiEndpoint) -> bool {
    ai.reachability
        .lock()
        .ok()
        .and_then(|cache| {
            cache
                .get(&cache_key(endpoint))
                .filter(|(at, _)| at.elapsed() < REACHABILITY_TTL)
                .map(|(_, reachable)| !*reachable)
        })
        .unwrap_or(false)
}

/// The endpoints a queue is configured to run on, before any probing.
/// Captions answer from the checked model rows; the other stages from the
/// service's rows. A table with no row for the service has no such service
/// (AR-40): its tasks fail rather than go to a built-in address.
pub(super) fn configured_endpoints_for_stage(flags: &RemoteFlags, stage: Stage) -> Vec<AiEndpoint> {
    let Some(service) = stage.service() else {
        return flags
            .caption_candidates
            .iter()
            .map(|row| row.to_endpoint())
            .collect();
    };
    crate::common::config::endpoints_for_service(&flags.settings.ai_endpoints, service)
}

/// Narrow the configured endpoints to the ones this batch can actually use:
/// reachable, and for captions also able to read images. A stage that is
/// switched off needs no service, so its endpoints pass untouched — the
/// batch completes with a disabled result rather than waiting for a server
/// nobody is running.
pub(super) async fn usable_endpoints_for_stage(
    http: &AiServices,
    flags: &RemoteFlags,
    stage: Stage,
    configured: Vec<AiEndpoint>,
) -> Vec<AiEndpoint> {
    let needs_service = match stage {
        Stage::Ocr => flags.settings.yomitoku_ocr_enabled,
        Stage::Caption => flags.settings.image_ai_processing_enabled,
        Stage::Transcription => flags.settings.whisper_transcription_enabled,
        Stage::Face | Stage::Clip => true,
    };
    if !needs_service {
        return configured;
    }
    let mut reachable = Vec::new();
    for endpoint in &configured {
        if endpoint_reachable_cached(http, endpoint).await {
            reachable.push(endpoint.clone());
        }
    }
    if stage != Stage::Caption {
        return reachable;
    }
    // A checked row whose model turns out to be text-only is skipped (and
    // logged) rather than run.
    let rows: Vec<crate::common::config::LlmModel> = reachable
        .iter()
        .filter_map(|endpoint| {
            flags
                .caption_candidates
                .iter()
                .find(|row| Some(row.id.as_str()) == endpoint.id.as_deref())
                .cloned()
        })
        .collect();
    vision_capable_caption_rows(http, &rows)
        .await
        .into_iter()
        .map(|row| row.to_endpoint())
        .collect()
}

/// The RAG stages, as the runner sees them: one per pass of the loop, with
/// the settings of that pass.
pub(super) struct RagStages {
    pub(super) backend: BackendClient,
    pub(super) ai: std::sync::Arc<AiServices>,
    pub(super) flags: RemoteFlags,
}

#[async_trait::async_trait]
impl StageProcessor for RagStages {
    fn name(&self) -> &'static str {
        "RAG index worker"
    }

    fn configured(&self, stage: Stage) -> Vec<AiEndpoint> {
        configured_endpoints_for_stage(&self.flags, stage)
    }

    fn known_down(&self, endpoint: &AiEndpoint) -> bool {
        known_unreachable(&self.ai, endpoint)
    }

    async fn usable(&self, stage: Stage, configured: Vec<AiEndpoint>) -> Vec<AiEndpoint> {
        usable_endpoints_for_stage(&self.ai, &self.flags, stage, configured).await
    }

    /// No row checked for captions is indexing without them, a setting and
    /// not a failure (llm-model-rows-2026-09-20.md). A video's words without
    /// a whisper row are what whisper switched off gives: its subtitle track,
    /// read with no model (PA-92); the switch is off in `in_effect`, so the
    /// batch asks no service (ai-feature-availability-2026-10-27.md). OCR
    /// with no row has no service: its tasks are left from before the row
    /// went, and end here (AR-40).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>) {
        match stage {
            Stage::Caption => {
                let mut flags = self.flags.clone();
                flags.active_caption = None;
                process_caption_batch(&self.backend, &self.ai, &batch, &flags).await;
            }
            Stage::Transcription => {
                // No row: the switch is off (`in_effect`), and no service is asked.
                let none = crate::common::ai_service_client::AiService::new(self.ai.llm.ai.clone(), "", None);
                process_whisper_batch(&self.backend, &none, &batch, &self.flags).await
            }
            Stage::Ocr | Stage::Face | Stage::Clip => {
                tracing::error!(%stage, "the endpoint table has no row for the stage; failing the batch");
                fail_batch(&self.backend, &batch, &format!("the endpoint table has no row for {stage}")).await;
            }
        }
    }

    async fn run(&self, stage: Stage, turn: std::sync::Arc<GroupTurn>, batch: Vec<Task>) {
        let mut flags = self.flags.clone();
        if stage == Stage::Caption {
            flags.active_caption =
                self.flags.caption_candidates.iter().find(|row| Some(row.id.as_str()) == turn.chosen.id.as_deref()).cloned();
        }
        flags.turn = Some(turn.clone());
        match stage {
            Stage::Caption => process_caption_batch(&self.backend, &self.ai, &batch, &flags).await,
            Stage::Ocr => {
                // The OCR service of the row the batch runs on: warm its
                // model while we hold the group.
                let ocr_client = crate::common::ai_service_client::AiService::for_row(self.ai.llm.ai.clone(), &turn.chosen);
                let _ = ocr_client.load(Some(&flags.settings.ai_ocr_device), Duration::from_secs(600)).await;
                process_yomitoku_batch(&self.backend, &ocr_client, &batch, &flags).await
            }
            Stage::Transcription => {
                let whisper = crate::common::ai_service_client::AiService::for_row(self.ai.llm.ai.clone(), &turn.chosen);
                process_whisper_batch(&self.backend, &whisper, &batch, &flags).await
            }
            Stage::Face | Stage::Clip => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint(service: &str, url: &str, group: &str) -> AiEndpoint {
        AiEndpoint::new(service, url, group)
    }

    /// An endpoint nobody has probed yet counts as up, so a fresh worker
    /// never sits on its hands waiting for knowledge it does not have.
    #[test]
    fn an_unprobed_endpoint_counts_as_up() {
        let ai = AiServices::new(&crate::common::http::Clients::new(None).unwrap());
        let fresh = endpoint("yomitoku", "http://never-probed:8601", "gpu9");
        assert!(!known_unreachable(&ai, &fresh));
    }

    /// ai-feature-availability-2026-10-27.md: where the router's token may not
    /// use whisper, a video's words are what whisper switched off gives (its
    /// subtitle track, or none), not a failure that leaves the file partial. OCR
    /// left from before it was taken away still ends as a failure.
    #[tokio::test]
    async fn a_video_without_a_whisper_row_is_not_failed() {
        use crate::stores::task_kind::{RagFilePayload, RagStagePayload, StageMedia};
        let posted = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let record = posted.clone();
        let app = axum::Router::new().fallback(move |method: axum::http::Method, uri: axum::http::Uri| {
            let record = record.clone();
            async move {
                if method == axum::http::Method::GET {
                    return (axum::http::StatusCode::NOT_FOUND, "{}");
                }
                record.lock().unwrap().push(uri.path().to_string());
                (axum::http::StatusCode::OK, "{}")
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let clients = crate::common::http::Clients::new(None).unwrap();
        let settings = crate::common::settings::Settings {
            whisper_transcription_enabled: true,
            yomitoku_ocr_enabled: true,
            ai_endpoints: Vec::new(),
            ..Default::default()
        };
        let stages = RagStages {
            backend: BackendClient::new(format!("http://{addr}"), clients.support.clone()),
            ai: std::sync::Arc::new(AiServices::new(&clients)),
            flags: RemoteFlags { settings: settings.in_effect(&crate::common::ai_services::Offered::default()), ..Default::default() },
        };
        let child = |stage: Stage, media: StageMedia| {
            let file = RagFilePayload { uuid: "v1".to_string(), filename: "clip.mp4".to_string(), path: "/clip.mp4".to_string(), force: false };
            Task::new(TaskKind::Stage(stage), format!("parent-{stage}"), &RagStagePayload { file, media, analyzed_version: 1 })
        };
        let sent = |path: &str| posted.lock().unwrap().iter().any(|posted| posted.ends_with(path));

        stages.without_endpoint(Stage::Transcription, vec![child(Stage::Transcription, StageMedia::Video)]).await;
        assert!(sent("tasks/complete-child"), "{:?}", posted.lock().unwrap());
        assert!(!sent("tasks/fail"), "{:?}", posted.lock().unwrap());

        stages.without_endpoint(Stage::Ocr, vec![child(Stage::Ocr, StageMedia::Image)]).await;
        assert!(sent("tasks/fail"), "{:?}", posted.lock().unwrap());
    }
}

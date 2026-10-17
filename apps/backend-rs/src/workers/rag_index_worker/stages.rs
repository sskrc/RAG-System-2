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

/// `service_reachable` with that short cache (`AiServices::reachability`).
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
    let reachable = service_reachable(http, &endpoint.service, &endpoint.url).await;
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
    /// not a failure (llm-model-rows-2026-09-20.md). Another stage with no
    /// row has no service: its tasks end here (AR-40).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>) {
        if stage == Stage::Caption {
            let mut flags = self.flags.clone();
            flags.active_caption = None;
            process_ollama_batch(&self.backend, &self.ai, &batch, &flags).await;
        } else {
            tracing::error!(%stage, "the endpoint table has no row for the stage; failing the batch");
            fail_batch(&self.backend, &batch, &format!("the endpoint table has no row for {stage}")).await;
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
            Stage::Caption => process_ollama_batch(&self.backend, &self.ai, &batch, &flags).await,
            Stage::Ocr => {
                // The OCR service of the row the batch runs on: warm its
                // model while we hold the group.
                let ocr_client = BackendClient::new(turn.chosen.url.clone(), self.ai.http.clone());
                let _ = ocr_client
                    .post_json_value(
                        &format!("api/ai/load?{}", crate::common::config::ocr_device_query(&flags.settings.ai_ocr_device)),
                        &json!({}),
                        Duration::from_secs(600),
                    )
                    .await;
                process_yomitoku_batch(&self.backend, &ocr_client, &self.ai, &turn.chosen.url, &batch, &flags).await
            }
            Stage::Transcription => process_whisper_batch(&self.backend, &self.ai, &turn.chosen.url, &batch, &flags).await,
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
        let ai = AiServices::new(&crate::common::http::Clients::new(None, None).unwrap());
        let fresh = endpoint("yomitoku", "http://never-probed:8601", "gpu9");
        assert!(!known_unreachable(&ai, &fresh));
    }
}

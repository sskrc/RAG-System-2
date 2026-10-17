//! The chat's pulls of Ollama models: the progress table the chat's status
//! poller reads (`model_downloading` with the bytes, not "loading" for the
//! whole pull; ollama-pull-progress-in-chat-2026-09-20.md), and one pull per
//! (Ollama, model) at a time. The pull itself is `common::ollama`'s; the
//! index worker asks the backend for its pulls (`api::ai_chat`), so they are
//! in this table too (architecture-review-ollama-2026-10-18.md).

use super::*;
use crate::common::ollama::{Ollama, PullModel, PullProgress};

/// The pulls running now, by (Ollama, model). In the chat's state, with what
/// the servers said of their models (`common::llm::ModelCatalog`).
pub(super) type PullRegistry = std::sync::Mutex<HashMap<(String, String), PullProgress>>;

fn pull_key(base_url: &str, model: &str) -> (String, String) {
    (
        base_url.trim().trim_end_matches('/').to_string(),
        model.trim().to_string(),
    )
}

/// The pull of `model` on `base_url` that is running right now, if any.
pub(super) fn active_pull(pulls: &PullRegistry, base_url: &str, model: &str) -> Option<PullProgress> {
    pulls
        .lock()
        .ok()
        .and_then(|pulls| pulls.get(&pull_key(base_url, model)).cloned())
}

/// Registry entry for one pull; removed when dropped, so a cancelled chat
/// request (future dropped) or an error leaves nothing behind.
struct PullRegistration<'a> {
    pulls: &'a PullRegistry,
    key: (String, String),
}

impl<'a> PullRegistration<'a> {
    fn start(registry: &'a PullRegistry, base_url: &str, model: &str) -> Self {
        let key = pull_key(base_url, model);
        if let Ok(mut pulls) = registry.lock() {
            pulls.insert(
                key.clone(),
                PullProgress {
                    status: "connecting".to_string(),
                    digest: None,
                    total: None,
                    completed: None,
                },
            );
        }
        Self { pulls: registry, key }
    }

    fn update(&self, progress: PullProgress) {
        if let Ok(mut pulls) = self.pulls.lock() {
            pulls.insert(self.key.clone(), progress);
        }
    }
}

impl Drop for PullRegistration<'_> {
    fn drop(&mut self) {
        if let Ok(mut pulls) = self.pulls.lock() {
            pulls.remove(&self.key);
        }
    }
}

/// The chat's pulls: the progress table, and the turn of each (Ollama,
/// model), so a second asker waits for the first pull instead of starting
/// another.
#[derive(Default)]
pub(super) struct Pulls {
    pub(super) progress: PullRegistry,
    turns: crate::common::keyed_locks::KeyedLocks<(String, String)>,
}

impl PullModel for Pulls {
    async fn pull(&self, ollama: &Ollama, model: &str) -> Result<(), String> {
        let key = pull_key(ollama.base_url(), model);
        let _turn = match self.turns.try_lock(key.clone()) {
            Some(turn) => turn,
            None => {
                // Another asker is pulling it: wait for that pull, and pull
                // only if it did not leave the model there.
                let turn = self.turns.lock(key).await;
                if ollama.show(model, Duration::from_secs(20)).await.is_ok() {
                    return Ok(());
                }
                turn
            }
        };
        let registration = PullRegistration::start(&self.progress, ollama.base_url(), model);
        ollama.pull(model, |progress| registration.update(progress)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registration_publishes_progress_and_clears_on_drop() {
        let pulls = PullRegistry::default();
        let base_url = "http://registry-test:11434/";
        let model = "unit:test";
        assert_eq!(active_pull(&pulls, base_url, model), None);
        {
            let registration = PullRegistration::start(&pulls, base_url, model);
            assert_eq!(
                active_pull(&pulls, "http://registry-test:11434", " unit:test ").map(|p| p.status),
                Some("connecting".to_string())
            );
            let progress = PullProgress { status: "pulling abc".to_string(), digest: Some("sha256:abc".to_string()), total: Some(10), completed: Some(3) };
            registration.update(progress.clone());
            assert_eq!(active_pull(&pulls, base_url, model), Some(progress));
        }
        assert_eq!(active_pull(&pulls, base_url, model), None, "dropped registrations vanish");
    }

    /// Two askers of the same missing model make one pull: the second waits
    /// for the first, then finds the model there.
    #[tokio::test]
    async fn a_second_asker_waits_for_the_first_pull() {
        use axum::routing::post;
        let pulls_made = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let made = pulls_made.clone();
        let present = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (present_show, present_pull) = (present.clone(), present.clone());
        let app = axum::Router::new()
            .route(
                "/api/show",
                post(move || {
                    let present = present_show.clone();
                    async move {
                        if present.load(std::sync::atomic::Ordering::SeqCst) {
                            (axum::http::StatusCode::OK, "{}")
                        } else {
                            (axum::http::StatusCode::NOT_FOUND, "{\"error\":\"model not found\"}")
                        }
                    }
                }),
            )
            .route(
                "/api/pull",
                post(move || {
                    let (made, present) = (made.clone(), present_pull.clone());
                    async move {
                        made.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        present.store(true, std::sync::atomic::Ordering::SeqCst);
                        "{\"status\":\"success\"}\n"
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let ollama = Ollama::new(reqwest::Client::new(), &format!("http://{address}"));
        let pulls = Pulls::default();
        let (first, second) = tokio::join!(pulls.pull(&ollama, "m"), pulls.pull(&ollama, "m"));
        assert_eq!((first, second), (Ok(()), Ok(())));
        assert_eq!(pulls_made.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}

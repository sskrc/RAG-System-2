//! The workers and the API, started from one table and watched
//! (architecture-review-2026-10-10.md AR-6). A worker that ends or panics is
//! started again after a wait that doubles up to a minute; a critical one
//! (the API) ending ends the process, so systemd starts it again (PA-253).
//! Before, only the API was watched, and a worker that failed left the
//! process running without it.

use futures::future::BoxFuture;
use futures::FutureExt;
use std::time::Duration;

/// What ending means for a worker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The process does not go on without it: its end ends the process.
    Critical,
    /// Started again when it ends or panics.
    Restartable,
    /// Runs once at the start (a scan, a warm-up); its end is its job done.
    Once,
}

/// One supervised task: a name for the log, what ending means, and how to
/// start it (called again for each restart, so it subscribes anew).
pub struct WorkerSpec {
    pub name: &'static str,
    pub kind: Kind,
    pub start: Box<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>,
}

impl WorkerSpec {
    pub fn new<F, Fut>(name: &'static str, kind: Kind, start: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = ()> + Send + 'static,
    {
        Self { name, kind, start: Box::new(move || start().boxed()) }
    }
}

/// The first wait before a worker is started again, doubled after each end
/// up to [`MAX_BACKOFF`]; a run longer than [`STEADY_RUN`] starts it over.
const FIRST_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(60);
const STEADY_RUN: Duration = Duration::from_secs(300);

/// Start every spec; returns when a critical one ends (the caller ends the
/// process then).
pub async fn run(specs: Vec<WorkerSpec>) {
    let (critical_tx, mut critical_rx) = tokio::sync::mpsc::channel::<&'static str>(1);
    for spec in specs {
        let critical_tx = critical_tx.clone();
        tokio::spawn(async move {
            match spec.kind {
                Kind::Once => {
                    if std::panic::AssertUnwindSafe((spec.start)()).catch_unwind().await.is_err() {
                        tracing::error!(worker = spec.name, "a start-up task panicked");
                    }
                }
                Kind::Critical => {
                    let outcome = std::panic::AssertUnwindSafe((spec.start)()).catch_unwind().await;
                    match outcome {
                        Ok(()) => tracing::error!(worker = spec.name, "a critical worker stopped"),
                        Err(_) => tracing::error!(worker = spec.name, "a critical worker panicked"),
                    }
                    let _ = critical_tx.send(spec.name).await;
                }
                Kind::Restartable => restart_forever(spec).await,
            }
        });
    }
    drop(critical_tx);
    if let Some(name) = critical_rx.recv().await {
        tracing::error!(worker = name, "exiting so systemd restarts the service");
    }
}

async fn restart_forever(spec: WorkerSpec) {
    let mut backoff = FIRST_BACKOFF;
    loop {
        let started = tokio::time::Instant::now();
        let outcome = std::panic::AssertUnwindSafe((spec.start)()).catch_unwind().await;
        match outcome {
            Ok(()) => tracing::warn!(worker = spec.name, "a worker stopped; starting it again"),
            Err(_) => tracing::error!(worker = spec.name, "a worker panicked; starting it again"),
        }
        if started.elapsed() >= STEADY_RUN {
            backoff = FIRST_BACKOFF;
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// A worker that panics is started again (after the wait), and the
    /// supervisor ends when the critical one does.
    #[tokio::test(start_paused = true)]
    async fn a_panicking_worker_is_started_again_and_a_critical_end_ends_the_run() {
        let runs = Arc::new(AtomicUsize::new(0));
        let counted = runs.clone();
        let flaky = WorkerSpec::new("flaky", Kind::Restartable, move || {
            let counted = counted.clone();
            async move {
                counted.fetch_add(1, Ordering::SeqCst);
                panic!("the worker failed");
            }
        });
        let critical = WorkerSpec::new("critical", Kind::Critical, || async {
            tokio::time::sleep(Duration::from_secs(10)).await;
        });
        run(vec![flaky, critical]).await;
        // 1 s, 2 s, 4 s between the runs: four runs in the ten seconds.
        assert!(runs.load(Ordering::SeqCst) >= 3, "{}", runs.load(Ordering::SeqCst));
    }
}

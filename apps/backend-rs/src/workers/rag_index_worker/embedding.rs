//! The embedding runtime, and the text and point id of each unit it embeds.
//! The vector store is `common::qdrant` (architecture-review-qdrant-2026-10-18.md).

use super::*;
use crate::services::index_router::{self, EmbeddingRecord, EmbeddingRow, HeldWindow};
use ai_router_client::windows::{Demand, WindowWork};

/// The text embedding of the index: AI-Router's embedding row, asked under a
/// window of its own (`batch`), and held to the record of whose vectors the
/// collection has (`services::index_router`). One per process; `refresh` points
/// it at what the router last said.
///
/// The embedding model is loaded like any other (index-waits-for-the-window-2026-11-15.md):
/// the router gives its window while the model has a room, and answers `204`
/// while another model holds the group's room. A `204` is not a failure of the
/// file: [`EmbeddingRuntime::window`] asks again for a while, then says
/// [`EmbedError::NoRoom`], and the file goes back to the queue.
#[derive(Clone)]
pub(super) struct EmbeddingRuntime {
    clients: crate::common::http::Clients,
    shared: std::sync::Arc<parking_lot::Mutex<Shared>>,
    pace: WindowPace,
    stop: std::sync::Arc<tokio::sync::watch::Sender<bool>>,
}

/// How the index waits for the embedding's window.
#[derive(Debug, Clone, Copy)]
pub(super) struct WindowPace {
    /// How long one ask is held open by the router (it is the router's
    /// `wait_seconds`; the demand is kept for a minute after it).
    pub ask_wait: Duration,
    /// The pause between two asks.
    pub pause: Duration,
    /// How long one file waits for the window before it goes back to the queue.
    /// The loop of the index is held this long at most, and only by the first
    /// file of a turn (`backoff` spares the others).
    pub patience: Duration,
    /// After a wait that found no window, how long the files are not claimed,
    /// and the ones in hand go back at once.
    pub backoff: Duration,
    /// How long the router may go on giving no window before a file is failed
    /// instead of returned: a room that never frees is not the file's to wait for.
    pub give_up: Duration,
}

impl Default for WindowPace {
    fn default() -> Self {
        Self {
            ask_wait: Duration::from_secs(5),
            pause: Duration::from_secs(1),
            patience: Duration::from_secs(60),
            backoff: Duration::from_secs(30),
            give_up: Duration::from_secs(30 * 60),
        }
    }
}

/// Why a text was not embedded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum EmbedError {
    /// The router gave no window in time (another model holds the room). The
    /// file waits in the queue, its attempt unspent.
    NoRoom(String),
    /// The worker is stopping: the file goes back to the queue.
    Stopping,
    /// The router is away, the token is refused, the model changed, or the
    /// router has given no window for [`WindowPace::give_up`]: the file fails.
    Failed(String),
}

impl EmbedError {
    /// Whether the file is to be given back to the queue and not failed.
    pub(super) fn waits(&self) -> bool {
        matches!(self, EmbedError::NoRoom(_) | EmbedError::Stopping)
    }
}

impl std::fmt::Display for EmbedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EmbedError::NoRoom(text) | EmbedError::Failed(text) => f.write_str(text),
            EmbedError::Stopping => f.write_str("the index worker is stopping"),
        }
    }
}

#[derive(Default)]
struct Shared {
    router: Option<ai_router_client::RouterClient>,
    row: Option<EmbeddingRow>,
    backend: Option<BackendClient>,
    /// The record as the backend last said, and when.
    record: Option<(Instant, Option<EmbeddingRecord>)>,
    /// The record the router's answer was found to differ from: while it is
    /// the record, the index does not make vectors.
    refused_against: Option<EmbeddingRecord>,
    window: Option<std::sync::Arc<HeldWindow>>,
    last_used: Option<Instant>,
    /// Since when the router has given no window, without one being given
    /// since.
    no_room_since: Option<Instant>,
    /// Until when the files are not claimed (a wait found no window).
    no_room_until: Option<Instant>,
}

impl std::fmt::Debug for EmbeddingRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("EmbeddingRuntime")
    }
}

/// How long the record the backend said is believed.
const RECORD_TTL: Duration = Duration::from_secs(15);

/// How long an unused embedding window is kept.
const WINDOW_IDLE: Duration = Duration::from_secs(30);

/// The text that actually gets embedded for one unit.
///
/// The file's NAME is deliberately absent here (and from every unit's
/// `search_text` except the `metadata` unit built by `build_path_only_unit`).
/// It used to be prefixed onto every unit, which made the vectors depend on
/// the name, so a rename forced a full re-index — whisper, frame captions and
/// all — for a file whose bytes never changed. With the name
/// confined to one cheap unit, a rename is a `rag_repath` task: a payload
/// update plus re-embedding that single unit.
pub(super) fn unit_embedding_text(unit: &IndexUnit, filename: &str, path: Option<&str>) -> String {
    let _ = (filename, path);
    let search_text = unit.search_text.trim();
    let mut parts = vec![
        format!("unit_type: {}", unit.unit_type),
        format!("search_role: {}", unit.search_role),
    ];
    if !search_text.is_empty() {
        parts.push(search_text.to_string());
    } else if !unit.source_text.trim().is_empty() {
        parts.push(unit.source_text.trim().to_string());
    }
    if !unit.summary.trim().is_empty() {
        parts.push(unit.summary.trim().to_string());
    }
    parts
        .into_iter()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn make_point_id(file_uuid: &str, unit_index: usize, unit_type: &str) -> String {
    crate::common::qdrant::rag_point_id(file_uuid, unit_index as i64, unit_type)
}

impl EmbeddingRuntime {
    pub(super) fn new(clients: crate::common::http::Clients) -> Self {
        Self { clients, shared: Default::default(), pace: WindowPace::default(), stop: std::sync::Arc::new(tokio::sync::watch::channel(false).0) }
    }

    #[cfg(test)]
    pub(super) fn paced(mut self, pace: WindowPace) -> Self {
        self.pace = pace;
        self
    }

    /// The worker is stopping: a wait for a window ends, and its file goes back
    /// to the queue.
    pub(super) fn stop(&self) {
        self.stop.send_replace(true);
    }

    /// The backend the record is kept by.
    pub(super) fn attach(&self, backend: BackendClient) {
        self.shared.lock().backend = Some(backend);
    }

    /// Point it at what the router last said (`flags`: the settings the
    /// backend gave, and the router's answer to them).
    pub(super) fn refresh(&self, flags: &RemoteFlags) {
        let router = crate::services::ai_router::router_client(&self.clients, &flags.settings.ai_router_url, flags.settings.worker_router_token());
        let row = flags.capabilities.as_ref().and_then(EmbeddingRow::of);
        let mut shared = self.shared.lock();
        shared.router = router;
        shared.row = row;
    }

    pub(super) fn provider_id(&self) -> &'static str {
        "ai-router"
    }

    pub(super) fn model_id(&self) -> String {
        self.shared.lock().row.as_ref().and_then(|row| row.model.clone()).unwrap_or_else(|| "unknown".to_string())
    }

    /// The record of the collection, as the backend keeps it (believed for a
    /// moment). A backend that does not answer leaves what was known.
    async fn record(&self) -> Option<EmbeddingRecord> {
        let (backend, cached) = {
            let shared = self.shared.lock();
            (shared.backend.clone(), shared.record.clone())
        };
        if let Some((at, record)) = &cached {
            if at.elapsed() < RECORD_TTL {
                return record.clone();
            }
        }
        let backend = backend?;
        match backend.get_json("embedding/record").await {
            Ok(Some(value)) => {
                let record = value.get("record").cloned().and_then(|record| serde_json::from_value::<EmbeddingRecord>(record).ok());
                self.shared.lock().record = Some((Instant::now(), record.clone()));
                record
            }
            Ok(None) => cached.and_then(|(_, record)| record),
            Err(error) => {
                tracing::warn!(%error, "RAG index worker could not read the embedding record");
                cached.and_then(|(_, record)| record)
            }
        }
    }

    /// Whether a text can be embedded now: the router has an embedding that
    /// is not found down, and it is the one the index holds, and it has not just
    /// given no window. A router that is away, a token that may not embed, a
    /// model that changed, and a room another model holds all leave the files
    /// in the queue.
    pub(super) async fn answers(&self) -> bool {
        let row = self.shared.lock().row.clone();
        let Some(row) = row else {
            return false;
        };
        let recorded = self.record().await;
        if !index_router::check(recorded.as_ref(), row.model.as_deref(), None).allows() {
            return false;
        }
        let (refused, no_room_until) = {
            let shared = self.shared.lock();
            (shared.refused_against.clone(), shared.no_room_until)
        };
        if no_room_until.is_some_and(|until| Instant::now() < until) {
            return false;
        }
        !(refused.is_some() && refused == recorded)
    }

    /// The window the embeddings go under: the one in hand, or a new one. The
    /// router gives it while the embedding model has a room, and answers `204`
    /// while another model holds the group's room (a chat, a caption batch): the
    /// ask is repeated for `patient` waits up to [`WindowPace::patience`], else
    /// made once. The router keeps the demand for a minute, so the repeated asks
    /// keep the place.
    ///
    /// No window in time is [`EmbedError::NoRoom`], and for [`WindowPace::backoff`]
    /// after it no further wait is made (the files in hand go back at once, and
    /// [`Self::answers`] keeps the gate shut). Only when the router has given none
    /// for [`WindowPace::give_up`] is it a failure; the next file then has the
    /// time again, so one file fails at a time, not the queue.
    async fn window(&self, router: &ai_router_client::RouterClient, row: &EmbeddingRow, patient: bool) -> Result<std::sync::Arc<HeldWindow>, EmbedError> {
        {
            let mut shared = self.shared.lock();
            shared.last_used = Some(Instant::now());
            if let Some(window) = shared.window.clone().filter(|window| !window.must_stop() && window.row() == row.id) {
                return Ok(window);
            }
            if shared.no_room_until.is_some_and(|until| Instant::now() < until) {
                return Err(EmbedError::NoRoom("AI-Router has no room for the embedding yet".to_string()));
            }
        }
        let mut stopped = self.stop.subscribe();
        let demand = Demand { pending: 1, oldest_age_seconds: 0 };
        let started = Instant::now();
        let opened = loop {
            if *stopped.borrow() {
                return Err(EmbedError::Stopping);
            }
            let opened = HeldWindow::open(router, &WindowWork::Row(row.id.clone()), demand, self.pace.ask_wait, index_router::RENEW_EVERY)
                .await
                .map_err(|error| EmbedError::Failed(error.to_string()))?;
            if opened.is_some() || !patient || started.elapsed() >= self.pace.patience {
                break opened;
            }
            tokio::select! {
                _ = tokio::time::sleep(self.pace.pause) => {}
                _ = stopped.changed() => {}
            }
        };
        let Some(opened) = opened else {
            let now = Instant::now();
            let mut shared = self.shared.lock();
            let since = *shared.no_room_since.get_or_insert(now);
            if now.duration_since(since) >= self.pace.give_up {
                shared.no_room_since = Some(now);
                return Err(EmbedError::Failed(format!(
                    "AI-Router gave no window for the embedding for {} minutes",
                    self.pace.give_up.as_secs() / 60
                )));
            }
            shared.no_room_until = Some(now + self.pace.backoff);
            return Err(EmbedError::NoRoom("AI-Router gave no window for the embedding (the room is held by another model)".to_string()));
        };
        let window = std::sync::Arc::new(opened);
        let old = {
            let mut shared = self.shared.lock();
            shared.no_room_since = None;
            shared.no_room_until = None;
            shared.window.replace(window.clone())
        };
        if let Some(old) = old.and_then(|old| std::sync::Arc::try_unwrap(old).ok()) {
            old.close().await;
        }
        Ok(window)
    }

    /// Give the window back when the embedding has been left alone a while.
    pub(super) async fn close_idle(&self) {
        let old = {
            let mut shared = self.shared.lock();
            if shared.last_used.is_some_and(|at| at.elapsed() < WINDOW_IDLE) {
                return;
            }
            shared.window.take()
        };
        if let Some(old) = old.and_then(|old| std::sync::Arc::try_unwrap(old).ok()) {
            old.close().await;
        }
    }

    /// Embed in requests of `EMBEDDING_REQUEST_INPUTS`, never the whole file
    /// at once. The embedding server runs one slot and takes a request's
    /// inputs in order, so a 9,525-chunk file sent in one request held it
    /// longer than the client's timeout, and every search query waited behind
    /// it. Small requests let a query in between them (AI-Router puts the
    /// query, `interactive`, ahead of what is `batch`), and bound what a
    /// timeout throws away.
    ///
    /// The first vectors made are the record of what the index holds; any
    /// later vectors of another model or size are refused, and the index
    /// stops making them until it is made again.
    pub(super) async fn embed_texts(&self, texts: &[String]) -> Result<Vec<Vec<f64>>, EmbedError> {
        self.embed(texts, true).await
    }

    /// [`Self::embed_texts`] for what can be left undone (a rename's vector):
    /// the window is asked for once, and not waited for.
    pub(super) async fn embed_texts_if_room(&self, texts: &[String]) -> Result<Vec<Vec<f64>>, EmbedError> {
        self.embed(texts, false).await
    }

    async fn embed(&self, texts: &[String], patient: bool) -> Result<Vec<Vec<f64>>, EmbedError> {
        let (router, row) = {
            let shared = self.shared.lock();
            (shared.router.clone(), shared.row.clone())
        };
        let (Some(router), Some(row)) = (router, row) else {
            return Err(EmbedError::Failed("AI-Router has no embedding for this token".to_string()));
        };
        let mut embeddings = Vec::with_capacity(texts.len());
        for batch in texts.chunks(EMBEDDING_REQUEST_INPUTS) {
            // The window is looked at before every request: one the router
            // asked back in the middle of a file is asked for again, not sent to.
            let window = self.window(&router, &row, patient).await?;
            let made = index_router::embed(&router, &row, batch, &window.options()).await.map_err(|error| EmbedError::Failed(error.to_string()))?;
            self.hold_to_the_record(&made).await.map_err(EmbedError::Failed)?;
            embeddings.extend(made.vectors);
        }
        Ok(embeddings)
    }

    /// The vectors just made, against the record: the first of them make it.
    async fn hold_to_the_record(&self, made: &index_router::Embedded) -> Result<(), String> {
        let recorded = self.record().await;
        match index_router::against_record(recorded.as_ref(), made) {
            Ok(false) => Ok(()),
            Ok(true) => {
                let (Some(record), Some(backend)) = (index_router::record_of(made), self.shared.lock().backend.clone()) else {
                    return Ok(());
                };
                match backend.post_json("embedding/record", &serde_json::to_value(&record).unwrap_or_default(), Duration::from_secs(10)).await {
                    Ok(_) => {
                        self.shared.lock().record = Some((Instant::now(), Some(record)));
                        Ok(())
                    }
                    Err(error) => Err(format!("the embedding's record could not be written: {error}")),
                }
            }
            Err(failure) => {
                self.shared.lock().refused_against = recorded;
                tracing::warn!(%failure, "RAG index worker stops making vectors: the embedding model changed");
                Err(failure.to_string())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rename fix rests on this: content vectors must not encode the
    /// file's name, and exactly one unit must.
    #[test]
    fn only_the_metadata_unit_embeds_the_filename() {
        let chunk = build_text_units_from_text(
            "quarterly-report.txt",
            Some("/docs/quarterly-report.txt"),
            "revenue grew by twelve percent",
            "text",
            "text",
            "plain",
            &[],
            TextPlace::Lines,
        )
        .into_iter()
        .next()
        .expect("one chunk");
        let embedded = unit_embedding_text(&chunk, "quarterly-report.txt", Some("/docs"));
        assert!(
            !embedded.contains("quarterly-report"),
            "content units must not embed the name: {embedded}"
        );
        assert!(embedded.contains("revenue grew"));

        let named = build_path_only_unit("quarterly-report.txt", Some("/docs"), "file");
        assert_eq!(named.unit_type, "metadata");
        let embedded = unit_embedding_text(&named, "quarterly-report.txt", Some("/docs"));
        assert!(
            embedded.contains("quarterly-report.txt"),
            "the metadata unit is the one that carries the name: {embedded}"
        );
    }

    use crate::services::fake_router::{capabilities, FakeRouter, TOKEN};

    /// The backend's record of the embedding, as the index worker reads and
    /// writes it.
    async fn fake_backend() -> (BackendClient, std::sync::Arc<parking_lot::Mutex<Option<EmbeddingRecord>>>) {
        use axum::extract::State;
        type Held = std::sync::Arc<parking_lot::Mutex<Option<EmbeddingRecord>>>;
        let held: Held = Default::default();
        let app = axum::Router::new()
            .route(
                "/embedding/record",
                axum::routing::get(|State(held): State<Held>| async move { axum::Json(json!({ "record": held.lock().clone() })) })
                    .post(|State(held): State<Held>, axum::Json(record): axum::Json<EmbeddingRecord>| async move {
                        *held.lock() = Some(record);
                        axum::http::StatusCode::NO_CONTENT
                    }),
            )
            .with_state(held.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (BackendClient::new(url, reqwest::Client::new()), held)
    }

    fn flags_for(fake: &FakeRouter) -> RemoteFlags {
        RemoteFlags {
            settings: crate::common::settings::Settings { ai_router_url: fake.url.clone(), ai_router_worker_token: TOKEN.to_string(), ..Default::default() },
            capabilities: serde_json::from_value(fake.script.lock().capabilities.clone()).ok(),
            ..Default::default()
        }
    }

    /// The embeddings go to AI-Router under a window of their own, 16 inputs
    /// at a time, as `batch`; the first vectors are the record of what the
    /// index holds; and once the router's model is another, no vector is made
    /// until the index is made again.
    #[tokio::test]
    async fn the_index_embeds_under_a_window_and_stops_when_the_model_changes() {
        let fake = FakeRouter::start().await;
        let (backend, record) = fake_backend().await;
        let runtime = EmbeddingRuntime::new(crate::common::http::Clients::new(None).unwrap());
        runtime.attach(backend);
        runtime.refresh(&flags_for(&fake));
        assert!(runtime.answers().await, "nothing recorded yet: the first vectors will be");

        let texts: Vec<String> = (0..20).map(|index| format!("text {index}")).collect();
        let vectors = runtime.embed_texts(&texts).await.unwrap();
        assert_eq!((vectors.len(), vectors[0].len()), (20, 8));
        let asked = fake.asked("embeddings");
        assert_eq!(asked.iter().map(|asked| asked.inputs).collect::<Vec<_>>(), [16, 4], "16 inputs at a request");
        assert!(asked.iter().all(|asked| asked.class.as_deref() == Some("batch") && asked.window.is_some()));
        assert_eq!(asked[0].window, asked[1].window, "one window");
        assert_eq!(fake.script.lock().opened.len(), 1);
        assert_eq!(*record.lock(), Some(EmbeddingRecord { model: "bge-m3".to_string(), dimension: 8 }));
        assert!(runtime.answers().await);

        // The router answers with another model from now on.
        {
            let mut script = fake.script.lock();
            script.embedding_model = "other-model".to_string();
        }
        let refused = runtime.embed_texts(&["x".to_string()]).await.unwrap_err().to_string();
        assert!(refused.contains("made again"), "{refused}");
        assert!(!runtime.answers().await, "the files wait in the queue, no attempt spent");
        assert_eq!(record.lock().as_ref().unwrap().model, "bge-m3", "the record is not overwritten");

        // The router's row says the other model too, as the next round of
        // `capabilities` does.
        fake.script.lock().capabilities = capabilities(&[("embedding", "bge", Some("other-model"))]);
        runtime.refresh(&flags_for(&fake));
        assert!(!runtime.answers().await);

        // The administrator indexes again: the record is the router's model.
        *record.lock() = Some(EmbeddingRecord { model: "other-model".to_string(), dimension: 8 });
        runtime.shared.lock().record = None;
        assert!(runtime.answers().await);
        assert_eq!(runtime.embed_texts(&["x".to_string()]).await.unwrap().len(), 1);
    }

    /// A router row whose model is not the recorded one stops the index
    /// before any vector is asked for; no router, or none with an embedding,
    /// answers nothing.
    #[tokio::test]
    async fn the_index_waits_for_an_embedding_of_the_recorded_model() {
        let fake = FakeRouter::start().await;
        let (backend, record) = fake_backend().await;
        *record.lock() = Some(EmbeddingRecord { model: "bge-m3".to_string(), dimension: 8 });
        let runtime = EmbeddingRuntime::new(crate::common::http::Clients::new(None).unwrap());
        runtime.attach(backend);
        runtime.refresh(&flags_for(&fake));
        assert!(runtime.answers().await);

        fake.script.lock().capabilities = capabilities(&[("embedding", "bge", Some("e5-large"))]);
        runtime.refresh(&flags_for(&fake));
        assert!(!runtime.answers().await, "the row's model is not the index's");
        assert!(fake.asked("embeddings").is_empty(), "nothing was asked");

        fake.script.lock().capabilities = capabilities(&[("llm", "gemma", None)]);
        runtime.refresh(&flags_for(&fake));
        assert!(!runtime.answers().await, "no embedding for the token");
        assert!(runtime.embed_texts(&["x".to_string()]).await.is_err());

        runtime.refresh(&RemoteFlags::default());
        assert!(!runtime.answers().await, "no router set");
    }
}

//! What the index and the search ask of AI-Router (ai-router-2026-11-01.md
//! sections 4 and 9, step C2): a window to work under, and the text
//! embedding with the record of whose vectors the index holds.
//!
//! Two callers use it, in two processes: the index workers (the RAG one is a
//! process of its own, the photo one runs in the backend) and the search (the
//! backend). The router is the one thing they ask; what each does with an
//! answer is its own.
//!
//! **The embedding's record.** A vector means something only against the
//! vectors of the model that made it. The RAG collection holds one model's, and
//! its name and size are kept (`system_kv`, [`RECORD_KEY`]) when the first
//! vectors land. The router says which model its embedding row answers with
//! (`capabilities`, and every answer of `/v1/embeddings`); when it is not the
//! recorded one, the index stops making vectors and the search stops asking
//! for them ([`EmbeddingCheck::Changed`]), until the administrator indexes
//! again ([`EmbeddingCheck`] is what the settings screen shows). There is no
//! conversion: vectors of two models are not comparable.

use ai_router_client::windows::{Demand, Renew, WindowWork, YieldReason};
use ai_router_client::{CallOptions, Capabilities, RouterClient, ServiceKind};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

// ------------------------------------------------------------------ the record

/// Where the backend keeps the record (`system_kv`).
pub const RECORD_KEY: &str = "rag_embedding_record";

/// Whose vectors the RAG collection holds, as they were recorded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmbeddingRecord {
    pub model: String,
    pub dimension: usize,
}

/// What the router's embedding is against the record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum EmbeddingCheck {
    /// The vectors the router makes are the index's: go on.
    Compatible,
    /// Nothing is recorded yet: the first vectors the index makes are recorded.
    Unrecorded,
    /// The router answers with another model (or size) than the index holds.
    /// Neither the index nor the search uses it until the index is made again.
    Changed { recorded: EmbeddingRecord, model: Option<String>, dimension: Option<usize> },
}

impl EmbeddingCheck {
    /// Whether vectors may be made and asked for.
    pub fn allows(&self) -> bool {
        !matches!(self, EmbeddingCheck::Changed { .. })
    }
}

/// `recorded` against what the router's embedding is now: its model's name
/// (`None` when the row does not say) and the size of the vectors it made
/// (`None` before it made any).
pub fn check(recorded: Option<&EmbeddingRecord>, model: Option<&str>, dimension: Option<usize>) -> EmbeddingCheck {
    let Some(recorded) = recorded else {
        return EmbeddingCheck::Unrecorded;
    };
    let other_model = model.is_some_and(|model| model != recorded.model);
    let other_size = dimension.is_some_and(|dimension| dimension != recorded.dimension);
    if other_model || other_size {
        return EmbeddingCheck::Changed { recorded: recorded.clone(), model: model.map(str::to_string), dimension };
    }
    EmbeddingCheck::Compatible
}

/// The router's embedding row, as the token sees it: its id (what a call
/// names) and the model it answers with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingRow {
    pub id: String,
    pub model: Option<String>,
}

impl EmbeddingRow {
    /// The first row of the embedding kind that is not found down.
    pub fn of(capabilities: &Capabilities) -> Option<Self> {
        capabilities
            .rows_of(ServiceKind::Embedding)
            .find(|row| row.state != ai_router_client::Reach::Down)
            .map(|row| Self { id: row.id.clone(), model: row.model.clone() })
    }
}

impl EmbeddingRow {
    /// The failure of a token that has no embedding row that answers.
    pub fn missing() -> EmbedFailure {
        EmbedFailure::Unavailable("AI-Router has no embedding for this token".to_string())
    }
}

/// Why a text could not be embedded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbedFailure {
    /// The router, or its embedding, is not there: wait for it.
    Unavailable(String),
    /// The router's model is not the index's: wait for the index to be made again.
    Changed(String),
    /// The router answered, and the answer was not vectors.
    Failed(String),
}

impl std::fmt::Display for EmbedFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EmbedFailure::Unavailable(text) | EmbedFailure::Changed(text) | EmbedFailure::Failed(text) => f.write_str(text),
        }
    }
}

/// The text embedding through the router: the vectors, and what they are of.
#[derive(Debug)]
pub struct Embedded {
    pub model: String,
    pub vectors: Vec<Vec<f64>>,
}

/// Embed `texts` with the router's row `row`. The vectors are the router's
/// model's; `options` carries the class (and the window of a background call).
pub async fn embed(client: &RouterClient, row: &EmbeddingRow, texts: &[String], options: &CallOptions) -> Result<Embedded, EmbedFailure> {
    embedded(client.embed(&row.id, texts, options).await)
}

/// [`embed`] of the index: under its window, when the token has a place for it ([`with_a_place`]).
pub async fn embed_under(window: &HeldWindow, client: &RouterClient, row: &EmbeddingRow, texts: &[String]) -> Result<Embedded, EmbedFailure> {
    let options = window.options();
    embedded(with_a_place(|| window.must_stop(), || client.embed(&row.id, texts, &options)).await)
}

fn embedded(answer: Result<ai_router_client::services::Embedded, ai_router_client::Error>) -> Result<Embedded, EmbedFailure> {
    let answer = answer.map_err(|error| {
        if error.is_temporary() || matches!(error.code(), Some("model_down" | "model_not_found")) {
            EmbedFailure::Unavailable(error.to_string())
        } else {
            EmbedFailure::Failed(error.to_string())
        }
    })?;
    let vectors = answer.vectors.into_iter().map(|vector| vector.into_iter().map(f64::from).collect()).collect();
    Ok(Embedded { model: answer.model, vectors })
}

/// The record, and the vectors just made against it: what to do with the
/// record. `Ok(true)`: nothing is recorded, so these are the first and the
/// record is to be written. A model or a size other than the recorded is the
/// index's to stop for ([`EmbedFailure::Changed`]).
pub fn against_record(recorded: Option<&EmbeddingRecord>, made: &Embedded) -> Result<bool, EmbedFailure> {
    let dimension = made.vectors.first().map(Vec::len);
    match check(recorded, Some(&made.model), dimension) {
        EmbeddingCheck::Compatible => Ok(false),
        EmbeddingCheck::Unrecorded => Ok(true),
        EmbeddingCheck::Changed { recorded, .. } => Err(EmbedFailure::Changed(format!(
            "AI-Router's embedding is {} ({} dimensions); the index holds {} ({} dimensions): the index has to be made again",
            made.model,
            dimension.unwrap_or(0),
            recorded.model,
            recorded.dimension
        ))),
    }
}

/// The record a first batch of vectors makes.
pub fn record_of(made: &Embedded) -> Option<EmbeddingRecord> {
    let dimension = made.vectors.first().map(Vec::len).filter(|dimension| *dimension > 0)?;
    Some(EmbeddingRecord { model: made.model.clone(), dimension })
}

// ------------------------------------------------------------ the backend's side

/// The record the backend keeps.
pub fn recorded(app: &crate::services::context::AppContext) -> Option<EmbeddingRecord> {
    app.system.get_system_param(RECORD_KEY).ok().flatten().and_then(|text| serde_json::from_str(&text).ok())
}

/// Keep `record` as the record (the first vectors of an index, or the index
/// made again).
pub fn write_record(app: &crate::services::context::AppContext, record: &EmbeddingRecord) -> Result<(), String> {
    let text = serde_json::to_string(record).map_err(|error| error.to_string())?;
    app.system.set_system_param(RECORD_KEY.to_string(), text).map_err(|error| error.to_string())
}

/// What the settings screen shows of the embedding against the index.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct EmbeddingIndexStatus {
    /// `compatible`: the router's embedding is the index's. `unrecorded`: the
    /// index holds no vectors yet. `changed`: it is another model, the index
    /// and the search do not use it, and the administrator has to index again.
    #[cfg_attr(test, ts(type = "'compatible' | 'unrecorded' | 'changed'"))]
    pub state: &'static str,
    /// The model of the vectors the index holds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recorded_model: Option<String>,
    /// The model the router's embedding answers with.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub router_model: Option<String>,
}

/// The text model whose vectors the search compares with: the one the index
/// holds (the record), else the one AI-Router's embedding answers with, else
/// none (the default model's profile then).
pub fn embedding_model(app: &crate::services::context::AppContext) -> String {
    recorded(app).map(|record| record.model).or_else(|| current_row(app).and_then(|row| row.model)).unwrap_or_default()
}

/// The router's embedding row now, as the last liveness round saw it.
pub fn current_row(app: &crate::services::context::AppContext) -> Option<EmbeddingRow> {
    app.liveness.router().capabilities().and_then(EmbeddingRow::of)
}

/// The settings screen's line for the embedding.
pub fn status_line(app: &crate::services::context::AppContext) -> EmbeddingIndexStatus {
    let recorded = recorded(app);
    let router_model = current_row(app).and_then(|row| row.model);
    let state = match check(recorded.as_ref(), router_model.as_deref(), None) {
        EmbeddingCheck::Compatible => "compatible",
        EmbeddingCheck::Unrecorded => "unrecorded",
        EmbeddingCheck::Changed { .. } => "changed",
    };
    EmbeddingIndexStatus { state, recorded_model: recorded.map(|record| record.model), router_model }
}

/// The vectors of search queries, asked `interactive`: ahead of what the index
/// is embedding. A router that is away, a token with no embedding, and a model
/// other than the index's are the search's to do without: it answers with the
/// words it has.
pub async fn embed_queries(app: &crate::services::context::AppContext, texts: &[String]) -> Result<Vec<Vec<f64>>, EmbedFailure> {
    let settings = app.settings.current();
    let Some(client) = crate::services::ai_router::router_client(&app.clients, &settings.ai_router_url, &settings.ai_router_token) else {
        return Err(EmbedFailure::Unavailable("AI-Router is not set".to_string()));
    };
    let Some(row) = current_row(app) else {
        return Err(EmbeddingRow::missing());
    };
    let recorded = recorded(app);
    if let EmbeddingCheck::Changed { recorded, model, .. } = check(recorded.as_ref(), row.model.as_deref(), None) {
        return Err(EmbedFailure::Changed(format!("AI-Router's embedding is {}; the index holds {}", model.unwrap_or_default(), recorded.model)));
    }
    let made = embed(&client, &row, texts, &CallOptions::class(ai_router_client::LeaseClass::Interactive)).await?;
    against_record(recorded.as_ref(), &made)?;
    Ok(made.vectors)
}

// ----------------------------------------------------------------- the window

/// How often a window is renewed: the router's lease is 60 seconds.
pub const RENEW_EVERY: Duration = Duration::from_secs(20);

/// What the router said of a window since it was opened, and the demand to
/// say in the next renewal.
struct Flags {
    yielded: parking_lot::Mutex<Option<YieldReason>>,
    lapsed: AtomicBool,
    pending: AtomicU64,
    oldest_age_seconds: AtomicU64,
}

/// A window the router gave, kept alive by a task of its own until
/// [`HeldWindow::close`] (or until the router takes it back).
///
/// The caller keeps its list of work and works one item at a time under the
/// window (`X-AI-Window`, [`HeldWindow::options`]); between items it asks
/// [`HeldWindow::must_stop`]. A window the router asks back (`yield`) is
/// finished at the item in hand and given back.
pub struct HeldWindow {
    client: RouterClient,
    id: String,
    row: String,
    max_in_flight: usize,
    flags: Arc<Flags>,
    keeper: tokio::task::JoinHandle<()>,
}

impl HeldWindow {
    /// Ask for a window for `work` and wait up to `wait` for it. `None`: none
    /// was free in time (ask again; the router remembers the demand for a
    /// minute, so the order of the callers holds).
    pub async fn open(client: &RouterClient, work: &WindowWork, demand: Demand, wait: Duration, renew_every: Duration) -> Result<Option<Self>, ai_router_client::Error> {
        let Some(window) = client.open_window(work, demand, wait).await? else {
            return Ok(None);
        };
        let flags = Arc::new(Flags {
            yielded: parking_lot::Mutex::new(None),
            lapsed: AtomicBool::new(false),
            pending: AtomicU64::new(demand.pending),
            oldest_age_seconds: AtomicU64::new(demand.oldest_age_seconds),
        });
        let keeper = tokio::spawn(keep(client.clone(), window.window_id.clone(), window.lease_seconds, renew_every, flags.clone()));
        Ok(Some(Self { client: client.clone(), id: window.window_id, row: window.row, max_in_flight: window.max_in_flight, flags, keeper }))
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    /// The row the window holds: what a call under it names.
    pub fn row(&self) -> &str {
        &self.row
    }

    /// How many calls may run under it at once.
    pub fn max_in_flight(&self) -> usize {
        self.max_in_flight
    }

    /// A call under this window, in the background class.
    pub fn options(&self) -> CallOptions {
        CallOptions::in_window(&self.id)
    }

    /// What is still to be done, for the next renewal to say.
    pub fn set_demand(&self, demand: Demand) {
        self.flags.pending.store(demand.pending, Ordering::Relaxed);
        self.flags.oldest_age_seconds.store(demand.oldest_age_seconds, Ordering::Relaxed);
    }

    /// Whether the router asked for the window back, or it lapsed: finish the
    /// item in hand and send no more.
    pub fn must_stop(&self) -> bool {
        self.flags.lapsed.load(Ordering::Relaxed) || self.flags.yielded.lock().is_some()
    }

    /// Give the window back.
    pub async fn close(self) {
        self.keeper.abort();
        if let Err(error) = self.client.close_window(&self.id).await {
            tracing::debug!(%error, window = self.id, "the window was not given back; it lapses");
        }
    }
}

/// How long a call waits for a place among the token's running calls. The calls that hold the places
/// end by themselves (a caption in seconds, a long recording in minutes); this is for one that does not.
const PLACE_WAIT: Duration = Duration::from_secs(600);

/// Whether the router refused a call because the token has as many running in the class as it may.
pub fn has_no_place(error: &ai_router_client::Error) -> bool {
    error.code() == Some("too_many_running")
}

/// Send a background call, waiting for its place. A token may have so many `batch` calls running at
/// once, and the router refuses the next (`429 too_many_running`) instead of keeping it: the waiting is
/// the caller's. The stages of both index workers share one token, so five of them at once pass a limit
/// of four although each sends one call at a time (performance-2026-12-26.md).
///
/// Only that refusal is waited out; it is the answer when `must_stop` says the window is asked back, or
/// after [`PLACE_WAIT`]. Any other error is the call's own.
pub async fn with_a_place<T, F>(must_stop: impl Fn() -> bool, mut ask: impl FnMut() -> F) -> Result<T, ai_router_client::Error>
where
    F: std::future::Future<Output = Result<T, ai_router_client::Error>>,
{
    let started = tokio::time::Instant::now();
    let mut refusals = 0u32;
    loop {
        let answer = ask().await;
        let pause = match &answer {
            Err(ai_router_client::Error::Status { retry_after_seconds, .. }) if answer.as_ref().is_err_and(has_no_place) => Duration::from_secs(retry_after_seconds.unwrap_or(1).clamp(1, 10)),
            _ => {
                if refusals > 0 {
                    tracing::info!(refusals, waited_ms = started.elapsed().as_millis() as u64, "a background call waited for a place among the token's running calls");
                }
                return answer;
            }
        };
        refusals += 1;
        if must_stop() || started.elapsed() + pause > PLACE_WAIT {
            tracing::warn!(refusals, waited_ms = started.elapsed().as_millis() as u64, "a background call found no place among the token's running calls");
            return answer;
        }
        tokio::time::sleep(pause).await;
    }
}

impl Drop for HeldWindow {
    fn drop(&mut self) {
        self.keeper.abort();
    }
}

/// Renew the window until it is asked back, taken or the keeper is dropped.
async fn keep(client: RouterClient, id: String, lease_seconds: u64, every: Duration, flags: Arc<Flags>) {
    let mut last_renewed = Instant::now();
    loop {
        tokio::time::sleep(every).await;
        let demand = Demand { pending: flags.pending.load(Ordering::Relaxed), oldest_age_seconds: flags.oldest_age_seconds.load(Ordering::Relaxed) };
        match client.renew_window(&id, Some(demand)).await {
            Ok(Some(renewal)) => {
                last_renewed = Instant::now();
                if renewal.state == Renew::Yield {
                    *flags.yielded.lock() = Some(renewal.reason.unwrap_or(YieldReason::Urgent));
                    return;
                }
            }
            // No such window: it ran out, or the router started again.
            Ok(None) => {
                flags.lapsed.store(true, Ordering::Relaxed);
                return;
            }
            // The router is away for the moment: the window is the router's to
            // keep until its lease runs out.
            Err(error) => {
                tracing::debug!(%error, window = id, "a window was not renewed");
                if last_renewed.elapsed() > Duration::from_secs(lease_seconds) {
                    flags.lapsed.store(true, Ordering::Relaxed);
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record() -> EmbeddingRecord {
        EmbeddingRecord { model: "bge-m3".to_string(), dimension: 1024 }
    }

    #[test]
    fn the_record_is_what_the_vectors_are_of() {
        assert_eq!(check(None, Some("bge-m3"), None), EmbeddingCheck::Unrecorded);
        assert_eq!(check(Some(&record()), Some("bge-m3"), Some(1024)), EmbeddingCheck::Compatible);
        assert_eq!(check(Some(&record()), None, None), EmbeddingCheck::Compatible, "a row that does not say its model is asked by the vectors");
        assert!(matches!(check(Some(&record()), Some("e5-large"), None), EmbeddingCheck::Changed { .. }));
        assert!(matches!(check(Some(&record()), Some("bge-m3"), Some(768)), EmbeddingCheck::Changed { .. }), "another size is another model");
        assert!(check(None, Some("e5"), None).allows() && !check(Some(&record()), Some("e5"), None).allows());
    }

    #[test]
    fn the_first_vectors_are_recorded_and_the_others_are_held_to_it() {
        let made = |model: &str, size: usize| Embedded { model: model.to_string(), vectors: vec![vec![0.0; size]; 2] };
        assert_eq!(against_record(None, &made("bge-m3", 1024)), Ok(true));
        assert_eq!(record_of(&made("bge-m3", 1024)), Some(record()));
        assert_eq!(against_record(Some(&record()), &made("bge-m3", 1024)), Ok(false));
        assert!(matches!(against_record(Some(&record()), &made("other", 1024)), Err(EmbedFailure::Changed(_))));
        assert!(matches!(against_record(Some(&record()), &made("bge-m3", 8)), Err(EmbedFailure::Changed(_))));
        assert_eq!(record_of(&Embedded { model: "m".into(), vectors: Vec::new() }), None, "no vector, no record");
    }

    use crate::services::fake_router::FakeRouter;

    async fn window_of(fake: &FakeRouter, every: Duration) -> HeldWindow {
        HeldWindow::open(&fake.client(), &WindowWork::Row("bge".to_string()), Demand { pending: 3, oldest_age_seconds: 7 }, Duration::ZERO, every)
            .await
            .unwrap()
            .expect("the fake gives a window")
    }

    /// A window the router gave is renewed by a task of its own; when the
    /// router asks it back the holder sees it at the next item boundary, and
    /// giving it back tells the router.
    #[tokio::test]
    async fn a_window_is_kept_until_the_router_asks_it_back() {
        let fake = FakeRouter::start().await;
        let window = window_of(&fake, Duration::from_millis(20)).await;
        assert_eq!(window.row(), "bge");
        assert!(!window.must_stop());
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(fake.script.lock().renewals >= 2, "renewed while it is held");
        assert!(!window.must_stop());

        fake.script.lock().yield_windows = true;
        tokio::time::timeout(Duration::from_secs(3), async {
            while !window.must_stop() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the yield is seen");
        let id = window.id().to_string();
        window.close().await;
        assert_eq!(fake.script.lock().closed, [id]);
    }

    /// A window the router no longer has (it lapsed, or the router started
    /// again) stops the holder the same way.
    #[tokio::test]
    async fn a_window_the_router_lost_stops_its_holder() {
        let fake = FakeRouter::start().await;
        let window = window_of(&fake, Duration::from_millis(20)).await;
        fake.script.lock().lose_windows = true;
        tokio::time::timeout(Duration::from_secs(3), async {
            while !window.must_stop() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the lapse is seen");
    }

    /// No window free in time is no window (the caller asks again); a call in
    /// the background class goes under a window or is refused.
    #[tokio::test]
    async fn a_background_call_needs_its_window() {
        let fake = FakeRouter::start().await;
        let row = EmbeddingRow { id: "bge".to_string(), model: Some("bge-m3".to_string()) };
        let texts = vec!["a".to_string(), "b".to_string()];

        let refused = embed(&fake.client(), &row, &texts, &CallOptions::class(ai_router_client::LeaseClass::Batch)).await;
        assert!(matches!(refused, Err(EmbedFailure::Unavailable(_))), "a batch call with no window: {refused:?}");

        let window = window_of(&fake, Duration::from_secs(20)).await;
        let made = embed(&fake.client(), &row, &texts, &window.options()).await.unwrap();
        assert_eq!((made.model.as_str(), made.vectors.len(), made.vectors[0].len()), ("bge-m3", 2, 8));
        let asked = fake.asked("embeddings");
        assert_eq!(asked[1].class.as_deref(), Some("batch"));
        assert_eq!(asked[1].window.as_deref(), Some(window.id()));

        let query = embed(&fake.client(), &row, &texts, &CallOptions::class(ai_router_client::LeaseClass::Interactive)).await.unwrap();
        assert_eq!(query.vectors.len(), 2);
        assert_eq!(fake.asked("embeddings")[2].class.as_deref(), Some("interactive"));

        fake.script.lock().grant_windows = false;
        let none = HeldWindow::open(&fake.client(), &WindowWork::Row("bge".to_string()), Demand::default(), Duration::ZERO, Duration::from_secs(20)).await.unwrap();
        assert!(none.is_none(), "204: none free");
    }

    fn refusal(code: &str) -> ai_router_client::Error {
        ai_router_client::Error::Status { status: 429, code: code.to_string(), retry_after_seconds: Some(1) }
    }

    /// A call the token has no place for is sent again until it has one; another 429 is the caller's at
    /// once, and so is the refusal when the window is asked back or the wait is over.
    #[tokio::test(start_paused = true)]
    async fn a_call_waits_for_its_place_and_for_nothing_else() {
        let sent = std::cell::Cell::new(0u32);
        let ask = |answers_at: u32, code: &'static str| {
            sent.set(sent.get() + 1);
            let answer = if sent.get() >= answers_at { Ok(sent.get()) } else { Err(refusal(code)) };
            async move { answer }
        };
        assert_eq!(with_a_place(|| false, || ask(3, "too_many_running")).await.unwrap(), 3);

        sent.set(0);
        assert_eq!(with_a_place(|| false, || ask(3, "window_required")).await.unwrap_err().code(), Some("window_required"));
        assert_eq!(sent.get(), 1, "not this one's to wait for");

        sent.set(0);
        assert!(has_no_place(&with_a_place(|| sent.get() >= 2, || ask(9, "too_many_running")).await.unwrap_err()));
        assert_eq!(sent.get(), 2, "the window was asked back");

        sent.set(0);
        let started = tokio::time::Instant::now();
        assert!(has_no_place(&with_a_place(|| false, || ask(u32::MAX, "too_many_running")).await.unwrap_err()));
        assert!(started.elapsed() <= PLACE_WAIT && started.elapsed() + Duration::from_secs(2) > PLACE_WAIT);
    }

    #[test]
    fn the_embedding_row_is_the_first_one_not_found_down() {
        use crate::services::fake_router::capabilities;
        let caps: Capabilities = serde_json::from_value(capabilities(&[("embedding", "bge", Some("bge-m3")), ("llm", "gemma", None)])).unwrap();
        assert_eq!(EmbeddingRow::of(&caps), Some(EmbeddingRow { id: "bge".to_string(), model: Some("bge-m3".to_string()) }));
        let none: Capabilities = serde_json::from_value(capabilities(&[("llm", "gemma", None)])).unwrap();
        assert_eq!(EmbeddingRow::of(&none), None);
    }

    /// An app whose settings point at the fake router, and whose register has
    /// what the router said.
    fn app_over(fake: &FakeRouter) -> std::sync::Arc<crate::api::ApiState> {
        let state = crate::api::test_support::test_state();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_router_url: Some(fake.url.clone()),
                ai_router_token: Some(crate::services::fake_router::TOKEN.to_string()),
                ..Default::default()
            })
            .unwrap();
        let capabilities: Capabilities = serde_json::from_value(fake.script.lock().capabilities.clone()).unwrap();
        state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
        state
    }

    /// The embedding model is loaded like the others: the first query after it
    /// was left alone waits for the load. The query is asked with no window and
    /// no time limit of its own (the client's 600 seconds), so a slow first
    /// answer is an answer, not a failure (index-waits-for-the-window-2026-11-15.md).
    #[tokio::test]
    async fn the_first_query_after_the_model_was_left_alone_is_only_late() {
        let fake = FakeRouter::start().await;
        let app = app_over(&fake);
        fake.script.lock().embed_delay_ms = 400;
        let started = Instant::now();
        let vectors = embed_queries(&app, &["where is the report".to_string()]).await.unwrap();
        assert_eq!(vectors.len(), 1);
        assert!(started.elapsed() >= Duration::from_millis(400));
        let asked = fake.asked("embeddings");
        assert_eq!((asked[0].class.as_deref(), asked[0].window.as_deref()), (Some("interactive"), None), "no window to wait for");
        assert!(fake.asked("windows").is_empty());
    }

    /// A search query is asked `interactive`, ahead of what the index sends.
    /// With no router, no embedding for the token, or another model than the
    /// index holds, the search does without the vectors and says why.
    #[tokio::test]
    async fn a_query_is_embedded_interactive_and_the_search_does_without_what_it_cannot_have() {
        let fake = FakeRouter::start().await;
        let app = app_over(&fake);
        let queries = vec!["where is the report".to_string()];

        let vectors = embed_queries(&app, &queries).await.unwrap();
        assert_eq!((vectors.len(), vectors[0].len()), (1, 8));
        let asked = fake.asked("embeddings");
        assert_eq!((asked[0].class.as_deref(), asked[0].window.as_deref()), (Some("interactive"), None));
        assert_eq!(status_line(&app).state, "unrecorded");

        write_record(&app, &EmbeddingRecord { model: "bge-m3".to_string(), dimension: 8 }).unwrap();
        assert_eq!(status_line(&app).state, "compatible");
        assert!(embed_queries(&app, &queries).await.is_ok());

        // The router's model is another: the index is not what it answers for.
        write_record(&app, &EmbeddingRecord { model: "old-model".to_string(), dimension: 8 }).unwrap();
        let line = status_line(&app);
        assert_eq!((line.state, line.recorded_model.as_deref(), line.router_model.as_deref()), ("changed", Some("old-model"), Some("bge-m3")));
        let asked_before = fake.asked("embeddings").len();
        assert!(matches!(embed_queries(&app, &queries).await, Err(EmbedFailure::Changed(_))));
        assert_eq!(fake.asked("embeddings").len(), asked_before, "not asked");

        // An answer of another size is refused too, whatever the row says.
        write_record(&app, &EmbeddingRecord { model: "bge-m3".to_string(), dimension: 1024 }).unwrap();
        assert!(matches!(embed_queries(&app, &queries).await, Err(EmbedFailure::Changed(_))));

        // No embedding for the token; and no router at all.
        app.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, serde_json::from_value(crate::services::fake_router::capabilities(&[("llm", "gemma", None)])).unwrap()));
        assert!(matches!(embed_queries(&app, &queries).await, Err(EmbedFailure::Unavailable(_))));
        app.settings.save(&crate::common::settings::SettingsLayer { ai_router_url: Some(String::new()), ai_router_token: Some(String::new()), ..Default::default() }).unwrap();
        assert!(matches!(embed_queries(&app, &queries).await, Err(EmbedFailure::Unavailable(_))));
    }

    /// The index worker writes the first record and cannot overwrite it; only
    /// the administrator's reindex changes what the index holds.
    #[tokio::test]
    async fn the_worker_records_the_first_vectors_and_cannot_overwrite_them() {
        use axum::response::IntoResponse;
        let state = crate::api::test_support::test_state();
        let record = |model: &str| EmbeddingRecord { model: model.to_string(), dimension: 1024 };
        let write = |model: &str| {
            let state = state.clone();
            let record = record(model);
            async move { crate::api::embedding_index::worker_write_record(axum::extract::State(state), axum::Json(record)).await.into_response().status() }
        };
        assert_eq!(write("bge-m3").await, axum::http::StatusCode::NO_CONTENT);
        assert_eq!(recorded(&state), Some(record("bge-m3")));
        assert_eq!(write("bge-m3").await, axum::http::StatusCode::NO_CONTENT, "the same again is no change");
        assert_eq!(write("other").await, axum::http::StatusCode::CONFLICT, "another model is not recorded over it");
        assert_eq!(recorded(&state), Some(record("bge-m3")));
        let empty = EmbeddingRecord { model: String::new(), dimension: 0 };
        assert_eq!(crate::api::embedding_index::worker_write_record(axum::extract::State(state.clone()), axum::Json(empty)).await.into_response().status(), axum::http::StatusCode::BAD_REQUEST);
    }
}

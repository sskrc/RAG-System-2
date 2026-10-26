//! The handles the work below the HTTP layer shares: the stores, the files,
//! the pools, the HTTP clients, the event channel and who is an admin. Made
//! once at the start; the API's state holds it (`ApiState` derefs to it),
//! and the services, the workers and the chat take it instead of the API's
//! state (architecture-review-2026-10-10.md AR-5). What the work keeps
//! between calls (who is doing what now, what was answered lately) is here
//! too, not in statics (AR-7).

use crate::services::photo_search_jobs::PhotoSearchIndexJob;
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use std::sync::Arc;

/// The receiving end of a queue a supervised worker reads, held between its
/// runs: a worker started again after a panic reads the same queue (the
/// senders are elsewhere and stay).
pub type SharedReceiver<T> = Arc<tokio::sync::Mutex<tokio::sync::mpsc::Receiver<T>>>;

/// Cloned where work moves to a blocking thread: every field is a handle.
#[derive(Clone)]
pub struct AppContext {
    pub metadata: Arc<TreeStore>,
    /// What the server keeps beside the tree: the audit log, `system_kv`,
    /// the share links, the published pages, the files' index state.
    pub system: Arc<crate::stores::system_store::SystemStore>,
    /// The one way the tree and file contents change, and who may see or
    /// change what (`fsops`).
    pub files: Arc<crate::fsops::FileOps>,
    pub settings: Arc<crate::stores::settings_store::SettingsStore>,
    pub storage: Storage,
    pub media_metadata_store: Arc<crate::stores::media_metadata::MediaMetadataStore>,
    pub photo_store: Arc<crate::stores::photo_store::PhotoStore>,
    /// The chat's conversations. The browser keeps no copy
    /// (ai-chat-session-storage-2026-09-23.md).
    pub ai_chat_store: Arc<crate::stores::ai_chat_store::AiChatStore>,
    /// The rows behind the session cookie (security-review-fixes-2026-10-06.md SR-48).
    pub session_store: Arc<crate::stores::session_store::SessionStore>,
    /// Whether the accounts behind shares and pages are still the directory's
    /// (security-review-2026-10-10.md SD-43).
    pub directory: Arc<crate::common::directory_accounts::Directory>,
    /// What visitors have put into each writable share (SC-40).
    pub share_uploads: Arc<crate::stores::share_uploads::ShareUploadStore>,
    pub admins: Arc<crate::common::admin::AdminResolver>,
    pub mount_point: String,
    /// The HTTP clients, one per kind of destination: the AI services (the
    /// AI token in every request), the support services, the office server,
    /// third parties and the identity provider (`common::http::Clients`; a
    /// test holds the AI client to the AI services, SD-45).
    pub clients: crate::common::http::Clients,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    /// Live FUSE audit level, shared with `VirtualFS`; `PATCH /config` updates it.
    pub audit_level: Arc<crate::common::audit::AuditLevelHandle>,
    /// Rebuilds of the photo vector points and the lexical index. Bounded and
    /// lossy on purpose: every job is recomputable and the worker's startup
    /// reconcile picks up whatever a full queue dropped.
    pub photo_search_index_tx: tokio::sync::mpsc::Sender<PhotoSearchIndexJob>,
    /// The durable task queue (AI stages, RAG indexing), shared by the API,
    /// the in-process workers and the chat.
    pub task_queue: Arc<crate::services::task_queue::TaskQueue>,
    /// The jobs users wait for (conversions, upscales), started from the API
    /// and the chat.
    pub user_jobs: Arc<crate::services::user_jobs::UserJobManager>,
    /// Credential handed to AI nodes (`FS_AI_INTERNAL_API_TOKEN`): the AI
    /// client carries it to the AI services. The backend accepts it on no
    /// route of its own.
    pub ai_internal_token: Option<String>,
    /// The news that sessions ended, for the long connections and the chat
    /// turns to look at theirs at once.
    pub session_news: crate::services::sessions::SessionNews,
    /// The photo derivatives being made now, and the drops of their cache.
    pub derivative_runs: Arc<crate::services::photo_derivatives::DerivativeRuns>,
    /// The search queries encoded lately.
    pub clip_queries: Arc<crate::services::clip::QueryVectors>,
    /// The catch-up requests of the event-bus subscribers that can lose work.
    pub catch_ups: Arc<crate::common::catch_up::CatchUps>,
    /// What the LLM servers said of their models lately, and the Ollama
    /// pulls running now (`common::ollama::Pulls`): the chat, the benchmark
    /// and the index worker's pulls (through `/api/v1/worker/llm/ready`) share
    /// them, so a model is pulled once and its progress is seen by the chat.
    pub llm_models: Arc<crate::common::llm::ModelCatalog<crate::common::ollama::Pulls>>,
    /// Each model row's slots: how many calls it takes at once
    /// (`services::llm_slots`).
    pub llm_slots: Arc<crate::services::llm_slots::LlmSlots>,
    /// Which of several rows takes a piece of work, and the work running
    /// on each group (`services::row_choice`).
    pub row_choice: Arc<crate::services::row_choice::RowChoice>,
    /// Reading a text aloud: the user's one request at a time, and what the
    /// engine said of itself lately (`services::speech`).
    pub speech: Arc<crate::services::speech::Speech>,
    /// What was translated for the subtitles lately, and who is translating
    /// (`services::subtitle_translate`).
    pub subtitle_translations: Arc<crate::services::subtitle_translate::TranslationCache>,
    /// The vector store (`common::qdrant::Qdrant`): where it is, its key and
    /// its collections, read once.
    pub qdrant: crate::common::qdrant::Qdrant,
    /// Whether each service answers, as the last background round found it
    /// (`services::liveness`). The requests read it and never probe.
    pub liveness: Arc<crate::services::liveness::Liveness>,
}

impl AppContext {
    /// Where the jobs write what failed (`fsops::ops_log`).
    pub fn ops_log(&self) -> crate::fsops::ops_log::OpsLog {
        self.files.ops_log()
    }

    /// What a verified session (login, or a request carrying the cookie)
    /// says about `uid`: an admin grant until `admin_until` (unix seconds,
    /// when that admin session expires), or none at all. Authoritative per
    /// call: `is_admin = false` revokes a remembered grant, so a downgrade in
    /// the IdP takes effect at the user's next session.
    pub fn set_oidc_admin_uid(&self, uid: u32, is_admin: bool, admin_until: u64) {
        if is_admin {
            self.admins.grants().grant(uid, admin_until);
        } else {
            self.admins.grants().revoke(uid);
        }
    }

    pub fn is_admin_uid(&self, uid: u32) -> bool {
        self.admins.is_admin(uid)
    }
}

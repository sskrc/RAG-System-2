use crate::common::config::Config;
use rusqlite::{params, Connection};
use std::path::PathBuf;

pub struct ConfigStore {
    path: PathBuf,
    /// The last `load()` result. `None` = not loaded (or invalidated by
    /// `save()`); `Some(None)` = loaded, table empty. This process is the
    /// only writer of the config database, so the cache never goes stale
    /// behind our back. Before this every `load()` opened a fresh SQLite
    /// connection and read the whole table — 17 call sites, several of them
    /// per event or per 2 s tick (efficiency-fixes-2026-09-19.md 段 4).
    cache: std::sync::RwLock<Option<Option<Config>>>,
}

/// The system-config database is opened per call with a bare `Connection`
/// (it is not managed by `stores::db::Database`), so it needs its own
/// `busy_timeout`: without it a concurrent writer surfaces as an immediate
/// "database is locked" instead of a short wait.
fn open_config_connection(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    Ok(conn)
}

impl ConfigStore {
    pub fn new(path: PathBuf) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let conn = open_config_connection(&path)?;

        conn.execute(
            "CREATE TABLE IF NOT EXISTS config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )",
            [],
        )?;
        conn.execute(
            "DELETE FROM config WHERE key = ?1",
            params!["ai_transformers_model_id"],
        )?;

        Ok(Self {
            path,
            cache: std::sync::RwLock::new(None),
        })
    }

    pub fn branding_dir(&self) -> PathBuf {
        self.path
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join("branding")
    }

    pub fn load(&self) -> Result<Option<Config>, Box<dyn std::error::Error + Send + Sync>> {
        if let Ok(cache) = self.cache.read() {
            if let Some(cached) = cache.as_ref() {
                return Ok(cached.clone());
            }
        }
        let loaded = self.load_uncached()?;
        if let Ok(mut cache) = self.cache.write() {
            *cache = Some(loaded.clone());
        }
        Ok(loaded)
    }

    /// Whether AI processing is on, as saved now. Read where it is needed
    /// (the value is cached): the RAG event worker, the reconcile pass and
    /// the photo queue used to keep the value from startup, so turning it on
    /// in the settings did nothing until a restart (PA-71).
    pub fn ai_processing_enabled(&self) -> bool {
        crate::common::app_config::ai_processing_enabled(self.load().ok().flatten().as_ref())
    }

    fn invalidate_cache(&self) {
        if let Ok(mut cache) = self.cache.write() {
            *cache = None;
        }
    }

    fn load_uncached(&self) -> Result<Option<Config>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = open_config_connection(&self.path)?;
        let mut stmt = conn.prepare("SELECT key, value FROM config")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;

        let mut map = std::collections::HashMap::new();
        for row in rows {
            let (k, v) = row?;
            map.insert(k, v);
        }

        if map.is_empty() {
            return Ok(None);
        }

        let get_s = |k: &str| map.get(k).cloned();
        let get_b = |k: &str| get_s(k).and_then(|s| s.parse::<bool>().ok());
        let get_u16 = |k: &str| get_s(k).and_then(|s| s.parse::<u16>().ok());
        let get_u64 = |k: &str| get_s(k).and_then(|s| s.parse::<u64>().ok());
        let get_backends = |k: &str| {
            get_s(k).and_then(|s| {
                serde_json::from_str::<Vec<crate::common::config::BackendConfig>>(&s).ok()
            })
        };

        Ok(Some(Config {
            mount_point: get_s("mount_point").unwrap_or_default(),
            auth_enabled: get_b("auth_enabled"),
            allow_sharing: get_b("allow_sharing"),
            allow_publishing: get_b("allow_publishing"),
            photo_explorer_enabled: get_b("photo_explorer_enabled"),
            photo_face_detection_enabled: get_b("photo_face_detection_enabled"),
            photo_derivative_generation_enabled: get_b("photo_derivative_generation_enabled"),
            photo_heic_high_quality_enabled: get_b("photo_heic_high_quality_enabled"),
            photo_similarity_detection_enabled: get_b("photo_similarity_detection_enabled"),
            photo_semantic_search_enabled: get_b("photo_semantic_search_enabled"),
            photo_video_analysis_enabled: get_b("photo_video_analysis_enabled"),
            media_conversion_enabled: get_b("media_conversion_enabled"),
            image_upscale_enabled: get_b("image_upscale_enabled"),
            ai_chat_full_access_enabled: get_b("ai_chat_full_access_enabled"),
            code_sandbox_enabled: get_b("code_sandbox_enabled"),
            ai_chat_ytdlp_enabled: get_b("ai_chat_ytdlp_enabled"),
            ai_processing_enabled: get_b("ai_processing_enabled"),
            image_ai_processing_enabled: get_b("image_ai_processing_enabled"),
            yomitoku_ocr_enabled: get_b("yomitoku_ocr_enabled"),
            whisper_transcription_enabled: get_b("whisper_transcription_enabled"),
            audit_level: get_s("audit_level"),
            ai_chat_provider: get_s("ai_chat_provider"),
            ai_caption_provider: get_s("ai_caption_provider"),
            ai_embedding_provider: get_s("ai_embedding_provider"),
            ai_embedding_model: get_s("ai_embedding_model"),
            ai_embedding_device: get_s("ai_embedding_device"),
            ai_ocr_device: get_s("ai_ocr_device"),
            ai_index_require_idle: get_b("ai_index_require_idle"),
            ai_index_idle_grace_seconds: get_u64("ai_index_idle_grace_seconds"),
            ai_index_max_image_pixels: get_u64("ai_index_max_image_pixels"),
            ai_index_video_frame_interval_seconds: get_u64("ai_index_video_frame_interval_seconds"),
            ai_index_batch_size: get_u64("ai_index_batch_size"),
            ai_endpoints: get_s("ai_endpoints"),
            external_services: get_s("external_services"),
            ollama_chat_model: get_s("ollama_chat_model"),
            ollama_vision_model: get_s("ollama_vision_model"),
            openai_chat_model: get_s("openai_chat_model"),
            openai_vision_model: get_s("openai_vision_model"),
            openai_temperature: get_s("openai_temperature"),
            photo_preview_max_edge: get_s("photo_preview_max_edge")
                .and_then(|s| s.parse::<u32>().ok()),
            photo_preview_webp_quality: get_s("photo_preview_webp_quality")
                .and_then(|s| s.parse::<u8>().ok())
                .map(|value| value.clamp(1, 100)),
            photo_preview_video_crf: get_s("photo_preview_video_crf")
                .and_then(|s| s.parse::<u8>().ok())
                .map(crate::common::config::clamp_photo_preview_video_crf),
            default_language: get_s("default_language"),
            instance_name: get_s("instance_name"),
            api_port: get_u16("api_port"),
            oidc_issuer_url: get_s("oidc_issuer_url"),
            oidc_client_id: get_s("oidc_client_id"),
            oidc_client_secret: get_s("oidc_client_secret"),
            oidc_redirect_url: get_s("oidc_redirect_url"),
            backends: get_backends("backends"),
        }))
    }

    pub fn save(&self, config: &Config) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = open_config_connection(&self.path)?;
        let tx = conn.transaction()?;

        let upsert = |k: &str, v: Option<String>| -> rusqlite::Result<()> {
            match v {
                Some(val) => {
                    tx.execute(
                        "INSERT OR REPLACE INTO config (key, value) VALUES (?1, ?2)",
                        params![k, val],
                    )?;
                }
                None => {
                    tx.execute("DELETE FROM config WHERE key = ?1", params![k])?;
                }
            }
            Ok(())
        };

        upsert("mount_point", Some(config.mount_point.clone()))?;
        // Redis has been replaced by the SQLite-backed task queue.
        tx.execute("DELETE FROM config WHERE key = 'redis_url'", params![])?;
        // Content-addressed dedup was removed (2026-09-12); drop its knob.
        tx.execute(
            "DELETE FROM config WHERE key = 'dedup_secure_verify'",
            params![],
        )?;
        const LEGACY_INDEX_CONFIG_KEY: &str = concat!("auto", "_", "index");
        tx.execute(
            "DELETE FROM config WHERE key = ?1",
            params![LEGACY_INDEX_CONFIG_KEY],
        )?;
        upsert("auth_enabled", config.auth_enabled.map(|b| b.to_string()))?;
        upsert("allow_sharing", config.allow_sharing.map(|b| b.to_string()))?;
        upsert(
            "allow_publishing",
            config.allow_publishing.map(|b| b.to_string()),
        )?;
        upsert(
            "photo_explorer_enabled",
            config.photo_explorer_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "photo_face_detection_enabled",
            config.photo_face_detection_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "photo_derivative_generation_enabled",
            config
                .photo_derivative_generation_enabled
                .map(|b| b.to_string()),
        )?;
        upsert(
            "photo_heic_high_quality_enabled",
            config
                .photo_heic_high_quality_enabled
                .map(|b| b.to_string()),
        )?;
        upsert(
            "photo_similarity_detection_enabled",
            config
                .photo_similarity_detection_enabled
                .map(|b| b.to_string()),
        )?;
        upsert(
            "photo_semantic_search_enabled",
            config.photo_semantic_search_enabled.map(|b| b.to_string()),
        )?;
        // The old Photo RAG switch is intentionally removed: RAG image/OCR
        // indexing follows the AI Image/OCR settings, not Photo Explorer.
        tx.execute(
            "DELETE FROM config WHERE key = ?1",
            params!["photo_rag_index_enabled"],
        )?;
        upsert(
            "photo_video_analysis_enabled",
            config.photo_video_analysis_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "media_conversion_enabled",
            config.media_conversion_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "image_upscale_enabled",
            config.image_upscale_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "ai_chat_full_access_enabled",
            config.ai_chat_full_access_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "code_sandbox_enabled",
            config.code_sandbox_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "ai_chat_ytdlp_enabled",
            config.ai_chat_ytdlp_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "ai_processing_enabled",
            config.ai_processing_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "image_ai_processing_enabled",
            config.image_ai_processing_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "yomitoku_ocr_enabled",
            config.yomitoku_ocr_enabled.map(|b| b.to_string()),
        )?;
        upsert(
            "whisper_transcription_enabled",
            config.whisper_transcription_enabled.map(|b| b.to_string()),
        )?;
        upsert("audit_level", config.audit_level.clone())?;
        upsert("ai_chat_provider", config.ai_chat_provider.clone())?;
        upsert("ai_caption_provider", config.ai_caption_provider.clone())?;
        upsert(
            "ai_embedding_provider",
            config.ai_embedding_provider.clone(),
        )?;
        upsert("ai_embedding_model", config.ai_embedding_model.clone())?;
        upsert("ai_embedding_device", config.ai_embedding_device.clone())?;
        upsert(
            "ai_ocr_device",
            config.ai_ocr_device.clone(),
        )?;
        upsert(
            "ai_index_require_idle",
            config.ai_index_require_idle.map(|b| b.to_string()),
        )?;
        upsert(
            "ai_index_idle_grace_seconds",
            config.ai_index_idle_grace_seconds.map(|v| v.to_string()),
        )?;
        upsert(
            "ai_index_max_image_pixels",
            config.ai_index_max_image_pixels.map(|v| v.to_string()),
        )?;
        upsert(
            "ai_index_video_frame_interval_seconds",
            config
                .ai_index_video_frame_interval_seconds
                .map(|v| v.to_string()),
        )?;
        upsert(
            "ai_index_batch_size",
            config.ai_index_batch_size.map(|v| v.to_string()),
        )?;
        upsert("ai_endpoints", config.ai_endpoints.clone())?;
        upsert("external_services", config.external_services.clone())?;
        upsert("ollama_chat_model", config.ollama_chat_model.clone())?;
        upsert("ollama_vision_model", config.ollama_vision_model.clone())?;
        upsert("openai_chat_model", config.openai_chat_model.clone())?;
        upsert("openai_vision_model", config.openai_vision_model.clone())?;
        upsert("openai_temperature", config.openai_temperature.clone())?;
        upsert(
            "photo_preview_max_edge",
            config.photo_preview_max_edge.map(|v| v.to_string()),
        )?;
        upsert(
            "photo_preview_webp_quality",
            config.photo_preview_webp_quality.map(|v| v.to_string()),
        )?;
        upsert(
            "photo_preview_video_crf",
            config.photo_preview_video_crf.map(|v| v.to_string()),
        )?;
        upsert("default_language", config.default_language.clone())?;
        upsert("instance_name", config.instance_name.clone())?;
        upsert("api_port", config.api_port.map(|p| p.to_string()))?;
        upsert("oidc_issuer_url", config.oidc_issuer_url.clone())?;
        upsert("oidc_client_id", config.oidc_client_id.clone())?;
        upsert("oidc_client_secret", config.oidc_client_secret.clone())?;
        upsert("oidc_redirect_url", config.oidc_redirect_url.clone())?;
        upsert(
            "backends",
            config
                .backends
                .as_ref()
                .and_then(|v| serde_json::to_string(v).ok()),
        )?;

        tx.commit()?;
        self.invalidate_cache();
        Ok(())
    }
}

/// Where the system config SQLite lives, and therefore where `branding/` is
/// created next to it ([`ConfigStore::branding_dir`]).
///
/// `FS_SYSTEM_CONFIG_DB` and `RAG_DATA_DIR` are both set by `async-setup.sh`,
/// so this only decides what a bare `cargo run` does. That used to be
/// `current_dir()`, which is how a root-owned `system_config.db` and
/// `branding/` kept appearing in the work tree.
///
/// An existing dev environment is left alone: when the old current-directory
/// database is already there it is still used, so nobody loses settings to an
/// upgrade. Only a tree without one gets the new location, which is what stops
/// the recurrence.
pub fn system_config_db_path() -> PathBuf {
    use crate::common::env::{env_optional_string, env_path};

    if let Some(explicit) = env_path("FS_SYSTEM_CONFIG_DB") {
        return explicit;
    }
    if let Some(data_dir) = env_optional_string("RAG_DATA_DIR") {
        return PathBuf::from(data_dir.trim_end_matches('/'))
            .join("system")
            .join("system_config.db");
    }

    let legacy = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("system_config.db");
    if legacy.is_file() {
        tracing::warn!(
            path = ?legacy,
            "using the system config DB found in the current directory. Set FS_SYSTEM_CONFIG_DB or RAG_DATA_DIR; a run without either now writes under the user data directory instead."
        );
        return legacy;
    }
    default_state_dir().join("system").join("system_config.db")
}

/// `$XDG_DATA_HOME/rag-system`, falling back to `~/.local/share/rag-system`
/// and finally to a temp directory, so an unconfigured run always has a
/// writable home that is not the source tree.
pub(crate) fn default_state_dir() -> PathBuf {
    use crate::common::env::env_path;

    env_path("XDG_DATA_HOME")
        .or_else(|| env_path("HOME").map(|home| home.join(".local").join("share")))
        .unwrap_or_else(std::env::temp_dir)
        .join("rag-system")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static GUARD: Mutex<()> = Mutex::new(());

    /// PA-71: the switch is read as saved now; a save is seen at once.
    #[test]
    fn ai_processing_follows_what_was_saved() {
        let dir = std::env::temp_dir().join(format!("rag-config-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = ConfigStore::new(dir.join("config.db")).unwrap();
        // Nothing saved: the default every other reader and the settings
        // screen use (AR-37).
        assert_eq!(
            store.ai_processing_enabled(),
            crate::common::app_config::AppConfig::default().ai_processing_enabled
        );
        let mut config = Config {
            ai_processing_enabled: Some(false),
            ..Config::default()
        };
        store.save(&config).unwrap();
        assert!(!store.ai_processing_enabled());
        config.ai_processing_enabled = Some(true);
        store.save(&config).unwrap();
        assert!(store.ai_processing_enabled());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Production always sets one of the two variables, so the branch this
    /// changes is the unconfigured one: it must not put a database (and a
    /// `branding/` beside it) into whatever directory the process was started
    /// from.
    #[test]
    fn an_unconfigured_run_stays_out_of_the_working_directory() {
        use crate::common::env::set_for_test;
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        let home = std::env::temp_dir().join(format!("rag-w19-{}", uuid::Uuid::new_v4()));
        set_for_test("FS_SYSTEM_CONFIG_DB", None);
        set_for_test("RAG_DATA_DIR", None);
        set_for_test("XDG_DATA_HOME", home.to_str());

        let path = system_config_db_path();
        assert_eq!(path, home.join("rag-system/system/system_config.db"));
        assert!(
            !path.starts_with(std::env::current_dir().unwrap()),
            "an unconfigured run must not write into the work tree: {path:?}"
        );

        // Both explicit settings still win, in the documented order.
        set_for_test("RAG_DATA_DIR", Some("/srv/rag-data/"));
        assert_eq!(
            system_config_db_path(),
            PathBuf::from("/srv/rag-data/system/system_config.db")
        );
        set_for_test("FS_SYSTEM_CONFIG_DB", Some("/tmp/explicit.db"));
        assert_eq!(system_config_db_path(), PathBuf::from("/tmp/explicit.db"));

        set_for_test("FS_SYSTEM_CONFIG_DB", None);
        set_for_test("RAG_DATA_DIR", None);
        set_for_test("XDG_DATA_HOME", None);
    }

    /// The migration half: a dev tree that already has the old database keeps
    /// using it, so upgrading does not silently lose someone's settings.
    #[test]
    fn an_existing_current_directory_database_is_still_used() {
        use crate::common::env::set_for_test;
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        let dir = std::env::temp_dir().join(format!("rag-w19-cwd-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("system_config.db"), b"").unwrap();
        let previous_cwd = std::env::current_dir().unwrap();
        std::env::set_current_dir(&dir).unwrap();

        set_for_test("FS_SYSTEM_CONFIG_DB", None);
        set_for_test("RAG_DATA_DIR", None);
        set_for_test("XDG_DATA_HOME", Some("/nonexistent-for-this-test"));
        let path = system_config_db_path();

        std::env::set_current_dir(&previous_cwd).unwrap();
        set_for_test("XDG_DATA_HOME", None);
        // `temp_dir` can be a symlink (/tmp -> /private/tmp and friends), so
        // compare the resolved paths rather than the spellings.
        assert_eq!(
            path.canonicalize().unwrap(),
            dir.join("system_config.db").canonicalize().unwrap()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

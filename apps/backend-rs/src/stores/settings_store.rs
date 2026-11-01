//! The settings as everyone reads them: the saved rows over the
//! environment over the defaults (architecture-review-settings-2026-10-17.md).
//!
//! The readers used to lay the sources over each other five ways (the
//! start, `resolve_app_config`, `load()` with an `unwrap_or` of their own,
//! the chat's `resolve_config_bool`, the index worker's key names), each
//! with its own defaults (AR-37). [`SettingsStore::current`] is the one.

use crate::common::ai_services::Offered;
use crate::common::settings::{Environment, Settings, SettingsLayer};
use crate::stores::db::{begin_write, Database};
use rusqlite::params;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

pub struct SettingsStore {
    db: Database,
    branding_dir: PathBuf,
    /// The environment's settings, read once when the store is opened.
    environment: Environment,
    /// [`Self::current`], until a save. This process is the only writer of
    /// the settings database, so the cache never goes stale behind its back
    /// (efficiency-fixes-2026-09-19.md 段 4).
    cache: RwLock<Option<(SettingsLayer, Arc<Settings>)>>,
    /// The kinds of work the AI-Router token may use (ai-router-2026-11-01.md
    /// C1), put here by the liveness round: what [`Self::in_effect`] turns the
    /// AI switches off by. A copy of what `Liveness::router` knows, kept
    /// beside the settings because that is what the workers that plan the work
    /// read. Nothing until the router first answers; in a test, which is not
    /// about it, everything.
    offered: RwLock<Offered>,
    /// The model AI-Router's picture embedding makes its vectors with, as it
    /// last said: what the photo workers and the search compare the stored
    /// vectors with. None until it has said (in a test, the default one).
    clip_model: RwLock<Option<String>>,
}

impl SettingsStore {
    /// The settings database at `path`, with its own schema
    /// ([`crate::stores::db::CONFIG`]), and the environment's settings.
    pub fn new(path: PathBuf, environment: Environment) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let branding_dir = path.parent().unwrap_or_else(|| std::path::Path::new(".")).join("branding");
        #[cfg(test)]
        let clip_model = Some(crate::common::photo_embedding::TEST_MODEL.to_string());
        #[cfg(not(test))]
        let clip_model = None;
        Ok(Self {
            db: Database::open(&path, &crate::stores::db::CONFIG)?,
            branding_dir,
            environment,
            cache: RwLock::new(None),
            offered: RwLock::new(if cfg!(test) { Offered::all() } else { Offered::default() }),
            clip_model: RwLock::new(clip_model),
        })
    }

    pub fn branding_dir(&self) -> PathBuf {
        self.branding_dir.clone()
    }

    /// What the environment sets, in its two parts.
    pub fn environment(&self) -> &Environment {
        &self.environment
    }

    /// The settings as they apply now.
    pub fn current(&self) -> Arc<Settings> {
        self.cached().1
    }

    /// The settings as they apply now, with each AI switch off where the
    /// AI-Router token may not use the kind of work it asks for
    /// (`Settings::in_effect`): for the code that hands out work. The settings
    /// screen shows [`Self::current`].
    pub fn in_effect(&self) -> Settings {
        self.current().in_effect(&self.offered())
    }

    /// The kinds of work the AI-Router token may use.
    pub fn offered(&self) -> Offered {
        self.offered.read().map(|offered| offered.clone()).unwrap_or_default()
    }

    /// The router's answer: the kinds the token may use.
    pub(crate) fn set_offered(&self, offered: Offered) {
        if let Ok(mut held) = self.offered.write() {
            *held = offered;
        }
    }

    /// The model of the router's picture embedding, when it has said.
    pub fn clip_model(&self) -> Option<String> {
        self.clip_model.read().ok().and_then(|held| held.clone())
    }

    /// The router's answer: the picture embedding's model. Whether it is another
    /// than before (a first answer is not).
    pub(crate) fn set_clip_model(&self, model: String) -> bool {
        let Ok(mut held) = self.clip_model.write() else { return false };
        let changed = held.as_ref().is_some_and(|before| *before != model);
        *held = Some(model);
        changed
    }

    /// What has been saved (the rows of the settings database).
    pub fn stored(&self) -> SettingsLayer {
        self.cached().0
    }

    fn cached(&self) -> (SettingsLayer, Arc<Settings>) {
        if let Ok(cache) = self.cache.read() {
            if let Some(cached) = cache.as_ref() {
                return cached.clone();
            }
        }
        let stored = self.read_rows().unwrap_or_else(|error| {
            tracing::error!(%error, "could not read the saved settings; the environment's and the defaults apply");
            SettingsLayer::default()
        });
        let current = Arc::new(self.environment.resolve(&stored));
        if let Ok(mut cache) = self.cache.write() {
            *cache = Some((stored.clone(), current.clone()));
        }
        (stored, current)
    }

    fn read_rows(&self) -> Result<SettingsLayer, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.db.reader();
        let mut statement = conn.prepare("SELECT key, value FROM settings")?;
        let rows = statement
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<Result<std::collections::HashMap<_, _>, _>>()?;
        Ok(SettingsLayer::from_rows(&rows))
    }

    /// Save `layer` as the saved settings: a key it does not set has no row.
    pub fn save(&self, layer: &SettingsLayer) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        for (key, value) in layer.to_rows() {
            match value {
                Some(value) => tx.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)", params![key, value])?,
                None => tx.execute("DELETE FROM settings WHERE key = ?1", params![key])?,
            };
        }
        tx.commit()?;
        if let Ok(mut cache) = self.cache.write() {
            *cache = None;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-71: a save is seen at once; a key never saved reads as the
    /// environment's, then the default (AR-37).
    #[test]
    fn the_settings_follow_what_was_saved() {
        let dir = std::env::temp_dir().join(format!("rag-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let environment = Environment {
            explicit: SettingsLayer { instance_name: Some("from-env".into()), ..Default::default() },
            defaulted: SettingsLayer::default(),
        };
        let store = SettingsStore::new(dir.join("config.db"), environment).unwrap();
        assert_eq!(store.current().ai_processing_enabled, Settings::default().ai_processing_enabled);
        assert_eq!(store.current().instance_name, "from-env");
        store.save(&SettingsLayer { ai_processing_enabled: Some(false), instance_name: Some("saved".into()), ..Default::default() }).unwrap();
        assert!(!store.current().ai_processing_enabled);
        assert_eq!(store.current().instance_name, "saved");
        store.save(&SettingsLayer::default()).unwrap();
        assert!(store.current().ai_processing_enabled);
        assert!(store.stored().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }


    /// The model of the router's picture embedding: the first answer is not a
    /// change; the same again is not; another is (and asks for the photos'
    /// vectors again, `liveness`).
    #[test]
    fn a_new_picture_embedding_model_is_a_change_and_the_first_is_not() {
        let dir = std::env::temp_dir().join(format!("rag-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SettingsStore::new(dir.join("config.db"), Environment::default()).unwrap();
        *store.clip_model.write().unwrap() = None;
        assert_eq!(store.clip_model(), None);
        assert!(!store.set_clip_model("a/clip".to_string()), "a first answer");
        assert!(!store.set_clip_model("a/clip".to_string()), "the same");
        assert!(store.set_clip_model("b/clip".to_string()), "another model");
        assert_eq!(store.clip_model().as_deref(), Some("b/clip"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

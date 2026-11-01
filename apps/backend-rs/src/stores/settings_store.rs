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
}

impl SettingsStore {
    /// The settings database at `path`, with its own schema
    /// ([`crate::stores::db::CONFIG`]), and the environment's settings.
    pub fn new(path: PathBuf, environment: Environment) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let branding_dir = path.parent().unwrap_or_else(|| std::path::Path::new(".")).join("branding");
        Ok(Self {
            db: Database::open(&path, &crate::stores::db::CONFIG)?,
            branding_dir,
            environment,
            cache: RwLock::new(None),
            offered: RwLock::new(if cfg!(test) { Offered::all() } else { Offered::default() }),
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
    /// A save that changes the endpoint table is the admin's word on every
    /// installed service, so a service with no row in it is recorded as
    /// declined and is not given its default row again
    /// (`Environment::resolve`); a save that leaves the table as it was
    /// (another setting's) says nothing about it. The screen sends the
    /// declined list back as it loaded it, so it is the table that says.
    pub fn save(&self, layer: &SettingsLayer) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut layer = layer.clone();
        if let Some(rows) = layer.ai_endpoints.clone() {
            let rows = crate::common::config::normalize_ai_endpoints(rows);
            let before = self.stored().ai_endpoints.map(crate::common::config::normalize_ai_endpoints);
            if before.as_ref() != Some(&rows) {
                layer.ai_services_declined = Some(crate::common::config::services_left_out(&rows));
            }
        }
        let layer = &layer;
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

    /// A saved table is the admin's word on the services installed then. One
    /// installed later is given its row; one the admin took out stays out;
    /// a save of another setting does not decline what the table lacks.
    #[test]
    fn a_service_installed_later_is_offered_and_one_taken_out_stays_out() {
        let dir = std::env::temp_dir().join(format!("rag-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SettingsStore::new(dir.join("config.db"), Environment::default()).unwrap();
        let services = |store: &SettingsStore| store.current().ai_endpoints.iter().map(|row| row.service.clone()).collect::<Vec<_>>();
        let all = crate::common::config::default_ai_endpoints();
        let without = |service: &str| all.iter().filter(|row| row.service != service).cloned().collect::<Vec<_>>();

        // A table saved before the service was installed (written as it was then).
        let mut old = SettingsLayer { ai_endpoints: Some(without("kokoro")), ..Default::default() };
        store.save(&old).unwrap();
        assert_eq!(store.stored().ai_services_declined, Some(vec!["kokoro".to_string()]), "the save said the table has no kokoro");
        // The service is installed later: the saved layer is the old one, with no word on it.
        old.ai_services_declined = None;
        let rows: std::collections::HashMap<String, String> = old.to_rows().into_iter().filter_map(|(key, value)| value.map(|value| (key.to_string(), value))).collect();
        assert!(SettingsLayer::from_rows(&rows).ai_services_declined.is_none());
        assert!(Environment::default().resolve(&SettingsLayer::from_rows(&rows)).ai_endpoints.iter().any(|row| row.service == "kokoro"));

        // The screen sends the table it loaded (with the new row): nothing is left out.
        store.save(&SettingsLayer { ai_endpoints: Some(all.clone()), ..Default::default() }).unwrap();
        assert!(services(&store).contains(&"kokoro".to_string()));
        assert_eq!(store.stored().ai_services_declined, Some(Vec::new()));

        // The admin takes it out: it stays out.
        store.save(&SettingsLayer { ai_endpoints: Some(without("separator")), ..Default::default() }).unwrap();
        assert!(!services(&store).contains(&"separator".to_string()));

        // Another setting saved with the table as it is changes nothing about it.
        let mut stored = store.stored();
        stored.ai_processing_enabled = Some(false);
        store.save(&stored).unwrap();
        assert!(!services(&store).contains(&"separator".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

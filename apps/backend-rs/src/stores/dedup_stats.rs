use crate::common::dedup::{DedupEvent, DedupStatsStore};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock}; // RwLock for stats, Mutex for log appending? Or minimal locking.
use std::time::SystemTime;

#[derive(Serialize, Deserialize, Default, Clone)]
struct DedupStatsData {
    saved_bytes: u64,
    inline_dedup_bytes: u64,
    dedup_count: u64,
    // We store events separately or in a limited list here?
    // For simplicity, let's keep a small meaningful log here, or just append to a separate log file?
    // The requirement said "detailed log". Let's keep last 100 events in memory/json for now.
    events: Vec<DedupEvent>,
}

pub struct JsonDedupStatsStore {
    data: Arc<RwLock<DedupStatsData>>,
    file_path: PathBuf,
}

impl JsonDedupStatsStore {
    pub fn new(file_path: PathBuf) -> Self {
        let data = if file_path.exists() {
            let content = fs::read(&file_path).unwrap_or_default();
            serde_json::from_slice(&content).unwrap_or_default()
        } else {
            DedupStatsData::default()
        };

        Self {
            data: Arc::new(RwLock::new(data)),
            file_path,
        }
    }

    fn save(&self) {
        if let Ok(data) = self.data.read() {
            if let Ok(json) = serde_json::to_string_pretty(&*data) {
                let _ = fs::write(&self.file_path, json);
            }
        }
    }
}

impl DedupStatsStore for JsonDedupStatsStore {
    fn record_dedup(
        &self,
        bytes: u64,
        path: &str,
        event_type: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut data = self.data.write().unwrap();

        if event_type.starts_with("inline") {
            data.inline_dedup_bytes += bytes;
        } else {
            data.saved_bytes += bytes;
            data.dedup_count += 1;
        }

        let event = DedupEvent {
            timestamp: humantime::format_rfc3339(SystemTime::now()).to_string(),
            path: path.to_string(),
            saved_bytes: bytes,
            event_type: event_type.to_string(),
        };

        // Keep last 100 events
        if data.events.len() >= 100 {
            data.events.remove(0);
        }
        data.events.push(event);

        drop(data); // Unlock before Save
        self.save(); // Naive save on every update (ok for background thread)

        Ok(())
    }

    fn get_stats(&self) -> Result<(u64, u64, u64), Box<dyn std::error::Error + Send + Sync>> {
        let data = self.data.read().unwrap();
        Ok((data.saved_bytes, data.inline_dedup_bytes, data.dedup_count))
    }

    fn get_events(
        &self,
        _limit: usize,
    ) -> Result<Vec<DedupEvent>, Box<dyn std::error::Error + Send + Sync>> {
        let data = self.data.read().unwrap();
        Ok(data.events.clone())
    }
}

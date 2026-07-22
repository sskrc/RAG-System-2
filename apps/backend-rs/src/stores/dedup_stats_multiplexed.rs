use crate::common::dedup::{DedupEvent, DedupStatsStore};
use std::sync::Arc;

pub struct MultiplexedDedupStatsStore {
    stores: Vec<Arc<dyn DedupStatsStore>>,
}

impl MultiplexedDedupStatsStore {
    pub fn new(stores: Vec<Arc<dyn DedupStatsStore>>) -> Self {
        Self { stores }
    }
}

impl DedupStatsStore for MultiplexedDedupStatsStore {
    fn record_dedup(
        &self,
        bytes: u64,
        path: &str,
        event_type: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            store.record_dedup(bytes, path, event_type)?;
        }
        Ok(())
    }

    fn get_stats(&self) -> Result<(u64, u64, u64), Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_stats() {
                Ok(stats) => return Ok(stats),
                Err(e) => eprintln!("Error reading stats: {}", e),
            }
        }
        Err("All dedup stats stores failed".into())
    }

    fn get_events(
        &self,
        limit: usize,
    ) -> Result<Vec<DedupEvent>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_events(limit) {
                Ok(events) => return Ok(events),
                Err(e) => eprintln!("Error reading events: {}", e),
            }
        }
        Err("All dedup stats stores failed".into())
    }
}

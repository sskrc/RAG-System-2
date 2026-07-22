use serde::{Deserialize, Serialize};
use std::error::Error;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DedupEvent {
    pub timestamp: String,
    pub path: String,
    pub saved_bytes: u64,
    pub event_type: String, // "dedup" or "inline"
}

pub trait DedupStatsStore: Send + Sync {
    fn record_dedup(
        &self,
        bytes: u64,
        path: &str,
        event_type: &str,
    ) -> Result<(), Box<dyn Error + Send + Sync>>;
    fn get_stats(&self) -> Result<(u64, u64, u64), Box<dyn Error + Send + Sync>>; // saved, inline_saved, count
    fn get_events(&self, limit: usize) -> Result<Vec<DedupEvent>, Box<dyn Error + Send + Sync>>;
}

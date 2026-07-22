use serde::{Deserialize, Serialize};
use std::time::SystemTime;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditEntry {
    pub id: Option<i64>,
    pub timestamp: SystemTime,
    pub uid: u32,
    pub gid: u32,
    pub action: String,
    pub path: String,
    pub status: i32, // 0 for success, or errno
    pub detail: Option<String>,
}

pub trait AuditStore: Send + Sync {
    fn log_action(&self, entry: AuditEntry) -> Result<(), Box<dyn std::error::Error>>;
}

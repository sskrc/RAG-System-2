use crate::common::audit::{AuditEntry, AuditStore};
use std::fs::OpenOptions;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct FileAuditStore {
    log_path: PathBuf,
    file: Mutex<Option<BufWriter<std::fs::File>>>,
}

impl FileAuditStore {
    pub fn new(log_path: PathBuf) -> Self {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .ok()
            .map(BufWriter::new);

        Self {
            log_path,
            file: Mutex::new(file),
        }
    }
}

impl AuditStore for FileAuditStore {
    fn log_action(&self, entry: AuditEntry) -> Result<(), Box<dyn std::error::Error>> {
        let mut file_guard = self.file.lock().unwrap();
        if file_guard.is_none() {
            // Re-try open if it failed initially
            *file_guard = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.log_path)
                .ok()
                .map(BufWriter::new);
        }

        if let Some(writer) = file_guard.as_mut() {
            let json = serde_json::to_string(&entry)?;
            writeln!(writer, "{}", json)?;
            writer.flush()?;
        }
        Ok(())
    }
}

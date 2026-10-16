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

/// Who an operation through the API is recorded as. A share's visitor acts
/// with the share creator's rights, so the row is the creator's, but it says
/// it came through the share (and which link): recorded as the creator's own
/// operation, a visitor's delete read as if the creator had done it (AR-24).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Attribution {
    /// The signed-in user named by the row's uid.
    User,
    /// A visitor through the share with this token.
    ShareVisitor { token: String },
}

impl Attribution {
    /// The action as recorded: `Delete`, or `Delete (Share)`.
    pub fn action(&self, action: &str) -> String {
        match self {
            Self::User => action.to_string(),
            Self::ShareVisitor { .. } => format!("{action} (Share)"),
        }
    }

    /// The detail as recorded, with the share named for a visitor's.
    pub fn detail(&self, detail: String) -> String {
        match self {
            Self::User => detail,
            Self::ShareVisitor { token } => format!("{detail}, via share {token}"),
        }
    }
}

pub trait AuditStore: Send + Sync {
    fn log_action(&self, entry: AuditEntry) -> Result<(), Box<dyn std::error::Error>>;
}

/// Which FUSE operations are written to `audit_logs`.
///
/// `Write` (default) records operations that change the tree or content
/// (create / mkdir / unlink / rename / write / setattr / xattr ...). `All`
/// additionally records read-side operations (lookup / open for read /
/// read / access), which on a busy mount means one row per syscall.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum AuditLevel {
    Off = 0,
    #[default]
    Write = 1,
    All = 2,
}

/// Process-wide, live-switchable audit level. The FUSE layer reads it on every
/// audited call (one relaxed atomic load); the config API writes it when an
/// admin changes the setting, so no restart is needed.
#[derive(Debug)]
pub struct AuditLevelHandle(std::sync::atomic::AtomicU8);

impl AuditLevelHandle {
    pub fn new(level: AuditLevel) -> Self {
        Self(std::sync::atomic::AtomicU8::new(level as u8))
    }

    pub fn get(&self) -> AuditLevel {
        match self.0.load(std::sync::atomic::Ordering::Relaxed) {
            0 => AuditLevel::Off,
            2 => AuditLevel::All,
            _ => AuditLevel::Write,
        }
    }

    pub fn set(&self, level: AuditLevel) {
        self.0
            .store(level as u8, std::sync::atomic::Ordering::Relaxed);
    }
}

impl AuditLevel {
    /// Parse the setting value (`off` / `write` / `all`; `write-only` and
    /// `writes` are accepted as aliases of `write`). Unknown values map to
    /// the default so a typo in an env file never disables the audit trail.
    pub fn parse(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "off" | "none" | "false" | "0" => AuditLevel::Off,
            "all" | "read" | "reads" | "full" => AuditLevel::All,
            _ => AuditLevel::Write,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AuditLevel::Off => "off",
            AuditLevel::Write => "write",
            AuditLevel::All => "all",
        }
    }

    pub fn logs_writes(self) -> bool {
        self != AuditLevel::Off
    }

    pub fn logs_reads(self) -> bool {
        self == AuditLevel::All
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_level_parses_aliases_and_defaults_to_write() {
        assert_eq!(AuditLevel::parse("off"), AuditLevel::Off);
        assert_eq!(AuditLevel::parse("ALL"), AuditLevel::All);
        assert_eq!(AuditLevel::parse("write-only"), AuditLevel::Write);
        assert_eq!(AuditLevel::parse("garbage"), AuditLevel::Write);
        assert_eq!(AuditLevel::default(), AuditLevel::Write);
    }

    #[test]
    fn audit_level_handle_switches_live() {
        let handle = AuditLevelHandle::new(AuditLevel::Write);
        assert!(handle.get().logs_writes());
        assert!(!handle.get().logs_reads());
        handle.set(AuditLevel::All);
        assert!(handle.get().logs_reads());
        handle.set(AuditLevel::Off);
        assert!(!handle.get().logs_writes());
        assert_eq!(handle.get().as_str(), "off");
    }
}

//! What the app's log shows of the jobs
//! (architecture-review-ops-log-2026-10-17.md AR-52).
//!
//! A job that fails and leaves a file without something a user sees of it —
//! its thumbnail, its metadata, its photo index, its RAG index, a mirror copy,
//! a conversion's or an upscale's output — writes it here: to the journal, and
//! as a row of the audit table that the file's owner (and the admins) read in
//! the app's log. Everything else a job says is diagnostics, for the journal
//! only (`tracing`). The workers each chose among four ways to record, so the
//! app's log showed the conversions', the upscales' and the RAG index's
//! failures and none of the thumbnails', the metadata's or the photos'.

use crate::storage::tree::TreeStore;
use crate::stores::system_store::SystemStore;
use std::sync::Arc;

/// The audit row's status for a failure.
const FAILED: i32 = 1;

#[derive(Clone)]
pub struct OpsLog {
    system: Arc<SystemStore>,
    metadata: Arc<TreeStore>,
}

impl OpsLog {
    pub fn new(system: Arc<SystemStore>, metadata: Arc<TreeStore>) -> Self {
        Self { system, metadata }
    }

    /// `job` failed on the file `ino`: a row of its owner's, naming it by
    /// its path. A file gone meanwhile is the system's row (the admins').
    pub fn file_failure(&self, job: &'static str, ino: u64, error: &str) {
        let inode = self.metadata.get_inode(ino).ok().flatten();
        let path = self.metadata.full_path(ino).unwrap_or_default();
        tracing::error!(job, ino, path, error, "a job failed on a file");
        let owner = inode.as_ref().map_or(crate::common::audit::SYSTEM_UID, |inode| inode.owner_uid);
        self.write(crate::common::audit::AuditEntry::on_behalf_of(owner, job, "failed", path).ino(ino), error);
    }

    /// [`Self::file_failure`] of the file whose content is `uuid` (what the
    /// index worker and the queue name), at `step`. A file gone meanwhile is
    /// named by `target`.
    pub fn content_failure(&self, job: &'static str, uuid: Option<&str>, step: &str, target: &str, error: &str) {
        let inode = uuid.filter(|uuid| !uuid.is_empty()).and_then(|uuid| self.metadata.get_inode_by_uuid(uuid).ok().flatten());
        let detail = format!("{step}: {error}");
        match inode {
            Some(inode) => self.file_failure(job, inode.id, &detail),
            None => {
                tracing::error!(job, target, error = detail, "a job failed on a file");
                let entry = crate::common::audit::AuditEntry::on_behalf_of(crate::common::audit::SYSTEM_UID, job, "failed", target);
                self.write(entry, &detail);
            }
        }
    }

    /// A job `uid` started failed: a row of theirs, naming `target` (what the
    /// job was to make: the name, not the server path it is made from,
    /// SC-37).
    pub fn job_failure(&self, job: &'static str, uid: u32, target: &str, error: &str) {
        tracing::error!(job, uid, target, error, "a job failed");
        let entry = crate::common::audit::AuditEntry::on_behalf_of(uid, job, "failed", target)
            .gid(crate::fsops::actor::primary_gid(uid));
        self.write(entry, error);
    }

    fn write(&self, entry: crate::common::audit::AuditEntry, error: &str) {
        if let Err(error) = self.system.log_audit(entry.status(FAILED).detail(error)) {
            tracing::warn!(%error, "a job's failure could not be written to the audit log");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file's failure is a row of the file's owner's, with its path and
    /// what went wrong; a job's failure is the row of whoever started it.
    #[test]
    fn a_failure_is_a_row_of_whose_it_is() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(61, crate::common::metadata::ROOT_INODE, "a.heic", crate::common::inode::FileKind::File, 20_301);
        inode.owner_uid = 20_301;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(crate::common::metadata::ROOT_INODE, "a.heic", 61).unwrap();
        let ops = OpsLog::new(state.system.clone(), state.metadata.clone());
        ops.file_failure("thumbnail", 61, "the decoder refused it");
        ops.job_failure("conversion", 20_302, "talk.wav", "ffmpeg exited with 1");
        state.system.flush_audit();
        let rows = state.system.get_audit_logs(10, None, Some(20_301)).unwrap();
        assert_eq!(rows.len(), 1, "{rows:?}");
        assert_eq!((rows[0].source.as_str(), rows[0].status, rows[0].ino), ("thumbnail", FAILED, Some(61)));
        assert!(rows[0].full_path.ends_with("a.heic"));
        assert_eq!(rows[0].detail.as_deref(), Some("the decoder refused it"));
        let rows = state.system.get_audit_logs(10, None, Some(20_302)).unwrap();
        assert_eq!((rows[0].source.as_str(), rows[0].full_path.as_str()), ("conversion", "talk.wav"));
    }
}

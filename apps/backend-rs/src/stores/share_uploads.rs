//! What visitors have put into each writable share
//! (security-review-2026-10-07.md SC-40).
//!
//! A writable share link took uploads with no bound but the disk: anyone
//! holding the link - and anyone it leaked to - could repeat uploads until the
//! data directory, and the metadata database on it, were full. Each upload
//! now takes its size (and one file) from what the share may still take
//! before it is imported, in one conditional update, so parallel uploads
//! cannot both take the last of it; an upload that then fails gives its
//! share back.

use rusqlite::{params, OptionalExtension};
use std::sync::Arc;

use crate::stores::db::{begin_write, Database};

pub type StoreResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// What one share may take in all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShareUploadLimits {
    pub max_bytes: u64,
    pub max_files: u64,
}

impl ShareUploadLimits {
    /// `FS_SHARE_UPLOAD_MAX_BYTES` (default 10 GiB) and
    /// `FS_SHARE_UPLOAD_MAX_FILES` (default 10,000).
    pub fn from_env() -> Self {
        Self {
            max_bytes: crate::common::env::env_positive_u64("FS_SHARE_UPLOAD_MAX_BYTES", 10 * 1024 * 1024 * 1024),
            max_files: crate::common::env::env_positive_u64("FS_SHARE_UPLOAD_MAX_FILES", 10_000),
        }
    }
}

pub struct ShareUploadStore {
    db: Arc<Database>,
}

impl ShareUploadStore {
    pub fn new(db: Arc<Database>) -> Self {
        Self { db }
    }

    /// What `token` has taken so far: (bytes, files).
    pub fn usage(&self, token: &str) -> StoreResult<(u64, u64)> {
        let conn = self.db.writer();
        let row = conn
            .query_row(
                "SELECT bytes, files FROM share_upload_usage WHERE token = ?1",
                params![token],
                |row| Ok((row.get::<_, i64>(0)? as u64, row.get::<_, i64>(1)? as u64)),
            )
            .optional()?;
        Ok(row.unwrap_or((0, 0)))
    }

    /// Take `bytes` and one file from what `token` may still take; `false`
    /// when that would pass `limits`.
    pub fn reserve(&self, token: &str, bytes: u64, limits: ShareUploadLimits) -> StoreResult<bool> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        tx.execute(
            "INSERT INTO share_upload_usage (token) VALUES (?1) ON CONFLICT(token) DO NOTHING",
            params![token],
        )?;
        let taken = tx.execute(
            "UPDATE share_upload_usage SET bytes = bytes + ?2, files = files + 1
             WHERE token = ?1 AND bytes + ?2 <= ?3 AND files + 1 <= ?4",
            params![
                token,
                i64::try_from(bytes).unwrap_or(i64::MAX),
                i64::try_from(limits.max_bytes).unwrap_or(i64::MAX),
                i64::try_from(limits.max_files).unwrap_or(i64::MAX),
            ],
        )?;
        tx.commit()?;
        Ok(taken == 1)
    }

    /// Give back what [`Self::reserve`] took for an upload that did not go in.
    pub fn release(&self, token: &str, bytes: u64) -> StoreResult<()> {
        self.db.writer().execute(
            "UPDATE share_upload_usage SET bytes = MAX(bytes - ?2, 0), files = MAX(files - 1, 0)
             WHERE token = ?1",
            params![token, i64::try_from(bytes).unwrap_or(i64::MAX)],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::metadata::{MetadataStore, Share};

    fn store_with_share(token: &str) -> ShareUploadStore {
        let db = Arc::new(Database::open_temp().unwrap());
        let metadata = crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db.clone()).unwrap();
        metadata
            .create_share(Share {
                token: token.into(),
                inode_id: Some(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();
        ShareUploadStore::new(db)
    }

    #[test]
    fn a_share_takes_uploads_up_to_its_limits_and_gets_back_what_failed() {
        let store = store_with_share("tok");
        let limits = ShareUploadLimits { max_bytes: 100, max_files: 3 };
        assert!(store.reserve("tok", 60, limits).unwrap());
        assert!(!store.reserve("tok", 41, limits).unwrap(), "past the bytes");
        assert!(store.reserve("tok", 40, limits).unwrap());
        assert_eq!(store.usage("tok").unwrap(), (100, 2));
        store.release("tok", 40).unwrap();
        assert_eq!(store.usage("tok").unwrap(), (60, 1));
        assert!(store.reserve("tok", 0, limits).unwrap());
        assert!(store.reserve("tok", 0, limits).unwrap());
        assert!(!store.reserve("tok", 0, limits).unwrap(), "past the files");
        assert_eq!(store.usage("tok").unwrap(), (60, 3));
    }
}

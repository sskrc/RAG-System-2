//! What visitors have put into each writable share
//! (security-review-fixes-2026-10-07.md SC-40).
//!
//! A writable share link took uploads with no bound but the disk: anyone
//! holding the link - and anyone it leaked to - could repeat uploads until the
//! data directory, and the metadata database on it, were full. Each upload
//! now takes its size (and one file) from what the share may still take
//! before it is imported, in one conditional update, so parallel uploads
//! cannot both take the last of it; an upload that then fails gives its
//! share back.

use rusqlite::params;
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

    #[cfg(test)]
    /// What `token` has taken so far: (bytes, files).
    pub fn usage(&self, token: &str) -> StoreResult<(u64, u64)> {
        use rusqlite::OptionalExtension;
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

    /// Take `bytes` more for an upload that already holds its file (see
    /// [`ShareReservation`]); `false` when that would pass `limits`.
    fn reserve_bytes(&self, token: &str, bytes: u64, limits: ShareUploadLimits) -> StoreResult<bool> {
        let taken = self.db.writer().execute(
            "UPDATE share_upload_usage SET bytes = bytes + ?2
             WHERE token = ?1 AND bytes + ?2 <= ?3",
            params![
                token,
                i64::try_from(bytes).unwrap_or(i64::MAX),
                i64::try_from(limits.max_bytes).unwrap_or(i64::MAX),
            ],
        )?;
        Ok(taken == 1)
    }

    /// Give back bytes only, the file stays taken.
    pub fn release_bytes(&self, token: &str, bytes: u64) -> StoreResult<()> {
        self.db.writer().execute(
            "UPDATE share_upload_usage SET bytes = MAX(bytes - ?2, 0) WHERE token = ?1",
            params![token, i64::try_from(bytes).unwrap_or(i64::MAX)],
        )?;
        Ok(())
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

/// What one upload holds of its share while its body is written: its file,
/// and the bytes as they come, in blocks. The share's allowance used to be
/// taken only once the whole body was in, so parallel uploads each saw the
/// whole of what was left and each wrote up to it to the staging area
/// (security-review-fixes-2026-10-10.md SD-50).
///
/// Dropped without [`Self::keep`], it gives everything back: a body that
/// failed, a client that left (the request's future is dropped), a refused
/// import.
pub struct ShareReservation {
    store: Arc<ShareUploadStore>,
    token: String,
    limits: ShareUploadLimits,
    held: u64,
    /// Whether it took a file, to give back with the bytes. A chunk of a
    /// chunked upload takes bytes only: its session holds the file.
    holds_file: bool,
    kept: bool,
}

impl ShareReservation {
    /// How much more is asked of the share at once while a body is written.
    pub const BLOCK: u64 = 16 * 1024 * 1024;

    /// Takes the file; `None` when the share has none left.
    pub fn take(store: &Arc<ShareUploadStore>, token: &str, limits: ShareUploadLimits) -> StoreResult<Option<Self>> {
        if !store.reserve(token, 0, limits)? {
            return Ok(None);
        }
        Ok(Some(Self { store: store.clone(), token: token.to_string(), limits, held: 0, holds_file: true, kept: false }))
    }

    /// Bytes only, for a chunk of a session that already holds its file
    /// (`api::upload::SessionOwner::Share`).
    pub fn bytes_only(store: &Arc<ShareUploadStore>, token: &str, limits: ShareUploadLimits) -> Self {
        Self { store: store.clone(), token: token.to_string(), limits, held: 0, holds_file: false, kept: false }
    }

    /// Holds at least `total` bytes, asking for the next block when it is
    /// short; `false` when the share cannot give them.
    pub fn grow_to(&mut self, total: u64) -> StoreResult<bool> {
        if total <= self.held {
            return Ok(true);
        }
        let short = total - self.held;
        for ask in [short.max(Self::BLOCK), short] {
            if self.store.reserve_bytes(&self.token, ask, self.limits)? {
                self.held += ask;
                return Ok(true);
            }
            if ask == short {
                break;
            }
        }
        Ok(false)
    }

    /// The body is whole and `total` long: gives back the part of the last
    /// block it did not fill.
    pub fn settle(&mut self, total: u64) -> StoreResult<()> {
        if self.held > total {
            self.store.release_bytes(&self.token, self.held - total)?;
            self.held = total;
        }
        Ok(())
    }

    /// The upload is in: what it holds stays taken.
    pub fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for ShareReservation {
    fn drop(&mut self) {
        if !self.kept {
            let given_back = if self.holds_file {
                self.store.release(&self.token, self.held)
            } else {
                self.store.release_bytes(&self.token, self.held)
            };
            if let Err(error) = given_back {
                tracing::warn!(source = "API", %error, "could not give back a share's upload allowance");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::metadata::Share;

    fn store_with_share(token: &str) -> ShareUploadStore {
        let db = Arc::new(Database::open_temp().unwrap());
        let _tree = crate::storage::tree::TreeStore::new(db.clone()).unwrap();
        crate::stores::system_store::SystemStore::new(db.clone())
            .unwrap()
            .create_share(Share {
                token: token.into(),
                target: crate::common::metadata::ShareTarget::Tree(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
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

    #[test]
    fn an_upload_holds_its_share_while_it_is_written_and_gives_it_back_when_it_fails() {
        let store = Arc::new(store_with_share("tok"));
        let limits = ShareUploadLimits { max_bytes: ShareReservation::BLOCK * 3 / 2, max_files: 10 };

        // The first upload asks for a block as it writes; the second finds
        // the rest already taken, though nothing has been imported yet.
        let mut first = ShareReservation::take(&store, "tok", limits).unwrap().unwrap();
        assert!(first.grow_to(1).unwrap());
        assert_eq!(store.usage("tok").unwrap(), (ShareReservation::BLOCK, 1));
        let mut second = ShareReservation::take(&store, "tok", limits).unwrap().unwrap();
        assert!(second.grow_to(ShareReservation::BLOCK / 2).unwrap(), "the exact need fits when a block does not");
        assert!(!second.grow_to(ShareReservation::BLOCK / 2 + 1).unwrap(), "past the share");
        assert!(!first.grow_to(ShareReservation::BLOCK + 1).unwrap());

        // Whole: the part of the block it did not fill goes back.
        first.settle(100).unwrap();
        assert_eq!(store.usage("tok").unwrap(), (100 + ShareReservation::BLOCK / 2, 2));
        first.keep();
        assert_eq!(store.usage("tok").unwrap(), (100 + ShareReservation::BLOCK / 2, 2));
        // Failed or left: everything it held goes back, its file too.
        drop(second);
        assert_eq!(store.usage("tok").unwrap(), (100, 1));
    }
}

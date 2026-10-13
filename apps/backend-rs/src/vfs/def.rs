use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime},
};

use crate::common::audit::{AuditEntry, AuditLevelHandle};
// parking_lot: a panic while holding one of these locks must not poison it and
// take every later FUSE request down with it.
use parking_lot::Mutex;
use crate::common::event::FsEvent;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::MetadataStore;
use fuser::FileAttr;

/// A FUSE `write` updates the inode row (size / mtime) at most this often per
/// open handle; the final state is always written on flush / fsync / release
/// and before a setattr. An attribute read (getattr / lookup) answers the
/// size the handles reached without writing it (`pending_size`).
/// Without this a 100 MB copy issued ~800 `UPDATE inodes` (one per 128 KiB
/// chunk).
pub const WRITE_METADATA_FLUSH_INTERVAL: Duration = Duration::from_secs(1);
/// How often the sizes of open handles that stopped writing are written.
const IDLE_SIZE_CHECK_INTERVAL: Duration = Duration::from_millis(500);

/// The `open_flags` of an open / create / opendir reply. These are FOPEN_*
/// instructions to the kernel, not the request's open(2) flags: passing those
/// back made O_WRONLY (1) read as FOPEN_DIRECT_IO, O_RDWR (2) as
/// FOPEN_KEEP_CACHE and O_CREAT (64) as FOPEN_PARALLEL_DIRECT_WRITES. None
/// is wanted: the kernel's page cache, dropped at each open.
pub(crate) const OPEN_REPLY_FLAGS: u32 = 0;

/// Bounded queue between the FUSE request threads and the removal thread.
/// Unlike the audit queue nothing is dropped when it is full: the caller
/// removes the inode itself (see `queue_removal`).
const REMOVAL_QUEUE_CAPACITY: usize = 4_096;

pub struct DirEntrySnapshot {
    pub name: String,
    pub ino: u64,
    pub kind: FileKind,
}

/// The errno for a name an entry made here may not take, `None` when it may
/// (security-review-2026-10-10.md SD-51). The kernel stops only `/` and NUL, so
/// a backslash, a newline or an escape sequence in a name came into the tree from
/// here and out again in a ZIP's entry names, a log, a terminal. Every entry
/// that gives something a name asks this first: `create`, `mknod`, `mkdir`,
/// `symlink`, `link`, and the new name of `rename`; what is already named is
/// not asked about, so it can still be renamed away.
pub(crate) fn refuse_new_name(name: &str) -> Option<i32> {
    crate::common::names::validate_component_name(name)
        .err()
        .map(|_| libc::EINVAL)
}

/// Who sent a FUSE request: the `uid` and `gid` copied out of fuser's
/// `Request`, which borrows the receive buffer and so cannot go to the
/// thread that handles the request (fuse-concurrent-dispatch-2026-10-06.md).
#[derive(Clone, Copy, Debug)]
pub struct Caller {
    uid: u32,
    gid: u32,
}

impl Caller {
    pub fn new(uid: u32, gid: u32) -> Self {
        Self { uid, gid }
    }
    pub fn uid(&self) -> u32 {
        self.uid
    }
    pub fn gid(&self) -> u32 {
        self.gid
    }
}

impl From<&fuser::Request<'_>> for Caller {
    fn from(req: &fuser::Request<'_>) -> Self {
        Self::new(req.uid(), req.gid())
    }
}

/// An open file's backend handle. Reads and writes lock it, not the
/// `open_files` table: requests run on several threads, and a read or write
/// waiting on the disk must not stop every other handle.
pub type SharedBackendFile = Arc<Mutex<Box<dyn crate::storage::backend::BackendFile>>>;

pub struct OpenedFile {
    pub ino: u64,
    pub file: SharedBackendFile,
    /// Opened with write access: `release` emits `FileModified` for it, so
    /// `setattr(size)` on the same inode does not have to.
    pub writable: bool,
    /// Size reached by writes that have not been persisted to the inode row
    /// yet (see `WRITE_METADATA_FLUSH_INTERVAL`).
    pub pending_size: Option<u64>,
    pub last_meta_flush: Instant,
    /// `read` / `write` are audited once per handle, not once per chunk.
    pub audited: bool,
    /// The inode's `inline_pattern` as of this `open`, so `read` / `write` do
    /// not spend a `get_inode()` (3 SQL queries) per 128 KiB chunk on a check
    /// that misses for every file with real content (settled-limits-and-non-issues-2026-10-13.md).
    ///
    /// Only `create` ever sets a pattern (before any handle exists), and the
    /// backend clears it by materializing the file when it is opened for
    /// write — which is why this is resolved *after* `MetadataStore::open`,
    /// not from the inode read before it. A read-only handle opened while
    /// the file was inline gets the real file, and loses its pattern, on its
    /// first read after that (PA-128).
    pub inline_pattern: Option<u8>,
}

impl OpenedFile {
    pub fn new(
        ino: u64,
        file: Box<dyn crate::storage::backend::BackendFile>,
        writable: bool,
        inline_pattern: Option<u8>,
    ) -> Self {
        Self {
            ino,
            file: Arc::new(Mutex::new(file)),
            writable,
            pending_size: None,
            last_meta_flush: Instant::now(),
            audited: false,
            inline_pattern,
        }
    }
}

/// What the FUSE request threads send to the removal thread.
enum RemovalRequest {
    Inode(u64),
    #[cfg(test)]
    Flush(std::sync::mpsc::SyncSender<()>),
}

pub struct OpenedDir {
    pub ino: u64,
    pub entries: Vec<DirEntrySnapshot>,
}

/// What a test runs between an authorization and the change (see
/// `VirtualFS::after_authorized_hook`).
#[cfg(test)]
pub(super) type AuthorizedHook = Arc<dyn Fn(&str) + Send + Sync>;

pub struct VirtualFS {
    pub metadata: Arc<crate::storage::routing_metadata_store::RoutingMetadataStore>,
    pub metadata_path: PathBuf,
    pub open_files: Arc<Mutex<HashMap<u64, OpenedFile>>>, // Key: fh
    /// Held around every write of a handle's pending size to the inode row
    /// (here, at release, and by the idle-size thread), so an older size is
    /// never written after a newer one (PA-129).
    pub(super) size_writes: Arc<Mutex<()>>,
    pub open_dirs: Mutex<HashMap<u64, OpenedDir>>,   // Key: fh
    /// Inodes whose last name is gone while a handle still holds them: kept
    /// until that handle's `release` (see `remove_unnamed_inode`).
    pub orphans: Mutex<std::collections::HashSet<u64>>,
    /// Nameless inodes no handle holds, waiting for the removal thread.
    /// `open` refuses them as if they were already gone.
    removing: Arc<Mutex<std::collections::HashSet<u64>>>,
    /// The blob and the row of a nameless inode are removed on a dedicated
    /// thread: deleting a blob also unlinks its thumbnails and previews in
    /// the directories the thumbnailer is writing into, and during an
    /// ingest that held a FUSE unlink for 0.2–0.5 s (sqlite-writer-hold-leftovers-2026-10-13.md). The
    /// nameless row is the durable record: if the process stops before the
    /// thread gets to it, the next start removes it (`remove_nameless_inodes`).
    removal_tx: std::sync::mpsc::SyncSender<RemovalRequest>,
    next_fh: AtomicU64,
    // Shared with the API server, which populates it from OIDC session claims.
    // Reading it live keeps FUSE/SMB admin bypass identical to the Web API.
    pub admin_uids: Arc<crate::common::admin_grants::OidcAdminGrants>,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    /// Shared with the config API so a change applies without a remount.
    audit_level: Arc<AuditLevelHandle>,
    /// Tests only: run between a request's authorization of a name and the
    /// change it makes, which is where another request can move a name. Told
    /// which authorization it follows (`after_authorized`).
    #[cfg(test)]
    pub(super) after_authorized_hook: Mutex<Option<AuthorizedHook>>,
}

impl VirtualFS {
    pub fn new(
        metadata: Arc<crate::storage::routing_metadata_store::RoutingMetadataStore>,
        metadata_path: PathBuf,
        admin_uids: Arc<crate::common::admin_grants::OidcAdminGrants>,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
        audit_level: Arc<AuditLevelHandle>,
    ) -> Self {
        let (removal_tx, removal_rx) =
            std::sync::mpsc::sync_channel::<RemovalRequest>(REMOVAL_QUEUE_CAPACITY);
        let removing = Arc::new(Mutex::new(std::collections::HashSet::new()));
        {
            let metadata = metadata.clone();
            let removing = removing.clone();
            std::thread::Builder::new()
                .name("fuse-removals".into())
                // Ends with the filesystem (the last sender).
                .spawn(move || Self::run_removals(metadata, removing, removal_rx))
                .expect("failed to spawn the FUSE removal thread");
        }

        let open_files = Arc::new(Mutex::new(HashMap::new()));
        let size_writes = Arc::new(Mutex::new(()));
        {
            let open_files = Arc::downgrade(&open_files);
            let size_writes = size_writes.clone();
            let metadata = metadata.clone();
            std::thread::Builder::new()
                .name("fuse-idle-sizes".into())
                .spawn(move || {
                    // Ends with the filesystem (the last strong reference).
                    while let Some(open_files) = {
                        std::thread::sleep(IDLE_SIZE_CHECK_INTERVAL);
                        open_files.upgrade()
                    } {
                        Self::flush_idle_sizes(&open_files, &size_writes, &*metadata);
                    }
                })
                .expect("failed to spawn the FUSE idle-size thread");
        }

        Self {
            metadata,
            metadata_path,
            open_files,
            size_writes,
            open_dirs: Mutex::new(HashMap::new()),
            orphans: Mutex::new(std::collections::HashSet::new()),
            removing,
            removal_tx,
            next_fh: AtomicU64::new(1),
            admin_uids,
            event_tx,
            audit_level,
            #[cfg(test)]
            after_authorized_hook: Mutex::new(None),
        }
    }

    /// The point between a request's authorization (of the `what` it names:
    /// "source" or "target") and its change, for the tests to put another
    /// request into (see `after_authorized_hook`).
    pub(super) fn after_authorized(&self, _what: &str) {
        #[cfg(test)]
        {
            let hook = self.after_authorized_hook.lock().clone();
            if let Some(hook) = hook {
                hook(_what);
            }
        }
    }

    /// Remove the queued nameless inodes one by one, in the order they lost
    /// their last name.
    fn run_removals(
        metadata: Arc<crate::storage::routing_metadata_store::RoutingMetadataStore>,
        removing: Arc<Mutex<std::collections::HashSet<u64>>>,
        rx: std::sync::mpsc::Receiver<RemovalRequest>,
    ) {
        while let Ok(request) = rx.recv() {
            match request {
                RemovalRequest::Inode(ino) => {
                    Self::remove_inode_now(&metadata, ino);
                    removing.lock().remove(&ino);
                }
                #[cfg(test)]
                RemovalRequest::Flush(done) => {
                    let _ = done.send(());
                }
            }
        }
    }

    fn remove_inode_now(
        metadata: &crate::storage::routing_metadata_store::RoutingMetadataStore,
        ino: u64,
    ) {
        // Data first: remove_inode_data needs the row to find the blob.
        let _ = metadata.remove_inode_data(ino);
        let _ = metadata.remove_inode(ino);
    }

    pub fn save_metadata(&self) {
        let _ = self.metadata.save_metadata();
    }

    pub fn update_content_metadata(&self, ino: u64, size: Option<u64>) -> Result<(), i32> {
        // Size, mtime and ctime only: this runs for every write, and the
        // whole row written back from a copy read just before undid a chmod
        // or an ACL change made in between (PA-86).
        let update = crate::common::metadata::InodeUpdate::content_written(size, SystemTime::now());
        match self.metadata.update_inode(ino, &update) {
            Ok(true) => Ok(()),
            Ok(false) => Err(libc::ENOENT),
            Err(_) => Err(libc::EIO),
        }
    }

    /// Record `uid` as the last to write `ino`'s content (SR-12). A failure
    /// is logged: the open or write it belongs to goes on.
    pub fn note_content_writer(&self, ino: u64, uid: u32) {
        if let Err(error) = self.metadata.note_content_writer(ino, uid) {
            self.log_error(ino, None, None, &format!("could not record who wrote the content: {error}"));
        }
    }

    /// Audit a state-changing operation (create / unlink / rename / write /
    /// setattr / xattr ...). Recorded unless the audit level is `off`.
    pub fn log_action(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        if self.audit_level.get().logs_writes() {
            self.enqueue_audit(uid, gid, action, path, status);
        }
    }

    /// Audit a read-side operation (lookup / open for read / read / access).
    /// Recorded only at audit level `all`: these fire once per syscall.
    pub fn log_read_action(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        if self.audit_level.get().logs_reads() {
            self.enqueue_audit(uid, gid, action, path, status);
        }
    }

    fn enqueue_audit(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        let entry = AuditEntry {
            id: None,
            timestamp: SystemTime::now(),
            uid,
            gid,
            action: action.to_string(),
            path: path.to_string(),
            status,
            detail: None,
        };
        // Queued for the store's audit thread: a FUSE callback never
        // performs a synchronous `INSERT`.
        let _ = self.metadata.log_audit(entry);
    }

    /// Broadcast `AclUpdated` for every directory whose descendant-visibility
    /// set changed (the return value of `propagate_visibility`).
    pub fn notify_visibility_changes(&self, affected: Vec<(u64, u64)>) {
        broadcast_visibility_changes(&self.event_tx, affected);
    }

    /// `propagate_visibility` + `notify_visibility_changes` in one call.
    pub fn refresh_visibility_from(&self, from: u64) {
        let affected = Self::propagate_visibility(&*self.metadata, from);
        self.notify_visibility_changes(affected);
    }

    /// `propagate_visibility_above` + `notify_visibility_changes`.
    pub fn refresh_visibility_above_from(&self, ino: u64) {
        let affected = Self::propagate_visibility_above(&*self.metadata, ino);
        self.notify_visibility_changes(affected);
    }

    pub fn send_event(&self, event: FsEvent) {
        let _ = self.event_tx.send(event);
    }

    /// Writes the size reached by handles that wrote and then went quiet.
    /// The FUSE side writes it only on the next write, a stat or the close,
    /// so the Web listing, which reads the row, showed the old size for as
    /// long as a writer held the file open without writing (PA-129). Only
    /// the size and times are written (PA-86), so nothing else a writer
    /// changed meanwhile is undone from this thread.
    pub(crate) fn flush_idle_sizes(
        open_files: &Mutex<HashMap<u64, OpenedFile>>,
        size_writes: &Mutex<()>,
        metadata: &dyn MetadataStore,
    ) {
        let _serial = size_writes.lock();
        let due: Vec<(u64, u64, u64)> = open_files
            .lock()
            .iter()
            .filter(|(_, opened)| opened.last_meta_flush.elapsed() >= WRITE_METADATA_FLUSH_INTERVAL)
            .filter_map(|(fh, opened)| opened.pending_size.map(|size| (*fh, opened.ino, size)))
            .collect();
        for (fh, ino, size) in due {
            let update = crate::common::metadata::InodeUpdate::content_written(Some(size), SystemTime::now());
            if metadata.update_inode(ino, &update).is_err() {
                continue;
            }
            if let Some(opened) = open_files.lock().get_mut(&fh) {
                // A write since then keeps its larger size pending.
                if opened.pending_size == Some(size) {
                    opened.pending_size = None;
                }
                opened.last_meta_flush = Instant::now();
            }
        }
    }

    /// Persist the size reached by writes on `fh` (see
    /// `WRITE_METADATA_FLUSH_INTERVAL`). `force` bypasses the interval.
    /// Returns the size now recorded, if a flush happened.
    pub fn flush_handle_size(&self, fh: u64, force: bool) -> Result<Option<u64>, i32> {
        // Nothing pending (every close of a file that was only read): return
        // without `size_writes`, which a size write waiting for the SQLite
        // writer may hold for a while. A write that lands right after this
        // check is persisted like any later one (the idle-size thread, the
        // release).
        if self.open_files.lock().get(&fh).is_none_or(|opened| opened.pending_size.is_none()) {
            return Ok(None);
        }
        let _serial = self.size_writes.lock();
        let (ino, size) = {
            let mut open_files = self.open_files.lock();
            let Some(opened) = open_files.get_mut(&fh) else {
                return Ok(None);
            };
            let Some(size) = opened.pending_size else {
                return Ok(None);
            };
            if !force && opened.last_meta_flush.elapsed() < WRITE_METADATA_FLUSH_INTERVAL {
                return Ok(None);
            }
            opened.last_meta_flush = Instant::now();
            (opened.ino, size)
        };
        self.update_content_metadata(ino, Some(size))?;
        // Cleared only once written: until then a getattr on another thread
        // still sees the size pending and waits here (`size_writes`) instead
        // of reading the old one from the row.
        if let Some(opened) = self.open_files.lock().get_mut(&fh) {
            if opened.pending_size == Some(size) {
                opened.pending_size = None;
            }
        }
        Ok(Some(size))
    }

    /// Persist pending write sizes of every handle open on `ino`, so that a
    /// setattr applies its change on top of the real size.
    pub fn flush_pending_size_for_ino(&self, ino: u64) {
        let handles: Vec<u64> = {
            let open_files = self.open_files.lock();
            open_files
                .iter()
                .filter(|(_, f)| f.ino == ino && f.pending_size.is_some())
                .map(|(fh, _)| *fh)
                .collect()
        };
        for fh in handles {
            let _ = self.flush_handle_size(fh, true);
        }
    }

    /// Drop the inode whose last name just went: now, or, while a handle on
    /// it is open, at that handle's last `release`. POSIX keeps an unlinked
    /// file usable through the descriptors that had it open; removing the
    /// blob and the row at once made the next write and fstat fail with
    /// ENOENT (PA-69). A crash in between leaves a nameless inode, which the
    /// next start removes (`remove_nameless_inodes`).
    pub fn remove_unnamed_inode(&self, ino: u64) {
        {
            // Checked and marked under the table lock, which `register_handle`
            // also holds: an `open` on another thread either registers its
            // handle first (the inode becomes an orphan) or sees the mark.
            let open_files = self.open_files.lock();
            if open_files.values().any(|f| f.ino == ino) {
                self.orphans.lock().insert(ino);
                return;
            }
            self.removing.lock().insert(ino);
        }
        self.queue_removal(ino);
    }

    /// After a handle on `ino` closed: whether `ino` is an orphan, removing it
    /// once no handle holds it any more.
    pub fn settle_orphan(&self, ino: u64) -> bool {
        if !self.orphans.lock().contains(&ino) {
            return false;
        }
        {
            let open_files = self.open_files.lock();
            if open_files.values().any(|f| f.ino == ino) {
                return true;
            }
            self.orphans.lock().remove(&ino);
            self.removing.lock().insert(ino);
        }
        self.queue_removal(ino);
        true
    }

    /// Hand a nameless inode no handle holds, already marked in `removing`,
    /// to the removal thread. The mark keeps a later `open` from reaching it
    /// (an `open` can still arrive for a path the caller resolved before the
    /// unlink). With the queue full the caller removes it itself, waiting
    /// instead of letting the queue grow.
    fn queue_removal(&self, ino: u64) {
        if self.removal_tx.try_send(RemovalRequest::Inode(ino)).is_err() {
            Self::remove_inode_now(&self.metadata, ino);
            self.removing.lock().remove(&ino);
        }
    }

    /// Whether `ino` lost its last name and is waiting to be removed.
    pub fn is_being_removed(&self, ino: u64) -> bool {
        self.removing.lock().contains(&ino)
    }

    /// Put a new handle in the table and return its number, unless `ino`
    /// lost its last name meanwhile (ENOENT). The check and the insert share
    /// the table lock with `remove_unnamed_inode`'s, so the removal thread
    /// never deletes a blob a handle was just opened on.
    pub(crate) fn register_handle(&self, opened: OpenedFile) -> Result<u64, i32> {
        let ino = opened.ino;
        let fh = {
            let mut open_files = self.open_files.lock();
            if self.removing.lock().contains(&ino) {
                return Err(libc::ENOENT);
            }
            let fh = self.next_handle();
            open_files.insert(fh, opened);
            fh
        };
        // A removal that finished before the check left no mark, only a
        // missing row. One cannot start any more: an inode with a handle
        // becomes an orphan instead.
        match self.metadata.get_inode(ino) {
            Ok(Some(_)) => Ok(fh),
            gone => {
                self.open_files.lock().remove(&fh);
                Err(if gone.is_err() { libc::EIO } else { libc::ENOENT })
            }
        }
    }

    /// The backend file of the open handle `fh`, to use under its own lock
    /// after the table's is released.
    pub(crate) fn handle_file(&self, fh: u64) -> Option<SharedBackendFile> {
        self.open_files.lock().get(&fh).map(|opened| opened.file.clone())
    }

    /// A new handle number, for files and directories alike.
    pub(crate) fn next_handle(&self) -> u64 {
        self.next_fh.fetch_add(1, Ordering::Relaxed)
    }

    /// Wait until every removal queued so far is done.
    #[cfg(test)]
    pub(crate) fn flush_removals(&self) {
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
        self.removal_tx
            .send(RemovalRequest::Flush(done_tx))
            .expect("the removal thread lives as long as the filesystem");
        done_rx.recv().expect("the removal thread answers a flush");
    }

    /// Whether some handle on `ino` is open for writing (its `release` will
    /// emit `FileModified`).
    /// Whether the open handle `fh` was opened for writing.
    pub(crate) fn handle_is_writable(&self, fh: u64) -> bool {
        self.open_files.lock().get(&fh).is_some_and(|opened| opened.writable)
    }

    pub fn has_writable_handle(&self, ino: u64) -> bool {
        self.open_files
            .lock()
            .values()
            .any(|f| f.ino == ino && f.writable)
    }

    pub fn log_event(
        &self,
        action: &str,
        level: &str,
        ino: u64,
        uuid: Option<&str>,
        path: Option<&str>,
        message: &str,
    ) {
        crate::util::log_event(
            &*self.metadata,
            "FS",
            action,
            level,
            ino,
            uuid,
            path,
            message,
        );
    }

    pub fn log_error(&self, ino: u64, uuid: Option<&str>, path: Option<&str>, message: &str) {
        self.log_event("ERROR", "ERROR", ino, uuid, path, message);
    }

    /// The size writes on open handles of `ino` reached that the row may not
    /// have yet. An attribute read (getattr / lookup) answers with it instead
    /// of writing it first: a lookup or a stat of a file being copied used to
    /// wait for the SQLite writer, and with requests on several threads such
    /// reads filled every read thread (fuse-concurrent-dispatch-2026-10-06.md).
    ///
    /// Read it *before* the row. A flush writes the row and only then clears
    /// the pending size, so a row read after this one sees whatever size it
    /// missed. Read the other way round, a flush in between left a stat with
    /// the old row and no pending size: it answered 0 for a file just written,
    /// and the kernel kept that size until the attributes expired.
    pub fn pending_size(&self, ino: u64) -> Option<u64> {
        self.open_files
            .lock()
            .values()
            .filter(|opened| opened.ino == ino)
            .filter_map(|opened| opened.pending_size)
            .max()
    }

    /// `file_attr` with `pending` (from `pending_size`, read before `inode`).
    pub fn file_attr_with_pending(ino: u64, inode: &Inode, pending: Option<u64>) -> FileAttr {
        let mut attr = Self::file_attr(ino, inode);
        if let Some(size) = pending.filter(|size| *size > attr.size) {
            attr.size = size;
            attr.blocks = size.div_ceil(512);
        }
        attr
    }

    pub fn file_attr(ino: u64, inode: &Inode) -> FileAttr {
        FileAttr {
            ino,
            size: inode.size,
            blocks: inode.size.div_ceil(512),
            atime: inode.atime,
            mtime: inode.mtime,
            ctime: inode.ctime,
            crtime: inode.crtime,
            kind: crate::util::file_kind_to_file_type(inode.kind.clone()),
            // VFS Cheeky Hack:
            // Report full logical permissions (0o777) to the kernel so VFS doesn't block requests.
            // We enforce actual permissions in the FUSE callbacks (open, write, etc.) via check_acl.
            // Preserve special bits (Sticky, SUID, SGID) which are in the upper bits (0o7000).
            perm: (inode.mode & 0o7000) as u16 | 0o777,
            nlink: inode.nlink,
            uid: inode.owner_uid,
            gid: inode.owner_gid,
            rdev: inode.rdev,
            flags: inode.flags,
            blksize: 512,
        }
    }

    pub fn new_inode(
        id: u64,
        name: String,
        file_uuid: Option<String>,
        kind: FileKind,
        parent_id: u64,
        size: u64,
        rdev: u32,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32, // Raw mode from FUSE (includes bits like 0o755)
        umask: u32,
        inherit_acl_from_parent: Option<&crate::common::inode::Acl>,
        storage_mode: crate::common::inode::StorageMode,
    ) -> Inode {
        let now = SystemTime::now();
        // 12ビットすべてを保持しつつ、umask は下位9ビットにのみ適用
        let perm = (mode & 0o7777) & !umask;
        // ディレクトリの場合は 2、それ以外は 1
        let nlink = if kind == FileKind::Directory { 2 } else { 1 };

        let mut acl = crate::common::inode::Acl::default();

        // Initial ACL setup
        if let Some(parent_acl) = inherit_acl_from_parent {
            if parent_acl.inherit {
                // If parent has inherit flag, copy its entries and owner inheritance flag
                acl.entries = parent_acl.entries.clone();
                acl.inherit = true;
                acl.inherit_owner = parent_acl.inherit_owner;
            }
        }

        // Directory defaults to inheriting ACLs
        if kind == FileKind::Directory {
            acl.inherit = true;
        }

        Inode {
            id,
            parent_id,
            name,
            kind,
            owner_uid,
            owner_gid,
            mode: perm,
            acl,
            file_uuid,
            size,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink,
            rdev,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(storage_mode),
        }
    }

    pub fn is_admin_uid(&self, uid: u32) -> bool {
        let in_session_set = self.admin_uids.is_admin(uid);
        // Fall back to NSS group membership so admin works over SMB/FUSE
        // without requiring a prior Web login to populate the session set, and
        // to the no-auth operator so a single-user deployment can write through
        // the mount for the same reason it can through the API
        // (common::no_auth).
        in_session_set
            || crate::common::admin_groups::resolver().is_admin(uid)
            || crate::common::no_auth::is_operator(uid)
    }

    /// Whether an ACL's `*` speaks for `uid` here. The mount is `allow_other`
    /// with every mode reported as 0777, so the kernel lets any local account
    /// in and these checks are all there is. `*` means the app's users - the
    /// directory's uid range logins come from (SR-8) - not the service users
    /// (rag-ai, ollama) and other local accounts beside them
    /// (security-review-2026-10-06.md SR-61). Root and admins pass every
    /// check anyway; the uid an ACL names, or the owner, passes whatever
    /// its range.
    fn wildcard_applies(uid: u32) -> bool {
        crate::common::directory_accounts::directory_uid_allowed(uid)
    }

    /// Check if a node is visible to the user: directly (owner/ACL/admin) or,
    /// for directories, because something below it is visible to them.
    pub fn is_visible(&self, inode: &Inode, uid: u32, _gid: u32) -> bool {
        // Admins are handled by `is_admin_uid` right below, so the inode
        // check only needs owner/ACL.
        let wildcard = Self::wildcard_applies(uid);
        if uid == 0 || inode.is_visible_by_owner_or_acl_as(uid, wildcard) {
            return true;
        }
        if self.is_admin_uid(uid) {
            return true;
        }
        inode.kind == FileKind::Directory
            && if wildcard {
                self.metadata.is_visible_via_descendants(inode.id, uid)
            } else {
                self.metadata.is_visible_via_descendants_named(inode.id, uid)
            }
            .unwrap_or(false)
    }

    /// For an inode [`Self::is_visible`] passed: whether `uid` sees it only
    /// through something below it (ghost traversal), not as root, an admin,
    /// its owner or a reader its ACL names. The FUSE twin of the Web's
    /// `seen_only_through_descendants` (security-review-2026-10-06.md SR-53).
    pub fn sees_only_through_descendants(&self, inode: &Inode, uid: u32) -> bool {
        !(uid == 0
            || inode.is_visible_by_owner_or_acl_as(uid, Self::wildcard_applies(uid))
            || self.is_admin_uid(uid))
    }

    /// [`Inode::can_change_acl`] for a FUSE caller (root counts as admin).
    pub fn can_change_acl(&self, inode: &Inode, uid: u32) -> bool {
        let is_admin = uid == 0 || self.is_admin_uid(uid);
        is_admin
            || inode.owner_uid == uid
            || self.check_acl(inode, uid, crate::common::inode::Permission::Admin)
    }

    /// Whether `uid` may take `target`'s name out of `parent`: unlink, rmdir,
    /// both ends of a rename and the name a rename replaces. The rule of the
    /// Web's `authorize_unlink` (PA-8) plus the POSIX search bit: `target` is
    /// visible (the kernel's dentry cache is shared between users, so a name
    /// another user looked up can reach here), `parent` grants Write and
    /// Execute, and a sticky `parent` (1777) lets only its owner, `target`'s
    /// owner or an admin do it (PA-67).
    pub fn authorize_unlink(
        &self,
        uid: u32,
        gid: u32,
        parent: &Inode,
        target: &Inode,
    ) -> Result<(), libc::c_int> {
        use crate::common::inode::Permission;
        if !self.is_visible(target, uid, gid) {
            return Err(libc::ENOENT);
        }
        if !self.check_acl(parent, uid, Permission::Write)
            || !self.check_acl(parent, uid, Permission::Execute)
        {
            return Err(libc::EACCES);
        }
        if parent.mode & 0o1000 != 0
            && uid != 0
            && uid != parent.owner_uid
            && uid != target.owner_uid
            && !self.is_admin_uid(uid)
        {
            return Err(libc::EPERM);
        }
        Ok(())
    }

    /// Whether `uid` may give `source` another name (`link`): it sees the
    /// file, and owns it or may both read and write it - the kernel's
    /// `protected_hardlinks` rule, which does not reach a mount without
    /// `default_permissions`. Asking only for Write on the new directory let
    /// anyone who could read a file pin it under a name of their own, beyond
    /// its owner's delete and ACL changes (security-review-2026-10-06.md
    /// SR-59).
    pub fn authorize_link(&self, uid: u32, gid: u32, source: &Inode) -> Result<(), libc::c_int> {
        use crate::common::inode::Permission;
        if !self.is_visible(source, uid, gid) {
            return Err(libc::ENOENT);
        }
        if source.kind == FileKind::Directory {
            return Err(libc::EPERM);
        }
        let owns = uid == 0 || source.owner_uid == uid;
        if !owns
            && !(self.check_acl(source, uid, Permission::Read)
                && self.check_acl(source, uid, Permission::Write))
        {
            return Err(libc::EPERM);
        }
        Ok(())
    }

    /// Who may set or remove an attribute other than the ACL: root, an admin,
    /// the owner, or someone with Write (PA-27).
    pub fn can_change_xattrs(&self, inode: &Inode, uid: u32) -> bool {
        uid == 0
            || self.is_admin_uid(uid)
            || inode.owner_uid == uid
            || self.check_acl(inode, uid, crate::common::inode::Permission::Write)
    }

    pub fn check_acl(
        &self,
        inode: &Inode,
        uid: u32,
        required: crate::common::inode::Permission,
    ) -> bool {
        if inode.check_acl_as(
            uid,
            required,
            &std::collections::HashSet::new(),
            Self::wildcard_applies(uid),
        ) {
            return true;
        }
        self.is_admin_uid(uid)
    }

    /// Principals (uid strings or "*") who can see `inode` directly.
    pub fn get_direct_visible_users(inode: &Inode) -> std::collections::HashSet<String> {
        inode.direct_visible_principals()
    }

    /// Recompute the descendant-visibility index from `from` up to the root
    /// after a change below `from` (create, delete, move, ACL edit).
    /// Returns `(ino, parent_ino)` of every directory whose set changed so
    /// callers can broadcast `AclUpdated`.
    pub fn propagate_visibility(metadata: &dyn MetadataStore, from: u64) -> Vec<(u64, u64)> {
        match metadata.refresh_visibility(from) {
            Ok(changed) => changed,
            Err(e) => {
                tracing::warn!("visibility refresh from {} failed: {}", from, e);
                Vec::new()
            }
        }
    }

    /// [`Self::propagate_visibility`] for a change to `ino` itself (ACL,
    /// owner, mode): from every directory it is named in, not only the one
    /// `Inode::parent_id` names (security-review-2026-10-10.md SD-55).
    pub fn propagate_visibility_above(metadata: &dyn MetadataStore, ino: u64) -> Vec<(u64, u64)> {
        match metadata.refresh_visibility_above(ino) {
            Ok(changed) => changed,
            Err(e) => {
                tracing::warn!("visibility refresh above {} failed: {}", ino, e);
                Vec::new()
            }
        }
    }

    pub fn rebuild_visibility_cache(
        metadata: &dyn MetadataStore,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        tracing::info!("rebuilding the visibility index");
        metadata.rebuild_visibility()?;
        tracing::info!("visibility index rebuild complete");
        Ok(())
    }

    /// Convert an inline pattern virtual file to a real storage file.
    pub fn materialize_inline_file(&self, inode: &mut Inode) -> Result<(), i32> {
        self.metadata.materialize(inode.id).map_err(|_| libc::EIO)
    }
}

/// Broadcast `AclUpdated` for every `(ino, parent_ino)` pair returned by
/// `VirtualFS::propagate_visibility`. Shared by the FUSE layer and the Web /
/// WebDAV / AI-chat code paths so that shrinking ghost visibility is announced
/// exactly like growing it.
pub fn broadcast_visibility_changes(
    event_tx: &tokio::sync::broadcast::Sender<FsEvent>,
    affected: Vec<(u64, u64)>,
) {
    for (ino, parent_ino) in affected {
        let _ = event_tx.send(FsEvent::AclUpdated { ino, parent_ino });
    }
}

/// `propagate_visibility` followed by `broadcast_visibility_changes`.
pub fn propagate_visibility_and_notify(
    metadata: &dyn MetadataStore,
    event_tx: &tokio::sync::broadcast::Sender<FsEvent>,
    from: u64,
) {
    let affected = VirtualFS::propagate_visibility(metadata, from);
    broadcast_visibility_changes(event_tx, affected);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::audit::AuditLevel;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::ROOT_INODE;
    use crate::storage::Storage;
    use std::collections::HashMap;
    use std::fs;
    use std::sync::Arc;

    /// A temp directory that removes itself when the test ends.
    ///
    /// These used to be left behind: `cargo test` accumulated hundreds of
    /// `test_fs_*` / `test_vfs_prop_*` directories under /tmp, and with the
    /// storage benchmark running inside them they reached 86 GB.
    struct TempRoot(std::path::PathBuf);

    impl TempRoot {
        fn new(prefix: &str) -> Self {
            let path = std::env::temp_dir().join(format!("{prefix}{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("failed to create the test temp dir");
            Self(path)
        }

        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // Helper to create a dummy VirtualFS for tests
    fn create_test_vfs() -> (VirtualFS, TempRoot) {
        // The returned TempRoot is what deletes this again; a test that drops
        // it early loses the database underneath the VirtualFS.
        let temp_root = TempRoot::new("test_fs_");
        let storage_path = temp_root.path().join("storage_data");
        let db_path = temp_root.path().join("metadata.db");

        // Ensure the storage directory exists
        fs::create_dir_all(&storage_path).expect("Failed to create storage_data dir");

        let metadata = Arc::new(
            crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(Arc::new(
                crate::stores::db::Database::open(&db_path).expect("Failed to open database"),
            ))
            .expect("Failed to create sqlite store"),
        );
        let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
            path: storage_path.to_string_lossy().to_string(),
            group: "default".to_string(),
        }]);
        let backend = Arc::new(crate::storage::object_storage_backend::ObjectStorageBackend::new(
            metadata, storage,
        ));
        let routing_store = Arc::new(crate::storage::routing_metadata_store::RoutingMetadataStore::new(
            vec![("Default".to_string(), backend)],
        ));

        let (event_tx, _) = tokio::sync::broadcast::channel(1);

        let vfs = VirtualFS::new(
            routing_store,
            db_path,
            Arc::new(crate::common::admin_grants::OidcAdminGrants::default()),
            event_tx,
            Arc::new(AuditLevelHandle::new(AuditLevel::Off)),
        );
        (vfs, temp_root)
    }

    fn create_test_inode(uid: u32, acl_map: Option<HashMap<String, Vec<Permission>>>) -> Inode {
        let mut acl = Acl::default();
        if let Some(map) = acl_map {
            acl.entries = map;
        }

        Inode {
            id: 1,
            parent_id: 0,
            name: "test".to_string(),
            kind: crate::common::inode::FileKind::File,
            owner_uid: uid,
            owner_gid: uid,
            mode: 0o644,
            acl,
            file_uuid: None,
            size: 0,
            atime: std::time::SystemTime::now(),
            mtime: std::time::SystemTime::now(),
            ctime: std::time::SystemTime::now(),
            crtime: std::time::SystemTime::now(),
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(crate::common::inode::StorageMode::Object),
        }
    }

    #[test]
    fn test_is_visible_owner() {
        let (vfs, _temp) = create_test_vfs();
        let inode = create_test_inode(1000, None);

        assert!(vfs.is_visible(&inode, 1000, 1000));
    }

    #[test]
    fn test_is_visible_acl_read() {
        let (vfs, _temp) = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("1001".to_string(), vec![Permission::Read]);
        let inode = create_test_inode(1000, Some(entries));

        assert!(vfs.is_visible(&inode, 1001, 1001)); // Has Read
        assert!(!vfs.is_visible(&inode, 1002, 1002)); // No Read
    }

    /// PA-27: removexattr("system.acl") asked nothing, so anyone who could see
    /// a directory could wipe its ACL. The FUSE side now asks the same three
    /// as setxattr and the Web: admin, owner, or ACL Admin.
    #[test]
    fn only_an_admin_the_owner_or_acl_admin_may_change_an_acl() {
        let (vfs, _root) = create_test_vfs();
        let mut acl = HashMap::new();
        acl.insert("1002".to_string(), vec![Permission::Read]);
        acl.insert("1003".to_string(), vec![Permission::Read, Permission::Admin]);
        let inode = create_test_inode(1001, Some(acl));

        assert!(vfs.can_change_acl(&inode, 1001), "owner");
        assert!(vfs.can_change_acl(&inode, 1003), "ACL Admin");
        assert!(vfs.can_change_acl(&inode, 0), "root");
        assert!(!vfs.can_change_acl(&inode, 1002), "someone who can only read");
    }

    /// user.* and WebDAV dead properties are the file's metadata: the owner or
    /// someone with Write, not anyone who can read (PA-27).
    #[test]
    fn other_attributes_need_the_owner_or_write() {
        let (vfs, _root) = create_test_vfs();
        let mut acl = HashMap::new();
        acl.insert("1002".to_string(), vec![Permission::Read]);
        acl.insert("1003".to_string(), vec![Permission::Read, Permission::Write]);
        let inode = create_test_inode(1001, Some(acl));

        assert!(vfs.can_change_xattrs(&inode, 1001));
        assert!(vfs.can_change_xattrs(&inode, 1003));
        assert!(!vfs.can_change_xattrs(&inode, 1002));
    }

    /// PA-68: the owner may not give a file to another uid; it may move it to
    /// one of its own groups. Root and admins may do either.
    #[test]
    fn the_owner_may_change_the_group_not_the_owner() {
        let inode = create_test_inode(1001, None);
        let member_of = |gid: u32| gid == 2000;
        assert!(!inode.can_change_owner(1001, false, Some(1002), None, member_of), "give away");
        assert!(inode.can_change_owner(1001, false, Some(1001), None, member_of), "chown to itself");
        assert!(inode.can_change_owner(1001, false, None, Some(2000), member_of), "to its own group");
        assert!(!inode.can_change_owner(1001, false, None, Some(3000), member_of), "to a group it is not in");
        assert!(!inode.can_change_owner(1002, false, None, Some(2000), |_| true), "not the owner");
        assert!(inode.can_change_owner(1002, true, Some(1002), Some(3000), |_| false), "admin");
    }

    fn directory(uid: u32, mode: u32, acl_map: HashMap<String, Vec<Permission>>) -> Inode {
        let mut inode = create_test_inode(uid, Some(acl_map));
        inode.kind = crate::common::inode::FileKind::Directory;
        inode.mode = mode;
        inode
    }

    /// PA-67: the Web shares a folder as Read (+ Write) and FUSE asked for
    /// Execute too, so such a user could create a file over SMB but not
    /// delete or rename one. On a directory, ACL Read now also searches it.
    #[test]
    fn a_folder_shared_read_write_lets_the_user_take_names_out() {
        let (vfs, _root) = create_test_vfs();
        let mut acl = HashMap::new();
        acl.insert("1002".to_string(), vec![Permission::Read, Permission::Write]);
        acl.insert("1003".to_string(), vec![Permission::Read]);
        acl.insert("1004".to_string(), vec![Permission::Write]);
        let folder = directory(1001, 0o755, acl.clone());
        let file = create_test_inode(1001, Some(acl));

        assert!(vfs.check_acl(&folder, 1002, Permission::Execute), "Read searches a folder");
        assert!(!vfs.check_acl(&file, 1002, Permission::Execute), "Read does not run a file");
        assert_eq!(vfs.authorize_unlink(1002, 1002, &folder, &file), Ok(()));
        assert_eq!(vfs.authorize_unlink(1003, 1003, &folder, &file), Err(libc::EACCES), "Read only");
        assert_eq!(
            vfs.authorize_unlink(1004, 1004, &folder, &file),
            Err(libc::ENOENT),
            "cannot see the file",
        );

        // The owner still follows the mode bits.
        let unsearchable = directory(1001, 0o600, HashMap::new());
        assert!(!vfs.check_acl(&unsearchable, 1001, Permission::Execute));
    }

    /// In a sticky folder (1777) only the folder's owner, the item's owner or
    /// an admin takes the item out: unlink, rmdir and rename share this.
    #[test]
    fn a_sticky_folder_keeps_other_users_names() {
        let (vfs, _root) = create_test_vfs();
        let mut acl = HashMap::new();
        acl.insert("*".to_string(), vec![Permission::Read, Permission::Write]);
        let shared = directory(20_001, 0o1777, acl.clone());
        let mut theirs = create_test_inode(20_003, Some(acl));
        theirs.id = 2;

        assert_eq!(vfs.authorize_unlink(20_002, 20_002, &shared, &theirs), Err(libc::EPERM));
        assert_eq!(vfs.authorize_unlink(20_003, 20_003, &shared, &theirs), Ok(()), "its owner");
        assert_eq!(vfs.authorize_unlink(20_001, 20_001, &shared, &theirs), Ok(()), "the folder's owner");
        assert_eq!(vfs.authorize_unlink(0, 0, &shared, &theirs), Ok(()), "root");
    }

    /// SR-59: a new name for a file needs the file too: its owner, or
    /// someone who may read and write it, not anyone who can read it.
    #[test]
    fn a_file_is_linked_only_by_whoever_may_read_and_write_it() {
        let (vfs, _root) = create_test_vfs();
        let mut acl = HashMap::new();
        acl.insert("1002".to_string(), vec![Permission::Read]);
        acl.insert("1003".to_string(), vec![Permission::Read, Permission::Write]);
        let file = create_test_inode(1001, Some(acl.clone()));

        assert_eq!(vfs.authorize_link(1002, 1002, &file), Err(libc::EPERM), "read only");
        assert_eq!(vfs.authorize_link(1003, 1003, &file), Ok(()), "read and write");
        assert_eq!(vfs.authorize_link(1001, 1001, &file), Ok(()), "its owner");
        assert_eq!(vfs.authorize_link(0, 0, &file), Ok(()), "root");
        assert_eq!(vfs.authorize_link(1004, 1004, &file), Err(libc::ENOENT), "cannot see it");
        let folder = directory(1001, 0o755, acl);
        assert_eq!(vfs.authorize_link(1001, 1001, &folder), Err(libc::EPERM), "a directory");
    }

    /// SR-60: getxattr and listxattr answer only whoever sees the inode, and
    /// for a folder seen only through something below it, nothing (SR-53).
    /// A handle or cwd opened before an ACL change reached them without a
    /// lookup.
    #[test]
    fn attributes_are_read_only_by_whoever_sees_the_inode() {
        use crate::vfs::xattr::XattrView;
        let (vfs, _root) = create_test_vfs();
        let entry = |ino: u64, parent: u64, name: &str, kind: crate::common::inode::FileKind, acl: HashMap<String, Vec<Permission>>| {
            let mut inode = VirtualFS::new_inode(
                ino,
                name.to_string(),
                None,
                kind,
                parent,
                0,
                0,
                1001,
                1001,
                0o700,
                0,
                None,
                crate::common::inode::StorageMode::Object,
            );
            inode.acl.entries = acl;
            inode.xattrs.insert("user.note".to_string(), b"private".to_vec());
            vfs.metadata.create_linked_inode(Arc::new(inode), parent, name).unwrap();
        };
        entry(20, ROOT_INODE, "private", crate::common::inode::FileKind::Directory, HashMap::new());
        let shared = HashMap::from([("1002".to_string(), vec![Permission::Read])]);
        entry(21, 20, "shared.txt", crate::common::inode::FileKind::File, shared);
        vfs.refresh_visibility_from(20);
        let folder = vfs.metadata.get_inode(20).unwrap().unwrap();
        let file = vfs.metadata.get_inode(21).unwrap().unwrap();

        assert_eq!(vfs.xattr_view(&folder, 1001, 1001), XattrView::Full, "its owner");
        assert_eq!(vfs.xattr_view(&file, 1002, 1002), XattrView::Full, "shared with");
        assert_eq!(vfs.xattr_view(&folder, 1002, 1002), XattrView::Empty, "seen through the file");
        assert_eq!(vfs.xattr_view(&file, 1003, 1003), XattrView::Hidden);
        assert_eq!(vfs.xattr_view(&folder, 1003, 1003), XattrView::Hidden);
        assert_eq!(vfs.xattr_view(&file, 0, 0), XattrView::Full, "root");
    }

    /// PA-130: the owner of a `chmod 000` file still finds it (lookup,
    /// getattr, chmod and unlink all start from visibility); opening it
    /// still follows the mode.
    #[test]
    fn the_owner_still_sees_a_file_it_made_unreadable() {
        let (vfs, _root) = create_test_vfs();
        let mut locked = create_test_inode(1001, None);
        locked.mode = 0o000;

        assert!(vfs.is_visible(&locked, 1001, 1001));
        assert!(!vfs.check_acl(&locked, 1001, Permission::Read), "the content follows the mode");
        assert!(!vfs.is_visible(&locked, 1002, 1002));
    }

    /// PA-69: a file unlinked while open stays (nameless) until its last
    /// handle closes; one nobody holds goes at once (on the removal thread).
    #[test]
    fn an_open_file_outlives_its_last_name_until_it_is_closed() {
        let (vfs, _root) = create_test_vfs();
        let file = |ino: u64, name: &str| {
            let inode = VirtualFS::new_inode(
                ino,
                name.to_string(),
                None,
                FileKind::File,
                ROOT_INODE,
                0,
                0,
                1000,
                1000,
                0o644,
                0,
                None,
                crate::common::inode::StorageMode::Object,
            );
            vfs.metadata.create_linked_inode(Arc::new(inode), ROOT_INODE, name).unwrap();
        };
        file(10, "open.txt");
        file(11, "closed.txt");
        vfs.open_files.lock().insert(
            1,
            OpenedFile::new(10, Box::new(crate::storage::backend::NullFile), true, None),
        );

        for (ino, name) in [(10, "open.txt"), (11, "closed.txt")] {
            vfs.metadata.unlink_child(ROOT_INODE, name).unwrap();
            vfs.remove_unnamed_inode(ino);
        }
        assert!(!vfs.is_being_removed(10), "an orphan is not queued");
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(10).unwrap().is_some(), "held open");
        assert!(vfs.metadata.get_inode(11).unwrap().is_none(), "nobody held it");
        assert!(!vfs.is_being_removed(11), "done");

        assert!(vfs.settle_orphan(10), "still an orphan while open");
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(10).unwrap().is_some());
        vfs.open_files.lock().remove(&1);
        assert!(vfs.settle_orphan(10));
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(10).unwrap().is_none(), "gone with the last handle");
        assert!(!vfs.settle_orphan(10));
    }

    /// An `open` that loses the race with an unlink on another thread is
    /// refused, whether the removal is still queued or already done
    /// (fuse-concurrent-dispatch-2026-10-06.md).
    #[test]
    fn a_handle_is_not_registered_on_an_inode_being_removed() {
        let (vfs, _root) = create_test_vfs();
        let inode = VirtualFS::new_inode(
            12,
            "gone.txt".to_string(),
            None,
            FileKind::File,
            ROOT_INODE,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        vfs.metadata.create_linked_inode(Arc::new(inode), ROOT_INODE, "gone.txt").unwrap();
        let handle = || OpenedFile::new(12, Box::new(crate::storage::backend::NullFile), false, None);

        let fh = vfs.register_handle(handle()).expect("named and present");
        vfs.open_files.lock().remove(&fh);

        vfs.metadata.unlink_child(ROOT_INODE, "gone.txt").unwrap();
        vfs.removing.lock().insert(12); // as `remove_unnamed_inode` marks it
        assert_eq!(vfs.register_handle(handle()), Err(libc::ENOENT), "queued");
        vfs.removing.lock().remove(&12);

        vfs.metadata.remove_inode(12).unwrap(); // as the removal thread leaves it
        assert_eq!(vfs.register_handle(handle()), Err(libc::ENOENT), "done");
        assert!(vfs.open_files.lock().is_empty(), "the refused handle is not left behind");
    }

    /// A handle that counts what is asked of it.
    struct CountingFile(Arc<std::sync::atomic::AtomicUsize>, Arc<std::sync::atomic::AtomicUsize>);

    impl std::io::Read for CountingFile {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Ok(0)
        }
    }
    impl std::io::Write for CountingFile {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl std::io::Seek for CountingFile {
        fn seek(&mut self, _pos: std::io::SeekFrom) -> std::io::Result<u64> {
            Ok(0)
        }
    }
    impl crate::storage::backend::BackendFile for CountingFile {
        fn sync_all(&mut self) -> std::io::Result<()> {
            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
        fn as_raw_fd(&self) -> Option<i32> {
            None
        }
        fn fallocate(&mut self, _mode: i32, _offset: i64, _length: i64) -> std::io::Result<()> {
            Ok(())
        }
        fn flush_on_close(&mut self) -> std::io::Result<()> {
            self.1.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
    }

    /// PA-70: closing a descriptor (FUSE flush) does the backend's close
    /// work and no fsync.
    #[test]
    fn a_flush_does_not_sync() {
        let (vfs, _temp) = create_test_vfs();
        let syncs = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let closes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        vfs.open_files.lock().insert(
            7,
            OpenedFile::new(10, Box::new(CountingFile(syncs.clone(), closes.clone())), false, None),
        );
        vfs.flush_open_file(10, 7).unwrap();
        vfs.flush_open_file(10, 7).unwrap();
        assert_eq!(syncs.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(closes.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[test]
    fn test_check_acl() {
        let (vfs, _temp) = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("1001".to_string(), vec![Permission::Write]);
        let inode = create_test_inode(1000, Some(entries));

        // Owner has all implicit? Logic says Owner -> true.
        assert!(vfs.check_acl(&inode, 1000, Permission::Write));
        assert!(vfs.check_acl(&inode, 1000, Permission::Delete));

        // User 1001 has Write
        assert!(vfs.check_acl(&inode, 1001, Permission::Write));
        // User 1001 does NOT have Read or Delete
        assert!(!vfs.check_acl(&inode, 1001, Permission::Read));
        assert!(!vfs.check_acl(&inode, 1001, Permission::Delete));
    }

    #[test]
    fn test_acl_inheritance() {
        let mut parent_acl = Acl {
            inherit: true,
            ..Acl::default()
        };
        parent_acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);

        let child = VirtualFS::new_inode(
            2,
            "child".to_string(),
            None,
            crate::common::inode::FileKind::File,
            1,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
            crate::common::inode::StorageMode::Object,
        );

        assert!(child.acl.inherit);
        assert!(child.acl.entries.contains_key("1001"));
        assert!(child
            .acl
            .entries
            .get("1001")
            .unwrap()
            .contains(&Permission::Read));
    }
    #[test]
    fn test_wildcard_acl() {
        let (vfs, _temp) = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("*".to_string(), vec![Permission::Read]);
        let inode = create_test_inode(20_001, Some(entries));

        // Any app user (the directory's range) reads it through the wildcard
        assert!(vfs.is_visible(&inode, 20_500, 20_500));
        assert!(vfs.check_acl(&inode, 20_500, Permission::Read));

        // But not Write/Delete
        assert!(!vfs.check_acl(&inode, 20_500, Permission::Write));
    }

    /// SR-61: over the mount, `*` is the app's users (the directory's uid
    /// range), not every local account: a service user (rag-ai, ollama) or
    /// the host's first user gets nothing from it, while the uids an ACL
    /// names and the owner keep their access, whatever their range. The uids
    /// stay on the same side of every start the auth tests set at the same
    /// time (1000 to 20000).
    #[test]
    fn the_wildcard_does_not_reach_local_accounts() {
        let (vfs, _temp) = create_test_vfs();
        let public = HashMap::from([
            ("*".to_string(), vec![Permission::Read, Permission::Write, Permission::Execute]),
            ("1002".to_string(), vec![Permission::Read]),
        ]);
        let file = create_test_inode(1001, Some(public.clone()));
        let folder = directory(1001, 0o755, public);

        for local in [999, 500, 65_534, 65_535] {
            assert!(!vfs.is_visible(&file, local, local), "{local}");
            assert!(!vfs.check_acl(&file, local, Permission::Read), "{local}");
            assert!(!vfs.check_acl(&folder, local, Permission::Write), "{local}");
            assert!(!vfs.check_acl(&folder, local, Permission::Execute), "{local}");
        }
        assert!(vfs.is_visible(&file, 20_000, 20_000), "an app user");
        assert!(vfs.check_acl(&folder, 20_000, Permission::Write), "an app user");
        assert!(vfs.is_visible(&file, 1002, 1002), "named in the ACL");
        assert!(!vfs.check_acl(&file, 1002, Permission::Write), "only what it is named for");
        assert!(vfs.is_visible(&file, 1001, 1001), "its owner");
        assert!(vfs.check_acl(&file, 0, Permission::Write), "root");

        // Nor does it open a folder through a public file below it.
        let make = |ino: u64, parent: u64, name: &str, kind: crate::common::inode::FileKind, acl: HashMap<String, Vec<Permission>>| {
            let mut inode = VirtualFS::new_inode(
                ino, name.to_string(), None, kind, parent, 0, 0, 1001, 1001, 0o700, 0, None,
                crate::common::inode::StorageMode::Object,
            );
            inode.acl.entries = acl;
            vfs.metadata.create_linked_inode(Arc::new(inode), parent, name).unwrap();
        };
        make(30, ROOT_INODE, "private", crate::common::inode::FileKind::Directory, HashMap::new());
        let everyone = HashMap::from([("*".to_string(), vec![Permission::Read])]);
        make(31, 30, "public.txt", crate::common::inode::FileKind::File, everyone);
        vfs.refresh_visibility_from(30);
        let private = vfs.metadata.get_inode(30).unwrap().unwrap();
        assert!(vfs.is_visible(&private, 20_000, 20_000), "an app user sees the way down");
        assert!(!vfs.is_visible(&private, 999, 999), "a local account does not");
    }

    #[test]
    fn test_acl_inheritance_wildcard() {
        let mut parent_acl = Acl {
            inherit: true,
            ..Acl::default()
        };
        parent_acl
            .entries
            .insert("*".to_string(), vec![Permission::Read, Permission::Write]);

        let child = VirtualFS::new_inode(
            3,
            "child_public".to_string(),
            None,
            crate::common::inode::FileKind::File,
            1, // parent
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
            crate::common::inode::StorageMode::Object,
        );

        // Child should have *:[Read, Write]
        assert!(child.acl.entries.contains_key("*"));
        let perms = child.acl.entries.get("*").unwrap();
        assert!(perms.contains(&Permission::Read));
        assert!(perms.contains(&Permission::Write));
    }

    #[test]
    fn test_recursive_visibility_propagation() {
        let temp_root = TempRoot::new("test_vfs_prop_");
        let metadata_path = temp_root.path().join("metadata.db");
        let storage_path = temp_root.path().join("storage");
        fs::create_dir_all(&storage_path).unwrap();

        let store = Arc::new(
            crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(Arc::new(
                crate::stores::db::Database::open(&metadata_path).expect("Failed to open database"),
            ))
            .expect("Failed to create sqlite store"),
        );

        // Root (1) -> A (2) -> B (3) -> C (4); user 1001 only has read access to C.
        let mut acl_c = Acl::default();
        acl_c
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);
        let mut c = VirtualFS::new_inode(
            4,
            "C".to_string(),
            None,
            crate::common::inode::FileKind::File,
            3,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        c.acl = acl_c;
        let b = VirtualFS::new_inode(
            3,
            "B".to_string(),
            None,
            crate::common::inode::FileKind::Directory,
            2,
            0,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        let a = VirtualFS::new_inode(
            2,
            "A".to_string(),
            None,
            crate::common::inode::FileKind::Directory,
            1,
            0,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        store.save_inode(Arc::new(a)).unwrap();
        store.link_child(1, "A", 2).unwrap();
        store.save_inode(Arc::new(b)).unwrap();
        store.link_child(2, "B", 3).unwrap();
        store.save_inode(Arc::new(c)).unwrap();
        store.link_child(3, "C", 4).unwrap();

        // Propagate from C's parent (B) up to the root.
        let changed = VirtualFS::propagate_visibility(&*store, 3);
        assert!(changed.iter().any(|(ino, _)| *ino == 3));
        assert!(changed.iter().any(|(ino, _)| *ino == 2));
        assert!(store.is_visible_via_descendants(3, 1001).unwrap(), "B missing 1001");
        assert!(store.is_visible_via_descendants(2, 1001).unwrap(), "A missing 1001");
        assert!(store.is_visible_via_descendants(1, 1001).unwrap());

        // Revocation: clearing C's ACL retracts the visibility all the way up.
        let mut c_revoked = (*store.get_inode(4).unwrap().unwrap()).clone();
        c_revoked.acl = Acl::default();
        store.save_inode(Arc::new(c_revoked)).unwrap();
        VirtualFS::propagate_visibility(&*store, 3);
        assert!(!store.is_visible_via_descendants(3, 1001).unwrap());
        assert!(!store.is_visible_via_descendants(2, 1001).unwrap());

        // Two visible children: removing one keeps the parent visible.
        let mut c_again = (*store.get_inode(4).unwrap().unwrap()).clone();
        c_again
            .acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);
        store.save_inode(Arc::new(c_again)).unwrap();
        let mut c2 = VirtualFS::new_inode(
            5,
            "C2".to_string(),
            None,
            crate::common::inode::FileKind::File,
            3,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        c2.acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);
        store.save_inode(Arc::new(c2)).unwrap();
        store.link_child(3, "C2", 5).unwrap();
        VirtualFS::propagate_visibility(&*store, 3);
        store.unlink_child(3, "C2").unwrap();
        store.remove_inode(5).unwrap();
        VirtualFS::propagate_visibility(&*store, 3);
        assert!(store.is_visible_via_descendants(3, 1001).unwrap());

        // Setup VFS for check methods
        let (event_tx, _) = tokio::sync::broadcast::channel(1);
        let backend = Arc::new(crate::storage::object_storage_backend::ObjectStorageBackend::new(
            store.clone(),
            Storage::new_with_pools(vec![crate::common::config::StoragePool {
                path: storage_path.to_string_lossy().to_string(),
                group: "default".to_string(),
            }]),
        ));
        let routing_store = Arc::new(crate::storage::routing_metadata_store::RoutingMetadataStore::new(
            vec![("Default".to_string(), backend)],
        ));
        let vfs = VirtualFS::new(
            routing_store,
            metadata_path,
            Arc::new(crate::common::admin_grants::OidcAdminGrants::default()),
            event_tx,
            Arc::new(AuditLevelHandle::new(AuditLevel::Off)),
        );

        let a_ref = store.get_inode(2).unwrap().unwrap();
        // 1001 can see A only through its descendants (ghost traversal).
        assert!(vfs.is_visible(&a_ref, 1001, 1001));
        assert!(!vfs.is_visible(&a_ref, 1002, 1002));
        // ...but cannot write to it.
        assert!(!vfs.check_acl(&a_ref, 1001, Permission::Write));
    }

    /// `read` / `write` used to spend a `get_inode()` (3 SQL queries) per
    /// 128 KiB chunk on an `inline_pattern` check that misses for every file
    /// with real content. The answer now lives on the handle, resolved once
    /// (settled-limits-and-non-issues-2026-10-13.md) — these pin the two halves of that resolution.
    #[test]
    fn a_handle_answers_the_inline_pattern_without_touching_the_inode() {
        let (vfs, _temp) = create_test_vfs();
        let inline = VirtualFS::new_inode(
            10,
            "empty.bin".to_string(),
            None,
            FileKind::File,
            ROOT_INODE,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        let mut inline = inline;
        inline.inline_pattern = Some(0);
        vfs.metadata.save_inode(Arc::new(inline)).unwrap();

        let solid = VirtualFS::new_inode(
            11,
            "real.bin".to_string(),
            Some("uuid-real".to_string()),
            FileKind::File,
            ROOT_INODE,
            4096,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        vfs.metadata.save_inode(Arc::new(solid)).unwrap();

        // Handles as `open` would record them: the inline file read-only keeps
        // its pattern, the same inode opened for write is materialized by the
        // backend and so carries none.
        vfs.open_files.lock().insert(
            1,
            OpenedFile::new(
                10,
                Box::new(crate::storage::backend::NullFile),
                false,
                Some(0),
            ),
        );
        vfs.open_files.lock().insert(
            2,
            OpenedFile::new(10, Box::new(crate::storage::backend::NullFile), true, None),
        );
        vfs.open_files.lock().insert(
            3,
            OpenedFile::new(11, Box::new(crate::storage::backend::NullFile), false, None),
        );

        assert_eq!(vfs.handle_inline_pattern(1, 10), Some(0));
        assert_eq!(vfs.handle_inline_pattern(2, 10), None);
        assert_eq!(vfs.handle_inline_pattern(3, 11), None);

        // An unknown handle still answers from the inode, the way this behaved
        // before the pattern became handle-local.
        assert_eq!(vfs.handle_inline_pattern(99, 10), Some(0));
        assert_eq!(vfs.handle_inline_pattern(99, 11), None);
        // ... including for an inode that does not exist at all.
        assert_eq!(vfs.handle_inline_pattern(99, 4242), None);
    }

    /// PA-129: a handle that wrote and went quiet has its size written by
    /// the idle-size pass; one that wrote just now, and one with nothing
    /// pending, are left alone.
    #[test]
    fn a_quiet_writer_s_size_reaches_the_row() {
        let (vfs, _temp) = create_test_vfs();
        for (ino, name) in [(15, "quiet.bin"), (16, "busy.bin")] {
            let file = VirtualFS::new_inode(
                ino, name.to_string(), None, FileKind::File, ROOT_INODE,
                0, 0, 1000, 1000, 0o644, 0, None,
                crate::common::inode::StorageMode::Object,
            );
            vfs.metadata.create_linked_inode(Arc::new(file), ROOT_INODE, name).unwrap();
        }
        let handle = |ino: u64, pending: u64, age: Duration| {
            let mut opened = OpenedFile::new(ino, Box::new(crate::storage::backend::NullFile), true, None);
            opened.pending_size = Some(pending);
            opened.last_meta_flush = Instant::now() - age;
            opened
        };
        vfs.open_files.lock().insert(1, handle(15, 123, Duration::from_secs(2)));
        vfs.open_files.lock().insert(2, handle(16, 456, Duration::ZERO));

        VirtualFS::flush_idle_sizes(&vfs.open_files, &vfs.size_writes, &*vfs.metadata);
        assert_eq!(vfs.metadata.get_inode(15).unwrap().unwrap().size, 123);
        assert_eq!(vfs.open_files.lock()[&1].pending_size, None);
        assert_eq!(vfs.metadata.get_inode(16).unwrap().unwrap().size, 0, "written just now: next pass");
        assert_eq!(vfs.open_files.lock()[&2].pending_size, Some(456));
    }

    /// PA-86: the attribute writes change their own columns and leave the
    /// rest — here an ACL and an xattr another writer set — as it is.
    #[test]
    fn attribute_writes_keep_the_other_columns() {
        let (vfs, _temp) = create_test_vfs();
        let mut file = VirtualFS::new_inode(
            14, "kept.txt".to_string(), None, FileKind::File, ROOT_INODE,
            0, 0, 1000, 1000, 0o644, 0, None,
            crate::common::inode::StorageMode::Object,
        );
        file.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        file.xattrs.insert("user.tag".to_string(), b"x".to_vec());
        vfs.metadata.create_linked_inode(Arc::new(file), ROOT_INODE, "kept.txt").unwrap();

        vfs.chmod(14, 0o600).unwrap();
        vfs.chown(14, None, Some(7));
        let when = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        vfs.utimens(14, None, Some(fuser::TimeOrNow::SpecificTime(when)));
        vfs.update_content_metadata(14, Some(9)).unwrap();

        let inode = vfs.metadata.get_inode(14).unwrap().unwrap();
        assert_eq!((inode.mode, inode.owner_uid, inode.owner_gid, inode.size), (0o600, 1000, 7, 9));
        assert!(inode.mtime > when, "the content write moved mtime on");
        assert_eq!(inode.acl.entries["1001"], vec![Permission::Read]);
        assert_eq!(inode.xattrs["user.tag"], b"x");
        assert_eq!(vfs.update_content_metadata(999, Some(1)), Err(libc::ENOENT));
    }

    /// PA-128: a read-only handle opened while the file was inline reads
    /// what another handle wrote after materializing it, not the pattern.
    #[test]
    fn an_inline_handle_reads_the_file_once_it_is_materialized() {
        use std::io::Write;
        let (vfs, _temp) = create_test_vfs();
        let mut inline = VirtualFS::new_inode(
            13, "grown.bin".to_string(), None, FileKind::File, ROOT_INODE,
            0, 0, 1000, 1000, 0o644, 0, None,
            crate::common::inode::StorageMode::Object,
        );
        inline.inline_pattern = Some(0);
        inline.size = 4;
        vfs.metadata.create_linked_inode(Arc::new(inline), ROOT_INODE, "grown.bin").unwrap();
        let reader = vfs.metadata.open(13, libc::O_RDONLY).unwrap();
        let pattern = vfs.resolve_open_inline_pattern(13, &vfs.metadata.get_inode(13).unwrap().unwrap());
        assert_eq!(pattern, Some(0));
        vfs.open_files.lock().insert(1, OpenedFile::new(13, reader, false, pattern));
        assert_eq!(vfs.read_handle(0, 0, 1, 13, 0, 16).unwrap(), vec![0; 4]);

        // A writer opens it (the backend materializes it) and writes.
        let mut writer = vfs.metadata.open(13, libc::O_WRONLY).unwrap();
        writer.write_all(b"real").unwrap();
        drop(writer);

        assert_eq!(vfs.read_handle(0, 0, 1, 13, 0, 16).unwrap(), b"real");
        assert_eq!(vfs.handle_inline_pattern(1, 13), None, "an ordinary handle from here on");
    }

    #[test]
    fn open_resolves_the_pattern_after_the_backend_may_have_materialized() {
        let (vfs, _temp) = create_test_vfs();
        let mut inline = VirtualFS::new_inode(
            12,
            "empty.bin".to_string(),
            None,
            FileKind::File,
            ROOT_INODE,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        inline.inline_pattern = Some(0);
        vfs.metadata.save_inode(Arc::new(inline.clone())).unwrap();

        // Still inline in the store: the handle keeps the pattern.
        assert_eq!(vfs.resolve_open_inline_pattern(12, &inline), Some(0));

        // The backend materialized it during `open` (this is what a write open
        // does). The pre-open inode still says inline, but the handle must not.
        let mut materialized = inline.clone();
        materialized.inline_pattern = None;
        materialized.file_uuid = Some("uuid-materialized".to_string());
        vfs.metadata.save_inode(Arc::new(materialized)).unwrap();
        assert_eq!(vfs.resolve_open_inline_pattern(12, &inline), None);

        // A file that was never inline is answered without reading the store,
        // which is the whole point: no query on the common path.
        let mut solid = inline.clone();
        solid.inline_pattern = None;
        assert_eq!(vfs.resolve_open_inline_pattern(9999, &solid), None);
    }

    // --- SE-19: a request acts on what it authorized, not on what the name
    // points at by then ----------------------------------------------------

    fn put(
        metadata: &crate::storage::routing_metadata_store::RoutingMetadataStore,
        ino: u64,
        name: &str,
        parent: u64,
        kind: FileKind,
        owner: u32,
        mode: u32,
    ) {
        let inode = VirtualFS::new_inode(
            ino,
            name.to_string(),
            None,
            kind,
            parent,
            0,
            0,
            owner,
            owner,
            mode,
            0,
            None,
            crate::common::inode::StorageMode::Object,
        );
        metadata.create_linked_inode(Arc::new(inode), parent, name).unwrap();
    }

    /// `/shared` (ino 20), owned by 1001 and writable by it.
    fn shared_folder(vfs: &VirtualFS) {
        put(&vfs.metadata, 20, "shared", ROOT_INODE, FileKind::Directory, 1001, 0o755);
    }

    /// Run `swap` once the next request has authorized its `what` ("source"
    /// or "target"), before it changes anything.
    fn between_authorization_and_change(
        vfs: &VirtualFS,
        what: &'static str,
        swap: impl Fn() + Send + Sync + 'static,
    ) {
        *vfs.after_authorized_hook.lock() = Some(Arc::new(move |at: &str| {
            if at == what {
                swap();
            }
        }));
    }

    const OWNER: u32 = 1001;
    const STRANGER: u32 = 1002;

    #[test]
    fn unlink_leaves_a_name_that_was_swapped_after_the_check() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "x", 20, FileKind::File, OWNER, 0o644);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "source", move || {
            metadata.rename_entry(20, "x", 20, "y").unwrap();
            put(&metadata, 22, "x", 20, FileKind::File, STRANGER, 0o600);
        });

        let result = vfs.unlink_inner(&Caller::new(OWNER, OWNER), 20, std::ffi::OsStr::new("x"));
        vfs.flush_removals();

        assert_eq!(result, Err(libc::ENOENT), "the name is not what was authorized any more");
        assert_eq!(vfs.metadata.lookup(20, "x").unwrap(), Some(22), "the stranger's file keeps its name");
        assert!(vfs.metadata.get_inode(22).unwrap().is_some());
        assert_eq!(vfs.metadata.lookup(20, "y").unwrap(), Some(21), "the checked file was only moved");
        assert!(vfs.metadata.get_inode(21).unwrap().is_some());
    }

    /// The last name is counted when the name goes, not read before: a
    /// second name added meanwhile keeps the inode.
    #[test]
    fn unlink_keeps_an_inode_that_gained_a_name_after_the_check() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "x", 20, FileKind::File, OWNER, 0o644);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "source", move || {
            metadata.link_child(20, "also", 21).unwrap();
        });

        vfs.unlink_inner(&Caller::new(OWNER, OWNER), 20, std::ffi::OsStr::new("x")).unwrap();
        vfs.flush_removals();

        assert_eq!(vfs.metadata.lookup(20, "x").unwrap(), None);
        assert_eq!(vfs.metadata.lookup(20, "also").unwrap(), Some(21));
        assert!(vfs.metadata.get_inode(21).unwrap().is_some(), "still named, so not removed");
    }

    #[test]
    fn rmdir_refuses_a_folder_that_got_an_entry_after_the_check() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "d", 20, FileKind::Directory, OWNER, 0o755);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "source", move || {
            put(&metadata, 22, "late.txt", 21, FileKind::File, STRANGER, 0o600);
        });

        let result = vfs.rmdir_inner(&Caller::new(OWNER, OWNER), 20, std::ffi::OsStr::new("d"));
        vfs.flush_removals();

        assert_eq!(result, Err(libc::ENOTEMPTY));
        assert_eq!(vfs.metadata.lookup(20, "d").unwrap(), Some(21));
        assert_eq!(vfs.metadata.lookup(21, "late.txt").unwrap(), Some(22), "its name was not cascaded away");
        assert!(vfs.metadata.get_inode(22).unwrap().is_some());
    }

    #[test]
    fn rmdir_leaves_a_name_that_was_swapped_after_the_check() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "d", 20, FileKind::Directory, OWNER, 0o755);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "source", move || {
            metadata.rename_entry(20, "d", 20, "e").unwrap();
            put(&metadata, 22, "d", 20, FileKind::Directory, STRANGER, 0o700);
        });

        let result = vfs.rmdir_inner(&Caller::new(OWNER, OWNER), 20, std::ffi::OsStr::new("d"));
        vfs.flush_removals();

        assert_eq!(result, Err(libc::ENOENT));
        assert_eq!(vfs.metadata.lookup(20, "d").unwrap(), Some(22), "the stranger's folder keeps its name");
        assert_eq!(vfs.metadata.lookup(20, "e").unwrap(), Some(21));
        assert!(vfs.metadata.get_inode(21).unwrap().is_some(), "the checked folder was only moved");
    }

    #[test]
    fn rename_moves_only_the_name_that_was_authorized() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "x", 20, FileKind::File, OWNER, 0o644);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "source", move || {
            metadata.rename_entry(20, "x", 20, "y").unwrap();
            put(&metadata, 22, "x", 20, FileKind::File, STRANGER, 0o600);
        });

        let result = vfs.rename_inner(
            &Caller::new(OWNER, OWNER),
            20,
            std::ffi::OsStr::new("x"),
            20,
            std::ffi::OsStr::new("z"),
            0,
        );

        assert_eq!(result, Err(libc::ENOENT));
        assert_eq!(vfs.metadata.lookup(20, "x").unwrap(), Some(22), "the stranger's file was not moved");
        assert_eq!(vfs.metadata.lookup(20, "z").unwrap(), None);
        assert_eq!(vfs.metadata.lookup(20, "y").unwrap(), Some(21));
    }

    #[test]
    fn rename_replaces_only_the_target_that_was_authorized() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "src", 20, FileKind::File, OWNER, 0o644);
        put(&vfs.metadata, 22, "dst", 20, FileKind::File, OWNER, 0o644);
        let metadata = vfs.metadata.clone();
        between_authorization_and_change(&vfs, "target", move || {
            metadata.rename_entry(20, "dst", 20, "kept").unwrap();
            put(&metadata, 23, "dst", 20, FileKind::File, STRANGER, 0o600);
        });

        let result = vfs.rename_inner(
            &Caller::new(OWNER, OWNER),
            20,
            std::ffi::OsStr::new("src"),
            20,
            std::ffi::OsStr::new("dst"),
            0,
        );
        vfs.flush_removals();

        assert_eq!(result, Err(libc::EEXIST));
        assert_eq!(vfs.metadata.lookup(20, "dst").unwrap(), Some(23), "the stranger's file was not replaced");
        assert!(vfs.metadata.get_inode(23).unwrap().is_some());
        assert_eq!(vfs.metadata.lookup(20, "kept").unwrap(), Some(22));
        assert!(vfs.metadata.get_inode(22).unwrap().is_some(), "the checked target was not removed either");
        assert_eq!(vfs.metadata.lookup(20, "src").unwrap(), Some(21), "nothing moved");
    }

    /// A rename over a folder takes its row too: it used to stay, nameless,
    /// until the next start.
    #[test]
    fn rename_over_an_empty_folder_removes_the_folder() {
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "src", 20, FileKind::Directory, OWNER, 0o755);
        put(&vfs.metadata, 22, "dst", 20, FileKind::Directory, OWNER, 0o755);

        vfs.rename_inner(
            &Caller::new(OWNER, OWNER),
            20,
            std::ffi::OsStr::new("src"),
            20,
            std::ffi::OsStr::new("dst"),
            0,
        )
        .unwrap();
        vfs.flush_removals();

        assert_eq!(vfs.metadata.lookup(20, "dst").unwrap(), Some(21));
        assert_eq!(vfs.metadata.lookup(20, "src").unwrap(), None);
        assert!(vfs.metadata.get_inode(22).unwrap().is_none());
        assert!(vfs.metadata.list_nameless_inodes().unwrap().is_empty());
    }

    // Who last wrote the content (SE-18) ---------------------------------------

    /// `/shared/page.html` (ino 21), owned by 1001 and writable by 1002.
    fn writable_page(vfs: &VirtualFS) {
        shared_folder(vfs);
        put(&vfs.metadata, 21, "page.html", 20, FileKind::File, OWNER, 0o644);
        let mut page = (*vfs.metadata.get_inode(21).unwrap().unwrap()).clone();
        page.acl.entries.insert(STRANGER.to_string(), vec![Permission::Read, Permission::Write]);
        // Empty and inline, like a file `create` made: the first open for
        // writing materializes it.
        page.inline_pattern = Some(0);
        vfs.metadata.save_inode(Arc::new(page)).unwrap();
    }

    fn content_writer(vfs: &VirtualFS) -> Option<u32> {
        vfs.metadata.get_content_writer(21).unwrap()
    }

    /// The reference a stranger wrote resolves to what the stranger can read
    /// too only while the stranger is the last writer; an owner who opens the
    /// file for writing and writes nothing must not take that over.
    #[test]
    fn opening_for_write_without_writing_leaves_the_last_writer() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        let stranger = Caller::new(STRANGER, STRANGER);
        let owner = Caller::new(OWNER, OWNER);
        let fh = vfs.open_inner(&stranger, 21, libc::O_WRONLY).unwrap();
        vfs.write_inner(&stranger, 21, fh, 0, b"<img src=../private/a.txt>").unwrap();
        assert_eq!(content_writer(&vfs), Some(STRANGER));

        for flags in [libc::O_WRONLY, libc::O_RDWR] {
            vfs.open_inner(&owner, 21, flags).unwrap();
            assert_eq!(content_writer(&vfs), Some(STRANGER), "an open that writes nothing, flags {flags}");
        }
    }

    #[test]
    fn a_write_makes_its_caller_the_last_writer() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        let stranger = Caller::new(STRANGER, STRANGER);
        let owner = Caller::new(OWNER, OWNER);
        let fh = vfs.open_inner(&owner, 21, libc::O_RDWR).unwrap();
        assert_eq!(content_writer(&vfs), None, "nothing written yet");
        vfs.write_inner(&owner, 21, fh, 0, b"a").unwrap();
        assert_eq!(content_writer(&vfs), Some(OWNER));

        let other = vfs.open_inner(&stranger, 21, libc::O_RDWR).unwrap();
        assert_eq!(content_writer(&vfs), Some(OWNER));
        vfs.write_inner(&stranger, 21, other, 1, b"b").unwrap();
        assert_eq!(content_writer(&vfs), Some(STRANGER));
    }

    /// A handle that stays open across another user's open and write still
    /// leaves its user the last writer when it writes after them.
    #[test]
    fn a_handle_kept_open_records_its_user_when_it_writes_last() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        let stranger = Caller::new(STRANGER, STRANGER);
        let owner = Caller::new(OWNER, OWNER);
        let kept = vfs.open_inner(&stranger, 21, libc::O_RDWR).unwrap();
        let theirs = vfs.open_inner(&owner, 21, libc::O_RDWR).unwrap();
        vfs.write_inner(&owner, 21, theirs, 0, b"owner").unwrap();
        assert_eq!(content_writer(&vfs), Some(OWNER));

        vfs.write_inner(&stranger, 21, kept, 0, b"<img src=../private/a.txt>").unwrap();
        assert_eq!(content_writer(&vfs), Some(STRANGER));
    }

    #[test]
    fn a_truncating_open_and_a_fallocate_are_writes() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        let stranger = Caller::new(STRANGER, STRANGER);
        let owner = Caller::new(OWNER, OWNER);
        vfs.open_inner(&stranger, 21, libc::O_WRONLY | libc::O_TRUNC).unwrap();
        assert_eq!(content_writer(&vfs), Some(STRANGER), "emptying the file is a change of its content");

        let fh = vfs.open_inner(&owner, 21, libc::O_RDWR).unwrap();
        assert_eq!(content_writer(&vfs), Some(STRANGER));
        vfs.fallocate_inner(&owner, 21, fh, 0, 16, 0).unwrap();
        assert_eq!(content_writer(&vfs), Some(OWNER));
    }
}

#[cfg(test)]
mod new_name_tests {
    use super::*;

    #[test]
    fn a_new_name_is_held_to_the_trees_rule() {
        for ok in ["report.pdf", "写真 2026", ".hidden", "a b", "..x", &"x".repeat(255)] {
            assert_eq!(refuse_new_name(ok), None, "{ok}");
        }
        for bad in ["a\\b", "..\\..\\x.bat", "line\nbreak", "esc\u{1b}[2J", "tab\there", "", "  ", &"x".repeat(256)] {
            assert_eq!(refuse_new_name(bad), Some(libc::EINVAL), "{bad:?}");
        }
    }

    /// Each entry of the VFS that gives something a name asks. The handlers
    /// take a `fuser` reply that a test cannot make, so the source is read:
    /// the check is in the body of each.
    #[test]
    fn every_entry_that_names_something_asks_first() {
        let sources = [
            ("create", include_str!("file.rs")),
            ("mknod", include_str!("file.rs")),
            ("rename", include_str!("file.rs")),
            ("mkdir", include_str!("dir.rs")),
            ("symlink", include_str!("link.rs")),
            ("link", include_str!("link.rs")),
        ];
        for (name, source) in sources {
            let start = source.find(&format!("pub fn {name}(")).unwrap_or_else(|| panic!("{name}"));
            let rest = &source[start + 1..];
            let end = rest.find("\n    pub fn ").unwrap_or(rest.len());
            assert!(rest[..end].contains("refuse_new_name("), "{name} does not check the name it is given");
        }
    }

    /// A folder made through FUSE is held to the path limit as the Web's is
    /// (SD-12); the check reads the parent's path from the store.
    #[test]
    fn mkdir_asks_the_path_limit() {
        let source = include_str!("dir.rs");
        let start = source.find("pub fn mkdir(").unwrap();
        let body = &source[start..start + source[start..].find("\n    pub fn ").unwrap_or(source.len() - start)];
        assert!(body.contains("ensure_path_fits("));
    }
}

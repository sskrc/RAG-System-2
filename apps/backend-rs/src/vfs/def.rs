use std::{
    collections::HashMap,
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
use crate::common::inode::{FileKind, Inode};
use crate::storage::tree::TreeStore;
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

pub struct DirEntrySnapshot {
    pub name: String,
    pub ino: u64,
    pub kind: FileKind,
}

/// Who sent a FUSE request: the `uid` and `gid` copied out of fuser's
/// `Request`, which borrows the receive buffer and so cannot go to the
/// thread that handles the request (fuse-concurrent-dispatch-2026-10-06.md).
#[derive(Clone, Copy, Debug)]
pub struct Caller {
    uid: u32,
    gid: u32,
}

/// The uid a root request from another process is judged as. It is the
/// kernel's "no mapping" id (-2): no inode is owned by it, no ACL names it,
/// and no admin source (session grant, NSS group, no-auth operator) resolves
/// to it, so it is an ordinary account with nothing. Audit rows carry this
/// number for such a request, not 0.
pub const FOREIGN_ROOT_UID: u32 = u32::MAX - 1;

impl Caller {
    pub fn new(uid: u32, gid: u32) -> Self {
        Self { uid, gid }
    }

    /// The caller of a request from `pid`, as the checks are to judge it.
    /// uid 0 is the administrator everywhere in the app, and the policy lets
    /// it through without the owner and ACL checks; over the mount that pass
    /// is for the backend itself (`own_pid`), not for any process that runs
    /// as root: smbd goes back to root to retry what the FUSE refused a user,
    /// and the host's own root can open the mount. They are judged as an
    /// ordinary account ([`FOREIGN_ROOT_UID`]) and take the same refusals
    /// (security-leftovers-remaining-2026-10-31.md 45a).
    ///
    /// The kernel sends the id of the calling thread, not of its process: a
    /// request from any thread but the main one did not match
    /// `std::process::id()`, and the backend's own reads of the mount (the
    /// FUSE benchmark) were judged as another process's root
    /// (fuse-terminal-audit-2026-12-15.md F7). `is_own_thread` says whether
    /// `pid` is one of this process's threads; it is asked only for uid 0.
    pub fn of_request(uid: u32, gid: u32, pid: u32, is_own_thread: impl FnOnce(u32) -> bool) -> Self {
        if uid == 0 && !is_own_thread(pid) {
            return Self::new(FOREIGN_ROOT_UID, gid);
        }
        Self::new(uid, gid)
    }

    /// Whether this is a root request from another process, judged as an
    /// ordinary account ([`Self::of_request`]).
    pub fn is_foreign_root(&self) -> bool {
        self.uid == FOREIGN_ROOT_UID
    }

    /// The one thing such a request is let do: look at the mount's root
    /// folder and search it (what smbd does as root when it connects a
    /// share, before it becomes the user). It sees what every account sees
    /// there, no more: its own attributes, not what is in it.
    pub fn may_stat_mount_root(&self, ino: u64) -> bool {
        self.is_foreign_root() && ino == crate::common::metadata::ROOT_INODE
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
        Self::of_request(req.uid(), req.gid(), req.pid(), is_own_thread)
    }
}

/// Whether `tid` (a thread id, as the kernel sends it in a request) is one of
/// this process's threads: its own entry under `/proc/self/task`. 0 (a
/// request the kernel sends on no process's behalf) is none.
pub fn is_own_thread(tid: u32) -> bool {
    tid != 0 && (tid == std::process::id() || std::path::Path::new(&format!("/proc/self/task/{tid}")).exists())
}

/// A name from a request, as the store keeps names: UTF-8 (`EILSEQ`
/// otherwise), and no longer than a name may be (`ENAMETOOLONG`, which tools
/// tell from other refusals; the store's own check answers EINVAL, F10).
pub fn name_of(name: &std::ffi::OsStr) -> Result<&str, libc::c_int> {
    if name.len() > crate::common::names::MAX_COMPONENT_BYTES {
        return Err(libc::ENAMETOOLONG);
    }
    name.to_str().ok_or(libc::EILSEQ)
}

/// The block size the mount reports (`st_blksize`): what stdio, Python and
/// `cp` size their reads and writes by. A write request carries up to 1 MiB
/// (FUSE 7.28's max pages); 512 made stdio write 512 bytes a request, each
/// one a trip through the request threads (fuse-terminal-audit-2026-12-15.md F1).
pub const REPORTED_BLOCK_SIZE: u32 = 128 * 1024;

/// An open file's backend handle. Reads and writes lock it, not the
/// `open_files` table: requests run on several threads, and a read or write
/// waiting on the disk must not stop every other handle.
pub type SharedBackendFile = Arc<Mutex<Box<dyn crate::storage::file::BackendFile>>>;

pub struct OpenedFile {
    pub ino: u64,
    pub file: SharedBackendFile,
    /// Opened with write access: a size change by path (`setattr`) on the
    /// inode is left for this handle's close to announce.
    pub writable: bool,
    /// The content was written through it (a write, a preallocation, the
    /// truncation of the open, a size change while it was open): its close
    /// announces the change.
    pub wrote: bool,
    /// Its writes marked the file as being written (`note_first_write`).
    pub marked: bool,
    /// Size reached by writes that have not been persisted to the inode row
    /// yet (see `WRITE_METADATA_FLUSH_INTERVAL`).
    pub pending_size: Option<u64>,
    pub last_meta_flush: Instant,
    /// A read is audited once per handle, not once per chunk.
    pub audited: bool,
}

impl OpenedFile {
    pub fn new(ino: u64, file: Box<dyn crate::storage::file::BackendFile>, writable: bool) -> Self {
        Self {
            ino,
            file: Arc::new(Mutex::new(file)),
            writable,
            wrote: false,
            pending_size: None,
            last_meta_flush: Instant::now(),
            marked: false,
            audited: false,
        }
    }
}

pub struct OpenedDir {
    /// The folder's parent, for `..`.
    pub parent: u64,
    pub entries: Arc<Vec<DirEntrySnapshot>>,
}

pub struct VirtualFS {
    pub metadata: Arc<TreeStore>,
    /// Where the content of each inode is: the native store, or a mount's
    /// source.
    pub sources: Arc<crate::storage::sources::Sources>,
    /// The one way the tree changes, shared with the API: what the host
    /// changed in a mount's folder comes in through it.
    pub files: Arc<crate::fsops::FileOps>,
    pub open_files: Arc<Mutex<HashMap<u64, OpenedFile>>>, // Key: fh
    /// Held around every write of a handle's pending size to the inode row
    /// (here, at release, and by the idle-size thread), so an older size is
    /// never written after a newer one (PA-129).
    pub(super) size_writes: Arc<Mutex<()>>,
    /// Held around a change of a file's being-written mark and the look at
    /// the handles that decides it (`note_first_write`, `release`), so a
    /// handle's mark is never taken away after it was made.
    pub(super) writing_marks: Mutex<()>,
    pub open_dirs: Mutex<HashMap<u64, OpenedDir>>,   // Key: fh
    next_fh: AtomicU64,
    // Shared with the API server, which populates it from OIDC session claims.
    // Reading it live keeps FUSE/SMB admin bypass identical to the Web API.
    pub admins: Arc<crate::common::admin::AdminResolver>,
    /// Shared with the config API so a change applies without a remount.
    audit_level: Arc<AuditLevelHandle>,
}

impl VirtualFS {
    pub fn new(
        files: Arc<crate::fsops::FileOps>,
        admins: Arc<crate::common::admin::AdminResolver>,
        audit_level: Arc<AuditLevelHandle>,
    ) -> Self {
        let sources = files.sources().clone();
        let metadata = sources.tree().clone();

        Self::settle_interrupted_writes(&files);
        let open_files = Arc::new(Mutex::new(HashMap::new()));
        let size_writes = Arc::new(Mutex::new(()));
        {
            let open_files = Arc::downgrade(&open_files);
            let size_writes = size_writes.clone();
            let files = files.clone();
            std::thread::Builder::new()
                .name("fuse-idle-sizes".into())
                .spawn(move || {
                    // Ends with the filesystem (the last strong reference).
                    while let Some(open_files) = {
                        std::thread::sleep(IDLE_SIZE_CHECK_INTERVAL);
                        open_files.upgrade()
                    } {
                        Self::flush_idle_sizes(&open_files, &size_writes, &files);
                    }
                })
                .expect("failed to spawn the FUSE idle-size thread");
        }

        Self {
            metadata,
            sources,
            files,
            open_files,
            size_writes,
            writing_marks: Mutex::new(()),
            open_dirs: Mutex::new(HashMap::new()),
            next_fh: AtomicU64::new(1),
            admins,
            audit_level,
        }
    }

    /// Whether `ino` is in a remote mount (a Drive), whose service answers
    /// for it. Nothing is read while no such mount is attached.
    pub(super) fn is_in_remote(&self, ino: u64) -> bool {
        self.sources.has_remote()
            && matches!(self.metadata.get_inode(ino), Ok(Some(inode)) if self.sources.is_remote(inode.mount_id))
    }

    /// Whether opening the folder `ino` to list it waits for a remote mount.
    pub(super) fn listing_asks_remote(&self, ino: u64) -> bool {
        self.sources.has_remote()
            && matches!(self.metadata.get_inode(ino), Ok(Some(folder)) if self.files.listing_asks_remote(&folder))
    }

    /// Whether looking `name` up in the folder `parent` waits for a remote
    /// mount: only for a name the tree does not know.
    pub(super) fn lookup_asks_remote(&self, parent: u64, name: &std::ffi::OsStr) -> bool {
        self.listing_asks_remote(parent)
            && name.to_str().is_some_and(|name| matches!(self.metadata.lookup(parent, name), Ok(None)))
    }

    /// Who a request is for and where it came in, for FileOps: the local
    /// account the kernel names, over the mount.
    pub(crate) fn ctx(req: &Caller) -> crate::fsops::OpCtx {
        crate::fsops::OpCtx::new(crate::fsops::Actor::Local { uid: req.uid(), gid: req.gid() }, crate::fsops::Source::Mount)
    }

    /// Audit a read-side operation (lookup / open for read / read / access).
    /// Recorded only at audit level `all`: these fire once per syscall.
    pub fn log_read_action(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        if self.audit_level.get().logs_reads() {
            self.enqueue_audit(uid, gid, action, path, status);
        }
    }

    fn enqueue_audit(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        let entry = AuditEntry::by(uid, "mount", action, path).gid(gid).status(status);
        // Queued for the store's audit thread: a FUSE callback never
        // performs a synchronous `INSERT`.
        let _ = self.files.system().log_audit(entry);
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
        files: &crate::fsops::FileOps,
    ) {
        let _serial = size_writes.lock();
        let due: Vec<(u64, u64, u64)> = open_files
            .lock()
            .iter()
            .filter(|(_, opened)| opened.last_meta_flush.elapsed() >= WRITE_METADATA_FLUSH_INTERVAL)
            .filter_map(|(fh, opened)| opened.pending_size.map(|size| (*fh, opened.ino, size)))
            .collect();
        for (fh, ino, size) in due {
            if files.content_size(ino, Some(size)).is_err() {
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
        self.files.content_size(ino, Some(size)).map_err(|error| error.errno())?;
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

    /// A handle's first write to `ino`: the file is marked as being written
    /// until its last writing handle closes ([`TreeStore::mark_writing`]).
    pub(super) fn note_first_write(&self, ino: u64) {
        let _marks = self.writing_marks.lock();
        if let Err(error) = self.metadata.mark_writing(ino) {
            tracing::warn!(ino, %error, "could not mark the file as being written");
        }
    }

    /// A handle on `ino` that wrote closed, its size on the row: the mark goes
    /// once no other handle has written the file.
    pub(super) fn note_writes_done(&self, ino: u64) {
        let _marks = self.writing_marks.lock();
        if self.open_files.lock().values().any(|opened| opened.ino == ino && opened.marked) {
            return;
        }
        if let Err(error) = self.metadata.unmark_writing(ino) {
            tracing::warn!(ino, %error, "could not take the file's being-written mark away");
        }
    }

    /// At the start, before the mount: the files the last run was writing
    /// when it stopped ([`TreeStore::mark_writing`]) get the size their
    /// content has. The row had the size of up to a second before, and the
    /// kernel believes the row, so the end of the file could not be read
    /// (fuse-terminal-audit-2026-12-15.md F12). Only the native store's: a
    /// mount's source is compared when its folder is listed. The news of the
    /// change goes out before the workers listen (they start after the
    /// mount); what was made of the file is made again by the passes that
    /// find what the events missed (the RAG index's size and mtime, the
    /// photo catch-up at the start).
    fn settle_interrupted_writes(files: &crate::fsops::FileOps) {
        let metadata = files.sources().tree();
        let marked = match metadata.marked_writing() {
            Ok(marked) => marked,
            Err(error) => {
                tracing::warn!(%error, "the files being written when the backend stopped could not be read");
                return;
            }
        };
        for ino in marked {
            if let Ok(Some(inode)) = metadata.get_inode(ino) {
                let on_disk = (inode.kind == FileKind::File && inode.mount_id == crate::common::inode::NATIVE_MOUNT)
                    .then(|| files.read(&inode).ok())
                    .flatten()
                    .and_then(|content| std::fs::metadata(content.path()).ok())
                    .map(|meta| meta.len());
                if let Some(size) = on_disk.filter(|size| *size != inode.size) {
                    tracing::warn!(ino, row = inode.size, content = size, "a write was cut off when the backend stopped; the size is the content's");
                    let writer = metadata.get_content_writer(ino).ok().flatten().unwrap_or(inode.owner_uid);
                    let ctx = crate::fsops::OpCtx::new(
                        crate::fsops::Actor::Local { uid: writer, gid: writer },
                        crate::fsops::Source::Mount,
                    );
                    match files.content_size(ino, Some(size)) {
                        Ok(()) => files.finished_writing(&ctx, ino),
                        Err(error) => tracing::warn!(ino, %error, "the size of a cut-off write could not be set"),
                    }
                }
            }
            if let Err(error) = metadata.unmark_writing(ino) {
                tracing::warn!(ino, %error, "could not take the file's being-written mark away");
            }
        }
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

    /// Whether `ino` lost its last name and is waiting to be removed
    /// (`fsops::lifecycle`).
    pub fn is_being_removed(&self, ino: u64) -> bool {
        self.files.lifecycle().is_being_removed(ino)
    }

    /// Put a new handle in the table and return its number, unless `ino`
    /// lost its last name meanwhile (ENOENT). The handle is counted where the
    /// removal is decided (`InodeLifecycle::opened`), so the removal thread
    /// never deletes a blob a handle was just opened on, whichever entrance
    /// took the last name.
    pub(crate) fn register_handle(&self, opened: OpenedFile) -> Result<u64, i32> {
        let ino = opened.ino;
        self.files.lifecycle().opened(ino)?;
        let fh = self.next_handle();
        self.open_files.lock().insert(fh, opened);
        // A removal that finished before the count left no mark, only a
        // missing row. One cannot start any more: an inode with a handle
        // goes at its last close instead.
        match self.metadata.get_inode(ino) {
            Ok(Some(_)) => Ok(fh),
            gone => {
                self.open_files.lock().remove(&fh);
                self.files.lifecycle().closed(ino);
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
        self.files.lifecycle().settle();
    }

    /// Whether some handle on `ino` is open for writing (its `release` will
    /// emit `FileModified`).
    /// Whether the open handle `fh` was opened for writing.
    pub(crate) fn handle_is_writable(&self, fh: u64) -> bool {
        self.open_files.lock().get(&fh).is_some_and(|opened| opened.writable)
    }

    /// Mark the handles open for writing on `ino` as having written it (a
    /// size change by path while they are open is theirs to announce at
    /// close). Returns whether there was one.
    pub fn mark_writing_handles(&self, ino: u64) -> bool {
        let mut any = false;
        for opened in self.open_files.lock().values_mut().filter(|opened| opened.ino == ino && opened.writable) {
            opened.wrote = true;
            any = true;
        }
        any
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
    pub fn file_attr_with_pending(&self, req: &Caller, ino: u64, inode: &Inode, pending: Option<u64>) -> FileAttr {
        let mut attr = self.file_attr(req, ino, inode);
        if let Some(size) = pending.filter(|size| *size > attr.size) {
            attr.size = size;
            attr.blocks = size.div_ceil(512);
        }
        attr
    }

    /// `inode`'s attributes as `req` is told them. The mode is the one stored
    /// for the owner; anyone else sees the owner's bits and, as group and
    /// other, what it may do itself ([`Self::rights`]): `ls -l`, `test -w`
    /// and smbd (which judges a share's users by the mode it reads as them)
    /// say what the checks here do. Nothing caches it across users: the
    /// attribute TTL is 0 unless one user has the mount (`kernel::ttl_for`).
    ///
    /// The kernel of a mount without `default_permissions` reads the mode for
    /// one thing: it runs a file only if some x bit is set. Who may run it is
    /// decided by `open` (the exec open asks for Execute). It used to be 0777
    /// for everyone, which hid `chmod` and let anyone who read a script run it
    /// (fuse-terminal-audit-2026-12-15.md F3).
    pub fn file_attr(&self, req: &Caller, ino: u64, inode: &Inode) -> FileAttr {
        let perm = if req.uid() == inode.owner_uid {
            inode.mode & 0o7777
        } else {
            let mine = self.rights(req, inode);
            (inode.mode & 0o7700) | (mine << 3) | mine
        };
        // A symbolic link's size is the length of the path it holds (`ls -l`,
        // and `readlink` sizes its buffer by it); the store keeps 0 (F10).
        let size = match &inode.symlink_target {
            Some(target) if inode.kind == FileKind::Symlink => target.len() as u64,
            _ => inode.size,
        };
        FileAttr {
            ino,
            size,
            blocks: size.div_ceil(512),
            atime: inode.atime,
            mtime: inode.mtime,
            ctime: inode.ctime,
            crtime: inode.crtime,
            kind: crate::vfs::kernel::file_kind_to_file_type(inode.kind.clone()),
            perm: perm as u16,
            nlink: inode.nlink,
            uid: inode.owner_uid,
            gid: inode.owner_gid,
            rdev: 0,
            flags: 0,
            blksize: REPORTED_BLOCK_SIZE,
        }
    }

    pub fn new_inode(
        id: u64,
        name: String,
        kind: FileKind,
        parent_id: u64,
        size: u64,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32, // Raw mode from FUSE (includes bits like 0o755)
        umask: u32,
        inherit_acl_from_parent: Option<&crate::common::inode::Acl>,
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
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink,
            xattrs: HashMap::new(),
            symlink_target: None,
        }
    }

    pub fn is_admin_uid(&self, uid: u32) -> bool {
        self.admins.is_admin(uid)
    }

    /// Whether `uid` sees `inode`: directly, or, for a folder, because it
    /// sees something below it ([`crate::fsops::Policy::may_see`]). The mount
    /// is `allow_other` without `default_permissions`, so the kernel lets any
    /// local account in and these checks are all there is; an ACL's `*`
    /// speaks for the app's users only (`common::acl`, SR-61).
    pub fn is_visible(&self, inode: &Inode, uid: u32, _gid: u32) -> bool {
        self.files.policy().may_see(inode, uid)
    }

    /// For an inode [`Self::is_visible`] passed: whether `uid` sees it only
    /// through something below it ([`crate::fsops::Policy::sees_only_through_descendants`]).
    pub fn sees_only_through_descendants(&self, inode: &Inode, uid: u32) -> bool {
        self.files.policy().sees_only_through_descendants(inode, uid)
    }

    /// [`crate::fsops::Policy::may_change_acl`].
    pub fn can_change_acl(&self, inode: &Inode, uid: u32) -> bool {
        self.files.policy().may_change_acl(inode, uid)
    }

    /// Whether `uid` may take `target`'s name out of `parent`: unlink, rmdir,
    /// both ends of a rename and the name a rename replaces
    /// ([`crate::fsops::Policy::authorize_unlink`]: `target` is visible, the
    /// kernel's dentry cache being shared between users; `parent` grants
    /// Write and search; a sticky `parent` (1777) lets only its owner,
    /// `target`'s owner or an admin, PA-67).
    pub fn authorize_unlink(&self, uid: u32, _gid: u32, parent: &Inode, target: &Inode) -> Result<(), libc::c_int> {
        self.files.policy().authorize_unlink(parent, target, uid, false).map_err(|refused| refused.errno())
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
        if !(owns || (self.check_acl(source, uid, Permission::Read) && self.check_acl(source, uid, Permission::Write))) {
            return Err(libc::EPERM);
        }
        Ok(())
    }

    /// What `req` may do with `inode`, which it sees, as the bits of
    /// `access(2)`: 4 read (list a folder), 2 write, 1 run a file / search a
    /// folder. The one reading of the rules that `access`, `lookup`,
    /// `opendir`, `open` and the reported mode ([`Self::file_attr`]) share.
    ///
    /// A file grants what its owner's mode bits or the ACL grant
    /// ([`crate::fsops::Policy::grants`]). A folder is listed and searched by
    /// whoever sees it, also through what is below it (ghost traversal), and
    /// by its owner as the owner's mode bits say: the owner always sees it,
    /// and `chmod u-x` kept `cd` out but let `ls` and paths through
    /// (fuse-terminal-audit-2026-12-15.md F4). The mount's root is looked at
    /// and searched by a root request from another process
    /// ([`Caller::may_stat_mount_root`]).
    pub fn rights(&self, req: &Caller, inode: &Inode) -> u32 {
        use crate::common::inode::Permission;
        if req.may_stat_mount_root(inode.id) {
            return 0o5;
        }
        let uid = req.uid();
        let bit = |permission: Permission, value: u32| if self.check_acl(inode, uid, permission) { value } else { 0 };
        let write = bit(Permission::Write, 0o2);
        if inode.kind == FileKind::Directory && uid != inode.owner_uid {
            return 0o5 | write;
        }
        bit(Permission::Read, 0o4) | write | bit(Permission::Execute, 0o1)
    }

    /// Whether `req` may look names up in `dir` (`lookup`), [`Self::rights`]'
    /// search: `Err(ENOENT)` for a folder it does not see, `Err(EACCES)` for
    /// its owner without the x bit. Search granted without Read (an ACL's
    /// Execute alone) lets names through too, as POSIX's `--x` does.
    pub fn searches(&self, req: &Caller, dir: &Inode) -> Result<(), libc::c_int> {
        use crate::common::inode::Permission;
        if req.may_stat_mount_root(dir.id) || self.check_acl(dir, req.uid(), Permission::Execute) {
            return Ok(());
        }
        if req.uid() == dir.owner_uid {
            return Err(libc::EACCES);
        }
        if self.is_visible(dir, req.uid(), req.gid()) {
            Ok(())
        } else {
            Err(libc::ENOENT)
        }
    }

    /// [`crate::fsops::Policy::grants`].
    pub fn check_acl(&self, inode: &Inode, uid: u32, required: crate::common::inode::Permission) -> bool {
        self.files.policy().grants(inode, uid, required)
    }

}

#[cfg(test)]
pub(super) mod tests {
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
    pub(crate) struct TempRoot(std::path::PathBuf);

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
    pub(crate) fn create_test_vfs() -> (VirtualFS, TempRoot) {
        // The returned TempRoot is what deletes this again; a test that drops
        // it early loses the database underneath the VirtualFS.
        let temp_root = TempRoot::new("test_fs_");
        let storage_path = temp_root.path().join("storage_data");
        let db_path = temp_root.path().join("metadata.db");

        // Ensure the storage directory exists
        fs::create_dir_all(&storage_path).expect("Failed to create storage_data dir");

        let db = Arc::new(crate::stores::db::Database::open(&db_path, &crate::stores::db::METADATA).expect("Failed to open database"));
        let metadata = Arc::new(crate::storage::tree::TreeStore::new(db.clone()).expect("Failed to create sqlite store"));
        let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
            path: storage_path.to_string_lossy().to_string(),
            group: "default".to_string(),
        }]);
        let native = Arc::new(crate::storage::native::Native::new(metadata, storage));

        let (event_tx, _) = tokio::sync::broadcast::channel(1);

        let admins = Arc::new(crate::common::admin::AdminResolver::from_env());
        let files = Arc::new(crate::fsops::FileOps::new(
            Arc::new(crate::storage::sources::Sources::new(native)),
            Arc::new(crate::stores::system_store::SystemStore::new(db.clone()).unwrap()),
            event_tx.clone(),
            admins.clone(),
            Arc::new(AuditLevelHandle::new(AuditLevel::Off)),
        ));
        let vfs = VirtualFS::new(
            files,
            admins,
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
            file_uuid: "uuid-1".to_string(),
            size: 0,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: std::time::SystemTime::now(),
            mtime: std::time::SystemTime::now(),
            ctime: std::time::SystemTime::now(),
            crtime: std::time::SystemTime::now(),
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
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

        assert!(vfs.files.policy().may_change_xattrs(&inode, 1001));
        assert!(vfs.files.policy().may_change_xattrs(&inode, 1003));
        assert!(!vfs.files.policy().may_change_xattrs(&inode, 1002));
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
                kind,
                parent,
                0,
                1001,
                1001,
                0o700,
                0,
                None,
            );
            inode.acl.entries = acl;
            inode.xattrs.insert("user.note".to_string(), b"private".to_vec());
            vfs.metadata.create_linked_inode(Arc::new(inode), parent, name).unwrap();
        };
        entry(20, ROOT_INODE, "private", crate::common::inode::FileKind::Directory, HashMap::new());
        let shared = HashMap::from([("1002".to_string(), vec![Permission::Read])]);
        entry(21, 20, "shared.txt", crate::common::inode::FileKind::File, shared);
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

    /// PA-69, AR-12: a file the mount has open stays (nameless) until its
    /// last handle closes, whichever entrance took its last name: here the
    /// Web's delete (FileOps). One nobody holds goes at once
    /// (architecture-review-lifecycle-2026-10-17.md).
    #[tokio::test]
    async fn a_file_deleted_anywhere_outlives_the_mounts_open_handle() {
        let (vfs, _root) = create_test_vfs();
        for (ino, name) in [(10, "open.txt"), (11, "closed.txt")] {
            let inode = VirtualFS::new_inode(ino, name.to_string(), FileKind::File, ROOT_INODE, 0, 1000, 1000, 0o644, 0, None);
            vfs.metadata.create_linked_inode(Arc::new(inode), ROOT_INODE, name).unwrap();
        }
        let fh = vfs.register_handle(OpenedFile::new(10, Box::new(crate::storage::file::NullFile), true)).unwrap();
        let web = crate::fsops::OpCtx::user(0, crate::fsops::Source::Web);
        for ino in [10, 11] {
            let inode = vfs.metadata.get_inode(ino).unwrap().unwrap();
            vfs.files.delete(&web, &inode).await.unwrap();
        }
        assert!(!vfs.is_being_removed(10), "held open: not queued");
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(10).unwrap().is_some(), "held open");
        assert!(vfs.metadata.get_inode(11).unwrap().is_none(), "nobody held it");

        // `release`: the handle leaves the table, and the last one removes it.
        vfs.open_files.lock().remove(&fh);
        assert!(vfs.files.lifecycle().closed(10), "nameless");
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(10).unwrap().is_none(), "gone with the last handle");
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
            FileKind::File,
            ROOT_INODE,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
        );
        vfs.metadata.create_linked_inode(Arc::new(inode), ROOT_INODE, "gone.txt").unwrap();
        let handle = || OpenedFile::new(12, Box::new(crate::storage::file::NullFile), false);

        let fh = vfs.register_handle(handle()).expect("named and present");
        vfs.open_files.lock().remove(&fh);
        vfs.files.lifecycle().closed(12);

        vfs.metadata.unlink_child(ROOT_INODE, "gone.txt").unwrap();
        vfs.files.lifecycle().last_name_gone(12);
        assert_eq!(vfs.register_handle(handle()), Err(libc::ENOENT), "queued, or done");
        vfs.flush_removals();
        assert!(vfs.metadata.get_inode(12).unwrap().is_none());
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
    impl crate::storage::file::BackendFile for CountingFile {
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
            OpenedFile::new(10, Box::new(CountingFile(syncs.clone(), closes.clone())), false),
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
            crate::common::inode::FileKind::File,
            1,
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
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
                ino,
                name.to_string(),
                kind,
                parent,
                0,
                1001,
                1001,
                0o700,
                0,
                None,
            );
            inode.acl.entries = acl;
            vfs.metadata.create_linked_inode(Arc::new(inode), parent, name).unwrap();
        };
        make(30, ROOT_INODE, "private", crate::common::inode::FileKind::Directory, HashMap::new());
        let everyone = HashMap::from([("*".to_string(), vec![Permission::Read])]);
        make(31, 30, "public.txt", crate::common::inode::FileKind::File, everyone);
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
            crate::common::inode::FileKind::File,
            1,
            // parent
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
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

        let db = Arc::new(crate::stores::db::Database::open(&metadata_path, &crate::stores::db::METADATA).expect("Failed to open database"));
        let store = Arc::new(crate::storage::tree::TreeStore::new(db.clone()).expect("Failed to create sqlite store"));

        // Root (1) -> A (2) -> B (3) -> C (4); user 1001 only has read access to C.
        let mut acl_c = Acl::default();
        acl_c
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);
        let mut c = VirtualFS::new_inode(
            4,
            "C".to_string(),
            crate::common::inode::FileKind::File,
            3,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
        );
        c.acl = acl_c;
        let b = VirtualFS::new_inode(
            3,
            "B".to_string(),
            crate::common::inode::FileKind::Directory,
            2,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
        );
        let a = VirtualFS::new_inode(
            2,
            "A".to_string(),
            crate::common::inode::FileKind::Directory,
            1,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
        );
        store.save_inode(Arc::new(a)).unwrap();
        store.link_child(1, "A", 2).unwrap();
        store.save_inode(Arc::new(b)).unwrap();
        store.link_child(2, "B", 3).unwrap();
        store.save_inode(Arc::new(c)).unwrap();
        store.link_child(3, "C", 4).unwrap();

        // Each write brought B, A and the root along.
        assert!(store.is_visible_via_descendants(3, 1001).unwrap(), "B missing 1001");
        assert!(store.is_visible_via_descendants(2, 1001).unwrap(), "A missing 1001");
        assert!(store.is_visible_via_descendants(1, 1001).unwrap());

        // Revocation: clearing C's ACL retracts the visibility all the way up.
        let mut c_revoked = (*store.get_inode(4).unwrap().unwrap()).clone();
        c_revoked.acl = Acl::default();
        store.save_inode(Arc::new(c_revoked)).unwrap();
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
            crate::common::inode::FileKind::File,
            3,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
        );
        c2.acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);
        store.save_inode(Arc::new(c2)).unwrap();
        store.link_child(3, "C2", 5).unwrap();
        store.unlink_child(3, "C2").unwrap();
        store.remove_inode(5).unwrap();
        assert!(store.is_visible_via_descendants(3, 1001).unwrap());

        // Setup VFS for check methods
        let (event_tx, _) = tokio::sync::broadcast::channel(1);
        let native = Arc::new(crate::storage::native::Native::new(
            store.clone(),
            Storage::new_with_pools(vec![crate::common::config::StoragePool {
                path: storage_path.to_string_lossy().to_string(),
                group: "default".to_string(),
            }]),
        ));
        let admins = Arc::new(crate::common::admin::AdminResolver::from_env());
        let files = Arc::new(crate::fsops::FileOps::new(
            Arc::new(crate::storage::sources::Sources::new(native)),
            Arc::new(crate::stores::system_store::SystemStore::new(db.clone()).unwrap()),
            event_tx.clone(),
            admins.clone(),
            Arc::new(AuditLevelHandle::new(AuditLevel::Off)),
        ));
        let vfs = VirtualFS::new(
            files,
            admins,
            Arc::new(AuditLevelHandle::new(AuditLevel::Off)),
        );

        let a_ref = store.get_inode(2).unwrap().unwrap();
        // 1001 can see A only through its descendants (ghost traversal).
        assert!(vfs.is_visible(&a_ref, 1001, 1001));
        assert!(!vfs.is_visible(&a_ref, 1002, 1002));
        // ...but cannot write to it.
        assert!(!vfs.check_acl(&a_ref, 1001, Permission::Write));
    }

    /// PA-129: a handle that wrote and went quiet has its size written by
    /// the idle-size pass; one that wrote just now, and one with nothing
    /// pending, are left alone.
    #[test]
    fn a_quiet_writer_s_size_reaches_the_row() {
        let (vfs, _temp) = create_test_vfs();
        for (ino, name) in [(15, "quiet.bin"), (16, "busy.bin")] {
            let file = VirtualFS::new_inode(
                ino,
                name.to_string(),
                FileKind::File,
                ROOT_INODE,
                0,
                1000,
                1000,
                0o644,
                0,
                None,
            );
            vfs.metadata.create_linked_inode(Arc::new(file), ROOT_INODE, name).unwrap();
        }
        let handle = |ino: u64, pending: u64, age: Duration| {
            let mut opened = OpenedFile::new(ino, Box::new(crate::storage::file::NullFile), true);
            opened.pending_size = Some(pending);
            opened.last_meta_flush = Instant::now() - age;
            opened
        };
        vfs.open_files.lock().insert(1, handle(15, 123, Duration::from_secs(2)));
        vfs.open_files.lock().insert(2, handle(16, 456, Duration::ZERO));

        VirtualFS::flush_idle_sizes(&vfs.open_files, &vfs.size_writes, &vfs.files);
        assert_eq!(vfs.metadata.get_inode(15).unwrap().unwrap().size, 123);
        assert_eq!(vfs.metadata.get_inode(15).unwrap().unwrap().content_version, 1, "new content");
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
            14,
            "kept.txt".to_string(),
            FileKind::File,
            ROOT_INODE,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
        );
        file.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        file.xattrs.insert("user.tag".to_string(), b"x".to_vec());
        vfs.metadata.create_linked_inode(Arc::new(file), ROOT_INODE, "kept.txt").unwrap();

        let root = crate::fsops::OpCtx::new(crate::fsops::Actor::Local { uid: 0, gid: 0 }, crate::fsops::Source::Mount);
        let when = SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
        let change = crate::fsops::attributes::AttrChange {
            mode: Some(0o600),
            owner_gid: Some(7),
            mtime: Some(when),
            ..Default::default()
        };
        vfs.files.set_attributes(&root, 14, &change, true).unwrap();
        vfs.files.content_size(14, Some(9)).unwrap();

        let inode = vfs.metadata.get_inode(14).unwrap().unwrap();
        assert_eq!((inode.mode, inode.owner_uid, inode.owner_gid, inode.size), (0o600, 1000, 7, 9));
        assert!(inode.mtime > when, "the content write moved mtime on");
        assert_eq!(inode.acl.entries["1001"], vec![Permission::Read]);
        assert_eq!(inode.xattrs["user.tag"], b"x");
        assert_eq!(vfs.files.content_size(999, Some(1)), Err(crate::common::fs_error::FsError::NotFound));
    }

    // --- SE-19: a request acts on what it authorized, not on what the name
    // points at by then ----------------------------------------------------

    fn put(
        metadata: &TreeStore,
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
            kind,
            parent,
            0,
            owner,
            owner,
            mode,
            0,
            None,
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
        *vfs.files.after_authorized_hook.lock() = Some(Arc::new(move |at: &str| {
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

    /// uid 0 passes the owner and ACL checks over the mount only for the
    /// backend's own process. Any other root (smbd going back to root, the
    /// host's root) is judged as an ordinary account and is refused what an
    /// unrelated user is refused (45a).
    #[test]
    fn root_from_another_process_is_judged_as_a_user() {
        const OWN_PID: u32 = 4242;
        let (vfs, _root) = create_test_vfs();
        shared_folder(&vfs);
        put(&vfs.metadata, 21, "private", 20, FileKind::File, OWNER, 0o600);
        let file = vfs.metadata.get_inode(21).unwrap().unwrap();

        let own_thread = |pid| pid == OWN_PID || pid == OWN_PID + 7;
        let own = Caller::of_request(0, 0, OWN_PID, own_thread);
        assert_eq!(own.uid(), 0, "the backend's own request stays root");
        assert!(vfs.check_acl(&file, own.uid(), Permission::Write));
        assert!(vfs.is_visible(&file, own.uid(), own.gid()));

        // A thread of the backend's other than the main one: the kernel sends
        // the thread's id (F7).
        let thread = Caller::of_request(0, 0, OWN_PID + 7, own_thread);
        assert_eq!(thread.uid(), 0, "another thread of the backend's is the backend");

        let other = Caller::of_request(0, 0, OWN_PID + 1, own_thread);
        assert_eq!(other.uid(), FOREIGN_ROOT_UID);
        assert!(!vfs.is_admin_uid(other.uid()));
        assert!(!vfs.check_acl(&file, other.uid(), Permission::Write));
        assert!(!vfs.check_acl(&file, other.uid(), Permission::Read));
        assert!(!vfs.is_visible(&file, other.uid(), other.gid()));
        assert!(!vfs.can_change_acl(&file, other.uid()));
        assert_eq!(vfs.authorize_link(other.uid(), other.gid(), &file), Err(libc::ENOENT));

        let user = Caller::of_request(OWNER, OWNER, OWN_PID + 1, |_| unreachable!("asked only for uid 0"));
        assert_eq!(user.uid(), OWNER, "only uid 0 is changed");

        // smbd, as root, looks at the share's root folder before it becomes
        // the user: that folder only, and for nobody else.
        assert!(other.may_stat_mount_root(ROOT_INODE));
        assert!(!other.may_stat_mount_root(21));
        assert!(!own.may_stat_mount_root(ROOT_INODE) && !user.may_stat_mount_root(ROOT_INODE));
    }

    /// What `ls -l` shows: the stored mode to the owner, and to anyone else
    /// the owner's bits with what it may do itself as group and other, the
    /// same answer `access` gives (fuse-terminal-audit-2026-12-15.md F3).
    #[test]
    fn the_mode_shown_is_the_stored_one_to_the_owner_and_the_callers_own_to_others() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        put(&vfs.metadata, 22, "private.txt", 20, FileKind::File, OWNER, 0o600);
        let page = vfs.metadata.get_inode(21).unwrap().unwrap();
        let folder = vfs.metadata.get_inode(20).unwrap().unwrap();
        let owner = Caller::new(OWNER, OWNER);
        let stranger = Caller::new(STRANGER, STRANGER);

        assert_eq!(vfs.file_attr(&owner, 21, &page).perm, 0o644);
        assert_eq!(vfs.file_attr(&stranger, 21, &page).perm, 0o666, "rw- from its ACL, as group and other");
        assert_eq!(vfs.rights(&stranger, &page), 0o6);
        assert_eq!(vfs.file_attr(&owner, 20, &folder).perm, 0o755, "the folder's owner is 1001");
        assert_eq!(vfs.file_attr(&stranger, 20, &folder).perm, 0o755, "a folder it sees is listed and searched");
        let private = vfs.metadata.get_inode(22).unwrap().unwrap();
        assert_eq!(vfs.file_attr(&owner, 22, &private).perm, 0o600, "chmod 600 is seen");
        assert_eq!(vfs.file_attr(&owner, 22, &private).blksize, REPORTED_BLOCK_SIZE);
    }

    /// A folder's owner follows its own x and r bits on every way in: `cd`
    /// (access X), a path through it (lookup) and `ls` agree (F4).
    #[test]
    fn a_folders_owner_without_the_x_bit_is_kept_out_of_every_way_in() {
        let (vfs, _root) = create_test_vfs();
        put(&vfs.metadata, 20, "closed", ROOT_INODE, FileKind::Directory, OWNER, 0o600);
        let closed = vfs.metadata.get_inode(20).unwrap().unwrap();
        let owner = Caller::new(OWNER, OWNER);
        assert_eq!(vfs.searches(&owner, &closed), Err(libc::EACCES));
        assert_eq!(vfs.rights(&owner, &closed), 0o6);
        assert_eq!(vfs.searches(&Caller::new(STRANGER, STRANGER), &closed), Err(libc::ENOENT), "nothing in it is the stranger's");
    }

    /// Someone who sees a folder only through a file below it may `cd` into
    /// it as well as list it and go through it (F4).
    #[test]
    fn a_folder_seen_through_what_is_below_it_is_searched() {
        let (vfs, _root) = create_test_vfs();
        put(&vfs.metadata, 20, "outer", ROOT_INODE, FileKind::Directory, OWNER, 0o700);
        put(&vfs.metadata, 21, "shared.txt", 20, FileKind::File, OWNER, 0o600);
        let mut shared = (*vfs.metadata.get_inode(21).unwrap().unwrap()).clone();
        shared.acl.entries.insert(STRANGER.to_string(), vec![Permission::Read]);
        vfs.metadata.save_inode(Arc::new(shared)).unwrap();
        let outer = vfs.metadata.get_inode(20).unwrap().unwrap();
        let stranger = Caller::new(STRANGER, STRANGER);
        assert!(vfs.is_visible(&outer, STRANGER, STRANGER));
        assert_eq!(vfs.searches(&stranger, &outer), Ok(()));
        assert_eq!(vfs.rights(&stranger, &outer) & 0o5, 0o5);
    }

    /// The kernel runs a file once any x bit is set; the open it runs the
    /// file through asks for Execute (F3).
    #[test]
    fn running_a_file_needs_execute_not_just_read() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        const EXEC: i32 = 0o40;
        let stranger = Caller::new(STRANGER, STRANGER);
        let owner = Caller::new(OWNER, OWNER);
        assert_eq!(vfs.open_inner(&stranger, 21, libc::O_RDONLY | EXEC), Err(libc::EACCES), "Read and Write, no Execute");
        assert!(vfs.open_inner(&stranger, 21, libc::O_RDONLY).is_ok(), "reading it is still allowed");
        assert_eq!(vfs.open_inner(&owner, 21, libc::O_RDONLY | EXEC), Err(libc::EACCES), "644: the owner has no x bit");

        put(&vfs.metadata, 22, "run.sh", 20, FileKind::File, OWNER, 0o755);
        assert!(vfs.open_inner(&owner, 22, libc::O_RDONLY | EXEC).is_ok());
    }

    /// `touch` by someone who may write the file sets both times to now;
    /// any other time stays the owner's (F6).
    #[test]
    fn whoever_may_write_a_file_touches_it_to_now() {
        use crate::fsops::attributes::AttrChange;
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        put(&vfs.metadata, 22, "read-only.txt", 20, FileKind::File, OWNER, 0o644);
        let mut read_only = (*vfs.metadata.get_inode(22).unwrap().unwrap()).clone();
        read_only.acl.entries.insert(STRANGER.to_string(), vec![Permission::Read]);
        vfs.metadata.save_inode(Arc::new(read_only)).unwrap();
        let stranger = VirtualFS::ctx(&Caller::new(STRANGER, STRANGER));
        let now = SystemTime::now();
        let touch = AttrChange { atime: Some(now), mtime: Some(now), times_now: true, ..Default::default() };
        assert!(vfs.files.set_attributes(&stranger, 21, &touch, true).is_ok());
        assert!(matches!(
            vfs.files.set_attributes(&stranger, 22, &touch, true),
            Err(crate::common::fs_error::FsError::Denied(_))
        ));
        let dated = AttrChange { mtime: Some(SystemTime::UNIX_EPOCH), ..Default::default() };
        assert!(matches!(
            vfs.files.set_attributes(&stranger, 21, &dated, true),
            Err(crate::common::fs_error::FsError::NotPermitted(_))
        ));
        let one_now = AttrChange { mtime: Some(now), times_now: false, ..Default::default() };
        assert!(vfs.files.set_attributes(&stranger, 21, &one_now, true).is_err(), "now for one of them is the owner's");
    }

    /// Saving by writing a new file and renaming it over the old one keeps
    /// what the old one was shared with (F5).
    #[test]
    fn a_save_that_replaces_a_shared_file_keeps_it_shared() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        put(&vfs.metadata, 22, "page.html.tmp", 20, FileKind::File, OWNER, 0o644);
        let owner = Caller::new(OWNER, OWNER);
        vfs.rename_inner(&owner, 20, std::ffi::OsStr::new("page.html.tmp"), 20, std::ffi::OsStr::new("page.html"), 0)
            .unwrap();
        vfs.flush_removals();
        assert_eq!(vfs.metadata.lookup(20, "page.html").unwrap(), Some(22));
        let saved = vfs.metadata.get_inode(22).unwrap().unwrap();
        assert_eq!(saved.acl.entries[&STRANGER.to_string()], vec![Permission::Read, Permission::Write]);
        assert!(vfs.is_visible(&saved, STRANGER, STRANGER));
    }

    /// Someone else's file put over a shared one is not shared by it.
    #[test]
    fn a_file_of_someone_elses_moved_over_a_shared_one_is_not_shared_by_the_move() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        put(&vfs.metadata, 22, "theirs.html", 20, FileKind::File, STRANGER, 0o644);
        let mut theirs = (*vfs.metadata.get_inode(22).unwrap().unwrap()).clone();
        theirs.acl.entries.insert(OWNER.to_string(), vec![Permission::Read]);
        vfs.metadata.save_inode(Arc::new(theirs)).unwrap();
        let owner = Caller::new(OWNER, OWNER);
        vfs.rename_inner(&owner, 20, std::ffi::OsStr::new("theirs.html"), 20, std::ffi::OsStr::new("page.html"), 0)
            .unwrap();
        let moved = vfs.metadata.get_inode(22).unwrap().unwrap();
        assert!(!moved.acl.entries.contains_key(&STRANGER.to_string()), "the page's ACL did not come along");
    }

    #[test]
    fn a_name_too_long_is_enametoolong() {
        let long = "x".repeat(crate::common::names::MAX_COMPONENT_BYTES + 1);
        assert_eq!(name_of(std::ffi::OsStr::new(&long)), Err(libc::ENAMETOOLONG));
        let fits = "あ".repeat(85);
        assert_eq!(name_of(std::ffi::OsStr::new(&fits)), Ok(fits.as_str()));
        use std::os::unix::ffi::OsStrExt;
        assert_eq!(name_of(std::ffi::OsStr::from_bytes(b"\xff")), Err(libc::EILSEQ));
    }

    /// The kernel names a request's thread, not its process (F7).
    #[test]
    fn every_thread_of_this_process_is_its_own() {
        let main = unsafe { libc::gettid() } as u32;
        let (tx, rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let living = std::thread::spawn(move || {
            tx.send(unsafe { libc::gettid() } as u32).unwrap();
            done_rx.recv().ok();
        });
        let tid = rx.recv().unwrap();
        assert!(is_own_thread(main));
        assert!(is_own_thread(tid));
        assert!(is_own_thread(std::process::id()));
        assert!(!is_own_thread(0));
        assert!(!is_own_thread(1), "init is another process");
        done_tx.send(()).unwrap();
        living.join().unwrap();
    }

    /// A write the backend stopped in the middle of: the row has the size of
    /// up to a second before, and the next start sets the content's (F12).
    /// One closed in order leaves no mark behind.
    #[test]
    fn a_write_cut_off_by_a_stop_gets_its_size_at_the_next_start() {
        let (vfs, _root) = create_test_vfs();
        writable_page(&vfs);
        let owner = Caller::new(OWNER, OWNER);
        let fh = vfs.open_inner(&owner, 21, libc::O_WRONLY).unwrap();
        // `dd` and the shell's `>` truncate first: the kernel's setattr.
        assert!(vfs.mark_writing_handles(21));
        vfs.write_inner(&owner, 21, fh, 0, b"0123456789").unwrap();
        assert_eq!(vfs.metadata.marked_writing().unwrap(), vec![21]);
        // Within the second the row is behind; as if the stop came then:
        vfs.metadata.update_inode(21, &crate::common::metadata::InodeUpdate { size: Some(0), ..Default::default() }).unwrap();

        // The backend stops here; the next one starts on the same store.
        let next = VirtualFS::new(vfs.files.clone(), vfs.admins.clone(), Arc::new(AuditLevelHandle::new(AuditLevel::Off)));
        assert_eq!(next.metadata.get_inode(21).unwrap().unwrap().size, 10);
        assert!(next.metadata.marked_writing().unwrap().is_empty());

        let fh = next.open_inner(&owner, 21, libc::O_WRONLY).unwrap();
        next.write_inner(&owner, 21, fh, 10, b"ab").unwrap();
        assert_eq!(next.metadata.marked_writing().unwrap(), vec![21]);
        next.release_inner(&owner, fh);
        assert!(next.metadata.marked_writing().unwrap().is_empty());
        assert_eq!(next.metadata.get_inode(21).unwrap().unwrap().size, 12);
    }
}

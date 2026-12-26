use super::def::{Caller, VirtualFS};
use fuser::*;
use std::ffi::OsStr;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;
use tracing::instrument;

/// Threads for requests that only read the tree: lookups, attributes,
/// listings, opening to read.
const READ_THREADS: usize = 4;
/// Threads for reading what is in files.
const DATA_THREADS: usize = 4;
/// Threads for requests that change something. Their metadata writes take
/// turns at the one SQLite writer anyway; more threads would mostly wait
/// there.
const WRITE_THREADS: usize = 4;
/// Threads for requests a remote mount (a Google Drive) answers: each may
/// wait for the network, a download as long as the file takes.
const REMOTE_THREADS: usize = 4;
/// Requests queued to change something. Each write holds its data, up to
/// 1 MiB: when the queue is full the receive loop waits, and the kernel holds
/// the rest. The other queues take what comes: their requests hold a few
/// arguments, and there are no more of them than the kernel has callers
/// waiting. A full queue of reads used to stop the receive loop, and with it
/// every write (project-review-fixes-2026-12-26.md).
const WRITE_QUEUE: usize = 256;

type Job = Box<dyn FnOnce() + Send + 'static>;

/// The fuser `Filesystem`. The receive loop only copies a request's
/// arguments and queues it; a request thread runs it against the shared
/// `VirtualFS` and replies from there (fuser's replies can be sent from any
/// thread). A request waiting on the disk or the SQLite writer no longer
/// holds every other request behind it (fuse-concurrent-dispatch-2026-10-06.md).
///
/// Reads and changes have threads of their own. With one set, eight writers
/// waiting on the SQLite writer filled every thread, and a lookup waited as
/// long as before. Reading what is in files has its own for the same reason:
/// the kernel reads ahead with up to [`MAX_BACKGROUND`] requests at once, and
/// a lookup waited behind them all. A request a remote mount has to answer is handed on to a
/// third set ([`FuseDispatcher::queue_by_source`]): four lookups waiting on
/// a Drive filled the read threads, and nothing native was read. Requests
/// that must not overlap already arrive one at a time: the kernel sends the
/// name changes of one folder, and the writes and truncations of one file,
/// under that folder's or file's lock, and not the next before the reply.
/// So none is overtaken by going to other threads.
///
/// No `getlk` / `setlk`: fuser does not ask the kernel for
/// `FUSE_POSIX_LOCKS` or `FUSE_FLOCK_LOCKS`, so the kernel keeps `fcntl` and
/// `flock` locks itself. They hold between the processes on this machine
/// (a terminal's, smbd's), not against the Web or WebDAV
/// (fuse-terminal-audit-2026-12-15.md F2).
pub struct FuseDispatcher {
    vfs: Arc<VirtualFS>,
    reads: Lane,
    data: Lane,
    writes: Lane,
    remote: Lane,
}

/// Threads taking requests from one queue.
#[derive(Clone)]
struct Lane {
    queue: Queue,
}

#[derive(Clone)]
enum Queue {
    /// Whoever submits waits while it is full.
    Bounded(std::sync::mpsc::SyncSender<Job>),
    Open(std::sync::mpsc::Sender<Job>),
}

impl Lane {
    fn spawn(name: &str, threads: usize, limit: Option<usize>) -> Self {
        let (queue, jobs) = match limit {
            Some(limit) => {
                let (queue, jobs) = std::sync::mpsc::sync_channel::<Job>(limit);
                (Queue::Bounded(queue), jobs)
            }
            None => {
                let (queue, jobs) = std::sync::mpsc::channel::<Job>();
                (Queue::Open(queue), jobs)
            }
        };
        let jobs = Arc::new(parking_lot::Mutex::new(jobs));
        for i in 0..threads {
            let jobs = jobs.clone();
            std::thread::Builder::new()
                .name(format!("fuse-{name}-{i}"))
                // Ends with the dispatcher (the last sender).
                .spawn(move || loop {
                    let Ok(job) = jobs.lock().recv() else {
                        break;
                    };
                    run_job(job);
                })
                .expect("failed to spawn a FUSE request thread");
        }
        Self { queue }
    }

    fn submit(&self, job: Job) {
        // Fails only once every thread is gone, and then the dropped reply
        // answers EIO.
        match &self.queue {
            Queue::Bounded(queue) => drop(queue.send(job)),
            Queue::Open(queue) => drop(queue.send(job)),
        }
    }
}

/// A panicking request is answered EIO (its reply is dropped unsent); the
/// thread stays.
fn run_job(job: Job) {
    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(job)).is_err() {
        tracing::error!("a FUSE request panicked; answered EIO");
    }
}

impl FuseDispatcher {
    pub fn new(vfs: VirtualFS) -> Self {
        Self {
            vfs: Arc::new(vfs),
            reads: Lane::spawn("read", READ_THREADS, None),
            data: Lane::spawn("data", DATA_THREADS, None),
            writes: Lane::spawn("write", WRITE_THREADS, Some(WRITE_QUEUE)),
            remote: Lane::spawn("remote", REMOTE_THREADS, None),
        }
    }

    fn job(&self, job: impl FnOnce(&VirtualFS) + Send + 'static) -> Job {
        let vfs = self.vfs.clone();
        Box::new(move || job(&vfs))
    }

    /// Queue a request that only reads the tree.
    fn queue_read(&self, job: impl FnOnce(&VirtualFS) + Send + 'static) {
        self.reads.submit(self.job(job));
    }

    /// Queue a request that changes something.
    fn queue_write(&self, job: impl FnOnce(&VirtualFS) + Send + 'static) {
        self.writes.submit(self.job(job));
    }

    /// Queue a request on `lane`, whose thread hands it on to the remote
    /// mounts' threads when `asks_remote` says a remote mount has to answer
    /// it. Asked there and not in the receive loop: it may read the tree.
    fn queue_by_source(
        &self,
        lane: &Lane,
        asks_remote: impl FnOnce(&VirtualFS) -> bool + Send + 'static,
        job: impl FnOnce(&VirtualFS) + Send + 'static,
    ) {
        let remote = self.remote.clone();
        let vfs = self.vfs.clone();
        lane.submit(Box::new(move || {
            if asks_remote(&vfs) {
                remote.submit(Box::new(move || job(&vfs)));
            } else {
                job(&vfs);
            }
        }));
    }

    /// Queue a request on a handle by how the handle was opened: closing a
    /// file that was only read writes nothing.
    fn queue_on_handle(&self, writing: bool, job: impl FnOnce(&VirtualFS) + Send + 'static) {
        if writing {
            self.queue_write(job);
        } else {
            self.queue_read(job);
        }
    }
}

/// Background requests (readahead, and writes and reads of asynchronous I/O)
/// the kernel sends before it holds the next ones back. fuser asks for 16,
/// which a handful of files read in sequence at once use up, each waiting for
/// the others' (performance-2026-12-26.md).
const MAX_BACKGROUND: u16 = 64;

impl Filesystem for FuseDispatcher {
    fn init(&mut self, _req: &Request, config: &mut fuser::KernelConfig) -> Result<(), libc::c_int> {
        // Lookups and listings of one folder side by side: without it the
        // kernel sends the requests of a folder one after another. They only
        // read here, and the lanes run them beside each other already.
        if let Err(missing) = config.add_capabilities(fuser::consts::FUSE_PARALLEL_DIROPS) {
            tracing::info!(missing, "the kernel asks for a folder's names one at a time");
        }
        if let Err(nearest) = config.set_max_background(MAX_BACKGROUND) {
            tracing::warn!(nearest, "the kernel's background requests stay at fuser's number");
        }
        Ok(())
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn lookup(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEntry) {
        let caller = Caller::from(req);
        self.vfs.log_read_action(
            caller.uid(),
            caller.gid(),
            "lookup",
            name.to_str().unwrap_or(""),
            0,
        );
        let name = name.to_owned();
        let looked_up = name.clone();
        self.queue_by_source(
            &self.reads,
            move |vfs| vfs.lookup_asks_remote(parent, &looked_up),
            move |vfs| vfs.lookup(&caller, parent, &name, reply),
        );
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn getattr(&mut self, req: &Request, ino: u64, _fh: Option<u64>, reply: ReplyAttr) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.getattr(&caller, ino, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn setattr(
        &mut self,
        req: &Request,
        ino: u64,
        mode: Option<u32>,
        uid: Option<u32>,
        gid: Option<u32>,
        size: Option<u64>,
        atime: Option<TimeOrNow>,
        mtime: Option<TimeOrNow>,
        ctime: Option<SystemTime>,
        fh: Option<u64>,
        crtime: Option<SystemTime>,
        chgtime: Option<SystemTime>,
        bkuptime: Option<SystemTime>,
        flags: Option<u32>,
        reply: ReplyAttr,
    ) {
        let caller = Caller::from(req);
        self.queue_write(move |vfs| {
            vfs.setattr(
                &caller, ino, mode, uid, gid, size, atime, mtime, ctime, fh, crtime, chgtime,
                bkuptime, flags, reply,
            )
        });
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn readdir(&mut self, req: &Request, ino: u64, fh: u64, offset: i64, reply: ReplyDirectory) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.readdir(&caller, ino, fh, offset, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn opendir(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        let caller = Caller::from(req);
        self.queue_by_source(
            &self.reads,
            move |vfs| vfs.listing_asks_remote(ino),
            move |vfs| vfs.opendir(&caller, ino, flags, reply),
        );
    }

    fn releasedir(&mut self, req: &Request, ino: u64, fh: u64, flags: i32, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.releasedir(&caller, ino, fh, flags, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn mkdir(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        reply: ReplyEntry,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_by_source(
            &self.writes,
            move |vfs| vfs.is_in_remote(parent),
            move |vfs| vfs.mkdir(&caller, parent, &name, mode, umask, reply),
        );
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn rmdir(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_by_source(
            &self.writes,
            move |vfs| vfs.is_in_remote(parent),
            move |vfs| vfs.rmdir(&caller, parent, &name, reply),
        );
    }

    fn mknod(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        _rdev: u32,
        reply: ReplyEntry,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_write(move |vfs| vfs.mknod(&caller, parent, &name, mode, umask, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn create(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        flags: i32,
        reply: ReplyCreate,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_write(move |vfs| vfs.create(&caller, parent, &name, mode, umask, flags, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn open(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        let caller = Caller::from(req);
        // A read-only open is read-side and only audited at level `all`;
        // what a handle writes is audited when it closes (FileOps).
        if (flags & libc::O_ACCMODE) == libc::O_RDONLY {
            self.vfs
                .log_read_action(caller.uid(), caller.gid(), "open", &format!("ino:{}", ino), 0);
        }
        let writing = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
        // A Drive file is opened on a copy, downloaded first when there is
        // none.
        self.queue_by_source(
            if writing { &self.writes } else { &self.reads },
            move |vfs| vfs.is_in_remote(ino),
            move |vfs| vfs.open(&caller, ino, flags, reply),
        );
    }

    fn release(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        flags: i32,
        lock_owner: Option<u64>,
        flush: bool,
        reply: ReplyEmpty,
    ) {
        let caller = Caller::from(req);
        let writing = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
        self.queue_on_handle(writing, move |vfs| {
            vfs.release(&caller, ino, fh, flags, lock_owner, flush, reply)
        });
    }

    #[instrument(level = "debug", skip(self, req, reply, data))]
    fn write(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        data: &[u8],
        write_flags: u32,
        flags: i32,
        lock_owner: Option<u64>,
        reply: ReplyWrite,
    ) {
        let caller = Caller::from(req);
        // Copied out of the receive buffer, which the next request reuses.
        let data = data.to_vec();
        // Audited once per handle inside VirtualFS::write, not per chunk.
        self.queue_write(move |vfs| {
            vfs.write(
                &caller,
                ino,
                fh,
                offset,
                &data,
                write_flags,
                flags,
                lock_owner,
                reply,
            )
        });
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn read(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        size: u32,
        flags: i32,
        lock_owner: Option<u64>,
        reply: ReplyData,
    ) {
        let caller = Caller::from(req);
        // Audited once per handle inside VirtualFS::read, not per chunk.
        self.data.submit(self.job(move |vfs| {
            vfs.read(&caller, ino, fh, offset, size, flags, lock_owner, reply)
        }));
    }

    fn flush(&mut self, req: &Request, ino: u64, fh: u64, lock_owner: u64, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        let writing = self.vfs.handle_is_writable(fh);
        self.queue_on_handle(writing, move |vfs| vfs.flush(&caller, ino, fh, lock_owner, reply));
    }

    fn fsync(&mut self, req: &Request, ino: u64, fh: u64, datasync: bool, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        self.queue_write(move |vfs| vfs.fsync(&caller, ino, fh, datasync, reply));
    }

    fn fsyncdir(
        &mut self,
        _req: &Request,
        _ino: u64,
        _fh: u64,
        _datasync: bool,
        reply: ReplyEmpty,
    ) {
        self.queue_write(move |_vfs| {
            reply.ok();
        });
    }

    fn access(&mut self, req: &Request, ino: u64, mask: i32, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        self.vfs.log_read_action(
            caller.uid(),
            caller.gid(),
            "access",
            &format!("ino:{} mask:{:o}", ino, mask),
            0,
        );
        self.queue_read(move |vfs| vfs.access(&caller, ino, mask, reply));
    }

    fn fallocate(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        length: i64,
        mode: i32,
        reply: ReplyEmpty,
    ) {
        let caller = Caller::from(req);
        self.queue_write(move |vfs| vfs.fallocate(&caller, ino, fh, offset, length, mode, reply));
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn unlink(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_by_source(
            &self.writes,
            move |vfs| vfs.is_in_remote(parent),
            move |vfs| vfs.unlink(&caller, parent, &name, reply),
        );
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn rename(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        newparent: u64,
        newname: &OsStr,
        flags: u32,
        reply: ReplyEmpty,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        let newname = newname.to_owned();
        self.queue_by_source(
            &self.writes,
            move |vfs| vfs.is_in_remote(parent),
            move |vfs| vfs.rename(&caller, parent, &name, newparent, &newname, flags, reply),
        );
    }

    fn statfs(&mut self, req: &Request, ino: u64, reply: ReplyStatfs) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.statfs(&caller, ino, reply));
    }

    fn symlink(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        link: &Path,
        reply: ReplyEntry,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        let link = link.to_path_buf();
        self.queue_write(move |vfs| vfs.symlink(&caller, parent, &name, &link, reply));
    }

    fn readlink(&mut self, req: &Request, ino: u64, reply: ReplyData) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.readlink(&caller, ino, reply));
    }

    fn link(
        &mut self,
        req: &Request,
        ino: u64,
        newparent: u64,
        newname: &OsStr,
        reply: ReplyEntry,
    ) {
        let caller = Caller::from(req);
        let newname = newname.to_owned();
        self.queue_write(move |vfs| vfs.link(&caller, ino, newparent, &newname, reply));
    }

    fn getxattr(&mut self, req: &Request, ino: u64, name: &OsStr, size: u32, reply: ReplyXattr) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_read(move |vfs| vfs.getxattr(&caller, ino, &name, size, reply));
    }

    fn setxattr(
        &mut self,
        req: &Request,
        ino: u64,
        name: &OsStr,
        value: &[u8],
        flags: i32,
        position: u32,
        reply: ReplyEmpty,
    ) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        let value = value.to_vec();
        self.queue_write(move |vfs| {
            vfs.setxattr(&caller, ino, &name, &value, flags, position, reply)
        });
    }

    fn listxattr(&mut self, req: &Request, ino: u64, size: u32, reply: ReplyXattr) {
        let caller = Caller::from(req);
        self.queue_read(move |vfs| vfs.listxattr(&caller, ino, size, reply));
    }

    fn removexattr(&mut self, req: &Request, ino: u64, name: &OsStr, reply: ReplyEmpty) {
        let caller = Caller::from(req);
        let name = name.to_owned();
        self.queue_write(move |vfs| vfs.removexattr(&caller, ino, &name, reply));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    /// Remote requests that wait for ever hold none of the native ones, and
    /// more of them than the write queue takes do not stop the submitter.
    #[test]
    fn waiting_remote_requests_leave_the_native_ones_running() {
        let (vfs, _root) = crate::vfs::def::tests::create_test_vfs();
        let fuse = FuseDispatcher::new(vfs);
        let gate = Arc::new(parking_lot::RwLock::new(()));
        let closed = gate.write();
        let (answered, answers) = channel();
        for _ in 0..WRITE_QUEUE + 64 {
            let (gate, answered) = (gate.clone(), answered.clone());
            fuse.queue_by_source(&fuse.reads, |_| true, move |_| {
                drop(gate.read());
                answered.send("remote").unwrap();
            });
        }
        for lane in [&fuse.reads, &fuse.writes] {
            let answered = answered.clone();
            fuse.queue_by_source(lane, |_| false, move |_| answered.send("native").unwrap());
        }
        for _ in 0..2 {
            assert_eq!(answers.recv_timeout(Duration::from_secs(30)), Ok("native"));
        }
        drop(closed);
        for _ in 0..WRITE_QUEUE + 64 {
            assert_eq!(answers.recv_timeout(Duration::from_secs(30)), Ok("remote"));
        }
    }

    /// Readahead waiting on the disk holds no lookup.
    #[test]
    fn waiting_file_reads_leave_the_lookups_running() {
        let (vfs, _root) = crate::vfs::def::tests::create_test_vfs();
        let fuse = FuseDispatcher::new(vfs);
        let gate = Arc::new(parking_lot::RwLock::new(()));
        let closed = gate.write();
        for _ in 0..MAX_BACKGROUND {
            let gate = gate.clone();
            fuse.data.submit(fuse.job(move |_| drop(gate.read())));
        }
        let (answered, answers) = channel();
        fuse.queue_read(move |_| answered.send(()).unwrap());
        assert_eq!(answers.recv_timeout(Duration::from_secs(30)), Ok(()));
        drop(closed);
    }

    /// Reads waiting on the disk may be more than any queue's limit without
    /// stopping the receive loop, and so the writes.
    #[test]
    fn waiting_reads_do_not_stop_the_receive_loop() {
        let (vfs, _root) = crate::vfs::def::tests::create_test_vfs();
        let fuse = FuseDispatcher::new(vfs);
        let gate = Arc::new(parking_lot::RwLock::new(()));
        let closed = gate.write();
        for _ in 0..WRITE_QUEUE * 2 {
            let gate = gate.clone();
            fuse.queue_read(move |_| drop(gate.read()));
        }
        let (answered, answers) = channel();
        fuse.queue_write(move |_| answered.send(()).unwrap());
        assert_eq!(answers.recv_timeout(Duration::from_secs(30)), Ok(()));
        drop(closed);
    }
}

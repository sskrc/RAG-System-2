//! Taking a file's bytes from a request: one loop for every entrance (an
//! upload, a share's visitor, a chunk of a chunked upload, WebDAV's PUT,
//! WOPI's PutFile, the Web's save).
//!
//! There were three loops, and the share's was a copy of the upload's that
//! only flushed where the others synced; a check added to one was missing in
//! the others (AR-19). The loop keeps to the entrance's cap (413), the disk's
//! floor (507) and a share's allowance, and a body that stops half way leaves
//! nothing behind: the staged body is removed when it is dropped.

use crate::common::disk_floor::{upload_temp_root, DiskFloor};
use crate::stores::share_uploads::ShareReservation;
use bytes::Bytes;
use futures::{Stream, StreamExt};
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

/// Why a body was not taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReceiveError {
    /// Longer than the entrance takes.
    TooLarge,
    /// Taking it would leave the disk below its floor.
    DiskFull,
    /// The share it came through has taken all it allows (SC-40).
    AllowanceSpent,
    /// The sender stopped half way, or a chunk of a chunked upload is
    /// missing: the request's fault.
    Broken(String),
    /// The staging area failed: the server's.
    Io(String),
}

impl std::fmt::Display for ReceiveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge => write!(f, "Request body is too large"),
            Self::DiskFull => write!(f, "Not enough free disk space"),
            Self::AllowanceSpent => write!(f, "This share has taken all the uploads it allows"),
            Self::Broken(why) => write!(f, "Failed to read the request body: {why}"),
            Self::Io(why) => write!(f, "Failed to stage the request body: {why}"),
        }
    }
}

impl std::error::Error for ReceiveError {}

fn io(error: std::io::Error) -> ReceiveError {
    ReceiveError::Io(error.to_string())
}

/// What a body may take besides the disk's floor.
#[derive(Default)]
pub struct Cap<'a> {
    /// The most bytes; `None` takes any length (WebDAV: a filesystem has no
    /// cap of its own).
    pub max_bytes: Option<u64>,
    /// A share's allowance, grown as the bytes arrive, so parallel uploads
    /// through one share split what is left instead of each taking all of
    /// it (SD-50).
    pub allowance: Option<&'a mut ShareReservation>,
}

impl Cap<'_> {
    pub fn at_most(max_bytes: u64) -> Self {
        Self { max_bytes: Some(max_bytes), allowance: None }
    }
}

/// A body received into its own directory in the staging area. Dropped, it
/// takes the directory with it.
#[derive(Debug)]
pub struct Staged {
    dir: Option<PathBuf>,
    payload: PathBuf,
    size: u64,
}

impl Staged {
    /// Receive `body` whole, as the entrance's `cap` allows.
    pub async fn receive<S, E>(body: S, cap: Cap<'_>) -> Result<Self, ReceiveError>
    where
        S: Stream<Item = Result<Bytes, E>> + Unpin,
        E: std::fmt::Display,
    {
        let mut floor = DiskFloor::enter(0).map_err(|_| ReceiveError::DiskFull)?;
        let dir = upload_temp_root().join(uuid::Uuid::new_v4().to_string());
        tokio::fs::create_dir_all(&dir).await.map_err(io)?;
        let mut staged = Self { payload: dir.join("payload"), dir: Some(dir), size: 0 };
        staged.size = write_stream(body, &staged.payload, cap, &mut floor).await?;
        Ok(staged)
    }

    /// The chunks `0..count` of a chunked upload's session directory, joined
    /// in order. The session directory becomes the body's, and goes with it.
    pub async fn join_chunks(session: PathBuf, count: u32) -> Result<Self, ReceiveError> {
        let staged = Self { payload: session.join("payload"), dir: Some(session.clone()), size: 0 };
        tokio::task::spawn_blocking(move || staged.joined(&session, count))
            .await
            .map_err(|error| ReceiveError::Io(error.to_string()))?
    }

    /// The first chunk becomes the body and the others are added to it, each
    /// removed once it is in: a body of one chunk is not copied at all, and
    /// one of many takes a chunk's size more on the disk, not its own again
    /// (project-review-fixes-2026-12-26.md). A chunk sent again meanwhile is
    /// another file (`receive_chunk` renames it into place).
    fn joined(mut self, session: &Path, count: u32) -> Result<Self, ReceiveError> {
        use std::io::Seek;
        let mut chunks = Vec::with_capacity(count as usize);
        let mut largest_added = 0u64;
        for index in 0..count {
            let chunk = session.join(index.to_string());
            let length = std::fs::metadata(&chunk)
                .map_err(|_| ReceiveError::Broken(format!("chunk {index} is missing")))?
                .len();
            if index > 0 {
                largest_added = largest_added.max(length);
            }
            chunks.push(chunk);
        }
        DiskFloor::enter(largest_added).map_err(|_| ReceiveError::DiskFull)?;
        let mut out = match chunks.first() {
            Some(first) => {
                std::fs::rename(first, &self.payload).map_err(io)?;
                std::fs::OpenOptions::new().write(true).open(&self.payload).map_err(io)?
            }
            None => std::fs::File::create(&self.payload).map_err(io)?,
        };
        // Not opened to append: the kernel copies from file to file only
        // where the place written is the descriptor's own.
        out.seek(std::io::SeekFrom::End(0)).map_err(io)?;
        for chunk in chunks.iter().skip(1) {
            let mut part = std::fs::File::open(chunk).map_err(io)?;
            std::io::copy(&mut part, &mut out).map_err(io)?;
            let _ = std::fs::remove_file(chunk);
        }
        out.sync_all().map_err(io)?;
        self.size = out.metadata().map_err(io)?.len();
        Ok(self)
    }

    pub fn path(&self) -> &Path {
        &self.payload
    }

    pub fn size(&self) -> u64 {
        self.size
    }

    /// Remove the body now, and wait for it.
    pub async fn discard(mut self) {
        if let Some(dir) = self.dir.take() {
            let _ = tokio::fs::remove_dir_all(&dir).await;
        }
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        let Some(dir) = self.dir.take() else {
            return;
        };
        let remove = move || {
            let _ = std::fs::remove_dir_all(&dir);
        };
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => drop(runtime.spawn_blocking(remove)),
            Err(_) => remove(),
        }
    }
}

/// How long a body may stay silent between two pieces before it is taken for
/// one that will never end.
const RECEIVE_IDLE: std::time::Duration = std::time::Duration::from_secs(60);
/// A body that has gone on past this is held to [`RECEIVE_MIN_BYTES_PER_SECOND`]
/// (what it has received over the time it has taken): a sender that writes a
/// byte now and then keeps the disk's staging area and a slot of the share
/// for as long as the server lets it.
const RECEIVE_RATE_GRACE: std::time::Duration = std::time::Duration::from_secs(120);
const RECEIVE_MIN_BYTES_PER_SECOND: u64 = 8 * 1024;

/// Whether a body that has taken `elapsed` to bring `received` bytes is too
/// slow to keep waiting for.
fn is_too_slow(elapsed: std::time::Duration, received: u64) -> bool {
    elapsed > RECEIVE_RATE_GRACE && received < elapsed.as_secs().saturating_mul(RECEIVE_MIN_BYTES_PER_SECOND)
}

/// Write `body` to `path` as it arrives: the receive loop. Returns the
/// length; on an error what was written is the caller's to remove (a
/// [`Staged`] removes its own). A body that goes silent, or comes too slowly
/// for as long as it takes, is broken off
/// (open-research-priority-fixes-2026-10-26.md).
pub(crate) async fn write_stream<S, E>(
    mut body: S,
    path: &Path,
    mut cap: Cap<'_>,
    floor: &mut DiskFloor,
) -> Result<u64, ReceiveError>
where
    S: Stream<Item = Result<Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    let mut file = tokio::fs::File::create(path).await.map_err(io)?;
    let mut received: u64 = 0;
    let started = tokio::time::Instant::now();
    loop {
        let next = tokio::time::timeout(RECEIVE_IDLE, body.next())
            .await
            .map_err(|_| ReceiveError::Broken("the body stopped coming".to_string()))?;
        let Some(piece) = next else {
            break;
        };
        let piece = piece.map_err(|e| ReceiveError::Broken(e.to_string()))?;
        received += piece.len() as u64;
        if is_too_slow(started.elapsed(), received) {
            return Err(ReceiveError::Broken("the body is coming too slowly".to_string()));
        }
        if cap.max_bytes.is_some_and(|max| received > max) {
            return Err(ReceiveError::TooLarge);
        }
        if let Some(allowance) = cap.allowance.as_deref_mut() {
            match allowance.grow_to(received) {
                Ok(true) => {}
                Ok(false) => return Err(ReceiveError::AllowanceSpent),
                Err(error) => return Err(ReceiveError::Io(error.to_string())),
            }
        }
        floor.wrote(piece.len() as u64).map_err(|_| ReceiveError::DiskFull)?;
        file.write_all(&piece).await.map_err(io)?;
    }
    file.sync_all().await.map_err(io)?;
    Ok(received)
}

#[cfg(test)]
mod tests {
    use super::{Cap, ReceiveError, Staged};
    use bytes::Bytes;

    fn body(pieces: Vec<Result<&'static [u8], &'static str>>) -> impl futures::Stream<Item = Result<Bytes, String>> + Unpin {
        futures::stream::iter(pieces.into_iter().map(|piece| piece.map(Bytes::from_static).map_err(str::to_string)))
    }

    /// A body is broken off when it goes silent, or when it has gone on for
    /// long at a trickle; one that is fast, or slow only at first, is taken.
    #[tokio::test(start_paused = true)]
    async fn a_body_that_stalls_or_trickles_is_broken_off() {
        use futures::StreamExt;
        let stalled = futures::stream::iter([Ok::<_, String>(Bytes::from_static(b"1"))]).chain(futures::stream::pending());
        let error = Staged::receive(Box::pin(stalled), Cap::default()).await.unwrap_err();
        assert!(matches!(&error, ReceiveError::Broken(why) if why.contains("stopped")), "{error:?}");

        // A byte every 20 s: never silent for a minute, but a rate of 0.05 B/s.
        let trickle = futures::stream::unfold(0u32, |n| async move {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            Some((Ok::<_, String>(Bytes::from_static(b"x")), n + 1))
        });
        let error = Staged::receive(Box::pin(trickle), Cap::default()).await.unwrap_err();
        assert!(matches!(&error, ReceiveError::Broken(why) if why.contains("slowly")), "{error:?}");

        assert!(!super::is_too_slow(std::time::Duration::from_secs(100), 0), "the grace of a start");
        assert!(!super::is_too_slow(std::time::Duration::from_secs(600), 600 * 8 * 1024));
        assert!(super::is_too_slow(std::time::Duration::from_secs(600), 600 * 8 * 1024 - 1));
    }

    #[tokio::test]
    async fn a_body_is_taken_up_to_its_cap_and_goes_with_its_handle() {
        let staged = Staged::receive(body(vec![Ok(b"12345"), Ok(b"67890")]), Cap::at_most(10)).await.unwrap();
        assert_eq!((std::fs::read(staged.path()).unwrap(), staged.size()), (b"1234567890".to_vec(), 10));
        let dir = staged.path().parent().unwrap().to_path_buf();
        staged.discard().await;
        assert!(!dir.exists());

        // A refused body is dropped half written, and the drop removes it
        // on a blocking thread.
        let dropped = Staged::receive(body(vec![Ok(b"12")]), Cap::default()).await.unwrap();
        let dir = dropped.path().parent().unwrap().to_path_buf();
        drop(dropped);
        for _ in 0..100 {
            if !dir.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(!dir.exists());

        let refused = Staged::receive(body(vec![Ok(b"12345"), Ok(b"678901")]), Cap::at_most(10)).await.unwrap_err();
        assert_eq!(refused, ReceiveError::TooLarge);
        let broken = Staged::receive(body(vec![Ok(b"12"), Err("reset")]), Cap::default()).await.unwrap_err();
        assert_eq!(broken, ReceiveError::Broken("reset".to_string()));
    }

    #[tokio::test]
    async fn chunks_are_joined_in_order_and_a_missing_one_is_the_requests_fault() {
        let session = crate::common::disk_floor::upload_temp_root().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&session).unwrap();
        for (index, text) in ["a", "bc", "def"].iter().enumerate() {
            std::fs::write(session.join(index.to_string()), text).unwrap();
        }
        let joined = Staged::join_chunks(session.clone(), 3).await.unwrap();
        assert_eq!((std::fs::read(joined.path()).unwrap(), joined.size()), (b"abcdef".to_vec(), 6));
        let left: Vec<_> = std::fs::read_dir(&session).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(left, vec!["payload"], "each chunk went as it was joined");
        joined.discard().await;
        assert!(!session.exists());

        std::fs::create_dir_all(&session).unwrap();
        std::fs::write(session.join("0"), "whole").unwrap();
        let single = Staged::join_chunks(session.clone(), 1).await.unwrap();
        assert_eq!((std::fs::read(single.path()).unwrap(), single.size()), (b"whole".to_vec(), 5));
        single.discard().await;

        std::fs::create_dir_all(&session).unwrap();
        std::fs::write(session.join("0"), "a").unwrap();
        let missing = Staged::join_chunks(session.clone(), 2).await.unwrap_err();
        assert_eq!(missing, ReceiveError::Broken("chunk 1 is missing".to_string()));
    }
}

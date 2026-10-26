//! Reading an archive (ZIP, tar, gzip'd tar, LZH, 7z, RAR): its entries for
//! a listing, bounded in count, names and bytes read, and one entry's bytes
//! sent out in chunks, refused or cut past a limit. The archive routes of
//! `api::files` answer from these.

use std::io::Read;

#[derive(serde::Serialize, serde::Deserialize)]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub last_modified: Option<String>,
    /// The entry's content needs a password. Only ZIP sets it: its name, size
    /// and date are still listed from the central directory, but extracting
    /// it is refused.
    #[serde(skip_serializing_if = "std::ops::Not::not", default)]
    pub encrypted: bool,
}

/// The most entries an archive listing returns, and the most name bytes in
/// them; past either the listing stops and says so (`X-Archive-Truncated`).
const ARCHIVE_LIST_MAX_ENTRIES: usize = 10_000;

const ARCHIVE_LIST_MAX_NAME_BYTES: usize = 8 * 1024 * 1024;

/// The longest name listed; a longer one is cut (a tar's GNU long name can be
/// as long as the archive).
const ARCHIVE_LIST_MAX_NAME: usize = 4096;

/// The most a listing reads through a tar after decompression. A tar lists
/// only by reading past every entry, and compression lets a small file stand
/// for far more: the whole stream was decompressed for one listing, with no
/// end even after the request went away (security-review-2026-10-06.md SR-28).
pub const ARCHIVE_LIST_MAX_READ: u64 = 256 * 1024 * 1024;

/// The entries of an archive, and whether a limit cut the list short.
#[derive(Default)]
pub struct ArchiveListing {
    pub entries: Vec<ArchiveEntry>,
    name_bytes: usize,
    pub truncated: bool,
    /// Set when the request went away: the listing stops (SD-1).
    cancel: crate::common::heavy_read::Cancel,
}

impl ArchiveListing {
    /// Add an entry named `name` (raw bytes, cut at [`ARCHIVE_LIST_MAX_NAME`]);
    /// `false` once the listing is full, which marks it truncated.
    pub(in crate::common) fn push(&mut self, name: &[u8], size: u64, is_dir: bool, last_modified: Option<String>, encrypted: bool) -> bool {
        let name = &name[..name.len().min(ARCHIVE_LIST_MAX_NAME)];
        if self.cancel.is_cancelled()
            || self.entries.len() >= ARCHIVE_LIST_MAX_ENTRIES
            || self.name_bytes + name.len() > ARCHIVE_LIST_MAX_NAME_BYTES
        {
            self.truncated = true;
            return false;
        }
        self.name_bytes += name.len();
        self.entries.push(ArchiveEntry {
            name: String::from_utf8_lossy(name).into_owned(),
            size,
            is_dir,
            last_modified,
            encrypted,
        });
        true
    }
}

/// A listing as the parser helper prints it (`common::parse_run`) and the
/// backend reads it back: the entries, and whether a limit cut them short.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct HelperListing {
    pub entries: Vec<ArchiveEntry>,
    #[serde(default)]
    pub truncated: bool,
}

impl ArchiveListing {
    /// What the helper prints of this listing.
    pub(in crate::common) fn into_answer(self) -> HelperListing {
        HelperListing { entries: self.entries, truncated: self.truncated }
    }

    /// The entries a helper listed, added as the backend's own limits allow
    /// (a listing that stops when the request goes away stops here too).
    fn take_answer(&mut self, answer: HelperListing) {
        for entry in answer.entries {
            if !self.push(entry.name.as_bytes(), entry.size, entry.is_dir, entry.last_modified, entry.encrypted) {
                return;
            }
        }
        if answer.truncated {
            self.truncated = true;
        }
    }
}

/// Reads at most `left` bytes of `inner`, then reports the end, setting `cut`
/// if there was more. Seeks pass through uncounted: a seek skips the bytes it
/// would otherwise read. Once `cancel` is set (the request is gone) a read
/// fails, so the decompression under it stops instead of running to the limit
/// for nobody (SD-1).
struct CappedReader<'a, R> {
    inner: R,
    left: u64,
    cut: &'a std::cell::Cell<bool>,
    cancel: crate::common::heavy_read::Cancel,
}

impl<'a, R> CappedReader<'a, R> {
    fn new(inner: R, left: u64, cut: &'a std::cell::Cell<bool>, cancel: &crate::common::heavy_read::Cancel) -> Self {
        Self { inner, left, cut, cancel: cancel.clone() }
    }
}

impl<R: std::io::Read> std::io::Read for CappedReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "the request went away"));
        }
        if self.left == 0 {
            let mut probe = [0u8; 1];
            if self.inner.read(&mut probe)? > 0 {
                self.cut.set(true);
            }
            return Ok(0);
        }
        let room = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..room])?;
        self.left -= read as u64;
        Ok(read)
    }
}

impl<R: std::io::Seek> std::io::Seek for CappedReader<'_, R> {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.inner.seek(pos)
    }
}

/// Lists a ZIP from its central directory without decrypting anything:
/// `by_index` refuses an encrypted entry, which used to fail the whole listing.
/// `by_index_raw` reads the same name, size and date.
pub fn list_zip_entries<R: std::io::Read + std::io::Seek>(
    reader: R,
    listing: &mut ArchiveListing,
) -> Result<(), String> {
    let mut archive = crate::common::zip_open::open(reader)?;
    for i in 0..archive.len() {
        let file = archive.by_index_raw(i).map_err(|e| e.to_string())?;
        let last_modified = file.last_modified().map(|d| d.to_string());
        if !listing.push(file.name().as_bytes(), file.size(), file.is_dir(), last_modified, file.encrypted()) {
            break;
        }
    }
    Ok(())
}

/// The entries of a tar, until the end, a listing limit, or the read limit
/// (`cut`, set by the [`CappedReader`] under `entries`).
fn list_tar_entries<R: std::io::Read>(
    entries: tar::Entries<'_, R>,
    cut: &std::cell::Cell<bool>,
    listing: &mut ArchiveListing,
) -> Result<(), String> {
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            // The read limit ends the stream mid-entry.
            Err(_) if cut.get() => break,
            Err(e) => return Err(e.to_string()),
        };
        let header = entry.header();
        let last_modified = header.mtime().ok().map(|t| t.to_string());
        let is_dir = header.entry_type().is_dir();
        if !listing.push(&entry.path_bytes(), entry.size(), is_dir, last_modified, false) {
            break;
        }
    }
    if cut.get() {
        listing.truncated = true;
    }
    Ok(())
}

/// The listing of the archive at `path`, by the format its `filename`
/// (lowercased) names, reading at most `max_read` bytes through a tar, and
/// stopping early once `cancel` is set.
pub fn list_archive(
    path: &std::path::Path,
    filename: &str,
    max_read: u64,
    cancel: &crate::common::heavy_read::Cancel,
) -> Result<ArchiveListing, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut listing = ArchiveListing { cancel: cancel.clone(), ..ArchiveListing::default() };
    let cut = std::cell::Cell::new(false);

    if is_zip_container(filename) {
        list_zip_entries(file, &mut listing)?;
    } else if filename.ends_with(".tar.gz") || filename.ends_with(".tgz") {
        let mut archive = tar::Archive::new(CappedReader::new(flate2::read::GzDecoder::new(file), max_read, &cut, cancel));
        list_tar_entries(archive.entries().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".tar") {
        // Seeks past each entry's data instead of reading it.
        let mut archive = tar::Archive::new(CappedReader::new(file, max_read, &cut, cancel));
        list_tar_entries(archive.entries_with_seek().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".lzh") || filename.ends_with(".lha") {
        let mut reader = std::io::BufReader::new(file);
        // delharc::LhaError is generic, use std::io::Error as the generic argument
        while let Some(header) = delharc::LhaHeader::read(&mut reader)
            .map_err(|e: delharc::LhaError<std::io::Error>| e.to_string())?
        {
            let name = header.parse_pathname_to_str();
            let last_modified = Some(header.last_modified.to_string());
            if !listing.push(name.as_bytes(), header.original_size, header.is_directory(), last_modified, false) {
                break;
            }
        }
    } else if filename.ends_with(".rar") || filename.ends_with(".cbr") {
        // libunrar is C: it reads the file in the parser helper, as the
        // converter user (open-research-priority-fixes-2026-10-26.md).
        let answer = crate::common::parse_helper::list(crate::common::parse_run::command::RAR_LIST, path)?;
        listing.take_answer(answer);
    } else if filename.ends_with(".7z") || filename.ends_with(".cb7") {
        // The header is read (never decoded past its limits) by one function
        // for every 7z (SD-2), in the parser helper too.
        let answer = crate::common::parse_helper::list(crate::common::parse_run::command::SEVENZ_LIST, path)?;
        listing.take_answer(answer);
    } else if filename.ends_with(".tar.bz2")
        || filename.ends_with(".tbz2")
        || filename.ends_with(".bz2")
    {
        let mut archive = tar::Archive::new(CappedReader::new(bzip2::read::BzDecoder::new(file), max_read, &cut, cancel));
        list_tar_entries(archive.entries().map_err(|e| e.to_string())?, &cut, &mut listing)?;
    } else if filename.ends_with(".cab") {
        let cabinet = cab::Cabinet::new(file).map_err(|e| e.to_string())?;
        'folders: for folder in cabinet.folder_entries() {
            for file in folder.file_entries() {
                if !listing.push(file.name().as_bytes(), file.uncompressed_size() as u64, false, None, false) {
                    break 'folders;
                }
            }
        }
    } else {
        return Err("Unsupported archive format".to_string());
    }
    Ok(listing)
}

/// security-review-2026-10-06.md SR-28: a listing stops at its limits and
/// says it did.
#[cfg(test)]
mod archive_listing_limit_tests {
    use super::*;
    use crate::common::heavy_read::Cancel;
    use std::io::Read;

    fn tar_gz(path: &std::path::Path, entries: &[(&str, usize)]) {
        let file = std::fs::File::create(path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        for (name, size) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(*size as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, name, std::io::repeat(0).take(*size as u64)).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap();
    }

    fn scratch() -> crate::common::scratch::ScratchPath {
        crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-archive-limits").unwrap()
    }

    #[test]
    fn a_listing_stops_at_the_entry_limit() {
        let dir = scratch();
        let path = dir.path().join("many.tar.gz");
        let names: Vec<String> = (0..=ARCHIVE_LIST_MAX_ENTRIES).map(|n| format!("f{n}")).collect();
        let entries: Vec<(&str, usize)> = names.iter().map(|name| (name.as_str(), 0)).collect();
        tar_gz(&path, &entries);
        let listing = list_archive(&path, "many.tar.gz", ARCHIVE_LIST_MAX_READ, &Cancel::default()).unwrap();
        assert_eq!(listing.entries.len(), ARCHIVE_LIST_MAX_ENTRIES);
        assert!(listing.truncated);
    }

    /// A megabyte of zeros compresses to almost nothing; the listing reads
    /// no further than its limit through it, and lists what came before.
    #[test]
    fn a_listing_stops_at_the_read_limit() {
        let dir = scratch();
        let path = dir.path().join("bomb.tar.gz");
        tar_gz(&path, &[("first", 10), ("zeros", 1024 * 1024), ("after", 10)]);
        let listing = list_archive(&path, "bomb.tar.gz", 64 * 1024, &Cancel::default()).unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["first", "zeros"]);
        assert!(listing.truncated);

        let whole = list_archive(&path, "bomb.tar.gz", ARCHIVE_LIST_MAX_READ, &Cancel::default()).unwrap();
        assert_eq!(whole.entries.len(), 3);
        assert!(!whole.truncated);
    }

    /// An uncompressed tar is listed by seeking past each entry's data, so a
    /// large entry does not count against the read limit.
    #[test]
    fn a_plain_tar_seeks_past_its_data() {
        let dir = scratch();
        let path = dir.path().join("plain.tar");
        let mut builder = tar::Builder::new(std::fs::File::create(&path).unwrap());
        for (name, size) in [("big", 1024 * 1024u64), ("next", 1)] {
            let mut header = tar::Header::new_gnu();
            header.set_size(size);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, name, std::io::repeat(0).take(size)).unwrap();
        }
        builder.into_inner().unwrap();
        let listing = list_archive(&path, "plain.tar", 64 * 1024, &Cancel::default()).unwrap();
        assert_eq!(listing.entries.len(), 2);
        assert!(!listing.truncated);
    }

    /// SD-1: a listing told to stop reads no further, even through a stream
    /// that has no end, and one told before it starts lists nothing.
    #[test]
    fn a_cancelled_listing_stops_reading() {
        let cancel = Cancel::default();
        let cut = std::cell::Cell::new(false);
        let mut reader = CappedReader::new(std::io::repeat(1), u64::MAX, &cut, &cancel);
        let mut buf = [0u8; 16];
        assert_eq!(reader.read(&mut buf).unwrap(), 16);
        let guard = cancel.on_drop();
        drop(guard);
        assert_eq!(reader.read(&mut buf).unwrap_err().kind(), std::io::ErrorKind::Interrupted);

        let dir = scratch();
        let path = dir.path().join("many.tar.gz");
        tar_gz(&path, &[("a", 1), ("b", 1)]);
        let listing = list_archive(&path, "many.tar.gz", ARCHIVE_LIST_MAX_READ, &cancel);
        // Told before it began: no entries come out (an error or a cut list).
        assert!(listing.map(|listing| listing.entries.is_empty()).unwrap_or(true));
    }

    /// SD-1: the thread that lists goes on holding the slot and stops itself
    /// when the handler's future is dropped (the client hung up); the slot
    /// came back only when the thread ended.
    #[tokio::test]
    async fn a_dropped_request_stops_the_listing_thread() {
        let cancel = Cancel::default();
        let (ended_tx, ended_rx) = std::sync::mpsc::channel();
        let job_cancel = cancel.clone();
        let handler = async move {
            let _stop_when_dropped = job_cancel.on_drop();
            let job_cancel = job_cancel.clone();
            tokio::task::spawn_blocking(move || {
                let cut = std::cell::Cell::new(false);
                let mut reader = CappedReader::new(std::io::repeat(1), u64::MAX, &cut, &job_cancel);
                let mut buf = vec![0u8; 64 * 1024];
                while reader.read(&mut buf).is_ok() {}
                let _ = ended_tx.send(());
            })
            .await
            .unwrap();
        };
        // The client goes away while the thread is reading.
        assert!(tokio::time::timeout(std::time::Duration::from_millis(100), handler).await.is_err());
        ended_rx.recv_timeout(std::time::Duration::from_secs(10)).expect("the thread stopped");
        assert!(cancel.is_cancelled());
    }

    #[test]
    fn a_long_name_is_cut() {
        let mut listing = ArchiveListing::default();
        assert!(listing.push(&vec![b'a'; ARCHIVE_LIST_MAX_NAME * 4], 0, false, None, false));
        assert_eq!(listing.entries[0].name.len(), ARCHIVE_LIST_MAX_NAME);
    }
}

/// Formats whose container is a plain ZIP (comics, painting apps, design apps, iWork).
pub fn is_zip_container(filename: &str) -> bool {
    [
        ".zip",
        ".osz",
        ".cbz",
        ".kra",
        ".ora",
        ".sketch",
        ".xd",
        ".procreate",
        ".pages",
        ".numbers",
        ".key",
    ]
    .iter()
    .any(|ext| filename.ends_with(ext))
}

/// Largest single archive entry that may be extracted into memory for
/// preview (`FS_ARCHIVE_EXTRACT_MAX_BYTES`, default 256 MiB). Protects
/// against "zip bombs": a few KiB of compressed input expanding to gigabytes.
pub fn archive_extract_max_bytes() -> u64 {
    crate::common::env::env_positive_u64("FS_ARCHIVE_EXTRACT_MAX_BYTES", 256 * 1024 * 1024)
}

pub const ARCHIVE_ENTRY_TOO_LARGE: &str = "ENTRY_TOO_LARGE";

pub const ARCHIVE_ENTRY_ENCRYPTED: &str = "ENTRY_ENCRYPTED";

pub const ARCHIVE_SKIP_TOO_LARGE: &str = "SKIP_TOO_LARGE";

/// The most a solid archive (RAR, 7z) may decompress to reach the entry asked
/// for.
pub const ARCHIVE_SOLID_SKIP_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// Bytes per chunk of an archive entry on its way out, and chunks in flight.
/// An entry is never held whole: at most this much waits for a slow client.
pub const ARCHIVE_STREAM_CHUNK: usize = 64 * 1024;

pub const ARCHIVE_STREAM_CHUNKS_IN_FLIGHT: usize = 8;

/// Where an archive entry goes as it is decompressed. Entries used to be read
/// whole into memory - up to the limit, 256 MiB by default, per request, with
/// no bound on requests at once, and a share link reaches this without an
/// account (security-review-2026-10-07.md SC-2). Now the first word says
/// whether the entry was found, fits and reads, and its bytes follow in
/// chunks through a small channel: the reader waits while the client is not
/// reading and stops when the client goes away.
pub struct ArchiveEntrySink {
    pub head: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    pub chunks: crate::common::heavy_read::Outlet,
    pub limit: u64,
}

impl ArchiveEntrySink {
    /// Send `reader` out, refusing an entry declared larger than the limit
    /// before anything is sent and cutting one that turns out larger. The
    /// first chunk is read before the answer starts, so an entry that does
    /// not read at all is still an error status.
    pub fn send<R: Read>(&mut self, mut reader: R, declared_size: Option<u64>) -> Result<(), String> {
        if declared_size.is_some_and(|size| size > self.limit) {
            return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
        }
        let mut sent = 0u64;
        let mut buf = vec![0u8; ARCHIVE_STREAM_CHUNK];
        loop {
            let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
            sent += n as u64;
            if sent > self.limit {
                return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
            }
            if let Some(head) = self.head.take() {
                if head.send(Ok(())).is_err() {
                    return Ok(());
                }
            }
            if n == 0 {
                return Ok(());
            }
            // Waits for the client to take a chunk, but not for ever: a client
            // that holds the connection and reads nothing used to keep this
            // thread, and its slot, until it left (SD-6). The stream is
            // broken in that case, so the client sees a failed download.
            match self.chunks.send(bytes::Bytes::copy_from_slice(&buf[..n])) {
                crate::common::heavy_read::Sent::Taken => {}
                crate::common::heavy_read::Sent::Gone | crate::common::heavy_read::Sent::Stalled => {
                    return Ok(());
                }
            }
        }
    }

    /// Whether the client has gone away, for work that goes on between
    /// sends (reading past entries to reach the one asked for).
    fn client_is_gone(&self) -> bool {
        self.chunks.is_gone() || self.head.as_ref().is_some_and(|head| head.is_closed())
    }

    /// The end of the extraction: an error before the first byte becomes the
    /// answer's status; one after it breaks the stream, so the client sees a
    /// failed download rather than a short file.
    pub fn finish(mut self, result: Result<(), String>) {
        match (self.head.take(), result) {
            (Some(head), Err(error)) => {
                let _ = head.send(Err(error));
            }
            (Some(head), Ok(())) => {
                let _ = head.send(Err("FILE_NOT_FOUND: no entry was sent".to_string()));
            }
            (None, Err(error)) => {
                let _ = self.chunks.send_error(std::io::Error::other(error));
            }
            (None, Ok(())) => {}
        }
    }
}

/// Whether the entry of a ZIP with this method is decompressed by Rust code
/// (so by the backend's own process); the others go to the parser helper.
fn read_in_process(method: zip::CompressionMethod) -> bool {
    matches!(method, zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated | zip::CompressionMethod::Deflate64)
}

/// Send the entry `target_path` of the 7z in `file` to `sink`.
///
/// The header is read by [`crate::common::sevenz_open::read`] and the block of
/// the entry is checked before it is decoded, so a file that declares a
/// header or a dictionary of gigabytes is refused (SD-2). Only the block the
/// entry is in is decoded, by one thread. The entries in front of it in the
/// block are decoded and dropped, up to `skip_max` bytes: the decoder is one
/// stream through the block, and an entry that was not read left the next one
/// reading from the wrong place (the second file of a solid archive failed its
/// check).
pub fn extract_sevenz_entry(
    mut file: std::fs::File,
    target_path: &str,
    sink: &mut ArchiveEntrySink,
    skip_max: u64,
) -> Result<(), String> {
    let archive = crate::common::sevenz_open::read(&mut file)?;
    let Some(file_index) = archive.files.iter().position(|entry| entry.name() == target_path) else {
        return Err(format!("FILE_NOT_FOUND: {}", target_path));
    };
    let entry = &archive.files[file_index];
    if entry.size() > sink.limit {
        return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
    }
    let block_index = archive
        .stream_map
        .file_block_index
        .get(file_index)
        .copied()
        .flatten()
        .filter(|_| entry.has_stream && entry.size() > 0);
    let Some(block_index) = block_index else {
        // A directory or an empty file has no data to decode.
        return sink.send(std::io::empty(), Some(0));
    };
    crate::common::sevenz_open::check_block(&archive, block_index)?;

    let password = sevenz_rust2::Password::empty();
    let mut sent: Option<Result<(), String>> = None;
    let mut stopped: Option<String> = None;
    let mut skipped = 0u64;
    sevenz_rust2::BlockDecoder::new(1, block_index, &archive, &password, &mut file)
        .for_each_entries(&mut |current, reader| {
            if std::ptr::eq(current, entry) {
                sent = Some(sink.send(reader, Some(entry.size())));
                return Ok(false);
            }
            let mut buffer = vec![0u8; ARCHIVE_STREAM_CHUNK];
            loop {
                if sink.client_is_gone() {
                    stopped = Some("the client went away".to_string());
                    return Ok(false);
                }
                let read = reader.read(&mut buffer)?;
                if read == 0 {
                    return Ok(true);
                }
                skipped += read as u64;
                if skipped > skip_max {
                    stopped = Some(ARCHIVE_SKIP_TOO_LARGE.to_string());
                    return Ok(false);
                }
            }
        })
        .map_err(|e| e.to_string())?;
    if let Some(reason) = stopped {
        return Err(reason);
    }
    sent.unwrap_or_else(|| Err(format!("FILE_NOT_FOUND: {}", target_path)))
}

/// Find `target_path` in the archive at `physical_path` and send it to `sink`.
pub fn extract_archive_entry(
    physical_path: &std::path::Path,
    filename: &str,
    target_path: &str,
    sink: &mut ArchiveEntrySink,
) -> Result<(), String> {
    let file = std::fs::File::open(physical_path).map_err(|e| e.to_string())?;

    if is_zip_container(filename) {
        let mut archive = crate::common::zip_open::open(file)?;
        // An entry that a C library decompresses (zstd, bzip2, xz...) is
        // decompressed in the parser helper; the stored, deflate and deflate64
        // entries are read here, by Rust code (open-research-priority-fixes-2026-10-26.md).
        let method = archive.index_for_name(target_path).and_then(|index| archive.by_index_raw(index).ok().map(|entry| entry.compression()));
        if method.is_some_and(|method| !read_in_process(method)) {
            let bytes = crate::common::parse_helper::zip_entry(physical_path, target_path, sink.limit)?;
            let declared = bytes.len() as u64;
            return sink.send(std::io::Cursor::new(bytes), Some(declared));
        }
        let entry = match archive.by_name(target_path) {
            Ok(e) => e,
            Err(zip::result::ZipError::FileNotFound) => {
                return Err(format!("FILE_NOT_FOUND: {}", target_path))
            }
            Err(zip::result::ZipError::UnsupportedArchive(reason))
                if reason == zip::result::ZipError::PASSWORD_REQUIRED =>
            {
                return Err(ARCHIVE_ENTRY_ENCRYPTED.to_string())
            }
            Err(e) => return Err(e.to_string()),
        };
        let declared = entry.size();
        sink.send(entry, Some(declared))
    } else if filename.ends_with(".7z") || filename.ends_with(".cb7") {
        extract_sevenz_entry(file, target_path, sink, ARCHIVE_SOLID_SKIP_MAX_BYTES)
    } else if filename.ends_with(".rar") || filename.ends_with(".cbr") {
        // libunrar is C: the entry is unpacked in the parser helper, whole,
        // within the limit (a solid archive is not dug through past the
        // skip budget, SD-6).
        let data = crate::common::parse_helper::rar_entry(physical_path, target_path, sink.limit, ARCHIVE_SOLID_SKIP_MAX_BYTES)?;
        let declared = data.len() as u64;
        sink.send(std::io::Cursor::new(data), Some(declared))
    } else {
        Err("Archive extraction not supported for this format".to_string())
    }
}

#[cfg(test)]
mod sevenz_reader_tests {
    use super::*;

    const TWO_FILES: &[u8] = include_bytes!("../common/sevenz_fixtures/two_files_with_content_lzma.7z");

    /// What the handler does for a 7z: the entry goes out through a sink, the
    /// reader on this thread.
    fn extract(path: &std::path::Path, entry: &str, limit: u64, skip_max: u64) -> (Result<(), String>, Vec<u8>) {
        let (head_tx, head_rx) = tokio::sync::oneshot::channel();
        let (outlet, mut chunks) = crate::common::heavy_read::outlet(64, std::time::Duration::from_secs(30));
        let (path, entry) = (path.to_path_buf(), entry.to_string());
        let worker = std::thread::spawn(move || {
            let mut sink = ArchiveEntrySink { head: Some(head_tx), chunks: outlet, limit };
            let file = std::fs::File::open(&path).unwrap();
            let result = extract_sevenz_entry(file, &entry, &mut sink, skip_max);
            sink.finish(result);
        });
        let head = head_rx.blocking_recv().unwrap();
        let mut body = Vec::new();
        while let Some(chunk) = futures::executor::block_on(futures::StreamExt::next(&mut chunks)) {
            if let Ok(bytes) = chunk {
                body.extend_from_slice(&bytes);
            }
        }
        worker.join().unwrap();
        (head, body)
    }

    fn fixture() -> crate::common::scratch::ScratchPath {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-7z-fixture").unwrap();
        std::fs::write(dir.path().join("two.7z"), TWO_FILES).unwrap();
        dir
    }

    /// SD-2: the listing and the extraction read the archive through
    /// `sevenz_open`, and the second file of a solid block comes out right
    /// (the first is decoded and dropped on the way).
    #[test]
    fn a_solid_archive_lists_and_extracts_every_entry() {
        let dir = fixture();
        let path = dir.path().join("two.7z");
        let listing =
            list_archive(&path, "two.7z", ARCHIVE_LIST_MAX_READ, &crate::common::heavy_read::Cancel::default())
                .unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["file1.txt", "file2.txt"]);

        let (head, body) = extract(&path, "file1.txt", 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"file one content\n".to_vec()));
        let (head, body) = extract(&path, "file2.txt", 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"file two content\n".to_vec()));
        let (head, _) = extract(&path, "missing.txt", 1 << 20, u64::MAX);
        assert!(head.unwrap_err().starts_with("FILE_NOT_FOUND:"));
        let (head, body) = extract(&path, "file1.txt", 4, u64::MAX);
        assert_eq!(head, Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
        assert!(body.is_empty());
    }

    /// SD-6/SD-2: what has to be decoded to reach an entry is bounded.
    #[test]
    fn what_a_solid_block_decodes_on_the_way_is_bounded() {
        let dir = fixture();
        let path = dir.path().join("two.7z");
        // file1.txt is 17 bytes, in front of file2.txt.
        let (head, body) = extract(&path, "file2.txt", 1 << 20, 16);
        assert_eq!(head, Err(ARCHIVE_SKIP_TOO_LARGE.to_string()));
        assert!(body.is_empty());
        let (head, _) = extract(&path, "file2.txt", 1 << 20, 17);
        assert_eq!(head, Ok(()));
    }

    /// A 7z whose start header declares a next header of 64 MiB is refused by
    /// the listing, before anything is allocated for it.
    #[test]
    fn a_7z_that_declares_a_huge_header_is_not_listed() {
        let dir = fixture();
        let path = dir.path().join("bomb.7z");
        let mut start = Vec::new();
        start.extend(0u64.to_le_bytes());
        start.extend((64u64 << 20).to_le_bytes());
        start.extend(0u32.to_le_bytes());
        let mut crc = flate2::Crc::new();
        crc.update(&start);
        let mut bytes = vec![0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0, 4];
        bytes.extend(crc.sum().to_le_bytes());
        bytes.extend(&start);
        std::fs::write(&path, &bytes).unwrap();
        let error = list_archive(&path, "bomb.7z", ARCHIVE_LIST_MAX_READ, &crate::common::heavy_read::Cancel::default())
            .err()
            .expect("refused");
        assert!(error.contains("header is"), "{error}");
    }

    /// The same flow with an archive built by the real 7z tool, where it is
    /// installed.
    #[test]
    fn lists_and_reads_a_real_archive() {
        let have_7z = std::process::Command::new("7z")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok();
        if !have_7z {
            eprintln!("skipping: 7z is not installed");
            return;
        }
        let dir = std::env::temp_dir().join(format!(
            "rag-7z-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("hello.txt"), b"hello seven zip").unwrap();
        std::fs::write(dir.join("nested.txt"), b"nested entry").unwrap();
        let archive = dir.join("sample.7z");
        let built = std::process::Command::new("7z")
            .args(["a", "-bso0", "-bsp0"])
            .arg(&archive)
            .arg(dir.join("hello.txt"))
            .arg(dir.join("nested.txt"))
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        assert!(built, "7z failed to build the fixture");

        let listing = list_archive(
            &archive,
            "sample.7z",
            ARCHIVE_LIST_MAX_READ,
            &crate::common::heavy_read::Cancel::default(),
        )
        .unwrap();
        let names: Vec<String> = listing.entries.iter().map(|entry| entry.name.clone()).collect();
        assert!(
            names.iter().any(|name| name.ends_with("hello.txt")),
            "listing missed hello.txt: {names:?}"
        );
        let target = names.iter().find(|name| name.ends_with("hello.txt")).cloned().unwrap();
        let (head, body) = extract(&archive, &target, 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"hello seven zip".to_vec()));
        let nested = names.iter().find(|name| name.ends_with("nested.txt")).cloned().unwrap();
        let (head, body) = extract(&archive, &nested, 1 << 20, u64::MAX);
        assert_eq!((head, body), (Ok(()), b"nested entry".to_vec()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

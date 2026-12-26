//! A ZIP download: which files a selection brings (the folders walked with
//! the reader's visibility, bounded in files and bytes), their names inside
//! the archive, and the archive written as the client reads it. The
//! download routes are `api::download`.

use crate::common::inode::FileKind;
use crate::services::access::check_visible;
use crate::services::context::AppContext;
use std::io::Write;
use zip::write::SimpleFileOptions;

/// Why a selection is not one ZIP.
#[derive(Debug)]
pub enum ZipRefusal {
    /// More files or bytes than one archive takes.
    TooMuch { max_files: usize, max_bytes: u64 },
    Store(String),
}

impl std::fmt::Display for ZipRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooMuch { max_files, max_bytes } => write!(
                f,
                "Too much for one ZIP (at most {max_files} files and {} MiB); download fewer folders at a time",
                max_bytes >> 20
            ),
            Self::Store(why) => write!(f, "{why}"),
        }
    }
}

/// Most files one ZIP download may hold, and their total size. The files
/// were collected with no bound, by walking the whole tree below the chosen
/// folders on the async runtime (PA-202).
const ZIP_MAX_FILES: usize = 50_000;

/// Most items (files and folders) one ZIP download may be asked for. Each is
/// resolved with its own lookups before the file count limit is reached, and a
/// request body of 1 MiB holds tens of thousands of them.
pub const ZIP_MAX_SELECTION: usize = 10_000;

const ZIP_MAX_BYTES: u64 = 64 * 1024 * 1024 * 1024;

/// What a ZIP download collects so far, against its bounds.
pub(crate) struct ZipCollection {
    pub(crate) entries: Vec<(String, String)>,
    pub(crate) bytes: u64,
    pub(crate) max_files: usize,
    pub(crate) max_bytes: u64,
}

impl ZipCollection {
    fn add(&mut self, path: String, inode: &crate::common::inode::Inode) -> Result<(), ZipRefusal> {
        self.bytes = self.bytes.saturating_add(inode.size);
        if self.entries.len() >= self.max_files || self.bytes > self.max_bytes {
            return Err(self.too_large());
        }
        self.entries.push((path, inode.file_uuid.clone()));
        Ok(())
    }

    fn too_large(&self) -> ZipRefusal {
        ZipRefusal::TooMuch { max_files: self.max_files, max_bytes: self.max_bytes }
    }
}

/// The `(archive path, file uuid)` entries of a ZIP of `roots`: each is an
/// inode and the path it takes in the archive (its name when `None`). A
/// folder brings every file below it that `uid` can see. Synchronous and
/// bounded (`ZIP_MAX_FILES` / `ZIP_MAX_BYTES`): run it on a blocking thread.
pub fn collect_zip_entries(
    state: &AppContext,
    roots: &[(u64, Option<String>)],
    uid: u32,
) -> Result<Vec<(String, String)>, ZipRefusal> {
    collect_zip_entries_within(state, roots, uid, ZIP_MAX_FILES, ZIP_MAX_BYTES)
}

fn collect_zip_entries_within(
    state: &AppContext,
    roots: &[(u64, Option<String>)],
    uid: u32,
    max_files: usize,
    max_bytes: u64,
) -> Result<Vec<(String, String)>, ZipRefusal> {
    let mut collection = ZipCollection { entries: Vec::new(), bytes: 0, max_files, max_bytes };
    for (ino, path) in roots {
        let Ok(Some(inode)) = state.metadata.get_inode(*ino) else {
            continue;
        };
        if !check_visible(state, &inode, uid) {
            continue;
        }
        let path = path.clone().unwrap_or_else(|| inode.name.clone());
        match inode.kind {
            FileKind::Directory => collect_directory(state, &inode, &path, uid, &mut collection)?,
            FileKind::File => collection.add(path, &inode)?,
            _ => {} // Symlinks and the like are not archived.
        }
    }
    Ok(collection.entries)
}

/// Every visible file below `dir`, as `prefix/<path below dir>`: from one
/// query of the files below it and one batch of their inodes, where the
/// backend has that query; otherwise by walking the tree.
fn collect_directory(
    state: &AppContext,
    dir: &crate::common::inode::Inode,
    prefix: &str,
    uid: u32,
    collection: &mut ZipCollection,
) -> Result<(), ZipRefusal> {
    let internal = |error: Box<dyn std::error::Error + Send + Sync>| {
        ZipRefusal::Store(error.to_string())
    };
    // Files the user cannot see do not count against the limit, but reading
    // them is work too: bounded at a few times the limit.
    let scan_limit = (collection.max_files - collection.entries.len()).saturating_mul(4);
    let Some(files) = state
        .metadata
        .list_descendant_files(dir.id, scan_limit + 1)
        .map_err(internal)?
    else {
        return walk_directory(state, dir.id, prefix, uid, collection);
    };
    if files.len() > scan_limit {
        return Err(collection.too_large());
    }
    let dir_path = state.metadata.get_path(dir.id).map_err(internal)?.unwrap_or_default();
    let below = format!("{}/", dir_path.trim_end_matches('/'));
    let mut inodes = std::collections::HashMap::with_capacity(files.len());
    for chunk in files.chunks(512) {
        let inos: Vec<u64> = chunk.iter().map(|file| file.ino).collect();
        for inode in state.metadata.get_inodes(&inos).map_err(internal)? {
            inodes.insert(inode.id, inode);
        }
    }
    for file in files {
        let Some(inode) = inodes.get(&file.ino) else {
            continue;
        };
        if !check_visible(state, inode, uid) {
            continue;
        }
        let relative = file.path.strip_prefix(&below).unwrap_or(&inode.name);
        collection.add(format!("{prefix}/{relative}"), inode)?;
    }
    Ok(())
}

/// The walk for backends without the descendant query (and the folders
/// that only hold mount points), under the same bounds. A work list, not a
/// call per folder, in the order the calls would have taken (SE-54).
pub(crate) fn walk_directory(
    state: &AppContext,
    ino: u64,
    prefix: &str,
    uid: u32,
    collection: &mut ZipCollection,
) -> Result<(), ZipRefusal> {
    // Entries to visit, the next one last.
    let mut work: Vec<(u64, String)> = Vec::new();
    let push_entries = |work: &mut Vec<(u64, String)>, folder: u64, prefix: &str| {
        let entries = state.metadata.readdir(folder).unwrap_or_default();
        work.extend(
            entries
                .into_iter()
                .rev()
                .map(|entry| (entry.ino, format!("{prefix}/{}", entry.name))),
        );
    };
    push_entries(&mut work, ino, prefix);
    while let Some((entry_ino, path)) = work.pop() {
        let Ok(Some(child)) = state.metadata.get_inode(entry_ino) else {
            continue;
        };
        if !check_visible(state, &child, uid) {
            continue;
        }
        match child.kind {
            FileKind::Directory => push_entries(&mut work, child.id, &path),
            FileKind::File => collection.add(path, &child)?,
            _ => {}
        }
    }
    Ok(())
}

/// The size of the pieces a body goes out in: what the ZIP writer thread hands
/// to the HTTP response, and what [`file_chunks`] reads.
pub const STREAM_CHUNK: usize = 256 * 1024;

/// The bytes of an open file as a body's stream, [`STREAM_CHUNK`] at a time.
/// `ReaderStream`'s own default is 4 KiB, and each piece of a file is a trip
/// to the blocking pool: a quarter of a million of them for 1 GiB
/// (project-review-fixes-2026-12-26.md). `length`, where it is known, keeps a
/// small file's buffer to its size.
pub fn file_chunks<R: tokio::io::AsyncRead>(reader: R, length: Option<u64>) -> tokio_util::io::ReaderStream<R> {
    let capacity = length.map_or(STREAM_CHUNK, |length| length.clamp(1, STREAM_CHUNK as u64) as usize);
    tokio_util::io::ReaderStream::with_capacity(reader, capacity)
}

/// Chunks the ZIP writer may run ahead of the client.
pub const ZIP_STREAM_CHUNKS_IN_FLIGHT: usize = 4;

/// `Write` adapter that forwards buffered chunks to the response body channel.
/// Runs on the blocking thread that drives the `ZipWriter`; if the client
/// disconnects the channel closes and the next write fails, which stops the
/// archive early instead of building it for nobody. A client that stays
/// connected but takes nothing for the stall limit ends it the same way
/// (SD-3): the thread used to wait for it for as long as the connection
/// stayed open, and a few hundred such waits filled the blocking pool that
/// every `tokio::fs` call and `spawn_blocking` shares.
struct ChannelWriter {
    out: crate::common::heavy_read::Outlet,
    buf: Vec<u8>,
}

impl ChannelWriter {
    fn send_buf(&mut self) -> std::io::Result<()> {
        use crate::common::heavy_read::Sent;
        if self.buf.is_empty() {
            return Ok(());
        }
        let chunk = bytes::Bytes::from(std::mem::take(&mut self.buf));
        self.buf.reserve(STREAM_CHUNK);
        match self.out.send(chunk) {
            Sent::Taken => Ok(()),
            Sent::Gone => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "client disconnected")),
            Sent::Stalled => Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "the client did not read the download in time",
            )),
        }
    }
}

impl Write for ChannelWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= STREAM_CHUNK {
            self.send_buf()?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.send_buf()
    }
}

/// A ZIP entry's name from a path in the tree (security-review-2026-10-10.md
/// SD-51). Names reach the tree from FUSE, SMB and Google Drive that the
/// Web's name check never saw; a backslash is a separator to the tools that
/// unpack on Windows (`..\\..\\x.bat` leaves the folder), and a control
/// character garbles a terminal. Both become `_` in each component. Two paths
/// that come to the same name (`a\\b` and `a_b`, or two selected files of one
/// name) are told apart with ` (2)`, ` (3)`, ... before the extension, as the
/// writer refuses a name it has.
fn zip_entry_name(path: &str, taken: &mut std::collections::HashSet<String>) -> String {
    let name: String = path
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(|part| {
            part.chars()
                .map(|ch| if ch == '\\' || ch.is_control() { '_' } else { ch })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/");
    let name = if name.is_empty() { "_".to_string() } else { name };
    if taken.insert(name.clone()) {
        return name;
    }
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > name.rfind('/').map_or(0, |slash| slash + 1) => name.split_at(dot),
        _ => (name.as_str(), ""),
    };
    (2..)
        .map(|n| format!("{stem} ({n}){extension}"))
        .find(|candidate| taken.insert(candidate.clone()))
        .expect("an unbounded range")
}

/// From this size on an entry is written with ZIP64's sizes: the format's own
/// end at 4 GiB, and an entry that grew past it broke the archive off there.
/// Below 4 GiB by more than deflate adds to what does not compress.
const LARGE_ENTRY: u64 = 4 * 1024 * 1024 * 1024 - 64 * 1024 * 1024;

/// Files whose bytes are compressed already: deflating them costs a whole
/// core and saves next to nothing. A type that is sometimes raw inside (TIFF,
/// AVI, PDF) is not one.
const COMPRESSED: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "jxl", "mp4", "m4v", "mov", "mkv", "webm", "mts", "m2ts", "3gp", "mp3", "m4a", "aac",
    "ogg", "oga", "opus", "flac", "wma", "wmv", "zip", "7z", "rar", "gz", "tgz", "bz2", "xz", "zst", "lz4", "cbz", "epub", "apk", "jar", "docx", "xlsx",
    "pptx", "odt", "ods", "odp", "woff2",
];

/// How the file `name` of `size` bytes is written into the archive.
fn entry_options(name: &str, size: u64) -> SimpleFileOptions {
    let compressed = crate::common::media_types::extension_lower(name).is_some_and(|extension| COMPRESSED.contains(&extension.as_str()));
    SimpleFileOptions::default()
        .compression_method(if compressed { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated })
        .large_file(size >= LARGE_ENTRY)
        .unix_permissions(0o644)
}

/// The note the archive ends with when some of its files could not be read:
/// its name and its text, one path a line.
fn missing_note(missing: &[String], language: crate::common::language::Language) -> (&'static str, String) {
    use crate::common::language::Language;
    let (name, heading) = match language {
        Language::Ja => ("入らなかったファイル.txt", "次のファイルは読み出せなかったため、この ZIP に入っていません。"),
        Language::En => ("files-not-included.txt", "These files could not be read and are not in this ZIP."),
    };
    let mut text = format!("{heading}\r\n\r\n");
    for path in missing {
        text.extend(path.chars().map(|ch| if ch.is_control() { '_' } else { ch }));
        text.push_str("\r\n");
    }
    (name, text)
}

/// Write a ZIP of `files` (`(archive path, file uuid)`) into `out` as the
/// client takes it. Files are copied through a fixed-size buffer and the
/// archive is emitted incrementally (data-descriptor mode), so memory use is
/// independent of the total size. A file that cannot be opened is left out,
/// and the archive says so in a note at its end ([`missing_note`]).
/// Synchronous: run it on a blocking thread.
/// A failure after the first byte breaks the stream, unless the client has
/// already gone or stalled.
pub fn write_zip(state: &AppContext, files: Vec<(String, String)>, out: crate::common::heavy_read::Outlet) {
    let error_out = out.clone();
    let result = (|| -> std::io::Result<()> {
            let mut zip = zip::ZipWriter::new_stream(ChannelWriter {
                out,
                buf: Vec::with_capacity(STREAM_CHUNK),
            });
            let mut taken = std::collections::HashSet::new();
            let mut missing = Vec::new();
            for (path, uuid) in files {
                let (file, size) = match open_entry(state, &uuid) {
                    Ok(opened) => opened,
                    Err(error) => {
                        tracing::warn!(source = "API", %uuid, %error, "a file was left out of a ZIP download: it could not be read");
                        missing.push(path);
                        continue;
                    }
                };
                let name = zip_entry_name(&path, &mut taken);
                let options = entry_options(&name, size);
                zip.start_file(name, options).map_err(std::io::Error::other)?;
                // As long as it was when it was opened: one that grows goes in
                // at the size its entry was made for.
                std::io::copy(&mut std::io::Read::take(file, size), &mut zip)?;
            }
            if !missing.is_empty() {
                let (name, text) = missing_note(&missing, state.settings.current().default_language);
                let name = zip_entry_name(name, &mut taken);
                zip.start_file(name, entry_options("note.txt", text.len() as u64)).map_err(std::io::Error::other)?;
                zip.write_all(text.as_bytes())?;
            }
            let mut writer = zip.finish().map_err(std::io::Error::other)?;
            writer.flush()
    })();
    // A stalled body is already broken, and its channel is full.
    if let Err(error) = result {
        if !error_out.is_stalled() && !error_out.is_gone() {
            let _ = error_out.send_error(error);
        }
    }
}

/// The file `uuid` opened, and its size.
fn open_entry(state: &AppContext, uuid: &str) -> Result<(std::fs::File, u64), String> {
    let readable = state.files.read_uuid(uuid).map_err(|error| error.to_string())?;
    let file = std::fs::File::open(readable.path()).map_err(|error| error.to_string())?;
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    Ok((file, size))
}

#[cfg(test)]
mod zip_collection_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::metadata::ROOT_INODE;

    /// /photos (uid 1000) with a.jpg (5 bytes), sub/b.jpg (7 bytes) and
    /// someone else's secret.txt.
    fn tree() -> std::sync::Arc<crate::api::ApiState> {
        let state = test_state();
        let add = |id: u64, parent: u64, name: &str, kind: FileKind, owner: u32, size: u64| {
            let mut inode = make_inode(id, parent, name, kind, owner);
            inode.size = size;
            state.metadata.save_inode(std::sync::Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        };
        add(10, ROOT_INODE, "photos", FileKind::Directory, 1000, 0);
        add(11, 10, "a.jpg", FileKind::File, 1000, 5);
        add(12, 10, "sub", FileKind::Directory, 1000, 0);
        add(13, 12, "b.jpg", FileKind::File, 1000, 7);
        add(14, 10, "secret.txt", FileKind::File, 2000, 3);
        state
    }

    /// PA-202: a folder brings the files below it that the user can see,
    /// under the folder's name — from the descendant query, and the same
    /// from the walk kept for backends without it.
    #[test]
    fn a_folder_zips_the_visible_files_below_it() {
        let state = tree();
        let mut entries = collect_zip_entries(&state, &[(10, None)], 1000).unwrap();
        entries.sort();
        assert_eq!(
            entries,
            vec![
                ("photos/a.jpg".to_string(), "uuid-11".to_string()),
                ("photos/sub/b.jpg".to_string(), "uuid-13".to_string()),
            ]
        );
        let mut walked = ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };
        walk_directory(&state, 10, "photos", 1000, &mut walked).unwrap();
        walked.entries.sort();
        assert_eq!(walked.entries, entries);
    }

    /// PA-202: past the file count or the total size, the download is
    /// refused (413) rather than built.
    #[test]
    fn a_zip_past_its_bounds_is_refused() {
        let state = tree();
        let too_many = collect_zip_entries_within(&state, &[(10, None)], 1000, 1, 1 << 30).unwrap_err();
        assert!(matches!(too_many, ZipRefusal::TooMuch { .. }), "{too_many}");
        let too_big = collect_zip_entries_within(&state, &[(10, None)], 1000, 10, 11).unwrap_err();
        assert!(matches!(too_big, ZipRefusal::TooMuch { .. }), "{too_big}");
        assert!(collect_zip_entries_within(&state, &[(10, None)], 1000, 2, 12).is_ok());
    }
}

#[cfg(test)]
mod zip_entry_name_tests {
    use super::*;

    /// SD-51: a name the tree holds from FUSE or SMB is written to the ZIP
    /// without a backslash or a control character, and two that come to the
    /// same entry stay two.
    #[test]
    fn entry_names_carry_no_backslash_or_control_character() {
        let mut taken = std::collections::HashSet::new();
        let name = |path: &str, taken: &mut std::collections::HashSet<String>| zip_entry_name(path, taken);
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a.jpg");
        assert_eq!(name("share/..\\..\\x.bat", &mut taken), "share/.._.._x.bat");
        assert_eq!(name("a\nb/c\u{1b}[2J.txt", &mut taken), "a_b/c_[2J.txt");
        assert_eq!(name("share/日本語 名前.txt", &mut taken), "share/日本語 名前.txt");
        // The same entry twice (two selected files of one name, or two names that fold together).
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a (2).jpg");
        assert_eq!(name("photos/a.jpg", &mut taken), "photos/a (3).jpg");
        assert_eq!(name("x/a\\b", &mut taken), "x/a_b");
        assert_eq!(name("x/a_b", &mut taken), "x/a_b (2)");
        // No extension in a folder name that has a dot.
        assert_eq!(name("v1.2/readme", &mut taken), "v1.2/readme");
        assert_eq!(name("v1.2/readme", &mut taken), "v1.2/readme (2)");
        assert_eq!(name("", &mut taken), "_");
    }

    /// The writer end to end: the entry names of a real stream.
    #[test]
    fn a_zip_of_odd_names_has_plain_entries() {
        use std::io::Write;
        let mut taken = std::collections::HashSet::new();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for path in ["d/..\\..\\x.bat", "d/a\nb", "d/..\\..\\x.bat"] {
            zip.start_file(zip_entry_name(path, &mut taken), SimpleFileOptions::default()).unwrap();
            zip.write_all(b"x").unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let names: Vec<_> = archive.file_names().filter_map(Result::ok).map(|name| name.into_owned()).collect();
        assert_eq!(names, ["d/.._.._x.bat", "d/a_b", "d/.._.._x (2).bat"]);
    }
}

/// SD-3: the ZIP stream's thread does not wait for a client that reads
/// nothing.
#[cfg(test)]
mod zip_stream_tests {
    use super::*;

    /// A client that holds the connection and reads nothing ends the write
    /// after the stall limit, with an error the ZipWriter passes on, and
    /// the body is broken rather than finished.
    #[test]
    fn a_client_that_reads_nothing_ends_the_write() {
        let (out, mut body) =
            crate::common::heavy_read::outlet(ZIP_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_millis(100));
        let mut writer = ChannelWriter { out, buf: Vec::new() };
        let chunk = vec![7u8; STREAM_CHUNK];
        let started = std::time::Instant::now();
        let mut written = 0;
        let error = loop {
            match writer.write(&chunk) {
                Ok(_) => written += 1,
                Err(error) => break error,
            }
            assert!(written <= 16, "the write never gave up");
        };
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert_eq!(written, ZIP_STREAM_CHUNKS_IN_FLIGHT, "as many chunks as the channel holds were taken");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert!(writer.out.is_stalled());
        drop(writer);
        let mut items = Vec::new();
        while let Some(item) = futures::executor::block_on(futures::StreamExt::next(&mut body)) {
            items.push(item);
        }
        assert_eq!(items.len(), ZIP_STREAM_CHUNKS_IN_FLIGHT + 1);
        assert!(items.last().unwrap().is_err());
    }

    /// The whole path: a file goes out as a ZIP through the stream gate, and
    /// the slot is back once the thread has ended.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_zip_streams_out_and_gives_its_slot_back() {
        use crate::common::heavy_read::enter_stream;
        use crate::common::inode::Acl;
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, b"zipped bytes").unwrap();
        let file = state
            .files.sources().native()
            .import_file(ROOT_INODE, "a.txt", &source, 1000, 1000, 0o644, Acl::default())
            .unwrap();
        let uuid = file.file_uuid.clone();

        let slot = enter_stream().await.expect("a free stream slot");
        let response = crate::api::download::stream_zip_response(
            (*state.app).clone(),
            vec![("dir/a.txt".to_string(), uuid)],
            "attachment; filename=\"x.zip\"".to_string(),
            slot,
        );
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        let mut archive = crate::common::zip_open::open(std::io::Cursor::new(body.to_vec())).unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("dir/a.txt").unwrap(), &mut text).unwrap();
        assert_eq!(text, "zipped bytes");

        // The thread ends just after the body does; its slot, with it.
        let mut again = Vec::new();
        for _ in 0..100 {
            again.clear();
            for _ in 0..4 {
                match tokio::time::timeout(std::time::Duration::from_millis(200), enter_stream()).await {
                    Ok(Some(slot)) => again.push(slot),
                    _ => break,
                }
            }
            if again.len() == 4 {
                break;
            }
            again.clear();
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(again.len(), 4, "the requester may hold 4 stream slots again");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A body goes out in large pieces, and a small file's buffer is its size.
    #[tokio::test]
    async fn a_file_goes_out_in_large_pieces() {
        use tokio_stream::StreamExt;
        let data = vec![1u8; STREAM_CHUNK + 10];
        let pieces: Vec<usize> = file_chunks(&data[..], None).map(|piece| piece.unwrap().len()).collect().await;
        assert_eq!(pieces, [STREAM_CHUNK, 10]);
        let small: Vec<bytes::Bytes> = file_chunks(&data[..3], Some(3)).map(|piece| piece.unwrap()).collect().await;
        assert_eq!(small, [bytes::Bytes::from_static(&[1, 1, 1])]);
    }

    /// A file that cannot be read is named in the archive instead of missing
    /// from it without a word, and one that is compressed already is stored
    /// (project-review-fixes-2026-12-26.md).
    #[tokio::test(flavor = "multi_thread")]
    async fn a_zip_names_what_it_could_not_read_and_stores_what_is_compressed() {
        use crate::common::inode::Acl;
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let import = |name: &str| {
            let source = pool.join("upload");
            std::fs::write(&source, vec![b'a'; 4096]).unwrap();
            state.files.sources().native().import_file(ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default()).unwrap().file_uuid.clone()
        };
        let files = vec![
            ("d/a.txt".to_string(), import("a.txt")),
            ("d/gone\n.txt".to_string(), "no-such-file".to_string()),
            ("d/b.JPG".to_string(), import("b.JPG")),
        ];
        let (out, body) = crate::common::heavy_read::outlet(ZIP_STREAM_CHUNKS_IN_FLIGHT, std::time::Duration::from_secs(10));
        let app = state.app.clone();
        let writing = tokio::task::spawn_blocking(move || write_zip(&app, files, out));
        let bytes = axum::body::to_bytes(axum::body::Body::from_stream(body), 1024 * 1024).await.unwrap();
        writing.await.unwrap();
        let mut archive = crate::common::zip_open::open(std::io::Cursor::new(bytes.to_vec())).unwrap();
        assert_eq!(archive.len(), 3);
        assert_eq!(archive.by_name("d/a.txt").unwrap().compression(), zip::CompressionMethod::Deflated);
        assert_eq!(archive.by_name("d/b.JPG").unwrap().compression(), zip::CompressionMethod::Stored);
        let (name, _) = missing_note(&[], state.settings.current().default_language);
        let mut note = String::new();
        std::io::Read::read_to_string(&mut archive.by_name(name).unwrap(), &mut note).unwrap();
        assert!(note.contains("d/gone_.txt\r\n") && !note.contains("a.txt"), "{note}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// An entry near the format's 4 GiB takes ZIP64's sizes, and reads back
    /// through a stream that cannot seek (project-review-fixes-2026-12-26.md).
    #[test]
    fn a_large_entry_is_written_with_zip64_sizes() {
        // The one byte that says so: the writer refuses 4 GiB in an entry that does not.
        assert_eq!(entry_options("a.bin", LARGE_ENTRY), entry_options("a.bin", 0).large_file(true));
        assert_eq!(entry_options("a.bin", LARGE_ENTRY - 1), entry_options("a.bin", 0));
        let mut out = Vec::new();
        let mut zip = zip::ZipWriter::new_stream(&mut out);
        for name in ["a.bin", "b.mp4"] {
            zip.start_file(name, entry_options(name, LARGE_ENTRY)).unwrap();
            zip.write_all(b"some bytes").unwrap();
        }
        zip.finish().unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(out)).unwrap();
        for name in ["a.bin", "b.mp4"] {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut archive.by_name(name).unwrap(), &mut text).unwrap();
            assert_eq!(text, "some bytes", "{name}");
        }
    }

    /// A client that went away is a broken pipe, as before.
    #[test]
    fn a_client_that_went_away_ends_the_write() {
        let (out, body) = crate::common::heavy_read::outlet(1, std::time::Duration::from_secs(30));
        drop(body);
        let mut writer = ChannelWriter { out, buf: Vec::new() };
        let error = writer.write(&vec![1u8; STREAM_CHUNK]).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::BrokenPipe);
    }

    /// No thread waits on a channel with `blocking_send` but the outlet,
    /// which gives up; a stream built any other way would bring the
    /// unbounded wait back.
    #[test]
    fn nothing_waits_on_a_body_channel_without_a_limit() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/common/heavy_read.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains("blocking_send(") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "send through heavy_read::Outlet (SD-3):\n{}", found.join("\n"));
    }
}

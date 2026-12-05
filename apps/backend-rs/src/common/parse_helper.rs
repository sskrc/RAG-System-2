//! The backend's way to the parser helper (`rag_parse`,
//! `common::parse_run`): the parsers of an uploaded file that are C code
//! (libunrar, SQLite, zstd and the other decompressors of a ZIP), an
//! archive's header to dig through (a 7z), or a decoder of a format of its
//! own (the `image` crate on the user's picture, LHA, cabinets, `.icns`, a
//! program's icon, an ANI cursor) run there, as the converter user in
//! a mount namespace of its own, the file handed over as a descriptor, the
//! answer read from stdout up to a limit and within a time
//! (open-research-priority-fixes-2026-10-26.md).
//!
//! The helper is the program next to the backend's own in the build's
//! directory. A host that does not have it does not parse those files: there
//! is no falling back to doing it in the backend's process. (A test of this
//! crate, whose binary is elsewhere, parses in its own process when no helper
//! has been built next to it: what it checks is the answer.)

use super::archive::HelperListing;
use super::parse_run::{command, read_image_answer, Asked, DecodedImage};
use super::sqlite_preview::{PreviewError, TableContent, TableList};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long one run of the helper may take: a listing reads a header, an
/// entry of a solid archive may decode a great deal before it, and an
/// uploader's SQL has its own budget inside.
const RUN_LIMIT: Duration = Duration::from_secs(120);
/// The most address space a run may map. A 7z or an LZMA ZIP entry asks for a
/// dictionary of its own, which the readers check before it is allocated.
const RUN_ADDRESS_SPACE: u64 = 6 * 1024 * 1024 * 1024;
/// The most the helper may print of a listing: names are bounded by
/// `archive::ARCHIVE_LIST_MAX_NAME_BYTES` and the count by
/// `ARCHIVE_LIST_MAX_ENTRIES`, plus what the JSON adds to each.
const LISTING_STDOUT_MAX: usize = 32 * 1024 * 1024;
/// The most the helper may print of a table preview (the text of
/// `PREVIEW_MAX_BYTES`, quoted, and the rows' own markup).
const PREVIEW_STDOUT_MAX: usize = 32 * 1024 * 1024;
/// What an entry's bytes may be past the limit it is read to.
const ENTRY_STDOUT_SLACK: usize = 1024 * 1024;

/// How many runs went to the real helper (a test says whether it did).
#[cfg(test)]
static HELPER_RUNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The helper, next to this program.
fn helper_path() -> Result<PathBuf, String> {
    let current = std::env::current_exe().map_err(|error| format!("the parser helper cannot be found: {error}"))?;
    let helper = current.with_file_name("rag_parse");
    // A test binary is in `deps/`, a level below the binaries cargo builds.
    #[cfg(test)]
    let helper = match current.parent().and_then(Path::parent) {
        Some(built) if !helper.is_file() => built.join("rag_parse"),
        _ => helper,
    };
    if helper.is_file() {
        Ok(helper)
    } else {
        Err(format!("the parser helper is not installed: {}", helper.display()))
    }
}

/// How a run gets its input file: as a descriptor, or (for a library that
/// opens a path of its own) as a copy in the run's workspace, which the
/// converter's mount namespace shows where the file's own place is hidden.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Handover {
    Descriptor,
    Copy,
}

/// How the commands that read an archive get it: libunrar opens a path, and a
/// 7z is read in two steps (the check of its header, then the crate), so both
/// read a copy that is the helper's own and nobody can replace in between. The
/// others are read once, from a descriptor.
fn handover_for(command: &str) -> Handover {
    match command {
        command::RAR_LIST | command::RAR_EXTRACT | command::SEVENZ_LIST | command::SEVENZ_EXTRACT => Handover::Copy,
        _ => Handover::Descriptor,
    }
}

/// The name of the copy in the workspace.
const COPY_NAME: &str = "input";

/// One run: `args` (the command and what it names), `input` handed over,
/// stdout up to `stdout_max`. The failure is the helper's own words.
fn run(args: &[String], input: &Path, handover: Handover, stdout_max: usize) -> Result<Vec<u8>, String> {
    let helper = match helper_path() {
        Ok(helper) if super::converter::can_start() => helper,
        // A test binary has no helper next to it: its parse is its own.
        #[cfg(test)]
        _ => return in_process(args, input),
        #[cfg(not(test))]
        Ok(_) => return Err("converters cannot start here, and the parser helper runs as one".to_string()),
        #[cfg(not(test))]
        Err(error) => return Err(error),
    };
    #[cfg(test)]
    HELPER_RUNS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut converter = super::converter::Converter::new(&helper);
    converter.args(args);
    match handover {
        Handover::Descriptor => {
            let fd = converter.input(input);
            converter.arg("--fd").arg(fd.to_string());
        }
        Handover::Copy => {
            converter.copy_in(input, COPY_NAME);
            converter.arg("--file").arg(COPY_NAME);
        }
    }
    converter.limit_stdout(stdout_max);
    converter.limit_address_space(RUN_ADDRESS_SPACE);
    let output = converter.run_blocking(RUN_LIMIT).map_err(|error| format!("the parser helper {error}"))?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    // Its last line says why (an error's words, or a preview's JSON).
    let stderr = String::from_utf8_lossy(&output.stderr);
    let why = stderr.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("the parser helper failed");
    Err(why.chars().take(2000).collect())
}

#[cfg(test)]
fn in_process(args: &[String], input: &Path) -> Result<Vec<u8>, String> {
    let (asked, _) = super::parse_run::parse_arguments(&[args, &["--fd".to_string(), "0".to_string()]].concat())?;
    let file = std::fs::File::open(input).map_err(|error| error.to_string())?;
    super::parse_run::dispatch(&asked, super::parse_run::Input::Fd(file))
}

fn arguments(asked: &Asked) -> Vec<String> {
    let mut args = vec![asked.command.clone()];
    if !asked.subject.is_empty() {
        args.push(asked.subject.clone());
    }
    if asked.limit > 0 {
        args.extend(["--limit".to_string(), asked.limit.to_string()]);
    }
    if asked.skip_max > 0 {
        args.extend(["--skip-max".to_string(), asked.skip_max.to_string()]);
    }
    if asked.max_edge > 0 {
        args.extend(["--max-edge".to_string(), asked.max_edge.to_string()]);
    }
    if !asked.format.is_empty() {
        args.extend(["--format".to_string(), asked.format.clone()]);
    }
    args
}

/// The entries of the archive at `path` (`command::RAR_LIST`,
/// `SEVENZ_LIST`, `LHA_LIST` or `CAB_LIST`).
pub fn list(which: &str, path: &Path) -> Result<HelperListing, String> {
    let asked = Asked { command: which.to_string(), ..Asked::default() };
    let handover = handover_for(which);
    let answer = run(&arguments(&asked), path, handover, LISTING_STDOUT_MAX)?;
    serde_json::from_slice(&answer).map_err(|error| format!("the parser helper's listing is not readable: {error}"))
}

/// The entries of the stream or small container at `path` (`archive_stream`),
/// reading through at most `max_read` decoded bytes. `single_name` names the
/// one entry of a compressed file.
pub fn archive_list(format: super::archive_stream::Format, single_name: &str, max_read: u64, path: &Path) -> Result<HelperListing, String> {
    let asked = Asked { command: command::ARCHIVE_LIST.to_string(), subject: single_name.to_string(), limit: max_read, format: format.token(), ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Descriptor, LISTING_STDOUT_MAX)?;
    serde_json::from_slice(&answer).map_err(|error| format!("the parser helper's listing is not readable: {error}"))
}

/// The decks and first notes of the Anki package at `path`, whose collection
/// may be at most `limit` bytes.
pub fn anki_cards(path: &Path, limit: u64) -> Result<super::anki_preview::AnkiCollection, PreviewError> {
    let asked = Asked { command: command::ANKI_CARDS.to_string(), limit, ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Descriptor, PREVIEW_STDOUT_MAX).map_err(|words| preview_failure(&words))?;
    serde_json::from_slice(&answer).map_err(|error| PreviewError::Other(error.to_string()))
}

/// The folders and messages of the mail archive at `path` (`kind`: `pst`, `ost` or `olm`).
pub fn mail_archive(kind: &str, path: &Path, limit: u64) -> Result<super::mail_archive::MailArchive, String> {
    let asked = Asked { command: command::MAIL_ARCHIVE.to_string(), subject: kind.to_string(), limit, ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Descriptor, PREVIEW_STDOUT_MAX)?;
    serde_json::from_slice(&answer).map_err(|error| format!("the parser helper's answer is not readable: {error}"))
}

/// The bytes of `entry` of the stream or small container at `path`, within
/// `limit`, not decoding more than `skip_max` bytes to reach it.
pub fn archive_entry(format: super::archive_stream::Format, path: &Path, entry: &str, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let asked = Asked { command: command::ARCHIVE_EXTRACT.to_string(), subject: entry.to_string(), limit, skip_max, format: format.token(), ..Asked::default() };
    run(&arguments(&asked), path, Handover::Descriptor, (limit as usize).saturating_add(ENTRY_STDOUT_SLACK))
}

/// The bytes of `entry` of the RAR at `path`, within `limit`, not digging
/// through more than `skip_max` bytes of a solid archive to reach it.
pub fn rar_entry(path: &Path, entry: &str, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let asked = Asked { command: command::RAR_EXTRACT.to_string(), subject: entry.to_string(), limit, skip_max, ..Asked::default() };
    run(&arguments(&asked), path, Handover::Copy, (limit as usize).saturating_add(ENTRY_STDOUT_SLACK))
}

/// The bytes of `entry` of the 7z at `path`, within `limit`, not decoding
/// more than `skip_max` bytes of a solid block to reach it. Read from a copy
/// of the file that only the helper holds, so the check of the header and the
/// decoding see the same bytes (46 of security-leftovers-remaining-2026-10-26.md).
pub fn sevenz_entry(path: &Path, entry: &str, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let asked = Asked { command: command::SEVENZ_EXTRACT.to_string(), subject: entry.to_string(), limit, skip_max, ..Asked::default() };
    run(&arguments(&asked), path, handover_for(command::SEVENZ_EXTRACT), (limit as usize).saturating_add(ENTRY_STDOUT_SLACK))
}

/// The bytes of `entry` of the ZIP at `path`, decompressed, within `limit`.
pub fn zip_entry(path: &Path, entry: &str, limit: u64) -> Result<Vec<u8>, String> {
    let asked = Asked { command: command::ZIP_ENTRY.to_string(), subject: entry.to_string(), limit, ..Asked::default() };
    run(&arguments(&asked), path, Handover::Descriptor, (limit as usize).saturating_add(ENTRY_STDOUT_SLACK))
}

/// What the helper may print of a picture: its RGBA pixels
/// (`parse_run::IMAGE_OUT_MAX_PIXELS`) and the header.
const IMAGE_STDOUT_MAX: usize = 256 * 1024 * 1024;

/// The sides of the picture at `path`, from its header.
pub fn image_size(path: &Path) -> Result<(u32, u32), String> {
    let asked = Asked { command: command::IMAGE_SIZE.to_string(), ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Descriptor, 1024)?;
    let [width, height]: [u32; 2] = serde_json::from_slice(&answer).map_err(|error| format!("the parser helper's size is not readable: {error}"))?;
    Ok((width, height))
}

/// The picture at `path`, decoded (the format from its content, under
/// `thumbnail::decode_limits`) and reduced to `max_edge` (0: only to the
/// helper's own pixel limit). The file is read whole up to
/// `thumbnail::MAX_IN_MEMORY_DECODE_BYTES`.
pub fn image(path: &Path, max_edge: u32) -> Result<DecodedImage, String> {
    let asked = Asked { command: command::IMAGE_DECODE.to_string(), max_edge, ..Asked::default() };
    read_image_answer(run(&arguments(&asked), path, Handover::Descriptor, IMAGE_STDOUT_MAX)?)
}

/// The first frame of the ANI cursor at `path`.
pub fn ani_frame(path: &Path) -> Result<DecodedImage, String> {
    let asked = Asked { command: command::ANI_FRAME.to_string(), ..Asked::default() };
    read_image_answer(run(&arguments(&asked), path, Handover::Descriptor, IMAGE_STDOUT_MAX)?)
}

/// The primary icon of the Windows program at `path`, reduced to `max_edge`.
pub fn pe_icon(path: &Path, max_edge: u32) -> Result<DecodedImage, String> {
    let asked = Asked { command: command::PE_ICON.to_string(), max_edge, ..Asked::default() };
    read_image_answer(run(&arguments(&asked), path, Handover::Descriptor, IMAGE_STDOUT_MAX)?)
}

/// The largest icon of the `.icns` at `path`, as the PNG the icns crate wrote.
pub fn icns_png(path: &Path) -> Result<Vec<u8>, String> {
    let asked = Asked { command: command::ICNS_PNG.to_string(), ..Asked::default() };
    run(&arguments(&asked), path, Handover::Descriptor, IMAGE_STDOUT_MAX)
}

/// The preview's own failure, from what the helper said on stderr.
fn preview_failure(words: &str) -> PreviewError {
    serde_json::from_str(words).unwrap_or_else(|_| PreviewError::Other(words.to_string()))
}

/// The ordinary tables of the SQLite file at `path`.
pub fn sqlite_tables(path: &Path) -> Result<TableList, PreviewError> {
    let asked = Asked { command: command::SQLITE_TABLES.to_string(), ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Copy, PREVIEW_STDOUT_MAX).map_err(|words| preview_failure(&words))?;
    serde_json::from_slice(&answer).map_err(|error| PreviewError::Other(error.to_string()))
}

/// The first rows of `table` of the SQLite file at `path`.
pub fn sqlite_table(path: &Path, table: &str) -> Result<TableContent, PreviewError> {
    let asked = Asked { command: command::SQLITE_TABLE.to_string(), subject: table.to_string(), ..Asked::default() };
    let answer = run(&arguments(&asked), path, Handover::Copy, PREVIEW_STDOUT_MAX).map_err(|words| preview_failure(&words))?;
    serde_json::from_slice(&answer).map_err(|error| PreviewError::Other(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::sqlite_preview;
    use std::io::Write;

    fn scratch() -> crate::common::scratch::ScratchPath {
        crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-parse-helper").unwrap()
    }

    fn zip_with(method: zip::CompressionMethod, name: &str, bytes: &[u8]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(&mut out);
        writer.start_file(name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
        writer.write_all(bytes).unwrap();
        writer.finish().unwrap();
        out.into_inner()
    }

    /// The helper answers what the preview in this process would: the same
    /// tables, the same rows, and the same refusals.
    #[test]
    fn a_sqlite_file_is_previewed_as_it_is_in_process() {
        let dir = scratch();
        let path = dir.path().join("a.sqlite");
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE t(x, y TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b'); CREATE VIEW v AS SELECT 1;").unwrap();
        drop(conn);
        assert_eq!(sqlite_tables(&path).unwrap(), sqlite_preview::list_tables(&path).unwrap());
        assert_eq!(sqlite_table(&path, "t").unwrap(), sqlite_preview::read_table(&path, "t").unwrap());
        assert_eq!(sqlite_table(&path, "v").unwrap_err(), PreviewError::NoSuchTable);
        let not_a_database = dir.path().join("b.sqlite");
        std::fs::write(&not_a_database, b"this is not a database at all, only text").unwrap();
        assert!(matches!(sqlite_tables(&not_a_database).unwrap_err(), PreviewError::Open(_) | PreviewError::Other(_)));
    }

    /// An entry of a ZIP that a C library decompresses (zstd) comes out of
    /// the helper as it went in; one past the limit, or missing, is refused
    /// with the words the routes answer.
    #[test]
    fn a_zstd_entry_is_decompressed_by_the_helper() {
        let dir = scratch();
        let path = dir.path().join("a.zip");
        let text = "hello zstd ".repeat(1000);
        std::fs::write(&path, zip_with(zip::CompressionMethod::Zstd, "a.txt", text.as_bytes())).unwrap();
        let before = HELPER_RUNS.load(std::sync::atomic::Ordering::Relaxed);
        assert_eq!(zip_entry(&path, "a.txt", 1 << 20).unwrap(), text.as_bytes());
        // Where the helper is built (`cargo build --bins`) and converters can
        // start, the entry went through it.
        if helper_path().is_ok() && crate::common::converter::can_start() {
            assert!(HELPER_RUNS.load(std::sync::atomic::Ordering::Relaxed) > before, "the zstd entry was decompressed in this process");
        } else {
            crate::common::converter::skipped("no helper built next to the tests, or converters cannot start");
        }
        assert_eq!(zip_entry(&path, "a.txt", 100).unwrap_err(), crate::common::archive::ARCHIVE_ENTRY_TOO_LARGE);
        assert!(zip_entry(&path, "missing.txt", 1 << 20).unwrap_err().starts_with("FILE_NOT_FOUND"));
    }

    /// A listing of a 7z comes through the helper with its limits.
    #[test]
    fn a_7z_is_listed_by_the_helper() {
        let dir = scratch();
        let path = dir.path().join("two.7z");
        std::fs::write(&path, include_bytes!("../common/sevenz_fixtures/two_files_with_content_lzma.7z")).unwrap();
        let listing = list(command::SEVENZ_LIST, &path).unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["file1.txt", "file2.txt"]);
        assert!(!listing.truncated);
        // A real (solid) RAR: listed, and each entry unpacked as it was listed.
        let rar = dir.path().join("solid.rar");
        std::fs::write(&rar, include_bytes!("../common/rar_fixtures/solid.rar")).unwrap();
        let listing = list(command::RAR_LIST, &rar).unwrap();
        assert!(!listing.entries.is_empty());
        for entry in listing.entries.iter().filter(|entry| !entry.is_dir) {
            let bytes = rar_entry(&rar, &entry.name, 1 << 20, u64::MAX).unwrap();
            assert_eq!(bytes.len() as u64, entry.size, "{}", entry.name);
            assert_eq!(rar_entry(&rar, &entry.name, 0, u64::MAX).unwrap_err(), crate::common::archive::ARCHIVE_ENTRY_TOO_LARGE);
        }
        assert!(rar_entry(&rar, "no/such/entry", 1 << 20, u64::MAX).unwrap_err().starts_with("FILE_NOT_FOUND"));
        // A file that is no RAR is refused in words, not by a crash.
        let not_rar = dir.path().join("x.rar");
        std::fs::write(&not_rar, b"Rar! no, not really").unwrap();
        assert!(list(command::RAR_LIST, &not_rar).is_err());
    }

    /// A 7z is read from a copy only the helper holds (so the header's check
    /// and the decoding see the same bytes), and so is a RAR; the readers that
    /// read once take a descriptor.
    #[test]
    fn a_7z_is_read_from_the_helpers_own_copy() {
        for copied in [command::SEVENZ_LIST, command::SEVENZ_EXTRACT, command::RAR_LIST, command::RAR_EXTRACT] {
            assert!(handover_for(copied) == Handover::Copy, "{copied}");
        }
        for descriptor in [command::LHA_LIST, command::CAB_LIST, command::ZIP_ENTRY, command::IMAGE_DECODE, command::PE_ICON] {
            assert!(handover_for(descriptor) == Handover::Descriptor, "{descriptor}");
        }
    }

    /// An entry of a 7z comes out of the helper as it went in, and one past
    /// the limit, one that is missing, and one behind too much of a solid
    /// block are refused in the words the routes answer.
    #[test]
    fn a_7z_entry_is_extracted_by_the_helper() {
        let dir = scratch();
        let path = dir.path().join("two.7z");
        std::fs::write(&path, include_bytes!("../common/sevenz_fixtures/two_files_with_content_lzma.7z")).unwrap();
        assert_eq!(sevenz_entry(&path, "file1.txt", 1 << 20, u64::MAX).unwrap(), b"file one content\n");
        assert_eq!(sevenz_entry(&path, "file2.txt", 1 << 20, u64::MAX).unwrap(), b"file two content\n");
        assert_eq!(sevenz_entry(&path, "file1.txt", 4, u64::MAX).unwrap_err(), crate::common::archive::ARCHIVE_ENTRY_TOO_LARGE);
        assert_eq!(sevenz_entry(&path, "file2.txt", 1 << 20, 16).unwrap_err(), crate::common::archive::ARCHIVE_SKIP_TOO_LARGE);
        assert!(sevenz_entry(&path, "missing.txt", 1 << 20, u64::MAX).unwrap_err().starts_with("FILE_NOT_FOUND"));
    }

    /// An LZH and a cabinet are listed by the helper, a file that is neither
    /// is refused in words.
    #[test]
    fn an_lzh_and_a_cabinet_are_listed_by_the_helper() {
        let dir = scratch();
        // An LZH of two entries, level 0 headers, method -lh0- (stored).
        let entry = |name: &[u8], data: &[u8]| {
            let mut header = Vec::new();
            header.extend_from_slice(b"-lh0-");
            header.extend_from_slice(&(data.len() as u32).to_le_bytes()); // packed size
            header.extend_from_slice(&(data.len() as u32).to_le_bytes()); // original size
            header.extend_from_slice(&0u32.to_le_bytes()); // time
            header.push(0x20); // attribute
            header.push(0); // level 0
            header.push(name.len() as u8);
            header.extend_from_slice(name);
            header.extend_from_slice(&0u16.to_le_bytes()); // crc
            let checksum = header.iter().fold(0u8, |sum, byte| sum.wrapping_add(*byte));
            let mut file = vec![header.len() as u8, checksum];
            file.extend_from_slice(&header);
            file.extend_from_slice(data);
            file
        };
        let lzh = {
            let mut file = entry(b"a.txt", b"hi");
            file.extend(entry(b"b.txt", b"three"));
            file.push(0);
            file
        };
        let lzh_path = dir.path().join("a.lzh");
        std::fs::write(&lzh_path, lzh).unwrap();
        let listing = list(command::LHA_LIST, &lzh_path).unwrap();
        assert_eq!(listing.entries.iter().map(|entry| (entry.name.as_str(), entry.size)).collect::<Vec<_>>(), [("a.txt", 2), ("b.txt", 5)]);

        let cab_path = dir.path().join("a.cab");
        {
            let mut builder = cab::CabinetBuilder::new();
            builder.add_folder(cab::CompressionType::None).add_file("b.txt");
            let mut writer = builder.build(std::fs::File::create(&cab_path).unwrap()).unwrap();
            while let Some(mut file) = writer.next_file().unwrap() {
                file.write_all(b"cabinet bytes").unwrap();
            }
            writer.finish().unwrap();
        }
        let listing = list(command::CAB_LIST, &cab_path).unwrap();
        assert_eq!(listing.entries.iter().map(|entry| (entry.name.as_str(), entry.size)).collect::<Vec<_>>(), [("b.txt", 13)]);

        let neither = dir.path().join("x.cab");
        std::fs::write(&neither, b"this is not a cabinet").unwrap();
        assert!(list(command::CAB_LIST, &neither).is_err());
        assert!(list(command::LHA_LIST, &neither).is_err());
    }

    /// An `.icns` comes out as the PNG of its largest icon; a file that is
    /// not one is refused.
    #[test]
    fn an_icns_is_read_by_the_helper() {
        let dir = scratch();
        let path = dir.path().join("a.icns");
        let mut family = icns::IconFamily::new();
        let icon = icns::Image::from_data(icns::PixelFormat::RGBA, 32, 32, vec![200u8; 32 * 32 * 4]).unwrap();
        family.add_icon_with_type(&icon, icns::IconType::RGBA32_32x32).unwrap();
        family.write(std::fs::File::create(&path).unwrap()).unwrap();
        // A 32 px RGBA icon is not among the sizes the thumbnail takes (it
        // reads from 512 down to a 16 px RGB24): this one is read as RGB24_32x32.
        let mut rgb = icns::IconFamily::new();
        let icon = icns::Image::from_data(icns::PixelFormat::RGB, 32, 32, vec![90u8; 32 * 32 * 3]).unwrap();
        rgb.add_icon_with_type(&icon, icns::IconType::RGB24_32x32).unwrap();
        let rgb_path = dir.path().join("b.icns");
        rgb.write(std::fs::File::create(&rgb_path).unwrap()).unwrap();
        let png = icns_png(&rgb_path).unwrap();
        assert_eq!(image::guess_format(&png).unwrap(), image::ImageFormat::Png);
        assert_eq!(image::load_from_memory(&png).unwrap().width(), 32);
        assert!(icns_png(&path).is_err(), "no icon of a size the thumbnail takes");
        let text = dir.path().join("c.icns");
        std::fs::write(&text, b"not an icon family").unwrap();
        assert!(icns_png(&text).is_err());
    }

    /// A picture comes out of the helper as pixels: its sides, reduced to the
    /// edge asked for, the orientation its bytes carry and its alpha; a file
    /// no decoder reads is refused, and its size is read from the header.
    #[test]
    fn a_picture_is_decoded_by_the_helper() {
        let dir = scratch();
        let path = dir.path().join("a.png");
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(400, 200, image::Rgba([10, 20, 30, 128])))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        std::fs::write(&path, png.into_inner()).unwrap();
        assert_eq!(image_size(&path).unwrap(), (400, 200));
        let whole = image(&path, 0).unwrap();
        assert_eq!((whole.image.width(), whole.image.height()), (400, 200));
        assert!(whole.image.color().has_alpha());
        assert_eq!(whole.image.to_rgba8().get_pixel(3, 3).0, [10, 20, 30, 128]);
        let small = image(&path, 100).unwrap();
        assert_eq!((small.image.width(), small.image.height()), (100, 50));
        assert_eq!(small.orientation, None, "a PNG has no orientation tag this reads");

        let opaque = dir.path().join("b.jpg");
        let mut jpeg = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(64, 32, image::Rgb([200, 100, 50])))
            .write_to(&mut jpeg, image::ImageFormat::Jpeg)
            .unwrap();
        std::fs::write(&opaque, jpeg.into_inner()).unwrap();
        let decoded = image(&opaque, 0).unwrap();
        assert!(!decoded.image.color().has_alpha());
        assert_eq!(decoded.orientation, Some(1), "a JPEG with no Exif is upright");

        let junk = dir.path().join("c.png");
        std::fs::write(&junk, b"not a picture at all").unwrap();
        assert!(image(&junk, 0).is_err());
        assert!(image_size(&junk).is_err());
    }

    /// The parsers of a user's file are read in the helper and nowhere else
    /// (open-research-priority-fixes-2026-10-26.md,
    /// security-leftovers-fixes-2026-10-30.md): libunrar, the SQLite of the
    /// previews (the stores' own databases are the backend's), the 7z decoder,
    /// LHA, cabinets, `.icns`, a program's icon and an ANI cursor.
    #[test]
    fn libunrar_and_the_preview_are_named_in_the_helpers_files_only() {
        let allowed = [
            "src/common/parse_run.rs",
            "src/common/sqlite_preview.rs",
            "src/common/parse_helper.rs",
            // The readers themselves, which only the helper calls.
            "src/common/pe_icon.rs",
            "src/common/ani_cursor.rs",
            "src/common/archive_stream/retro.rs",
            "src/common/archive_stream/msi.rs",
        ];
        for (relative, path) in crate::common::source_scan::rust_sources() {
            if allowed.contains(&relative.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (number, line) in crate::common::source_scan::production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                for needle in [
                    "unrar::",
                    "sqlite_preview::read_table",
                    "sqlite_preview::list_tables",
                    "sqlite_preview::with_database",
                    "delharc::",
                    "cab::Cabinet",
                    "icns::",
                    "sevenz_rust2::BlockDecoder",
                    "extract_primary_icon_from_reader",
                    "first_frame_from_file",
                    "first_frame_from_bytes",
                    "ImageReader::open",
                ] {
                    assert!(!code.contains(needle), "{relative}:{number} reads a user's file with {needle}, which only the parser helper does: {code}");
                }
            }
        }
    }
}

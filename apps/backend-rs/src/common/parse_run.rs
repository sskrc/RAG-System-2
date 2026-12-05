//! The parsers of uploaded files that run in the parser helper
//! (`rag_parse`, started as the converter user by `common::parse_helper`),
//! and not in the backend's own process (open-research-priority-fixes-2026-10-26.md).
//!
//! The backend runs as root and holds every user's files. These read a
//! stranger's bytes with C code (libunrar, SQLite, zstd), with an archive's
//! own bomb to dig through (a 7z), or with a decoder of a format of its own
//! (the `image` crate, `delharc`, `cab`, `icns`, a PE's icon, an ANI cursor),
//! so a crafted file that takes the parser over gets the converter user's uid
//! in an empty mount namespace instead (security-leftovers-fixes-2026-10-30.md 39).
//! What stays in the backend is `yrs` (a collaborative session's state lives
//! in the backend's memory) and what a converter wrote itself (an
//! ImageMagick, ffmpeg or heif PNG).
//!
//! One command per run, the input file handed over as a descriptor
//! (`--fd N`) or, for a library that opens a path of its own (libunrar,
//! SQLite) or that must read one file from the check to the end (a 7z: the
//! backend's file could be replaced between its two reads), as a copy in the
//! run's workspace (`--file NAME`: the working directory is the workspace). A descriptor's own path, `/proc/self/fd/N`,
//! leads to the file where the backend sees it, and a converter's mount
//! namespace does not show the data directory the file is in. The answer is
//! on stdout and a failure's words on stderr with an exit status of 1. The
//! backend bounds what stdout may hold and how long the run may take.

use super::archive::{
    ArchiveListing, ARCHIVE_ENTRY_ENCRYPTED, ARCHIVE_ENTRY_TOO_LARGE, ARCHIVE_SKIP_TOO_LARGE, ARCHIVE_STREAM_CHUNK,
};
use std::fs::File;
use std::io::Read;
use std::os::fd::FromRawFd;

/// What the commands are, as the arguments name them.
pub mod command {
    pub const SQLITE_TABLES: &str = "sqlite-tables";
    pub const SQLITE_TABLE: &str = "sqlite-table";
    pub const RAR_LIST: &str = "rar-list";
    pub const RAR_EXTRACT: &str = "rar-extract";
    pub const SEVENZ_LIST: &str = "sevenz-list";
    pub const ZIP_ENTRY: &str = "zip-entry";
    pub const SEVENZ_EXTRACT: &str = "sevenz-extract";
    pub const LHA_LIST: &str = "lha-list";
    pub const CAB_LIST: &str = "cab-list";
    pub const ANKI_CARDS: &str = "anki-cards";
    pub const MAIL_ARCHIVE: &str = "mail-archive";
    pub const ARCHIVE_LIST: &str = "archive-list";
    pub const ARCHIVE_EXTRACT: &str = "archive-extract";
    pub const IMAGE_SIZE: &str = "image-size";
    pub const IMAGE_DECODE: &str = "image-decode";
    pub const ANI_FRAME: &str = "ani-frame";
    pub const PE_ICON: &str = "pe-icon";
    pub const ICNS_PNG: &str = "icns-png";
}

/// The file a command reads: a descriptor the backend handed over, or a copy
/// of it in the working directory.
#[derive(Debug)]
pub enum Input {
    Fd(File),
    Named(std::path::PathBuf),
}

impl Input {
    /// The file as a path, for a library that takes one.
    fn path(&self) -> std::path::PathBuf {
        match self {
            Input::Fd(file) => std::path::PathBuf::from(format!("/proc/self/fd/{}", std::os::fd::AsRawFd::as_raw_fd(file))),
            Input::Named(path) => path.clone(),
        }
    }

    /// The file, open.
    fn into_file(self) -> Result<File, String> {
        match self {
            Input::Fd(file) => Ok(file),
            Input::Named(path) => File::open(&path).map_err(|error| format!("{}: {error}", path.display())),
        }
    }
}

/// Where the input is, as the arguments say it: `--fd N` or `--file NAME`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputArg {
    Fd(i32),
    Named(String),
}

/// What a command was asked: its arguments, without the program's name and
/// without the input's.
#[derive(Debug, Default)]
pub struct Asked {
    pub command: String,
    /// The name of the table, the entry, ...
    pub subject: String,
    /// The most bytes of an entry that may be sent.
    pub limit: u64,
    /// The most a solid archive may decompress to reach the entry.
    pub skip_max: u64,
    /// The longest side an image is reduced to before it is sent (0: not
    /// reduced beyond [`IMAGE_OUT_MAX_PIXELS`]).
    pub max_edge: u32,
    /// The archive's format, as `archive_stream::Format::token` writes it.
    pub format: String,
}

/// The command line of a run: `<command> [<subject>] [--format F] [--limit N] [--skip-max N] [--max-edge N] --fd N`.
pub fn parse_arguments(args: &[String]) -> Result<(Asked, InputArg), String> {
    let mut asked = Asked::default();
    let mut input = None;
    let mut positional = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--file" => input = Some(InputArg::Named(iter.next().ok_or("--file needs a name")?.clone())),
            "--format" => asked.format = iter.next().ok_or("--format needs a format")?.clone(),
            "--fd" | "--limit" | "--skip-max" | "--max-edge" => {
                let number: u64 = iter.next().and_then(|value| value.parse().ok()).ok_or_else(|| format!("{arg} needs a number"))?;
                match arg.as_str() {
                    "--fd" => input = Some(InputArg::Fd(i32::try_from(number).map_err(|_| "--fd is too large".to_string())?)),
                    "--limit" => asked.limit = number,
                    "--max-edge" => asked.max_edge = u32::try_from(number).map_err(|_| "--max-edge is too large".to_string())?,
                    _ => asked.skip_max = number,
                }
            }
            _ => positional.push(arg.clone()),
        }
    }
    let mut positional = positional.into_iter();
    asked.command = positional.next().ok_or("no command")?;
    asked.subject = positional.next().unwrap_or_default();
    Ok((asked, input.ok_or("no --fd or --file")?))
}

/// The program's entry: the command, its answer on stdout, its failure on
/// stderr. The exit status.
pub fn main(args: &[String]) -> i32 {
    // Its failure's words are the helper's protocol, written straight to
    // stderr: not a log line.
    fn say(words: &str) {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "{words}");
    }
    let (asked, input) = match parse_arguments(args) {
        Ok(parsed) => parsed,
        Err(error) => {
            say(&error);
            return 2;
        }
    };
    let input = match input {
        // SAFETY: the backend handed this descriptor over (`Converter::input`)
        // and nothing else in this process uses its number.
        InputArg::Fd(fd) => Input::Fd(unsafe { File::from_raw_fd(fd) }),
        InputArg::Named(name) => Input::Named(std::path::PathBuf::from(name)),
    };
    match dispatch(&asked, input) {
        Ok(answer) => {
            use std::io::Write;
            let mut stdout = std::io::stdout().lock();
            if stdout.write_all(&answer).and_then(|()| stdout.flush()).is_err() {
                return 3;
            }
            0
        }
        Err(error) => {
            say(&error);
            1
        }
    }
}

/// `asked` against `input`: the answer's bytes, or why not.
pub fn dispatch(asked: &Asked, input: Input) -> Result<Vec<u8>, String> {
    let path = input.path();
    fn json<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, String> {
        serde_json::to_vec(value).map_err(|error| error.to_string())
    }
    match asked.command.as_str() {
        command::SQLITE_TABLES => match super::sqlite_preview::list_tables(&path) {
            Ok(tables) => json(&tables),
            Err(error) => Err(preview_failure(&error)),
        },
        command::SQLITE_TABLE => match super::sqlite_preview::read_table(&path, &asked.subject) {
            Ok(content) => json(&content),
            Err(error) => Err(preview_failure(&error)),
        },
        command::RAR_LIST => {
            let mut listing = ArchiveListing::default();
            rar_list(&path, &mut listing)?;
            json(&listing.into_answer())
        }
        command::RAR_EXTRACT => rar_extract(&path, &asked.subject, asked.limit, asked.skip_max),
        command::SEVENZ_LIST => {
            let mut listing = ArchiveListing::default();
            let mut file = input.into_file()?;
            sevenz_list(&mut file, &mut listing)?;
            json(&listing.into_answer())
        }
        command::ZIP_ENTRY => zip_entry(input.into_file()?, &asked.subject, asked.limit),
        command::SEVENZ_EXTRACT => sevenz_entry(input.into_file()?, &asked.subject, asked.limit, asked.skip_max),
        command::LHA_LIST => {
            let mut listing = ArchiveListing::default();
            lha_list(input.into_file()?, &mut listing)?;
            json(&listing.into_answer())
        }
        command::CAB_LIST => {
            let mut listing = ArchiveListing::default();
            cab_list(input.into_file()?, &mut listing)?;
            json(&listing.into_answer())
        }
        command::ANKI_CARDS => match super::anki_preview::read_package(input.into_file()?, asked.limit) {
            Ok(cards) => json(&cards),
            Err(error) => Err(preview_failure(&error)),
        },
        // The subject says which: `pst` or `olm`.
        command::MAIL_ARCHIVE => json(&super::mail_archive::read(input.into_file()?, &asked.subject, asked.limit)?),
        command::ARCHIVE_LIST => {
            let format = archive_format(asked)?;
            let mut listing = ArchiveListing::default();
            super::archive_stream::list(format, &asked.subject, input.into_file()?, asked.limit, &mut listing)?;
            json(&listing.into_answer())
        }
        command::ARCHIVE_EXTRACT => super::archive_stream::extract(archive_format(asked)?, &asked.subject, input.into_file()?, asked.limit, asked.skip_max),
        command::IMAGE_SIZE => {
            let reader = image::ImageReader::new(std::io::BufReader::new(input.into_file()?))
                .with_guessed_format()
                .map_err(|error| error.to_string())?;
            let (width, height) = reader.into_dimensions().map_err(|error| error.to_string())?;
            json(&[width, height])
        }
        command::IMAGE_DECODE => {
            let bytes = super::thumbnail::read_capped(input.into_file()?)?;
            let orientation = super::exif_orientation::read_orientation_from_bytes(&bytes).unwrap_or(0);
            let decoded = super::thumbnail::decode_image(&bytes).map_err(|error| error.to_string())?;
            Ok(image_answer(decoded, asked.max_edge, orientation))
        }
        command::ANI_FRAME => {
            let frame = super::ani_cursor::first_frame_from_file(input.into_file()?)?;
            Ok(image_answer(frame, asked.max_edge, 0))
        }
        command::PE_ICON => {
            let icon = super::pe_icon::extract_primary_icon_from_reader(input.into_file()?).ok_or("no icon in this file")?;
            Ok(image_answer(icon, asked.max_edge, 0))
        }
        command::ICNS_PNG => icns_png(input.into_file()?),
        other => Err(format!("no such command: {other}")),
    }
}

/// The archive format a run was asked for.
fn archive_format(asked: &Asked) -> Result<super::archive_stream::Format, String> {
    super::archive_stream::Format::parse(&asked.format).ok_or_else(|| format!("no such archive format: {}", asked.format))
}

/// A preview's failure as the line the backend reads back.
fn preview_failure(error: &super::sqlite_preview::PreviewError) -> String {
    serde_json::to_string(error).unwrap_or_else(|_| "{\"kind\":\"other\",\"message\":\"unreadable\"}".to_string())
}

/// The entries of a RAR, through libunrar.
fn rar_list(path: &std::path::Path, listing: &mut ArchiveListing) -> Result<(), String> {
    let archive = unrar::Archive::new(path)
        .open_for_listing()
        .map_err(|e: unrar::error::UnrarError| e.to_string())?;
    for entry in archive {
        let entry = entry.map_err(|e: unrar::error::UnrarError| e.to_string())?;
        let name = entry.filename.to_string_lossy();
        if !listing.push(name.as_bytes(), entry.unpacked_size, entry.is_directory(), None, false) {
            break;
        }
    }
    Ok(())
}

/// The bytes of the entry `target_path` of a RAR: refused when it is
/// declared larger than `limit`, and not looked for through more than
/// `skip_max` bytes of a solid archive.
fn rar_extract(path: &std::path::Path, target_path: &str, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let mut archive = unrar::Archive::new(path)
        .open_for_processing()
        .map_err(|e: unrar::error::UnrarError| e.to_string())?;
    // In a solid archive unrar does not skip an entry, it decompresses
    // it to go on, so the work to reach the one asked for is the size of
    // everything before it (SD-6).
    let solid = archive.is_solid();
    let mut skipped = 0u64;
    loop {
        let header = match archive.read_header().map_err(|e: unrar::error::UnrarError| e.to_string())? {
            Some(header) => header,
            None => return Err(format!("FILE_NOT_FOUND: {target_path}")),
        };
        if header.entry().filename.to_string_lossy() == target_path {
            if header.entry().unpacked_size > limit {
                return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
            }
            // unrar hands the entry over whole; it stays within the limit.
            let (data, _rest) = header.read().map_err(|e: unrar::error::UnrarError| e.to_string())?;
            return Ok(data);
        }
        if solid {
            skipped = skipped.saturating_add(header.entry().unpacked_size);
            if skipped > skip_max {
                return Err(ARCHIVE_SKIP_TOO_LARGE.to_string());
            }
        }
        archive = header.skip().map_err(|e: unrar::error::UnrarError| e.to_string())?;
    }
}

/// The entries of a 7z, from its header (read by one function for every 7z, SD-2).
fn sevenz_list(file: &mut File, listing: &mut ArchiveListing) -> Result<(), String> {
    let archive = super::sevenz_open::read(file)?;
    for entry in &archive.files {
        if !listing.push(entry.name().as_bytes(), entry.size(), entry.is_directory(), None, false) {
            break;
        }
    }
    Ok(())
}

/// The bytes of the entry `target_path` of a ZIP, decompressed: refused when
/// it is declared larger than `limit` or comes out larger, or when it is
/// encrypted. For the entries whose method is not read by Rust code (zstd,
/// bzip2, xz and the like: C libraries).
fn zip_entry(file: File, target_path: &str, limit: u64) -> Result<Vec<u8>, String> {
    let mut archive = super::zip_open::open(file)?;
    let entry = match archive.by_name(target_path) {
        Ok(entry) => entry,
        Err(zip::result::ZipError::FileNotFound) => return Err(format!("FILE_NOT_FOUND: {target_path}")),
        Err(zip::result::ZipError::UnsupportedArchive(reason)) if reason == zip::result::ZipError::PASSWORD_REQUIRED => {
            return Err(ARCHIVE_ENTRY_ENCRYPTED.to_string())
        }
        Err(error) => return Err(error.to_string()),
    };
    if entry.size() > limit {
        return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
    }
    let mut bytes = Vec::new();
    let mut reader = entry.take(limit.saturating_add(1));
    let mut chunk = vec![0u8; ARCHIVE_STREAM_CHUNK];
    loop {
        let read = reader.read(&mut chunk).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..read]);
    }
    if bytes.len() as u64 > limit {
        return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
    }
    Ok(bytes)
}

/// The entries of an LHA / LZH archive.
fn lha_list(file: File, listing: &mut ArchiveListing) -> Result<(), String> {
    let mut reader = std::io::BufReader::new(file);
    // delharc::LhaError is generic, use std::io::Error as the generic argument
    while let Some(header) = delharc::LhaHeader::read(&mut reader).map_err(|e: delharc::LhaError<std::io::Error>| e.to_string())? {
        let name = header.parse_pathname_to_str();
        let last_modified = Some(header.last_modified.to_string());
        if !listing.push(name.as_bytes(), header.original_size, header.is_directory(), last_modified, false) {
            break;
        }
        // The next header is after this entry's packed bytes: a header read
        // is not a read of the entry (without this, a second entry read the
        // first's data as a header and the listing failed).
        let packed = i64::try_from(header.compressed_size).map_err(|_| "an entry is too large".to_string())?;
        reader.seek_relative(packed).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The entries of a cabinet.
fn cab_list(file: File, listing: &mut ArchiveListing) -> Result<(), String> {
    let cabinet = cab::Cabinet::new(file).map_err(|e| e.to_string())?;
    'folders: for folder in cabinet.folder_entries() {
        for entry in folder.file_entries() {
            if !listing.push(entry.name().as_bytes(), entry.uncompressed_size() as u64, false, None, false) {
                break 'folders;
            }
        }
    }
    Ok(())
}

/// The bytes of the entry `target_path` of the 7z in `file`: refused when it
/// is declared larger than `limit`, and not looked for through more than
/// `skip_max` bytes of a solid block.
///
/// The header is read by [`super::sevenz_open::read`] and the block of the
/// entry is checked before it is decoded, so a file that declares a header or
/// a dictionary of gigabytes is refused (SD-2). Only the block the entry is
/// in is decoded, by one thread. The entries in front of it in the block are
/// decoded and dropped, up to `skip_max` bytes: the decoder is one stream
/// through the block, and an entry that was not read left the next one reading
/// from the wrong place. `file` is the helper's own copy, so what was checked
/// is what is decoded.
fn sevenz_entry(mut file: File, target_path: &str, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let archive = super::sevenz_open::read(&mut file)?;
    let Some(file_index) = archive.files.iter().position(|entry| entry.name() == target_path) else {
        return Err(format!("FILE_NOT_FOUND: {target_path}"));
    };
    let entry = &archive.files[file_index];
    if entry.size() > limit {
        return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
    }
    let block_index = archive.stream_map.file_block_index.get(file_index).copied().flatten().filter(|_| entry.has_stream && entry.size() > 0);
    let Some(block_index) = block_index else {
        // A directory or an empty file has no data to decode.
        return Ok(Vec::new());
    };
    super::sevenz_open::check_block(&archive, block_index)?;

    let password = sevenz_rust2::Password::empty();
    let mut found: Option<Result<Vec<u8>, String>> = None;
    let mut stopped: Option<String> = None;
    let mut skipped = 0u64;
    sevenz_rust2::BlockDecoder::new(1, block_index, &archive, &password, &mut file)
        .for_each_entries(&mut |current, reader| {
            let mut chunk = vec![0u8; ARCHIVE_STREAM_CHUNK];
            if std::ptr::eq(current, entry) {
                let mut bytes = Vec::new();
                loop {
                    let read = reader.read(&mut chunk)?;
                    if read == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&chunk[..read]);
                    if bytes.len() as u64 > limit {
                        found = Some(Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()));
                        return Ok(false);
                    }
                }
                found = Some(Ok(bytes));
                return Ok(false);
            }
            loop {
                let read = reader.read(&mut chunk)?;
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
    found.unwrap_or_else(|| Err(format!("FILE_NOT_FOUND: {target_path}")))
}

/// The largest icon of an `.icns`, as the PNG the icns crate writes.
fn icns_png(file: File) -> Result<Vec<u8>, String> {
    let family = icns::IconFamily::read(file).map_err(|error| error.to_string())?;
    for icon_type in [
        icns::IconType::RGBA32_512x512,
        icns::IconType::RGBA32_256x256,
        icns::IconType::RGB24_128x128,
        icns::IconType::RGB24_48x48,
        icns::IconType::RGB24_32x32,
        icns::IconType::RGB24_16x16,
    ] {
        if let Ok(image) = family.get_icon_with_type(icon_type) {
            let mut buf = Vec::new();
            if image.write_png(&mut buf).is_ok() {
                return Ok(buf);
            }
        }
    }
    Err("no icon of a size this reads".to_string())
}

// What the image commands print: the picture as pixels, not as a file format,
// so the backend decodes nothing of what a stranger wrote.

/// The most pixels an image answer carries: its RGBA bytes must fit the
/// converter's stdout (256 MiB), and a larger picture is reduced here, in
/// the helper, whose address space is bounded.
pub const IMAGE_OUT_MAX_PIXELS: u64 = 60_000_000;
/// The bytes in front of the pixels: the original's width and height, the
/// answer's width and height (4 each, little-endian), the EXIF orientation
/// (2; 0 when the bytes were not one this reads), and whether the picture has
/// alpha (1).
const IMAGE_HEADER_BYTES: usize = 19;

/// What an image command answered.
pub struct DecodedImage {
    pub image: image::DynamicImage,
    /// EXIF orientation (1-8) the file's own bytes carry; `None` when they
    /// are not a format the orientation reader knows.
    pub orientation: Option<u16>,
}

/// The picture reduced to `max_edge` (when it is above 0) and to
/// [`IMAGE_OUT_MAX_PIXELS`], as the bytes the backend reads back
/// ([`read_image_answer`]).
fn image_answer(image: image::DynamicImage, max_edge: u32, orientation: u16) -> Vec<u8> {
    image_answer_within(image, max_edge, orientation, IMAGE_OUT_MAX_PIXELS)
}

fn image_answer_within(image: image::DynamicImage, max_edge: u32, orientation: u16, max_pixels: u64) -> Vec<u8> {
    let (original_width, original_height) = (image.width(), image.height());
    let has_alpha = image.color().has_alpha();
    let mut image = image;
    if max_edge > 0 && original_width.max(original_height) > max_edge {
        image = image.thumbnail(max_edge, max_edge);
    }
    let pixels = u64::from(image.width()) * u64::from(image.height());
    if pixels > max_pixels {
        let scale = (max_pixels as f64 / pixels as f64).sqrt();
        image = image.thumbnail(((f64::from(image.width()) * scale) as u32).max(1), ((f64::from(image.height()) * scale) as u32).max(1));
    }
    let (width, height) = (image.width(), image.height());
    let mut out = Vec::with_capacity(IMAGE_HEADER_BYTES + width as usize * height as usize * 4);
    for value in [original_width, original_height, width, height] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(&orientation.to_le_bytes());
    out.push(u8::from(has_alpha));
    out.extend_from_slice(&image.into_rgba8().into_raw());
    out
}

/// The picture an image command printed.
pub fn read_image_answer(answer: Vec<u8>) -> Result<DecodedImage, String> {
    if answer.len() < IMAGE_HEADER_BYTES {
        return Err("the parser helper's picture has no header".to_string());
    }
    let number = |at: usize| answer.get(at..at + 4).map(|bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
    let (Some(width), Some(height)) = (number(8), number(12)) else {
        return Err("the parser helper's picture has no header".to_string());
    };
    let orientation = u16::from_le_bytes([answer[16], answer[17]]);
    let has_alpha = answer[18] != 0;
    let expected = u64::from(width) * u64::from(height) * 4;
    if answer.len() as u64 != IMAGE_HEADER_BYTES as u64 + expected {
        return Err("the parser helper's picture is not the size it says".to_string());
    }
    let pixels = answer[IMAGE_HEADER_BYTES..].to_vec();
    let image = image::RgbaImage::from_raw(width, height, pixels).ok_or("the parser helper's picture is not the size it says")?;
    // A picture without alpha comes back without it (the RGBA the helper
    // prints has an opaque fourth channel).
    let image = if has_alpha {
        image::DynamicImage::ImageRgba8(image)
    } else {
        image::DynamicImage::ImageRgb8(image::DynamicImage::ImageRgba8(image).to_rgb8())
    };
    Ok(DecodedImage {
        image,
        orientation: (orientation != 0).then_some(orientation),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A picture past the pixel limit is reduced to it (whatever edge was
    /// asked for), keeping its shape, so the answer fits the converter's
    /// stdout; one within it is sent whole.
    #[test]
    fn a_picture_past_the_pixel_limit_is_reduced() {
        let picture = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(400, 200, image::Rgb([1, 2, 3])));
        let whole = read_image_answer(image_answer_within(picture.clone(), 0, 6, 80_000)).unwrap();
        assert_eq!((whole.image.width(), whole.image.height(), whole.orientation), (400, 200, Some(6)));
        let reduced = read_image_answer(image_answer_within(picture, 0, 0, 20_000)).unwrap();
        assert!(u64::from(reduced.image.width()) * u64::from(reduced.image.height()) <= 20_000);
        assert_eq!(reduced.image.width() / reduced.image.height(), 2);
        assert_eq!(reduced.orientation, None);
        assert!(read_image_answer(vec![0; 10]).is_err());
        let mut cut = image_answer(image::DynamicImage::ImageRgb8(image::RgbImage::new(4, 4)), 0, 0);
        cut.pop();
        assert!(read_image_answer(cut).is_err());
    }
}

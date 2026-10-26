//! The parsers of uploaded files that run in the parser helper
//! (`rag_parse`, started as the converter user by `common::parse_helper`),
//! and not in the backend's own process (open-research-priority-fixes-2026-10-26.md).
//!
//! The backend runs as root and holds every user's files. These read a
//! stranger's bytes with C code (libunrar, SQLite, zstd) or with an
//! archive's own bomb to dig through (a 7z header), so a crafted file that
//! takes the parser over gets the converter user's uid in an empty mount
//! namespace instead.
//!
//! One command per run, the input file handed over as a descriptor
//! (`--fd N`) or, for a library that opens a path of its own (libunrar,
//! SQLite), as a copy in the run's workspace (`--file NAME`: the working
//! directory is the workspace). A descriptor's own path, `/proc/self/fd/N`,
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
}

/// The command line of a run: `<command> [<subject>] [--limit N] [--skip-max N] --fd N`.
pub fn parse_arguments(args: &[String]) -> Result<(Asked, InputArg), String> {
    let mut asked = Asked::default();
    let mut input = None;
    let mut positional = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--file" => input = Some(InputArg::Named(iter.next().ok_or("--file needs a name")?.clone())),
            "--fd" | "--limit" | "--skip-max" => {
                let number: u64 = iter.next().and_then(|value| value.parse().ok()).ok_or_else(|| format!("{arg} needs a number"))?;
                match arg.as_str() {
                    "--fd" => input = Some(InputArg::Fd(i32::try_from(number).map_err(|_| "--fd is too large".to_string())?)),
                    "--limit" => asked.limit = number,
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
        other => Err(format!("no such command: {other}")),
    }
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

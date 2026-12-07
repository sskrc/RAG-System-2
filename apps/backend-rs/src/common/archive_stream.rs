//! The archives that are a stream (one compressed file, a compressed tar) or
//! a small container of our own reading (cpio, ar, deb, rpm), read in the
//! parser helper (`common::parse_run`): a listing, and one entry's bytes.
//!
//! The decoders are a stranger's bytes through C (zstd) or through a decoder
//! of a format of its own (xz, lzma, lz4, brotli, `.Z`, the parsers below), so none of this
//! runs in the backend's process (open-research-priority-fixes-2026-10-26.md).
//!
//! What a compressed stream may cost is the one rule of `common::archive`
//! (security-review-2026-10-06.md SR-28): a small file stands for far more,
//! so every decoder is read through [`Decoded`], which ends the stream after
//! a byte budget and says it did. A plain file is read by seeking over what
//! is not wanted, so its size is not a budget. A name is only ever compared
//! with another and shown, never opened, so a `..` in it reaches nothing.

use super::archive::{ArchiveListing, ARCHIVE_ENTRY_TOO_LARGE, ARCHIVE_SKIP_TOO_LARGE};
mod codecs;
mod discfile;
mod diskimage;
mod floppy;
mod fsimage;
mod msi;
mod oci;
mod optical;
mod package;
mod retro;
mod sit13_tables;
mod sit_codec;
mod text;

pub(in crate::common) use retro::unix_text;

use std::cell::Cell;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::rc::Rc;

/// The most memory an xz or lzma dictionary may ask for (the file declares
/// it), in KiB: 256 MiB.
const DICTIONARY_MAX_KIB: u32 = 256 * 1024;
/// The input buffer of a brotli decoder (its window is the stream's, at most 16 MiB).
const BROTLI_BUFFER: usize = 64 * 1024;
/// The longest name of a cpio entry read (its header says how long it is).
const CPIO_NAME_MAX: u64 = 64 * 1024;
/// The most of an ar's long-name table, and of an rpm's headers, read.
const AR_NAMES_MAX: u64 = 1024 * 1024;
const RPM_HEADER_MAX: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Codec {
    Gzip,
    Bzip2,
    Zstd,
    Xz,
    Lzma,
    Lz4,
    Brotli,
    /// `compress`'s `.Z`.
    Compress,
    /// A macOS installer payload's chunks of xz.
    Pbzx,
    /// The framed Snappy stream (`sNaPpY`).
    Snappy,
    /// lzop's blocks of LZO.
    Lzop,
}

impl Codec {
    const NAMES: [(&'static str, Codec); 11] = [
        ("gzip", Codec::Gzip),
        ("bzip2", Codec::Bzip2),
        ("zstd", Codec::Zstd),
        ("xz", Codec::Xz),
        ("lzma", Codec::Lzma),
        ("lz4", Codec::Lz4),
        ("brotli", Codec::Brotli),
        ("compress", Codec::Compress),
        ("pbzx", Codec::Pbzx),
        ("snappy", Codec::Snappy),
        ("lzop", Codec::Lzop),
    ];

    fn token(self) -> &'static str {
        Self::NAMES.iter().find(|(_, codec)| *codec == self).map(|(name, _)| *name).unwrap_or("")
    }

    fn parse(token: &str) -> Option<Self> {
        Self::NAMES.iter().find(|(name, _)| *name == token).map(|(_, codec)| *codec)
    }

    /// The codec a member's name ends in (`data.tar.xz` → xz), `Some(None)` for none.
    fn of_suffix(suffix: &str) -> Option<Option<Codec>> {
        Some(match suffix {
            "" => None,
            ".gz" => Some(Codec::Gzip),
            ".bz2" => Some(Codec::Bzip2),
            ".zst" => Some(Codec::Zstd),
            ".xz" => Some(Codec::Xz),
            ".lzma" => Some(Codec::Lzma),
            ".lz4" => Some(Codec::Lz4),
            ".br" => Some(Codec::Brotli),
            ".z" => Some(Codec::Compress),
            ".sz" => Some(Codec::Snappy),
            ".lzo" => Some(Codec::Lzop),
            _ => return None,
        })
    }

    /// The codec a payload's first bytes name (an rpm's).
    fn of_magic(head: &[u8]) -> Option<Codec> {
        match head {
            [0x1f, 0x8b, ..] => Some(Codec::Gzip),
            [0xfd, b'7', b'z', b'X', b'Z', 0x00, ..] => Some(Codec::Xz),
            [0x28, 0xb5, 0x2f, 0xfd, ..] => Some(Codec::Zstd),
            [b'B', b'Z', b'h', ..] => Some(Codec::Bzip2),
            [0x5d, 0x00, 0x00, ..] => Some(Codec::Lzma),
            _ => None,
        }
    }
}

/// What an archive is, by its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// One compressed file: a listing of one entry.
    Single(Codec),
    /// A tar, plain or compressed (a gem and a `.cbt` are plain tars).
    Tar(Option<Codec>),
    Cpio,
    Ar,
    /// An ar of a control tar and a data tar, listed under `control/` and `data/`.
    Deb,
    /// A header and a compressed cpio.
    Rpm,
    /// A shell archive: its here-documents are read, never run.
    Shar,
    /// BinHex 4.
    Hqx,
    Arc,
    Zoo,
    Arj,
    Sit,
    /// A self-extracting StuffIt (`.sea`): the archive after the program.
    Sea,
    /// Quake's PACK.
    Pak,
    /// The ISO 9660 filesystem of an optical disc image (`.iso`, `.mdf`, `.nrg`, `.cdi`, a raw `.img`).
    Optical,
    /// A Windows Installer package.
    Msi,
    /// A xar, which a macOS installer package is.
    Xar,
    /// An OCI image layout in a tar.
    Oci,
    /// A compressed disc image (CSO), or the description of a disc (`.mds`, `.ccd`).
    DiscFile(discfile::Kind),
    /// A floppy image of the 8-bit machines (`.dsk`, `.woz`).
    Floppy,
    /// A filesystem image: SquashFS, cramfs, romfs, ext, FAT, UDF, JFFS2 or a CHD's disc (`fsimage`).
    Fs(fsimage::Kind),
    /// An HFS+, DMG, sparse image, APFS or NTFS image, or a WIM (`diskimage`).
    Disk(diskimage::Image),
}

impl Format {
    /// The format a (lowercased) file name stands for, longest suffix first.
    pub fn of_name(name: &str) -> Option<Self> {
        let ends = |suffixes: &[&str]| suffixes.iter().any(|suffix| name.ends_with(suffix));
        Some(if ends(&[".tar.zst", ".tzst"]) {
            Format::Tar(Some(Codec::Zstd))
        } else if ends(&[".tar.xz", ".txz"]) {
            Format::Tar(Some(Codec::Xz))
        } else if ends(&[".tar.lz4"]) {
            Format::Tar(Some(Codec::Lz4))
        } else if ends(&[".tar.lzma"]) {
            Format::Tar(Some(Codec::Lzma))
        } else if ends(&[".tar.br"]) {
            Format::Tar(Some(Codec::Brotli))
        } else if ends(&[".tar.z", ".taz"]) {
            Format::Tar(Some(Codec::Compress))
        } else if ends(&[".tar.gz", ".tgz", ".crate"]) {
            Format::Tar(Some(Codec::Gzip))
        } else if ends(&[".tar.bz2", ".tbz2", ".bz2"]) {
            Format::Tar(Some(Codec::Bzip2))
        } else if ends(&[".tar", ".cbt", ".gem", ".pax"]) {
            Format::Tar(None)
        } else if ends(&[".zst"]) {
            Format::Single(Codec::Zstd)
        } else if ends(&[".xz"]) {
            Format::Single(Codec::Xz)
        } else if ends(&[".lzma"]) {
            Format::Single(Codec::Lzma)
        } else if ends(&[".lz4"]) {
            Format::Single(Codec::Lz4)
        } else if ends(&[".br"]) {
            Format::Single(Codec::Brotli)
        } else if ends(&[".snappy", ".sz"]) {
            Format::Single(Codec::Snappy)
        } else if ends(&[".lzo"]) {
            Format::Single(Codec::Lzop)
        } else if ends(&[".z"]) {
            Format::Single(Codec::Compress)
        } else if ends(&[".cpio"]) {
            Format::Cpio
        } else if ends(&[".ar"]) {
            Format::Ar
        } else if ends(&[".deb"]) {
            Format::Deb
        } else if ends(&[".rpm"]) {
            Format::Rpm
        } else if ends(&[".shar"]) {
            Format::Shar
        } else if ends(&[".hqx"]) {
            Format::Hqx
        } else if ends(&[".arc"]) {
            Format::Arc
        } else if ends(&[".zoo"]) {
            Format::Zoo
        } else if ends(&[".arj"]) {
            Format::Arj
        } else if ends(&[".sit", ".sitx"]) {
            Format::Sit
        } else if ends(&[".sea"]) {
            Format::Sea
        } else if ends(&[".pak"]) {
            Format::Pak
        } else if ends(&[".iso", ".img", ".mdf", ".nrg", ".cdi"]) {
            Format::Optical
        } else if ends(&[".msi"]) {
            Format::Msi
        } else if ends(&[".pkg", ".xar"]) {
            Format::Xar
        } else if ends(&[".oci"]) {
            Format::Oci
        } else if ends(&[".dsk", ".woz"]) {
            Format::Floppy
        } else if let Some(kind) = discfile::Kind::of_name(name) {
            Format::DiscFile(kind)
        } else if let Some(kind) = fsimage::Kind::of_name(name) {
            Format::Fs(kind)
        } else if let Some(image) = diskimage::Image::of_name(name) {
            Format::Disk(image)
        } else {
            return None;
        })
    }

    /// The format as the helper's arguments say it.
    pub fn token(self) -> String {
        match self {
            Format::Single(codec) => format!("single:{}", codec.token()),
            Format::Tar(Some(codec)) => format!("tar:{}", codec.token()),
            Format::Tar(None) => "tar".to_string(),
            Format::Cpio => "cpio".to_string(),
            Format::Ar => "ar".to_string(),
            Format::Deb => "deb".to_string(),
            Format::Rpm => "rpm".to_string(),
            Format::Shar => "shar".to_string(),
            Format::Hqx => "hqx".to_string(),
            Format::Arc => "arc".to_string(),
            Format::Zoo => "zoo".to_string(),
            Format::Arj => "arj".to_string(),
            Format::Sit => "sit".to_string(),
            Format::Sea => "sea".to_string(),
            Format::Pak => "pak".to_string(),
            Format::Optical => "optical".to_string(),
            Format::Msi => "msi".to_string(),
            Format::Xar => "xar".to_string(),
            Format::Oci => "oci".to_string(),
            Format::Floppy => "floppy".to_string(),
            Format::DiscFile(kind) => format!("disc:{}", kind.token()),
            Format::Fs(kind) => format!("fs:{}", kind.token()),
            Format::Disk(image) => format!("disk:{}", image.token()),
        }
    }

    pub fn parse(token: &str) -> Option<Self> {
        Some(match token.split_once(':') {
            Some(("single", codec)) => Format::Single(Codec::parse(codec)?),
            Some(("tar", codec)) => Format::Tar(Some(Codec::parse(codec)?)),
            Some(("fs", kind)) => Format::Fs(fsimage::Kind::parse(kind)?),
            Some(("disc", kind)) => Format::DiscFile(discfile::Kind::parse(kind)?),
            Some(("disk", image)) => Format::Disk(diskimage::Image::parse(image)?),
            Some(_) => return None,
            None => match token {
                "tar" => Format::Tar(None),
                "cpio" => Format::Cpio,
                "ar" => Format::Ar,
                "deb" => Format::Deb,
                "rpm" => Format::Rpm,
                "shar" => Format::Shar,
                "hqx" => Format::Hqx,
                "arc" => Format::Arc,
                "zoo" => Format::Zoo,
                "arj" => Format::Arj,
                "sit" => Format::Sit,
                "sea" => Format::Sea,
                "pak" => Format::Pak,
                "optical" => Format::Optical,
                "msi" => Format::Msi,
                "xar" => Format::Xar,
                "oci" => Format::Oci,
                "floppy" => Format::Floppy,
                _ => return None,
            },
        })
    }

    /// The name of the one entry of a single compressed file: its own name
    /// without the compression's suffix (`a.csv.zst` → `a.csv`).
    pub fn single_entry_name(file_name: &str) -> String {
        match file_name.rsplit_once('.') {
            Some((stem, _)) if !stem.is_empty() => stem.to_string(),
            _ => file_name.to_string(),
        }
    }
}

/// How much a decoder may produce, and whether it was cut: shared by the
/// decoders of one run, so that the end of the run can tell a cut stream from
/// a broken one.
#[derive(Clone, Default)]
struct Cut(Rc<Cell<bool>>);

impl Cut {
    fn is_set(&self) -> bool {
        self.0.get()
    }
}

/// What the archives are read from: bytes, and a way past some of them that
/// a file does by seeking and a decoder by decoding.
trait Source: Read {
    fn skip(&mut self, count: u64) -> std::io::Result<()> {
        let copied = std::io::copy(&mut Read::take(&mut *self, count), &mut std::io::sink())?;
        if copied < count {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        Ok(())
    }
}

impl Source for File {
    fn skip(&mut self, count: u64) -> std::io::Result<()> {
        let count = i64::try_from(count).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        self.seek(SeekFrom::Current(count)).map(|_| ())
    }
}

impl<S: Source + ?Sized> Source for &mut S {
    fn skip(&mut self, count: u64) -> std::io::Result<()> {
        (**self).skip(count)
    }
}

/// A decoder's output, at most `left` bytes: then the end, with `cut` set if
/// there was more.
struct Decoded<'a> {
    inner: Box<dyn Read + 'a>,
    left: u64,
    cut: Cut,
}

impl Read for Decoded<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            let mut probe = [0u8; 1];
            if self.inner.read(&mut probe)? > 0 {
                self.cut.0.set(true);
            }
            return Ok(0);
        }
        let room = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..room])?;
        self.left -= read as u64;
        Ok(read)
    }
}

impl Source for Decoded<'_> {}

/// `codec` over `reader` (none: `reader` as it is), cut after `budget` bytes.
fn decode<'a, R: Read + 'a>(codec: Option<Codec>, reader: R, budget: u64, cut: &Cut) -> Result<Decoded<'a>, String> {
    let io = |error: std::io::Error| error.to_string();
    let inner: Box<dyn Read + 'a> = match codec {
        None => Box::new(reader),
        Some(Codec::Gzip) => Box::new(flate2::read::MultiGzDecoder::new(reader)),
        Some(Codec::Bzip2) => Box::new(bzip2::read::MultiBzDecoder::new(reader)),
        Some(Codec::Zstd) => Box::new(zstd::stream::read::Decoder::new(reader).map_err(io)?),
        Some(Codec::Xz) => Box::new(lzma_rust2_xz::XzReader::new_mem_limit(reader, true, DICTIONARY_MAX_KIB)),
        Some(Codec::Lzma) => Box::new(lzma_rust2_xz::LzmaReader::new_mem_limit(reader, DICTIONARY_MAX_KIB, None).map_err(io)?),
        Some(Codec::Lz4) => Box::new(lz4_flex::frame::FrameDecoder::new(reader)),
        Some(Codec::Brotli) => Box::new(brotli_decompressor::Decompressor::new(reader, BROTLI_BUFFER)),
        Some(Codec::Compress) => Box::new(super::lzw_z::LzwReader::new(reader)),
        Some(Codec::Pbzx) => Box::new(package::Pbzx::new(reader)),
        Some(Codec::Snappy) => Box::new(codecs::SnappyFramed::new(reader)),
        Some(Codec::Lzop) => Box::new(codecs::Lzop::new(reader)),
    };
    Ok(Decoded { inner, left: budget, cut: cut.clone() })
}

/// Reads at most `left` bytes of `inner`: an entry of a container.
struct Member<'a, S> {
    inner: &'a mut S,
    left: u64,
}

impl<S: Source> Read for Member<'_, S> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let room = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..room])?;
        self.left -= read as u64;
        Ok(read)
    }
}

impl<S: Source> Source for Member<'_, S> {
    fn skip(&mut self, count: u64) -> std::io::Result<()> {
        let count = count.min(self.left);
        self.inner.skip(count)?;
        self.left -= count;
        Ok(())
    }
}

impl<S: Source> Member<'_, S> {
    /// What the visitor did not read of the entry, passed over.
    fn finish(&mut self) -> std::io::Result<()> {
        let rest = self.left;
        self.skip(rest)
    }
}

type Opener<'a> = Box<dyn FnOnce() -> std::io::Result<Box<dyn Read + 'a>> + 'a>;

/// A reader that is opened when it is first read: the visitor of a listing
/// never reads an entry, so what opening costs (a decoder, a cabinet) is not
/// paid for it, and a method that is refused fails the extraction, not the listing.
struct Deferred<'a> {
    open: Option<Opener<'a>>,
    reader: Option<Box<dyn Read + 'a>>,
}

impl<'a> Deferred<'a> {
    fn new(open: impl FnOnce() -> std::io::Result<Box<dyn Read + 'a>> + 'a) -> Self {
        Self { open: Some(Box::new(open)), reader: None }
    }
}

impl Read for Deferred<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if let Some(open) = self.open.take() {
            self.reader = Some(open()?);
        }
        match &mut self.reader {
            Some(reader) => reader.read(buf),
            None => Ok(0),
        }
    }
}

/// One entry of an archive as it goes by.
pub struct Item {
    /// As the archive names it, without a leading `./` or `/`.
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub last_modified: Option<String>,
}

pub enum Flow {
    Next,
    Stop,
}

type Visit<'v> = &'v mut dyn FnMut(&Item, &mut dyn Read) -> Result<Flow, String>;

/// A name of big-endian UTF-16 units (Joliet's UCS-2, HFS+'s names); a stray half of a pair is replaced.
fn utf16_be_name(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect();
    String::from_utf16_lossy(&units)
}

fn normalize(mut name: &str) -> &str {
    loop {
        if let Some(rest) = name.strip_prefix("./") {
            name = rest;
        } else if let Some(rest) = name.strip_prefix('/') {
            name = rest;
        } else {
            return if name == "." { "" } else { name.trim_end_matches('/') };
        }
    }
}

fn io_text(error: std::io::Error) -> String {
    error.to_string()
}

/// Fill `buf`; `false` when the stream ended before its first byte.
fn read_or_end(reader: &mut impl Read, buf: &mut [u8]) -> Result<bool, String> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err("the archive ends inside an entry's header".to_string()),
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(io_text(error)),
        }
    }
    Ok(true)
}

fn read_exact(reader: &mut impl Read, buf: &mut [u8]) -> Result<(), String> {
    reader.read_exact(buf).map_err(|error| {
        if error.kind() == std::io::ErrorKind::UnexpectedEof { "the archive ends inside an entry's header".to_string() } else { io_text(error) }
    })
}

/// The entries of a tar.
fn walk_tar<R: Read>(entries: tar::Entries<'_, R>, cut: &Cut, visit: Visit) -> Result<(), String> {
    for entry in entries {
        let mut entry = match entry {
            Ok(entry) => entry,
            // The budget ends the stream mid-entry.
            Err(_) if cut.is_set() => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        let name = String::from_utf8_lossy(&entry.path_bytes()).into_owned();
        let item = Item {
            name: normalize(&name).to_string(),
            size: entry.size(),
            is_dir: entry.header().entry_type().is_dir(),
            last_modified: entry.header().mtime().ok().map(|time| time.to_string()),
        };
        if let Flow::Stop = visit(&item, &mut entry)? {
            return Ok(());
        }
    }
    Ok(())
}

fn hex(field: &[u8]) -> Result<u64, String> {
    std::str::from_utf8(field).ok().and_then(|text| u64::from_str_radix(text.trim(), 16).ok()).ok_or_else(|| "a cpio header is not readable".to_string())
}

fn octal(field: &[u8]) -> Result<u64, String> {
    std::str::from_utf8(field).ok().and_then(|text| u64::from_str_radix(text.trim(), 8).ok()).ok_or_else(|| "a cpio header is not readable".to_string())
}

/// The entries of a cpio (newc, crc and odc).
fn walk_cpio<S: Source>(source: &mut S, visit: Visit) -> Result<(), String> {
    loop {
        let mut magic = [0u8; 6];
        if !read_or_end(source, &mut magic)? {
            return Ok(());
        }
        let (mode, mtime, size, name_size, newc) = match &magic {
            b"070701" | b"070702" => {
                let mut rest = [0u8; 104];
                read_exact(source, &mut rest)?;
                let field = |index: usize| hex(&rest[index * 8..index * 8 + 8]);
                (field(1)?, field(5)?, field(6)?, field(11)?, true)
            }
            b"070707" => {
                let mut rest = [0u8; 70];
                read_exact(source, &mut rest)?;
                (octal(&rest[12..18])?, octal(&rest[42..53])?, octal(&rest[59..70])?, octal(&rest[53..59])?, false)
            }
            _ => return Err("not a cpio archive (only the newc, crc and odc forms are read)".to_string()),
        };
        if name_size == 0 || name_size > CPIO_NAME_MAX {
            return Err("a cpio entry has a name of an impossible length".to_string());
        }
        let mut name = vec![0u8; name_size as usize];
        read_exact(source, &mut name)?;
        let end = name.iter().position(|byte| *byte == 0).unwrap_or(name.len());
        let name = String::from_utf8_lossy(&name[..end]).into_owned();
        if newc {
            source.skip((4 - (110 + name_size) % 4) % 4).map_err(io_text)?;
        }
        if name == "TRAILER!!!" {
            return Ok(());
        }
        let item = Item {
            name: normalize(&name).to_string(),
            size,
            is_dir: mode & 0o170000 == 0o040000,
            last_modified: Some(mtime.to_string()),
        };
        let mut member = Member { inner: &mut *source, left: size };
        let flow = visit(&item, &mut member)?;
        member.finish().map_err(io_text)?;
        if newc {
            source.skip((4 - size % 4) % 4).map_err(io_text)?;
        }
        if let Flow::Stop = flow {
            return Ok(());
        }
    }
}

/// The text of an ar header's field, without the padding spaces.
fn ar_field(field: &[u8]) -> &str {
    std::str::from_utf8(field).unwrap_or("").trim_end_matches(' ')
}

/// The members of an ar (GNU long names, BSD `#1/N` names; the symbol table is not a member).
fn walk_ar<S: Source>(source: &mut S, mut visit: impl FnMut(&Item, &mut Member<'_, S>) -> Result<Flow, String>) -> Result<(), String> {
    let mut magic = [0u8; 8];
    read_exact(source, &mut magic)?;
    if &magic != b"!<arch>\n" {
        return Err("not an ar archive".to_string());
    }
    let mut long_names: Vec<u8> = Vec::new();
    loop {
        let mut header = [0u8; 60];
        if !read_or_end(source, &mut header)? {
            return Ok(());
        }
        if &header[58..60] != b"`\n" {
            return Err("an ar member's header is not readable".to_string());
        }
        let raw_name = ar_field(&header[0..16]).to_string();
        let mtime = ar_field(&header[16..28]).to_string();
        let mut size: u64 = ar_field(&header[48..58]).parse().map_err(|_| "an ar member's size is not readable".to_string())?;
        let padded = size % 2;
        let mut member = Member { inner: &mut *source, left: size };
        let mut name = raw_name.trim_end_matches('/').to_string();
        let mut listed = true;
        if raw_name == "//" {
            // The long-name table: kept for the names that point into it.
            listed = false;
            if size <= AR_NAMES_MAX {
                long_names.clear();
                member.read_to_end(&mut long_names).map_err(io_text)?;
            }
        } else if raw_name == "/" || raw_name == "/SYM64/" {
            listed = false;
        } else if let Some(offset) = raw_name.strip_prefix('/').and_then(|digits| digits.parse::<usize>().ok()) {
            let tail = long_names.get(offset..).unwrap_or(&[]);
            let end = tail.iter().position(|byte| *byte == b'\n' || *byte == b'/').unwrap_or(tail.len());
            name = String::from_utf8_lossy(&tail[..end]).into_owned();
        } else if let Some(length) = raw_name.strip_prefix("#1/").and_then(|digits| digits.parse::<u64>().ok()) {
            // BSD: the name opens the member's data.
            if length > size || length > CPIO_NAME_MAX {
                return Err("an ar member's name is not readable".to_string());
            }
            let mut bytes = vec![0u8; length as usize];
            read_exact(&mut member, &mut bytes)?;
            let end = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
            name = String::from_utf8_lossy(&bytes[..end]).into_owned();
            size -= length;
        }
        let mut stop = false;
        if listed {
            let item = Item { name, size, is_dir: false, last_modified: Some(mtime).filter(|text| !text.is_empty()) };
            stop = matches!(visit(&item, &mut member)?, Flow::Stop);
        }
        member.finish().map_err(io_text)?;
        source.skip(padded).map_err(io_text)?;
        if stop {
            return Ok(());
        }
    }
}

/// A deb: its members, and the entries of its control and data tars under
/// `control/` and `data/`. A visitor that wants one entry gives `only` so the
/// other tar is not decoded.
fn walk_deb(source: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    walk_ar(source, |item, data| {
        let Some((prefix, suffix)) = ["control", "data"].iter().find_map(|prefix| {
            item.name.strip_prefix(prefix).and_then(|rest| rest.strip_prefix(".tar")).map(|suffix| (*prefix, suffix))
        }) else {
            // debian-binary: not wanted when one entry of a tar is.
            return if only.is_some() { Ok(Flow::Next) } else { visit(item, data) };
        };
        let Some(codec) = Codec::of_suffix(suffix) else { return Ok(Flow::Next) };
        if only.is_some_and(|wanted| !wanted.starts_with(&format!("{prefix}/"))) {
            return Ok(Flow::Next);
        }
        let decoded = decode(codec, &mut *data, budget, cut)?;
        let mut archive = tar::Archive::new(decoded);
        let mut stopped = false;
        let mut prefixed = |item: &Item, entry: &mut dyn Read| -> Result<Flow, String> {
            if item.name.is_empty() {
                return Ok(Flow::Next);
            }
            let item = Item { name: format!("{prefix}/{}", item.name), size: item.size, is_dir: item.is_dir, last_modified: item.last_modified.clone() };
            let flow = visit(&item, entry)?;
            stopped = matches!(flow, Flow::Stop);
            Ok(flow)
        };
        walk_tar(archive.entries().map_err(io_text)?, cut, &mut prefixed)?;
        Ok(if stopped { Flow::Stop } else { Flow::Next })
    })
}

/// An rpm's payload, a cpio, after the lead and the two headers.
fn walk_rpm(source: &mut File, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let mut lead = [0u8; 96];
    read_exact(source, &mut lead)?;
    if lead[..4] != [0xed, 0xab, 0xee, 0xdb] {
        return Err("not an rpm".to_string());
    }
    // The signature header is padded to 8 bytes, the main header is not.
    let mut taken = 96u64;
    for padded in [true, false] {
        let mut head = [0u8; 16];
        read_exact(source, &mut head)?;
        if head[..3] != [0x8e, 0xad, 0xe8] {
            return Err("an rpm's header is not readable".to_string());
        }
        let entries = u64::from(u32::from_be_bytes([head[8], head[9], head[10], head[11]]));
        let data = u64::from(u32::from_be_bytes([head[12], head[13], head[14], head[15]]));
        let body = entries * 16 + data;
        if body > RPM_HEADER_MAX {
            return Err("an rpm's header is too large".to_string());
        }
        source.skip(body).map_err(io_text)?;
        taken += 16 + body;
        if padded {
            source.skip((8 - taken % 8) % 8).map_err(io_text)?;
        }
    }
    let mut sniff = [0u8; 6];
    read_exact(source, &mut sniff)?;
    let Some(codec) = Codec::of_magic(&sniff) else { return Err("an rpm's payload is compressed in a way that is not read".to_string()) };
    let mut payload = decode(Some(codec), (&sniff[..]).chain(&mut *source), budget, cut)?;
    walk_cpio(&mut payload, visit)
}

/// Every entry of the container `file`, to `visit`. A single compressed file
/// is not one: [`list`] and [`extract`] take it apart themselves.
fn walk(format: Format, file: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    match format {
        Format::Single(_) => Err("a compressed file has one entry".to_string()),
        Format::Tar(None) => {
            // Seeks past each entry's data instead of reading it.
            let mut archive = tar::Archive::new(&mut *file);
            walk_tar(archive.entries_with_seek().map_err(io_text)?, cut, visit)
        }
        Format::Tar(Some(codec)) => {
            let mut archive = tar::Archive::new(decode(Some(codec), &mut *file, budget, cut)?);
            walk_tar(archive.entries().map_err(io_text)?, cut, visit)
        }
        Format::Cpio => walk_cpio(file, visit),
        Format::Ar => walk_ar(file, |item, data| visit(item, data)),
        Format::Deb => walk_deb(file, only, budget, cut, visit),
        Format::Rpm => walk_rpm(file, budget, cut, visit),
        Format::Shar => text::walk_shar(file, only, budget, cut, visit),
        Format::Hqx => text::walk_hqx(file, budget, cut, visit),
        Format::Arc => retro::walk_arc(file, visit),
        Format::Zoo => retro::walk_zoo(file, visit),
        Format::Arj => retro::walk_arj(file, visit),
        Format::Sit => retro::walk_sit(file, visit),
        Format::Sea => match retro::find_sit(file)? {
            Some(start) => retro::walk_sit_at(file, start, visit),
            None => Err("this self-extracting file holds no StuffIt archive that is read".to_string()),
        },
        Format::Pak => retro::walk_pak(file, visit),
        Format::Optical => match optical::walk_optical(file, only, true, &mut *visit) {
            // A disc with no ISO 9660 volume: a UDF one, or a disk image of another filesystem.
            Err(words) if words == optical::NO_ISO => fsimage::walk_unnamed(file, only, visit),
            other => other,
        },
        Format::Fs(kind) => fsimage::walk(kind, file, only, visit),
        Format::Msi => msi::walk_msi(file, only, visit),
        Format::Xar => package::walk_xar(file, only, budget, cut, visit),
        Format::Oci => oci::walk_oci(file, cut, visit),
        Format::Floppy => floppy::walk(file, only, visit),
        Format::DiscFile(kind) => discfile::walk(kind, file, only, budget, cut, visit),
        Format::Disk(image) => diskimage::walk(image, file, only, budget, cut, visit),
    }
}

/// The entries of the archive `file`, into `listing`, reading through at most
/// `max_read` decoded bytes. `single_name` is the one entry of a compressed
/// file. A listing the budget cut short says so.
pub fn list(format: Format, single_name: &str, mut file: File, max_read: u64, listing: &mut ArchiveListing) -> Result<(), String> {
    let cut = Cut::default();
    let result = if let Format::Single(codec) = format {
        // The size is what the stream decodes to; past the budget it is not known.
        let mut decoded = decode(Some(codec), &mut file, max_read, &cut)?;
        std::io::copy(&mut decoded, &mut std::io::sink()).map(|size| {
            listing.push(single_name.as_bytes(), size, false, None, false);
        }).map_err(io_text)
    } else {
        walk(format, &mut file, None, max_read, &cut, &mut |item, _data| {
            if item.name.is_empty() {
                return Ok(Flow::Next);
            }
            Ok(if listing.push(item.name.as_bytes(), item.size, item.is_dir, item.last_modified.clone(), false) { Flow::Next } else { Flow::Stop })
        })
    };
    match result {
        // The budget ends a stream: what was read is the listing.
        _ if cut.is_set() => {
            listing.truncated = true;
            Ok(())
        }
        other => other,
    }
}

/// The bytes of the entry `target` of the archive `file`: refused when it is
/// declared larger than `limit` or decodes to more, and not looked for through
/// more than `skip_max` decoded bytes.
pub fn extract(format: Format, target: &str, mut file: File, limit: u64, skip_max: u64) -> Result<Vec<u8>, String> {
    let cut = Cut::default();
    let budget = skip_max.saturating_add(limit);
    let read_all = |data: &mut dyn Read| -> Result<Vec<u8>, String> {
        let mut bytes = Vec::new();
        data.take(limit.saturating_add(1)).read_to_end(&mut bytes).map_err(io_text)?;
        if bytes.len() as u64 > limit {
            return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
        }
        Ok(bytes)
    };
    let outcome = if let Format::Single(codec) = format {
        decode(Some(codec), &mut file, budget, &cut).and_then(|mut decoded| read_all(&mut decoded)).map(Some)
    } else {
        let wanted = normalize(target).to_string();
        let mut found = None;
        let walked = walk(format, &mut file, Some(&wanted), budget, &cut, &mut |item, data| {
            if item.name != wanted {
                return Ok(Flow::Next);
            }
            if item.size > limit {
                return Err(ARCHIVE_ENTRY_TOO_LARGE.to_string());
            }
            found = Some(read_all(data)?);
            Ok(Flow::Stop)
        });
        walked.map(|()| found)
    };
    match outcome {
        Ok(Some(bytes)) if !cut.is_set() || format_is_single(format) => Ok(bytes),
        Ok(Some(_)) => Err(ARCHIVE_ENTRY_TOO_LARGE.to_string()),
        // A budget that ended the stream before the entry was reached.
        _ if cut.is_set() => Err(ARCHIVE_SKIP_TOO_LARGE.to_string()),
        Ok(None) => Err(format!("FILE_NOT_FOUND: {target}")),
        Err(error) => Err(error),
    }
}

fn format_is_single(format: Format) -> bool {
    matches!(format, Format::Single(_))
}

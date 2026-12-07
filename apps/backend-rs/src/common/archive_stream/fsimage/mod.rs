//! The filesystem images that are read as an archive: SquashFS, cramfs, romfs,
//! ext2/3/4, FAT and exFAT, UDF, JFFS2, and a CHD's disc. Each reader turns
//! the image's directory tree into [`Node`]s (a path, a size, and a key it
//! finds the data again by), and [`visit_nodes`] hands them to the visitor the
//! way every other container does.
//!
//! The image is a stranger's bytes, so every reader keeps to the same rules:
//! it reads only what the directories and the one wanted file need; a size
//! or a count the image declares is checked against a limit (and against
//! the file's own length) before anything is allocated; a directory that
//! points back at one already read is not entered again; the depth and the
//! number of entries are bounded. A file's bytes are only read when the
//! visitor asks (a listing never does), and at most as many as the entry
//! declares, which the visitor has already held to the extraction limit.

use super::{Deferred, Flow, Item, Visit};
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};

mod chd;
mod cramfs;
mod ext;
mod fat;
mod jffs2;
mod lzo;
mod squashfs;
mod udf;

pub(super) use udf::{find_udf, walk_udf};

/// An LZO1X block decoded into at most `max` bytes (lzop's blocks are the same code).
pub(in crate::common::archive_stream) fn lzo_block(src: &[u8], max: usize) -> Result<Vec<u8>, String> {
    lzo::decompress(src, max)
}

/// The FAT or exFAT volume that `disk` is, to `visit` (a volume of a bigger disk).
pub(in crate::common::archive_stream) fn walk_fat<D: Read + Seek>(disk: &mut D, only: Option<&str>, visit: Visit) -> Result<(), String> {
    fat::walk(disk, only, visit)
}

/// The ext2/3/4 volume that `disk` is, to `visit` (a volume of a bigger disk).
pub(in crate::common::archive_stream) fn walk_ext<D: Read + Seek>(disk: &mut D, only: Option<&str>, visit: Visit) -> Result<(), String> {
    ext::walk(disk, only, visit)
}

/// Whether a boot sector (512 bytes) is a FAT or an exFAT one.
pub(in crate::common::archive_stream) fn is_fat_boot(sector: &[u8]) -> bool {
    sector.len() >= 512 && sector[510] == 0x55 && sector[511] == 0xaa && (&sector[3..11] == b"EXFAT   " || fat::looks_like_fat(sector))
}

/// Whether a boot sector of a disk of `length` bytes is a FAT floppy's, with or without the 0x55 0xAA mark.
pub(in crate::common::archive_stream) fn is_floppy_fat(sector: &[u8], length: u64) -> bool {
    is_fat_boot(sector) || fat::looks_like_floppy(sector, length)
}

/// The most entries one image may list.
pub(super) const ENTRIES_MAX: usize = 200_000;
/// How deep the directories may nest.
pub(super) const DEPTH_MAX: usize = 64;
/// The most bytes of one directory (or of any table) read into memory.
pub(super) const TABLE_MAX: u64 = 64 * 1024 * 1024;
/// The longest path kept.
const PATH_MAX: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Squashfs,
    Cramfs,
    Romfs,
    Ext,
    Fat,
    Udf,
    Jffs2,
    Chd,
}

impl Kind {
    const NAMES: [(&'static str, Kind); 8] = [
        ("squashfs", Kind::Squashfs),
        ("cramfs", Kind::Cramfs),
        ("romfs", Kind::Romfs),
        ("ext", Kind::Ext),
        ("fat", Kind::Fat),
        ("udf", Kind::Udf),
        ("jffs2", Kind::Jffs2),
        ("chd", Kind::Chd),
    ];

    pub(super) fn token(self) -> &'static str {
        Self::NAMES.iter().find(|(_, kind)| *kind == self).map(|(name, _)| *name).unwrap_or("")
    }

    pub(super) fn parse(token: &str) -> Option<Self> {
        Self::NAMES.iter().find(|(name, _)| *name == token).map(|(_, kind)| *kind)
    }

    /// The image a (lowercased) file name stands for.
    pub(super) fn of_name(name: &str) -> Option<Self> {
        let ends = |suffixes: &[&str]| suffixes.iter().any(|suffix| name.ends_with(suffix));
        Some(if ends(&[".squashfs", ".sqsh", ".snap", ".appimage"]) {
            Kind::Squashfs
        } else if ends(&[".cramfs"]) {
            Kind::Cramfs
        } else if ends(&[".romfs"]) {
            Kind::Romfs
        } else if ends(&[".ext2", ".ext3", ".ext4"]) {
            Kind::Ext
        } else if ends(&[".fat", ".fat12", ".fat16", ".fat32", ".exfat"]) {
            Kind::Fat
        } else if ends(&[".udf"]) {
            Kind::Udf
        } else if ends(&[".jffs2"]) {
            Kind::Jffs2
        } else if ends(&[".chd"]) {
            Kind::Chd
        } else {
            return None;
        })
    }
}

/// A file or directory of an image.
pub(super) struct Node {
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
    pub modified: Option<String>,
    /// What the reader finds the data by (an inode, a cluster, an offset).
    pub key: u64,
    /// A second number for the reader's own use.
    pub aux: u64,
}

/// An image whose files' bytes can be read after its tree has been.
pub(super) trait Image {
    /// The bytes of the file `node`: at most `node.size` of them.
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String>;
}

/// Every node, in path order, to `visit` (the one `only` names, if given).
pub(super) fn visit_nodes<I: Image>(image: &mut I, mut nodes: Vec<Node>, only: Option<&str>, visit: Visit) -> Result<(), String> {
    nodes.sort_by(|left, right| left.path.cmp(&right.path));
    for node in &nodes {
        if only.is_some_and(|wanted| wanted != super::normalize(&node.path)) {
            continue;
        }
        let item = Item { name: node.path.clone(), size: if node.is_dir { 0 } else { node.size }, is_dir: node.is_dir, last_modified: node.modified.clone() };
        let mut data: Box<dyn Read + '_> = if node.is_dir {
            Box::new(std::io::empty())
        } else {
            Box::new(Deferred::new(|| {
                image.read_file(node).map(|bytes| Box::new(Cursor::new(bytes)) as Box<dyn Read>).map_err(std::io::Error::other)
            }))
        };
        if let Flow::Stop = visit(&item, &mut data)? {
            return Ok(());
        }
    }
    Ok(())
}

/// `parent/name` with the name made safe to show: a `/` in it is not a
/// separator, and a control character is not shown.
pub(super) fn join(parent: &str, name: &str) -> String {
    let name: String = name.chars().map(|c| if c == '/' || c == '\\' || c.is_control() { '_' } else { c }).collect();
    let mut path = if parent.is_empty() { name } else { format!("{parent}/{name}") };
    if path.len() > PATH_MAX {
        let mut end = PATH_MAX;
        while !path.is_char_boundary(end) {
            end -= 1;
        }
        path.truncate(end);
    }
    path
}

/// `YYYY-MM-DD HH:MM:SS` for seconds since 1970 (none when it is zero or out of range).
pub(super) fn unix_time(seconds: i64) -> Option<String> {
    if seconds <= 0 || seconds > 253_402_300_799 {
        return None;
    }
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    Some(format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}", rest / 3600, rest % 3600 / 60, rest % 60))
}

/// A little-endian number out of `bytes` (zero past the end).
pub(super) fn le(bytes: &[u8], at: usize, width: usize) -> u64 {
    let mut value = 0u64;
    for index in (0..width).rev() {
        value = value << 8 | u64::from(bytes.get(at + index).copied().unwrap_or(0));
    }
    value
}

/// A big-endian number out of `bytes` (zero past the end).
pub(super) fn be(bytes: &[u8], at: usize, width: usize) -> u64 {
    let mut value = 0u64;
    for index in 0..width {
        value = value << 8 | u64::from(bytes.get(at + index).copied().unwrap_or(0));
    }
    value
}

/// An image file with the place its filesystem starts at: every offset a
/// reader gives is from there, and a read past the end of the file is an
/// error before it allocates.
pub(super) struct Span<'a, D: Read + Seek = File> {
    pub file: &'a mut D,
    pub base: u64,
    pub len: u64,
}

impl<'a, D: Read + Seek> Span<'a, D> {
    pub fn new(file: &'a mut D, base: u64) -> Result<Self, String> {
        let end = file.seek(SeekFrom::End(0)).map_err(super::io_text)?;
        Ok(Self { file, base, len: end.saturating_sub(base) })
    }

    /// `count` bytes at `at`.
    pub fn read(&mut self, at: u64, count: u64) -> Result<Vec<u8>, String> {
        let end = at.checked_add(count).ok_or("an offset of this image is not valid")?;
        if end > self.len {
            return Err("this image ends before something it points at".to_string());
        }
        let mut bytes = vec![0u8; count as usize];
        self.file.seek(SeekFrom::Start(self.base + at)).map_err(super::io_text)?;
        self.file.read_exact(&mut bytes).map_err(super::io_text)?;
        Ok(bytes)
    }

    /// Up to `count` bytes at `at` (fewer at the end of the file).
    pub fn read_some(&mut self, at: u64, count: u64) -> Result<Vec<u8>, String> {
        let end = at.saturating_add(count).min(self.len);
        if at >= end {
            return Ok(Vec::new());
        }
        self.read(at, end - at)
    }
}

/// Every kind of image `file` is, by what its first bytes say, in the order
/// they are tried: for an image that has no name to say what it is.
pub(super) fn sniff(file: &mut File) -> Option<Kind> {
    let mut head = vec![0u8; 4096];
    file.seek(SeekFrom::Start(0)).ok()?;
    let read = file.read(&mut head).ok()?;
    head.truncate(read);
    if head.starts_with(b"hsqs") || head.starts_with(b"sqsh") {
        return Some(Kind::Squashfs);
    }
    if head.starts_with(b"-rom1fs-") {
        return Some(Kind::Romfs);
    }
    if head.starts_with(&[0x45, 0x3d, 0xcd, 0x28]) || head.starts_with(&[0x28, 0xcd, 0x3d, 0x45]) {
        return Some(Kind::Cramfs);
    }
    if head.starts_with(b"MComprHD") {
        return Some(Kind::Chd);
    }
    if head.len() >= 1082 && head[1080] == 0x53 && head[1081] == 0xef {
        return Some(Kind::Ext);
    }
    if head.len() >= 512 && head[510] == 0x55 && head[511] == 0xaa && (&head[3..11] == b"EXFAT   " || fat::looks_like_fat(&head)) {
        return Some(Kind::Fat);
    }
    if matches!(le(&head, 0, 2), 0x1985 | 0x8519) {
        return Some(Kind::Jffs2);
    }
    None
}

/// Every file of the image `kind`, to `visit`.
pub(super) fn walk(kind: Kind, file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    match kind {
        Kind::Squashfs => squashfs::walk(file, only, visit),
        Kind::Cramfs => cramfs::walk_cramfs(file, only, visit),
        Kind::Romfs => cramfs::walk_romfs(file, only, visit),
        Kind::Ext => ext::walk(file, only, visit),
        Kind::Fat => fat::walk(file, only, visit),
        Kind::Udf => walk_udf(file, only, visit),
        Kind::Jffs2 => jffs2::walk(file, only, visit),
        Kind::Chd => chd::walk(file, only, visit),
    }
}

/// A disc or disk image with no ISO 9660 volume, or no name that says what
/// it is: whichever of the filesystems it holds.
pub(super) fn walk_unnamed(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    if find_udf(file).is_some() {
        return walk_udf(file, only, visit);
    }
    match sniff(file) {
        Some(Kind::Chd) | None => Err("this image holds no ISO 9660, UDF or other filesystem that is read".to_string()),
        Some(kind) => walk(kind, file, only, visit),
    }
}

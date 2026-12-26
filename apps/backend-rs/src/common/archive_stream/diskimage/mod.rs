//! Disk images of Apple and Windows: the files of the filesystem inside `.hfs`,
//! `.dmg`, `.sparseimage`, `.apfs` and `.ntfs` images, and the ones a `.wim` holds.
//! (The images of Linux, embedded systems and CDs are `fsimage`.)
//!
//! An image is read as a *disk*: something to read and seek in. A bare volume
//! is a file; a DMG and a sparse image are a disk made of their chunks and
//! bands ([`dmg`], [`sparse`]). A disk is searched for a filesystem at its
//! start, then for a partition table (GPT, Apple partition map, MBR), and each
//! volume found is walked by the reader of its filesystem ([`hfsplus`],
//! [`apfs`], [`ntfs`], and the FAT and ext readers of `fsimage`, which take
//! any disk, so a DMG can hold them too).
//!
//! Nothing here mounts anything or writes: the readers take the bytes that a
//! stranger's image declares and bound every count, offset and depth they use
//! (the same rule as `common::archive`, security-review-2026-10-06.md SR-28).

use super::{Flow, Item, Visit};
use std::io::{Read, Seek, SeekFrom};

pub(super) mod apfs;
pub(super) mod dmg;
pub(super) mod hfsplus;
pub(super) mod ntfs;
pub(super) mod sparse;
pub(super) mod wim;
mod lzms;
mod wim_codec;

/// Where a seek in a disk of `length` bytes, now at `at`, lands; a place before the start is an error.
fn seek_target(at: u64, length: u64, to: SeekFrom) -> std::io::Result<u64> {
    let target = match to {
        SeekFrom::Start(place) => i128::from(place),
        SeekFrom::Current(by) => i128::from(at) + i128::from(by),
        SeekFrom::End(by) => i128::from(length) + i128::from(by),
    };
    u64::try_from(target).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))
}

/// The most files of one volume read.
pub(super) const ENTRIES_MAX: usize = 200_000;
/// The deepest directory followed.
pub(super) const DEPTH_MAX: usize = 64;
/// The most partitions a table lists.
const PARTITIONS_MAX: usize = 128;

pub(super) trait Disk: Read + Seek {}
impl<T: Read + Seek> Disk for T {}

/// What an image file is, by its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Image {
    Hfs,
    Dmg,
    Sparse,
    Apfs,
    Ntfs,
    Wim,
}

impl Image {
    pub fn of_name(name: &str) -> Option<Self> {
        let ends = |suffixes: &[&str]| suffixes.iter().any(|suffix| name.ends_with(suffix));
        Some(if ends(&[".hfs"]) {
            Image::Hfs
        } else if ends(&[".dmg"]) {
            Image::Dmg
        } else if ends(&[".sparseimage"]) {
            Image::Sparse
        } else if ends(&[".apfs"]) {
            Image::Apfs
        } else if ends(&[".ntfs"]) {
            Image::Ntfs
        } else if ends(&[".wim", ".esd", ".swm"]) {
            Image::Wim
        } else {
            return None;
        })
    }

    pub fn token(self) -> &'static str {
        match self {
            Image::Hfs => "hfs",
            Image::Dmg => "dmg",
            Image::Sparse => "sparseimage",
            Image::Apfs => "apfs",
            Image::Ntfs => "ntfs",
            Image::Wim => "wim",
        }
    }

    pub fn parse(token: &str) -> Option<Self> {
        Some(match token {
            "hfs" => Image::Hfs,
            "dmg" => Image::Dmg,
            "sparseimage" => Image::Sparse,
            "apfs" => Image::Apfs,
            "ntfs" => Image::Ntfs,
            "wim" => Image::Wim,
            _ => return None,
        })
    }
}

/// The files of the image `file`, to `visit`.
pub(super) fn walk(image: Image, file: &mut std::fs::File, only: Option<&str>, budget: u64, cut: &super::Cut, visit: Visit) -> Result<(), String> {
    match image {
        Image::Wim => wim::walk_wim(file, only, budget, cut, visit),
        Image::Dmg => {
            let mut disk = dmg::Dmg::open(file, budget, cut)?;
            walk_disk(&mut disk, only, visit)
        }
        Image::Sparse => {
            let mut disk = sparse::Sparse::open(file)?;
            walk_disk(&mut disk, only, visit)
        }
        Image::Hfs | Image::Apfs | Image::Ntfs => walk_disk(file, only, visit),
    }
}

/// The filesystems the readers know.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fs {
    HfsPlus,
    Apfs,
    Ntfs,
    Fat,
    Ext,
}

/// A part of a disk, read as a disk of its own.
pub(super) struct Window<'a, D> {
    disk: &'a mut D,
    start: u64,
    len: u64,
    at: u64,
}

impl<'a, D: Disk> Window<'a, D> {
    pub(super) fn new(disk: &'a mut D, start: u64, len: u64) -> Self {
        Self { disk, start, len, at: 0 }
    }
}

impl<D: Disk> Read for Window<'_, D> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let room = self.len.saturating_sub(self.at);
        let take = buf.len().min(usize::try_from(room).unwrap_or(usize::MAX));
        if take == 0 {
            return Ok(0);
        }
        self.disk.seek(SeekFrom::Start(self.start + self.at))?;
        let read = self.disk.read(&mut buf[..take])?;
        self.at += read as u64;
        Ok(read)
    }
}

impl<D: Disk> Seek for Window<'_, D> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let target = match to {
            SeekFrom::Start(at) => i128::from(at),
            SeekFrom::Current(by) => i128::from(self.at) + i128::from(by),
            SeekFrom::End(by) => i128::from(self.len) + i128::from(by),
        };
        if target < 0 {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        self.at = u64::try_from(target).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        Ok(self.at)
    }
}

fn disk_len(disk: &mut impl Disk) -> Result<u64, String> {
    disk.seek(SeekFrom::End(0)).map_err(super::io_text)
}

/// `buf.len()` bytes at `at` of the disk; `false` when the disk is shorter.
pub(super) fn read_at(disk: &mut impl Disk, at: u64, buf: &mut [u8]) -> bool {
    disk.seek(SeekFrom::Start(at)).is_ok() && disk.read_exact(buf).is_ok()
}

fn probe(disk: &mut impl Disk, start: u64) -> Option<Fs> {
    let mut head = [0u8; 64];
    if read_at(disk, start, &mut head) {
        if &head[3..11] == b"NTFS    " {
            return Some(Fs::Ntfs);
        }
        if &head[32..36] == b"NXSB" {
            return Some(Fs::Apfs);
        }
    }
    let mut boot = [0u8; 512];
    if read_at(disk, start, &mut boot) && super::fsimage::is_fat_boot(&boot) {
        return Some(Fs::Fat);
    }
    let mut magic = [0u8; 2];
    if read_at(disk, start + 1024 + 56, &mut magic) && magic == [0x53, 0xef] {
        return Some(Fs::Ext);
    }
    let mut header = [0u8; 2];
    if read_at(disk, start + 1024, &mut header) {
        if matches!(&header, b"H+" | b"HX") {
            return Some(Fs::HfsPlus);
        }
        // A classic HFS wrapper that holds an HFS+ volume (`BD`, embedded signature at 0x7C).
        if &header == b"BD" {
            return hfsplus::embedded(disk, start).map(|_| Fs::HfsPlus);
        }
    }
    None
}

/// A volume found on a disk.
struct Volume {
    start: u64,
    len: u64,
    label: String,
}

pub(super) fn be16(bytes: &[u8], at: usize) -> u16 {
    u16::from_be_bytes([bytes[at], bytes[at + 1]])
}

pub(super) fn be32(bytes: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

pub(super) fn be64(bytes: &[u8], at: usize) -> u64 {
    u64::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
}

pub(super) fn le16(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

pub(super) fn le32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

pub(super) fn le64(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3], bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
}

/// The text of a fixed field, up to its first NUL.
fn c_text(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

/// The partitions of an Apple partition map.
fn apple_partitions(disk: &mut impl Disk, total: u64, out: &mut Vec<Volume>) {
    let mut head = [0u8; 8];
    if !read_at(disk, 0, &mut head) || &head[..2] != b"ER" {
        return;
    }
    let block = u64::from(be16(&head, 2));
    if !(512..=4096).contains(&block) || !block.is_power_of_two() {
        return;
    }
    let mut entry = [0u8; 128];
    let mut count = 1;
    let mut index = 0u64;
    while index < count.min(PARTITIONS_MAX as u64) {
        if !read_at(disk, (index + 1) * block, &mut entry) || &entry[..2] != b"PM" {
            return;
        }
        count = u64::from(be32(&entry, 4));
        let (start, blocks) = (u64::from(be32(&entry, 8)) * block, u64::from(be32(&entry, 12)) * block);
        let kind = c_text(&entry[48..80]);
        if blocks > 0 && start < total && !kind.starts_with("Apple_partition_map") && !kind.starts_with("Apple_Free") && !kind.starts_with("Apple_Driver") {
            let name = c_text(&entry[16..48]);
            out.push(Volume { start, len: blocks.min(total - start), label: if name.is_empty() { kind } else { name } });
        }
        index += 1;
    }
}

/// The partitions of a GPT (512-byte sectors).
fn gpt_partitions(disk: &mut impl Disk, total: u64, out: &mut Vec<Volume>) {
    let mut head = [0u8; 92];
    if !read_at(disk, 512, &mut head) || &head[..8] != b"EFI PART" {
        return;
    }
    let (table, count, size) = (le64(&head, 72), le32(&head, 80) as usize, le32(&head, 84) as usize);
    if !(128..=1024).contains(&size) || table.checked_mul(512).is_none() {
        return;
    }
    let mut entry = vec![0u8; size];
    for index in 0..count.min(PARTITIONS_MAX) {
        let Some(at) = (table * 512).checked_add((index * size) as u64) else { return };
        if !read_at(disk, at, &mut entry) {
            return;
        }
        if entry[..16].iter().all(|byte| *byte == 0) {
            continue;
        }
        let (first, last) = (le64(&entry, 32), le64(&entry, 40));
        let (Some(start), Some(end)) = (first.checked_mul(512), last.checked_add(1).and_then(|sectors| sectors.checked_mul(512))) else { continue };
        if end <= start || start >= total {
            continue;
        }
        let units: Vec<u16> = entry[56..size.min(128)].as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).take_while(|unit| *unit != 0).collect();
        let name = String::from_utf16_lossy(&units);
        out.push(Volume { start, len: end.min(total) - start, label: if name.is_empty() { format!("partition {}", out.len() + 1) } else { name } });
    }
}

/// The primary partitions of an MBR.
fn mbr_partitions(disk: &mut impl Disk, total: u64, out: &mut Vec<Volume>) {
    let mut sector = [0u8; 512];
    if !read_at(disk, 0, &mut sector) || sector[510] != 0x55 || sector[511] != 0xaa {
        return;
    }
    for index in 0..4 {
        let entry = &sector[446 + index * 16..462 + index * 16];
        let (kind, first, sectors) = (entry[4], u64::from(le32(entry, 8)), u64::from(le32(entry, 12)));
        // Empty, extended, and the protective entry of a GPT.
        if kind == 0 || kind == 0x05 || kind == 0x0f || kind == 0xee || sectors == 0 {
            continue;
        }
        let start = first * 512;
        if start < total {
            out.push(Volume { start, len: (sectors * 512).min(total - start), label: format!("partition {}", index + 1) });
        }
    }
}

/// Every file of every volume of the disk, to `visit`.
pub(super) fn walk_disk(disk: &mut impl Disk, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let total = disk_len(disk)?;
    if let Some(fs) = probe(disk, 0) {
        return walk_volume(disk, fs, 0, total, "", only, visit);
    }
    let mut volumes = Vec::new();
    gpt_partitions(disk, total, &mut volumes);
    if volumes.is_empty() {
        apple_partitions(disk, total, &mut volumes);
    }
    if volumes.is_empty() {
        mbr_partitions(disk, total, &mut volumes);
    }
    let mut found = Vec::new();
    for volume in volumes {
        if let Some(fs) = probe(disk, volume.start) {
            found.push((volume, fs));
        }
    }
    if found.is_empty() {
        return Err("this image holds no HFS+, APFS, NTFS, FAT or ext volume that is read".to_string());
    }
    let several = found.len() > 1;
    for (volume, fs) in found {
        let prefix = if several { format!("{}/", volume.label.replace('/', "_")) } else { String::new() };
        let mut stopped = false;
        let mut forward = |item: &Item, data: &mut dyn Read| -> Result<Flow, String> {
            let flow = visit(item, data)?;
            stopped = matches!(flow, Flow::Stop);
            Ok(flow)
        };
        walk_volume(disk, fs, volume.start, volume.len, &prefix, only, &mut forward)?;
        if stopped {
            return Ok(());
        }
    }
    Ok(())
}

fn walk_volume(disk: &mut impl Disk, fs: Fs, start: u64, len: u64, prefix: &str, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut window = Window::new(disk, start, len);
    match fs {
        Fs::HfsPlus => hfsplus::walk_hfsplus(&mut window, prefix, only, visit),
        Fs::Apfs => apfs::walk_apfs(&mut window, prefix, only, visit),
        Fs::Ntfs => ntfs::walk_ntfs(&mut window, prefix, only, visit),
        Fs::Fat => walk_unprefixed(&mut window, prefix, only, visit, super::fsimage::walk_fat),
        Fs::Ext => walk_unprefixed(&mut window, prefix, only, visit, super::fsimage::walk_ext),
    }
}

/// A reader of a filesystem that names its files from the volume's root: the
/// volume's label goes in front of every name, and comes off the wanted one.
fn walk_unprefixed<D: Disk>(disk: &mut D, prefix: &str, only: Option<&str>, visit: Visit, read: fn(&mut D, Option<&str>, Visit) -> Result<(), String>) -> Result<(), String> {
    let wanted = match only {
        Some(name) => match name.strip_prefix(prefix) {
            Some(rest) => Some(rest),
            None => return Ok(()),
        },
        None => None,
    };
    let mut forward = |item: &Item, data: &mut dyn Read| -> Result<Flow, String> {
        let named = Item { name: format!("{prefix}{}", item.name), size: item.size, is_dir: item.is_dir, last_modified: item.last_modified.clone() };
        visit(&named, data)
    };
    read(disk, wanted, &mut forward)
}

/// A stretch of a volume's data: at `pos` (a byte of the volume), or a hole.
#[derive(Clone, Copy, Debug)]
pub(super) struct Run {
    pub pos: Option<u64>,
    pub len: u64,
}

/// The bytes of a file as runs of a volume, `size` of them.
#[derive(Clone, Debug, Default)]
pub(super) struct Runs {
    pub list: Vec<Run>,
    pub size: u64,
}

impl Runs {
    /// Fills `buf` from `offset`; a short or missing run is an error.
    pub(super) fn read_at(&self, disk: &mut impl Disk, mut offset: u64, buf: &mut [u8]) -> Result<(), String> {
        let mut done = 0usize;
        if offset.saturating_add(buf.len() as u64) > self.size {
            return Err("a read past the end of a file of the image".to_string());
        }
        for run in &self.list {
            if done == buf.len() {
                break;
            }
            if offset >= run.len {
                offset -= run.len;
                continue;
            }
            let take = ((run.len - offset).min((buf.len() - done) as u64)) as usize;
            match run.pos {
                Some(pos) => {
                    disk.seek(SeekFrom::Start(pos + offset)).map_err(super::io_text)?;
                    disk.read_exact(&mut buf[done..done + take]).map_err(super::io_text)?;
                }
                None => buf[done..done + take].fill(0),
            }
            done += take;
            offset = 0;
        }
        if done == buf.len() { Ok(()) } else { Err("a file of the image is shorter than it says".to_string()) }
    }
}

/// A file read from its runs, one piece at a time.
pub(super) struct RunReader<'a, D> {
    pub disk: &'a mut D,
    pub runs: &'a Runs,
    pub at: u64,
}

impl<D: Disk> Read for RunReader<'_, D> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let left = self.runs.size.saturating_sub(self.at);
        let take = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX)).min(1 << 20);
        if take == 0 {
            return Ok(0);
        }
        self.runs.read_at(self.disk, self.at, &mut buf[..take]).map_err(std::io::Error::other)?;
        self.at += take as u64;
        Ok(take)
    }
}

/// A reader that fails with its message when it is first read: the way to
/// hand the visitor an entry that is listed but not unpacked.
pub(super) struct Refused(pub &'static str);

impl Read for Refused {
    fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other(self.0))
    }
}

/// `seconds` since 1970-01-01 as the explorer shows a moment.
pub(super) fn unix_time(seconds: i64) -> Option<String> {
    super::unix_text(seconds)
}

//! An optical disc image: the ISO 9660 filesystem inside `.iso`, `.img`,
//! `.mdf` (Alcohol 120%), `.nrg` (Nero) and `.cdi` (DiscJuggler) images. The
//! images differ only in how a sector sits in the file: 2048 bytes of data
//! alone, or a raw 2352-byte sector with a 16 or 24-byte head in front of its
//! 2048 bytes (or a 2336-byte sector with an 8-byte one). The place where the
//! volume descriptor stands says which; the three images that keep their
//! tracks from the start of the file (the rest of the file is a trailer or
//! control data) need nothing else.
//!
//! Names are Joliet's (UCS-2) when the disc has them, else Rock Ridge's `NM`,
//! else the ISO names without their `;1`.

use super::{read_exact, utf16_be_name, Flow, Item, Visit};
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};

/// What a disc without an ISO 9660 volume says, which the caller may answer with another filesystem.
pub(super) const NO_ISO: &str = "this image holds no ISO 9660 filesystem at a place that is read";
const BLOCK: u64 = 2048;
/// The sector layouts looked for: the bytes a sector takes in the file and
/// where its 2048 bytes of data begin.
const LAYOUTS: [(u64, u64); 6] = [(2048, 0), (2352, 16), (2352, 24), (2336, 8), (2448, 16), (2448, 24)];
const ENTRIES_MAX: usize = 200_000;
const DIRECTORY_MAX: u64 = 16 * 1024 * 1024;
const DEPTH_MAX: usize = 64;

#[derive(Clone, Copy)]
pub(in crate::common::archive_stream) struct Layout {
    sector: u64,
    head: u64,
}

impl Layout {
    fn position(self, block: u64) -> u64 {
        block * self.sector + self.head
    }
}

fn read_block<R: Read + Seek>(file: &mut R, layout: Layout, block: u64, out: &mut [u8; 2048]) -> Result<(), String> {
    file.seek(SeekFrom::Start(layout.position(block))).map_err(super::io_text)?;
    read_exact(file, out)
}

/// Where the volume descriptors are (block 16), if this is an ISO 9660 image.
pub(in crate::common::archive_stream) fn find_layout<R: Read + Seek>(file: &mut R) -> Option<Layout> {
    for (sector, head) in LAYOUTS {
        let layout = Layout { sector, head };
        let mut mark = [0u8; 6];
        if file.seek(SeekFrom::Start(layout.position(16))).is_ok() && file.read_exact(&mut mark).is_ok() && &mark[1..] == b"CD001" && mark[0] <= 2 {
            return Some(layout);
        }
    }
    None
}

/// A file or directory found on the disc.
struct Found {
    name: String,
    extent: u64,
    size: u64,
    is_dir: bool,
    modified: Option<String>,
}

/// How the names of a tree are spelled.
#[derive(Clone, Copy, PartialEq)]
enum Names {
    Iso,
    Joliet,
}

fn recorded_time(bytes: &[u8]) -> Option<String> {
    let (year, month, day, hour, minute, second) = (1900 + i64::from(bytes[0]), i64::from(bytes[1]), i64::from(bytes[2]), i64::from(bytes[3]), i64::from(bytes[4]), i64::from(bytes[5]));
    ((1..=12).contains(&month) && (1..=31).contains(&day) && hour < 24 && minute < 60 && second < 60)
        .then(|| format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}"))
}

/// A Rock Ridge name: the `NM` records of the system use area.
fn rock_ridge_name(area: &[u8]) -> Option<String> {
    let mut name = Vec::new();
    let mut found = false;
    let mut at = 0;
    while at + 4 <= area.len() {
        let length = usize::from(area[at + 2]);
        if length < 4 || at + length > area.len() {
            break;
        }
        if &area[at..at + 2] == b"NM" && length > 5 {
            let flags = area[at + 4];
            // Bits 1 and 2 name `.` and `..`, not a file.
            if flags & 0x06 == 0 {
                name.extend_from_slice(&area[at + 5..at + length]);
                found = true;
            }
        }
        at += length;
    }
    found.then(|| String::from_utf8_lossy(&name).into_owned())
}

fn plain_name(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.split(';').next().unwrap_or("");
    text.trim_end_matches('.').to_string()
}

/// The records of the directory at `extent`, below `path`.
fn directory<R: Read + Seek>(file: &mut R, layout: Layout, extent: u64, size: u64, names: Names, path: &str, out: &mut Vec<Found>, subdirectories: &mut Vec<(u64, u64, String)>, rock: &mut bool) -> Result<(), String> {
    if size > DIRECTORY_MAX {
        return Err("a directory of this disc is too large".to_string());
    }
    let blocks = size.div_ceil(BLOCK);
    let mut block = [0u8; 2048];
    for index in 0..blocks {
        read_block(file, layout, extent + index, &mut block)?;
        let mut at = 0usize;
        while at < 2048 {
            let length = usize::from(block[at]);
            if length == 0 {
                break;
            }
            if length < 34 || at + length > 2048 {
                return Err("a directory record of this disc is not readable".to_string());
            }
            let record = &block[at..at + length];
            at += length;
            let name_len = usize::from(record[32]);
            if 33 + name_len > record.len() {
                return Err("a directory record of this disc is not readable".to_string());
            }
            let raw = &record[33..33 + name_len];
            // `.` and `..`.
            if raw == [0] || raw == [1] {
                continue;
            }
            let is_dir = record[25] & 2 != 0;
            let name = match names {
                Names::Joliet => utf16_be_name(raw).split(';').next().unwrap_or("").to_string(),
                Names::Iso => {
                    // The system use area follows the name, which is padded to an even length.
                    let area_start = 33 + name_len + usize::from(name_len % 2 == 0);
                    match record.get(area_start..).and_then(rock_ridge_name) {
                        Some(name) => {
                            *rock = true;
                            name
                        }
                        None => plain_name(raw),
                    }
                }
            };
            let name = name.replace('/', "_");
            let full = if path.is_empty() { name } else { format!("{path}/{name}") };
            let (extent, size) = (u64::from(u32::from_le_bytes([record[2], record[3], record[4], record[5]])), u64::from(u32::from_le_bytes([record[10], record[11], record[12], record[13]])));
            if is_dir {
                subdirectories.push((extent, size, full.clone()));
            }
            out.push(Found { name: full, extent, size, is_dir, modified: recorded_time(&record[18..25]) });
            if out.len() > ENTRIES_MAX {
                return Err("this disc has too many files".to_string());
            }
        }
    }
    Ok(())
}

/// The data of a file of the disc, block by block.
struct Extent<'a, R> {
    file: &'a mut R,
    layout: Layout,
    block: u64,
    left: u64,
    buffer: [u8; 2048],
    at: usize,
    have: usize,
}

impl<R: Read + Seek> Read for Extent<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.have {
            if self.left == 0 {
                return Ok(0);
            }
            self.file.seek(SeekFrom::Start(self.layout.position(self.block)))?;
            let take = self.left.min(BLOCK) as usize;
            self.file.read_exact(&mut self.buffer[..take])?;
            self.block += 1;
            self.left -= take as u64;
            self.at = 0;
            self.have = take;
        }
        let count = buf.len().min(self.have - self.at);
        buf[..count].copy_from_slice(&self.buffer[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

/// Every file of the disc, to `visit`.
pub(super) fn walk_optical<R: Read + Seek>(file: &mut R, only: Option<&str>, udf_fallback: bool, visit: Visit) -> Result<(), String> {
    let Some(layout) = find_layout(file) else {
        // No ISO 9660: a UDF disc, or a disk image that holds another filesystem.
        return Err(NO_ISO.to_string());
    };
    // The descriptors: the primary one, and a Joliet one when there is one.
    let (mut primary, mut joliet) = (None, None);
    let mut block = [0u8; 2048];
    for index in 16..16 + 32 {
        read_block(file, layout, index, &mut block)?;
        if &block[1..6] != b"CD001" {
            break;
        }
        match block[0] {
            1 if primary.is_none() => primary = Some(block[156..190].to_vec()),
            2 if joliet.is_none() && matches!(&block[88..91], b"%/@" | b"%/C" | b"%/E") => joliet = Some(block[156..190].to_vec()),
            255 => break,
            _ => {}
        }
    }
    let (root, names) = match (joliet, primary) {
        (Some(root), _) => (root, Names::Joliet),
        (None, Some(root)) => (root, Names::Iso),
        _ => return Err("this image has no primary volume descriptor".to_string()),
    };
    let root_extent = u64::from(u32::from_le_bytes([root[2], root[3], root[4], root[5]]));
    let root_size = u64::from(u32::from_le_bytes([root[10], root[11], root[12], root[13]]));
    let mut found: Vec<Found> = Vec::new();
    let mut rock = false;
    let mut pending = vec![(root_extent, root_size, String::new(), 0usize)];
    let mut seen = HashSet::new();
    while let Some((extent, size, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(extent) {
            continue;
        }
        let mut subdirectories = Vec::new();
        directory(file, layout, extent, size, names, &path, &mut found, &mut subdirectories, &mut rock)?;
        // Popped last-first, so the subdirectories come out in the order they were recorded.
        pending.extend(subdirectories.into_iter().rev().map(|(extent, size, path)| (extent, size, path, depth + 1)));
    }
    // A disc whose ISO names are the bare 8.3 ones (no Joliet, no Rock Ridge) that also has a UDF
    // volume is shown by the UDF: it holds the same files under their real names.
    if names == Names::Iso && !rock && udf_fallback && super::fsimage::find_udf(file).is_some() {
        return Err(NO_ISO.to_string());
    }
    found.sort_by(|left, right| left.name.cmp(&right.name));
    for entry in found {
        if only.is_some_and(|wanted| wanted != super::normalize(&entry.name)) {
            continue;
        }
        let item = Item { name: entry.name.clone(), size: if entry.is_dir { 0 } else { entry.size }, is_dir: entry.is_dir, last_modified: entry.modified.clone() };
        let mut data = Extent { file, layout, block: entry.extent, left: if entry.is_dir { 0 } else { entry.size }, buffer: [0; 2048], at: 0, have: 0 };
        if let Flow::Stop = visit(&item, &mut data)? {
            return Ok(());
        }
    }
    Ok(())
}

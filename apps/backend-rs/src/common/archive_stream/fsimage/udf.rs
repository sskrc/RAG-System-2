//! UDF, the filesystem of DVDs and many data discs, up to the 2.0x forms
//! (a plain, or sparable, partition; a virtual or metadata partition is
//! refused). A disc that holds both ISO 9660 and UDF (a "bridge" disc, any
//! DVD-Video) is shown by its ISO 9660 volume when that has Joliet or Rock
//! Ridge names, and by the UDF when the ISO names are the bare 8.3 ones: the
//! UDF names the same files under their real names. A disc with no ISO 9660
//! volume, or a name that says UDF (`.udf`), is read as UDF.

use super::{join, le, visit_nodes, Image, Node, DEPTH_MAX, ENTRIES_MAX, TABLE_MAX};
use super::super::Visit;
use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const BLOCK: u64 = 2048;
/// How a sector sits in the image: its bytes in the file, and where its 2048 bytes of data begin.
const LAYOUTS: [(u64, u64); 4] = [(2048, 0), (2352, 16), (2352, 24), (2336, 8)];
const ADS_MAX: usize = 1 << 20;
const SEQUENCE_SECTORS: u64 = 256;

#[derive(Clone, Copy)]
pub(in crate::common::archive_stream) struct Layout {
    sector: u64,
    head: u64,
}

/// The layout of the image if its volume recognition area has a UDF (`NSR02` or `NSR03`).
pub(in crate::common::archive_stream) fn find_udf<R: Read + Seek>(file: &mut R) -> Option<Layout> {
    for (sector, head) in LAYOUTS {
        let mut saw_begin = false;
        for block in 16..40u64 {
            let mut mark = [0u8; 6];
            if file.seek(SeekFrom::Start(block * sector + head)).is_err() || file.read_exact(&mut mark).is_err() {
                break;
            }
            match &mark[1..] {
                b"BEA01" => saw_begin = true,
                b"NSR02" | b"NSR03" if saw_begin => return Some(Layout { sector, head }),
                b"CD001" | b"TEA01" | b"BOOT2" | b"CDW02" => {}
                _ => break,
            }
        }
    }
    None
}

struct Disc<'a> {
    file: &'a mut File,
    layout: Layout,
    /// The sector each partition (by its index in the logical volume's maps) starts at.
    partitions: Vec<u64>,
}

struct Entry {
    kind: u8,
    size: u64,
    mtime: Option<String>,
    /// How the data is held: 0 short, 1 long, 3 inside the entry.
    alloc: u8,
    area: Vec<u8>,
    partition: u64,
}

fn timestamp(bytes: &[u8]) -> Option<String> {
    let (year, month, day, hour, minute, second) = (le(bytes, 2, 2), le(bytes, 4, 1), le(bytes, 5, 1), le(bytes, 6, 1), le(bytes, 7, 1), le(bytes, 8, 1));
    ((1970..9999).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day) && hour < 24 && minute < 60 && second < 60)
        .then(|| format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}"))
}

impl Disc<'_> {
    fn sector(&mut self, number: u64) -> Result<Vec<u8>, String> {
        let mut out = vec![0u8; BLOCK as usize];
        self.file.seek(SeekFrom::Start(number * self.layout.sector + self.layout.head)).map_err(super::super::io_text)?;
        self.file.read_exact(&mut out).map_err(|_| "this disc ends before something it points at".to_string())?;
        Ok(out)
    }

    fn partition_sector(&self, partition: u64, block: u64) -> Result<u64, String> {
        self.partitions.get(partition as usize).map(|start| start + block).ok_or_else(|| "a block of this UDF is in a partition it does not have".to_string())
    }

    /// The File Entry at `block` of `partition`.
    fn entry(&mut self, partition: u64, block: u64) -> Result<Entry, String> {
        let sector = self.partition_sector(partition, block)?;
        let bytes = self.sector(sector)?;
        let (tag, extended) = (le(&bytes, 0, 2), le(&bytes, 0, 2) == 266);
        if tag != 261 && tag != 266 {
            return Err("a file entry of this UDF is not valid".to_string());
        }
        let kind = bytes[27];
        let flags = le(&bytes, 34, 2);
        let (ea_at, ad_at, mtime_at, fixed) = if extended { (208, 212, 92, 216) } else { (168, 172, 84, 176) };
        let (ea_len, ad_len) = (le(&bytes, ea_at, 4) as usize, le(&bytes, ad_at, 4) as usize);
        let start = fixed + ea_len;
        if ad_len > bytes.len().saturating_sub(start) {
            return Err("a file entry of this UDF has more descriptors than fit".to_string());
        }
        Ok(Entry {
            kind,
            size: le(&bytes, 56, 8),
            mtime: timestamp(&bytes[mtime_at..mtime_at + 12]),
            alloc: (flags & 7) as u8,
            area: bytes[start..start + ad_len].to_vec(),
            partition,
        })
    }

    /// The first `want` bytes of what `entry` holds.
    fn data(&mut self, entry: &Entry, want: u64) -> Result<Vec<u8>, String> {
        if entry.alloc == 3 {
            return Ok(entry.area[..entry.area.len().min(want as usize)].to_vec());
        }
        if entry.alloc > 1 {
            return Err("this UDF holds a file in extended descriptors, which are not read".to_string());
        }
        let step = if entry.alloc == 0 { 8 } else { 16 };
        let mut out: Vec<u8> = Vec::with_capacity(want.min(64 << 20) as usize);
        let mut area = entry.area.clone();
        let mut at = 0usize;
        let mut seen = 0usize;
        while (out.len() as u64) < want {
            if at + step > area.len() {
                break;
            }
            seen += 1;
            if seen > ADS_MAX {
                return Err("a file of this UDF has too many extents".to_string());
            }
            let word = le(&area, at, 4);
            let (length, kind) = (word & 0x3fff_ffff, word >> 30);
            let (block, partition) = if step == 8 { (le(&area, at + 4, 4), entry.partition) } else { (le(&area, at + 4, 4), le(&area, at + 8, 2)) };
            at += step;
            if length == 0 {
                break;
            }
            match kind {
                3 => {
                    // The next run of descriptors is in a block of its own.
                    let sector = self.partition_sector(partition, block)?;
                    let bytes = self.sector(sector)?;
                    let count = (le(&bytes, 20, 4) as usize).min(bytes.len() - 24);
                    area = bytes[24..24 + count].to_vec();
                    at = 0;
                }
                1 | 2 => {
                    let take = u64::from(length as u32).min(want - out.len() as u64);
                    out.resize(out.len() + take as usize, 0);
                }
                _ => {
                    let mut left = u64::from(length as u32).min(want - out.len() as u64);
                    let mut sector = self.partition_sector(partition, block)?;
                    while left > 0 {
                        let bytes = self.sector(sector)?;
                        let take = left.min(BLOCK) as usize;
                        out.extend_from_slice(&bytes[..take]);
                        left -= take as u64;
                        sector += 1;
                    }
                }
            }
        }
        out.truncate(want as usize);
        Ok(out)
    }
}

impl Image for Disc<'_> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        let entry = self.entry(node.aux, node.key)?;
        self.data(&entry, node.size.min(entry.size))
    }
}

fn identifier(bytes: &[u8]) -> String {
    match bytes.first() {
        Some(8) => bytes[1..].iter().map(|byte| char::from(*byte)).collect(),
        Some(16) => {
            let units: Vec<u16> = bytes[1..].as_chunks::<2>().0.iter().map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect();
            String::from_utf16_lossy(&units)
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

pub(in crate::common::archive_stream) fn walk_udf(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let layout = find_udf(file).ok_or("this image holds no UDF volume")?;
    let mut disc = Disc { file, layout, partitions: Vec::new() };
    // The anchor, then the main volume descriptor sequence it points at.
    let mut anchor = None;
    for place in [256u64, 512] {
        if let Ok(bytes) = disc.sector(place) {
            if le(&bytes, 0, 2) == 2 {
                anchor = Some(bytes);
                break;
            }
        }
    }
    let anchor = anchor.ok_or("this UDF has no anchor volume descriptor")?;
    let (mut length, mut start) = (le(&anchor, 16, 4), le(&anchor, 20, 4));
    let mut physical: Vec<(u64, u64)> = Vec::new();
    let mut logical: Option<(u64, Vec<u8>)> = None;
    let mut visited = 0u64;
    'sequence: loop {
        let sectors = (length / BLOCK).min(SEQUENCE_SECTORS);
        let mut continued = None;
        for index in 0..sectors {
            let bytes = disc.sector(start + index)?;
            visited += 1;
            if visited > SEQUENCE_SECTORS * 4 {
                break 'sequence;
            }
            match le(&bytes, 0, 2) {
                5 => physical.push((le(&bytes, 22, 2), le(&bytes, 188, 4))),
                6 => {
                    let number = le(&bytes, 16, 4);
                    if logical.as_ref().is_none_or(|(have, _)| number >= *have) {
                        logical = Some((number, bytes));
                    }
                }
                3 => continued = Some((le(&bytes, 20, 4), le(&bytes, 24, 4))),
                8 => break 'sequence,
                0 => break,
                _ => {}
            }
        }
        match continued {
            Some((next_length, next_start)) if visited <= SEQUENCE_SECTORS * 4 => (length, start) = (next_length, next_start),
            _ => break,
        }
    }
    let (_, volume) = logical.ok_or("this UDF has no logical volume descriptor")?;
    if le(&volume, 212, 4) != BLOCK {
        return Err("this UDF has a logical block size other than 2048".to_string());
    }
    // The partition maps: a plain or sparable partition points at a physical one.
    let (maps, mut at) = (le(&volume, 268, 4), 440usize);
    for _ in 0..maps.min(16) {
        let (kind, size) = (volume.get(at).copied().unwrap_or(0), usize::from(volume.get(at + 1).copied().unwrap_or(0)));
        if size < 6 || at + size > volume.len() {
            return Err("a partition map of this UDF is not valid".to_string());
        }
        let number = match kind {
            1 => le(&volume, at + 4, 2),
            2 => {
                let id = &volume[at + 5..at + 28];
                if id.starts_with(b"*UDF Sparable Partition") {
                    le(&volume, at + 38, 2)
                } else {
                    return Err("this UDF has a virtual or metadata partition, which is not read".to_string());
                }
            }
            _ => return Err("this UDF has a partition map that is not read".to_string()),
        };
        let start = physical.iter().find(|(have, _)| *have == number).map(|(_, start)| *start).ok_or("a partition of this UDF is not described")?;
        disc.partitions.push(start);
        at += size;
    }
    // The file set descriptor, and the root directory it names.
    let (fsd_block, fsd_partition) = (le(&volume, 252, 4), le(&volume, 256, 2));
    let sector = disc.partition_sector(fsd_partition, fsd_block)?;
    let fsd = disc.sector(sector)?;
    if le(&fsd, 0, 2) != 256 {
        return Err("the file set descriptor of this UDF is not valid".to_string());
    }
    let (root_block, root_partition) = (le(&fsd, 404, 4), le(&fsd, 408, 2));
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = vec![(root_block, root_partition, String::new(), 0usize)];
    while let Some((block, partition, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert((block, partition)) {
            continue;
        }
        let directory = disc.entry(partition, block)?;
        if directory.kind != 4 {
            continue;
        }
        if directory.size > TABLE_MAX {
            return Err("a directory of this UDF is too large".to_string());
        }
        let bytes = disc.data(&directory, directory.size)?;
        let mut cursor = 0usize;
        while cursor + 38 <= bytes.len() {
            if le(&bytes, cursor, 2) != 257 {
                break;
            }
            let (characteristics, name_len, impl_len) = (bytes[cursor + 18], usize::from(bytes[cursor + 19]), le(&bytes, cursor + 36, 2) as usize);
            let total = (38 + impl_len + name_len + 3) & !3;
            if cursor + total > bytes.len() {
                break;
            }
            let (child_block, child_partition) = (le(&bytes, cursor + 24, 4), le(&bytes, cursor + 28, 2));
            let name_at = cursor + 38 + impl_len;
            let name = identifier(&bytes[name_at..name_at + name_len]);
            cursor += total;
            if characteristics & 0x0c != 0 || name.is_empty() {
                continue;
            }
            let entry = disc.entry(child_partition, child_block)?;
            let full = join(&path, &name);
            match entry.kind {
                4 => {
                    nodes.push(Node { path: full.clone(), size: 0, is_dir: true, modified: entry.mtime.clone(), key: child_block, aux: child_partition });
                    pending.push((child_block, child_partition, full, depth + 1));
                }
                5 => nodes.push(Node { path: full, size: entry.size, is_dir: false, modified: entry.mtime.clone(), key: child_block, aux: child_partition }),
                _ => {}
            }
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
        }
    }
    visit_nodes(&mut disc, nodes, only, visit)
}

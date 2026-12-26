//! FAT12, FAT16, FAT32 (long names) and exFAT: the boot sector, the cluster
//! chain through the FAT, and the directory entries.

use super::{join, le, visit_nodes, Image, Node, Span, DEPTH_MAX, ENTRIES_MAX, TABLE_MAX};
use super::super::Visit;
use std::collections::HashSet;
use std::io::{Read, Seek};

/// Whether a boot sector looks like a FAT (not an exFAT) one.
pub(super) fn looks_like_fat(sector: &[u8]) -> bool {
    let bytes_per_sector = le(sector, 11, 2);
    let per_cluster = le(sector, 13, 1);
    (sector[0] == 0xeb || sector[0] == 0xe9)
        && matches!(bytes_per_sector, 512 | 1024 | 2048 | 4096)
        && per_cluster.is_power_of_two()
        && per_cluster <= 128
        && le(sector, 14, 2) >= 1
        && (1..=4).contains(&le(sector, 16, 1))
}

/// The sizes of the floppy disks a FAT12 volume is on (in bytes).
const FLOPPY_SIZES: [u64; 8] = [163_840, 184_320, 327_680, 368_640, 737_280, 1_228_800, 1_474_560, 2_949_120];

/// Whether a boot sector of a disk of `length` bytes is a FAT12 floppy's. Of
/// those, the MSX-DOS and early PC ones do not carry the 0x55 0xAA mark.
pub(super) fn looks_like_floppy(sector: &[u8], length: u64) -> bool {
    sector.len() >= 512 && FLOPPY_SIZES.contains(&length) && looks_like_fat(sector)
}

#[derive(Clone, Copy, PartialEq)]
enum Variant {
    Fat12,
    Fat16,
    Fat32,
    Exfat,
}

struct Fat<'a, D: Read + Seek> {
    span: Span<'a, D>,
    variant: Variant,
    cluster_bytes: u64,
    fat_start: u64,
    /// Where cluster 2 is.
    data_start: u64,
    clusters: u64,
    /// FAT12/16: the fixed root directory (offset, bytes); FAT32 and exFAT: the root's first cluster.
    root_area: (u64, u64),
    root_cluster: u64,
}

/// One entry of a directory.
struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    cluster: u64,
    contiguous: bool,
    modified: Option<String>,
}

fn dos_time(date: u64, time: u64) -> Option<String> {
    let (year, month, day) = (1980 + (date >> 9), (date >> 5) & 15, date & 31);
    (date != 0 && (1..=12).contains(&month) && (1..=31).contains(&day))
        .then(|| format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}", (time >> 11).min(23), ((time >> 5) & 63).min(59), ((time & 31) * 2).min(59)))
}

impl<'a, D: Read + Seek> Fat<'a, D> {
    fn open(file: &'a mut D) -> Result<Self, String> {
        let mut span = Span::new(file, 0)?;
        let boot = span.read(0, 512).map_err(|_| "this is not a FAT image".to_string())?;
        if (boot[510] != 0x55 || boot[511] != 0xaa) && !looks_like_floppy(&boot, span.len) {
            return Err("this is not a FAT image".to_string());
        }
        if &boot[3..11] == b"EXFAT   " {
            let (shift, cluster_shift) = (le(&boot, 108, 1), le(&boot, 109, 1));
            if !(9..=12).contains(&shift) || cluster_shift > 25 - shift {
                return Err("this exFAT has an impossible geometry".to_string());
            }
            let sector = 1u64 << shift;
            return Ok(Self {
                span,
                variant: Variant::Exfat,
                cluster_bytes: sector << cluster_shift,
                fat_start: le(&boot, 80, 4) * sector,
                data_start: le(&boot, 88, 4) * sector,
                clusters: le(&boot, 92, 4),
                root_area: (0, 0),
                root_cluster: le(&boot, 96, 4),
            });
        }
        if !looks_like_fat(&boot) {
            return Err("this is not a FAT image".to_string());
        }
        let (bytes_per_sector, per_cluster, reserved, fats) = (le(&boot, 11, 2), le(&boot, 13, 1), le(&boot, 14, 2), le(&boot, 16, 1));
        let root_entries = le(&boot, 17, 2);
        let total = if le(&boot, 19, 2) != 0 { le(&boot, 19, 2) } else { le(&boot, 32, 4) };
        let fat_size = if le(&boot, 22, 2) != 0 { le(&boot, 22, 2) } else { le(&boot, 36, 4) };
        let root_sectors = (root_entries * 32).div_ceil(bytes_per_sector);
        let data_sector = reserved + fats * fat_size + root_sectors;
        if total <= data_sector || fat_size == 0 {
            return Err("this FAT image's boot sector is not valid".to_string());
        }
        let clusters = (total - data_sector) / per_cluster;
        let variant = if clusters < 4085 {
            Variant::Fat12
        } else if clusters < 65525 {
            Variant::Fat16
        } else {
            Variant::Fat32
        };
        Ok(Self {
            span,
            variant,
            cluster_bytes: bytes_per_sector * per_cluster,
            fat_start: reserved * bytes_per_sector,
            data_start: data_sector * bytes_per_sector,
            clusters,
            root_area: ((reserved + fats * fat_size) * bytes_per_sector, root_sectors * bytes_per_sector),
            root_cluster: if variant == Variant::Fat32 { le(&boot, 44, 4) } else { 0 },
        })
    }

    /// The cluster after `cluster` in its chain (none at the end).
    fn next(&mut self, cluster: u64) -> Result<Option<u64>, String> {
        let value = match self.variant {
            Variant::Fat12 => {
                let bytes = self.span.read(self.fat_start + cluster * 3 / 2, 2)?;
                let word = le(&bytes, 0, 2);
                if cluster.is_multiple_of(2) { word & 0xfff } else { word >> 4 }
            }
            Variant::Fat16 => le(&self.span.read(self.fat_start + cluster * 2, 2)?, 0, 2),
            Variant::Fat32 | Variant::Exfat => le(&self.span.read(self.fat_start + cluster * 4, 4)?, 0, 4) & 0x0fff_ffff,
        };
        let end = match self.variant {
            Variant::Fat12 => 0xff8,
            Variant::Fat16 => 0xfff8,
            _ => 0x0fff_fff8,
        };
        Ok((value >= 2 && value < end && value < self.clusters + 2).then_some(value))
    }

    /// The first `size` bytes of the data from `cluster` (a chain, or contiguous clusters).
    fn chain(&mut self, cluster: u64, size: u64, contiguous: bool) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(size.min(64 << 20) as usize);
        let mut current = cluster;
        let mut hops = 0u64;
        while (out.len() as u64) < size {
            if current < 2 || current >= self.clusters + 2 {
                return Err("a cluster chain of this image leaves the volume".to_string());
            }
            hops += 1;
            if hops > self.clusters + 1 {
                return Err("a cluster chain of this image loops".to_string());
            }
            let take = (size - out.len() as u64).min(self.cluster_bytes);
            out.extend(self.span.read(self.data_start + (current - 2) * self.cluster_bytes, take)?);
            if (out.len() as u64) >= size {
                break;
            }
            match if contiguous { Some(current + 1) } else { self.next(current)? } {
                Some(next) => current = next,
                None => return Err("a file of this image ends before its size".to_string()),
            }
        }
        Ok(out)
    }

    /// The bytes of the whole chain from `cluster` (a directory has no size), at most `TABLE_MAX`.
    fn chain_all(&mut self, cluster: u64, contiguous: bool) -> Result<Vec<u8>, String> {
        let mut size = 0u64;
        let mut current = cluster;
        let limit = TABLE_MAX / self.cluster_bytes + 1;
        for _ in 0..limit {
            size += self.cluster_bytes;
            match if contiguous { None } else { self.next(current)? } {
                Some(next) => current = next,
                None => return self.chain(cluster, size, contiguous),
            }
        }
        Err("a directory of this image is too large".to_string())
    }

    fn directory(&mut self, cluster: u64, contiguous: bool, root: bool) -> Result<Vec<Entry>, String> {
        let bytes = if root && self.variant != Variant::Fat32 && self.variant != Variant::Exfat {
            self.span.read(self.root_area.0, self.root_area.1.min(TABLE_MAX))?
        } else {
            self.chain_all(cluster, contiguous)?
        };
        Ok(if self.variant == Variant::Exfat { exfat_entries(&bytes) } else { fat_entries(&bytes) })
    }
}

fn fat_entries(bytes: &[u8]) -> Vec<Entry> {
    let mut out = Vec::new();
    let mut long: Vec<(u8, Vec<u16>)> = Vec::new();
    let mut checksum = 0u8;
    for record in bytes.as_chunks::<32>().0 {
        match record[0] {
            0x00 => break,
            0xe5 => {
                long.clear();
                continue;
            }
            _ => {}
        }
        let attributes = record[11];
        if attributes & 0x3f == 0x0f {
            let mut units = Vec::with_capacity(13);
            for range in [1..11, 14..26, 28..32] {
                units.extend(record[range].as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])));
            }
            if record[0] & 0x40 != 0 {
                long.clear();
                checksum = record[13];
            }
            long.push((record[0] & 0x3f, units));
            continue;
        }
        if attributes & 0x08 != 0 {
            long.clear();
            continue;
        }
        let mut short: [u8; 11] = record[..11].try_into().unwrap_or([0; 11]);
        if short[0] == 0x05 {
            short[0] = 0xe5;
        }
        let sum = short.iter().fold(0u8, |sum, byte| sum.rotate_right(1).wrapping_add(*byte));
        let name = if !long.is_empty() && sum == checksum {
            long.sort_by_key(|(order, _)| *order);
            let units: Vec<u16> = long.iter().flat_map(|(_, units)| units.iter().copied()).take_while(|unit| *unit != 0 && *unit != 0xffff).collect();
            String::from_utf16_lossy(&units)
        } else {
            let lower = |flag: u8| record[12] & flag != 0;
            let text = |range: &[u8], lowercase: bool| {
                let text: String = range.iter().map(|byte| char::from(*byte)).collect::<String>().trim_end().to_string();
                if lowercase { text.to_lowercase() } else { text }
            };
            let base = text(&short[..8], lower(0x08));
            let extension = text(&short[8..], lower(0x10));
            if extension.is_empty() { base } else { format!("{base}.{extension}") }
        };
        long.clear();
        if name == "." || name == ".." || name.is_empty() {
            continue;
        }
        out.push(Entry {
            name,
            is_dir: attributes & 0x10 != 0,
            size: le(record, 28, 4),
            cluster: le(record, 26, 2) | le(record, 20, 2) << 16,
            contiguous: false,
            modified: dos_time(le(record, 24, 2), le(record, 22, 2)),
        });
    }
    out
}

fn exfat_entries(bytes: &[u8]) -> Vec<Entry> {
    let mut out = Vec::new();
    let records: Vec<&[u8]> = bytes.as_chunks::<32>().0.iter().map(|entry| entry.as_slice()).collect();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        if record[0] == 0 {
            break;
        }
        if record[0] != 0x85 {
            index += 1;
            continue;
        }
        let secondary = usize::from(record[1]);
        let modified = dos_time(le(record, 14, 2), le(record, 12, 2));
        let is_dir = le(record, 4, 2) & 0x10 != 0;
        let mut name_units: Vec<u16> = Vec::new();
        let (mut cluster, mut size, mut contiguous, mut name_len) = (0, 0, false, 0usize);
        for follower in records.iter().skip(index + 1).take(secondary) {
            match follower[0] {
                0xc0 => {
                    contiguous = follower[1] & 2 != 0;
                    name_len = usize::from(follower[3]);
                    size = le(follower, 8, 8).min(le(follower, 24, 8));
                    cluster = le(follower, 20, 4);
                }
                0xc1 => name_units.extend(follower[2..32].as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]]))),
                _ => {}
            }
        }
        name_units.truncate(name_len);
        index += 1 + secondary;
        let name = String::from_utf16_lossy(&name_units);
        if !name.is_empty() {
            out.push(Entry { name, is_dir, size, cluster, contiguous, modified });
        }
    }
    out
}

impl<D: Read + Seek> Image for Fat<'_, D> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        if node.size == 0 {
            return Ok(Vec::new());
        }
        self.chain(node.key, node.size, node.aux != 0)
    }
}

pub(super) fn walk<D: Read + Seek>(file: &mut D, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut image = Fat::open(file)?;
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    let root_cluster = image.root_cluster;
    let mut pending = vec![(root_cluster, false, true, String::new(), 0usize)];
    while let Some((cluster, contiguous, root, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert((cluster, root)) {
            continue;
        }
        let entries = if image.variant == Variant::Exfat && contiguous {
            // A directory with no FAT chain: its clusters follow one another.
            let mut all = image.chain(cluster, image.cluster_bytes, true)?;
            // Its length is not known from here: read clusters until an end entry.
            let mut next = cluster + 1;
            let mut ended = all.as_chunks::<32>().0.iter().any(|record| record[0] == 0);
            while !ended && (all.len() as u64) < TABLE_MAX {
                let more = image.chain(next, image.cluster_bytes, true)?;
                ended = more.as_chunks::<32>().0.iter().any(|record| record[0] == 0);
                all.extend(more);
                next += 1;
            }
            exfat_entries(&all)
        } else {
            image.directory(cluster, contiguous, root)?
        };
        for entry in entries {
            let full = join(&path, &entry.name);
            nodes.push(Node { path: full.clone(), size: if entry.is_dir { 0 } else { entry.size }, is_dir: entry.is_dir, modified: entry.modified, key: entry.cluster, aux: u64::from(entry.contiguous) });
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
            if entry.is_dir && entry.cluster >= 2 {
                pending.push((entry.cluster, entry.contiguous, false, full, depth + 1));
            }
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

//! HFS+ and HFSX (TN1150): the volume header, the B-trees of the catalog, the
//! extents overflow and the attributes, and the data fork of each file. The
//! resource fork is listed as `<name>/..namedfork/rsrc` and can be read too.
//! A file compressed with decmpfs is unpacked when it is zlib (inline in the
//! attribute, or in the resource fork); LZVN and LZFSE are listed with their
//! real size and refused when read.

use super::{be16, be32, be64, read_at, unix_time, Disk, Refused, Run, RunReader, Runs, DEPTH_MAX, ENTRIES_MAX};
use crate::common::archive_stream::{utf16_be_name, Flow, Item, Visit};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

/// Seconds between 1904-01-01 and 1970-01-01.
const MAC_EPOCH: i64 = 2_082_844_800;
const ROOT_FOLDER: u32 = 2;
const CATALOG_ID: u32 = 4;
/// Where hard links keep their data, and the directory hard links of Time Machine: not shown.
fn is_private(name: &str) -> bool {
    name.starts_with("\0\0\0\0HFS+ Private Data") || name.starts_with(".HFS+ Private Directory Data")
}
/// The most of a B-tree's node size, and of a decmpfs attribute, read.
const NODE_MAX: usize = 65_536;
const BLOCK_MAX: u64 = 1 << 30;
/// The files decmpfs keeps whole in an attribute, and the blocks of one in a resource fork.
const DECMPFS_BLOCK: usize = 65_536;
const DECMPFS_BLOCKS_MAX: usize = 1 << 20;

/// Where an HFS+ volume that a classic HFS wrapper holds begins (relative to the wrapper).
pub(super) fn embedded(disk: &mut impl Disk, start: u64) -> Option<u64> {
    let mut block = [0u8; 512];
    if !read_at(disk, start + 1024, &mut block) || &block[..2] != b"BD" || &block[0x7c..0x7e] != b"H+" {
        return None;
    }
    let allocation = u64::from(be32(&block, 0x14));
    let first = u64::from(be16(&block, 0x1c));
    let embed_start = u64::from(be16(&block, 0x7e));
    Some(first * 512 + embed_start * allocation)
}

#[derive(Clone, Copy, Default)]
struct Extent {
    start: u32,
    count: u32,
}

#[derive(Clone, Default)]
struct ForkData {
    size: u64,
    blocks: u32,
    extents: [Extent; 8],
}

fn fork_data(bytes: &[u8], at: usize) -> ForkData {
    let mut extents = [Extent::default(); 8];
    for (index, extent) in extents.iter_mut().enumerate() {
        *extent = Extent { start: be32(bytes, at + 16 + index * 8), count: be32(bytes, at + 20 + index * 8) };
    }
    ForkData { size: be64(bytes, at), blocks: be32(bytes, at + 12), extents }
}

struct Volume {
    block_size: u64,
    total_blocks: u64,
    catalog: ForkData,
    extents: ForkData,
    attributes: ForkData,
}

impl Volume {
    /// The runs of `fork`, past its eight inline extents through the overflow tree.
    fn runs<D: Disk>(&self, disk: &mut D, overflow: Option<&Tree>, fork: &ForkData, file_id: u32, resource: bool) -> Result<Runs, String> {
        let mut list = Vec::new();
        let mut covered = 0u64;
        let push = |extent: Extent, list: &mut Vec<Run>, covered: &mut u64| -> Result<(), String> {
            if extent.count == 0 {
                return Ok(());
            }
            if u64::from(extent.start) + u64::from(extent.count) > self.total_blocks {
                return Err("an extent of this volume lies outside it".to_string());
            }
            list.push(Run { pos: Some(u64::from(extent.start) * self.block_size), len: u64::from(extent.count) * self.block_size });
            *covered += u64::from(extent.count);
            Ok(())
        };
        for extent in fork.extents {
            push(extent, &mut list, &mut covered)?;
        }
        let mut guard = 0;
        while covered < u64::from(fork.blocks) {
            let (Some(tree), true) = (overflow, guard < 4096) else { return Err("a file of this volume has more extents than it holds".to_string()) };
            guard += 1;
            // The key: fork type, pad, file id, first block.
            let mut key = [0u8; 10];
            key[0] = if resource { 0xff } else { 0 };
            key[2..6].copy_from_slice(&file_id.to_be_bytes());
            key[6..10].copy_from_slice(&(covered as u32).to_be_bytes());
            let Some(record) = tree.find(disk, self, &key)? else { return Err("an extent record of this volume is missing".to_string()) };
            if record.len() < 64 {
                return Err("an extent record of this volume is not readable".to_string());
            }
            let before = covered;
            for index in 0..8 {
                push(Extent { start: be32(&record, index * 8), count: be32(&record, index * 8 + 4) }, &mut list, &mut covered)?;
            }
            if covered == before {
                return Err("an extent record of this volume adds nothing".to_string());
            }
        }
        Ok(Runs { list, size: fork.size.min(covered * self.block_size) })
    }
}

/// A B-tree whose file is `runs`.
struct Tree {
    runs: Runs,
    node_size: usize,
    first_leaf: u32,
    total_nodes: u32,
}

impl Tree {
    fn open<D: Disk>(disk: &mut D, runs: Runs) -> Result<Self, String> {
        let mut head = [0u8; 120];
        if runs.size < 120 {
            return Err("a B-tree of this volume is empty".to_string());
        }
        runs.read_at(disk, 0, &mut head)?;
        let node_size = usize::from(be16(&head, 14 + 18));
        if !node_size.is_power_of_two() || !(512..=NODE_MAX).contains(&node_size) {
            return Err("a B-tree of this volume has a node size that is not read".to_string());
        }
        Ok(Self { first_leaf: be32(&head, 14 + 10), total_nodes: be32(&head, 14 + 22), node_size, runs })
    }

    fn node<D: Disk>(&self, disk: &mut D, index: u32) -> Result<Vec<u8>, String> {
        let mut node = vec![0u8; self.node_size];
        let offset = u64::from(index) * self.node_size as u64;
        self.runs.read_at(disk, offset, &mut node)?;
        Ok(node)
    }

    /// The records of a node, as (key length, record bytes after the length).
    fn records(node: &[u8]) -> Vec<&[u8]> {
        let count = usize::from(be16(node, 10));
        let mut out = Vec::with_capacity(count);
        // The offsets are the node's last words, the first record's last; one more
        // than there are records, the free space's, so each record ends where the next begins.
        if node.len() < 14 + 2 * (count + 1) {
            return out;
        }
        for index in 0..count {
            let start = usize::from(be16(node, node.len() - 2 * (index + 1)));
            let stop = usize::from(be16(node, node.len() - 2 * (index + 2)));
            if start >= 14 && start <= stop && stop <= node.len() {
                out.push(&node[start..stop]);
            }
        }
        out
    }

    /// Every leaf record, in order, to `each`; `false` from it stops.
    fn leaves<D: Disk>(&self, disk: &mut D, mut each: impl FnMut(&[u8]) -> Result<bool, String>) -> Result<(), String> {
        let mut index = self.first_leaf;
        let mut seen = HashSet::new();
        while index != 0 {
            if index >= self.total_nodes || !seen.insert(index) {
                return Err("a B-tree of this volume loops or leaves its file".to_string());
            }
            let node = self.node(disk, index)?;
            if node[8] != 0xff {
                return Err("a B-tree of this volume has a leaf chain that is not leaves".to_string());
            }
            for record in Self::records(&node) {
                if !each(record)? {
                    return Ok(());
                }
            }
            index = be32(&node, 0);
        }
        Ok(())
    }

    /// The record whose key is exactly `key` (the key bytes without their length), by a walk of the leaves
    /// from the index: used for the few lookups of the extents overflow tree.
    fn find<D: Disk>(&self, disk: &mut D, volume: &Volume, key: &[u8]) -> Result<Option<Vec<u8>>, String> {
        let _ = volume;
        let mut found = None;
        self.leaves(disk, |record| {
            if record.len() >= 2 {
                let length = usize::from(be16(record, 0));
                if length == key.len() && record.len() >= 2 + length && &record[2..2 + length] == key {
                    found = Some(record[2 + length..].to_vec());
                    return Ok(false);
                }
            }
            Ok(true)
        })?;
        Ok(found)
    }
}

fn mac_time(value: u32) -> Option<String> {
    (value != 0).then(|| unix_time(i64::from(value) - MAC_EPOCH)).flatten()
}

/// One catalog record of a file or folder.
struct Record {
    parent: u32,
    name: String,
    id: u32,
    is_dir: bool,
    modified: Option<String>,
    compressed: bool,
    hard_link: Option<u32>,
    data: ForkData,
    resource: ForkData,
}

fn parse_record(record: &[u8]) -> Option<Record> {
    if record.len() < 2 {
        return None;
    }
    let key_length = usize::from(be16(record, 0));
    if key_length < 6 || record.len() < 2 + key_length {
        return None;
    }
    let parent = be32(record, 2);
    let name_units = usize::from(be16(record, 6));
    if 8 + name_units * 2 > 2 + key_length {
        return None;
    }
    let name = utf16_be_name(&record[8..8 + name_units * 2]);
    let body_at = 2 + key_length;
    let body_at = body_at + body_at % 2;
    let body = record.get(body_at..)?;
    if body.len() < 2 {
        return None;
    }
    match be16(body, 0) {
        1 if body.len() >= 88 => Some(Record {
            parent,
            name,
            id: be32(body, 8),
            is_dir: true,
            modified: mac_time(be32(body, 16)),
            compressed: false,
            hard_link: None,
            data: ForkData::default(),
            resource: ForkData::default(),
        }),
        2 if body.len() >= 248 => {
            let (file_type, creator) = (&body[48..52], &body[52..56]);
            let hard_link = (file_type == b"hlnk" && creator == b"hfs+").then(|| be32(body, 44));
            Some(Record {
                parent,
                name,
                id: be32(body, 8),
                is_dir: false,
                modified: mac_time(be32(body, 16)),
                    // `UF_COMPRESSED` is bit 5 of the owner flags (byte 41).
                compressed: body[41] & 0x20 != 0,
                hard_link,
                data: fork_data(body, 88),
                resource: fork_data(body, 168),
            })
        }
        _ => None,
    }
}

/// How a compressed file is kept (`com.apple.decmpfs`).
struct Decmpfs {
    kind: u32,
    size: u64,
    inline: Vec<u8>,
}

fn parse_decmpfs(value: &[u8]) -> Option<Decmpfs> {
    // `cmpf` as read little-endian, the type, the size, then the data of the inline kinds.
    if value.len() < 16 || &value[..4] != b"fpmc" {
        return None;
    }
    Some(Decmpfs {
        kind: u32::from_le_bytes([value[4], value[5], value[6], value[7]]),
        size: u64::from_le_bytes([value[8], value[9], value[10], value[11], value[12], value[13], value[14], value[15]]),
        inline: value[16..].to_vec(),
    })
}

/// The decmpfs attributes of the files in `wanted`, from the attributes tree.
fn decmpfs_attributes<D: Disk>(disk: &mut D, volume: &Volume, overflow: Option<&Tree>, wanted: &HashSet<u32>) -> Result<HashMap<u32, Decmpfs>, String> {
    let mut out = HashMap::new();
    if volume.attributes.size == 0 || wanted.is_empty() {
        return Ok(out);
    }
    let runs = volume.runs(disk, overflow, &volume.attributes, 8, false)?;
    let tree = Tree::open(disk, runs)?;
    let name: Vec<u8> = "com.apple.decmpfs".encode_utf16().flat_map(u16::to_be_bytes).collect();
    tree.leaves(disk, |record| {
        if record.len() < 16 {
            return Ok(true);
        }
        let key_length = usize::from(be16(record, 0));
        if key_length < 12 || record.len() < 2 + key_length {
            return Ok(true);
        }
        let file = be32(record, 4);
        let units = usize::from(be16(record, 12));
        if wanted.contains(&file) && record[14..].len() >= units * 2 && record[14..14 + units * 2] == name[..] {
            let body_at = 2 + key_length;
            let body_at = body_at + body_at % 2;
            // Inline data: type 0x10, two reserved words, the size, the bytes.
            if let Some(body) = record.get(body_at..).filter(|body| body.len() >= 16 && be32(body, 0) == 0x10) {
                let size = be32(body, 12) as usize;
                if let Some(value) = body.get(16..16 + size).and_then(parse_decmpfs) {
                    out.insert(file, value);
                }
            }
        }
        Ok(true)
    })?;
    Ok(out)
}

/// A decmpfs file's bytes through zlib: the attribute's own, or the blocks of the resource fork.
fn zlib_block(block: &[u8], expect: usize) -> Result<Vec<u8>, String> {
    if block.first() == Some(&0xff) {
        return Ok(block[1..].to_vec());
    }
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(block).take(expect as u64 + 1).read_to_end(&mut out).map_err(|error| error.to_string())?;
    if out.len() > expect {
        return Err("a compressed block of this volume is larger than it says".to_string());
    }
    Ok(out)
}

enum Content {
    Plain(Runs),
    Zlib { size: u64, inline: Vec<u8> },
    ZlibFork { size: u64, runs: Runs },
    Refused(&'static str),
}

pub(super) fn walk_hfsplus(disk: &mut impl Disk, prefix: &str, only: Option<&str>, visit: Visit) -> Result<(), String> {
    // A classic HFS wrapper puts the volume somewhere inside it.
    let base = embedded(disk, 0).unwrap_or(0);
    let mut header = [0u8; 512];
    if !read_at(disk, base + 1024, &mut header) || !matches!(&header[..2], b"H+" | b"HX") {
        return Err("this image holds no HFS+ volume".to_string());
    }
    let block_size = u64::from(be32(&header, 40));
    if !block_size.is_power_of_two() || !(512..=BLOCK_MAX).contains(&block_size) {
        return Err("this HFS+ volume has a block size that is not read".to_string());
    }
    let volume = Volume {
        block_size,
        total_blocks: u64::from(be32(&header, 44)),
        extents: fork_data(&header, 192),
        catalog: fork_data(&header, 272),
        attributes: fork_data(&header, 352),
    };
    // Blocks count from the start of the volume, which a wrapper puts `base` into the image.
    let mut shifted = super::Window::new(disk, base, u64::MAX / 2);
    let disk = &mut shifted;
    let overflow_runs = {
        let mut list = Vec::new();
        let mut covered = 0u64;
        for extent in volume.extents.extents {
            if extent.count > 0 {
                list.push(Run { pos: Some(u64::from(extent.start) * block_size), len: u64::from(extent.count) * block_size });
                covered += u64::from(extent.count);
            }
        }
        Runs { list, size: volume.extents.size.min(covered * block_size) }
    };
    let overflow = if volume.extents.size >= 120 { Some(Tree::open(disk, overflow_runs)?) } else { None };
    let catalog_runs = volume.runs(disk, overflow.as_ref(), &volume.catalog, CATALOG_ID, false)?;
    let catalog = Tree::open(disk, catalog_runs)?;

    let mut records = Vec::new();
    catalog.leaves(disk, |record| {
        if let Some(record) = parse_record(record) {
            records.push(record);
            if records.len() > ENTRIES_MAX {
                return Err("this volume has too many files".to_string());
            }
        }
        Ok(true)
    })?;
    // Folders by id, and the private folder where hard links keep their data.
    let mut folders: HashMap<u32, (u32, String)> = HashMap::new();
    let mut private = None;
    for record in &records {
        if record.is_dir && record.id != ROOT_FOLDER {
            folders.insert(record.id, (record.parent, record.name.clone()));
            if record.parent == ROOT_FOLDER && is_private(&record.name) {
                private = Some(record.id);
            }
        }
    }
    let mut inodes: HashMap<u32, usize> = HashMap::new();
    if let Some(private) = private {
        for (index, record) in records.iter().enumerate() {
            if record.parent == private && !record.is_dir {
                if let Some(number) = record.name.strip_prefix("iNode").and_then(|digits| digits.parse::<u32>().ok()) {
                    inodes.insert(number, index);
                }
            }
        }
    }
    let path_of = |mut parent: u32, name: &str| -> Option<String> {
        let mut parts = vec![name.replace('/', "_")];
        let mut depth = 0;
        while parent != ROOT_FOLDER {
            depth += 1;
            let (up, folder) = folders.get(&parent)?;
            if depth > DEPTH_MAX || is_private(folder) {
                return None;
            }
            parts.push(folder.replace('/', "_"));
            parent = *up;
        }
        parts.reverse();
        Some(parts.join("/"))
    };
    let compressed: HashSet<u32> = records.iter().filter(|record| record.compressed).map(|record| record.id).collect();
    let decmpfs = decmpfs_attributes(disk, &volume, overflow.as_ref(), &compressed)?;

    // What each entry is, in order of path.
    struct Entry {
        name: String,
        size: u64,
        is_dir: bool,
        modified: Option<String>,
        content: Option<Content>,
    }
    let mut entries: Vec<Entry> = Vec::new();
    for record in &records {
        if record.id == ROOT_FOLDER || record.parent == 1 || is_private(&record.name) {
            continue;
        }
        let Some(path) = path_of(record.parent, &record.name) else { continue };
        let name = format!("{prefix}{path}");
        if record.is_dir {
            entries.push(Entry { name, size: 0, is_dir: true, modified: record.modified.clone(), content: None });
            continue;
        }
        // A hard link stands for the data of its inode.
        let source = record.hard_link.and_then(|number| inodes.get(&number)).map_or(record, |index| &records[*index]);
        let wanted = only.is_some_and(|wanted| wanted == name);
        let (size, content) = match decmpfs.get(&source.id) {
            Some(packed) if source.compressed => {
                let content = match packed.kind {
                    3 if wanted => Content::Zlib { size: packed.size, inline: packed.inline.clone() },
                    4 if wanted => match volume.runs(disk, overflow.as_ref(), &source.resource, source.id, true) {
                        Ok(runs) => Content::ZlibFork { size: packed.size, runs },
                        Err(_) => Content::Refused("the resource fork of this compressed file is not readable"),
                    },
                    3 | 4 => Content::Refused(""),
                    7 | 8 => Content::Refused("this file is compressed with LZVN, which is not unpacked"),
                    11 | 12 => Content::Refused("this file is compressed with LZFSE, which is not unpacked"),
                    _ => Content::Refused("this file is compressed in a way that is not unpacked"),
                };
                (packed.size, Some(content))
            }
            _ => {
                let runs = if wanted { volume.runs(disk, overflow.as_ref(), &source.data, source.id, false).ok() } else { None };
                (source.data.size, Some(match runs {
                    Some(runs) => Content::Plain(runs),
                    None if wanted => Content::Refused("the data of this file lies outside the volume"),
                    None => Content::Refused(""),
                }))
            }
        };
        let resource_size = source.resource.size;
        entries.push(Entry { name: name.clone(), size, is_dir: false, modified: record.modified.clone(), content });
        if resource_size > 0 && !source.compressed {
            let resource = if only.is_some_and(|wanted| wanted == format!("{name}/..namedfork/rsrc")) {
                volume.runs(disk, overflow.as_ref(), &source.resource, source.id, true).ok().map(Content::Plain)
            } else {
                Some(Content::Refused(""))
            };
            entries.push(Entry { name: format!("{name}/..namedfork/rsrc"), size: resource_size, is_dir: false, modified: record.modified.clone(), content: resource });
        }
    }
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    for entry in entries {
        if only.is_some_and(|wanted| wanted != entry.name) {
            continue;
        }
        let item = Item { name: entry.name.clone(), size: entry.size, is_dir: entry.is_dir, last_modified: entry.modified.clone() };
        let flow = match entry.content {
            Some(Content::Plain(runs)) => visit(&item, &mut RunReader { disk: &mut *disk, runs: &runs, at: 0 })?,
            Some(Content::Zlib { size, inline }) => {
                let bytes = zlib_block(&inline, usize::try_from(size).unwrap_or(usize::MAX).min(64 << 20)).map_err(|error| format!("{}: {error}", entry.name));
                visit(&item, &mut Cursor::new(bytes?))?
            }
            Some(Content::ZlibFork { size, runs }) => visit(&item, &mut ForkBlocks::open(&mut *disk, &runs, size)?)?,
            Some(Content::Refused(message)) => visit(&item, &mut Refused(if message.is_empty() { "not read" } else { message }))?,
            None => visit(&item, &mut std::io::empty())?,
        };
        if let Flow::Stop = flow {
            return Ok(());
        }
    }
    Ok(())
}

/// A decmpfs file whose zlib blocks sit in the resource fork: a table of
/// (offset, size) after a 4-byte word, 64 KiB of the file to a block.
struct ForkBlocks<'a, D> {
    disk: &'a mut D,
    runs: &'a Runs,
    table: Vec<(u64, u64)>,
    size: u64,
    next: usize,
    block: Vec<u8>,
    at: usize,
}

impl<'a, D: Disk> ForkBlocks<'a, D> {
    fn open(disk: &'a mut D, runs: &'a Runs, size: u64) -> Result<Self, String> {
        // The fork opens with a header of four big-endian words: where the data begins is the first.
        let mut head = [0u8; 16];
        runs.read_at(disk, 0, &mut head)?;
        let data_at = u64::from(be32(&head, 0));
        let mut count = [0u8; 8];
        runs.read_at(disk, data_at + 4, &mut count)?;
        let blocks = u32::from_le_bytes([count[0], count[1], count[2], count[3]]) as usize;
        let expected = usize::try_from(size.div_ceil(DECMPFS_BLOCK as u64)).unwrap_or(usize::MAX);
        if blocks > DECMPFS_BLOCKS_MAX || blocks < expected {
            return Err("the blocks of this compressed file are not readable".to_string());
        }
        let mut raw = vec![0u8; blocks * 8];
        runs.read_at(disk, data_at + 8, &mut raw)?;
        let table = raw.as_chunks::<8>().0.iter().map(|pair| (u64::from(u32::from_le_bytes([pair[0], pair[1], pair[2], pair[3]])), u64::from(u32::from_le_bytes([pair[4], pair[5], pair[6], pair[7]])))).map(|(offset, length)| (data_at + 4 + offset, length)).collect();
        Ok(Self { disk, runs, table, size, next: 0, block: Vec::new(), at: 0 })
    }
}

impl<D: Disk> Read for ForkBlocks<'_, D> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.block.len() {
            let done = self.next as u64 * DECMPFS_BLOCK as u64;
            if done >= self.size || self.next >= self.table.len() {
                return Ok(0);
            }
            let (offset, length) = self.table[self.next];
            let expect = (self.size - done).min(DECMPFS_BLOCK as u64) as usize;
            if length > 2 * DECMPFS_BLOCK as u64 {
                return Err(std::io::Error::other("a compressed block of this volume is too large"));
            }
            let mut packed = vec![0u8; length as usize];
            self.runs.read_at(self.disk, offset, &mut packed).map_err(std::io::Error::other)?;
            self.block = zlib_block(&packed, expect).map_err(std::io::Error::other)?;
            self.at = 0;
            self.next += 1;
        }
        let count = buf.len().min(self.block.len() - self.at);
        buf[..count].copy_from_slice(&self.block[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

//! APFS: the container (its latest checkpointed superblock, the object map
//! that turns virtual object ids into blocks), each volume's file-system
//! B-tree (inodes, directory records, file extents), and a file's data from
//! its extents. Read without mounting, from the current state of the
//! container: snapshots are not entered.
//!
//! Not unpacked: files compressed with decmpfs (listed with their real size,
//! refused when read), and the data of an encrypted volume (the names and
//! sizes are listed, the bytes are not readable without the key). Extended
//! attributes, clones and sealed volumes are not shown.

use super::{le16, le32, le64, read_at, unix_time, Disk, Refused, Run, RunReader, Runs, DEPTH_MAX, ENTRIES_MAX};
use crate::common::archive_stream::{Flow, Item, Visit};
use std::collections::{HashMap, HashSet};

const BLOCK_MIN: u64 = 4096;
const BLOCK_MAX: u64 = 65_536;
const NODES_MAX: usize = 4_000_000;
const LEVELS_MAX: u16 = 16;
const DESCRIPTORS_MAX: u64 = 4096;
const VOLUMES_MAX: usize = 100;

const TYPE_INODE: u64 = 3;
const TYPE_FILE_EXTENT: u64 = 8;
const TYPE_DIR_REC: u64 = 9;
const ROOT_DIR: u64 = 2;
const PRIVATE_DIR: u64 = 3;
const NODE_ROOT: u16 = 0x1;
const NODE_LEAF: u16 = 0x2;
const NODE_FIXED: u16 = 0x4;
const INCOMPAT_CASE_INSENSITIVE: u64 = 0x1;
const INCOMPAT_NORMALIZATION_INSENSITIVE: u64 = 0x8;
const FS_UNENCRYPTED: u64 = 0x1;
const INODE_HAS_UNCOMPRESSED_SIZE: u64 = 0x4_0000;
const UF_COMPRESSED: u32 = 0x20;
const DT_DIRECTORY: u16 = 4;

struct Container<'a, D> {
    disk: &'a mut D,
    block: u64,
    blocks: u64,
}

impl<D: Disk> Container<'_, D> {
    fn read_block(&mut self, number: u64) -> Result<Vec<u8>, String> {
        if number >= self.blocks {
            return Err("a block of this APFS container lies outside it".to_string());
        }
        let mut block = vec![0u8; self.block as usize];
        if !read_at(self.disk, number * self.block, &mut block) {
            return Err("this APFS container is shorter than it says".to_string());
        }
        Ok(block)
    }

    /// The records of every leaf of a tree, in order. A fixed-size tree gives (key size, leaf value size).
    fn leaves(&mut self, root: u64, fixed: Option<(usize, usize)>, resolve: &dyn Fn(u64) -> Option<u64>, mut each: impl FnMut(&[u8], &[u8]) -> Result<(), String>) -> Result<(), String> {
        let bad = || "a B-tree of this APFS container is not readable".to_string();
        let size = self.block as usize;
        let mut stack = vec![(root, true)];
        let mut seen = HashSet::new();
        while let Some((number, is_root)) = stack.pop() {
            if !seen.insert(number) || seen.len() > NODES_MAX {
                return Err("a B-tree of this APFS container loops or is too large".to_string());
            }
            let node = self.read_block(number)?;
            let (flags, level, count) = (le16(&node, 32), le16(&node, 34), le32(&node, 36) as usize);
            if level > LEVELS_MAX || count > size / 4 {
                return Err(bad());
            }
            let (table_at, table_len) = (56 + usize::from(le16(&node, 40)), usize::from(le16(&node, 42)));
            let keys_at = table_at + table_len;
            let values_end = if is_root || flags & NODE_ROOT != 0 { size - 40 } else { size };
            let leaf = flags & NODE_LEAF != 0;
            let mut children = Vec::new();
            for index in 0..count {
                let (key, value) = if flags & NODE_FIXED != 0 {
                    let (key_size, leaf_value) = fixed.ok_or_else(bad)?;
                    let at = table_at + index * 4;
                    if at + 4 > size {
                        return Err(bad());
                    }
                    let (key_off, value_off) = (usize::from(le16(&node, at)), usize::from(le16(&node, at + 2)));
                    let value_size = if leaf { leaf_value } else { 8 };
                    let key = node.get(keys_at + key_off..keys_at + key_off + key_size).ok_or_else(bad)?;
                    let value = values_end.checked_sub(value_off).and_then(|start| node.get(start..start + value_size)).ok_or_else(bad)?;
                    (key, value)
                } else {
                    let at = table_at + index * 8;
                    if at + 8 > size {
                        return Err(bad());
                    }
                    let (key_off, key_len, value_off, value_len) = (usize::from(le16(&node, at)), usize::from(le16(&node, at + 2)), usize::from(le16(&node, at + 4)), usize::from(le16(&node, at + 6)));
                    if value_off == 0xffff {
                        continue;
                    }
                    let key = node.get(keys_at + key_off..keys_at + key_off + key_len).ok_or_else(bad)?;
                    let value = values_end.checked_sub(value_off).and_then(|start| node.get(start..start + value_len)).ok_or_else(bad)?;
                    (key, value)
                };
                if leaf {
                    each(key, value)?;
                } else if value.len() >= 8 {
                    if let Some(block) = resolve(le64(value, 0)) {
                        children.push((block, false));
                    }
                }
            }
            // Pushed last-first, so the children come out in order.
            stack.extend(children.into_iter().rev());
        }
        Ok(())
    }

    /// An object map: the block of each object id, at the newest version not past `xid`.
    fn object_map(&mut self, omap_block: u64, xid: u64) -> Result<HashMap<u64, u64>, String> {
        let omap = self.read_block(omap_block)?;
        let tree = le64(&omap, 48);
        let mut found: HashMap<u64, (u64, u64)> = HashMap::new();
        self.leaves(tree, Some((16, 16)), &Some, |key, value| {
            let (oid, version) = (le64(key, 0), le64(key, 8));
            let (flags, block) = (le32(value, 0), le64(value, 8));
            // Bit 0: the mapping was deleted.
            if flags & 1 == 0 && version <= xid && found.get(&oid).is_none_or(|(have, _)| *have < version) {
                found.insert(oid, (version, block));
            }
            Ok(())
        })?;
        Ok(found.into_iter().map(|(oid, (_, block))| (oid, block)).collect())
    }
}

struct Inode {
    private_id: u64,
    modified: u64,
    size: u64,
    compressed: bool,
}

struct Child {
    name: String,
    id: u64,
    is_dir: bool,
}

fn parse_inode(value: &[u8]) -> Option<Inode> {
    if value.len() < 92 {
        return None;
    }
    let (internal, bsd_flags) = (le64(value, 48), le32(value, 68));
    let mut size = le64(value, 84);
    let mut have_size = false;
    // The extended fields: a count and a length, a header (type, flags, size) for each, then the data, each padded to 8.
    if value.len() >= 96 {
        let count = usize::from(le16(value, 92));
        let mut data_at = 96 + count * 4;
        for index in 0..count {
            let header = 96 + index * 4;
            if header + 4 > value.len() {
                break;
            }
            let (kind, length) = (value[header], usize::from(le16(value, header + 2)));
            if kind == 8 && length >= 8 && data_at + 8 <= value.len() {
                size = le64(value, data_at);
                have_size = true;
            }
            data_at += length.div_ceil(8) * 8;
        }
    }
    let compressed = bsd_flags & UF_COMPRESSED != 0;
    if compressed && internal & INODE_HAS_UNCOMPRESSED_SIZE != 0 {
        size = le64(value, 84);
    } else if !have_size {
        size = 0;
    }
    Some(Inode { private_id: le64(value, 8), modified: le64(value, 24), size, compressed })
}

fn drec_name(key: &[u8], hashed: bool) -> Option<String> {
    // Hashed keys keep the name's length in the low 10 bits of a word that also holds its hash.
    let (start, end) = if hashed {
        let word = key.get(8..12)?;
        (12, 12 + (u32::from_le_bytes([word[0], word[1], word[2], word[3]]) & 0x3ff) as usize)
    } else {
        let word = key.get(8..10)?;
        (10, 10 + usize::from(u16::from_le_bytes([word[0], word[1]])))
    };
    let bytes = key.get(start..end)?;
    let bytes = bytes.strip_suffix(&[0]).unwrap_or(bytes);
    Some(String::from_utf8_lossy(bytes).replace('/', "_"))
}

fn nanos(value: u64) -> Option<String> {
    (value > 0).then(|| unix_time((value / 1_000_000_000) as i64)).flatten()
}

enum Data {
    Plain(Runs),
    Refused(&'static str),
    Nothing,
}

pub(super) fn walk_apfs(disk: &mut impl Disk, prefix: &str, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut head = [0u8; 4096];
    if !read_at(disk, 0, &mut head) || &head[32..36] != b"NXSB" {
        return Err("this image holds no APFS container".to_string());
    }
    let block = u64::from(le32(&head, 36));
    if !(BLOCK_MIN..=BLOCK_MAX).contains(&block) || !block.is_power_of_two() {
        return Err("this APFS container has a block size that is not read".to_string());
    }
    let mut container = Container { disk, block, blocks: le64(&head, 40) };
    // Block zero may be an old checkpoint: the newest superblock is in the checkpoint descriptor area.
    let mut best = container.read_block(0)?;
    let (descriptor_base, descriptor_blocks) = (le64(&head, 112), u64::from(le32(&head, 104)));
    if descriptor_base >> 63 == 0 && descriptor_blocks <= DESCRIPTORS_MAX {
        for index in 0..descriptor_blocks {
            let Ok(candidate) = container.read_block(descriptor_base + index) else { break };
            // Object type 1 is a container superblock.
            if &candidate[32..36] == b"NXSB" && le32(&candidate, 24) & 0xffff == 1 && le64(&candidate, 16) > le64(&best, 16) && u64::from(le32(&candidate, 36)) == block {
                best = candidate;
            }
        }
    }
    let (xid, omap, max_volumes) = (le64(&best, 16), le64(&best, 160), (le32(&best, 180) as usize).min(VOLUMES_MAX));
    let volume_oids: Vec<u64> = (0..max_volumes).map(|index| le64(&best, 184 + index * 8)).filter(|oid| *oid != 0).collect();
    let container_map = container.object_map(omap, xid)?;
    let mut volumes = Vec::new();
    for oid in volume_oids {
        let Some(&at) = container_map.get(&oid) else { continue };
        let superblock = container.read_block(at)?;
        if &superblock[32..36] == b"APSB" {
            volumes.push(superblock);
        }
    }
    if volumes.is_empty() {
        return Err("this APFS container holds no volume".to_string());
    }
    let several = volumes.len() > 1;
    for superblock in volumes {
        let name_bytes = &superblock[704..960];
        let name = String::from_utf8_lossy(&name_bytes[..name_bytes.iter().position(|byte| *byte == 0).unwrap_or(name_bytes.len())]).replace('/', "_");
        let volume_prefix = if several { format!("{prefix}{name}/") } else { prefix.to_string() };
        if let Flow::Stop = walk_volume(&mut container, &superblock, &volume_prefix, only, visit)? {
            return Ok(());
        }
    }
    Ok(())
}

fn walk_volume<D: Disk>(container: &mut Container<'_, D>, superblock: &[u8], prefix: &str, only: Option<&str>, visit: Visit) -> Result<Flow, String> {
    let (incompat, fs_flags) = (le64(superblock, 56), le64(superblock, 264));
    let hashed = incompat & (INCOMPAT_CASE_INSENSITIVE | INCOMPAT_NORMALIZATION_INSENSITIVE) != 0;
    let encrypted = fs_flags & FS_UNENCRYPTED == 0;
    let (volume_xid, omap_block, root_oid) = (le64(superblock, 16), le64(superblock, 128), le64(superblock, 136));
    let map = container.object_map(omap_block, volume_xid)?;
    let root = *map.get(&root_oid).ok_or("the file system tree of this APFS volume is not mapped")?;
    let resolve = |oid: u64| map.get(&oid).copied();

    let mut inodes: HashMap<u64, Inode> = HashMap::new();
    let mut children: HashMap<u64, Vec<Child>> = HashMap::new();
    let mut count = 0usize;
    container.leaves(root, None, &resolve, |key, value| {
        if key.len() < 8 {
            return Ok(());
        }
        let header = le64(key, 0);
        let (kind, id) = (header >> 60, header & 0x0fff_ffff_ffff_ffff);
        match kind {
            TYPE_INODE => {
                if let Some(inode) = parse_inode(value) {
                    inodes.insert(id, inode);
                }
            }
            TYPE_DIR_REC => {
                if let (Some(name), true) = (drec_name(key, hashed), value.len() >= 18) {
                    let child = le64(value, 0);
                    count += 1;
                    if count > ENTRIES_MAX {
                        return Err("this volume has too many files".to_string());
                    }
                    children.entry(id).or_default().push(Child { name, id: child, is_dir: le16(value, 16) & 0xf == DT_DIRECTORY });
                }
            }
            _ => {}
        }
        Ok(())
    })?;

    // The tree from the root directory, with a path for each.
    struct Entry {
        path: String,
        id: u64,
        is_dir: bool,
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut seen = HashSet::from([ROOT_DIR]);
    let mut pending = vec![(ROOT_DIR, String::new(), 0usize)];
    while let Some((directory, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX {
            continue;
        }
        for child in children.get(&directory).map(Vec::as_slice).unwrap_or(&[]) {
            if directory == ROOT_DIR && child.id == PRIVATE_DIR {
                continue;
            }
            let full = if path.is_empty() { child.name.clone() } else { format!("{path}/{}", child.name) };
            if child.is_dir && seen.insert(child.id) {
                pending.push((child.id, full.clone(), depth + 1));
            }
            entries.push(Entry { path: full, id: child.id, is_dir: child.is_dir });
        }
    }
    entries.sort_by(|left, right| left.path.cmp(&right.path));

    // The extents of the one file asked for, from a second pass over the tree.
    let wanted = only.and_then(|wanted| entries.iter().find(|entry| format!("{prefix}{}", entry.path) == wanted));
    let mut runs: Option<Runs> = None;
    if let Some(entry) = wanted.filter(|entry| !entry.is_dir) {
        if let Some(inode) = inodes.get(&entry.id) {
            let (private_id, size) = (inode.private_id, inode.size);
            let mut extents: Vec<(u64, u64, u64)> = Vec::new();
            container.leaves(root, None, &resolve, |key, value| {
                if key.len() >= 16 && le64(key, 0) == (TYPE_FILE_EXTENT << 60 | private_id) && value.len() >= 16 {
                    extents.push((le64(key, 8), le64(value, 0) & 0x00ff_ffff_ffff_ffff, le64(value, 8)));
                }
                Ok(())
            })?;
            extents.sort_by_key(|extent| extent.0);
            let mut list = Vec::new();
            let mut at = 0u64;
            for (logical, length, physical) in extents {
                if logical < at {
                    continue;
                }
                if logical > at {
                    list.push(Run { pos: None, len: logical - at });
                }
                let block = container.block;
                let physical_bytes = physical.checked_mul(block).filter(|_| physical < container.blocks);
                list.push(Run { pos: if physical == 0 { None } else { Some(physical_bytes.ok_or("an extent of this APFS volume lies outside it")?) }, len: length });
                at = logical + length;
            }
            if at < size {
                list.push(Run { pos: None, len: size - at });
            }
            runs = Some(Runs { list, size });
        }
    }

    for entry in &entries {
        let name = format!("{prefix}{}", entry.path);
        if only.is_some_and(|wanted| wanted != name) {
            continue;
        }
        let inode = inodes.get(&entry.id);
        let item = Item {
            name,
            size: if entry.is_dir { 0 } else { inode.map_or(0, |inode| inode.size) },
            is_dir: entry.is_dir,
            last_modified: inode.and_then(|inode| nanos(inode.modified)),
        };
        let data = if entry.is_dir || only.is_none() {
            Data::Nothing
        } else if encrypted {
            Data::Refused("the data of this APFS volume is encrypted")
        } else if inode.is_some_and(|inode| inode.compressed) {
            Data::Refused("this file is compressed with decmpfs, which is not unpacked")
        } else {
            runs.clone().map_or(Data::Nothing, Data::Plain)
        };
        let flow = match data {
            Data::Plain(runs) => visit(&item, &mut RunReader { disk: &mut *container.disk, runs: &runs, at: 0 })?,
            Data::Refused(message) => visit(&item, &mut Refused(message))?,
            Data::Nothing => visit(&item, &mut std::io::empty())?,
        };
        if let Flow::Stop = flow {
            return Ok(Flow::Stop);
        }
    }
    Ok(Flow::Next)
}

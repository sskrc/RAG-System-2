//! ext2, ext3 and ext4: the superblock, the group descriptors, the inode
//! table, the extent tree (or the indirect blocks of the older form) and the
//! directories' linear entries (a hashed directory's leaf blocks hold the
//! same entries).

use super::{join, le, unix_time, visit_nodes, Image, Node, Span, DEPTH_MAX, ENTRIES_MAX, TABLE_MAX};
use super::super::Visit;
use std::collections::HashSet;
use std::io::{Read, Seek};

const MAGIC: u64 = 0xef53;
const EXTENTS_FLAG: u64 = 0x80000;
const INLINE_FLAG: u64 = 0x1000_0000;
const INCOMPAT_64BIT: u64 = 0x80;
const INCOMPAT_META_BG: u64 = 0x10;
const INCOMPAT_COMPRESSION: u64 = 0x1;
const INCOMPAT_ENCRYPT: u64 = 0x10000;
const EXTENT_DEPTH_MAX: u64 = 6;
/// The most extent nodes one file's tree may hold.
const EXTENT_NODES_MAX: usize = 1 << 16;

struct Ext<'a, D: Read + Seek> {
    span: Span<'a, D>,
    block_size: u64,
    inodes_per_group: u64,
    inode_size: u64,
    group_tables: Vec<u64>,
    inodes: u64,
}

struct Inode {
    mode: u64,
    size: u64,
    mtime: u64,
    flags: u64,
    blocks: u64,
    raw: Vec<u8>,
}

/// A run of a file's blocks: logical start, length, physical start (none for a hole or unwritten).
struct Run {
    logical: u64,
    length: u64,
    physical: Option<u64>,
}

impl<'a, D: Read + Seek> Ext<'a, D> {
    fn open(file: &'a mut D) -> Result<Self, String> {
        let mut span = Span::new(file, 0)?;
        let sb = span.read(1024, 1024).map_err(|_| "this is not an ext image".to_string())?;
        if le(&sb, 56, 2) != MAGIC {
            return Err("this is not an ext image".to_string());
        }
        let incompat = le(&sb, 96, 4);
        if incompat & (INCOMPAT_COMPRESSION | INCOMPAT_ENCRYPT) != 0 || incompat & INCOMPAT_META_BG != 0 {
            return Err("this ext image uses a layout that is not read (compression, encryption or meta block groups)".to_string());
        }
        let log = le(&sb, 24, 4);
        if log > 6 {
            return Err("this ext image has an impossible block size".to_string());
        }
        let block_size = 1024u64 << log;
        let inodes = le(&sb, 0, 4);
        let blocks = le(&sb, 4, 4) | if incompat & INCOMPAT_64BIT != 0 { le(&sb, 0x150, 4) << 32 } else { 0 };
        let blocks_per_group = le(&sb, 32, 4);
        let inodes_per_group = le(&sb, 40, 4);
        let first_data = le(&sb, 20, 4);
        let inode_size = if le(&sb, 76, 4) >= 1 { le(&sb, 88, 2) } else { 128 };
        if blocks_per_group == 0 || inodes_per_group == 0 || inode_size < 128 || inode_size > block_size || blocks == 0 {
            return Err("this ext image's superblock is not valid".to_string());
        }
        let groups = blocks.saturating_sub(first_data).div_ceil(blocks_per_group);
        if groups == 0 || groups * 32 > TABLE_MAX {
            return Err("this ext image has too many block groups".to_string());
        }
        let descriptor = if incompat & INCOMPAT_64BIT != 0 { le(&sb, 254, 2).max(64) } else { 32 };
        let table = span.read((first_data + 1) * block_size, groups * descriptor)?;
        let mut group_tables = Vec::with_capacity(groups as usize);
        for group in 0..groups {
            let at = (group * descriptor) as usize;
            let low = le(&table, at + 8, 4);
            let high = if descriptor >= 64 { le(&table, at + 0x28, 4) } else { 0 };
            group_tables.push(low | high << 32);
        }
        Ok(Self { span, block_size, inodes_per_group, inode_size, group_tables, inodes })
    }

    fn inode(&mut self, number: u64) -> Result<Inode, String> {
        if number == 0 || number > self.inodes {
            return Err("an inode of this ext image does not exist".to_string());
        }
        let (group, index) = ((number - 1) / self.inodes_per_group, (number - 1) % self.inodes_per_group);
        let table = *self.group_tables.get(group as usize).ok_or("an inode of this ext image is in no group")?;
        let raw = self.span.read(table * self.block_size + index * self.inode_size, 128)?;
        let high = if le(&raw, 0, 2) & 0o170000 == 0o100000 { le(&raw, 0x6c, 4) << 32 } else { 0 };
        Ok(Inode { mode: le(&raw, 0, 2), size: le(&raw, 4, 4) | high, mtime: le(&raw, 8, 4), flags: le(&raw, 0x20, 4), blocks: le(&raw, 0x1c, 4), raw })
    }

    /// The runs of the blocks of an extent tree node (`node` is its 12-byte header and entries).
    fn extents(&mut self, node: &[u8], depth_left: u64, budget: &mut usize, runs: &mut Vec<Run>) -> Result<(), String> {
        if le(node, 0, 2) != 0xf30a {
            return Err("an extent node of this ext image is not valid".to_string());
        }
        let (entries, depth) = (le(node, 2, 2) as usize, le(node, 6, 2));
        if depth > depth_left || 12 + entries * 12 > node.len() {
            return Err("an extent node of this ext image is not valid".to_string());
        }
        for index in 0..entries {
            let entry = &node[12 + index * 12..24 + index * 12];
            if depth == 0 {
                let length = le(entry, 4, 2);
                let uninitialized = length > 32768;
                runs.push(Run {
                    logical: le(entry, 0, 4),
                    length: if uninitialized { length - 32768 } else { length },
                    physical: (!uninitialized).then(|| le(entry, 8, 4) | le(entry, 6, 2) << 32),
                });
            } else {
                *budget = budget.checked_sub(1).ok_or("the extent tree of this ext image is too large")?;
                let leaf = le(entry, 4, 4) | le(entry, 8, 2) << 32;
                let block = self.span.read(leaf * self.block_size, self.block_size)?;
                self.extents(&block, depth - 1, budget, runs)?;
            }
        }
        Ok(())
    }

    /// The first `size` bytes of the file `inode` (holes are zeros).
    fn data(&mut self, inode: &Inode, size: u64) -> Result<Vec<u8>, String> {
        let size = size as usize;
        if inode.flags & INLINE_FLAG != 0 {
            let stored = &inode.raw[0x28..0x28 + 60];
            if size > stored.len() {
                return Err("this ext image keeps a file in an extended attribute, which is not read".to_string());
            }
            return Ok(stored[..size].to_vec());
        }
        // A short symbolic link is kept in the inode itself.
        if inode.mode & 0o170000 == 0o120000 && size < 60 && inode.blocks == 0 {
            return Ok(inode.raw[0x28..0x28 + size].to_vec());
        }
        let block = self.block_size as usize;
        let mut out = vec![0u8; size];
        let wanted = (size as u64).div_ceil(self.block_size);
        let mut runs = Vec::new();
        if inode.flags & EXTENTS_FLAG != 0 {
            let mut budget = EXTENT_NODES_MAX;
            self.extents(&inode.raw[0x28..0x28 + 60], EXTENT_DEPTH_MAX, &mut budget, &mut runs)?;
        } else {
            let pointers: Vec<u64> = (0..15).map(|index| le(&inode.raw, 0x28 + index * 4, 4)).collect();
            self.block_map(&pointers, wanted, &mut runs)?;
        }
        for run in &runs {
            let Some(physical) = run.physical else { continue };
            for index in 0..run.length {
                let logical = run.logical + index;
                if logical >= wanted {
                    break;
                }
                let into = logical as usize * block;
                let take = block.min(size - into);
                let bytes = self.span.read(physical.checked_add(index).ok_or("a block of this ext image is not valid")? * self.block_size, take as u64)?;
                out[into..into + take].copy_from_slice(&bytes);
            }
        }
        Ok(out)
    }

    /// The runs of an old-style block map (12 direct, then single, double and triple indirect).
    fn block_map(&mut self, pointers: &[u64], wanted: u64, runs: &mut Vec<Run>) -> Result<(), String> {
        let per = self.block_size / 4;
        let mut logical = 0u64;
        let push = |runs: &mut Vec<Run>, logical: u64, physical: u64| {
            runs.push(Run { logical, length: 1, physical: (physical != 0).then_some(physical) });
        };
        for pointer in pointers.iter().take(12) {
            if logical >= wanted {
                return Ok(());
            }
            push(runs, logical, *pointer);
            logical += 1;
        }
        for (level, root) in [(1u32, pointers[12]), (2, pointers[13]), (3, pointers[14])] {
            let span = per.pow(level);
            if root == 0 {
                logical += span;
                continue;
            }
            if logical >= wanted {
                return Ok(());
            }
            self.indirect(root, level, &mut logical, wanted, runs)?;
        }
        Ok(())
    }

    fn indirect(&mut self, block: u64, level: u32, logical: &mut u64, wanted: u64, runs: &mut Vec<Run>) -> Result<(), String> {
        let table = self.span.read(block * self.block_size, self.block_size)?;
        for index in 0..(self.block_size / 4) as usize {
            if *logical >= wanted {
                return Ok(());
            }
            let pointer = le(&table, index * 4, 4);
            if level == 1 {
                runs.push(Run { logical: *logical, length: 1, physical: (pointer != 0).then_some(pointer) });
                *logical += 1;
            } else if pointer == 0 {
                *logical += (self.block_size / 4).pow(level - 1);
            } else {
                self.indirect(pointer, level - 1, logical, wanted, runs)?;
            }
        }
        Ok(())
    }
}

impl<D: Read + Seek> Image for Ext<'_, D> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        let inode = self.inode(node.key)?;
        self.data(&inode, node.size.min(inode.size))
    }
}

pub(super) fn walk<D: Read + Seek>(file: &mut D, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut image = Ext::open(file)?;
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = vec![(2u64, String::new(), 0usize)];
    while let Some((number, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(number) {
            continue;
        }
        let directory = image.inode(number)?;
        if directory.mode & 0o170000 != 0o040000 {
            continue;
        }
        if directory.flags & INLINE_FLAG != 0 {
            return Err("this ext image keeps a directory inside its inode, which is not read".to_string());
        }
        if directory.size > TABLE_MAX {
            return Err("a directory of this ext image is too large".to_string());
        }
        let bytes = image.data(&directory, directory.size)?;
        let mut at = 0usize;
        while at + 8 <= bytes.len() {
            let (target, length, name_len) = (le(&bytes, at, 4), le(&bytes, at + 4, 2) as usize, usize::from(bytes[at + 6]));
            if length < 8 || length % 4 != 0 || at + length > bytes.len() || 8 + name_len > length {
                break;
            }
            let name = String::from_utf8_lossy(&bytes[at + 8..at + 8 + name_len]).into_owned();
            at += length;
            if target == 0 || name == "." || name == ".." {
                continue;
            }
            let inode = image.inode(target)?;
            let full = join(&path, &name);
            let modified = unix_time(inode.mtime as i64);
            match inode.mode & 0o170000 {
                0o040000 => {
                    nodes.push(Node { path: full.clone(), size: 0, is_dir: true, modified, key: target, aux: 0 });
                    pending.push((target, full, depth + 1));
                }
                0o100000 | 0o120000 => nodes.push(Node { path: full, size: inode.size, is_dir: false, modified, key: target, aux: 0 }),
                _ => {}
            }
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

//! cramfs and romfs, the two small read-only filesystems of embedded Linux.
//!
//! cramfs: a 76-byte superblock whose first word says the byte order, then
//! 12-byte inodes each followed by its name; a directory's entries follow
//! one another, and a file is a table of block ends and zlib blocks of 4 KiB.
//! romfs: big-endian 16-byte-aligned file headers, linked by `next`, with the
//! name and the data after each.

use super::{be, join, le, visit_nodes, Image, Node, Span, DEPTH_MAX, ENTRIES_MAX, TABLE_MAX};
use super::super::Visit;
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;

const PAGE: u64 = 4096;

struct Cram<'a> {
    span: Span<'a>,
    big: bool,
}

struct CramInode {
    mode: u64,
    size: u64,
    namelen: u64,
    offset: u64,
}

impl Cram<'_> {
    fn inode(&mut self, at: u64) -> Result<CramInode, String> {
        let raw = self.span.read(at, 12)?;
        let (size_word, offset_word) = if self.big { (be(&raw, 4, 4), be(&raw, 8, 4)) } else { (le(&raw, 4, 4), le(&raw, 8, 4)) };
        let mode = if self.big { be(&raw, 0, 2) } else { le(&raw, 0, 2) };
        Ok(if self.big {
            CramInode { mode, size: size_word >> 8, namelen: offset_word >> 26, offset: (offset_word & 0x03ff_ffff) << 2 }
        } else {
            CramInode { mode, size: size_word & 0x00ff_ffff, namelen: offset_word & 0x3f, offset: (offset_word >> 6) << 2 }
        })
    }

    fn word(&self, bytes: &[u8], at: usize) -> u64 {
        if self.big { be(bytes, at, 4) } else { le(bytes, at, 4) }
    }
}

impl Image for Cram<'_> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        let size = node.size;
        if size == 0 {
            return Ok(Vec::new());
        }
        let blocks = size.div_ceil(PAGE);
        if blocks * 4 > TABLE_MAX {
            return Err("a file of this cramfs has too many blocks".to_string());
        }
        let pointers = self.span.read(node.key, blocks * 4)?;
        let mut at = node.key + blocks * 4;
        let mut out = Vec::with_capacity(size.min(64 << 20) as usize);
        for index in 0..blocks as usize {
            let word = self.word(&pointers, index * 4);
            if word & 0x4000_0000 != 0 {
                return Err("this cramfs holds a block that is read in place, which is not read".to_string());
            }
            let end = word & 0x3fff_ffff;
            let want = (size - out.len() as u64).min(PAGE) as usize;
            if end < at {
                return Err("a block of this cramfs ends before it starts".to_string());
            }
            let stored = self.span.read(at, end - at)?;
            at = end;
            if stored.is_empty() {
                out.resize(out.len() + want, 0);
            } else if word & 0x8000_0000 != 0 {
                out.extend_from_slice(&stored[..stored.len().min(want)]);
            } else {
                let mut block = Vec::new();
                flate2::read::ZlibDecoder::new(&stored[..]).take(PAGE + 1).read_to_end(&mut block).map_err(|error| error.to_string())?;
                if block.len() as u64 > PAGE {
                    return Err("a block of this cramfs decodes to more than a page".to_string());
                }
                block.resize(want, 0);
                out.extend_from_slice(&block[..want]);
            }
        }
        out.truncate(size as usize);
        Ok(out)
    }
}

pub(super) fn walk_cramfs(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut span = Span::new(file, 0)?;
    let head = span.read(0, 76).map_err(|_| "this is not a cramfs image".to_string())?;
    let big = match head[..4] {
        [0x45, 0x3d, 0xcd, 0x28] => false,
        [0x28, 0xcd, 0x3d, 0x45] => true,
        _ => return Err("this is not a cramfs image".to_string()),
    };
    let mut image = Cram { span, big };
    let root = image.inode(64)?;
    if root.mode & 0o170000 != 0o040000 {
        return Err("the root of this cramfs is not a directory".to_string());
    }
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = vec![(root.offset, root.size, String::new(), 0usize)];
    while let Some((offset, size, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(offset) {
            continue;
        }
        if size > TABLE_MAX {
            return Err("a directory of this cramfs is too large".to_string());
        }
        let bytes = image.span.read(offset, size)?;
        let mut at = 0usize;
        while at + 12 <= bytes.len() {
            let entry_at = offset + at as u64;
            let entry = image.inode(entry_at)?;
            let name_len = (entry.namelen * 4) as usize;
            let raw = bytes.get(at + 12..at + 12 + name_len).ok_or("a directory of this cramfs is not readable")?;
            let end = raw.iter().position(|byte| *byte == 0).unwrap_or(raw.len());
            let name = String::from_utf8_lossy(&raw[..end]).into_owned();
            at += 12 + name_len;
            let kind = entry.mode & 0o170000;
            let full = join(&path, &name);
            match kind {
                0o040000 => {
                    nodes.push(Node { path: full.clone(), size: 0, is_dir: true, modified: None, key: entry.offset, aux: 0 });
                    pending.push((entry.offset, entry.size, full, depth + 1));
                }
                0o100000 | 0o120000 => nodes.push(Node { path: full, size: entry.size, is_dir: false, modified: None, key: entry.offset, aux: 0 }),
                _ => {}
            }
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

struct Rom<'a> {
    span: Span<'a>,
}

impl Rom<'_> {
    /// A file header at `at`: (next, type, spec, size, name, where the data starts).
    fn header(&mut self, at: u64) -> Result<(u64, u64, u64, u64, String, u64), String> {
        let fixed = self.span.read(at, 16)?;
        let (next, spec, size) = (be(&fixed, 0, 4), be(&fixed, 4, 4), be(&fixed, 8, 4));
        let mut name = Vec::new();
        let mut cursor = at + 16;
        loop {
            let chunk = self.span.read(cursor, 16)?;
            cursor += 16;
            if let Some(end) = chunk.iter().position(|byte| *byte == 0) {
                name.extend_from_slice(&chunk[..end]);
                break;
            }
            name.extend_from_slice(&chunk);
            if name.len() > 4096 {
                return Err("a name of this romfs is too long".to_string());
            }
        }
        Ok((next & !0xf, next & 7, spec, size, String::from_utf8_lossy(&name).into_owned(), cursor))
    }
}

impl Image for Rom<'_> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        self.span.read(node.key, node.size)
    }
}

pub(super) fn walk_romfs(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut span = Span::new(file, 0)?;
    let head = span.read(0, 16).map_err(|_| "this is not a romfs image".to_string())?;
    if &head[..8] != b"-rom1fs-" {
        return Err("this is not a romfs image".to_string());
    }
    let mut image = Rom { span };
    // The volume name follows the 16-byte head, padded to 16.
    let mut first = 16u64;
    loop {
        let chunk = image.span.read(first, 16)?;
        first += 16;
        if chunk.contains(&0) {
            break;
        }
    }
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    // The root is the first header; its `spec` is where its entries begin.
    let (_, root_kind, root_spec, ..) = image.header(first)?;
    if root_kind != 1 {
        return Err("the root of this romfs is not a directory".to_string());
    }
    let mut pending = vec![(root_spec & !0xf, String::new(), 0usize)];
    while let Some((start, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(start) {
            continue;
        }
        let mut at = start;
        let mut hops = 0usize;
        loop {
            let (next, kind, spec, size, name, data) = image.header(at)?;
            hops += 1;
            if hops > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
            if name != "." && name != ".." {
                let full = join(&path, &name);
                match kind {
                    1 => {
                        nodes.push(Node { path: full.clone(), size: 0, is_dir: true, modified: None, key: spec, aux: 0 });
                        pending.push((spec, full, depth + 1));
                    }
                    2 | 3 => nodes.push(Node { path: full, size, is_dir: false, modified: None, key: data, aux: 0 }),
                    // A hard link is the file it points at.
                    0 => {
                        let (_, target_kind, _, target_size, _, target_data) = image.header(spec & !0xf)?;
                        if matches!(target_kind, 2 | 3) {
                            nodes.push(Node { path: full, size: target_size, is_dir: false, modified: None, key: target_data, aux: 0 });
                        }
                    }
                    _ => {}
                }
                if nodes.len() > ENTRIES_MAX {
                    return Err("this image has too many files".to_string());
                }
            }
            if next == 0 {
                break;
            }
            at = next;
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

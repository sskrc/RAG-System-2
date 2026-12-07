//! SquashFS 4 (`.squashfs`, `.sqsh`, a snap, and the SquashFS after an
//! AppImage's ELF runtime): the superblock, the inode and directory tables
//! (metadata blocks of at most 8 KiB each), and a file's data blocks and
//! fragment, gzip, lzma, lzo, xz, lz4 or zstd.

use super::{join, le, lzo, unix_time, visit_nodes, Image, Node, Span, DEPTH_MAX, ENTRIES_MAX, TABLE_MAX};
use super::super::Visit;
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;

const MAGIC: &[u8; 4] = b"hsqs";
const META_BLOCK: usize = 8192;
/// The largest data block the format allows.
const BLOCK_MAX: u64 = 1024 * 1024;
/// The dictionary an xz or lzma stream may ask for, in KiB.
const DICTIONARY_KIB: u32 = 256 * 1024;
const ELF_SEARCH: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq)]
enum Compression {
    Gzip,
    Lzma,
    Lzo,
    Xz,
    Lz4,
    Zstd,
}

struct Squash<'a> {
    span: Span<'a>,
    compression: Compression,
    block_size: u64,
    inode_table: u64,
    dir_table: u64,
    frag_table: u64,
    fragments: u32,
    root: u64,
    modified: u32,
    /// The metadata blocks read last (a directory's inodes sit in a few blocks): their bytes and where the next one is.
    cache: std::collections::HashMap<u64, (Vec<u8>, u64)>,
}

/// How many metadata blocks are kept.
const CACHE_BLOCKS: usize = 128;

fn decompress(compression: Compression, data: &[u8], max: usize) -> Result<Vec<u8>, String> {
    let io = |error: std::io::Error| error.to_string();
    let mut out = Vec::new();
    match compression {
        Compression::Gzip => {
            flate2::read::ZlibDecoder::new(data).take(max as u64 + 1).read_to_end(&mut out).map_err(io)?;
        }
        Compression::Xz => {
            lzma_rust2_xz::XzReader::new_mem_limit(data, true, DICTIONARY_KIB).take(max as u64 + 1).read_to_end(&mut out).map_err(io)?;
        }
        Compression::Lzma => {
            lzma_rust2_xz::LzmaReader::new_mem_limit(data, DICTIONARY_KIB, None).map_err(io)?.take(max as u64 + 1).read_to_end(&mut out).map_err(io)?;
        }
        Compression::Zstd => {
            zstd::stream::read::Decoder::new(data).map_err(io)?.take(max as u64 + 1).read_to_end(&mut out).map_err(io)?;
        }
        Compression::Lz4 => {
            let mut buffer = vec![0u8; max];
            let written = lz4_flex::block::decompress_into(data, &mut buffer).map_err(|error| error.to_string())?;
            buffer.truncate(written);
            out = buffer;
        }
        Compression::Lzo => out = lzo::decompress(data, max)?,
    }
    if out.len() > max {
        return Err("a block of this image decodes to more than it says".to_string());
    }
    Ok(out)
}

/// The offset in the file the SquashFS starts at: 0, or after an ELF's sections.
fn locate(file: &mut File) -> Result<u64, String> {
    let mut head = vec![0u8; 64];
    {
        use std::io::{Read, Seek, SeekFrom};
        file.seek(SeekFrom::Start(0)).map_err(super::super::io_text)?;
        let read = file.read(&mut head).map_err(super::super::io_text)?;
        head.truncate(read);
    }
    if head.starts_with(MAGIC) {
        return Ok(0);
    }
    let mut span = Span::new(file, 0)?;
    let valid = |span: &mut Span<'_>, at: u64| span.read(at, 32).ok().is_some_and(|bytes| bytes.starts_with(MAGIC) && le(&bytes, 28, 2) == 4);
    if head.starts_with(b"\x7fELF") && head.len() >= 64 {
        // The runtime ends where its section headers do.
        let sixty_four = head[4] == 2;
        let (offset, size, count) = if sixty_four { (le(&head, 0x28, 8), le(&head, 0x3a, 2), le(&head, 0x3c, 2)) } else { (le(&head, 0x20, 4), le(&head, 0x2e, 2), le(&head, 0x30, 2)) };
        let end = offset + size * count;
        if valid(&mut span, end) {
            return Ok(end);
        }
        // Else scan: the signature on a 4-byte boundary near the front.
        let limit = span.len.min(ELF_SEARCH);
        let mut at = 0u64;
        while at < limit {
            let chunk = span.read_some(at, 1024 * 1024 + 4)?;
            for index in (0..chunk.len().saturating_sub(4)).step_by(4) {
                if &chunk[index..index + 4] == MAGIC && valid(&mut span, at + index as u64) {
                    return Ok(at + index as u64);
                }
            }
            at += 1024 * 1024;
        }
    }
    Err("this file is not a SquashFS image".to_string())
}

impl<'a> Squash<'a> {
    fn open(file: &'a mut File) -> Result<Self, String> {
        let base = locate(file)?;
        let mut span = Span::new(file, base)?;
        let head = span.read(0, 96)?;
        if &head[..4] != MAGIC || le(&head, 28, 2) != 4 {
            return Err("this is not a SquashFS 4 image".to_string());
        }
        let compression = match le(&head, 20, 2) {
            1 => Compression::Gzip,
            2 => Compression::Lzma,
            3 => Compression::Lzo,
            4 => Compression::Xz,
            5 => Compression::Lz4,
            6 => Compression::Zstd,
            _ => return Err("this SquashFS is compressed in a way that is not read".to_string()),
        };
        let block_size = le(&head, 12, 4);
        if !block_size.is_power_of_two() || !(4096..=BLOCK_MAX).contains(&block_size) || 1u64 << le(&head, 22, 2) != block_size {
            return Err("this SquashFS has an impossible block size".to_string());
        }
        if le(&head, 24, 2) & 0x0800 != 0 {
            return Err("this SquashFS has compressed (encrypted) tables in a form that is not read".to_string());
        }
        Ok(Self {
            span,
            compression,
            block_size,
            inode_table: le(&head, 64, 8),
            dir_table: le(&head, 72, 8),
            frag_table: le(&head, 80, 8),
            fragments: le(&head, 16, 4) as u32,
            root: le(&head, 32, 8),
            modified: le(&head, 8, 4) as u32,
            cache: std::collections::HashMap::new(),
        })
    }

    /// One metadata block at `at`: its bytes, and where the next one is.
    fn metablock(&mut self, at: u64) -> Result<(Vec<u8>, u64), String> {
        if let Some(hit) = self.cache.get(&at) {
            return Ok(hit.clone());
        }
        let read = self.metablock_uncached(at)?;
        if self.cache.len() >= CACHE_BLOCKS {
            self.cache.clear();
        }
        self.cache.insert(at, read.clone());
        Ok(read)
    }

    fn metablock_uncached(&mut self, at: u64) -> Result<(Vec<u8>, u64), String> {
        let header = self.span.read(at, 2)?;
        let word = le(&header, 0, 2);
        let size = (word & 0x7fff) as usize;
        if size == 0 || size > META_BLOCK {
            return Err("a metadata block of this SquashFS is not valid".to_string());
        }
        let data = self.span.read(at + 2, size as u64)?;
        let bytes = if word & 0x8000 != 0 { data } else { decompress(self.compression, &data, META_BLOCK)? };
        Ok((bytes, at + 2 + size as u64))
    }

    /// `count` bytes from the metadata that starts at `table` + `block`, from `offset` into it.
    fn metadata(&mut self, table: u64, block: u64, offset: usize, count: usize) -> Result<Vec<u8>, String> {
        self.metadata_from(table, block, offset, count, count)
    }

    /// As [`Self::metadata`], but the end of the table is not an error once `least` bytes are read.
    fn metadata_from(&mut self, table: u64, block: u64, offset: usize, least: usize, count: usize) -> Result<Vec<u8>, String> {
        if count as u64 > TABLE_MAX {
            return Err("a table of this SquashFS is too large".to_string());
        }
        let mut out = Vec::with_capacity(count.min(1 << 20));
        let mut at = table.checked_add(block).ok_or("an offset of this SquashFS is not valid")?;
        let mut skip = offset;
        while out.len() < count {
            let (bytes, next) = match self.metablock(at) {
                Ok(read) => read,
                Err(_) if out.len() >= least => break,
                Err(error) => return Err(error),
            };
            if skip > bytes.len() {
                return Err("an offset of this SquashFS is not valid".to_string());
            }
            let take = (bytes.len() - skip).min(count - out.len());
            out.extend_from_slice(&bytes[skip..skip + take]);
            skip = 0;
            at = next;
        }
        Ok(out)
    }

    /// The inode at a reference (`block << 16 | offset`): its type, size, time and, for a directory, where its listing is.
    fn inode(&mut self, reference: u64) -> Result<Inode, String> {
        let (block, offset) = (reference >> 16, (reference & 0xffff) as usize);
        let head = self.metadata_from(self.inode_table, block, offset, 18, 16 + 40)?;
        let (kind, mtime) = (le(&head, 0, 2) as u16, le(&head, 8, 4));
        let body = &head[16..];
        let mut inode = Inode { kind, mtime, size: 0, dir_block: 0, dir_offset: 0, fragment: u32::MAX, frag_offset: 0, blocks_start: 0, symlink: false, reference };
        match kind {
            1 => {
                inode.dir_block = le(body, 0, 4);
                inode.size = le(body, 8, 2);
                inode.dir_offset = le(body, 10, 2) as usize;
            }
            8 => {
                inode.size = le(body, 4, 4);
                inode.dir_block = le(body, 8, 4);
                inode.dir_offset = le(body, 18, 2) as usize;
            }
            2 => {
                inode.blocks_start = le(body, 0, 4);
                inode.fragment = le(body, 4, 4) as u32;
                inode.frag_offset = le(body, 8, 4);
                inode.size = le(body, 12, 4);
            }
            9 => {
                inode.blocks_start = le(body, 0, 8);
                inode.size = le(body, 8, 8);
                inode.fragment = le(body, 28, 4) as u32;
                inode.frag_offset = le(body, 32, 4);
            }
            3 | 10 => {
                inode.size = le(body, 4, 4);
                inode.symlink = true;
            }
            // Devices, pipes and sockets are not files with bytes.
            _ => {}
        }
        Ok(inode)
    }

    /// The (offset into the fragment block, fragment block start, its stored size) of fragment `index`.
    fn fragment(&mut self, index: u32) -> Result<(u64, u32), String> {
        if index >= self.fragments {
            return Err("a fragment of this SquashFS does not exist".to_string());
        }
        // The table is a list of the offsets of the metadata blocks that hold 512 entries each.
        let (group, within) = (u64::from(index) / 512, (u64::from(index) % 512) as usize * 16);
        let pointer = self.span.read(self.frag_table + group * 8, 8)?;
        let (bytes, _) = self.metablock(le(&pointer, 0, 8))?;
        let entry = bytes.get(within..within + 12).ok_or("a fragment entry of this SquashFS is not readable")?;
        Ok((le(entry, 0, 8), le(entry, 8, 4) as u32))
    }

    /// A stored block (`size` carries the "not compressed" bit) at `at`, decoded to at most `max` bytes.
    fn data_block(&mut self, at: u64, size: u32, max: u64) -> Result<Vec<u8>, String> {
        let stored = u64::from(size & 0x00ff_ffff);
        if stored > self.block_size + 4096 {
            return Err("a data block of this SquashFS is too large".to_string());
        }
        let data = self.span.read(at, stored)?;
        if size & 0x0100_0000 != 0 {
            Ok(data)
        } else {
            decompress(self.compression, &data, max as usize)
        }
    }

    fn directory(&mut self, inode: &Inode) -> Result<Vec<(String, u64, u16)>, String> {
        let total = inode.size.saturating_sub(3) as usize;
        let bytes = self.metadata(self.dir_table, inode.dir_block, inode.dir_offset, total)?;
        let mut entries = Vec::new();
        let mut at = 0usize;
        while at + 12 <= bytes.len() {
            let count = le(&bytes, at, 4) as usize + 1;
            let start = le(&bytes, at + 4, 4);
            at += 12;
            for _ in 0..count {
                if at + 8 > bytes.len() {
                    return Err("a directory of this SquashFS is not readable".to_string());
                }
                let (offset, kind, name_len) = (le(&bytes, at, 2), le(&bytes, at + 4, 2) as u16, le(&bytes, at + 6, 2) as usize + 1);
                let name = bytes.get(at + 8..at + 8 + name_len).ok_or("a directory of this SquashFS is not readable")?;
                entries.push((String::from_utf8_lossy(name).into_owned(), start << 16 | offset, kind));
                at += 8 + name_len;
                if entries.len() > ENTRIES_MAX {
                    return Err("this image has too many files".to_string());
                }
            }
        }
        Ok(entries)
    }
}

struct Inode {
    kind: u16,
    mtime: u64,
    size: u64,
    dir_block: u64,
    dir_offset: usize,
    fragment: u32,
    frag_offset: u64,
    blocks_start: u64,
    symlink: bool,
    reference: u64,
}

impl Image for Squash<'_> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        let inode = self.inode(node.key)?;
        let size = node.size.min(inode.size);
        if inode.symlink {
            // The target follows the 8-byte head of the inode body.
            let (block, offset) = (inode.reference >> 16, (inode.reference & 0xffff) as usize);
            let bytes = self.metadata(self.inode_table, block, offset, 16 + 8 + size as usize)?;
            return Ok(bytes[24..].to_vec());
        }
        let full_blocks = size / self.block_size;
        let has_tail = size % self.block_size != 0;
        let has_fragment = inode.fragment != u32::MAX;
        let listed = full_blocks + u64::from(has_tail && !has_fragment);
        if listed * 4 > TABLE_MAX {
            return Err("a file of this SquashFS has too many blocks".to_string());
        }
        // The block sizes follow the inode's fixed part (16 + 16, or 16 + 40).
        let fixed = if inode.kind == 9 { 16 + 40 } else { 16 + 16 };
        let (block, offset) = (inode.reference >> 16, (inode.reference & 0xffff) as usize);
        let table = self.metadata(self.inode_table, block, offset, fixed + listed as usize * 4)?;
        let mut out = Vec::with_capacity(size.min(64 << 20) as usize);
        let mut at = inode.blocks_start;
        for index in 0..listed as usize {
            let word = le(&table, fixed + index * 4, 4) as u32;
            let want = (size - out.len() as u64).min(self.block_size);
            if word & 0x00ff_ffff == 0 {
                out.resize(out.len() + want as usize, 0);
            } else {
                let data = self.data_block(at, word, self.block_size)?;
                out.extend_from_slice(&data[..data.len().min(want as usize)]);
                if (data.len() as u64) < want {
                    out.resize(out.len() + (want as usize - data.len()), 0);
                }
                at += u64::from(word & 0x00ff_ffff);
            }
        }
        if has_tail && has_fragment {
            let (start, word) = self.fragment(inode.fragment)?;
            let data = self.data_block(start, word, self.block_size)?;
            let tail = (size - out.len() as u64) as usize;
            let from = inode.frag_offset as usize;
            let part = data.get(from..from + tail).ok_or("a fragment of this SquashFS is shorter than its file needs")?;
            out.extend_from_slice(part);
        }
        out.truncate(size as usize);
        Ok(out)
    }
}

pub(super) fn walk(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut image = Squash::open(file)?;
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen: HashSet<u64> = HashSet::new();
    let root = image.inode(image.root)?;
    if root.kind != 1 && root.kind != 8 {
        return Err("the root of this SquashFS is not a directory".to_string());
    }
    let mut pending = vec![(root, String::new(), 0usize)];
    while let Some((directory, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(directory.reference) {
            continue;
        }
        for (name, reference, kind) in image.directory(&directory)? {
            let inode = image.inode(reference)?;
            // The entry's own type is the basic one (1 directory, 2 file, 3 symlink).
            let is_dir = matches!(kind, 1 | 8) || matches!(inode.kind, 1 | 8);
            let is_file = matches!(inode.kind, 2 | 9 | 3 | 10);
            if !is_dir && !is_file {
                continue;
            }
            let full = join(&path, &name);
            let modified = unix_time(inode.mtime as i64).or_else(|| unix_time(i64::from(image.modified)));
            nodes.push(Node { path: full.clone(), size: if is_dir { 0 } else { inode.size }, is_dir, modified, key: reference, aux: 0 });
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
            if is_dir {
                pending.push((inode, full, depth + 1));
            }
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

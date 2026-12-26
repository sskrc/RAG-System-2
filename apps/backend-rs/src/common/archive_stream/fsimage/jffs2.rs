//! JFFS2, the flash filesystem: the image is a log of nodes (a directory
//! entry names an inode in a directory, an inode node holds a piece of one
//! file), and the tree is what the newest nodes say. Compressed with none,
//! zlib, rtime or lzo (a piece that is not is an error when the file is read).
//!
//! The whole image is read once for the tree, keeping only the newest
//! directory entries and each inode's newest head. A file's pieces are
//! found by reading it again, so memory does not grow with the file count.

use super::{join, lzo, unix_time, visit_nodes, Image, Node, Span, DEPTH_MAX, ENTRIES_MAX};
use super::super::Visit;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;

/// A directory entry's newest record: its version, the inode it names, its type and its time.
type DirEntry = (u32, u32, u8, u32);

const DIRENT: u16 = 0xe001;
const INODE: u16 = 0xe002;
const CHUNK: u64 = 4 * 1024 * 1024;
/// The most one node may take (a dirent's name, an inode's data).
/// The most nodes read in one image.
const NODES_MAX: usize = 50_000_000;
const NODE_MAX: u64 = 1024 * 1024;
/// The most bytes of one file's pieces held at once.
const PIECES_MAX: usize = 512 * 1024 * 1024;

fn crc_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = index as u32;
        for _ in 0..8 {
            value = if value & 1 != 0 { 0xedb8_8320 ^ (value >> 1) } else { value >> 1 };
        }
        *slot = value;
    }
    table
}

/// JFFS2's CRC: CRC-32 with a seed of 0 and no final inversion.
fn crc(table: &[u32; 256], bytes: &[u8]) -> u32 {
    bytes.iter().fold(0u32, |crc, byte| table[((crc ^ u32::from(*byte)) & 0xff) as usize] ^ (crc >> 8))
}

struct Jffs<'a> {
    span: Span<'a>,
    big: bool,
    table: [u32; 256],
}

/// A node's place and what its first bytes say.
struct Header {
    kind: u16,
    length: u64,
}

impl Jffs<'_> {
    fn num(&self, bytes: &[u8], at: usize, width: usize) -> u64 {
        if self.big { super::be(bytes, at, width) } else { super::le(bytes, at, width) }
    }

    /// The node header at `at`, if there is a valid one.
    fn header(&self, bytes: &[u8], at: usize) -> Option<Header> {
        let head = bytes.get(at..at + 12)?;
        if self.num(head, 0, 2) != 0x1985 || u64::from(crc(&self.table, &head[..8])) != self.num(head, 8, 4) {
            return None;
        }
        Some(Header { kind: self.num(head, 2, 2) as u16, length: self.num(head, 4, 4) })
    }

    /// Calls `each` for every node of `wanted` kinds, with its bytes.
    fn nodes(&mut self, wanted: &[u16], mut each: impl FnMut(&Self, u16, &[u8]) -> Result<(), String>) -> Result<(), String> {
        let mut at = 0u64;
        while at < self.span.len {
            let chunk = self.span.read_some(at, CHUNK + NODE_MAX + 4096)?;
            let mut index = 0usize;
            // Nodes that start in the first CHUNK bytes; the next pass starts where the last node ended.
            while index + 12 <= chunk.len() && (index as u64) < CHUNK {
                let Some(header) = self.header(&chunk, index) else {
                    index += 4;
                    continue;
                };
                let length = header.length as usize;
                if length < 12 || header.length > NODE_MAX + 4096 || index + length > chunk.len() {
                    index += 4;
                    continue;
                }
                if wanted.contains(&header.kind) {
                    each(self, header.kind, &chunk[index..index + length])?;
                }
                index += (length + 3) & !3;
            }
            at += (index as u64).max(4);
        }
        Ok(())
    }

    fn data_of(&self, node: &[u8]) -> Result<Vec<u8>, String> {
        let (compression, stored, whole) = (node[56], self.num(node, 48, 4) as usize, self.num(node, 52, 4) as usize);
        if whole as u64 > NODE_MAX || 68 + stored > node.len() {
            return Err("a node of this JFFS2 is not valid".to_string());
        }
        let data = &node[68..68 + stored];
        let out = match compression {
            0 | 4 => data.to_vec(),
            1 => vec![0u8; whole],
            2 => rtime(data, whole)?,
            6 => {
                let mut out = Vec::new();
                flate2::read::ZlibDecoder::new(data).take(whole as u64 + 1).read_to_end(&mut out).map_err(|error| error.to_string())?;
                out
            }
            7 => lzo::decompress(data, whole)?,
            _ => return Err("this JFFS2 holds data compressed in a way that is not read".to_string()),
        };
        if out.len() < whole && compression != 0 && compression != 4 {
            return Err("a node of this JFFS2 decodes to less than it says".to_string());
        }
        Ok(out)
    }
}

fn rtime(data: &[u8], whole: usize) -> Result<Vec<u8>, String> {
    let bad = || "an rtime block of this JFFS2 is not valid".to_string();
    let mut out: Vec<u8> = Vec::with_capacity(whole);
    let mut positions = [0usize; 256];
    let mut at = 0usize;
    while out.len() < whole {
        let value = *data.get(at).ok_or_else(bad)?;
        let repeat = usize::from(*data.get(at + 1).ok_or_else(bad)?);
        at += 2;
        out.push(value);
        let back = positions[usize::from(value)];
        positions[usize::from(value)] = out.len();
        if out.len() + repeat > whole {
            return Err(bad());
        }
        for index in 0..repeat {
            let byte = *out.get(back + index).ok_or_else(bad)?;
            out.push(byte);
        }
    }
    Ok(out)
}

impl Image for Jffs<'_> {
    fn read_file(&mut self, node: &Node) -> Result<Vec<u8>, String> {
        let size = node.size as usize;
        let mut out = vec![0u8; size];
        let mut pieces: Vec<(u64, Vec<u8>, usize)> = Vec::new();
        let mut kept = 0usize;
        let ino = node.key;
        self.nodes(&[INODE], |image, _, bytes| {
            if bytes.len() >= 68 && image.num(bytes, 12, 4) == ino {
                let (version, offset) = (image.num(bytes, 16, 4), image.num(bytes, 44, 4) as usize);
                if offset < size {
                    kept += bytes.len();
                    if kept > PIECES_MAX {
                        return Err("this JFFS2 holds too many versions of one file".to_string());
                    }
                    pieces.push((version, bytes.to_vec(), offset));
                }
            }
            Ok(())
        })?;
        // Older pieces first, so a newer one overwrites.
        pieces.sort_by_key(|(version, _, _)| *version);
        for (_, bytes, offset) in pieces {
            let data = self.data_of(&bytes)?;
            let end = (offset + data.len()).min(size);
            out[offset..end].copy_from_slice(&data[..end - offset]);
        }
        Ok(out)
    }
}

pub(super) fn walk(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut span = Span::new(file, 0)?;
    let first = span.read(0, 4).map_err(|_| "this is not a JFFS2 image".to_string())?;
    let big = match (first[0], first[1]) {
        (0x85, 0x19) => false,
        (0x19, 0x85) => true,
        _ => {
            // The first erase block may be empty: look for a valid header from the start.
            let probe = span.read_some(0, 1 << 20)?;
            let found = probe.as_chunks::<4>().0.iter().find(|word| matches!((word[0], word[1]), (0x85, 0x19) | (0x19, 0x85)));
            match found.map(|word| word[0]) {
                Some(0x85) => false,
                Some(_) => true,
                None => return Err("this is not a JFFS2 image".to_string()),
            }
        }
    };
    let mut image = Jffs { span, big, table: crc_table() };
    // The newest directory entry for each (parent, name), and each inode's newest head.
    let mut entries: HashMap<(u32, Vec<u8>), DirEntry> = HashMap::new();
    let mut heads: HashMap<u32, (u32, u32, u32, u32)> = HashMap::new();
    let mut count = 0usize;
    image.nodes(&[DIRENT, INODE], |this, kind, bytes| {
        count += 1;
        if count > NODES_MAX || entries.len() + heads.len() > ENTRIES_MAX * 2 {
            return Err("this JFFS2 has too many nodes".to_string());
        }
        if kind == DIRENT {
            if bytes.len() < 40 {
                return Ok(());
            }
            let (parent, version, ino, time, name_len) = (this.num(bytes, 12, 4) as u32, this.num(bytes, 16, 4) as u32, this.num(bytes, 20, 4) as u32, this.num(bytes, 24, 4) as u32, usize::from(bytes[28]));
            if 40 + name_len > bytes.len() || u64::from(crc(&this.table, &bytes[..32])) != this.num(bytes, 32, 4) {
                return Ok(());
            }
            let name = bytes[40..40 + name_len].to_vec();
            let slot = entries.entry((parent, name)).or_insert((0, 0, 0, 0));
            if slot.0 <= version {
                *slot = (version, ino, bytes[29], time);
            }
        } else if bytes.len() >= 68 && u64::from(crc(&this.table, &bytes[..60])) == this.num(bytes, 64, 4) {
            let (ino, version, mode, size, mtime) = (this.num(bytes, 12, 4) as u32, this.num(bytes, 16, 4) as u32, this.num(bytes, 20, 4) as u32, this.num(bytes, 28, 4) as u32, this.num(bytes, 36, 4) as u32);
            let slot = heads.entry(ino).or_insert((0, 0, 0, 0));
            if slot.0 <= version {
                *slot = (version, mode, size, mtime);
            }
        }
        Ok(())
    })?;
    let mut children: HashMap<u32, Vec<(String, u32, u8, u32)>> = HashMap::new();
    for ((parent, name), (_, ino, kind, time)) in entries {
        if ino != 0 {
            children.entry(parent).or_default().push((String::from_utf8_lossy(&name).into_owned(), ino, kind, time));
        }
    }
    let mut nodes: Vec<Node> = Vec::new();
    let mut seen = HashSet::new();
    let mut pending = vec![(1u32, String::new(), 0usize)];
    while let Some((directory, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX || !seen.insert(directory) {
            continue;
        }
        for (name, ino, kind, time) in children.remove(&directory).unwrap_or_default() {
            let full = join(&path, &name);
            let head = heads.get(&ino).copied();
            let mode = head.map_or(0, |(_, mode, _, _)| mode & 0o170000);
            let modified = unix_time(i64::from(head.map_or(time, |(_, _, _, mtime)| mtime)));
            if kind == 4 || mode == 0o040000 {
                nodes.push(Node { path: full.clone(), size: 0, is_dir: true, modified, key: u64::from(ino), aux: 0 });
                pending.push((ino, full, depth + 1));
            } else if kind == 8 || kind == 10 || mode == 0o100000 || mode == 0o120000 {
                nodes.push(Node { path: full, size: head.map_or(0, |(_, _, size, _)| u64::from(size)), is_dir: false, modified, key: u64::from(ino), aux: 0 });
            }
            if nodes.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
        }
    }
    visit_nodes(&mut image, nodes, only, visit)
}

//! An Outlook data file (`.pst`, `.ost`) in the Unicode form (MS-PST) or the older
//! ANSI form (32-bit ids and offsets), read
//! for a listing: the folder tree and, for each message, the subject, the
//! sender, the date, the start of the body and the names of the attachments.
//!
//! Three layers are read. The NDB layer is a tree of 512-byte pages in two
//! B-trees: nodes (an id, its data block, its subnodes, its parent) and blocks
//! (where each is in the file). The LTP layer puts a heap in a node's data
//! (a `HN`), a B-tree in the heap (a `BTH`) and, over the two, a property
//! context (a `PC`): a message or folder's properties. The folders and the
//! messages in them come from the node tree alone (a message node's parent is
//! its folder), so no table context is read.
//!
//! The file is a stranger's: every offset is checked against the file's
//! length, every count has a limit, and nothing is allocated from a size the
//! file declares without comparing it with the limit.

use super::{html_text, MailAttachment, MailFolder, MailMessage};
use crate::common::archive_stream::unix_text;
use crate::common::zip_open::u64_at;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// MS-PST 5.1's substitution that "permute" encryption applies to data blocks (this is its decoding).
const PERMUTE: [u8; 256] = [
    0x47, 0xf1, 0xb4, 0xe6, 0x0b, 0x6a, 0x72, 0x48, 0x85, 0x4e, 0x9e, 0xeb, 0xe2, 0xf8, 0x94, 0x53,
    0xe0, 0xbb, 0xa0, 0x02, 0xe8, 0x5a, 0x09, 0xab, 0xdb, 0xe3, 0xba, 0xc6, 0x7c, 0xc3, 0x10, 0xdd,
    0x39, 0x05, 0x96, 0x30, 0xf5, 0x37, 0x60, 0x82, 0x8c, 0xc9, 0x13, 0x4a, 0x6b, 0x1d, 0xf3, 0xfb,
    0x8f, 0x26, 0x97, 0xca, 0x91, 0x17, 0x01, 0xc4, 0x32, 0x2d, 0x6e, 0x31, 0x95, 0xff, 0xd9, 0x23,
    0xd1, 0x00, 0x5e, 0x79, 0xdc, 0x44, 0x3b, 0x1a, 0x28, 0xc5, 0x61, 0x57, 0x20, 0x90, 0x3d, 0x83,
    0xb9, 0x43, 0xbe, 0x67, 0xd2, 0x46, 0x42, 0x76, 0xc0, 0x6d, 0x5b, 0x7e, 0xb2, 0x0f, 0x16, 0x29,
    0x3c, 0xa9, 0x03, 0x54, 0x0d, 0xda, 0x5d, 0xdf, 0xf6, 0xb7, 0xc7, 0x62, 0xcd, 0x8d, 0x06, 0xd3,
    0x69, 0x5c, 0x86, 0xd6, 0x14, 0xf7, 0xa5, 0x66, 0x75, 0xac, 0xb1, 0xe9, 0x45, 0x21, 0x70, 0x0c,
    0x87, 0x9f, 0x74, 0xa4, 0x22, 0x4c, 0x6f, 0xbf, 0x1f, 0x56, 0xaa, 0x2e, 0xb3, 0x78, 0x33, 0x50,
    0xb0, 0xa3, 0x92, 0xbc, 0xcf, 0x19, 0x1c, 0xa7, 0x63, 0xcb, 0x1e, 0x4d, 0x3e, 0x4b, 0x1b, 0x9b,
    0x4f, 0xe7, 0xf0, 0xee, 0xad, 0x3a, 0xb5, 0x59, 0x04, 0xea, 0x40, 0x55, 0x25, 0x51, 0xe5, 0x7a,
    0x89, 0x38, 0x68, 0x52, 0x7b, 0xfc, 0x27, 0xae, 0xd7, 0xbd, 0xfa, 0x07, 0xf4, 0xcc, 0x8e, 0x5f,
    0xef, 0x35, 0x9c, 0x84, 0x2b, 0x15, 0xd5, 0x77, 0x34, 0x49, 0xb6, 0x12, 0x0a, 0x7f, 0x71, 0x88,
    0xfd, 0x9d, 0x18, 0x41, 0x7d, 0x93, 0xd8, 0x58, 0x2c, 0xce, 0xfe, 0x24, 0xaf, 0xde, 0xb8, 0x36,
    0xc8, 0xa1, 0x80, 0xa6, 0x99, 0x98, 0xa8, 0x2f, 0x0e, 0x81, 0x65, 0x73, 0xe4, 0xc2, 0xa2, 0x8a,
    0xd4, 0xe1, 0x11, 0xd0, 0x08, 0x8b, 0x2a, 0xf2, 0xed, 0x9a, 0x64, 0x3f, 0xc1, 0x6c, 0xf9, 0xec,
];

/// The substitution `mpbbR` of MS-PST 5.1 (the encoding of "permute"); the cyclic cipher uses it too.
const CRYPT_R: [u8; 256] = [
    0x41, 0x36, 0x13, 0x62, 0xa8, 0x21, 0x6e, 0xbb, 0xf4, 0x16, 0xcc, 0x04, 0x7f, 0x64, 0xe8, 0x5d,
    0x1e, 0xf2, 0xcb, 0x2a, 0x74, 0xc5, 0x5e, 0x35, 0xd2, 0x95, 0x47, 0x9e, 0x96, 0x2d, 0x9a, 0x88,
    0x4c, 0x7d, 0x84, 0x3f, 0xdb, 0xac, 0x31, 0xb6, 0x48, 0x5f, 0xf6, 0xc4, 0xd8, 0x39, 0x8b, 0xe7,
    0x23, 0x3b, 0x38, 0x8e, 0xc8, 0xc1, 0xdf, 0x25, 0xb1, 0x20, 0xa5, 0x46, 0x60, 0x4e, 0x9c, 0xfb,
    0xaa, 0xd3, 0x56, 0x51, 0x45, 0x7c, 0x55, 0x00, 0x07, 0xc9, 0x2b, 0x9d, 0x85, 0x9b, 0x09, 0xa0,
    0x8f, 0xad, 0xb3, 0x0f, 0x63, 0xab, 0x89, 0x4b, 0xd7, 0xa7, 0x15, 0x5a, 0x71, 0x66, 0x42, 0xbf,
    0x26, 0x4a, 0x6b, 0x98, 0xfa, 0xea, 0x77, 0x53, 0xb2, 0x70, 0x05, 0x2c, 0xfd, 0x59, 0x3a, 0x86,
    0x7e, 0xce, 0x06, 0xeb, 0x82, 0x78, 0x57, 0xc7, 0x8d, 0x43, 0xaf, 0xb4, 0x1c, 0xd4, 0x5b, 0xcd,
    0xe2, 0xe9, 0x27, 0x4f, 0xc3, 0x08, 0x72, 0x80, 0xcf, 0xb0, 0xef, 0xf5, 0x28, 0x6d, 0xbe, 0x30,
    0x4d, 0x34, 0x92, 0xd5, 0x0e, 0x3c, 0x22, 0x32, 0xe5, 0xe4, 0xf9, 0x9f, 0xc2, 0xd1, 0x0a, 0x81,
    0x12, 0xe1, 0xee, 0x91, 0x83, 0x76, 0xe3, 0x97, 0xe6, 0x61, 0x8a, 0x17, 0x79, 0xa4, 0xb7, 0xdc,
    0x90, 0x7a, 0x5c, 0x8c, 0x02, 0xa6, 0xca, 0x69, 0xde, 0x50, 0x1a, 0x11, 0x93, 0xb9, 0x52, 0x87,
    0x58, 0xfc, 0xed, 0x1d, 0x37, 0x49, 0x1b, 0x6a, 0xe0, 0x29, 0x33, 0x99, 0xbd, 0x6c, 0xd9, 0x94,
    0xf3, 0x40, 0x54, 0x6f, 0xf0, 0xc6, 0x73, 0xb8, 0xd6, 0x3e, 0x65, 0x18, 0x44, 0x1f, 0xdd, 0x67,
    0x10, 0xf1, 0x0c, 0x19, 0xec, 0xae, 0x03, 0xa1, 0x14, 0x7b, 0xa9, 0x0b, 0xff, 0xf8, 0xa3, 0xc0,
    0xa2, 0x01, 0xf7, 0x2e, 0xbc, 0x24, 0x68, 0x75, 0x0d, 0xfe, 0xba, 0x2f, 0xb5, 0xd0, 0xda, 0x3d,
];

/// The substitution `mpbbS` of MS-PST 5.1, the middle step of the cyclic cipher.
const CRYPT_S: [u8; 256] = [
    0x14, 0x53, 0x0f, 0x56, 0xb3, 0xc8, 0x7a, 0x9c, 0xeb, 0x65, 0x48, 0x17, 0x16, 0x15, 0x9f, 0x02,
    0xcc, 0x54, 0x7c, 0x83, 0x00, 0x0d, 0x0c, 0x0b, 0xa2, 0x62, 0xa8, 0x76, 0xdb, 0xd9, 0xed, 0xc7,
    0xc5, 0xa4, 0xdc, 0xac, 0x85, 0x74, 0xd6, 0xd0, 0xa7, 0x9b, 0xae, 0x9a, 0x96, 0x71, 0x66, 0xc3,
    0x63, 0x99, 0xb8, 0xdd, 0x73, 0x92, 0x8e, 0x84, 0x7d, 0xa5, 0x5e, 0xd1, 0x5d, 0x93, 0xb1, 0x57,
    0x51, 0x50, 0x80, 0x89, 0x52, 0x94, 0x4f, 0x4e, 0x0a, 0x6b, 0xbc, 0x8d, 0x7f, 0x6e, 0x47, 0x46,
    0x41, 0x40, 0x44, 0x01, 0x11, 0xcb, 0x03, 0x3f, 0xf7, 0xf4, 0xe1, 0xa9, 0x8f, 0x3c, 0x3a, 0xf9,
    0xfb, 0xf0, 0x19, 0x30, 0x82, 0x09, 0x2e, 0xc9, 0x9d, 0xa0, 0x86, 0x49, 0xee, 0x6f, 0x4d, 0x6d,
    0xc4, 0x2d, 0x81, 0x34, 0x25, 0x87, 0x1b, 0x88, 0xaa, 0xfc, 0x06, 0xa1, 0x12, 0x38, 0xfd, 0x4c,
    0x42, 0x72, 0x64, 0x13, 0x37, 0x24, 0x6a, 0x75, 0x77, 0x43, 0xff, 0xe6, 0xb4, 0x4b, 0x36, 0x5c,
    0xe4, 0xd8, 0x35, 0x3d, 0x45, 0xb9, 0x2c, 0xec, 0xb7, 0x31, 0x2b, 0x29, 0x07, 0x68, 0xa3, 0x0e,
    0x69, 0x7b, 0x18, 0x9e, 0x21, 0x39, 0xbe, 0x28, 0x1a, 0x5b, 0x78, 0xf5, 0x23, 0xca, 0x2a, 0xb0,
    0xaf, 0x3e, 0xfe, 0x04, 0x8c, 0xe7, 0xe5, 0x98, 0x32, 0x95, 0xd3, 0xf6, 0x4a, 0xe8, 0xa6, 0xea,
    0xe9, 0xf3, 0xd5, 0x2f, 0x70, 0x20, 0xf2, 0x1f, 0x05, 0x67, 0xad, 0x55, 0x10, 0xce, 0xcd, 0xe3,
    0x27, 0x3b, 0xda, 0xba, 0xd7, 0xc2, 0x26, 0xd4, 0x91, 0x1d, 0xd2, 0x1c, 0x22, 0x33, 0xf8, 0xfa,
    0xf1, 0x5a, 0xef, 0xcf, 0x90, 0xb6, 0x8b, 0xb5, 0xbd, 0xc0, 0xbf, 0x08, 0x97, 0x1e, 0x6c, 0xe2,
    0x61, 0xe0, 0xc6, 0xc1, 0x59, 0xab, 0xbb, 0x58, 0xde, 0x5f, 0xdf, 0x60, 0x79, 0x7e, 0xb2, 0x8a,
];

const PAGE: u64 = 512;
const NODES_MAX: usize = 3_000_000;
const BLOCKS_MAX: usize = 6_000_000;
const PAGES_MAX: usize = 2_000_000;
const DEPTH_MAX: u8 = 8;
/// The most data blocks one node may have, and bytes of one value read whole.
const NODE_BLOCKS_MAX: usize = 8192;
const VALUE_MAX: usize = 32 * 1024 * 1024;
const BTH_MAX: usize = 300_000;
const ROOT_FOLDER: u32 = 0x122;

const NID_FOLDER: u32 = 0x02;
const NID_MESSAGE: u32 = 0x04;
const NID_ATTACHMENT: u32 = 0x05;

struct Node {
    data: u64,
    sub: u64,
    parent: u32,
}

/// How the data blocks of a file are scrambled (MS-PST 2.2.2.6): not at all, by the substitution
/// "permute" or by the "cyclic" cipher keyed with each block's id.
#[derive(Clone, Copy, PartialEq)]
enum Crypt {
    None,
    Permute,
    Cyclic,
}

struct Pst<'a> {
    file: &'a mut File,
    length: u64,
    /// The ANSI form: ids and offsets are 32 bits, and the pages, blocks and trailers are laid out for that.
    ansi: bool,
    crypt: Crypt,
    nodes: HashMap<u32, Node>,
    blocks: HashMap<u64, (u64, u16)>,
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}


/// MS-PST 5.2's cyclic cipher (the same steps encode and decode). The key is the low 32 bits of the block's id.
fn cyclic(data: &mut [u8], key: u32) {
    let mut word = (key ^ (key >> 16)) as u16;
    for byte in data {
        let low = word as u8;
        let high = (word >> 8) as u8;
        let mut value = byte.wrapping_add(low);
        value = CRYPT_R[usize::from(value)];
        value = value.wrapping_add(high);
        value = CRYPT_S[usize::from(value)];
        value = value.wrapping_sub(high);
        value = PERMUTE[usize::from(value)];
        *byte = value.wrapping_sub(low);
        word = word.wrapping_add(1);
    }
}

impl<'a> Pst<'a> {
    fn open(file: &'a mut File) -> Result<Self, String> {
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        let mut head = [0u8; 600];
        file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        file.read_exact(&mut head).map_err(|_| "this file is too short to be an Outlook data file".to_string())?;
        if &head[..4] != b"!BDN" {
            return Err("not an Outlook data file".to_string());
        }
        let version = u16_at(&head, 10);
        let unsupported = crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD;
        let ansi = match version {
            14 | 15 => true,
            23 => false,
            36 => return Err(format!("{unsupported}: this is the 4 KiB-page form of an Outlook data file")),
            _ => return Err(format!("{unsupported}: this Outlook data file is of a version that is not read")),
        };
        let crypt = match head[if ansi { 461 } else { 513 }] {
            0 => Crypt::None,
            1 => Crypt::Permute,
            2 => Crypt::Cyclic,
            _ => return Err(format!("{unsupported}: this Outlook data file is encrypted with a key")),
        };
        let (nbt, bbt) = if ansi { (u64::from(u32_at(&head, 188)), u64::from(u32_at(&head, 196))) } else { (u64_at(&head, 224), u64_at(&head, 240)) };
        let mut pst = Pst { file, length, ansi, crypt, nodes: HashMap::new(), blocks: HashMap::new() };
        pst.read_blocks(bbt, 0, &mut 0)?;
        pst.read_nodes(nbt, 0, &mut 0)?;
        Ok(pst)
    }

    /// A page of a B-tree: its entries, their size and the level. `kind` is the page type it must be.
    fn page(&mut self, at: u64, kind: u8) -> Result<(Vec<u8>, usize, u8, usize), String> {
        if at == 0 || at + PAGE > self.length {
            return Err("a page of this Outlook data file is past its end".to_string());
        }
        self.file.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
        let mut page = vec![0u8; PAGE as usize];
        self.file.read_exact(&mut page).map_err(|e| e.to_string())?;
        // The entries come first; after them the count, the size of an entry and the level, then the trailer (type twice).
        let (room, kind_at) = if self.ansi { (496, 500) } else { (488, 496) };
        if page[kind_at] != kind || page[kind_at + 1] != kind {
            return Err("a page of this Outlook data file is not the kind expected".to_string());
        }
        let (count, size, level) = (usize::from(page[room]), usize::from(page[room + 2]), page[room + 3]);
        // The smallest entry of any of the three kinds of page of this form.
        let least = if self.ansi { 12 } else { 24 };
        if count * size > room || size < least {
            return Err("a page of this Outlook data file is not readable".to_string());
        }
        Ok((page, count, level, size))
    }

    /// A 32- or 64-bit field, as the form of the file has it.
    fn word(&self, bytes: &[u8], at: usize) -> u64 {
        if self.ansi { u64::from(u32_at(bytes, at)) } else { u64_at(bytes, at) }
    }

    /// The width of an id or an offset in this form.
    fn wide(&self) -> usize {
        if self.ansi { 4 } else { 8 }
    }

    fn read_blocks(&mut self, at: u64, depth: u8, pages: &mut usize) -> Result<(), String> {
        *pages += 1;
        if depth > DEPTH_MAX || *pages > PAGES_MAX {
            return Err("the block tree of this Outlook data file is too deep or too large".to_string());
        }
        let (page, count, level, size) = self.page(at, 0x80)?;
        for index in 0..count {
            let entry = &page[index * size..];
            let wide = self.wide();
            if level > 0 {
                // A branch: a key, then the id and offset of the page below.
                let below = self.word(entry, 2 * wide);
                self.read_blocks(below, depth + 1, pages)?;
            } else {
                if self.blocks.len() > BLOCKS_MAX {
                    return Err("this Outlook data file has too many blocks".to_string());
                }
                // A leaf: the block's id, its offset and its size.
                self.blocks.insert(self.word(entry, 0) & !1, (self.word(entry, wide), u16_at(entry, 2 * wide)));
            }
        }
        Ok(())
    }

    fn read_nodes(&mut self, at: u64, depth: u8, pages: &mut usize) -> Result<(), String> {
        *pages += 1;
        if depth > DEPTH_MAX || *pages > PAGES_MAX {
            return Err("the node tree of this Outlook data file is too deep or too large".to_string());
        }
        let (page, count, level, size) = self.page(at, 0x81)?;
        for index in 0..count {
            let entry = &page[index * size..];
            let wide = self.wide();
            if level > 0 {
                let below = self.word(entry, 2 * wide);
                self.read_nodes(below, depth + 1, pages)?;
            } else {
                // A leaf: the node id, the blocks of its data and of its subnodes, its parent.
                if size < 4 * wide || self.nodes.len() > NODES_MAX {
                    return Err("this Outlook data file has too many nodes".to_string());
                }
                self.nodes.insert(self.word(entry, 0) as u32, Node { data: self.word(entry, wide), sub: self.word(entry, 2 * wide), parent: u32_at(entry, 3 * wide) });
            }
        }
        Ok(())
    }

    /// One block's bytes; the data blocks of a file that scrambles them are decoded.
    fn block(&mut self, bid: u64) -> Result<Vec<u8>, String> {
        let &(at, size) = self.blocks.get(&(bid & !1)).ok_or("a block of this Outlook data file is not in its block tree")?;
        // A block ends in a trailer: 16 bytes, or 12 in the older form.
        let trailer: usize = if self.ansi { 12 } else { 16 };
        if at + u64::from(size) + trailer as u64 > self.length || usize::from(size) + trailer > 8192 {
            return Err("a block of this Outlook data file is past its end".to_string());
        }
        self.file.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
        let mut data = vec![0u8; usize::from(size)];
        self.file.read_exact(&mut data).map_err(|e| e.to_string())?;
        if bid & 2 == 0 {
            match self.crypt {
                Crypt::None => {}
                Crypt::Permute => {
                    for byte in &mut data {
                        *byte = PERMUTE[usize::from(*byte)];
                    }
                }
                Crypt::Cyclic => cyclic(&mut data, (bid & !1) as u32),
            }
        }
        Ok(data)
    }

    /// The data blocks of a node, in order: an internal block (`XBLOCK`, `XXBLOCK`) names its children.
    fn data_blocks(&mut self, bid: u64, depth: u8, out: &mut Vec<Vec<u8>>) -> Result<(), String> {
        if bid == 0 {
            return Ok(());
        }
        if bid & 2 == 0 {
            if out.len() >= NODE_BLOCKS_MAX {
                return Err("a node of this Outlook data file has too many blocks".to_string());
            }
            out.push(self.block(bid)?);
            return Ok(());
        }
        let block = self.block(bid)?;
        if depth > 2 || block.len() < 8 || block[0] != 1 {
            return Err("a data tree of this Outlook data file is not readable".to_string());
        }
        let (count, wide) = (usize::from(u16_at(&block, 2)), self.wide());
        if 8 + count * wide > block.len() {
            return Err("a data tree of this Outlook data file is not readable".to_string());
        }
        for index in 0..count {
            let child = self.word(&block, 8 + index * wide);
            self.data_blocks(child, depth + 1, out)?;
        }
        Ok(())
    }

    /// The subnodes of a node: id → (data block, subnode block).
    fn subnodes(&mut self, bid: u64, depth: u8, out: &mut HashMap<u32, (u64, u64)>) -> Result<(), String> {
        if bid == 0 {
            return Ok(());
        }
        let block = self.block(bid)?;
        if depth > 3 || block.len() < 8 || block[0] != 2 {
            return Err("a subnode tree of this Outlook data file is not readable".to_string());
        }
        let (level, count, wide) = (block[1], usize::from(u16_at(&block, 2)), self.wide());
        // Entries follow a header (8 bytes with the padding of the 64-bit form, 4 in the older form); a leaf's has
        // a node id, a data block and a subnode block, a branch's a node id and the block below.
        let head = if self.ansi { 4 } else { 8 };
        let entry = if level == 0 { 3 * wide } else { 2 * wide };
        if head + count * entry > block.len() {
            return Err("a subnode tree of this Outlook data file is not readable".to_string());
        }
        for index in 0..count {
            let at = head + index * entry;
            if level == 0 {
                out.insert(self.word(&block, at) as u32, (self.word(&block, at + wide), self.word(&block, at + 2 * wide)));
            } else {
                let below = self.word(&block, at + wide);
                self.subnodes(below, depth + 1, out)?;
            }
        }
        Ok(())
    }
}

/// A node's heap: its data blocks, each a page of the heap.
struct Heap {
    blocks: Vec<Vec<u8>>,
}

impl Heap {
    /// The bytes of the allocation `hid` names.
    fn alloc(&self, hid: u32) -> Option<&[u8]> {
        if hid & 0x1f != 0 {
            return None;
        }
        let (index, block) = (((hid >> 5) & 0x7ff) as usize, (hid >> 16) as usize);
        let page = self.blocks.get(block)?;
        let map = usize::from(u16_at(page.get(..2).map(|_| page.as_slice())?, 0));
        let count = usize::from(page.get(map..map + 4).map(|head| u16_at(head, 0))?);
        if index == 0 || index > count {
            return None;
        }
        let at = |slot: usize| page.get(map + 4 + slot * 2..map + 6 + slot * 2).map(|pair| usize::from(u16_at(pair, 0)));
        let (start, end) = (at(index - 1)?, at(index)?);
        page.get(start..end)
    }

    /// The entries of the B-tree whose header is the heap's user root.
    fn tree(&self) -> Option<Vec<(Vec<u8>, Vec<u8>)>> {
        let first = self.blocks.first()?;
        if first.len() < 12 || first[2] != 0xec {
            return None;
        }
        let header = self.alloc(u32_at(first, 4))?;
        if header.len() < 8 || header[0] != 0xb5 {
            return None;
        }
        let (key, entry, levels, root) = (usize::from(header[1]), usize::from(header[2]), header[3], u32_at(header, 4));
        let mut out = Vec::new();
        self.walk(root, levels, key, entry, &mut out)?;
        Some(out)
    }

    fn walk(&self, hid: u32, level: u8, key: usize, entry: usize, out: &mut Vec<(Vec<u8>, Vec<u8>)>) -> Option<()> {
        if hid == 0 {
            return Some(());
        }
        let records = self.alloc(hid)?;
        if level > 0 {
            for record in records.chunks_exact(key + 4) {
                self.walk(u32_at(record, key), level - 1, key, entry, out)?;
            }
        } else {
            for record in records.chunks_exact(key + entry) {
                if out.len() >= BTH_MAX {
                    return None;
                }
                out.push((record[..key].to_vec(), record[key..].to_vec()));
            }
        }
        Some(())
    }
}

/// A property context's values, by property id: the type and the value or the reference to it.
struct Properties {
    heap: Heap,
    subnodes: HashMap<u32, (u64, u64)>,
    values: HashMap<u16, (u16, u32)>,
}

impl Properties {
    /// The bytes of a property (a variable-size one is in the heap or a subnode).
    fn bytes(&self, pst: &mut Pst, id: u16) -> Option<(u16, Vec<u8>)> {
        let &(kind, value) = self.values.get(&id)?;
        match kind {
            0x0002 | 0x000b => return Some((kind, value.to_le_bytes()[..2].to_vec())),
            0x0003 => return Some((kind, value.to_le_bytes().to_vec())),
            _ => {}
        }
        if value & 0x1f == 0 {
            return self.heap.alloc(value).map(|bytes| (kind, bytes.to_vec()));
        }
        // A subnode holds it.
        let &(data, _) = self.subnodes.get(&value)?;
        let mut blocks = Vec::new();
        pst.data_blocks(data, 0, &mut blocks).ok()?;
        let mut all = Vec::new();
        for block in blocks {
            if all.len() + block.len() > VALUE_MAX {
                return None;
            }
            all.extend(block);
        }
        Some((kind, all))
    }

    fn text(&self, pst: &mut Pst, id: u16) -> Option<String> {
        let (kind, bytes) = self.bytes(pst, id)?;
        let text = match kind {
            0x001f => {
                let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
                String::from_utf16_lossy(&units)
            }
            _ => match String::from_utf8(bytes) {
                Ok(text) => text,
                Err(error) => encoding_rs::WINDOWS_1252.decode_without_bom_handling(error.as_bytes()).0.into_owned(),
            },
        };
        // Some writers end a string with a NUL.
        Some(text.trim_end_matches('\0').to_string())
    }

    fn number(&self, pst: &mut Pst, id: u16) -> Option<u64> {
        let (kind, bytes) = self.bytes(pst, id)?;
        match kind {
            0x0003 if bytes.len() >= 4 => Some(u64::from(u32_at(&bytes, 0))),
            0x0014 if bytes.len() >= 8 => Some(u64_at(&bytes, 0)),
            _ => None,
        }
    }

    fn time(&self, pst: &mut Pst, id: u16) -> Option<String> {
        let (kind, bytes) = self.bytes(pst, id)?;
        if kind != 0x0040 || bytes.len() < 8 {
            return None;
        }
        let seconds = (u64_at(&bytes, 0) / 10_000_000) as i64 - 11_644_473_600;
        unix_text(seconds)
    }
}

impl Pst<'_> {
    /// The property context of node `nid` (or of a subnode, given its data and subnode blocks).
    fn properties(&mut self, data: u64, sub: u64) -> Result<Properties, String> {
        let mut blocks = Vec::new();
        self.data_blocks(data, 0, &mut blocks)?;
        let heap = Heap { blocks };
        let tree = heap.tree().ok_or("a property context of this Outlook data file is not readable")?;
        let mut subnodes = HashMap::new();
        self.subnodes(sub, 0, &mut subnodes)?;
        let values = tree
            .into_iter()
            .filter(|(key, entry)| key.len() == 2 && entry.len() == 6)
            .map(|(key, entry)| (u16_at(&key, 0), (u16_at(&entry, 0), u32_at(&entry, 2))))
            .collect();
        Ok(Properties { heap, subnodes, values })
    }

    fn node_properties(&mut self, nid: u32) -> Result<Properties, String> {
        let node = self.nodes.get(&nid).ok_or("a node of this Outlook data file is missing")?;
        let (data, sub) = (node.data, node.sub);
        self.properties(data, sub)
    }
}

/// A subject as Outlook stores it: it may start with two control characters (a prefix length and the prefix).
fn clean_subject(subject: String) -> String {
    let trimmed = subject.strip_prefix('\u{1}').map(|rest| rest.chars().skip(1).collect::<String>());
    trimmed.unwrap_or(subject)
}

fn preview(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

/// Read the folder tree and messages of the data file `file`.
pub(super) fn read(file: &mut File, message_limit: usize, preview_chars: usize) -> Result<super::MailArchive, String> {
    let mut pst = Pst::open(file)?;
    let mut folder_ids: Vec<u32> = pst.nodes.iter().filter(|(nid, _)| **nid & 0x1f == NID_FOLDER).map(|(nid, _)| *nid).collect();
    folder_ids.sort_unstable();
    let known: std::collections::HashSet<u32> = folder_ids.iter().copied().collect();
    let mut folders = Vec::new();
    let mut counts: HashMap<u32, u32> = HashMap::new();
    let mut message_ids: Vec<(u32, u32)> = Vec::new();
    for (nid, node) in &pst.nodes {
        if nid & 0x1f == NID_MESSAGE && known.contains(&node.parent) {
            message_ids.push((*nid, node.parent));
            *counts.entry(node.parent).or_default() += 1;
        }
    }
    message_ids.sort_unstable();
    for nid in folder_ids {
        let parent = pst.nodes[&nid].parent;
        let name = pst.node_properties(nid).ok().and_then(|props| props.text(&mut pst, 0x3001)).filter(|name| !name.is_empty());
        let name = name.unwrap_or_else(|| if nid == ROOT_FOLDER { "Top of Personal Folders".to_string() } else { format!("Folder {nid:#x}") });
        folders.push(MailFolder { id: nid, parent: (nid != ROOT_FOLDER && known.contains(&parent) && parent != nid).then_some(parent), name, messages: counts.get(&nid).copied().unwrap_or(0) });
    }
    let total = message_ids.len();
    let mut messages = Vec::new();
    for (nid, folder) in message_ids.into_iter().take(message_limit) {
        let Ok(props) = pst.node_properties(nid) else { continue };
        let subject = props.text(&mut pst, 0x0037).map(clean_subject).unwrap_or_default();
        let from = props.text(&mut pst, 0x0c1a).or_else(|| props.text(&mut pst, 0x0042)).unwrap_or_default();
        let date = props.time(&mut pst, 0x0e06).or_else(|| props.time(&mut pst, 0x0039));
        let body = match props.text(&mut pst, 0x1000) {
            Some(text) if !text.trim().is_empty() => text,
            _ => props.text(&mut pst, 0x1013).map(|html| html_text(&html)).unwrap_or_default(),
        };
        let mut attachments = Vec::new();
        let mut ids: Vec<(u32, (u64, u64))> = props.subnodes.iter().filter(|(id, _)| **id & 0x1f == NID_ATTACHMENT).map(|(id, entry)| (*id, *entry)).collect();
        ids.sort_unstable();
        for (_, (data, sub)) in ids.into_iter().take(200) {
            let Ok(attachment) = pst.properties(data, sub) else { continue };
            let name = attachment.text(&mut pst, 0x3707).or_else(|| attachment.text(&mut pst, 0x3704)).or_else(|| attachment.text(&mut pst, 0x3001)).unwrap_or_default();
            attachments.push(MailAttachment { name, size: attachment.number(&mut pst, 0x0e20) });
        }
        messages.push(MailMessage { folder, subject, from, to: String::new(), date, preview: preview(body.trim(), preview_chars), attachments });
    }
    Ok(super::MailArchive { kind: "pst".to_string(), folders, total_messages: total as u64, messages, truncated: total > message_limit })
}

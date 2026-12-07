//! A DMG (UDIF) as a disk: the `koly` trailer names an XML property list, whose
//! `blkx` entries hold, for each partition, a table of chunks (a stretch of
//! sectors, and where and how it is stored: raw, zero, ADC, zlib, bzip2,
//! LZFSE, or xz/LZMA). A read decodes the chunks it touches, and keeps a few;
//! what the decoders produce is a budget, so a small file that stands for a
//! great deal ends the read (and says it was cut) instead of filling memory.

use super::{be32, be64, seek_target};
use crate::common::archive_stream::Cut;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};

const SECTOR: u64 = 512;
/// The most one chunk may decode to.
const CHUNK_MAX: u64 = 64 * 1024 * 1024;
/// The most chunks, and the most of the property list, read.
const CHUNKS_MAX: usize = 1_500_000;
const PLIST_MAX: u64 = 64 * 1024 * 1024;
/// How many decoded chunks are kept (a catalog is read back and forth).
const KEPT: usize = 4;
const DICTIONARY_MAX_KIB: u32 = 256 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Zero,
    Raw,
    Adc,
    Zlib,
    Bzip2,
    Lzfse,
    Lzma,
}

#[derive(Clone, Copy, Debug)]
struct Chunk {
    /// Where it begins in the disk, and how long it is there.
    at: u64,
    len: u64,
    kind: Kind,
    /// Where and how long it is in the file.
    from: u64,
    size: u64,
}

pub(super) struct Dmg<'a> {
    file: &'a mut File,
    chunks: Vec<Chunk>,
    length: u64,
    at: u64,
    kept: Vec<(usize, Vec<u8>)>,
    budget: u64,
    cut: Cut,
}

/// Text of a plist `<key>` whose next sibling element is the value.
fn dict_value<'a, 'i>(dict: roxmltree::Node<'a, 'i>, key: &str) -> Option<roxmltree::Node<'a, 'i>> {
    let mut children = dict.children().filter(roxmltree::Node::is_element);
    while let Some(node) = children.next() {
        if node.has_tag_name("key") && node.text() == Some(key) {
            return children.next();
        }
    }
    None
}

impl<'a> Dmg<'a> {
    pub(super) fn open(file: &'a mut File, budget: u64, cut: &Cut) -> Result<Self, String> {
        let io = |error: std::io::Error| error.to_string();
        let total = file.seek(SeekFrom::End(0)).map_err(io)?;
        let mut head = [0u8; 8];
        file.seek(SeekFrom::Start(0)).map_err(io)?;
        if file.read_exact(&mut head).is_ok() && (&head == b"encrcdsa" || &head == b"cdsaencr") {
            return Err("this disk image is encrypted".to_string());
        }
        if total < SECTOR {
            return Err("this is not a DMG".to_string());
        }
        let mut koly = [0u8; 512];
        file.seek(SeekFrom::Start(total - SECTOR)).map_err(io)?;
        file.read_exact(&mut koly).map_err(io)?;
        if &koly[..4] != b"koly" {
            return Err("this is not a DMG (no koly trailer)".to_string());
        }
        let (data_fork, xml_at, xml_len) = (be64(&koly, 24), be64(&koly, 216), be64(&koly, 224));
        if xml_len == 0 || xml_len > PLIST_MAX || xml_at.checked_add(xml_len).is_none_or(|end| end > total) {
            return Err("the property list of this DMG is not readable".to_string());
        }
        let mut xml = vec![0u8; xml_len as usize];
        file.seek(SeekFrom::Start(xml_at)).map_err(io)?;
        file.read_exact(&mut xml).map_err(io)?;
        let text = String::from_utf8(xml).map_err(|_| "the property list of this DMG is not text".to_string())?;
        let options = roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() };
        let document = roxmltree::Document::parse_with_options(&text, options).map_err(|error| format!("the property list of this DMG is not readable: {error}"))?;
        let root = document.descendants().find(|node| node.has_tag_name("dict")).ok_or("the property list of this DMG is empty")?;
        let fork = dict_value(root, "resource-fork").ok_or("this DMG lists no partitions")?;
        let blkx = dict_value(fork, "blkx").ok_or("this DMG lists no partitions")?;
        let mut chunks: Vec<Chunk> = Vec::new();
        for entry in blkx.children().filter(|node| node.has_tag_name("dict")) {
            let Some(data) = dict_value(entry, "Data").and_then(|node| node.text()) else { continue };
            let cleaned: String = data.chars().filter(|character| !character.is_whitespace()).collect();
            let table = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, cleaned).map_err(|_| "a partition table of this DMG is not readable".to_string())?;
            if table.len() < 204 || &table[..4] != b"mish" {
                return Err("a partition table of this DMG is not readable".to_string());
            }
            let (first, data_start) = (be64(&table, 8), be64(&table, 24));
            let count = be32(&table, 200) as usize;
            if table.len() < 204 + count * 40 || chunks.len() + count > CHUNKS_MAX {
                return Err("a partition table of this DMG is too large".to_string());
            }
            for index in 0..count {
                let record = &table[204 + index * 40..244 + index * 40];
                let kind = match be32(record, 0) {
                    0 | 2 => Kind::Zero,
                    1 => Kind::Raw,
                    0x8000_0004 => Kind::Adc,
                    0x8000_0005 => Kind::Zlib,
                    0x8000_0006 => Kind::Bzip2,
                    0x8000_0007 => Kind::Lzfse,
                    0x8000_0008 => Kind::Lzma,
                    // A comment, the end, and what is not known.
                    _ => continue,
                };
                let (sector, sectors) = (be64(record, 8), be64(record, 16));
                let (offset, size) = (be64(record, 24), be64(record, 32));
                let (Some(at), Some(len)) = (first.checked_add(sector).and_then(|sector| sector.checked_mul(SECTOR)), sectors.checked_mul(SECTOR)) else { continue };
                if len == 0 || len > CHUNK_MAX {
                    if len == 0 {
                        continue;
                    }
                    return Err("a chunk of this DMG is too large".to_string());
                }
                let from = data_fork.checked_add(data_start).and_then(|base| base.checked_add(offset)).ok_or("a chunk of this DMG lies outside it")?;
                if kind != Kind::Zero && from.checked_add(size).is_none_or(|end| end > total) {
                    return Err("a chunk of this DMG lies outside it".to_string());
                }
                chunks.push(Chunk { at, len, kind, from, size });
            }
        }
        if chunks.is_empty() {
            return Err("this DMG holds no data".to_string());
        }
        chunks.sort_by_key(|chunk| chunk.at);
        let length = chunks.iter().map(|chunk| chunk.at + chunk.len).max().unwrap_or(0);
        Ok(Self { file, chunks, length, at: 0, kept: Vec::new(), budget, cut: cut.clone() })
    }

    fn decode(&mut self, chunk: Chunk) -> std::io::Result<Vec<u8>> {
        let other = |text: &str| std::io::Error::other(text.to_string());
        if self.budget < chunk.len {
            self.cut.0.set(true);
            return Err(other("the disk image decodes to more than is read"));
        }
        self.budget -= chunk.len;
        let mut packed = vec![0u8; chunk.size as usize];
        self.file.seek(SeekFrom::Start(chunk.from))?;
        self.file.read_exact(&mut packed)?;
        let expect = chunk.len as usize;
        let mut out = Vec::new();
        match chunk.kind {
            Kind::Zero => out.resize(expect, 0),
            Kind::Raw => out = packed,
            Kind::Zlib => {
                flate2::read::ZlibDecoder::new(&packed[..]).take(chunk.len + 1).read_to_end(&mut out)?;
            }
            Kind::Bzip2 => {
                bzip2::read::BzDecoder::new(&packed[..]).take(chunk.len + 1).read_to_end(&mut out)?;
            }
            Kind::Lzma => {
                lzma_rust2_xz::XzReader::new_mem_limit(&packed[..], true, DICTIONARY_MAX_KIB).take(chunk.len + 1).read_to_end(&mut out)?;
            }
            Kind::Adc => out = adc(&packed, expect).map_err(|text| other(&text))?,
            Kind::Lzfse => {
                let mut sink = Capped { bytes: &mut out, left: expect };
                lzfse_rust::LzfseRingDecoder::default().decode(&mut &packed[..], &mut sink).map_err(|error| std::io::Error::other(error.to_string()))?;
            }
        }
        if out.len() > expect {
            return Err(other("a chunk of this DMG decodes to more than it says"));
        }
        // A chunk that decodes short leaves the rest of its sectors as they were: zero.
        out.resize(expect, 0);
        Ok(out)
    }
}

/// A `Write` into a vector that refuses more than `left` more bytes.
struct Capped<'a> {
    bytes: &'a mut Vec<u8>,
    left: usize,
}

impl Write for Capped<'_> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.len() > self.left {
            return Err(std::io::Error::other("a chunk of this DMG decodes to more than it says"));
        }
        self.left -= buf.len();
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Apple Data Compression: literal runs and copies from earlier output.
fn adc(packed: &[u8], expect: usize) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::with_capacity(expect);
    let mut at = 0usize;
    let bad = || "an ADC chunk of this DMG is not readable".to_string();
    while at < packed.len() && out.len() < expect {
        let control = packed[at];
        at += 1;
        if control & 0x80 != 0 {
            let count = usize::from(control & 0x7f) + 1;
            let bytes = packed.get(at..at + count).ok_or_else(bad)?;
            out.extend_from_slice(&bytes[..count.min(expect - out.len())]);
            at += count;
            continue;
        }
        let (count, offset) = if control & 0x40 != 0 {
            let pair = packed.get(at..at + 2).ok_or_else(bad)?;
            at += 2;
            (usize::from(control & 0x3f) + 4, (usize::from(pair[0]) << 8 | usize::from(pair[1])) + 1)
        } else {
            let byte = *packed.get(at).ok_or_else(bad)?;
            at += 1;
            (usize::from((control >> 2) & 0x0f) + 3, (usize::from(control & 3) << 8 | usize::from(byte)) + 1)
        };
        if offset > out.len() {
            return Err(bad());
        }
        for _ in 0..count.min(expect - out.len()) {
            let byte = out[out.len() - offset];
            out.push(byte);
        }
    }
    Ok(out)
}

impl Read for Dmg<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.length || buf.is_empty() {
            return Ok(0);
        }
        // The chunk that holds `at`, or the gap before the next one.
        let next = self.chunks.partition_point(|chunk| chunk.at + chunk.len <= self.at);
        let wanted = (self.length - self.at).min(buf.len() as u64);
        let Some(chunk) = self.chunks.get(next).copied().filter(|chunk| chunk.at <= self.at) else {
            let gap = self.chunks.get(next).map_or(wanted, |chunk| chunk.at - self.at).min(wanted) as usize;
            buf[..gap].fill(0);
            self.at += gap as u64;
            return Ok(gap);
        };
        let inside = self.at - chunk.at;
        let count = (chunk.len - inside).min(wanted) as usize;
        match chunk.kind {
            Kind::Zero => buf[..count].fill(0),
            Kind::Raw if chunk.size >= chunk.len => {
                self.file.seek(SeekFrom::Start(chunk.from + inside))?;
                self.file.read_exact(&mut buf[..count])?;
            }
            _ => {
                let slot = match self.kept.iter().position(|(index, _)| *index == next) {
                    Some(slot) => slot,
                    None => {
                        let bytes = self.decode(chunk)?;
                        if self.kept.len() >= KEPT {
                            self.kept.remove(0);
                        }
                        self.kept.push((next, bytes));
                        self.kept.len() - 1
                    }
                };
                buf[..count].copy_from_slice(&self.kept[slot].1[inside as usize..inside as usize + count]);
            }
        }
        self.at += count as u64;
        Ok(count)
    }
}

impl Seek for Dmg<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        self.at = seek_target(self.at, self.length, to)?;
        Ok(self.at)
    }
}

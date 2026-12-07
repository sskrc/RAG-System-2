//! MAME's CHD (`.chd`), version 5: a hunk map (Huffman-coded, run-length
//! coded) and compressed hunks (zlib, lzma, zstd, and the CD forms `cdzl`,
//! `cdlz`, `cdzs`, which carry a sector's data and its subcode apart). A CD
//! CHD shows the ISO 9660 filesystem of its first data track through the
//! optical disc reader; anything else (a hard disk, an audio CD, a version or
//! a codec that is not read) is listed as one text file of what the header
//! and metadata say. FLAC (`cdfl`, audio), Huffman and parent-linked hunks are not decoded.

use super::{be, visit_nodes, Image, Node};
use super::super::Visit;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const FRAME: u64 = 2448;
const HUNKS_MAX: u64 = 3_000_000;
const HUNK_BYTES_MAX: u64 = 16 * 1024 * 1024;
const MAP_MAX: u64 = 64 * 1024 * 1024;
const METADATA_MAX: usize = 1000;

#[derive(Clone, Copy, Default)]
struct Hunk {
    comp: u8,
    length: u32,
    offset: u64,
}

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn read(&mut self, count: u32) -> Result<u32, String> {
        let mut value = 0u32;
        for _ in 0..count {
            let byte = *self.data.get(self.at / 8).ok_or("this CHD's hunk map ends early")?;
            value = value << 1 | u32::from(byte >> (7 - self.at % 8) & 1);
            self.at += 1;
        }
        Ok(value)
    }
}

/// The 16-symbol Huffman code the hunk map's types are written in.
struct Huffman {
    codes: Vec<(u32, u32, u32)>,
}

impl Huffman {
    fn read(bits: &mut Bits<'_>) -> Result<Self, String> {
        let (count, max_bits, number_bits) = (16usize, 8u32, 4u32);
        let mut lengths = vec![0u32; count];
        let mut node = 0;
        while node < count {
            let value = bits.read(number_bits)?;
            if value != 1 {
                lengths[node] = value;
                node += 1;
            } else {
                let value = bits.read(number_bits)?;
                if value == 1 {
                    lengths[node] = 1;
                    node += 1;
                } else {
                    let repeat = bits.read(number_bits)? as usize + 3;
                    for _ in 0..repeat {
                        if node >= count {
                            return Err("this CHD's Huffman table is not valid".to_string());
                        }
                        lengths[node] = value;
                        node += 1;
                    }
                }
            }
        }
        if lengths.iter().any(|length| *length > max_bits) {
            return Err("this CHD's Huffman table is not valid".to_string());
        }
        let mut histogram = [0u32; 33];
        for length in &lengths {
            histogram[*length as usize] += 1;
        }
        let mut start = 0u32;
        for length in (1..=32).rev() {
            let next = (start + histogram[length]) >> 1;
            histogram[length] = start;
            start = next;
        }
        let mut codes = Vec::new();
        for (symbol, length) in lengths.iter().enumerate() {
            if *length > 0 {
                codes.push((*length, histogram[*length as usize], symbol as u32));
                histogram[*length as usize] += 1;
            }
        }
        Ok(Self { codes })
    }

    fn decode(&self, bits: &mut Bits<'_>) -> Result<u32, String> {
        let mut code = 0u32;
        for length in 1..=8u32 {
            code = code << 1 | bits.read(1)?;
            if let Some((_, _, symbol)) = self.codes.iter().find(|(have, assigned, _)| *have == length && *assigned == code) {
                return Ok(*symbol);
            }
        }
        Err("this CHD's hunk map holds a code that is not valid".to_string())
    }
}

pub(super) struct Chd<'a> {
    file: &'a mut File,
    file_len: u64,
    compressors: [u32; 4],
    hunk_bytes: u64,
    logical: u64,
    map: Vec<Hunk>,
    cache: Option<(u64, Vec<u8>)>,
    metadata: Vec<(u32, Vec<u8>)>,
    version: u32,
}

fn tag_text(tag: u32) -> String {
    tag.to_be_bytes().iter().map(|byte| if byte.is_ascii_graphic() { char::from(*byte) } else { '?' }).collect()
}

/// A dictionary size that holds `size` (LZMA's own rounding).
fn dictionary_for(size: u64) -> u32 {
    for index in 11..=30u32 {
        if size <= 2u64 << index {
            return (2u64 << index) as u32;
        }
        if size <= 3u64 << index {
            return (3u64 << index) as u32;
        }
    }
    1 << 30
}

fn inflate(data: &[u8], size: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(size);
    flate2::read::DeflateDecoder::new(data).take(size as u64 + 1).read_to_end(&mut out).map_err(|error| error.to_string())?;
    if out.len() != size {
        return Err("a hunk of this CHD decodes to a size it does not say".to_string());
    }
    Ok(out)
}

fn lzma(data: &[u8], size: usize) -> Result<Vec<u8>, String> {
    // The encoder's properties are fixed: lc 3, lp 0, pb 2.
    let mut reader = lzma_rust2_xz::LzmaReader::new_with_props(data, size as u64, 93, dictionary_for(size as u64), None).map_err(|error| error.to_string())?;
    let mut out = Vec::with_capacity(size);
    (&mut reader).take(size as u64 + 1).read_to_end(&mut out).map_err(|error| error.to_string())?;
    if out.len() != size {
        return Err("a hunk of this CHD decodes to a size it does not say".to_string());
    }
    Ok(out)
}

fn zstandard(data: &[u8], size: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(size);
    zstd::stream::read::Decoder::new(data).map_err(|error| error.to_string())?.take(size as u64 + 1).read_to_end(&mut out).map_err(|error| error.to_string())?;
    if out.len() != size {
        return Err("a hunk of this CHD decodes to a size it does not say".to_string());
    }
    Ok(out)
}

impl<'a> Chd<'a> {
    fn open(file: &'a mut File) -> Result<Self, String> {
        let file_len = file.seek(SeekFrom::End(0)).map_err(super::super::io_text)?;
        let mut chd = Self { file, file_len, compressors: [0; 4], hunk_bytes: 0, logical: 0, map: Vec::new(), cache: None, metadata: Vec::new(), version: 0 };
        let head = chd.read(0, 124).map_err(|_| "this is not a CHD".to_string())?;
        if &head[..8] != b"MComprHD" {
            return Err("this is not a CHD".to_string());
        }
        chd.version = be(&head, 12, 4) as u32;
        if chd.version != 5 {
            return Err(format!("this CHD is version {}; only version 5 is read", chd.version));
        }
        for (index, slot) in chd.compressors.iter_mut().enumerate() {
            *slot = be(&head, 16 + index * 4, 4) as u32;
        }
        chd.logical = be(&head, 32, 8);
        chd.hunk_bytes = be(&head, 56, 4);
        let (map_offset, meta_offset) = (be(&head, 40, 8), be(&head, 48, 8));
        if chd.hunk_bytes == 0 || chd.hunk_bytes > HUNK_BYTES_MAX || chd.logical == 0 {
            return Err("this CHD has an impossible hunk size".to_string());
        }
        let hunks = chd.logical.div_ceil(chd.hunk_bytes);
        if hunks > HUNKS_MAX {
            return Err("this CHD has too many hunks".to_string());
        }
        chd.read_map(map_offset, hunks)?;
        chd.read_metadata(meta_offset);
        Ok(chd)
    }

    fn read(&mut self, at: u64, count: u64) -> Result<Vec<u8>, String> {
        if at.checked_add(count).is_none_or(|end| end > self.file_len) {
            return Err("this CHD ends before something it points at".to_string());
        }
        let mut bytes = vec![0u8; count as usize];
        self.file.seek(SeekFrom::Start(at)).map_err(super::super::io_text)?;
        self.file.read_exact(&mut bytes).map_err(super::super::io_text)?;
        Ok(bytes)
    }

    fn read_map(&mut self, at: u64, hunks: u64) -> Result<(), String> {
        if self.compressors[0] == 0 {
            let raw = self.read(at, hunks * 4)?;
            self.map = (0..hunks as usize).map(|index| Hunk { comp: 4, length: self.hunk_bytes as u32, offset: be(&raw, index * 4, 4) * self.hunk_bytes }).collect();
            return Ok(());
        }
        let head = self.read(at, 16)?;
        let length = be(&head, 0, 4);
        if length > MAP_MAX {
            return Err("this CHD's hunk map is too large".to_string());
        }
        let first = be(&head, 4, 6);
        let (length_bits, self_bits) = (be(&head, 12, 1) as u32, be(&head, 13, 1) as u32);
        if length_bits > 32 || self_bits > 32 {
            return Err("this CHD's hunk map is not valid".to_string());
        }
        let body = self.read(at + 16, length)?;
        let mut bits = Bits { data: &body, at: 0 };
        let huffman = Huffman::read(&mut bits)?;
        let mut types = Vec::with_capacity(hunks as usize);
        let (mut last, mut repeat) = (0u8, 0u32);
        while (types.len() as u64) < hunks {
            if repeat > 0 {
                types.push(last);
                repeat -= 1;
                continue;
            }
            match huffman.decode(&mut bits)? {
                7 => {
                    types.push(last);
                    repeat = 2 + huffman.decode(&mut bits)?;
                }
                8 => {
                    types.push(last);
                    repeat = 2 + 16 + (huffman.decode(&mut bits)? << 4);
                    repeat += huffman.decode(&mut bits)?;
                }
                value => {
                    last = value as u8;
                    types.push(last);
                }
            }
        }
        let mut offset = first;
        let mut last_self = 0u64;
        self.map = Vec::with_capacity(types.len());
        for comp in types {
            let mut hunk = Hunk { comp, length: 0, offset: 0 };
            match comp {
                0..=3 => {
                    hunk.length = bits.read(length_bits)?;
                    hunk.offset = offset;
                    offset += u64::from(hunk.length);
                    bits.read(16)?;
                }
                4 => {
                    hunk.length = self.hunk_bytes as u32;
                    hunk.offset = offset;
                    offset += self.hunk_bytes;
                    bits.read(16)?;
                }
                5 => {
                    last_self = u64::from(bits.read(self_bits)?);
                    hunk.offset = last_self;
                }
                9 | 10 => {
                    if comp == 10 {
                        last_self += 1;
                    }
                    hunk.comp = 5;
                    hunk.offset = last_self;
                }
                6 | 11..=13 => {
                    if comp == 6 {
                        bits.read(self_bits)?;
                    }
                    hunk.comp = 6;
                }
                _ => return Err("this CHD's hunk map holds a type that is not valid".to_string()),
            }
            self.map.push(hunk);
        }
        Ok(())
    }

    fn read_metadata(&mut self, mut at: u64) {
        while at != 0 && self.metadata.len() < METADATA_MAX {
            let Ok(head) = self.read(at, 16) else { return };
            let (tag, word, next) = (be(&head, 0, 4) as u32, be(&head, 4, 4), be(&head, 8, 8));
            let length = word & 0x00ff_ffff;
            if length > 64 * 1024 {
                return;
            }
            let Ok(data) = self.read(at + 16, length) else { return };
            self.metadata.push((tag, data));
            at = next;
        }
    }

    /// Hunk `number`, decoded.
    fn hunk(&mut self, number: u64, depth: u32) -> Result<Vec<u8>, String> {
        let entry = *self.map.get(number as usize).ok_or("a hunk of this CHD does not exist")?;
        let size = self.hunk_bytes as usize;
        match entry.comp {
            0..=3 => {
                let data = self.read(entry.offset, u64::from(entry.length))?;
                let tag = self.compressors[usize::from(entry.comp)];
                match &tag.to_be_bytes() {
                    b"zlib" => inflate(&data, size),
                    b"zstd" => zstandard(&data, size),
                    b"lzma" => lzma(&data, size),
                    b"cdzl" | b"cdlz" | b"cdzs" => self.cd_hunk(&tag.to_be_bytes(), &data),
                    _ => Err(format!("this CHD's hunks are compressed with {}, which is not read", tag_text(tag))),
                }
            }
            4 => self.read(entry.offset, self.hunk_bytes),
            5 if depth < 8 && entry.offset != number => self.hunk(entry.offset, depth + 1),
            _ => Err("this CHD has hunks that depend on a parent, which is not read".to_string()),
        }
    }

    /// A CD hunk: the ECC map, the length of the sector part, the sector part and the subcode part.
    fn cd_hunk(&self, tag: &[u8; 4], data: &[u8]) -> Result<Vec<u8>, String> {
        let frames = (self.hunk_bytes / FRAME) as usize;
        if frames == 0 || !self.hunk_bytes.is_multiple_of(FRAME) {
            return Err("this CHD's hunks are not whole CD frames".to_string());
        }
        let ecc = frames.div_ceil(8);
        let length_bytes = if self.hunk_bytes < 65536 { 2 } else { 3 };
        let base_len = be(data, ecc, length_bytes) as usize;
        let start = ecc + length_bytes;
        let base = data.get(start..start + base_len).ok_or("a CD hunk of this CHD is shorter than it says")?;
        let sub = &data[start + base_len..];
        let (sectors, subcode) = match tag {
            b"cdzl" => (inflate(base, frames * 2352)?, inflate(sub, frames * 96)?),
            b"cdlz" => (lzma(base, frames * 2352)?, inflate(sub, frames * 96)?),
            _ => (zstandard(base, frames * 2352)?, zstandard(sub, frames * 96)?),
        };
        let mut out = vec![0u8; frames * FRAME as usize];
        for frame in 0..frames {
            out[frame * 2448..frame * 2448 + 2352].copy_from_slice(&sectors[frame * 2352..(frame + 1) * 2352]);
            out[frame * 2448 + 2352..(frame + 1) * 2448].copy_from_slice(&subcode[frame * 96..(frame + 1) * 96]);
        }
        Ok(out)
    }

    /// The data tracks of a CD: the frame each starts at (as its frames are padded to 4, and as they are not), and its pregap.
    fn data_tracks(&self) -> Vec<(u64, u64, u64)> {
        let mut found = Vec::new();
        let (mut padded, mut plain) = (0u64, 0u64);
        for (tag, data) in &self.metadata {
            if !matches!(&tag.to_be_bytes(), b"CHT2" | b"CHTR") {
                continue;
            }
            let text = String::from_utf8_lossy(data);
            let field = |name: &str| text.split_whitespace().find_map(|part| part.strip_prefix(name)).map(str::to_string);
            let frames: u64 = field("FRAMES:").and_then(|value| value.parse().ok()).unwrap_or(0);
            let pregap: u64 = field("PREGAP:").and_then(|value| value.parse().ok()).unwrap_or(0);
            let virtual_pregap = field("PGTYPE:").is_some_and(|value| value.starts_with('V'));
            if field("TYPE:").is_some_and(|kind| kind.starts_with("MODE")) {
                found.push((padded, plain, if virtual_pregap { 0 } else { pregap }));
            }
            padded += frames.div_ceil(4) * 4;
            plain += frames;
        }
        found
    }

    fn summary(&self) -> String {
        let mut text = format!(
            "CHD version {}\nlogical size: {} bytes\nhunk size: {} bytes\nhunks: {}\ncompressors:",
            self.version,
            self.logical,
            self.hunk_bytes,
            self.map.len()
        );
        for tag in self.compressors.iter().filter(|tag| **tag != 0) {
            text.push(' ');
            text.push_str(&tag_text(*tag));
        }
        text.push('\n');
        for (tag, data) in &self.metadata {
            let value = String::from_utf8_lossy(data);
            text.push_str(&format!("metadata {}: {}\n", tag_text(*tag), value.trim_end_matches('\0')));
        }
        text
    }
}

/// The decoded frames of a CD from a frame on, as a file (seekable, one hunk cached).
pub(super) struct Frames<'c, 'a> {
    chd: &'c mut Chd<'a>,
    base: u64,
    position: u64,
}

impl Read for Frames<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let absolute = self.base + self.position;
        if absolute >= self.chd.logical || buf.is_empty() {
            return Ok(0);
        }
        let (number, within) = (absolute / self.chd.hunk_bytes, (absolute % self.chd.hunk_bytes) as usize);
        if self.chd.cache.as_ref().is_none_or(|(have, _)| *have != number) {
            let bytes = self.chd.hunk(number, 0).map_err(std::io::Error::other)?;
            self.chd.cache = Some((number, bytes));
        }
        let Some((_, bytes)) = &self.chd.cache else { return Ok(0) };
        let count = buf.len().min(bytes.len().saturating_sub(within));
        buf[..count].copy_from_slice(&bytes[within..within + count]);
        self.position += count as u64;
        Ok(count)
    }
}

impl Seek for Frames<'_, '_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let end = self.chd.logical.saturating_sub(self.base);
        let target = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::Current(by) => self.position.checked_add_signed(by),
            SeekFrom::End(by) => end.checked_add_signed(by),
        };
        self.position = target.ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        Ok(self.position)
    }
}

struct Info(String);

impl Image for Info {
    fn read_file(&mut self, _node: &Node) -> Result<Vec<u8>, String> {
        Ok(self.0.clone().into_bytes())
    }
}

pub(super) fn walk(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut chd = Chd::open(file)?;
    for (padded, plain, pregap) in chd.data_tracks() {
        for frame in [padded, plain, padded + pregap, plain + pregap] {
            let mut frames = Frames { chd: &mut chd, base: frame * FRAME, position: 0 };
            if super::super::optical::find_layout(&mut frames).is_some() {
                return super::super::optical::walk_optical(&mut frames, only, false, visit);
            }
        }
    }
    let text = chd.summary();
    let node = Node { path: "chd-info.txt".to_string(), size: text.len() as u64, is_dir: false, modified: None, key: 0, aux: 0 };
    visit_nodes(&mut Info(text), vec![node], only, visit)
}

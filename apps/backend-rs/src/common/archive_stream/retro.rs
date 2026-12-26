//! The older archives, each a header, then packed members one after another:
//! SEA ARC, ZOO, ARJ, StuffIt (1.5 and the later 1.x form) and Quake's PACK.
//!
//! A member is opened lazily: the visitor of a listing never reads it, so a
//! method that is not read here (it is named in the answer, never guessed at)
//! costs a listing nothing. A member that is read is bounded by its declared
//! size and checked against the CRC the archive stores, so a decoder that
//! goes wrong ends in an error and not in wrong bytes.

use super::text::{mac_name, Rle90};
use super::{read_exact, Flow, Item, Visit};
use crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD;
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};

/// The most entries a PACK or a directory chain of these archives is read for.
const ENTRIES_MAX: u64 = 1_000_000;
/// The longest name or comment read from a header.
const TEXT_MAX: usize = 64 * 1024;

const fn crc16_table() -> [u16; 256] {
    let mut table = [0u16; 256];
    let mut index = 0;
    while index < 256 {
        let mut crc = index as u16;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xA001 } else { crc >> 1 };
            bit += 1;
        }
        table[index] = crc;
        index += 1;
    }
    table
}

const CRC16: [u16; 256] = crc16_table();

/// What a member is checked against when it has been read to its end.
#[derive(Clone, Copy)]
enum Check {
    None,
    /// CRC-16 (poly 0xA001, start 0): ARC, ZOO and StuffIt.
    Crc16(u16),
    Crc32(u32),
}

enum Sum {
    None,
    Crc16(u16),
    Crc32(flate2::Crc),
}

/// A member's bytes, at most `size` of them, checked at the end.
struct Checked<R> {
    inner: R,
    size: u64,
    got: u64,
    sum: Sum,
    expect: Check,
    done: bool,
}

impl<R: Read> Read for Checked<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.done {
            return Ok(0);
        }
        let room = buf.len().min(usize::try_from(self.size - self.got).unwrap_or(usize::MAX));
        let read = if room == 0 { 0 } else { self.inner.read(&mut buf[..room])? };
        if read > 0 {
            match &mut self.sum {
                Sum::None => {}
                Sum::Crc16(crc) => {
                    for byte in &buf[..read] {
                        *crc = (*crc >> 8) ^ CRC16[usize::from((*crc as u8) ^ byte)];
                    }
                }
                Sum::Crc32(crc) => crc.update(&buf[..read]),
            }
            self.got += read as u64;
            return Ok(read);
        }
        self.done = true;
        let invalid = |words: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, words.to_string());
        if self.got < self.size {
            return Err(invalid("an entry ends before its declared size"));
        }
        let right = match (&self.sum, self.expect) {
            (Sum::Crc16(crc), Check::Crc16(stored)) => *crc == stored,
            (Sum::Crc32(crc), Check::Crc32(stored)) => crc.sum() == stored,
            _ => true,
        };
        if right { Ok(0) } else { Err(invalid("the checksum of an entry is wrong")) }
    }
}

fn checked<R: Read>(inner: R, size: u64, expect: Check) -> Checked<R> {
    let sum = match expect {
        Check::None => Sum::None,
        Check::Crc16(_) => Sum::Crc16(0),
        Check::Crc32(_) => Sum::Crc32(flate2::Crc::new()),
    };
    Checked { inner, size, got: 0, sum, expect, done: false }
}

/// A method this build does not read: an error at the first read, so a
/// listing that passes the member by is not stopped by it.
struct Refused(String);

impl Read for Refused {
    fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other(format!("{ARCHIVE_UNSUPPORTED_METHOD}: {}", self.0)))
    }
}

/// LZW as `compress` writes it, for the archives that pack with the same
/// coding: the `.Z` header is put in front of the member's bytes.
fn lzw<'a>(raw: impl Read + 'a, max_bits: u8) -> Box<dyn Read + 'a> {
    Box::new(super::super::lzw_z::LzwReader::new(Cursor::new([0x1f, 0x9d, 0x80 | max_bits]).chain(raw)))
}

type Fill<'a> = Box<dyn FnMut(&mut [u8]) -> std::io::Result<()> + 'a>;

/// A decoder of LHA's family, for exactly `left` bytes.
struct Lha<'a> {
    fill: Fill<'a>,
    left: u64,
}

impl Read for Lha<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let count = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        if count == 0 {
            return Ok(0);
        }
        (self.fill)(&mut buf[..count])?;
        self.left -= count as u64;
        Ok(count)
    }
}

fn lha_error<E: std::fmt::Debug>(error: E) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, format!("an LHA-coded entry is not valid: {error:?}"))
}

/// An ARC member packed with Huffman coding ("squeezed"): a tree, then codes
/// read low bit first, ending with the symbol 256.
struct Squeezed<R> {
    inner: R,
    nodes: Option<Vec<[i16; 2]>>,
    acc: u32,
    bits: u32,
    finished: bool,
}

impl<R: Read> Squeezed<R> {
    fn bit(&mut self) -> std::io::Result<u32> {
        if self.bits == 0 {
            let mut byte = [0u8; 1];
            self.inner.read_exact(&mut byte)?;
            self.acc = u32::from(byte[0]);
            self.bits = 8;
        }
        let bit = self.acc & 1;
        self.acc >>= 1;
        self.bits -= 1;
        Ok(bit)
    }

    fn tree(&mut self) -> std::io::Result<Vec<[i16; 2]>> {
        let mut count = [0u8; 2];
        self.inner.read_exact(&mut count)?;
        let count = usize::from(u16::from_le_bytes(count));
        if count >= 258 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "a squeezed entry's tree is too large"));
        }
        let mut nodes = Vec::with_capacity(count);
        for _ in 0..count {
            let mut pair = [0u8; 4];
            self.inner.read_exact(&mut pair)?;
            nodes.push([i16::from_le_bytes([pair[0], pair[1]]), i16::from_le_bytes([pair[2], pair[3]])]);
        }
        Ok(nodes)
    }
}

impl<R: Read> Read for Squeezed<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.nodes.is_none() {
            self.nodes = Some(self.tree()?);
        }
        let mut filled = 0;
        while filled < buf.len() && !self.finished {
            let mut node = 0usize;
            let symbol = loop {
                let bit = self.bit()? as usize;
                let Some(nodes) = self.nodes.as_ref().filter(|nodes| node < nodes.len()) else {
                    // No tree: an empty entry.
                    self.finished = true;
                    break 256;
                };
                let next = nodes[node][bit];
                if next < 0 {
                    break -(i32::from(next) + 1);
                }
                node = next as usize;
            };
            if symbol >= 256 {
                self.finished = true;
            } else {
                buf[filled] = symbol as u8;
                filled += 1;
            }
        }
        Ok(filled)
    }
}

/// A decoder that unpacks a run of bytes at a time into `out` and hands them
/// out from `at`.
trait Buffered {
    /// The next run, when the last is all handed out.
    fn refill(&mut self) -> std::io::Result<()>;
    fn pending(&mut self) -> (&[u8], &mut usize);
}

fn read_buffered(decoder: &mut impl Buffered, buf: &mut [u8]) -> std::io::Result<usize> {
    let exhausted = {
        let (out, at) = decoder.pending();
        *at >= out.len()
    };
    if exhausted {
        decoder.refill()?;
    }
    let (out, at) = decoder.pending();
    let count = buf.len().min(out.len() - *at);
    buf[..count].copy_from_slice(&out[*at..*at + count]);
    *at += count;
    Ok(count)
}

/// ZOO's LZW ("LZD"): codes of 9 to 13 bits, low bit first, 256 clears the
/// table and 257 ends the stream.
struct ZooLzw<R> {
    inner: R,
    acc: u32,
    bits: u32,
    width: u32,
    next: usize,
    previous: Option<usize>,
    prefix: Vec<u16>,
    suffix: Vec<u8>,
    out: Vec<u8>,
    at: usize,
    finished: bool,
}

const ZOO_CLEAR: usize = 256;
const ZOO_END: usize = 257;
const ZOO_MAX_BITS: u32 = 13;

impl<R: Read> ZooLzw<R> {
    fn new(inner: R) -> Self {
        Self {
            inner,
            acc: 0,
            bits: 0,
            width: 9,
            next: 258,
            previous: None,
            prefix: vec![0; 1 << ZOO_MAX_BITS],
            suffix: vec![0; 1 << ZOO_MAX_BITS],
            out: Vec::new(),
            at: 0,
            finished: false,
        }
    }

    fn code(&mut self) -> std::io::Result<Option<usize>> {
        while self.bits < self.width {
            let mut byte = [0u8; 1];
            if self.inner.read(&mut byte)? == 0 {
                return Ok(None);
            }
            self.acc |= u32::from(byte[0]) << self.bits;
            self.bits += 8;
        }
        let code = (self.acc & ((1 << self.width) - 1)) as usize;
        self.acc >>= self.width;
        self.bits -= self.width;
        Ok(Some(code))
    }

    fn string(&self, mut code: usize, out: &mut Vec<u8>) {
        let start = out.len();
        while code >= 258 {
            out.push(self.suffix[code]);
            code = usize::from(self.prefix[code]);
        }
        out.push(code as u8);
        out[start..].reverse();
    }

    fn fill(&mut self) -> std::io::Result<()> {
        self.out.clear();
        self.at = 0;
        let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "a ZOO member's LZW codes are not valid");
        while self.out.is_empty() && !self.finished {
            let Some(code) = self.code()? else {
                self.finished = true;
                break;
            };
            if code == ZOO_END {
                self.finished = true;
            } else if code == ZOO_CLEAR {
                self.width = 9;
                self.next = 258;
                self.previous = None;
            } else if let Some(previous) = self.previous {
                let mut text = Vec::new();
                if code < self.next {
                    self.string(code, &mut text);
                } else if code == self.next {
                    self.string(previous, &mut text);
                    text.push(text[0]);
                } else {
                    return Err(bad());
                }
                if self.next < 1 << ZOO_MAX_BITS {
                    self.prefix[self.next] = previous as u16;
                    self.suffix[self.next] = text[0];
                    self.next += 1;
                    if self.next >= 1 << self.width && self.width < ZOO_MAX_BITS {
                        self.width += 1;
                    }
                }
                self.previous = Some(code);
                self.out = text;
            } else {
                if code >= 256 {
                    return Err(bad());
                }
                self.previous = Some(code);
                self.out.push(code as u8);
            }
        }
        Ok(())
    }
}

impl<R: Read> Buffered for ZooLzw<R> {
    fn refill(&mut self) -> std::io::Result<()> {
        self.fill()
    }

    fn pending(&mut self) -> (&[u8], &mut usize) {
        (&self.out, &mut self.at)
    }
}

impl<R: Read> Read for ZooLzw<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        read_buffered(self, buf)
    }
}

/// ARC's "crunched" (method 8, "dynamic LZW"): a byte with the widest code,
/// then codes from 9 bits up, low bit first, 256 clearing the table and the
/// first free entry 257. After a clear the codes that complete a group of
/// eight (counted from the start or the last clear) are skipped. The run-length
/// coding comes after it.
struct ArcCrunch<R> {
    inner: R,
    max_bits: u32,
    started: bool,
    acc: u32,
    bits: u32,
    width: u32,
    next: usize,
    previous: Option<usize>,
    codes: u64,
    prefix: Vec<u16>,
    suffix: Vec<u8>,
    out: Vec<u8>,
    at: usize,
    finished: bool,
}

impl<R: Read> ArcCrunch<R> {
    fn new(inner: R) -> Self {
        Self {
            inner,
            max_bits: 12,
            started: false,
            acc: 0,
            bits: 0,
            width: 9,
            next: 257,
            previous: None,
            codes: 0,
            prefix: vec![0; 1 << 12],
            suffix: vec![0; 1 << 12],
            out: Vec::new(),
            at: 0,
            finished: false,
        }
    }

    fn code(&mut self) -> std::io::Result<Option<usize>> {
        while self.bits < self.width {
            let mut byte = [0u8; 1];
            if self.inner.read(&mut byte)? == 0 {
                return Ok(None);
            }
            self.acc |= u32::from(byte[0]) << self.bits;
            self.bits += 8;
        }
        let code = (self.acc & ((1 << self.width) - 1)) as usize;
        self.acc >>= self.width;
        self.bits -= self.width;
        self.codes += 1;
        Ok(Some(code))
    }

    fn text(&self, mut code: usize, out: &mut Vec<u8>) {
        let start = out.len();
        while code >= 257 {
            out.push(self.suffix[code]);
            code = usize::from(self.prefix[code]);
        }
        out.push(code as u8);
        out[start..].reverse();
    }

    fn fill(&mut self) -> std::io::Result<()> {
        let bad = || std::io::Error::new(std::io::ErrorKind::InvalidData, "the codes of a crunched ARC entry are not valid");
        if !self.started {
            let mut width = [0u8; 1];
            self.inner.read_exact(&mut width)?;
            self.max_bits = u32::from(width[0]);
            if !(9..=12).contains(&self.max_bits) {
                return Err(bad());
            }
            self.started = true;
        }
        self.out.clear();
        self.at = 0;
        while self.out.is_empty() && !self.finished {
            let Some(code) = self.code()? else {
                self.finished = true;
                break;
            };
            if code == 256 {
                while !self.codes.is_multiple_of(8) {
                    if self.code()?.is_none() {
                        break;
                    }
                }
                self.width = 9;
                self.next = 257;
                self.previous = None;
                self.codes = 0;
                continue;
            }
            let Some(previous) = self.previous else {
                if code >= 256 {
                    return Err(bad());
                }
                self.previous = Some(code);
                self.out.push(code as u8);
                continue;
            };
            let mut text = Vec::new();
            if code < self.next {
                self.text(code, &mut text);
            } else if code == self.next {
                self.text(previous, &mut text);
                text.push(text[0]);
            } else {
                return Err(bad());
            }
            if self.next < 1 << self.max_bits {
                self.prefix[self.next] = previous as u16;
                self.suffix[self.next] = text[0];
                self.next += 1;
            }
            if self.next >= 1 << self.width && self.width < self.max_bits {
                self.width += 1;
            }
            self.previous = Some(code);
            self.out = text;
        }
        Ok(())
    }
}

impl<R: Read> Buffered for ArcCrunch<R> {
    fn refill(&mut self) -> std::io::Result<()> {
        self.fill()
    }

    fn pending(&mut self) -> (&[u8], &mut usize) {
        (&self.out, &mut self.at)
    }
}

impl<R: Read> Read for ArcCrunch<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        read_buffered(self, buf)
    }
}

/// ARJ's fastest method (4): a length as a unary prefix and bits, a literal
/// byte or a distance likewise, the bits read from the top of each byte.
struct ArjFast<R> {
    inner: R,
    acc: u32,
    bits: u32,
    window: Vec<u8>,
    position: usize,
    pending: usize,
    distance: usize,
    left: u64,
}

const ARJ_WINDOW: usize = 32 * 1024;

impl<R: Read> ArjFast<R> {
    fn new(inner: R, size: u64) -> Self {
        Self { inner, acc: 0, bits: 0, window: vec![0; ARJ_WINDOW], position: 0, pending: 0, distance: 0, left: size }
    }

    fn take(&mut self, count: u32) -> std::io::Result<u32> {
        while self.bits < count {
            let mut byte = [0u8; 1];
            self.inner.read_exact(&mut byte)?;
            self.acc = (self.acc << 8) | u32::from(byte[0]);
            self.bits += 8;
        }
        self.bits -= count;
        let value = (self.acc >> self.bits) & ((1u32 << count) - 1);
        self.acc &= (1u32 << self.bits) - 1;
        Ok(value)
    }

    /// A number: `start` bits more for each 1 before the first 0 (up to `ceiling` bits), then that many bits.
    fn number(&mut self, start: u32, ceiling: u32) -> std::io::Result<usize> {
        let (mut plus, mut power, mut width) = (0usize, 1usize << start, start);
        while width < ceiling {
            if self.take(1)? == 0 {
                break;
            }
            plus += power;
            power <<= 1;
            width += 1;
        }
        let value = if width > 0 { self.take(width)? as usize } else { 0 };
        Ok(value + plus)
    }

    fn put(&mut self, byte: u8, buf: &mut [u8], filled: usize) {
        self.window[self.position % ARJ_WINDOW] = byte;
        self.position += 1;
        buf[filled] = byte;
    }
}

impl<R: Read> Read for ArjFast<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut filled = 0;
        while filled < buf.len() && self.left > 0 {
            if self.pending > 0 {
                let byte = self.window[(self.position + ARJ_WINDOW - self.distance - 1) % ARJ_WINDOW];
                self.put(byte, buf, filled);
                self.pending -= 1;
            } else {
                let length = self.number(0, 7)?;
                if length == 0 {
                    let byte = self.take(8)? as u8;
                    self.put(byte, buf, filled);
                } else {
                    self.distance = self.number(9, 13)?;
                    if self.distance >= self.position.min(ARJ_WINDOW) {
                        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "an ARJ entry points before its start"));
                    }
                    self.pending = length - 1 + 3;
                    continue;
                }
            }
            filled += 1;
            self.left -= 1;
        }
        Ok(filled)
    }
}

/// The ways a member may be packed.
enum Packing {
    Stored,
    Rle,
    Squeeze,
    /// `compress`-style LZW of this widest code, with the run-length coding after it when `rle`.
    Lzw { bits: u8, rle: bool },
    /// ARC's crunched (method 8).
    ArcCrunch,
    ArjFast,
    ZooLzw,
    Lh5,
    Lh7,
    /// StuffIt's method 3 (a Huffman tree) and method 13 (LZ with three Huffman codes).
    SitHuffman,
    Sit13,
    Refused(String),
}

/// `size` bytes of the member whose packed bytes start at the file's position.
fn open_member(file: &mut File, packed: u64, packing: Packing, size: u64, check: Check) -> Box<dyn Read + '_> {
    let raw: Box<dyn Read + '_> = Box::new(file.take(packed));
    let plain: Box<dyn Read + '_> = match packing {
        Packing::Stored => raw,
        Packing::Rle => Box::new(Rle90::new(raw)),
        Packing::Squeeze => Box::new(Rle90::new(Squeezed { inner: raw, nodes: None, acc: 0, bits: 0, finished: false })),
        Packing::Lzw { bits, rle } => {
            let decoded = lzw(raw, bits);
            if rle { Box::new(Rle90::new(decoded)) } else { decoded }
        }
        Packing::ArcCrunch => Box::new(Rle90::new(ArcCrunch::new(raw))),
        Packing::ArjFast => Box::new(ArjFast::new(raw, size)),
        Packing::ZooLzw => Box::new(ZooLzw::new(raw)),
        Packing::Lh5 => {
            let mut decoder = delharc::decode::Lh5Decoder::new(raw);
            Box::new(Lha { fill: Box::new(move |buf| delharc::decode::Decoder::fill_buffer(&mut decoder, buf).map_err(lha_error)), left: size })
        }
        Packing::Lh7 => {
            let mut decoder = delharc::decode::Lh7Decoder::new(raw);
            Box::new(Lha { fill: Box::new(move |buf| delharc::decode::Decoder::fill_buffer(&mut decoder, buf).map_err(lha_error)), left: size })
        }
        Packing::SitHuffman => Box::new(super::sit_codec::SitHuffman::new(raw, size)),
        Packing::Sit13 => Box::new(super::sit_codec::Sit13::new(raw, size)),
        Packing::Refused(words) => Box::new(Refused(words)),
    };
    Box::new(checked(plain, size, check))
}

fn text_until_nul(bytes: &[u8]) -> &[u8] {
    &bytes[..bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len())]
}

fn le16(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn le32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

fn be16(bytes: &[u8], at: usize) -> u16 {
    u16::from_be_bytes([bytes[at], bytes[at + 1]])
}

fn be32(bytes: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

/// Days since 1970-01-01 of a civil date.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// A moment as the explorer shows one: `YYYY-MM-DD HH:MM:SS`.
fn civil_text(year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64) -> String {
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}")
}

/// A DOS date and time.
pub(super) fn dos_text(date: u16, time: u16) -> Option<String> {
    let (year, month, day) = (1980 + i64::from(date >> 9), i64::from((date >> 5) & 15), i64::from(date & 31));
    let (hour, minute, second) = (i64::from(time >> 11), i64::from((time >> 5) & 63), i64::from(time & 31) * 2);
    ((1..=12).contains(&month) && (1..=31).contains(&day) && hour < 24 && minute < 60 && second < 60).then(|| civil_text(year, month, day, hour, minute, second))
}

/// Seconds since the Unix epoch.
pub(in crate::common) fn unix_text(seconds: i64) -> Option<String> {
    if !(0..=253_402_300_799).contains(&seconds) {
        return None;
    }
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    // Civil date from days (the inverse of `days_from_civil`).
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 { month_part + 3 } else { month_part - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    debug_assert_eq!(days_from_civil(year, month, day), days);
    Some(civil_text(year, month, day, rest / 3600, rest % 3600 / 60, rest % 60))
}

/// SEA ARC: `0x1A`, a method byte, a 13-byte name, the packed size, a DOS
/// date and time, the CRC-16, then (but for method 1) the original size.
pub(super) fn walk_arc(file: &mut File, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len();
    let mut at = 0u64;
    let mut first = true;
    loop {
        file.seek(SeekFrom::Start(at)).map_err(super::io_text)?;
        let mut head = [0u8; 2];
        match file.read_exact(&mut head) {
            Ok(()) => {}
            Err(_) if !first => return Ok(()),
            Err(_) => return Err("not an ARC archive".to_string()),
        }
        if head[0] != 0x1a || head[1] > 40 {
            return if first { Err("not an ARC archive".to_string()) } else { Ok(()) };
        }
        first = false;
        let method = head[1];
        if method == 0 {
            return Ok(());
        }
        let mut fields = [0u8; 27];
        let wanted = if method == 1 { 23 } else { 27 };
        read_exact(file, &mut fields[..wanted])?;
        let packed = u64::from(le32(&fields, 13));
        let size = if method == 1 { packed } else { u64::from(le32(&fields, 23)) };
        let start = at + 2 + wanted as u64;
        if start + packed > length {
            return Err("an ARC entry runs past the end of the file".to_string());
        }
        // Methods 20 and up are the later ARC's own records, not files.
        if method < 20 {
            let name = String::from_utf8_lossy(text_until_nul(&fields[..13])).replace('\\', "/");
            let packing = match method {
                1 | 2 => Packing::Stored,
                3 => Packing::Rle,
                4 => Packing::Squeeze,
                8 => Packing::ArcCrunch,
                9 => Packing::Lzw { bits: 13, rle: false },
                other => Packing::Refused(format!("ARC method {other} is not read")),
            };
            let item = Item { name, size, is_dir: false, last_modified: dos_text(le16(&fields, 17), le16(&fields, 19)) };
            let mut member = open_member(file, packed, packing, size, Check::Crc16(le16(&fields, 21)));
            let flow = visit(&item, &mut member)?;
            drop(member);
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
        at = start + packed;
        if at >= length {
            return Ok(());
        }
    }
}

/// ZOO: a header (a text, a tag, where the directory starts), then a chain of directory entries.
pub(super) fn walk_zoo(file: &mut File, visit: Visit) -> Result<(), String> {
    const TAG: u32 = 0xFDC4_A7DC;
    let length = file.metadata().map_err(super::io_text)?.len();
    let mut head = [0u8; 34];
    read_exact(file, &mut head)?;
    if &head[..4] != b"ZOO " || le32(&head, 20) != TAG {
        return Err("not a ZOO archive".to_string());
    }
    let mut at = u64::from(le32(&head, 24));
    for _ in 0..ENTRIES_MAX {
        if at == 0 || at + 56 > length {
            return Ok(());
        }
        file.seek(SeekFrom::Start(at)).map_err(super::io_text)?;
        let mut entry = [0u8; 56];
        read_exact(file, &mut entry)?;
        if le32(&entry, 0) != TAG {
            return Err("a ZOO directory entry is not readable".to_string());
        }
        let (kind, method, next) = (entry[4], entry[5], u64::from(le32(&entry, 6)));
        let (offset, packed, size) = (u64::from(le32(&entry, 10)), u64::from(le32(&entry, 24)), u64::from(le32(&entry, 20)));
        let deleted = entry[30] != 0;
        let mut name = String::from_utf8_lossy(text_until_nul(&entry[38..51])).into_owned();
        if kind == 2 {
            // The long name and the directory follow the fixed part.
            let var_len = usize::from(le16(&entry, 51));
            if (2..=TEXT_MAX).contains(&var_len) {
                let mut variable = vec![0u8; var_len];
                read_exact(file, &mut variable)?;
                let (name_len, dir_len) = (usize::from(variable[0]), usize::from(variable[1]));
                if 2 + name_len + dir_len <= variable.len() {
                    let long = String::from_utf8_lossy(text_until_nul(&variable[2..2 + name_len])).into_owned();
                    let dir = String::from_utf8_lossy(text_until_nul(&variable[2 + name_len..2 + name_len + dir_len])).replace('\\', "/");
                    if !long.is_empty() {
                        name = long;
                    }
                    if !dir.is_empty() {
                        name = format!("{}/{name}", dir.trim_end_matches('/'));
                    }
                }
            }
        }
        // The last entry of the chain, with nothing in it, only ends it.
        let ends = next == 0 && offset == 0 && size == 0 && name.is_empty();
        if !deleted && !ends {
            if offset + packed > length {
                return Err("a ZOO member runs past the end of the file".to_string());
            }
            let packing = match method {
                0 => Packing::Stored,
                1 => Packing::ZooLzw,
                2 => Packing::Lh5,
                other => Packing::Refused(format!("ZOO method {other} is not read")),
            };
            let item = Item { name, size, is_dir: false, last_modified: dos_text(le16(&entry, 14), le16(&entry, 16)) };
            file.seek(SeekFrom::Start(offset)).map_err(super::io_text)?;
            let mut member = open_member(file, packed, packing, size, Check::Crc16(le16(&entry, 18)));
            let flow = visit(&item, &mut member)?;
            drop(member);
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
        if next == 0 {
            return Ok(());
        }
        at = next;
    }
    Err("a ZOO directory has too many entries".to_string())
}

/// One ARJ header after the `60 EA` mark: its bytes, and the extended headers passed over.
fn arj_header(file: &mut File) -> Result<Option<Vec<u8>>, String> {
    let mut mark = [0u8; 4];
    read_exact(file, &mut mark)?;
    if mark[..2] != [0x60, 0xea] {
        return Err("not an ARJ archive".to_string());
    }
    let size = usize::from(le16(&mark, 2));
    if size == 0 {
        return Ok(None);
    }
    if size > 2600 {
        return Err("an ARJ header is too large".to_string());
    }
    let mut header = vec![0u8; size + 4];
    read_exact(file, &mut header)?;
    header.truncate(size);
    // The extended headers (a size, bytes, a CRC) end at a size of 0.
    loop {
        let mut extended = [0u8; 2];
        read_exact(file, &mut extended)?;
        let extended = i64::from(u16::from_le_bytes(extended));
        if extended == 0 {
            break;
        }
        file.seek(SeekFrom::Current(extended + 4)).map_err(super::io_text)?;
    }
    Ok(Some(header))
}

/// ARJ: a main header, then a header and packed bytes for each file.
pub(super) fn walk_arj(file: &mut File, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len();
    arj_header(file)?.ok_or("not an ARJ archive")?;
    for _ in 0..ENTRIES_MAX {
        let Some(header) = arj_header(file)? else { return Ok(()) };
        if header.len() < 30 {
            return Err("an ARJ header is too short".to_string());
        }
        let first_size = usize::from(header[0]);
        let flags = header[4];
        let (method, kind) = (header[5], header[6]);
        let packed = u64::from(le32(&header, 12));
        let size = u64::from(le32(&header, 16));
        let crc = le32(&header, 20);
        let name_bytes = header.get(first_size..).unwrap_or(&[]);
        let name = String::from_utf8_lossy(text_until_nul(name_bytes)).replace('\\', "/");
        let stamp = le32(&header, 8);
        let start = file.stream_position().map_err(super::io_text)?;
        if start + packed > length {
            return Err("an ARJ entry runs past the end of the file".to_string());
        }
        // Files and directories only: 0 binary, 1 text, 3 directory.
        if matches!(kind, 0 | 1 | 3) {
            let is_dir = kind == 3;
            let packing = if flags & 1 != 0 {
                Packing::Refused("this ARJ entry is encrypted".to_string())
            } else {
                match method {
                    0 => Packing::Stored,
                    1..=3 => Packing::Lh7,
                    4 => Packing::ArjFast,
                    other => Packing::Refused(format!("ARJ method {other} is not read")),
                }
            };
            let item = Item { name, size, is_dir, last_modified: dos_text((stamp >> 16) as u16, stamp as u16) };
            let mut member = open_member(file, packed, packing, size, Check::Crc32(crc));
            let flow = visit(&item, &mut member)?;
            drop(member);
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
        file.seek(SeekFrom::Start(start + packed)).map_err(super::io_text)?;
    }
    Err("an ARJ archive has too many entries".to_string())
}

/// What a StuffIt fork was packed with, by the low four bits of its method.
fn sit_packing(method: u8) -> Packing {
    match method & 0x0f {
        0 => Packing::Stored,
        1 => Packing::Rle,
        2 => Packing::Lzw { bits: 14, rle: false },
        3 => Packing::SitHuffman,
        13 => Packing::Sit13,
        15 => Packing::Refused("StuffIt method 15 (Arsenic) is not read".to_string()),
        other => Packing::Refused(format!("StuffIt method {other} is not read")),
    }
}

/// StuffIt 1.5 (and the later forms of version 1): a 22-byte header, then a
/// 112-byte header and the two forks of each file, folders opened and closed
/// by methods 32 and 33.
pub(super) fn walk_sit(file: &mut File, visit: Visit) -> Result<(), String> {
    walk_sit_at(file, 0, visit)
}

/// A StuffIt archive that starts `base` bytes into the file (a self-extracting
/// `.sea` has its program in front); every offset in the archive is from there.
pub(super) fn walk_sit_at(file: &mut File, base: u64, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len().saturating_sub(base);
    file.seek(SeekFrom::Start(base)).map_err(super::io_text)?;
    let mut head = [0u8; 22];
    read_exact(file, &mut head)?;
    if &head[10..14] != b"rLau" {
        if head.starts_with(b"StuffIt (c)") {
            return walk_sit5(file, base, visit);
        }
        if head.starts_with(b"StuffIt!") {
            return Err("this is StuffIt X (.sitx), whose format its maker never published and which is not read".to_string());
        }
        return Err("not a StuffIt archive".to_string());
    }
    let mut folders: Vec<String> = Vec::new();
    let mut at = 22u64;
    for _ in 0..ENTRIES_MAX {
        if at + 112 > length {
            return Ok(());
        }
        file.seek(SeekFrom::Start(base + at)).map_err(super::io_text)?;
        let mut entry = [0u8; 112];
        read_exact(file, &mut entry)?;
        let (rsrc_method, data_method) = (entry[0], entry[1]);
        let name_len = usize::from(entry[2]).min(63);
        let name = mac_name(&entry[3..3 + name_len]).replace('/', ":");
        let when = unix_text(i64::from(be32(&entry, 80)) - 2_082_844_800);
        let (rsrc_size, data_size) = (u64::from(be32(&entry, 84)), u64::from(be32(&entry, 88)));
        let (rsrc_packed, data_packed) = (u64::from(be32(&entry, 92)), u64::from(be32(&entry, 96)));
        let (rsrc_crc, data_crc) = (be16(&entry, 100), be16(&entry, 102));
        let body = at + 112;
        at = body;
        // 33 closes a folder, 32 opens one.
        if data_method == 33 || rsrc_method == 33 {
            folders.pop();
            continue;
        }
        if data_method == 32 || rsrc_method == 32 {
            folders.push(name);
            let item = Item { name: folders.join("/"), size: 0, is_dir: true, last_modified: when };
            if let Flow::Stop = visit(&item, &mut std::io::empty())? {
                return Ok(());
            }
            continue;
        }
        if body + rsrc_packed + data_packed > length {
            return Err("a StuffIt entry runs past the end of the file".to_string());
        }
        let prefix = if folders.is_empty() { String::new() } else { format!("{}/", folders.join("/")) };
        // The resource fork is stored first, then the data fork; a file with neither is listed as an empty file.
        let forks = [
            (format!("{prefix}{name}.rsrc"), rsrc_method, rsrc_size, rsrc_packed, rsrc_crc, body, rsrc_size > 0),
            (format!("{prefix}{name}"), data_method, data_size, data_packed, data_crc, body + rsrc_packed, data_size > 0 || rsrc_size == 0),
        ];
        for (entry_name, method, size, packed, crc, start, listed) in forks {
            if !listed {
                continue;
            }
            let packing = if method & 0x10 != 0 { Packing::Refused("this StuffIt entry is encrypted".to_string()) } else { sit_packing(method) };
            file.seek(SeekFrom::Start(base + start)).map_err(super::io_text)?;
            let item = Item { name: entry_name, size, is_dir: false, last_modified: when.clone() };
            let mut member = open_member(file, packed, packing, size, Check::Crc16(crc));
            let flow = visit(&item, &mut member)?;
            drop(member);
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
        at = body + rsrc_packed + data_packed;
    }
    Err("a StuffIt archive has too many entries".to_string())
}

/// What a StuffIt 5 fork was packed with: the stored form and method 13 are read, Arsenic (15) and the others are not.
fn sit5_packing(method: u8, encrypted: bool) -> Packing {
    if encrypted {
        return Packing::Refused("this StuffIt entry is encrypted".to_string());
    }
    match method {
        0 => Packing::Stored,
        13 => Packing::Sit13,
        15 => Packing::Refused("StuffIt method 15 (Arsenic) is not read".to_string()),
        other => Packing::Refused(format!("StuffIt method {other} is not read")),
    }
}

/// StuffIt 5: a 100-byte header with the offset of the first entry, then the
/// entries one after another. Each is a header (`A5 A5 A5 A5`, with the
/// name, the sizes and the parent's offset), a header of the operating system
/// (36 bytes for a Mac, 32 for Windows, and for a Mac file with a resource
/// fork 14 bytes more that describe it), the resource fork and the data fork.
/// A folder has no forks; an entry of a folder with no first child closes the
/// folder before it.
fn walk_sit5(file: &mut File, base: u64, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len().saturating_sub(base);
    file.seek(SeekFrom::Start(base)).map_err(super::io_text)?;
    let mut head = [0u8; 0x64];
    read_exact(file, &mut head)?;
    let mut at = u64::from(be32(&head, 0x58));
    let mut folders: std::collections::HashMap<u64, String> = std::collections::HashMap::new();
    for _ in 0..ENTRIES_MAX {
        if at + 48 > length {
            return Ok(());
        }
        file.seek(SeekFrom::Start(base + at)).map_err(super::io_text)?;
        let mut fixed = [0u8; 48];
        read_exact(file, &mut fixed)?;
        if fixed[..4] != [0xa5; 4] {
            return Err("a StuffIt 5 entry does not start with its mark".to_string());
        }
        let (system, flags) = (fixed[4], fixed[9]);
        let header_size = u64::from(be16(&fixed, 6));
        let name_len = usize::from(be16(&fixed, 30));
        let when = unix_text(i64::from(be32(&fixed, 14)) - 2_082_844_800);
        let parent = u64::from(be32(&fixed, 26));
        let system_size: u64 = if system == 1 { 36 } else { 32 };
        let is_folder = flags & 0x40 != 0;
        if is_folder && be32(&fixed, 34) == u32::MAX {
            at += header_size.max(48);
            continue;
        }
        let iv = if is_folder { 0 } else { usize::from(fixed[47]) };
        if header_size < (48 + iv + name_len) as u64 || at + header_size + system_size > length {
            return Err("a StuffIt 5 entry has a header that runs past the end of the file".to_string());
        }
        file.seek(SeekFrom::Start(base + at + 48)).map_err(super::io_text)?;
        let mut tail = vec![0u8; iv + name_len];
        read_exact(file, &mut tail)?;
        let name = mac_name(&tail[iv..]).replace('/', ":");
        let prefix = match folders.get(&parent) {
            Some(path) if parent != 0 => format!("{path}/"),
            _ => String::new(),
        };
        if is_folder {
            let path = format!("{prefix}{name}");
            folders.insert(at, path.clone());
            let item = Item { name: path, size: 0, is_dir: true, last_modified: when };
            if let Flow::Stop = visit(&item, &mut std::io::empty())? {
                return Ok(());
            }
            at += header_size + system_size;
            continue;
        }
        let (data_size, data_packed) = (u64::from(be32(&fixed, 34)), u64::from(be32(&fixed, 38)));
        let (data_crc, data_method) = (be16(&fixed, 42), fixed[46]);
        let mut system_header = vec![0u8; system_size as usize];
        file.seek(SeekFrom::Start(base + at + header_size)).map_err(super::io_text)?;
        read_exact(file, &mut system_header)?;
        // The resource fork's own header, when the system header says there is one.
        let (mut rsrc_size, mut rsrc_packed, mut rsrc_crc, mut rsrc_method, mut rsrc_iv) = (0u64, 0u64, 0u16, 0u8, 0u64);
        let mut skip = system_size;
        if system == 1 && be16(&system_header, 0) & 1 != 0 {
            let mut more = [0u8; 14];
            read_exact(file, &mut more)?;
            (rsrc_size, rsrc_packed, rsrc_crc, rsrc_method, rsrc_iv) =
                (u64::from(be32(&more, 0)), u64::from(be32(&more, 4)), be16(&more, 8), more[12], u64::from(more[13]));
            skip += 14 + rsrc_iv;
        }
        let body = at + header_size + skip;
        if body + rsrc_packed + data_packed > length {
            return Err("a StuffIt 5 entry runs past the end of the file".to_string());
        }
        let encrypted = flags & 0x20 != 0 || fixed[47] != 0;
        let forks = [
            (format!("{prefix}{name}.rsrc"), rsrc_method, rsrc_size, rsrc_packed, rsrc_crc, body, rsrc_size > 0, rsrc_iv != 0 || flags & 0x20 != 0),
            (format!("{prefix}{name}"), data_method, data_size, data_packed, data_crc, body + rsrc_packed, data_size > 0 || rsrc_size == 0, encrypted),
        ];
        for (entry_name, method, size, packed, crc, start, listed, locked) in forks {
            if !listed {
                continue;
            }
            file.seek(SeekFrom::Start(base + start)).map_err(super::io_text)?;
            let item = Item { name: entry_name, size, is_dir: false, last_modified: when.clone() };
            let mut member = open_member(file, packed, sit5_packing(method, locked), size, Check::Crc16(crc));
            let flow = visit(&item, &mut member)?;
            drop(member);
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
        at = body + rsrc_packed + data_packed;
    }
    Err("a StuffIt archive has too many entries".to_string())
}

/// Quake's PACK: a directory of 64-byte entries (a 56-byte name, an offset, a size).
pub(super) fn walk_pak(file: &mut File, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len();
    let mut head = [0u8; 12];
    read_exact(file, &mut head)?;
    if &head[..4] != b"PACK" {
        return Err("not a Quake PACK file".to_string());
    }
    let (directory, directory_len) = (u64::from(le32(&head, 4)), u64::from(le32(&head, 8)));
    if directory_len % 64 != 0 || directory + directory_len > length || directory_len / 64 > ENTRIES_MAX {
        return Err("the directory of this PACK file is not readable".to_string());
    }
    file.seek(SeekFrom::Start(directory)).map_err(super::io_text)?;
    let mut entries = vec![0u8; directory_len as usize];
    read_exact(file, &mut entries)?;
    for entry in entries.as_chunks::<64>().0 {
        let (offset, size) = (u64::from(le32(entry, 56)), u64::from(le32(entry, 60)));
        if offset + size > length {
            return Err("a PACK entry runs past the end of the file".to_string());
        }
        let item = Item { name: String::from_utf8_lossy(text_until_nul(&entry[..56])).into_owned(), size, is_dir: false, last_modified: None };
        file.seek(SeekFrom::Start(offset)).map_err(super::io_text)?;
        let mut member = open_member(file, size, Packing::Stored, size, Check::None);
        let flow = visit(&item, &mut member)?;
        drop(member);
        if let Flow::Stop = flow {
            return Ok(());
        }
    }
    Ok(())
}

/// Where the StuffIt archive of a self-extracting file starts: the first
/// StuffIt 1.x header (`SIT!`, `ST46`… and the `rLau` mark ten bytes in) or
/// StuffIt 5 mark after the program. Looked for through at most 128 MiB.
pub(super) fn find_sit(file: &mut File) -> Result<Option<u64>, String> {
    const SCAN_MAX: u64 = 128 * 1024 * 1024;
    const CHUNK: usize = 1024 * 1024;
    let mut position = 0u64;
    let mut carry: Vec<u8> = Vec::new();
    file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
    let mut chunk = vec![0u8; CHUNK];
    while position < SCAN_MAX {
        let read = file.read(&mut chunk).map_err(super::io_text)?;
        if read == 0 {
            break;
        }
        let mut window = std::mem::take(&mut carry);
        let window_start = position - window.len() as u64;
        window.extend_from_slice(&chunk[..read]);
        for index in 0..window.len().saturating_sub(21) {
            let here = &window[index..];
            if (here[10..14] == *b"rLau" && here[0] == b'S') || here.starts_with(b"StuffIt (c)1997") {
                return Ok(Some(window_start + index as u64));
            }
        }
        carry = window[window.len().saturating_sub(21)..].to_vec();
        position += read as u64;
    }
    Ok(None)
}

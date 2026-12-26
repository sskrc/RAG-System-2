//! NTFS: the boot sector, the master file table (its records with their update
//! sequences, attribute lists and runs), directory indexes, and a file's
//! unnamed `$DATA` stream: resident, in runs, sparse, LZNT1-compressed, or
//! compressed by Windows' overlay filter (WOF: the bytes are in the stream
//! `WofCompressedData`, in chunks of XPRESS or LZX).
//! Other named streams, reparse points and security descriptors are not read;
//! an encrypted file (EFS), and one that Data Deduplication or a WIM-backed
//! overlay keeps elsewhere, are listed and refused when read.
//!
//! The crate `ntfs` was weighed and not used: it does not read compressed
//! files, which a Windows volume holds often.

use super::{le16, le32, le64, read_at, unix_time, wim_codec, Disk, Refused, DEPTH_MAX, ENTRIES_MAX};
use crate::common::archive_stream::{Flow, Item, Visit};
use std::collections::HashSet;
use std::io::{Cursor, Read};

const ROOT_RECORD: u64 = 5;
/// The metafiles ($MFT, $Bitmap, ..) are the records below this.
const FIRST_USER_RECORD: u64 = 24;
const CLUSTER_MAX: u64 = 2 * 1024 * 1024;
const RECORD_MAX: u64 = 64 * 1024;
const INDEX_BLOCK_MAX: u64 = 1024 * 1024;
/// The most an attribute list or an index allocation may be (read whole).
const ATTRIBUTE_MAX: u64 = 256 * 1024 * 1024;
const EXTENSIONS_MAX: usize = 256;

const TYPE_ATTRIBUTE_LIST: u32 = 0x20;
const TYPE_DATA: u32 = 0x80;
const TYPE_REPARSE: u32 = 0xc0;
const TYPE_INDEX_ROOT: u32 = 0x90;
const TYPE_INDEX_ALLOCATION: u32 = 0xa0;
const TYPE_BITMAP: u32 = 0xb0;

const FLAG_COMPRESSED: u16 = 0x0001;
const FLAG_ENCRYPTED: u16 = 0x4000;

/// A stretch of an attribute's clusters: from `vcn`, `len` clusters, at `lcn` or a hole.
#[derive(Clone, Copy, Debug)]
struct NonResidentRun {
    vcn: u64,
    lcn: Option<u64>,
    len: u64,
}

#[derive(Clone, Debug, Default)]
struct Attribute {
    ty: u32,
    name: String,
    flags: u16,
    resident: Option<Vec<u8>>,
    runs: Vec<NonResidentRun>,
    start_vcn: u64,
    real: u64,
    init: u64,
    unit: u32,
}

struct Ntfs {
    cluster: u64,
    clusters: u64,
    record_size: u64,
    index_block: u64,
    mft: Vec<NonResidentRun>,
}

fn utf16le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    String::from_utf16_lossy(&units)
}

/// Puts back the bytes an update sequence replaced at the end of each 512-byte stride (the array's place and size are at bytes 4 and 6 of a `FILE` and an `INDX` record).
fn undo_fixups(record: &mut [u8]) -> Result<(), String> {
    let (array_at, count) = (usize::from(le16(record, 4)), usize::from(le16(record, 6)));
    let bad = || "a record of this NTFS volume is damaged".to_string();
    if count < 2 || array_at + count * 2 > record.len() {
        return Err(bad());
    }
    let number = [record[array_at], record[array_at + 1]];
    for index in 1..count {
        let end = index * 512;
        if end > record.len() {
            return Err(bad());
        }
        if record[end - 2..end] != number {
            return Err(bad());
        }
        let (from, to) = (array_at + index * 2, end - 2);
        record[to] = record[from];
        record[to + 1] = record[from + 1];
    }
    Ok(())
}

/// The runs of a run list, from the cluster `vcn`.
fn decode_runs(bytes: &[u8], mut vcn: u64, clusters: u64) -> Result<Vec<NonResidentRun>, String> {
    let bad = || "a run list of this NTFS volume is not readable".to_string();
    let mut runs = Vec::new();
    let mut at = 0usize;
    let mut lcn: i64 = 0;
    while at < bytes.len() && bytes[at] != 0 {
        let (length_size, offset_size) = (usize::from(bytes[at] & 0x0f), usize::from(bytes[at] >> 4));
        at += 1;
        if length_size == 0 || length_size > 8 || offset_size > 8 || at + length_size + offset_size > bytes.len() {
            return Err(bad());
        }
        let mut length = 0u64;
        for (index, byte) in bytes[at..at + length_size].iter().enumerate() {
            length |= u64::from(*byte) << (8 * index);
        }
        at += length_size;
        let mut offset = 0i64;
        if offset_size > 0 {
            for (index, byte) in bytes[at..at + offset_size].iter().enumerate() {
                offset |= i64::from(*byte) << (8 * index);
            }
            // Sign-extend.
            if bytes[at + offset_size - 1] & 0x80 != 0 && offset_size < 8 {
                offset |= -1i64 << (8 * offset_size);
            }
        }
        at += offset_size;
        let place = if offset_size == 0 {
            None
        } else {
            lcn = lcn.checked_add(offset).ok_or_else(bad)?;
            Some(u64::try_from(lcn).map_err(|_| bad())?)
        };
        if let Some(place) = place {
            if place.checked_add(length).is_none_or(|end| end > clusters) {
                return Err(bad());
            }
        }
        runs.push(NonResidentRun { vcn, lcn: place, len: length });
        vcn = vcn.checked_add(length).ok_or_else(bad)?;
    }
    Ok(runs)
}

/// The attributes of one record (`FILE`), with their values' places.
fn parse_attributes(record: &[u8], clusters: u64) -> Result<Vec<Attribute>, String> {
    let bad = || "an attribute of this NTFS volume is not readable".to_string();
    let mut at = usize::from(le16(record, 20));
    let used = (le32(record, 24) as usize).min(record.len());
    let mut out = Vec::new();
    while at + 16 <= used {
        let ty = le32(record, at);
        if ty == 0xffff_ffff {
            break;
        }
        let length = le32(record, at + 4) as usize;
        if length < 24 || at + length > used || !length.is_multiple_of(8) {
            return Err(bad());
        }
        let body = &record[at..at + length];
        let (non_resident, name_length, name_at, flags) = (body[8] != 0, usize::from(body[9]), usize::from(le16(body, 10)), le16(body, 12));
        let name = if name_length > 0 {
            body.get(name_at..name_at + name_length * 2).map(utf16le).ok_or_else(bad)?
        } else {
            String::new()
        };
        let mut attribute = Attribute { ty, name, flags, ..Default::default() };
        if non_resident {
            if body.len() < 64 {
                return Err(bad());
            }
            attribute.start_vcn = le64(body, 16);
            let runs_at = usize::from(le16(body, 32));
            attribute.unit = u32::from(le16(body, 34));
            attribute.real = le64(body, 48);
            attribute.init = le64(body, 56);
            let list = body.get(runs_at..).ok_or_else(bad)?;
            attribute.runs = decode_runs(list, attribute.start_vcn, clusters)?;
        } else {
            let (size, value_at) = (le32(body, 16) as usize, usize::from(le16(body, 20)));
            attribute.resident = Some(body.get(value_at..value_at + size).ok_or_else(bad)?.to_vec());
            attribute.real = size as u64;
            attribute.init = size as u64;
        }
        out.push(attribute);
        at += length;
    }
    Ok(out)
}

/// The segments of an attribute that spans records, as one: runs in order of their first cluster.
fn merge(attributes: Vec<Attribute>) -> Vec<Attribute> {
    let mut merged: Vec<Attribute> = Vec::new();
    for attribute in attributes {
        match merged.iter_mut().find(|other| other.ty == attribute.ty && other.name == attribute.name && other.resident.is_none() && attribute.resident.is_none()) {
            Some(other) => {
                if attribute.start_vcn == 0 {
                    other.real = attribute.real;
                    other.init = attribute.init;
                    other.unit = attribute.unit;
                    other.flags = attribute.flags;
                    other.start_vcn = 0;
                }
                other.runs.extend(attribute.runs);
            }
            None => merged.push(attribute),
        }
    }
    for attribute in &mut merged {
        attribute.runs.sort_by_key(|run| run.vcn);
    }
    merged
}

impl Ntfs {
    fn read_record(&self, disk: &mut impl Disk, number: u64) -> Result<Vec<u8>, String> {
        let offset = number.checked_mul(self.record_size).ok_or("a record number of this NTFS volume is too large")?;
        let mut record = vec![0u8; self.record_size as usize];
        read_runs(disk, &self.mft, self.cluster, offset, &mut record)?;
        if &record[..4] != b"FILE" {
            return Err("a record of this NTFS volume is not a file record".to_string());
        }
        undo_fixups(&mut record)?;
        Ok(record)
    }

    /// All the attributes of file `number`, those in extension records too.
    fn attributes(&self, disk: &mut impl Disk, number: u64) -> Result<(u16, Vec<Attribute>), String> {
        let record = self.read_record(disk, number)?;
        let flags = le16(&record, 22);
        let mut attributes = parse_attributes(&record, self.clusters)?;
        if let Some(list) = attributes.iter().find(|attribute| attribute.ty == TYPE_ATTRIBUTE_LIST).cloned() {
            let bytes = self.read_attribute(disk, &merge(vec![list]).remove(0), ATTRIBUTE_MAX)?;
            let mut seen = HashSet::from([number]);
            let mut at = 0usize;
            while at + 26 <= bytes.len() {
                let length = usize::from(le16(&bytes, at + 4));
                if length < 26 {
                    break;
                }
                let reference = le64(&bytes, at + 16) & 0x0000_ffff_ffff_ffff;
                if seen.insert(reference) {
                    if seen.len() > EXTENSIONS_MAX {
                        return Err("a file of this NTFS volume has too many extension records".to_string());
                    }
                    let extension = self.read_record(disk, reference)?;
                    attributes.extend(parse_attributes(&extension, self.clusters)?);
                }
                at += length;
            }
        }
        Ok((flags, merge(attributes)))
    }

    /// An attribute's bytes whole, at most `limit` of them.
    fn read_attribute(&self, disk: &mut impl Disk, attribute: &Attribute, limit: u64) -> Result<Vec<u8>, String> {
        if let Some(bytes) = &attribute.resident {
            return Ok(bytes.clone());
        }
        if attribute.real > limit {
            return Err("an attribute of this NTFS volume is too large".to_string());
        }
        let mut bytes = vec![0u8; attribute.real as usize];
        let mut stream = Stream::new(self, disk, attribute);
        stream.read_exact(&mut bytes).map_err(super::super::io_text)?;
        Ok(bytes)
    }
}

/// Fills `buf` from byte `offset` of the clusters the runs name.
fn read_runs(disk: &mut impl Disk, runs: &[NonResidentRun], cluster: u64, offset: u64, buf: &mut [u8]) -> Result<(), String> {
    let mut done = 0usize;
    let mut at = offset;
    while done < buf.len() {
        let vcn = at / cluster;
        let index = runs.partition_point(|run| run.vcn + run.len <= vcn);
        let run = runs.get(index).filter(|run| run.vcn <= vcn).ok_or("a read of this NTFS volume falls outside the file")?;
        let inside = at - run.vcn * cluster;
        let take = ((run.len * cluster - inside).min((buf.len() - done) as u64)) as usize;
        match run.lcn {
            Some(lcn) => {
                if !read_at(disk, lcn * cluster + inside, &mut buf[done..done + take]) {
                    return Err("this NTFS volume is shorter than it says".to_string());
                }
            }
            None => buf[done..done + take].fill(0),
        }
        done += take;
        at += take as u64;
    }
    Ok(())
}

/// The bytes of an LZNT1-compressed unit.
fn lznt1(packed: &[u8], out: &mut Vec<u8>, limit: usize) -> Result<(), String> {
    let bad = || "a compressed block of this NTFS volume is not readable".to_string();
    let mut at = 0usize;
    while at + 2 <= packed.len() && out.len() < limit {
        let header = u16::from_le_bytes([packed[at], packed[at + 1]]);
        if header == 0 {
            break;
        }
        let size = usize::from(header & 0x0fff) + 1;
        at += 2;
        let chunk = packed.get(at..at + size).ok_or_else(bad)?;
        at += size;
        if header & 0x8000 == 0 {
            out.extend_from_slice(chunk);
            continue;
        }
        let start = out.len();
        let mut index = 0usize;
        while index < chunk.len() {
            let tags = chunk[index];
            index += 1;
            for bit in 0..8 {
                if index >= chunk.len() {
                    break;
                }
                if tags & (1 << bit) == 0 {
                    out.push(chunk[index]);
                    index += 1;
                } else {
                    let pair = chunk.get(index..index + 2).ok_or_else(bad)?;
                    index += 2;
                    let phrase = usize::from(u16::from_le_bytes([pair[0], pair[1]]));
                    let position = out.len() - start;
                    let mut offset_bits = 4;
                    while (1usize << offset_bits) < position {
                        offset_bits += 1;
                    }
                    let length_bits = 16 - offset_bits;
                    let length = (phrase & ((1 << length_bits) - 1)) + 3;
                    let offset = (phrase >> length_bits) + 1;
                    if offset > position {
                        return Err(bad());
                    }
                    for _ in 0..length {
                        let byte = out[out.len() - offset];
                        out.push(byte);
                    }
                }
            }
            if out.len() - start > 4096 {
                return Err(bad());
            }
        }
    }
    Ok(())
}

/// A `$DATA` stream (or any attribute) read as bytes.
struct Stream<'a, D> {
    ntfs: &'a Ntfs,
    disk: &'a mut D,
    attribute: &'a Attribute,
    at: u64,
    /// The compression unit last decoded, and its bytes.
    unit_index: Option<u64>,
    unit_bytes: Vec<u8>,
}

impl<'a, D: Disk> Stream<'a, D> {
    fn new(ntfs: &'a Ntfs, disk: &'a mut D, attribute: &'a Attribute) -> Self {
        Self { ntfs, disk, attribute, at: 0, unit_index: None, unit_bytes: Vec::new() }
    }

    fn compressed(&self) -> bool {
        self.attribute.flags & FLAG_COMPRESSED != 0 && self.attribute.unit > 0 && self.attribute.unit <= 16
    }

    fn decode_unit(&mut self, index: u64) -> Result<(), String> {
        let (cluster, runs) = (self.ntfs.cluster, &self.attribute.runs);
        let clusters_per_unit = 1u64 << self.attribute.unit;
        let unit_bytes = (clusters_per_unit * cluster) as usize;
        let first = index * clusters_per_unit;
        // The stored clusters of the unit, in order (a hole is a cluster not stored).
        let mut stored: Vec<u8> = Vec::new();
        for vcn in first..first + clusters_per_unit {
            let at = runs.partition_point(|run| run.vcn + run.len <= vcn);
            if let Some(run) = runs.get(at).filter(|run| run.vcn <= vcn) {
                if let Some(lcn) = run.lcn {
                    let mut buffer = vec![0u8; cluster as usize];
                    if !read_at(self.disk, (lcn + (vcn - run.vcn)) * cluster, &mut buffer) {
                        return Err("this NTFS volume is shorter than it says".to_string());
                    }
                    stored.extend_from_slice(&buffer);
                }
            }
        }
        self.unit_bytes.clear();
        if stored.is_empty() {
            self.unit_bytes.resize(unit_bytes, 0);
        } else if stored.len() >= unit_bytes {
            self.unit_bytes = stored;
        } else {
            lznt1(&stored, &mut self.unit_bytes, unit_bytes)?;
            self.unit_bytes.resize(unit_bytes, 0);
        }
        self.unit_index = Some(index);
        Ok(())
    }
}

impl<D: Disk> Read for Stream<'_, D> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let other = std::io::Error::other;
        let attribute = self.attribute;
        let left = attribute.real.saturating_sub(self.at);
        let want = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX)).min(1 << 20);
        if want == 0 {
            return Ok(0);
        }
        if let Some(bytes) = &attribute.resident {
            let start = self.at as usize;
            let count = want.min(bytes.len().saturating_sub(start));
            buf[..count].copy_from_slice(&bytes[start..start + count]);
            self.at += count as u64;
            return Ok(count);
        }
        // Past the initialized size a file reads as zeros.
        if self.at >= attribute.init {
            let count = want;
            buf[..count].fill(0);
            self.at += count as u64;
            return Ok(count);
        }
        let want = want.min((attribute.init - self.at) as usize);
        let count = if self.compressed() {
            let unit_bytes = (1u64 << attribute.unit) * self.ntfs.cluster;
            let index = self.at / unit_bytes;
            if self.unit_index != Some(index) {
                self.decode_unit(index).map_err(other)?;
            }
            let inside = (self.at % unit_bytes) as usize;
            let count = want.min(self.unit_bytes.len() - inside);
            buf[..count].copy_from_slice(&self.unit_bytes[inside..inside + count]);
            count
        } else {
            read_runs(self.disk, &attribute.runs, self.ntfs.cluster, self.at, &mut buf[..want]).map_err(other)?;
            want
        };
        self.at += count as u64;
        Ok(count)
    }
}

const TAG_WOF: u32 = 0x8000_0017;
const TAG_DEDUP: u32 = 0x8000_0013;
const WOF_STREAM: &str = "WofCompressedData";

#[derive(Clone, Copy)]
enum WofCodec {
    Xpress,
    Lzx,
}

/// A file Windows' overlay filter compressed: its own stream is empty, and the
/// bytes are in chunks in another, each chunk one `chunk` of the file (the last
/// shorter), kept as is when it did not get smaller. The chunk table is the
/// start of every chunk but the first, relative to its own end.
struct Wof<'a, D> {
    stream: Stream<'a, D>,
    codec: WofCodec,
    chunk: u64,
    size: u64,
    /// The start of every chunk and the end of the last, from the end of the table.
    starts: Vec<u64>,
    table: u64,
    at: u64,
    index: Option<u64>,
    bytes: Vec<u8>,
}

impl<'a, D: Disk> Wof<'a, D> {
    fn open(ntfs: &'a Ntfs, disk: &'a mut D, stored: &'a Attribute, algorithm: u32, size: u64) -> Result<Self, String> {
        let bad = || "the compressed stream of this file is not readable".to_string();
        let (codec, chunk) = match algorithm {
            0 => (WofCodec::Xpress, 4096u64),
            1 => (WofCodec::Lzx, 32768),
            2 => (WofCodec::Xpress, 8192),
            3 => (WofCodec::Xpress, 16384),
            _ => return Err("this file is compressed by Windows with a method that is not read".to_string()),
        };
        let count = size.div_ceil(chunk);
        let wide = if size > u64::from(u32::MAX) { 8u64 } else { 4 };
        let table = count.saturating_sub(1).saturating_mul(wide);
        if table > stored.real || table > ATTRIBUTE_MAX {
            return Err(bad());
        }
        let mut stream = Stream::new(ntfs, disk, stored);
        let mut raw = vec![0u8; table as usize];
        stream.read_exact(&mut raw).map_err(|_| bad())?;
        let body = stored.real - table;
        let mut starts = vec![0u64];
        for entry in raw.chunks_exact(wide as usize) {
            starts.push(if wide == 8 { le64(entry, 0) } else { u64::from(le32(entry, 0)) });
        }
        starts.push(body);
        if starts.windows(2).any(|pair| pair[1] < pair[0]) || starts.last().is_some_and(|end| *end > body) {
            return Err(bad());
        }
        Ok(Self { stream, codec, chunk, size, starts, table, at: 0, index: None, bytes: Vec::new() })
    }

    fn load(&mut self, index: u64) -> Result<(), String> {
        let usize_ = (self.size - index * self.chunk).min(self.chunk);
        let (start, end) = (self.starts[index as usize], self.starts[index as usize + 1]);
        let mut packed = vec![0u8; (end - start) as usize];
        self.stream.at = self.table + start;
        self.stream.read_exact(&mut packed).map_err(|_| "the compressed stream of this file is cut short".to_string())?;
        self.bytes = if packed.len() as u64 == usize_ {
            packed
        } else if packed.len() as u64 > usize_ {
            return Err("a chunk of this file is larger than it says".to_string());
        } else {
            match self.codec {
                WofCodec::Xpress => wim_codec::xpress(&packed, usize_ as usize)?,
                WofCodec::Lzx => wim_codec::lzx(&packed, usize_ as usize, self.chunk.trailing_zeros())?,
            }
        };
        self.index = Some(index);
        Ok(())
    }
}

impl<D: Disk> Read for Wof<'_, D> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.size || buf.is_empty() {
            return Ok(0);
        }
        let index = self.at / self.chunk;
        if self.index != Some(index) {
            self.load(index).map_err(std::io::Error::other)?;
        }
        let inside = (self.at % self.chunk) as usize;
        let count = buf.len().min(self.bytes.len().saturating_sub(inside));
        if count == 0 {
            return Err(std::io::Error::other("a chunk of this file decodes to the wrong size"));
        }
        buf[..count].copy_from_slice(&self.bytes[inside..inside + count]);
        self.at += count as u64;
        Ok(count)
    }
}

/// A reader that fails with a message made when it was opened.
struct Failing(String);

impl Read for Failing {
    fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
        Err(std::io::Error::other(self.0.clone()))
    }
}

/// What the reparse point of a file says about where its bytes are: the WOF
/// algorithm, or a reason the bytes are not here.
enum Overlay {
    Wof(u32),
    Elsewhere(&'static str),
}

fn overlay(attributes: &[Attribute]) -> Option<Overlay> {
    let point = attributes.iter().find(|attribute| attribute.ty == TYPE_REPARSE)?.resident.as_ref()?;
    match point.get(..4).map(|tag| le32(tag, 0))? {
        TAG_WOF => {
            // Version and provider of the filter (2: file), then version and algorithm of the file provider.
            if point.len() >= 24 && le32(point, 8) == 1 && le32(point, 12) == 2 && le32(point, 16) == 1 {
                Some(Overlay::Wof(le32(point, 20)))
            } else {
                Some(Overlay::Elsewhere("this file is kept by a WIM-backed overlay (WOF), which is not read"))
            }
        }
        TAG_DEDUP => Some(Overlay::Elsewhere("this file is kept by Windows Data Deduplication, which is not read")),
        _ => None,
    }
}

/// One entry of a directory.
struct Entry {
    record: u64,
    name: String,
    is_dir: bool,
    size: u64,
    modified: Option<String>,
}

fn nt_time(ticks: u64) -> Option<String> {
    (ticks > 0).then(|| unix_time((ticks / 10_000_000) as i64 - 11_644_473_600)).flatten()
}

/// The entries of an index node, at `entries_at`, to `out`.
fn index_entries(node: &[u8], header_at: usize, out: &mut Vec<Entry>) -> Result<(), String> {
    let bad = || "a directory of this NTFS volume is not readable".to_string();
    let first = header_at + le32(node, header_at) as usize;
    let end = (header_at + le32(node, header_at + 4) as usize).min(node.len());
    let mut at = first;
    while at + 16 <= end {
        let length = usize::from(le16(node, at + 8));
        let key_length = usize::from(le16(node, at + 10));
        let flags = le16(node, at + 12);
        if length < 16 || at + length > end {
            return Err(bad());
        }
        // The last entry holds no name; it only points to a sub-node.
        if flags & 2 != 0 || key_length < 66 {
            break;
        }
        let key = node.get(at + 16..at + 16 + key_length).ok_or_else(bad)?;
        let name_length = usize::from(key[64]);
        let namespace = key[65];
        if namespace != 2 && 66 + name_length * 2 <= key.len() {
            let record = le64(node, at) & 0x0000_ffff_ffff_ffff;
            let is_dir = le32(key, 56) & 0x1000_0000 != 0;
            out.push(Entry {
                record,
                name: utf16le(&key[66..66 + name_length * 2]).replace('/', "_"),
                is_dir,
                size: if is_dir { 0 } else { le64(key, 48) },
                modified: nt_time(le64(key, 16)),
            });
            if out.len() > ENTRIES_MAX {
                return Err("a directory of this NTFS volume has too many files".to_string());
            }
        }
        at += length;
    }
    Ok(())
}

impl Ntfs {
    /// The entries of the directory `number`.
    fn directory(&self, disk: &mut impl Disk, attributes: &[Attribute]) -> Result<Vec<Entry>, String> {
        let bad = || "a directory of this NTFS volume is not readable".to_string();
        let root = attributes.iter().find(|attribute| attribute.ty == TYPE_INDEX_ROOT && attribute.name == "$I30").ok_or_else(bad)?;
        let root = root.resident.as_ref().filter(|bytes| bytes.len() >= 32).ok_or_else(bad)?;
        let mut entries = Vec::new();
        index_entries(root, 16, &mut entries)?;
        let (Some(allocation), block) = (attributes.iter().find(|attribute| attribute.ty == TYPE_INDEX_ALLOCATION && attribute.name == "$I30"), self.index_block) else { return Ok(entries) };
        let bitmap = attributes.iter().find(|attribute| attribute.ty == TYPE_BITMAP && attribute.name == "$I30").map(|attribute| self.read_attribute(disk, attribute, ATTRIBUTE_MAX)).transpose()?.unwrap_or_default();
        let blocks = allocation.real / block;
        let mut stream = Stream::new(self, disk, allocation);
        for index in 0..blocks {
            // A block the bitmap does not mark is free: what is left in it is old.
            if bitmap.get((index / 8) as usize).is_some_and(|byte| byte & (1 << (index % 8)) == 0) {
                continue;
            }
            let mut node = vec![0u8; block as usize];
            stream.at = index * block;
            stream.read_exact(&mut node).map_err(super::super::io_text)?;
            if &node[..4] != b"INDX" {
                continue;
            }
            undo_fixups(&mut node)?;
            index_entries(&node, 24, &mut entries)?;
        }
        Ok(entries)
    }
}

pub(super) fn walk_ntfs(disk: &mut impl Disk, prefix: &str, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let mut boot = [0u8; 512];
    if !read_at(disk, 0, &mut boot) || &boot[3..11] != b"NTFS    " {
        return Err("this image holds no NTFS volume".to_string());
    }
    let sector = u64::from(le16(&boot, 11));
    let per_cluster = match boot[13] {
        0 => return Err("this NTFS volume has a cluster size that is not read".to_string()),
        value if value > 0x80 => 1u64 << (256 - u32::from(value)),
        value => u64::from(value),
    };
    let cluster = sector * per_cluster;
    if !(512..=CLUSTER_MAX).contains(&cluster) || !sector.is_power_of_two() || !cluster.is_power_of_two() {
        return Err("this NTFS volume has a cluster size that is not read".to_string());
    }
    let sized = |value: u8| -> u64 { if (value as i8) < 0 { 1u64 << (-(value as i8)) } else { u64::from(value) * cluster } };
    let (record_size, index_block) = (sized(boot[0x40]), sized(boot[0x44]));
    if !(512..=RECORD_MAX).contains(&record_size) || !(512..=INDEX_BLOCK_MAX).contains(&index_block) {
        return Err("this NTFS volume has a record size that is not read".to_string());
    }
    let (total_sectors, mft_lcn) = (le64(&boot, 0x28), le64(&boot, 0x30));
    let clusters = total_sectors.saturating_mul(sector) / cluster;
    if mft_lcn >= clusters {
        return Err("the master file table of this NTFS volume lies outside it".to_string());
    }
    let mut ntfs = Ntfs { cluster, clusters, record_size, index_block, mft: vec![NonResidentRun { vcn: 0, lcn: Some(mft_lcn), len: 1.max(record_size.div_ceil(cluster)) }] };
    // Record 0 describes the table itself: its runs are where every other record is.
    let first = {
        let mut bytes = vec![0u8; record_size as usize];
        if !read_at(disk, mft_lcn * cluster, &mut bytes) || &bytes[..4] != b"FILE" {
            return Err("the master file table of this NTFS volume is not readable".to_string());
        }
        undo_fixups(&mut bytes)?;
        parse_attributes(&bytes, clusters)?
    };
    let table = first.iter().find(|attribute| attribute.ty == TYPE_DATA && attribute.name.is_empty() && attribute.resident.is_none()).ok_or("the master file table of this NTFS volume has no data")?;
    ntfs.mft = table.runs.clone();
    // The table's own attribute list may hold more of its runs.
    if let Ok((_, attributes)) = ntfs.attributes(disk, 0) {
        if let Some(full) = attributes.iter().find(|attribute| attribute.ty == TYPE_DATA && attribute.name.is_empty() && attribute.resident.is_none()) {
            ntfs.mft = full.runs.clone();
        }
    }

    let mut out: Vec<(String, Entry)> = Vec::new();
    let mut seen = HashSet::from([ROOT_RECORD]);
    let mut pending = vec![(ROOT_RECORD, String::new(), 0usize)];
    while let Some((record, path, depth)) = pending.pop() {
        if depth > DEPTH_MAX {
            continue;
        }
        let (_, attributes) = match ntfs.attributes(disk, record) {
            Ok(found) => found,
            // A directory that cannot be read leaves a hole, not a failure of the volume (the root is).
            Err(error) if record == ROOT_RECORD => return Err(error),
            Err(_) => continue,
        };
        let Ok(entries) = ntfs.directory(disk, &attributes) else {
            if record == ROOT_RECORD {
                return Err("the root directory of this NTFS volume is not readable".to_string());
            }
            continue;
        };
        for entry in entries {
            if record == ROOT_RECORD && entry.record < FIRST_USER_RECORD {
                continue;
            }
            let full = if path.is_empty() { entry.name.clone() } else { format!("{path}/{}", entry.name) };
            if entry.is_dir && seen.insert(entry.record) {
                pending.push((entry.record, full.clone(), depth + 1));
            }
            out.push((full, entry));
            if out.len() > ENTRIES_MAX {
                return Err("this volume has too many files".to_string());
            }
        }
    }
    out.sort_by(|left, right| left.0.cmp(&right.0));
    for (path, entry) in out {
        let name = format!("{prefix}{path}");
        if only.is_some_and(|wanted| wanted != name) {
            continue;
        }
        let item = Item { name, size: entry.size, is_dir: entry.is_dir, last_modified: entry.modified.clone() };
        let flow = if entry.is_dir || only.is_none() {
            visit(&item, &mut std::io::empty())?
        } else {
            match ntfs.attributes(disk, entry.record) {
                Ok((_, attributes)) => {
                    let data = attributes.iter().find(|attribute| attribute.ty == TYPE_DATA && attribute.name.is_empty());
                    let stored = attributes.iter().find(|attribute| attribute.ty == TYPE_DATA && attribute.name == WOF_STREAM);
                    match (data, overlay(&attributes), stored) {
                        (Some(data), Some(Overlay::Wof(algorithm)), Some(stored)) => match Wof::open(&ntfs, &mut *disk, stored, algorithm, data.real) {
                            Ok(mut wof) => visit(&item, &mut wof)?,
                            Err(error) => visit(&item, &mut Failing(error))?,
                        },
                        (Some(_), Some(Overlay::Wof(_)), None) => visit(&item, &mut Refused("this file's compressed stream (WOF) is missing"))?,
                        (_, Some(Overlay::Elsewhere(reason)), _) => visit(&item, &mut Refused(reason))?,
                        _ => match data {
                            Some(data) if data.flags & FLAG_ENCRYPTED != 0 => visit(&item, &mut Refused("this file is encrypted (EFS)"))?,
                            Some(data) => match data.resident.clone() {
                                Some(bytes) => visit(&item, &mut Cursor::new(bytes))?,
                                None => visit(&item, &mut Stream::new(&ntfs, &mut *disk, data))?,
                            },
                            None => visit(&item, &mut std::io::empty())?,
                        },
                    }
                }
                Err(_) => visit(&item, &mut Refused("the record of this file is not readable"))?,
            }
        };
        if let Flow::Stop = flow {
            return Ok(());
        }
    }
    Ok(())
}

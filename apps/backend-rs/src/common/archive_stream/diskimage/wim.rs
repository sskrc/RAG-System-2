//! A WIM (`.wim`, and the first part of a split `.swm`): the header, the XML
//! that names the images (the editions of a Windows install), each image's
//! metadata resource (its directory tree), and the file resources, which are
//! stored whole or in chunks of XPRESS or LZX.
//!
//! LZMS (what an `.esd` uses) is read ([`super::lzms`]), and so are solid
//! resources: several files compressed together, whose entries in the blob
//! table say where in the resource's decoded bytes each begins.
//!
//! Not read: the files of another part of a split WIM (the part says where it
//! is, but the other file is not opened); pipable WIMs.

use super::{le16, le32, le64, lzms, unix_time, wim_codec, ENTRIES_MAX, DEPTH_MAX};
use crate::common::archive_stream::{Cut, Flow, Item, Visit};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

const HEADER_SIZE: u64 = 208;
const FLAG_COMPRESSION: u32 = 0x2;
const FLAG_XPRESS: u32 = 0x2_0000;
const FLAG_LZX: u32 = 0x4_0000;
const FLAG_LZMS: u32 = 0x8_0000;
const RES_METADATA: u8 = 0x02;
const RES_COMPRESSED: u8 = 0x04;
const RES_SOLID: u8 = 0x10;
const BLOB_ENTRY: usize = 50;
const BLOBS_MAX: u64 = 4_000_000;
/// The size a blob table entry has in a solid run when it describes a resource, not a blob.
const SOLID_MAGIC: u64 = 0x1_0000_0000;
/// The header a solid resource begins with: its decoded size, chunk size and compression.
const SOLID_HEADER: u64 = 16;
const IMAGES_MAX: usize = 4096;
/// The most of the XML, the blob table and one metadata resource read whole.
const XML_MAX: u64 = 32 * 1024 * 1024;
const METADATA_MAX: u64 = 512 * 1024 * 1024;
const CHUNKS_MAX: u64 = 4_000_000;
const ATTRIBUTE_DIRECTORY: u32 = 0x10;
const ATTRIBUTE_REPARSE: u32 = 0x400;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Codec {
    Xpress,
    Lzx,
    Lzms,
}

#[derive(Clone, Copy, Debug)]
struct Settings {
    codec: Option<Codec>,
    chunk: u64,
}

/// A resource header: where a resource is, how big, and how it is stored. A
/// blob of a solid resource is the `want` bytes from `skip` of the resource's
/// decoded bytes (`offset` and `stored` then say where the chunks are, after
/// the resource's own header); `solid` has the compression that resource names.
#[derive(Clone, Copy, Debug)]
struct Resource {
    stored: u64,
    flags: u8,
    offset: u64,
    size: u64,
    skip: u64,
    want: u64,
    solid: Option<Settings>,
}

/// Whether a chunk size can be read: a power of two, up to a window of 2 MiB
/// for XPRESS and LZX, and up to 1 GiB for LZMS.
fn chunk_is_read(codec: Option<Codec>, chunk: u64) -> bool {
    match codec {
        None => true,
        Some(Codec::Lzms) => chunk.is_power_of_two() && (1 << 12..=1 << 30).contains(&chunk),
        Some(_) => chunk.is_power_of_two() && (1 << 15..=1 << 21).contains(&chunk),
    }
}

fn resource_at(bytes: &[u8], at: usize) -> Resource {
    let mut stored = [0u8; 8];
    stored[..7].copy_from_slice(&bytes[at..at + 7]);
    let size = le64(bytes, at + 16);
    Resource { stored: u64::from_le_bytes(stored), flags: bytes[at + 7], offset: le64(bytes, at + 8), size, skip: 0, want: size, solid: None }
}

/// A resource, read from its file chunk by chunk (or straight through when it is not compressed).
struct Blob<'a> {
    file: &'a mut File,
    settings: Settings,
    resource: Resource,
    /// Where each chunk lies in the file, and its end; empty when the resource is stored plain.
    chunks: Vec<(u64, u64)>,
    next: usize,
    /// Bytes of the first chunk that come before the blob, and bytes of the blob not yet given.
    lead: u64,
    left: u64,
    buffer: Vec<u8>,
    at: usize,
    plain_at: u64,
    budget: &'a mut u64,
    cut: &'a Cut,
}

impl<'a> Blob<'a> {
    fn open(file: &'a mut File, settings: Settings, resource: Resource, budget: &'a mut u64, cut: &'a Cut) -> Result<Self, String> {
        let solid = resource.solid.is_some();
        let settings = resource.solid.unwrap_or(settings);
        let mut blob = Blob { file, settings, resource, chunks: Vec::new(), next: 0, lead: 0, left: resource.want, buffer: Vec::new(), at: 0, plain_at: 0, budget, cut };
        if (resource.flags & RES_COMPRESSED == 0 && !solid) || resource.size == 0 || resource.want == 0 {
            return Ok(blob);
        }
        if settings.codec.is_none() {
            return Err("this WIM holds a compressed resource but names no compression".to_string());
        }
        let chunk = settings.chunk;
        let count = resource.size.div_ceil(chunk);
        if count > CHUNKS_MAX {
            return Err("a resource of this WIM has too many chunks".to_string());
        }
        if resource.skip.checked_add(resource.want).is_none_or(|end| end > resource.size) {
            return Err("a file of this WIM lies outside its resource".to_string());
        }
        // The table holds the start of every chunk but the first, relative to its own end;
        // in a solid resource it holds the size of every chunk, the first too.
        let wide = if solid || resource.size < 1 << 32 { 4u64 } else { 8 };
        let table_size = if solid { count } else { count - 1 } * wide;
        if table_size > resource.stored {
            return Err("the chunk table of this WIM is cut short".to_string());
        }
        let mut table = vec![0u8; table_size as usize];
        blob.file.seek(SeekFrom::Start(resource.offset)).map_err(super::super::io_text)?;
        blob.file.read_exact(&mut table).map_err(|_| "the chunk table of this WIM is cut short".to_string())?;
        let base = resource.offset + table_size;
        let body = resource.stored - table_size;
        let mut starts = vec![0u64];
        for entry in table.chunks_exact(wide as usize) {
            let value = if wide == 8 { le64(entry, 0) } else { u64::from(le32(entry, 0)) };
            // Sizes add up to where the next chunk starts.
            starts.push(if solid { starts.last().copied().unwrap_or(0).saturating_add(value) } else { value });
        }
        if solid {
            // One start too many: the first is 0 and each size adds the next, so the last is the end.
            starts.pop();
        }
        for (index, start) in starts.iter().enumerate() {
            let end = starts.get(index + 1).copied().unwrap_or(body);
            if end < *start || end > body {
                return Err("the chunk table of this WIM is not valid".to_string());
            }
            blob.chunks.push((base + start, base + end));
        }
        blob.next = (resource.skip / chunk) as usize;
        blob.lead = resource.skip % chunk;
        Ok(blob)
    }

    fn decode_next(&mut self) -> std::io::Result<()> {
        let other = |text: &str| std::io::Error::other(text.to_string());
        let chunk = self.settings.chunk;
        let done = self.next as u64 * chunk;
        let size = (self.resource.size - done).min(chunk);
        if *self.budget < size {
            self.cut.0.set(true);
            return Err(other("the WIM decodes to more than is read"));
        }
        *self.budget -= size;
        let (start, end) = self.chunks[self.next];
        let mut packed = vec![0u8; (end - start) as usize];
        self.file.seek(SeekFrom::Start(start))?;
        self.file.read_exact(&mut packed)?;
        self.buffer = if packed.len() as u64 == size {
            packed
        } else if packed.len() as u64 > size {
            return Err(other("a chunk of this WIM is larger than it says"));
        } else {
            match self.settings.codec {
                Some(Codec::Xpress) => wim_codec::xpress(&packed, size as usize),
                Some(Codec::Lzx) => wim_codec::lzx(&packed, size as usize, chunk.trailing_zeros()),
                Some(Codec::Lzms) => lzms::decompress(&packed, size as usize),
                None => Err("this WIM is compressed in a way that is not read".to_string()),
            }
            .map_err(std::io::Error::other)?
        };
        if self.buffer.len() as u64 != size {
            return Err(other("a chunk of this WIM decodes to the wrong size"));
        }
        self.at = std::mem::take(&mut self.lead) as usize;
        self.next += 1;
        Ok(())
    }
}

impl Read for Blob<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.chunks.is_empty() {
            // Stored plain.
            let left = self.resource.want.saturating_sub(self.plain_at);
            let take = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX));
            if take == 0 {
                return Ok(0);
            }
            self.file.seek(SeekFrom::Start(self.resource.offset + self.plain_at))?;
            let read = self.file.read(&mut buf[..take])?;
            self.plain_at += read as u64;
            return Ok(read);
        }
        if self.left == 0 {
            return Ok(0);
        }
        if self.at >= self.buffer.len() {
            if self.next >= self.chunks.len() {
                return Ok(0);
            }
            self.decode_next()?;
        }
        let count = buf.len().min(self.buffer.len() - self.at).min(usize::try_from(self.left).unwrap_or(usize::MAX));
        buf[..count].copy_from_slice(&self.buffer[self.at..self.at + count]);
        self.at += count;
        self.left -= count as u64;
        Ok(count)
    }
}

/// A resource read whole, at most `limit` bytes.
fn read_whole(file: &mut File, settings: Settings, resource: Resource, limit: u64, budget: &mut u64, cut: &Cut) -> Result<Vec<u8>, String> {
    if resource.size > limit {
        return Err("a table of this WIM is too large".to_string());
    }
    let mut bytes = Vec::with_capacity(resource.size.min(1 << 24) as usize);
    Blob::open(file, settings, resource, budget, cut)?.take(resource.size).read_to_end(&mut bytes).map_err(super::super::io_text)?;
    if bytes.len() as u64 != resource.size {
        return Err("a resource of this WIM is shorter than it says".to_string());
    }
    Ok(bytes)
}

/// The names of the images from the XML (`<IMAGE INDEX="1"><NAME>..`).
fn image_names(xml: &[u8]) -> HashMap<usize, String> {
    let mut names = HashMap::new();
    let units: Vec<u16> = xml.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
    let text = String::from_utf16_lossy(&units);
    let text = text.trim_start_matches('\u{feff}');
    let options = roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() };
    let Ok(document) = roxmltree::Document::parse_with_options(text, options) else { return names };
    for image in document.descendants().filter(|node| node.has_tag_name("IMAGE")) {
        let Some(index) = image.attribute("INDEX").and_then(|index| index.parse::<usize>().ok()) else { continue };
        let name = image.children().find(|node| node.has_tag_name("NAME")).and_then(|node| node.text()).unwrap_or("");
        if !name.is_empty() {
            names.insert(index, name.to_string());
        }
    }
    names
}

fn nt_time(ticks: u64) -> Option<String> {
    (ticks > 0).then(|| unix_time((ticks / 10_000_000) as i64 - 11_644_473_600)).flatten()
}

struct Entry {
    path: String,
    size: u64,
    is_dir: bool,
    modified: Option<String>,
    hash: Option<[u8; 20]>,
}

fn align8(value: u64) -> u64 {
    value.div_ceil(8) * 8
}

/// The directory tree of a metadata resource.
fn tree(meta: &[u8], blobs: &HashMap<[u8; 20], Resource>) -> Result<Vec<Entry>, String> {
    let bad = || "the directory tree of this WIM is not readable".to_string();
    if meta.len() < 8 {
        return Err(bad());
    }
    // The security descriptors come first; the root entry follows, on an 8-byte boundary.
    let security = u64::from(le32(meta, 0));
    let root_at = align8(if security < 8 { 8 } else { security });
    let len = meta.len() as u64;
    if root_at + 102 > len {
        return Err(bad());
    }
    let root_children = le64(meta, root_at as usize + 16);
    let mut out: Vec<Entry> = Vec::new();
    let mut pending: Vec<(u64, String, usize)> = vec![(root_children, String::new(), 0)];
    let mut seen = HashSet::new();
    while let Some((start, path, depth)) = pending.pop() {
        if start == 0 || depth > DEPTH_MAX || !seen.insert(start) {
            continue;
        }
        let mut at = start;
        loop {
            if at + 8 > len {
                return Err(bad());
            }
            let length = le64(meta, at as usize);
            if length == 0 {
                break;
            }
            let record = at as usize;
            let (attributes, subdir) = (le32(meta, record + 8), le64(meta, record + 16));
            if length < 102 || at.checked_add(length).is_none_or(|end| end > len) {
                return Err(bad());
            }
            let (streams, short_bytes, name_bytes) = (usize::from(le16(meta, record + 96)), u64::from(le16(meta, record + 98)), u64::from(le16(meta, record + 100)));
            if 102 + name_bytes > length || name_bytes % 2 == 1 {
                return Err(bad());
            }
            let name_units: Vec<u16> = meta[record + 102..record + 102 + name_bytes as usize].as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
            let name = String::from_utf16_lossy(&name_units).replace('/', "_");
            let _ = short_bytes;
            let main_hash: [u8; 20] = meta[record + 64..record + 84].try_into().map_err(|_| bad())?;
            let mut hash = main_hash;
            let mut next = at + align8(length);
            // The extra streams follow the entry; an unnamed one holds the data's hash when the main one is empty.
            for _ in 0..streams {
                if next + 38 > len {
                    return Err(bad());
                }
                let stream_length = align8(le64(meta, next as usize));
                if stream_length < 38 || next + stream_length > len {
                    return Err(bad());
                }
                let unnamed = le16(meta, next as usize + 36) == 0;
                if unnamed && main_hash == [0u8; 20] {
                    hash = meta[next as usize + 16..next as usize + 36].try_into().map_err(|_| bad())?;
                }
                next += stream_length;
            }
            let is_dir = attributes & ATTRIBUTE_DIRECTORY != 0;
            let full = if path.is_empty() { name } else { format!("{path}/{name}") };
            let data = (!is_dir && attributes & ATTRIBUTE_REPARSE == 0 && hash != [0u8; 20]).then_some(hash);
            let size = data.and_then(|hash| blobs.get(&hash)).map_or(0, |resource| resource.want);
            if is_dir && subdir != 0 {
                pending.push((subdir, full.clone(), depth + 1));
            }
            out.push(Entry { path: full, size, is_dir, modified: nt_time(le64(meta, record + 56)), hash: data });
            if out.len() > ENTRIES_MAX {
                return Err("this image has too many files".to_string());
            }
            at = next;
        }
    }
    Ok(out)
}

/// The solid resources named by the entries (from the start of a run to its end): each begins with a
/// header that says its decoded size, its chunk size and how it is compressed.
fn solid_resources(file: &mut File, entries: &[&[u8]], total: u64) -> Result<Vec<(Resource, Settings)>, String> {
    let io = super::super::io_text;
    let mut out = Vec::new();
    for entry in entries {
        let resource = resource_at(entry, 0);
        if resource.flags & RES_SOLID == 0 {
            break;
        }
        if resource.size != SOLID_MAGIC {
            continue;
        }
        if out.len() >= IMAGES_MAX || resource.stored < SOLID_HEADER || resource.offset.checked_add(resource.stored).is_none_or(|end| end > total) {
            return Err("a solid resource of this WIM is not readable".to_string());
        }
        let mut header = [0u8; SOLID_HEADER as usize];
        file.seek(SeekFrom::Start(resource.offset)).map_err(io)?;
        file.read_exact(&mut header).map_err(|_| "a solid resource of this WIM is cut short".to_string())?;
        let (size, chunk) = (le64(&header, 0), u64::from(le32(&header, 8)));
        let codec = match le32(&header, 12) {
            1 => Codec::Xpress,
            2 => Codec::Lzx,
            3 => Codec::Lzms,
            _ => return Err("a solid resource of this WIM is compressed in a way that is not read".to_string()),
        };
        if !chunk_is_read(Some(codec), chunk) {
            return Err("a solid resource of this WIM has a chunk size that is not read".to_string());
        }
        out.push((Resource { stored: resource.stored - SOLID_HEADER, flags: RES_COMPRESSED | RES_SOLID, offset: resource.offset + SOLID_HEADER, size, skip: 0, want: size, solid: None }, Settings { codec: Some(codec), chunk }));
    }
    Ok(out)
}

pub(super) fn walk_wim(file: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let io = super::super::io_text;
    let mut budget = budget;
    let mut header = [0u8; HEADER_SIZE as usize];
    file.seek(SeekFrom::Start(0)).map_err(io)?;
    file.read_exact(&mut header).map_err(|_| "this is not a WIM".to_string())?;
    if &header[..8] == b"WLPWM\0\0\0" {
        return Err("a pipable WIM is not read".to_string());
    }
    if &header[..8] != b"MSWIM\0\0\0" || u64::from(le32(&header, 8)) != HEADER_SIZE {
        return Err("this is not a WIM".to_string());
    }
    let flags = le32(&header, 16);
    let chunk = u64::from(le32(&header, 20));
    let (part, images) = (le16(&header, 40), le32(&header, 44) as usize);
    if part > 1 {
        return Err("this is a later part of a split WIM; open the first part".to_string());
    }
    if images > IMAGES_MAX {
        return Err("this WIM has too many images".to_string());
    }
    let codec = if flags & FLAG_COMPRESSION == 0 {
        None
    } else if flags & FLAG_XPRESS != 0 {
        Some(Codec::Xpress)
    } else if flags & FLAG_LZX != 0 {
        Some(Codec::Lzx)
    } else if flags & FLAG_LZMS != 0 {
        Some(Codec::Lzms)
    } else {
        return Err("this WIM is compressed in a way that is not read".to_string());
    };
    if !chunk_is_read(codec, chunk) {
        return Err("this WIM has a chunk size that is not read".to_string());
    }
    let settings = Settings { codec, chunk };
    let total = file.seek(SeekFrom::End(0)).map_err(io)?;
    let inside = |resource: &Resource| resource.offset.checked_add(resource.stored).is_some_and(|end| end <= total);

    // The blob table: where every file's bytes are, by their SHA-1.
    let table_resource = resource_at(&header, 48);
    if !inside(&table_resource) || table_resource.size / BLOB_ENTRY as u64 > BLOBS_MAX {
        return Err("the blob table of this WIM is not readable".to_string());
    }
    let table = read_whole(file, settings, table_resource, XML_MAX.max(BLOBS_MAX * BLOB_ENTRY as u64), &mut budget, cut)?;
    let mut blobs: HashMap<[u8; 20], Resource> = HashMap::new();
    let mut metadata: Vec<Resource> = Vec::new();
    let entries: Vec<&[u8]> = table.as_chunks::<BLOB_ENTRY>().0.iter().map(|entry| entry.as_slice()).collect();
    // The solid resources of the run of entries being read, in order.
    let mut solids: Vec<(Resource, Settings)> = Vec::new();
    let mut in_run = false;
    for (index, entry) in entries.iter().enumerate() {
        let resource = resource_at(entry, 0);
        if resource.flags & RES_SOLID != 0 {
            if !in_run {
                in_run = true;
                solids = solid_resources(file, &entries[index..], total)?;
            }
            // An entry of the size SOLID_MAGIC is a resource (already read); another is a blob in them.
            if resource.size == SOLID_MAGIC || le16(entry, 24) > 1 {
                continue;
            }
            // The offset counts through the resources of the run, one after another.
            let (mut offset, want) = (resource.offset, resource.stored);
            for (whole, settings) in &solids {
                if offset.checked_add(want).is_some_and(|end| end <= whole.size) {
                    let hash: [u8; 20] = entry[30..50].try_into().map_err(|_| "the blob table of this WIM is not readable".to_string())?;
                    blobs.insert(hash, Resource { skip: offset, want, solid: Some(*settings), ..*whole });
                    break;
                }
                offset = offset.saturating_sub(whole.size);
            }
            continue;
        }
        in_run = false;
        if resource.flags & RES_METADATA != 0 {
            metadata.push(resource);
        } else if le16(entry, 24) <= 1 && inside(&resource) {
            let hash: [u8; 20] = entry[30..50].try_into().map_err(|_| "the blob table of this WIM is not readable".to_string())?;
            blobs.insert(hash, resource);
        }
    }
    let xml_resource = resource_at(&header, 72);
    let names = if xml_resource.size > 0 && inside(&xml_resource) {
        read_whole(file, settings, xml_resource, XML_MAX, &mut budget, cut).map(|xml| image_names(&xml)).unwrap_or_default()
    } else {
        HashMap::new()
    };
    let count = images.min(metadata.len());
    if count == 0 {
        return Err("this WIM holds no image".to_string());
    }
    for (index, resource) in metadata.iter().take(count).enumerate() {
        if !inside(resource) {
            return Err("an image of this WIM lies outside it".to_string());
        }
        let prefix = if count > 1 {
            let number = index + 1;
            match names.get(&number) {
                Some(name) => format!("{number} {}/", name.replace('/', "_")),
                None => format!("{number}/"),
            }
        } else {
            String::new()
        };
        let meta = read_whole(file, settings, *resource, METADATA_MAX, &mut budget, cut)?;
        let mut entries = tree(&meta, &blobs)?;
        entries.sort_by(|left, right| left.path.cmp(&right.path));
        for entry in entries {
            let name = format!("{prefix}{}", entry.path);
            if only.is_some_and(|wanted| wanted != name) {
                continue;
            }
            let item = Item { name, size: entry.size, is_dir: entry.is_dir, last_modified: entry.modified.clone() };
            let flow = match (only, entry.hash.and_then(|hash| blobs.get(&hash).copied())) {
                (Some(_), Some(resource)) => {
                    let mut blob = Blob::open(file, settings, resource, &mut budget, cut)?;
                    visit(&item, &mut blob)?
                },
                (Some(_), None) if entry.hash.is_some() => return Err("this file's bytes are in another part of the split WIM".to_string()),
                _ => visit(&item, &mut std::io::empty())?,
            };
            if let Flow::Stop = flow {
                return Ok(());
            }
        }
    }
    Ok(())
}

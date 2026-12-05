//! A macOS installer package (`.pkg`, a flat package is a xar) and the
//! `pbzx` stream its payload may be in.
//!
//! A xar is a small header, a zlib-compressed table of contents (XML), then
//! the heap the files' bytes are in. The table gives each file's place in the
//! heap, its size and how it is encoded. A component's `Payload` and
//! `Scripts` are cpio archives (gzip, bzip2, xz or pbzx on top), listed as
//! `<component>/Payload/...` the way a deb lists its tars.

use super::{decode, read_exact, read_or_end, Codec, Cut, Flow, Item, Visit};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// The most a table of contents may hold, compressed and decompressed.
const TOC_MAX: u64 = 64 * 1024 * 1024;
const FILES_MAX: usize = 200_000;
/// The most one pbzx chunk may be, compressed or not.
const PBZX_CHUNK_MAX: u64 = 64 * 1024 * 1024;

/// A stream of `pbzx` chunks (a header, then for each chunk its flags, its
/// length and the bytes, xz or plain), read as the one stream they are.
pub(super) struct Pbzx<R> {
    inner: R,
    started: bool,
    chunk: Vec<u8>,
    at: usize,
}

impl<R: Read> Pbzx<R> {
    pub(super) fn new(inner: R) -> Self {
        Self { inner, started: false, chunk: Vec::new(), at: 0 }
    }

    fn invalid(words: &str) -> std::io::Error {
        std::io::Error::new(std::io::ErrorKind::InvalidData, words.to_string())
    }

    fn next_chunk(&mut self) -> std::io::Result<bool> {
        if !self.started {
            let mut head = [0u8; 12];
            self.inner.read_exact(&mut head)?;
            if &head[..4] != b"pbzx" {
                return Err(Self::invalid("not a pbzx stream"));
            }
            self.started = true;
        }
        let mut head = [0u8; 16];
        let mut filled = 0;
        while filled < head.len() {
            let read = self.inner.read(&mut head[filled..])?;
            if read == 0 {
                return if filled == 0 { Ok(false) } else { Err(std::io::ErrorKind::UnexpectedEof.into()) };
            }
            filled += read;
        }
        let length = u64::from_be_bytes(head[8..16].try_into().unwrap_or_default());
        if length > PBZX_CHUNK_MAX {
            return Err(Self::invalid("a pbzx chunk is too large"));
        }
        let mut packed = vec![0u8; length as usize];
        self.inner.read_exact(&mut packed)?;
        self.chunk.clear();
        self.at = 0;
        if packed.starts_with(&[0xfd, b'7', b'z', b'X', b'Z', 0]) {
            let mut xz = lzma_rust2_xz::XzReader::new_mem_limit(std::io::Cursor::new(packed), true, 64 * 1024);
            std::io::copy(&mut Read::take(&mut xz, PBZX_CHUNK_MAX + 1), &mut self.chunk)?;
            if self.chunk.len() as u64 > PBZX_CHUNK_MAX {
                return Err(Self::invalid("a pbzx chunk decodes to too much"));
            }
        } else {
            self.chunk = packed;
        }
        Ok(true)
    }
}

impl<R: Read> Read for Pbzx<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        while self.at >= self.chunk.len() {
            if !self.next_chunk()? {
                return Ok(0);
            }
        }
        let count = buf.len().min(self.chunk.len() - self.at);
        buf[..count].copy_from_slice(&self.chunk[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

/// One file of the table of contents.
struct Listed {
    path: String,
    is_dir: bool,
    offset: u64,
    length: u64,
    size: u64,
    style: String,
}

fn child_text<'a>(node: roxmltree::Node<'a, 'a>, name: &str) -> Option<&'a str> {
    node.children().find(|child| child.has_tag_name(name)).and_then(|child| child.text())
}

fn collect(node: roxmltree::Node<'_, '_>, prefix: &str, out: &mut Vec<Listed>) -> Result<(), String> {
    for file in node.children().filter(|child| child.has_tag_name("file")) {
        if out.len() >= FILES_MAX {
            return Err("this package has too many files".to_string());
        }
        let name = child_text(file, "name").unwrap_or("").replace('/', "_");
        let path = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
        let is_dir = child_text(file, "type") == Some("directory");
        let data = file.children().find(|child| child.has_tag_name("data"));
        let number = |name: &str| data.and_then(|data| child_text(data, name)).and_then(|text| text.trim().parse::<u64>().ok()).unwrap_or(0);
        let style = data
            .and_then(|data| data.children().find(|child| child.has_tag_name("encoding")))
            .and_then(|encoding| encoding.attribute("style"))
            .unwrap_or("application/octet-stream")
            .to_string();
        out.push(Listed { path: path.clone(), is_dir, offset: number("offset"), length: number("length"), size: number("size"), style });
        collect(file, &path, out)?;
    }
    Ok(())
}

/// What a file's bytes are decoded with, by the table's encoding.
fn heap_reader<'a>(file: &'a mut File, start: u64, entry: &Listed) -> Result<Box<dyn Read + 'a>, String> {
    file.seek(SeekFrom::Start(start + entry.offset)).map_err(super::io_text)?;
    let raw = Read::take(file, entry.length);
    let plain: Box<dyn Read + 'a> = if entry.style.contains("gzip") {
        Box::new(flate2::read::ZlibDecoder::new(raw))
    } else if entry.style.contains("bzip2") {
        Box::new(bzip2::read::BzDecoder::new(raw))
    } else if entry.style.contains("octet-stream") || entry.style.is_empty() {
        Box::new(raw)
    } else {
        return Err(format!("{}: the package encodes a file as {}", crate::common::archive::ARCHIVE_UNSUPPORTED_METHOD, entry.style));
    };
    Ok(Box::new(Read::take(plain, entry.size)))
}

/// The cpio inside a component's `Payload` or `Scripts`; `None` if its bytes are not one.
fn walk_component(reader: Box<dyn Read + '_>, prefix: &str, budget: u64, cut: &Cut, visit: Visit) -> Result<Option<Flow>, String> {
    let mut reader = reader;
    let mut sniff = [0u8; 6];
    if !read_or_end(&mut reader, &mut sniff)? {
        return Ok(None);
    }
    let chained = (&sniff[..]).chain(reader);
    let codec = match &sniff {
        [0x1f, 0x8b, ..] => Some(Codec::Gzip),
        [b'B', b'Z', b'h', ..] => Some(Codec::Bzip2),
        [0xfd, b'7', b'z', b'X', b'Z', _] => Some(Codec::Xz),
        [b'p', b'b', b'z', b'x', ..] => Some(Codec::Pbzx),
        b"070701" | b"070702" | b"070707" => None,
        _ => return Ok(None),
    };
    let mut decoded = decode(codec, chained, budget, cut)?;
    let mut stopped = false;
    let mut prefixed = |item: &Item, entry: &mut dyn Read| -> Result<Flow, String> {
        if item.name.is_empty() {
            return Ok(Flow::Next);
        }
        let item = Item { name: format!("{prefix}/{}", item.name), size: item.size, is_dir: item.is_dir, last_modified: item.last_modified.clone() };
        let flow = visit(&item, entry)?;
        stopped = matches!(flow, Flow::Stop);
        Ok(flow)
    };
    super::walk_cpio(&mut decoded, &mut prefixed)?;
    Ok(Some(if stopped { Flow::Stop } else { Flow::Next }))
}

/// The files of a xar, and what is in the cpio payloads of its components.
pub(super) fn walk_xar(file: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let mut head = [0u8; 28];
    read_exact(file, &mut head)?;
    if &head[..4] != b"xar!" {
        return Err("not a xar archive".to_string());
    }
    let header_size = u64::from(u16::from_be_bytes([head[4], head[5]]));
    let toc_packed = u64::from_be_bytes(head[8..16].try_into().unwrap_or_default());
    let toc_size = u64::from_be_bytes(head[16..24].try_into().unwrap_or_default());
    if toc_packed > TOC_MAX || toc_size > TOC_MAX || header_size < 28 {
        return Err("the table of contents of this package is not readable".to_string());
    }
    file.seek(SeekFrom::Start(header_size)).map_err(super::io_text)?;
    let mut toc = String::new();
    flate2::read::ZlibDecoder::new(Read::take(&mut *file, toc_packed))
        .take(toc_size)
        .read_to_string(&mut toc)
        .map_err(|error| format!("the table of contents of this package is not readable: {error}"))?;
    let options = roxmltree::ParsingOptions { allow_dtd: false, nodes_limit: 4_000_000, ..Default::default() };
    let document = roxmltree::Document::parse_with_options(&toc, options).map_err(|error| error.to_string())?;
    let table = document.descendants().find(|node| node.has_tag_name("toc")).ok_or("this package has no table of contents")?;
    let mut files = Vec::new();
    collect(table, "", &mut files)?;
    let heap = header_size + toc_packed;
    for entry in &files {
        let last = entry.path.rsplit('/').next().unwrap_or("");
        let component = !entry.is_dir && (last == "Payload" || last == "Scripts");
        if component {
            // Only the cpio's members are listed, as `Payload/...`; a payload
            // that is not a cpio is the file itself.
            if let Some(wanted) = only {
                if !wanted.starts_with(&format!("{}/", entry.path)) && wanted != entry.path {
                    continue;
                }
            }
            let reader = heap_reader(file, heap, entry)?;
            match walk_component(reader, &entry.path, budget, cut, &mut *visit)? {
                Some(Flow::Stop) => return Ok(()),
                Some(Flow::Next) => continue,
                None => {}
            }
        }
        if only.is_some_and(|wanted| wanted != entry.path) {
            continue;
        }
        let item = Item { name: entry.path.clone(), size: if entry.is_dir { 0 } else { entry.size }, is_dir: entry.is_dir, last_modified: None };
        if entry.is_dir {
            if let Flow::Stop = visit(&item, &mut std::io::empty())? {
                return Ok(());
            }
            continue;
        }
        // The file's bytes are decoded only if the visitor reads them.
        let mut data = super::Deferred::new(|| heap_reader(&mut *file, heap, entry).map_err(std::io::Error::other));
        if let Flow::Stop = visit(&item, &mut data)? {
            return Ok(());
        }
    }
    Ok(())
}

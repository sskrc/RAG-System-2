//! The one way this crate opens a 7z (security-review-2026-10-10.md SD-2).
//!
//! `sevenz-rust2` believes what the file declares. When the header is
//! compressed ("encoded") it decompresses it into a `Vec`, as far as the file
//! says it unpacks to - a u64 the file chooses - and it allocates a coder's
//! dictionary at the size the coder's properties say, up to 4 GiB, and fills it
//! with zeros. A 7z of a few KB can say "my header unpacks to 40 GB, with a 4 GiB
//! dictionary". Opening it, to list it or to preview one entry, ran the whole
//! backend (Web, WebDAV and FUSE in one process) out of memory.
//!
//! So nothing opens a 7z before its declarations have been read here, with the
//! limits of this module, and what is read is exactly what the crate would
//! believe:
//!
//! - [`read`]: before the crate reads the archive, the start header and the
//!   first (encoded) header are parsed here. The size of the next header, the
//!   size the encoded header unpacks to ([`MAX_HEADER_BYTES`]) and the memory
//!   each of its coders asks for ([`MAX_CODER_MEMORY`]) are checked.
//!   Then the header itself, plain or unpacked here, is read as far as its
//!   counts: the crate allocates by what the header declares (an entry of 96 B
//!   for each file, and as much again for the streams and folders), and bounds
//!   a count only by the length of the header, so 32 MiB of header can ask for
//!   3 GiB (security-review-2026-10-12.md SE-65). The entries ([`MAX_ENTRIES`])
//!   and everything the crate allocates for the header ([`MAX_HEADER_MEMORY`])
//!   are bounded here.
//! - [`check_block`]: before one block of the archive is decoded (to extract
//!   an entry), the memory its coders ask for is checked the same way.
//!
//! A start header of zeros (an archive whose writer never finished) is not
//! opened: the crate then searches the last megabyte for something that looks
//! like a header and decodes every candidate.

use std::io::{Read, Seek, SeekFrom};

use std::mem::size_of;

use lzma_rust2::{Lzma2Reader, LzmaReader};
use sevenz_rust2::{Archive, ArchiveEntry, Block, Coder as CrateCoder, Password};

use super::zip_open;

/// The most the next header may take in the file, and the most an encoded
/// header may unpack to.
pub const MAX_HEADER_BYTES: u64 = 32 * 1024 * 1024;
/// The most memory one coder may ask for: a LZMA or LZMA2 dictionary, or the
/// model of PPMd. 7-Zip's own best compression uses a dictionary of 64 MiB.
pub const MAX_CODER_MEMORY: u64 = 64 * 1024 * 1024;
/// The most an encoded header may unpack to when this module cannot unpack it
/// itself to read what it declares (a method other than LZMA, LZMA2 and copy).
pub const MAX_UNREAD_HEADER_BYTES: u64 = 1024 * 1024;
/// The most entries (files and directories), folders and sub-streams a 7z may
/// declare: the same as a zip ([`zip_open::MAX_ENTRIES`]).
pub const MAX_ENTRIES: u64 = zip_open::MAX_ENTRIES;
/// The most memory the crate may allocate for what a header declares, by the
/// costs below. A 7z of [`MAX_ENTRIES`] files that are each a folder of their
/// own (`-ms=off`) fits.
pub const MAX_HEADER_MEMORY: u64 = 128 * 1024 * 1024;

/// What the crate allocates for each file: its `ArchiveEntry`, its slot in
/// the stream map, and the allocation of its name.
const ENTRY_COST: u64 = (size_of::<ArchiveEntry>() + 16 + 32) as u64;
/// ... for each folder (the crate calls it a block).
const FOLDER_COST: u64 = (size_of::<Block>() + 16) as u64;
/// ... for each coder, and the copy of it this module keeps while it reads.
const CODER_COST: u64 = (size_of::<CrateCoder>() + 64) as u64;
/// ... for each input or output stream of a folder (its size, its bind pair).
const STREAM_COST: u64 = 32;
/// ... for each sub-stream (its size, its digest, the digest it is read with).
const SUB_STREAM_COST: u64 = 32;
/// ... for each pack stream (its size, its digest, its offset).
const PACK_COST: u64 = 32;

const SIGNATURE: [u8; 6] = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
const SIGNATURE_HEADER_LEN: u64 = 32;
const ENCODED_HEADER: u8 = 0x17;
const K_END: u8 = 0x00;
const K_HEADER: u8 = 0x01;
const K_ARCHIVE_PROPERTIES: u8 = 0x02;
const K_ADDITIONAL_STREAMS_INFO: u8 = 0x03;
const K_MAIN_STREAMS_INFO: u8 = 0x04;
const K_FILES_INFO: u8 = 0x05;
const K_PACK_INFO: u8 = 0x06;
const K_UNPACK_INFO: u8 = 0x07;
const K_SUB_STREAMS_INFO: u8 = 0x08;
const K_SIZE: u8 = 0x09;
const K_CRC: u8 = 0x0A;
const K_FOLDER: u8 = 0x0B;
const K_CODERS_UNPACK_SIZE: u8 = 0x0C;
const K_NUM_UNPACK_STREAM: u8 = 0x0D;
/// The most coders a block may chain (the crate allows 32).
const MAX_CODERS: u64 = 32;

const METHOD_COPY: &[u8] = &[0x00];
const METHOD_LZMA: &[u8] = &[0x03, 0x01, 0x01];
const METHOD_LZMA2: &[u8] = &[0x21];
const METHOD_PPMD: &[u8] = &[0x03, 0x04, 0x01];

/// The archive in `reader`, read by the crate once its start header and its
/// encoded header have been checked here.
pub fn read<R: Read + Seek>(reader: &mut R) -> Result<Archive, String> {
    check_headers(reader)?;
    Archive::read(reader, &Password::empty()).map_err(|error| error.to_string())
}

/// Whether decoding `block_index` of `archive` stays within the memory limit.
pub fn check_block(archive: &Archive, block_index: usize) -> Result<(), String> {
    let block: &Block = archive.blocks.get(block_index).ok_or("no such block in the 7z")?;
    if block.coders.len() as u64 > MAX_CODERS {
        return Err("the 7z chains too many coders".to_string());
    }
    for (index, coder) in block.coders.iter().enumerate() {
        coder_within_limit(coder.encoder_method_id(), coder.properties(), block.get_unpack_size_at_index(index))?;
    }
    Ok(())
}

fn check_headers<R: Read + Seek>(reader: &mut R) -> Result<(), String> {
    let io = |error: std::io::Error| error.to_string();
    let len = reader.seek(SeekFrom::End(0)).map_err(io)?;
    reader.seek(SeekFrom::Start(0)).map_err(io)?;
    let mut head = [0u8; SIGNATURE_HEADER_LEN as usize];
    if reader.read_exact(&mut head).is_err() || head[..6] != SIGNATURE {
        // Not a 7z the crate will read either; it says why.
        return Ok(());
    }
    let start_crc = u32::from_le_bytes([head[8], head[9], head[10], head[11]]);
    let start = &head[12..32];
    if start_crc == 0 && start.iter().all(|byte| *byte == 0) {
        return Err("the 7z was never finished (its start header is empty); it is not opened".to_string());
    }
    let next_offset = u64::from_le_bytes(start[0..8].try_into().expect("8 bytes"));
    let next_size = u64::from_le_bytes(start[8..16].try_into().expect("8 bytes"));
    if next_size == 0 {
        return Ok(());
    }
    if next_size > MAX_HEADER_BYTES {
        return Err(format!(
            "the 7z's header is {next_size} bytes; more than {MAX_HEADER_BYTES} are not opened"
        ));
    }
    let Some(position) = SIGNATURE_HEADER_LEN.checked_add(next_offset).filter(|at| at.saturating_add(next_size) <= len)
    else {
        // The crate refuses a header outside the file.
        return Ok(());
    };
    reader.seek(SeekFrom::Start(position)).map_err(io)?;
    let mut header = vec![0u8; next_size as usize];
    reader.read_exact(&mut header).map_err(io)?;
    if header[0] == K_HEADER {
        // A plain header is at most MAX_HEADER_BYTES, and the crate bounds
        // what it declares by its length only: its counts are read here.
        return check_declared(&header);
    }
    if header[0] != ENCODED_HEADER {
        // The crate refuses it; it says why.
        return Ok(());
    }
    let streams = parse_streams_info(&mut Cursor::new(&header[1..]), &mut Budget::default(), false)
        .map_err(|error| refusal("encoded header", error))?;
    // The crate decodes the first folder of the first pack stream.
    let folder = streams.folders.first().ok_or("the 7z's encoded header names no folder")?;
    let unpack = folder.unpack_size();
    if unpack > MAX_HEADER_BYTES {
        return Err(format!(
            "the 7z's header unpacks to {unpack} bytes; more than {MAX_HEADER_BYTES} are not opened"
        ));
    }
    // The crate decodes an encoded header with a coder that has one input and
    // one output, and takes the size a coder unpacks to from the unpack sizes
    // by the number of the coder, not of its output stream. For such coders
    // the two are the same; for any other they are not, so what the crate
    // would allocate cannot be read from here (security-review-2026-10-12.md
    // SE-66).
    if folder.coders.iter().any(|coder| coder.in_streams != 1 || coder.out_streams != 1) {
        return Err("the 7z's encoded header has a coder with more than one input or output stream; it is not opened".to_string());
    }
    for (index, coder) in folder.coders.iter().enumerate() {
        coder_within_limit(&coder.id, &coder.properties, folder.unpack_size_at(index))?;
    }
    match unpack_header(reader, &streams, folder, unpack)? {
        // The header the crate will read, as far as it declares.
        Some(unpacked) => check_declared(&unpacked),
        // Not unpacked here: the crate bounds what it declares by its length,
        // so a short one cannot declare much.
        None if unpack > MAX_UNREAD_HEADER_BYTES => Err(format!(
            "the 7z's header unpacks to {unpack} bytes, by a method that is not read here; more than {MAX_UNREAD_HEADER_BYTES} are not opened"
        )),
        None => Ok(()),
    }
}

/// The header the crate reads as `header`, for what it declares: the entries
/// and everything the crate allocates for them ([`MAX_HEADER_MEMORY`]).
fn check_declared(header: &[u8]) -> Result<(), String> {
    if header.first() != Some(&K_HEADER) {
        // The crate refuses it; it says why.
        return Ok(());
    }
    parse_header(&mut Cursor::new(&header[1..]), &mut Budget::default()).map_err(|error| refusal("header", error))
}

/// Why the module does not hand a header to the crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HeaderError {
    /// It asks for more than is opened; the text says what, after "it declares".
    Declares(&'static str),
    /// The module does not understand it.
    NotUnderstood(&'static str),
}

/// Why a header the module read is not opened.
fn refusal(what: &str, error: HeaderError) -> String {
    match error {
        HeaderError::Declares(more) => format!("the 7z's {what} declares {more}; it is not opened"),
        HeaderError::NotUnderstood(error) => {
            format!("the 7z's {what} is not understood ({error}); it is not opened")
        }
    }
}

/// The encoded header `folder` of `streams`, unpacked as the crate unpacks it,
/// or `None` for a method that is not LZMA, LZMA2 or a copy.
fn unpack_header<R: Read + Seek>(
    reader: &mut R,
    streams: &StreamsInfo,
    folder: &Folder,
    unpack: u64,
) -> Result<Option<Vec<u8>>, String> {
    let [coder] = folder.coders.as_slice() else {
        return Ok(None);
    };
    if coder.in_streams != 1 || coder.out_streams != 1 {
        return Ok(None);
    }
    let io = |error: std::io::Error| format!("the 7z's encoded header cannot be unpacked ({error}); it is not opened");
    let pack_size = streams.first_pack_size.ok_or("the 7z's encoded header names no pack stream")?;
    let position = SIGNATURE_HEADER_LEN
        .checked_add(streams.pack_pos)
        .ok_or("the 7z's encoded header is outside the file")?;
    if ![METHOD_LZMA, METHOD_LZMA2, METHOD_COPY].contains(&coder.id.as_slice()) {
        return Ok(None);
    }
    reader.seek(SeekFrom::Start(position)).map_err(io)?;
    let input = reader.by_ref().take(pack_size);
    // The properties were checked by coder_within_limit.
    let mut decoder: Box<dyn Read + '_> = match coder.id.as_slice() {
        METHOD_LZMA => {
            let props = &coder.properties;
            let dictionary = u32::from_le_bytes([props[1], props[2], props[3], props[4]]);
            Box::new(LzmaReader::new_with_props(input, unpack, props[0], dictionary, None).map_err(io)?)
        }
        METHOD_LZMA2 => {
            let dictionary = lzma2_dictionary(u64::from(coder.properties[0]))
                .ok_or("a LZMA2 coder of the 7z has an invalid dictionary size")?;
            Box::new(Lzma2Reader::new(input, dictionary as u32, None))
        }
        _ => Box::new(input),
    };
    // Only as much as the header says it unpacks to, and the buffer grows
    // with what is really decoded.
    let mut unpacked = Vec::new();
    decoder.by_ref().take(unpack).read_to_end(&mut unpacked).map_err(io)?;
    if unpacked.len() as u64 != unpack {
        return Err("the 7z's encoded header unpacks to less than it says; it is not opened".to_string());
    }
    Ok(Some(unpacked))
}

/// What a LZMA2 coder's property byte says its dictionary is.
fn lzma2_dictionary(bits: u64) -> Option<u64> {
    match bits {
        0..=39 => Some((2 | (bits & 1)) << (bits / 2 + 11)),
        40 => Some(0xFFFF_FFFF),
        _ => None,
    }
}

/// Whether a coder of method `id` with `properties`, unpacking `unpack_size`
/// bytes, asks for no more memory than [`MAX_CODER_MEMORY`].
fn coder_within_limit(id: &[u8], properties: &[u8], unpack_size: u64) -> Result<(), String> {
    let (name, memory) = match id {
        METHOD_LZMA => {
            let Some(dictionary) = properties.get(1..5) else {
                return Err("a LZMA coder of the 7z has no dictionary size".to_string());
            };
            let dictionary = u32::from_le_bytes([dictionary[0], dictionary[1], dictionary[2], dictionary[3]]) as u64;
            // The decoder keeps no more of the dictionary than the data it
            // will produce.
            ("LZMA dictionary", dictionary.min(unpack_size))
        }
        METHOD_LZMA2 => {
            let Some(&bits) = properties.first() else {
                return Err("a LZMA2 coder of the 7z has no dictionary size".to_string());
            };
            let Some(dictionary) = lzma2_dictionary(u64::from(bits)) else {
                return Err("a LZMA2 coder of the 7z has an invalid dictionary size".to_string());
            };
            ("LZMA2 dictionary", dictionary)
        }
        METHOD_PPMD => {
            let Some(model) = properties.get(1..5) else {
                return Err("a PPMd coder of the 7z has no memory size".to_string());
            };
            ("PPMd memory", u32::from_le_bytes([model[0], model[1], model[2], model[3]]) as u64)
        }
        _ => return Ok(()),
    };
    if memory > MAX_CODER_MEMORY {
        return Err(format!(
            "the 7z asks for a {name} of {memory} bytes; more than {MAX_CODER_MEMORY} are not opened"
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// The part of the 7z header format an encoded header uses: a StreamsInfo of
// one pack stream and its folders.

struct Cursor<'a> {
    bytes: &'a [u8],
}

type Parsed<T> = Result<T, HeaderError>;

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes }
    }

    fn byte(&mut self) -> Parsed<u8> {
        let (&first, rest) = self.bytes.split_first().ok_or(HeaderError::NotUnderstood("it ends too early"))?;
        self.bytes = rest;
        Ok(first)
    }

    fn take(&mut self, len: u64) -> Parsed<&'a [u8]> {
        let len = usize::try_from(len).map_err(|_| HeaderError::NotUnderstood("a length does not fit"))?;
        if len > self.bytes.len() {
            return Err(HeaderError::NotUnderstood("it ends too early"));
        }
        let (taken, rest) = self.bytes.split_at(len);
        self.bytes = rest;
        Ok(taken)
    }

    /// The 7z NUMBER: the leading ones of the first byte say how many more
    /// bytes follow, the rest of the first byte is the high part.
    fn number(&mut self) -> Parsed<u64> {
        let first = self.byte()?;
        let mut mask = 0x80u8;
        let mut value = 0u64;
        for index in 0..8 {
            if first & mask == 0 {
                return Ok(value | (u64::from(first & (mask - 1)) << (8 * index)));
            }
            value |= u64::from(self.byte()?) << (8 * index);
            mask >>= 1;
        }
        Ok(value)
    }

    /// A count of things that each take at least a byte of what is left.
    fn count(&mut self) -> Parsed<u64> {
        let count = self.number()?;
        if count > self.bytes.len() as u64 {
            return Err(HeaderError::NotUnderstood("a count is larger than the header"));
        }
        Ok(count)
    }

    /// The digests of `count` streams: which are defined, then each defined one.
    fn digests(&mut self, count: u64) -> Parsed<Vec<bool>> {
        let all_defined = self.byte()?;
        let defined: Vec<bool> = if all_defined != 0 {
            vec![true; usize::try_from(count).map_err(|_| HeaderError::NotUnderstood("a count is too large"))?]
        } else {
            let bits = self.take(count.div_ceil(8))?;
            (0..count as usize).map(|index| bits[index / 8] & (0x80 >> (index % 8)) != 0).collect()
        };
        let present = defined.iter().filter(|defined| **defined).count() as u64;
        self.take(present.checked_mul(4).ok_or(HeaderError::NotUnderstood("a count is too large"))?)?;
        Ok(defined)
    }
}

struct Coder {
    id: Vec<u8>,
    properties: Vec<u8>,
    in_streams: u64,
    out_streams: u64,
}

struct Folder {
    coders: Vec<Coder>,
    bound_out_streams: Vec<u64>,
    unpack_sizes: Vec<u64>,
    /// Whether the folder's digest is defined.
    has_crc: bool,
}

impl Folder {
    /// What the folder unpacks to: the size of the output nothing else reads.
    fn unpack_size(&self) -> u64 {
        (0..self.unpack_sizes.len() as u64)
            .rev()
            .find(|out| !self.bound_out_streams.contains(out))
            .map(|out| self.unpack_sizes[out as usize])
            .unwrap_or(0)
    }

    /// What the crate takes the coder at `index` to unpack to: the unpack
    /// size at the number of the coder (`Block::get_unpack_size_at_index`),
    /// which is its output stream only when every coder before it has one.
    fn unpack_size_at(&self, index: usize) -> u64 {
        self.unpack_sizes.get(index).copied().unwrap_or(0)
    }
}

struct StreamsInfo {
    folders: Vec<Folder>,
    /// Where the pack streams begin, after the signature header.
    pack_pos: u64,
    first_pack_size: Option<u64>,
}

/// What the crate allocates for a header, counted as the header is read: a
/// count is charged before the things it counts are read.
#[derive(Default)]
struct Budget {
    used: u64,
}

impl Budget {
    fn charge(&mut self, cost: u64, count: u64) -> Parsed<()> {
        self.used = self.used.saturating_add(cost.saturating_mul(count));
        if self.used > MAX_HEADER_MEMORY {
            return Err(HeaderError::Declares("more than a 7z may ask the crate to allocate"));
        }
        Ok(())
    }
}

/// A header (after its first byte), as far as the entries: the streams info
/// and the number of files. The crate reads these in this order.
fn parse_header(cursor: &mut Cursor<'_>, budget: &mut Budget) -> Parsed<()> {
    let mut id = cursor.byte()?;
    if id == K_ARCHIVE_PROPERTIES {
        loop {
            if cursor.byte()? == K_END {
                break;
            }
            let size = cursor.number()?;
            cursor.take(size)?;
        }
        id = cursor.byte()?;
    }
    if id == K_ADDITIONAL_STREAMS_INFO {
        return Err(HeaderError::NotUnderstood("additional streams"));
    }
    if id == K_MAIN_STREAMS_INFO {
        parse_streams_info(cursor, budget, true)?;
        id = cursor.byte()?;
    }
    if id == K_FILES_INFO {
        let files = cursor.number()?;
        if files > MAX_ENTRIES {
            return Err(HeaderError::Declares("more entries than are opened"));
        }
        budget.charge(ENTRY_COST, files)?;
    }
    Ok(())
}

/// A StreamsInfo. The one of an encoded header has no sub-streams: it is
/// written by 7-Zip without, and the crate would read them but this does
/// not, so such a header is not opened. The one of the header has.
fn parse_streams_info(cursor: &mut Cursor<'_>, budget: &mut Budget, sub_streams: bool) -> Parsed<StreamsInfo> {
    let mut info = StreamsInfo { folders: Vec::new(), pack_pos: 0, first_pack_size: None };
    loop {
        match cursor.byte()? {
            K_END => return Ok(info),
            K_PACK_INFO => {
                info.pack_pos = cursor.number()?; // where the packed streams begin
                let streams = cursor.count()?;
                budget.charge(PACK_COST, streams)?;
                loop {
                    match cursor.byte()? {
                        K_END => break,
                        K_SIZE => {
                            for index in 0..streams {
                                let size = cursor.number()?;
                                if index == 0 {
                                    info.first_pack_size = Some(size);
                                }
                            }
                        }
                        K_CRC => {
                            cursor.digests(streams)?;
                        }
                        _ => return Err(HeaderError::NotUnderstood("unknown pack info")),
                    }
                }
            }
            K_UNPACK_INFO => {
                if cursor.byte()? != K_FOLDER {
                    return Err(HeaderError::NotUnderstood("no folders"));
                }
                let count = cursor.count()?;
                if count > MAX_ENTRIES {
                    return Err(HeaderError::Declares("more folders than are opened"));
                }
                budget.charge(FOLDER_COST, count)?;
                if cursor.byte()? != 0 {
                    return Err(HeaderError::NotUnderstood("external folders"));
                }
                info.folders.clear();
                for _ in 0..count {
                    info.folders.push(parse_folder(cursor, budget)?);
                }
                if cursor.byte()? != K_CODERS_UNPACK_SIZE {
                    return Err(HeaderError::NotUnderstood("no unpack sizes"));
                }
                for folder in &mut info.folders {
                    let outs: u64 = folder.coders.iter().map(|coder| coder.out_streams).sum();
                    for _ in 0..outs {
                        folder.unpack_sizes.push(cursor.number()?);
                    }
                }
                loop {
                    match cursor.byte()? {
                        K_END => break,
                        K_CRC => {
                            let defined = cursor.digests(count)?;
                            for (folder, defined) in info.folders.iter_mut().zip(defined) {
                                folder.has_crc = defined;
                            }
                        }
                        _ => return Err(HeaderError::NotUnderstood("unknown unpack info")),
                    }
                }
            }
            K_SUB_STREAMS_INFO if sub_streams => parse_sub_streams_info(cursor, budget, &info.folders)?,
            // An encoded header written by 7-Zip has none; the crate would
            // read it, this does not, so it is not opened.
            K_SUB_STREAMS_INFO => return Err(HeaderError::NotUnderstood("sub-streams in an encoded header")),
            _ => return Err(HeaderError::NotUnderstood("unknown streams info")),
        }
    }
}

/// The sub-streams of `folders`: how many each has, their sizes and digests.
fn parse_sub_streams_info(cursor: &mut Cursor<'_>, budget: &mut Budget, folders: &[Folder]) -> Parsed<()> {
    let mut per_folder = vec![1u64; folders.len()];
    let mut total = folders.len() as u64;
    let mut id = cursor.byte()?;
    if id == K_NUM_UNPACK_STREAM {
        total = 0;
        for streams in &mut per_folder {
            *streams = cursor.number()?;
            total = total.saturating_add(*streams);
            if total > MAX_ENTRIES {
                return Err(HeaderError::Declares("more sub-streams than are opened"));
            }
        }
        id = cursor.byte()?;
    }
    budget.charge(SUB_STREAM_COST, total)?;
    if id == K_SIZE {
        for streams in &per_folder {
            // All but the last: the last is what the folder has left.
            for _ in 1..*streams {
                cursor.number()?;
            }
        }
        id = cursor.byte()?;
    }
    if id == K_CRC {
        // The digest of a folder that has one stream is the folder's own.
        let digests: u64 = per_folder
            .iter()
            .zip(folders)
            .filter(|(streams, folder)| **streams != 1 || !folder.has_crc)
            .map(|(streams, _)| *streams)
            .sum();
        cursor.digests(digests)?;
        id = cursor.byte()?;
    }
    if id != K_END {
        return Err(HeaderError::NotUnderstood("unknown sub-streams info"));
    }
    Ok(())
}

fn parse_folder(cursor: &mut Cursor<'_>, budget: &mut Budget) -> Parsed<Folder> {
    let coder_count = cursor.count()?;
    if coder_count == 0 || coder_count > MAX_CODERS {
        return Err(HeaderError::NotUnderstood("a folder with no or too many coders"));
    }
    budget.charge(CODER_COST, coder_count)?;
    let mut coders = Vec::new();
    let (mut ins, mut outs) = (0u64, 0u64);
    for _ in 0..coder_count {
        let flags = cursor.byte()?;
        if flags & 0x80 != 0 {
            return Err(HeaderError::NotUnderstood("alternative methods"));
        }
        let id = cursor.take(u64::from(flags & 0x0F))?.to_vec();
        let (in_streams, out_streams) = if flags & 0x10 != 0 {
            (cursor.number()?, cursor.number()?)
        } else {
            (1, 1)
        };
        if in_streams > MAX_CODERS || out_streams > MAX_CODERS {
            return Err(HeaderError::NotUnderstood("a coder with too many streams"));
        }
        let properties = if flags & 0x20 != 0 {
            let size = cursor.count()?;
            budget.charge(1, size)?;
            cursor.take(size)?.to_vec()
        } else {
            Vec::new()
        };
        ins += in_streams;
        outs += out_streams;
        coders.push(Coder { id, properties, in_streams, out_streams });
    }
    if outs == 0 || ins < outs - 1 {
        return Err(HeaderError::NotUnderstood("a folder whose streams do not fit"));
    }
    budget.charge(STREAM_COST, ins + outs)?;
    let pairs = outs - 1;
    let mut bound_out_streams = Vec::new();
    for _ in 0..pairs {
        cursor.number()?; // the input stream
        bound_out_streams.push(cursor.number()?);
    }
    let packed = ins - pairs;
    if packed > 1 {
        for _ in 0..packed {
            cursor.number()?;
        }
    }
    Ok(Folder { coders, bound_out_streams, unpack_sizes: Vec::new(), has_crc: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TWO_FILES: &[u8] = include_bytes!("sevenz_fixtures/two_files_with_content_lzma.7z");
    const ONE_FILE: &[u8] = include_bytes!("sevenz_fixtures/single_file_with_content_lzma.7z");

    // --- A 7z written by hand, for the hostile cases.

    fn number(out: &mut Vec<u8>, value: u64) {
        let mut first = 0u8;
        let mut mask = 0x80u8;
        let mut low = Vec::new();
        for index in 0..8u32 {
            if value < (1u64 << (7 * (index + 1))) {
                first |= (value >> (8 * index)) as u8;
                break;
            }
            first |= mask;
            mask >>= 1;
            low.push((value >> (8 * index)) as u8);
        }
        out.push(first);
        out.extend(low);
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = flate2::Crc::new();
        crc.update(bytes);
        crc.sum()
    }

    /// The 7z file made of a signature header, `packed` bytes and `header`.
    fn raw_7z(packed: &[u8], header: &[u8], declared_size: u64) -> Vec<u8> {
        let mut start = Vec::new();
        start.extend((packed.len() as u64).to_le_bytes());
        start.extend(declared_size.to_le_bytes());
        start.extend(crc32(header).to_le_bytes());
        let mut out = Vec::new();
        out.extend(SIGNATURE);
        out.extend([0, 4]);
        out.extend(crc32(&start).to_le_bytes());
        out.extend(&start);
        out.extend(packed);
        out.extend(header);
        out
    }

    /// An encoded header whose folder has one coder `id` with `properties`
    /// and unpacks to `unpack_size`.
    fn encoded_header(id: &[u8], properties: &[u8], unpack_size: u64) -> Vec<u8> {
        encoded_header_of(id, properties, 10, unpack_size)
    }

    /// The same, for a packed stream of `packed_len` bytes.
    fn encoded_header_of(id: &[u8], properties: &[u8], packed_len: u64, unpack_size: u64) -> Vec<u8> {
        let mut header = vec![ENCODED_HEADER, K_PACK_INFO];
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, packed_len);
        header.push(K_END);
        header.extend([K_UNPACK_INFO, K_FOLDER]);
        number(&mut header, 1);
        header.push(0);
        number(&mut header, 1); // coders
        header.push(0x20 | id.len() as u8);
        header.extend(id);
        number(&mut header, properties.len() as u64);
        header.extend(properties);
        header.push(K_CODERS_UNPACK_SIZE);
        number(&mut header, unpack_size);
        header.extend([K_END, K_END]);
        header
    }

    fn lzma_props(dictionary: u32) -> Vec<u8> {
        let mut props = vec![0x5D];
        props.extend(dictionary.to_le_bytes());
        props
    }

    fn opened(bytes: Vec<u8>) -> Result<Archive, String> {
        read(&mut std::io::Cursor::new(bytes))
    }

    #[test]
    fn real_archives_open_and_read() {
        let archive = opened(TWO_FILES.to_vec()).unwrap();
        let names: Vec<&str> = archive.files.iter().map(|entry| entry.name()).collect();
        assert_eq!(names, vec!["file1.txt", "file2.txt"]);
        // Both files are in one block: the second is reached through the first.
        assert_eq!(archive.blocks.len(), 1);
        let archive = opened(ONE_FILE.to_vec()).unwrap();
        assert_eq!(archive.files.len(), 1);
        assert_eq!(archive.files[0].name(), "file.txt");
    }

    /// A 4 GiB dictionary and a header of 1 TB: refused before the crate sees
    /// the header, and before any memory is taken for it.
    #[test]
    fn an_encoded_header_that_declares_a_huge_dictionary_is_refused() {
        let header = encoded_header(METHOD_LZMA, &lzma_props(0xF000_0000), 1 << 40);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(error.contains("header unpacks to"), "{error}");
    }

    /// Small enough to unpack, with the same dictionary: the dictionary the
    /// decoder keeps is no larger than the data it makes, so this is let
    /// through (and fails on the junk it is given, not on the limit).
    #[test]
    fn a_big_dictionary_for_a_little_data_is_not_a_big_allocation() {
        let header = encoded_header(METHOD_LZMA, &lzma_props(0xF000_0000), 100);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(!error.contains("more than"), "{error}");
    }

    #[test]
    fn a_header_that_unpacks_to_more_than_the_limit_is_refused() {
        let header = encoded_header(METHOD_LZMA, &lzma_props(1 << 20), MAX_HEADER_BYTES + 1);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(error.contains("header unpacks to"), "{error}");
    }

    #[test]
    fn a_lzma2_or_ppmd_that_asks_for_gigabytes_is_refused() {
        // LZMA2 declares its dictionary in one byte: 40 is 4 GiB.
        let header = encoded_header(METHOD_LZMA2, &[40], 1000);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(error.contains("LZMA2 dictionary"), "{error}");
        // 7-Zip's best (64 MiB is 28) is within the limit, the next size
        // (96 MiB) is not.
        assert!(coder_within_limit(METHOD_LZMA2, &[28], 0).is_ok());
        assert!(coder_within_limit(METHOD_LZMA2, &[29], 0).is_err());

        let mut ppmd = vec![6u8];
        ppmd.extend(0xF000_0000u32.to_le_bytes());
        let header = encoded_header(METHOD_PPMD, &ppmd, 1000);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(error.contains("PPMd memory"), "{error}");
    }

    #[test]
    fn a_header_the_file_says_is_huge_is_refused() {
        let header = [0x01, 0x00];
        let error = opened(raw_7z(&[], &header, MAX_HEADER_BYTES + 1)).unwrap_err();
        assert!(error.contains("header is"), "{error}");
    }

    /// An archive whose writer never finished has a start header of zeros;
    /// the crate would go looking for a header in the last megabyte.
    #[test]
    fn an_unfinished_archive_is_not_searched() {
        let mut bytes = TWO_FILES.to_vec();
        bytes[8..32].fill(0);
        let error = opened(bytes).unwrap_err();
        assert!(error.contains("never finished"), "{error}");
    }

    /// The memory a block asks for is looked at again before it is decoded:
    /// a plain header can describe a block of any coder.
    #[test]
    fn a_block_that_asks_for_gigabytes_is_refused_before_it_is_decoded() {
        let mut header = vec![0x01, 0x04]; // header, main streams info
        header.push(K_PACK_INFO);
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, 4);
        header.push(K_END);
        header.extend([K_UNPACK_INFO, K_FOLDER]);
        number(&mut header, 1);
        header.push(0);
        number(&mut header, 1);
        header.push(0x20 | METHOD_LZMA.len() as u8);
        header.extend(METHOD_LZMA);
        number(&mut header, 5);
        header.extend(lzma_props(0xF000_0000));
        header.push(K_CODERS_UNPACK_SIZE);
        number(&mut header, 1 << 30);
        header.extend([K_END, K_END]); // unpack info, streams info
        header.push(K_END); // header
        let archive = opened(raw_7z(&[0; 4], &header, header.len() as u64)).unwrap();
        assert_eq!(archive.blocks.len(), 1);
        let error = check_block(&archive, 0).unwrap_err();
        assert!(error.contains("LZMA dictionary"), "{error}");
        // The block of a real archive passes.
        let archive = opened(TWO_FILES.to_vec()).unwrap();
        for block in 0..archive.blocks.len() {
            check_block(&archive, block).unwrap();
        }
    }

    // --- What the header declares (security-review-2026-10-12.md SE-65): the
    // crate allocates by the counts the header gives, not by its length.

    const ENTRIES: u64 = crate::common::zip_open::MAX_ENTRIES;

    /// `bytes` padded with zeros to `len`: the crate bounds every count by the
    /// length of the header, so a hostile one is as long as what it declares.
    fn padded(mut bytes: Vec<u8>, len: u64) -> Vec<u8> {
        if (bytes.len() as u64) < len {
            bytes.resize(len as usize, 0);
        }
        bytes
    }

    /// A plain header that declares `files` entries and nothing else.
    fn header_declaring_files(files: u64) -> Vec<u8> {
        let mut header = vec![K_HEADER, K_FILES_INFO];
        number(&mut header, files);
        header.push(K_END);
        padded(header, files + 16)
    }

    /// A LZMA2 stream of stored chunks: no compression, so a header of any
    /// size can be written without an encoder.
    fn lzma2_stored(data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        for (index, chunk) in data.chunks(0x10000).enumerate() {
            out.push(if index == 0 { 0x01 } else { 0x02 });
            out.extend(((chunk.len() - 1) as u16).to_be_bytes());
            out.extend(chunk);
        }
        out.push(0x00);
        out
    }

    /// The 7z whose header is `header`, packed as stored LZMA2.
    fn encoded_7z(header: &[u8]) -> Vec<u8> {
        let packed = lzma2_stored(header);
        // LZMA2 property 16 is a dictionary of 1 MiB.
        let encoded = encoded_header_of(METHOD_LZMA2, &[16], packed.len() as u64, header.len() as u64);
        raw_7z(&packed, &encoded, encoded.len() as u64)
    }

    /// A plain header whose main streams info has one pack stream and
    /// `folders` folders of one LZMA2 coder each, with `substreams` in the first.
    fn header_declaring_folders(folders: u64, substreams: Option<u64>) -> Vec<u8> {
        let mut header = vec![K_HEADER, K_MAIN_STREAMS_INFO, K_PACK_INFO];
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, 4);
        header.push(K_END);
        header.extend([K_UNPACK_INFO, K_FOLDER]);
        number(&mut header, folders);
        header.push(0);
        for _ in 0..folders {
            number(&mut header, 1);
            header.push(0x20 | METHOD_LZMA2.len() as u8);
            header.extend(METHOD_LZMA2);
            number(&mut header, 1);
            header.push(16);
        }
        header.push(K_CODERS_UNPACK_SIZE);
        for _ in 0..folders {
            number(&mut header, 100);
        }
        header.push(K_END);
        if let Some(count) = substreams {
            header.extend([K_SUB_STREAMS_INFO, K_NUM_UNPACK_STREAM]);
            number(&mut header, count);
            for _ in 1..folders {
                number(&mut header, 1);
            }
            header.push(K_END);
        }
        header.push(K_END);
        padded(header, folders.max(substreams.unwrap_or(0)) + 64)
    }

    /// Why `bytes` are not opened (an opened archive would print every entry).
    fn refusal(bytes: Vec<u8>) -> String {
        match opened(bytes) {
            Err(error) => error,
            Ok(archive) => panic!("the 7z was opened, with {} entries", archive.files.len()),
        }
    }

    fn refused_for_its_counts(bytes: Vec<u8>) {
        let error = refusal(bytes);
        assert!(error.contains("declares"), "{error}");
    }

    /// 96 B of ArchiveEntry for each of the files a header declares, with
    /// nothing else read: the crate allocates them before it reads the next
    /// property.
    #[test]
    fn a_plain_header_that_declares_too_many_files_is_refused() {
        let header = header_declaring_files(ENTRIES + 1);
        refused_for_its_counts(raw_7z(&[], &header, header.len() as u64));
    }

    /// The same inside an encoded header, which is small in the file and
    /// large once unpacked: the module unpacks it to see the count.
    #[test]
    fn an_encoded_header_that_declares_too_many_files_is_refused() {
        refused_for_its_counts(encoded_7z(&header_declaring_files(ENTRIES + 1)));
    }

    #[test]
    fn as_many_files_as_the_limit_allows_are_left_to_the_crate() {
        let header = header_declaring_files(ENTRIES);
        let error = refusal(raw_7z(&[], &header, header.len() as u64));
        assert!(!error.contains("declares"), "{error}");
        let error = refusal(encoded_7z(&header_declaring_files(ENTRIES)));
        assert!(!error.contains("declares"), "{error}");
    }

    #[test]
    fn a_header_that_declares_too_many_folders_or_streams_is_refused() {
        for (folders, streams) in [(ENTRIES + 1, None), (1, Some(ENTRIES + 1))] {
            let header = header_declaring_folders(folders, streams);
            let error = refusal(raw_7z(&[0; 4], &header, header.len() as u64));
            assert!(error.contains("declares"), "{folders} folders, {streams:?} sub-streams: {error}");
        }
    }

    /// 32 coders per folder cost the crate more than a hundred bytes each,
    /// for one byte of header each.
    #[test]
    fn a_header_whose_folders_chain_many_coders_is_refused() {
        let folders = 40_000u64;
        let mut header = vec![K_HEADER, K_MAIN_STREAMS_INFO, K_PACK_INFO];
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, 4);
        header.push(K_END);
        header.extend([K_UNPACK_INFO, K_FOLDER]);
        number(&mut header, folders);
        header.push(0);
        for _ in 0..folders {
            number(&mut header, 32);
            for _ in 0..32 {
                header.extend([0x01, 0x00]); // a coder with a 1-byte method id 0 (copy)
            }
            for _ in 0..31 {
                number(&mut header, 1); // the bind pair: an input
                number(&mut header, 0); // and an output
            }
        }
        header.push(K_CODERS_UNPACK_SIZE);
        for _ in 0..folders * 32 {
            number(&mut header, 1);
        }
        header.extend([K_END, K_END, K_END]);
        refused_for_its_counts(raw_7z(&[0; 4], &header, header.len() as u64));
    }

    /// An encoded header the module cannot unpack itself (a method other than
    /// LZMA, LZMA2 and copy) is not believed to be small either.
    #[test]
    fn an_encoded_header_the_module_cannot_unpack_is_kept_small() {
        const BCJ_X86: &[u8] = &[0x03, 0x03, 0x01, 0x03];
        let header = encoded_header(BCJ_X86, &[], MAX_UNREAD_HEADER_BYTES + 1);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(error.contains("more than"), "{error}");
        let header = encoded_header(BCJ_X86, &[], MAX_UNREAD_HEADER_BYTES);
        let error = opened(raw_7z(&[0; 10], &header, header.len() as u64)).unwrap_err();
        assert!(!error.contains("more than"), "{error}");
    }

    /// The limits are not tighter than the archives they leave out: a 7z of
    /// as many files as may be opened, each in a folder of its own with a
    /// coder and a pack stream, is within what the crate may allocate.
    #[test]
    fn the_most_entries_fit_in_the_memory_limit() {
        let per_file = ENTRY_COST + FOLDER_COST + CODER_COST + 2 * STREAM_COST + SUB_STREAM_COST + PACK_COST;
        assert!(ENTRIES * per_file <= MAX_HEADER_MEMORY, "{} > {MAX_HEADER_MEMORY}", ENTRIES * per_file);
        // And not by much: the limit is what keeps a header's counts from
        // asking for gigabytes.
        assert!(MAX_HEADER_MEMORY <= 2 * ENTRIES * per_file);
    }

    // --- The size a coder unpacks to (security-review-2026-10-12.md SE-66):
    // the crate reads it by the number of the coder.

    /// An encoded header whose folder chains `coders` (each `(method id,
    /// properties, inputs, outputs)`), with the given bind pairs `(input,
    /// output)` and unpack sizes by output stream.
    fn encoded_folder_header(coders: &[(&[u8], Vec<u8>, u64, u64)], pairs: &[(u64, u64)], sizes: &[u64]) -> Vec<u8> {
        let mut header = vec![ENCODED_HEADER, K_PACK_INFO];
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, 10);
        header.push(K_END);
        header.extend([K_UNPACK_INFO, K_FOLDER]);
        number(&mut header, 1);
        header.push(0);
        number(&mut header, coders.len() as u64);
        for (id, properties, ins, outs) in coders {
            let simple = *ins == 1 && *outs == 1;
            let mut flags = id.len() as u8;
            if !simple {
                flags |= 0x10;
            }
            if !properties.is_empty() {
                flags |= 0x20;
            }
            header.push(flags);
            header.extend(*id);
            if !simple {
                number(&mut header, *ins);
                number(&mut header, *outs);
            }
            if !properties.is_empty() {
                number(&mut header, properties.len() as u64);
                header.extend(properties);
            }
        }
        for (input, output) in pairs {
            number(&mut header, *input);
            number(&mut header, *output);
        }
        header.push(K_CODERS_UNPACK_SIZE);
        for size in sizes {
            number(&mut header, *size);
        }
        header.extend([K_END, K_END]);
        header
    }

    /// What `check_headers` says of `header` as the encoded header of a 7z.
    fn checked(header: Vec<u8>) -> Result<(), String> {
        check_headers(&mut std::io::Cursor::new(raw_7z(&[0; 10], &header, header.len() as u64)))
    }

    /// A coder of two outputs before a LZMA coder: the crate reads the size
    /// of the LZMA coder at 1 (its number), the module read it at 2 (its
    /// output stream). Coder 0 takes inputs 0 and 1 and gives outputs 0 and
    /// 1; the LZMA coder takes input 2 and gives output 2. Inputs 0 and 2
    /// are bound, so input 1 is the packed stream, and the crate starts its
    /// chain at "coder" 1: the LZMA coder, with the 1 GiB the header says
    /// is at 1. The folder itself unpacks to the 100 bytes at output 2.
    #[test]
    fn a_coder_of_many_streams_in_an_encoded_header_is_refused() {
        let header = encoded_folder_header(
            &[(&[0x00], Vec::new(), 2, 2), (METHOD_LZMA, lzma_props(1 << 30), 1, 1)],
            &[(0, 0), (2, 1)],
            &[1, 1 << 30, 100],
        );
        let error = checked(header).unwrap_err();
        assert!(error.contains("more than one input or output"), "{error}");
    }

    /// The same with a coder that has no output at all (the sizes are then
    /// by output stream: the LZMA coder has output 0 and the module read it).
    /// With two inputs and no bind pair, the folder lists its two packed
    /// streams, which are written here where the pairs go.
    #[test]
    fn a_coder_without_outputs_in_an_encoded_header_is_refused() {
        let header = encoded_folder_header(
            &[(&[0x00], Vec::new(), 1, 0), (METHOD_LZMA, lzma_props(1 << 30), 1, 1)],
            &[(1, 0)],
            &[100],
        );
        let error = checked(header).unwrap_err();
        assert!(error.contains("more than one input or output"), "{error}");
    }

    /// With one input and one output each, the number of the coder is its
    /// output stream: the size is read there, for each coder of the chain.
    #[test]
    fn the_size_of_each_coder_of_a_chain_is_read_by_its_number() {
        // LZMA (coder 0) unpacks 1 GiB into a copy (coder 1) of 100 bytes.
        let header = encoded_folder_header(
            &[(METHOD_LZMA, lzma_props(1 << 30), 1, 1), (&[0x00], Vec::new(), 1, 1)],
            &[(1, 0)],
            &[1 << 30, 100],
        );
        let error = checked(header).unwrap_err();
        assert!(error.contains("LZMA dictionary"), "{error}");
        // Unpacking 100 bytes, the same dictionary is no allocation.
        let header = encoded_folder_header(
            &[(METHOD_LZMA, lzma_props(1 << 30), 1, 1), (&[0x00], Vec::new(), 1, 1)],
            &[(1, 0)],
            &[100, 100],
        );
        checked(header).unwrap();
    }

    #[test]
    fn numbers_read_the_way_7z_writes_them() {
        for value in [0u64, 1, 127, 128, 0x1234, 0xFFFF, 1 << 32, 1 << 62, u64::MAX - 1] {
            let mut bytes = Vec::new();
            number(&mut bytes, value);
            assert_eq!(Cursor::new(&bytes).number().unwrap(), value, "{value:#x}");
        }
    }

    /// No other code opens a 7z itself.
    #[test]
    fn every_7z_is_opened_here() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/common/sevenz_open.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if ["ArchiveReader::open", "ArchiveReader::new", "Archive::read(", "Archive::open", "sevenz_rust2::decompress"]
                    .iter()
                    .any(|call| line.contains(call))
                {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "open 7z with common::sevenz_open::read:\n{}", found.join("\n"));
    }
}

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
//! - [`check_block`]: before one block of the archive is decoded (to extract
//!   an entry), the memory its coders ask for is checked the same way.
//!
//! A start header of zeros (an archive whose writer never finished) is not
//! opened: the crate then searches the last megabyte for something that looks
//! like a header and decodes every candidate.

use std::io::{Read, Seek, SeekFrom};

use sevenz_rust2::{Archive, Block, Password};

/// The most the next header may take in the file, and the most an encoded
/// header may unpack to.
pub const MAX_HEADER_BYTES: u64 = 32 * 1024 * 1024;
/// The most memory one coder may ask for: a LZMA or LZMA2 dictionary, or the
/// model of PPMd. 7-Zip's own best compression uses a dictionary of 64 MiB.
pub const MAX_CODER_MEMORY: u64 = 64 * 1024 * 1024;

const SIGNATURE: [u8; 6] = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
const SIGNATURE_HEADER_LEN: u64 = 32;
const ENCODED_HEADER: u8 = 0x17;
const K_END: u8 = 0x00;
const K_PACK_INFO: u8 = 0x06;
const K_UNPACK_INFO: u8 = 0x07;
const K_SUB_STREAMS_INFO: u8 = 0x08;
const K_SIZE: u8 = 0x09;
const K_CRC: u8 = 0x0A;
const K_FOLDER: u8 = 0x0B;
const K_CODERS_UNPACK_SIZE: u8 = 0x0C;
/// The most coders a block may chain (the crate allows 32).
const MAX_CODERS: u64 = 32;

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
    if header[0] != ENCODED_HEADER {
        // A plain header is at most MAX_HEADER_BYTES, and what the crate reads
        // from it is bounded by its length.
        return Ok(());
    }
    let streams = parse_streams_info(&mut Cursor::new(&header[1..]))
        .map_err(|error| format!("the 7z's encoded header is not understood ({error}); it is not opened"))?;
    // The crate decodes the first folder of the first pack stream.
    let folder = streams.folders.first().ok_or("the 7z's encoded header names no folder")?;
    let unpack = folder.unpack_size();
    if unpack > MAX_HEADER_BYTES {
        return Err(format!(
            "the 7z's header unpacks to {unpack} bytes; more than {MAX_HEADER_BYTES} are not opened"
        ));
    }
    for (index, coder) in folder.coders.iter().enumerate() {
        coder_within_limit(&coder.id, &coder.properties, folder.out_size_of_coder(index))?;
    }
    Ok(())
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
            let bits = u64::from(bits);
            let dictionary = match bits {
                0..=39 => (2 | (bits & 1)) << (bits / 2 + 11),
                40 => 0xFFFF_FFFF,
                _ => return Err("a LZMA2 coder of the 7z has an invalid dictionary size".to_string()),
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

type Parsed<T> = Result<T, &'static str>;

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes }
    }

    fn byte(&mut self) -> Parsed<u8> {
        let (&first, rest) = self.bytes.split_first().ok_or("it ends too early")?;
        self.bytes = rest;
        Ok(first)
    }

    fn take(&mut self, len: u64) -> Parsed<&'a [u8]> {
        let len = usize::try_from(len).map_err(|_| "a length does not fit")?;
        if len > self.bytes.len() {
            return Err("it ends too early");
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
            return Err("a count is larger than the header");
        }
        Ok(count)
    }

    /// The digests of `count` streams: which are defined, then each defined one.
    fn digests(&mut self, count: u64) -> Parsed<()> {
        let all_defined = self.byte()?;
        let defined = if all_defined != 0 {
            count
        } else {
            let bits = self.take(count.div_ceil(8))?;
            bits.iter().map(|byte| u64::from(byte.count_ones())).sum::<u64>().min(count)
        };
        self.take(defined.checked_mul(4).ok_or("a count is too large")?).map(|_| ())
    }
}

struct Coder {
    id: Vec<u8>,
    properties: Vec<u8>,
    out_streams: u64,
}

struct Folder {
    coders: Vec<Coder>,
    bound_out_streams: Vec<u64>,
    unpack_sizes: Vec<u64>,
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

    /// What the coder at `index` unpacks to: its first output stream.
    fn out_size_of_coder(&self, index: usize) -> u64 {
        let first_out: u64 = self.coders[..index].iter().map(|coder| coder.out_streams).sum();
        self.unpack_sizes.get(first_out as usize).copied().unwrap_or(0)
    }
}

struct StreamsInfo {
    folders: Vec<Folder>,
}

fn parse_streams_info(cursor: &mut Cursor<'_>) -> Parsed<StreamsInfo> {
    let mut folders = Vec::new();
    loop {
        match cursor.byte()? {
            K_END => return Ok(StreamsInfo { folders }),
            K_PACK_INFO => {
                cursor.number()?; // where the packed streams begin
                let streams = cursor.count()?;
                loop {
                    match cursor.byte()? {
                        K_END => break,
                        K_SIZE => {
                            for _ in 0..streams {
                                cursor.number()?;
                            }
                        }
                        K_CRC => cursor.digests(streams)?,
                        _ => return Err("unknown pack info"),
                    }
                }
            }
            K_UNPACK_INFO => {
                if cursor.byte()? != K_FOLDER {
                    return Err("no folders");
                }
                let count = cursor.count()?;
                if cursor.byte()? != 0 {
                    return Err("external folders");
                }
                for _ in 0..count {
                    folders.push(parse_folder(cursor)?);
                }
                if cursor.byte()? != K_CODERS_UNPACK_SIZE {
                    return Err("no unpack sizes");
                }
                for folder in &mut folders {
                    let outs: u64 = folder.coders.iter().map(|coder| coder.out_streams).sum();
                    for _ in 0..outs {
                        folder.unpack_sizes.push(cursor.number()?);
                    }
                }
                loop {
                    match cursor.byte()? {
                        K_END => break,
                        K_CRC => cursor.digests(count)?,
                        _ => return Err("unknown unpack info"),
                    }
                }
            }
            // An encoded header written by 7-Zip has none; the crate would
            // read it, this does not, so it is not opened.
            K_SUB_STREAMS_INFO => return Err("sub-streams in an encoded header"),
            _ => return Err("unknown streams info"),
        }
    }
}

fn parse_folder(cursor: &mut Cursor<'_>) -> Parsed<Folder> {
    let coder_count = cursor.count()?;
    if coder_count == 0 || coder_count > MAX_CODERS {
        return Err("a folder with no or too many coders");
    }
    let mut coders = Vec::new();
    let (mut ins, mut outs) = (0u64, 0u64);
    for _ in 0..coder_count {
        let flags = cursor.byte()?;
        if flags & 0x80 != 0 {
            return Err("alternative methods");
        }
        let id = cursor.take(u64::from(flags & 0x0F))?.to_vec();
        let (in_streams, out_streams) = if flags & 0x10 != 0 {
            (cursor.number()?, cursor.number()?)
        } else {
            (1, 1)
        };
        if in_streams > MAX_CODERS || out_streams > MAX_CODERS {
            return Err("a coder with too many streams");
        }
        let properties = if flags & 0x20 != 0 {
            let size = cursor.count()?;
            cursor.take(size)?.to_vec()
        } else {
            Vec::new()
        };
        ins += in_streams;
        outs += out_streams;
        coders.push(Coder { id, properties, out_streams });
    }
    if outs == 0 || ins < outs - 1 {
        return Err("a folder whose streams do not fit");
    }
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
    Ok(Folder { coders, bound_out_streams, unpack_sizes: Vec::new() })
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
        let mut header = vec![ENCODED_HEADER, K_PACK_INFO];
        number(&mut header, 0);
        number(&mut header, 1);
        header.push(K_SIZE);
        number(&mut header, 10);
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

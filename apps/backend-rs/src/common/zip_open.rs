//! The one way this crate opens a ZIP (security-review-2026-10-06.md SR-33).
//!
//! `ZipArchive::new` reserves a record (about 200 bytes) for every entry the
//! end of the central directory claims, before it reads any of them. zip's
//! own checks let a ZIP64 end record claim about one entry per 47 bytes of
//! file, so a file of a few GB asked for several times its size at once, and
//! a refused allocation aborts the whole backend (Web, WebDAV and FUSE
//! together). So the end records are read here first. An archive that claims
//! more entries than its size can hold, or more than [`MAX_ENTRIES`], is
//! refused before zip sees it.
//!
//! zip looks for the end record backwards from the end of the file and
//! takes the first one that holds together. This reads every candidate near
//! the end and goes by the largest claim among them, so it never judges by
//! a smaller count than zip would use.

use std::io::{Read, Seek, SeekFrom};

/// The most entries a ZIP may list: a few tens of MB of zip's records.
pub const MAX_ENTRIES: u64 = 200_000;
/// The least room one entry takes in the file: a local header and a central
/// one, with an empty name.
const MIN_ENTRY_BYTES: u64 = 30 + 46;
const EOCD_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
const EOCD64_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
const LOCATOR_SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
const EOCD_LEN: usize = 22;
const LOCATOR_LEN: usize = 20;
const EOCD64_LEN: usize = 56;
/// How far from the end the end record is looked for: past the longest
/// comment, with room for bytes after it (Python writes some).
const TAIL_WINDOW: u64 = EOCD_LEN as u64 + u16::MAX as u64 + 64 * 1024;
/// How far before its locator a ZIP64 end record is looked for. zip searches
/// from the offset the locator names up to the locator; in a real archive
/// that is the record itself, or as far as the bytes put in front of the
/// archive (a self-extractor's stub).
const EOCD64_WINDOW: u64 = 4 * 1024 * 1024;

/// `reader` as a ZIP, once its end records claim no more entries than it can
/// hold.
pub fn open<R: Read + Seek>(mut reader: R) -> Result<zip::ZipArchive<R>, String> {
    let size = reader.seek(SeekFrom::End(0)).map_err(|error| error.to_string())?;
    let claimed = claimed_entries(&mut reader, size)?;
    if claimed > MAX_ENTRIES {
        return Err(format!("the ZIP claims {claimed} entries; more than {MAX_ENTRIES} are not opened"));
    }
    if claimed.saturating_mul(MIN_ENTRY_BYTES) > size {
        return Err(format!("the ZIP claims {claimed} entries, more than its {size} bytes can hold"));
    }
    reader.seek(SeekFrom::Start(0)).map_err(|error| error.to_string())?;
    zip::ZipArchive::new(reader).map_err(|error| error.to_string())
}

fn read_at<R: Read + Seek>(reader: &mut R, offset: u64, len: usize) -> Result<Vec<u8>, String> {
    reader.seek(SeekFrom::Start(offset)).map_err(|error| error.to_string())?;
    let mut buffer = Vec::with_capacity(len);
    reader
        .take(len as u64)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    Ok(buffer)
}

fn u16_at(bytes: &[u8], at: usize) -> u64 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]]) as u64
}

fn u64_at(bytes: &[u8], at: usize) -> u64 {
    let mut word = [0u8; 8];
    word.copy_from_slice(&bytes[at..at + 8]);
    u64::from_le_bytes(word)
}

/// The largest entry count any end record near the end of the file claims.
fn claimed_entries<R: Read + Seek>(reader: &mut R, size: u64) -> Result<u64, String> {
    let tail_start = size.saturating_sub(TAIL_WINDOW);
    let tail = read_at(reader, tail_start, (size - tail_start) as usize)?;
    let mut claimed = None;
    for at in (0..tail.len().saturating_sub(EOCD_LEN - 1)).rev() {
        if tail[at..at + 4] != EOCD_SIGNATURE {
            continue;
        }
        let record = &tail[at..at + EOCD_LEN];
        let position = tail_start + at as u64;
        // zip's own test: the comment ends inside the file.
        if position + EOCD_LEN as u64 + u16_at(record, 20) > size {
            continue;
        }
        // 0xFFFF says "see the ZIP64 record"; zip then takes that record's.
        let count16 = u16_at(record, 8).max(u16_at(record, 10));
        let count = match zip64_claim(reader, position)? {
            Some(count64) if count16 == u16::MAX as u64 => count64,
            Some(count64) => count16.max(count64),
            None => count16,
        };
        claimed = Some(claimed.unwrap_or(0).max(count));
    }
    claimed.ok_or_else(|| "no end of central directory near the end of the file".to_string())
}

/// The largest count of the ZIP64 end records the locator before the end
/// record at `eocd_position` can lead zip to, if there is a locator.
fn zip64_claim<R: Read + Seek>(reader: &mut R, eocd_position: u64) -> Result<Option<u64>, String> {
    let Some(locator_position) = eocd_position.checked_sub(LOCATOR_LEN as u64) else {
        return Ok(None);
    };
    let locator = read_at(reader, locator_position, LOCATOR_LEN)?;
    if locator.len() < LOCATOR_LEN || locator[..4] != LOCATOR_SIGNATURE {
        return Ok(None);
    }
    let named = u64_at(&locator, 8);
    if named >= locator_position {
        // zip refuses this locator.
        return Ok(None);
    }
    if locator_position - named > EOCD64_WINDOW {
        return Err("the ZIP64 end record is too far from where its locator says".to_string());
    }
    let region = read_at(reader, named, (locator_position - named) as usize)?;
    let mut claimed = None;
    for at in 0..region.len().saturating_sub(EOCD64_LEN - 1) {
        if region[at..at + 4] == EOCD64_SIGNATURE {
            let record = &region[at..at + EOCD64_LEN];
            let count = u64_at(record, 24).max(u64_at(record, 32));
            claimed = Some(claimed.unwrap_or(0).max(count));
        }
    }
    Ok(claimed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    /// A ZIP64 end: the record claiming `count` entries at `eocd64_offset`,
    /// its locator, and the 32-bit end record that sends zip to them.
    fn zip64_end(count: u64, eocd64_offset: u64) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend(EOCD64_SIGNATURE);
        out.extend(44u64.to_le_bytes()); // size of the rest of the record
        out.extend(45u16.to_le_bytes());
        out.extend(45u16.to_le_bytes());
        out.extend(0u32.to_le_bytes()); // this disk
        out.extend(0u32.to_le_bytes()); // disk with the directory
        out.extend(count.to_le_bytes()); // entries on this disk
        out.extend(count.to_le_bytes()); // entries
        out.extend(0u64.to_le_bytes()); // directory size
        out.extend(0u64.to_le_bytes()); // directory offset
        out.extend(LOCATOR_SIGNATURE);
        out.extend(0u32.to_le_bytes());
        out.extend(eocd64_offset.to_le_bytes());
        out.extend(1u32.to_le_bytes());
        out.extend(EOCD_SIGNATURE);
        out.extend([0xff; 16]);
        out.extend(0u16.to_le_bytes());
        out
    }

    #[test]
    fn an_ordinary_zip_opens() {
        let mut bytes = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(Cursor::new(&mut bytes));
            for name in ["a.txt", "b/c.txt"] {
                writer.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
                writer.write_all(b"hello").unwrap();
            }
            writer.finish().unwrap();
        }
        let archive = open(Cursor::new(bytes)).unwrap();
        assert_eq!(archive.len(), 2);
    }

    /// One entry claimed per 47 bytes of junk: zip's own checks pass it (and
    /// reserve a record for each); here it is refused, as it cannot hold that
    /// many entries.
    #[test]
    fn a_claim_the_file_cannot_hold_is_refused() {
        let junk = 1024 * 1024;
        let count = junk as u64 / 47;
        let mut bytes = vec![0u8; junk];
        bytes.extend(zip64_end(count, junk as u64));
        let error = open(Cursor::new(bytes)).unwrap_err();
        assert!(error.contains("more than its"), "{error}");
    }

    /// A claim past the cap, in a (sparse) file big enough to hold it.
    #[test]
    fn a_claim_past_the_cap_is_refused() {
        let path = std::env::temp_dir().join(format!("rag-zip-cap-{}.zip", uuid::Uuid::new_v4()));
        let count = MAX_ENTRIES + 1;
        let offset = count * MIN_ENTRY_BYTES;
        let mut file = std::fs::File::create(&path).unwrap();
        file.seek(SeekFrom::Start(offset)).unwrap();
        file.write_all(&zip64_end(count, offset)).unwrap();
        drop(file);
        let error = open(std::fs::File::open(&path).unwrap()).unwrap_err();
        assert!(error.contains("are not opened"), "{error}");
        std::fs::remove_file(&path).unwrap();
    }

    /// A record zip would find by searching from where the locator points
    /// counts too, not only the one right before the locator.
    #[test]
    fn every_record_zip_could_find_counts() {
        let junk = 4096;
        let mut bytes = vec![0u8; junk];
        // A big claim at the named offset, then padding, then a small one.
        bytes.extend(&zip64_end(1_000_000, 0)[..EOCD64_LEN]);
        bytes.extend(vec![0u8; 100]);
        let small = zip64_end(1, junk as u64);
        bytes.extend(&small);
        let error = open(Cursor::new(bytes)).unwrap_err();
        assert!(error.contains("claims 1000000 entries"), "{error}");
    }

    #[test]
    fn a_file_without_an_end_record_is_refused() {
        assert!(open(Cursor::new(vec![0u8; 1000])).is_err());
    }

    /// No other code opens a ZIP itself.
    #[test]
    fn every_zip_is_opened_here() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel == "src/common/zip_open.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains("ZipArchive::new") || line.contains("ZipArchive::with_config") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "open ZIPs with common::zip_open::open:\n{}", found.join("\n"));
    }
}

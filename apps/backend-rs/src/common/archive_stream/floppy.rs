//! Floppy images of the 8-bit machines, told apart by what they hold: an
//! Apple II disk (a `.dsk` of 35 or 40 tracks in either sector order, or a
//! `.woz` flux image of a 5.25-inch disk, decoded from its bitstream) with
//! DOS 3.3 or ProDOS on it, an Amstrad CPC or Spectrum +3 `.dsk` (CP/M's
//! directory), and an MSX or PC `.dsk` of a FAT volume (read by the FAT reader).
//! A disk holds a few hundred kilobytes, so the files are read into memory
//! when the listing is made; nothing a disk declares is trusted past its size.

use super::{fsimage, Flow, Item, Visit};
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};

/// The largest image read (a disk is under 2 MiB; a WOZ with its extras under 4).
const IMAGE_MAX: u64 = 16 * 1024 * 1024;
/// The most files a disk lists, and the most bytes all of them together make.
const ENTRIES_MAX: usize = 20_000;
const FILES_TOTAL_MAX: usize = 64 * 1024 * 1024;
/// The most bytes of one ProDOS file (its end of file is a 24-bit number).
const FILE_MAX: usize = 4 * 1024 * 1024;
const DEPTH_MAX: usize = 16;

struct Entry {
    name: String,
    data: Vec<u8>,
    modified: Option<String>,
    is_dir: bool,
}

/// Hands the entries to the visitor, in name order.
fn emit(mut entries: Vec<Entry>, only: Option<&str>, visit: Visit) -> Result<(), String> {
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    for entry in entries {
        if only.is_some_and(|wanted| wanted != super::normalize(&entry.name)) {
            continue;
        }
        let item = Item { name: entry.name.clone(), size: if entry.is_dir { 0 } else { entry.data.len() as u64 }, is_dir: entry.is_dir, last_modified: entry.modified.clone() };
        if let Flow::Stop = visit(&item, &mut Cursor::new(entry.data))? {
            return Ok(());
        }
    }
    Ok(())
}

/// An Apple II text file as text: the high bit its DOS sets on every character
/// is cleared (when most characters carry it), and a carriage return is a new line.
fn apple_text(mut data: Vec<u8>) -> Vec<u8> {
    let high = data.iter().filter(|byte| **byte >= 0x80).count();
    let strip = high * 2 > data.len();
    for byte in &mut data {
        if strip {
            *byte &= 0x7f;
        }
        if *byte == 0x0d {
            *byte = b'\n';
        }
    }
    data
}

/// A name made safe to show: no separator, no control character.
fn clean(name: &str) -> String {
    name.chars().map(|c| if c == '/' || c == '\\' || c.is_control() { '_' } else { c }).collect()
}

fn le16(bytes: &[u8], at: usize) -> usize {
    usize::from(bytes[at]) | usize::from(bytes[at + 1]) << 8
}

/// Where the data of an Apple II sector is: its logical number in DOS 3.3's order, and in ProDOS's, to its physical place on the track.
const DOS_TO_PHYSICAL: [usize; 16] = [0, 13, 11, 9, 7, 5, 3, 1, 14, 12, 10, 8, 6, 4, 2, 15];
const PRODOS_TO_PHYSICAL: [usize; 16] = [0, 2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15];

/// An Apple II disk: the sectors by track and physical sector.
struct Apple {
    sectors: Vec<u8>,
    tracks: usize,
}

impl Apple {
    /// The sectors of a `.dsk`-style image, whose sectors come in DOS 3.3's order or in ProDOS's.
    fn from_image(bytes: &[u8], prodos_order: bool) -> Self {
        let tracks = bytes.len() / 4096;
        let mut sectors = vec![0u8; tracks * 4096];
        for track in 0..tracks {
            for logical in 0..16 {
                let physical = if prodos_order { PRODOS_TO_PHYSICAL[logical] } else { DOS_TO_PHYSICAL[logical] };
                let from = track * 4096 + logical * 256;
                let to = (track * 16 + physical) * 256;
                sectors[to..to + 256].copy_from_slice(&bytes[from..from + 256]);
            }
        }
        Self { sectors, tracks }
    }

    fn dos_sector(&self, track: usize, sector: usize) -> Option<&[u8]> {
        if track >= self.tracks || sector >= 16 {
            return None;
        }
        let at = (track * 16 + DOS_TO_PHYSICAL[sector]) * 256;
        self.sectors.get(at..at + 256)
    }

    fn block(&self, block: usize) -> Option<Vec<u8>> {
        let (track, within) = (block / 8, block % 8);
        if track >= self.tracks {
            return None;
        }
        let mut bytes = Vec::with_capacity(512);
        for half in 0..2 {
            let at = (track * 16 + PRODOS_TO_PHYSICAL[within * 2 + half]) * 256;
            bytes.extend_from_slice(self.sectors.get(at..at + 256)?);
        }
        Some(bytes)
    }

    fn is_dos33(&self) -> bool {
        self.dos_sector(17, 0).is_some_and(|vtoc| usize::from(vtoc[1]) < self.tracks && vtoc[2] < 16 && (1..=3).contains(&vtoc[3]) && vtoc[0x35] == 16 && le16(vtoc, 0x36) == 256 && matches!(vtoc[0x34], 35 | 40))
    }

    fn is_prodos(&self) -> bool {
        self.block(2).is_some_and(|key| key[0] == 0 && key[1] == 0 && key[4] >> 4 == 0xf && key[4] & 15 != 0 && key[0x23] == 0x27 && key[0x24] == 0x0d)
    }
}

fn dos_type_suffix(kind: u8) -> &'static str {
    match kind {
        0x00 => ".txt",
        0x01 => ".int",
        0x02 => ".bas",
        0x04 => ".bin",
        0x08 => ".s",
        0x10 => ".rel",
        0x20 => ".a",
        0x40 => ".b",
        _ => "",
    }
}

/// The bytes of a DOS 3.3 file, from its track/sector list.
fn dos_file(apple: &Apple, track: usize, sector: usize, kind: u8) -> Vec<u8> {
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    let mut seen = HashSet::new();
    let (mut list_track, mut list_sector) = (track, sector);
    while seen.insert((list_track, list_sector)) && seen.len() <= 600 {
        let Some(list) = apple.dos_sector(list_track, list_sector) else { break };
        for index in 0..122 {
            pairs.push((usize::from(list[0x0c + index * 2]), usize::from(list[0x0d + index * 2])));
        }
        (list_track, list_sector) = (usize::from(list[1]), usize::from(list[2]));
        if list_track == 0 {
            break;
        }
    }
    while pairs.last() == Some(&(0, 0)) {
        pairs.pop();
    }
    let mut data = Vec::with_capacity(pairs.len() * 256);
    for (track, sector) in pairs {
        // A pair of zeros inside the list is a hole of a random-access file.
        match if track == 0 && sector == 0 { None } else { apple.dos_sector(track, sector) } {
            Some(bytes) => data.extend_from_slice(bytes),
            None => data.extend_from_slice(&[0u8; 256]),
        }
    }
    match kind & 0x7f {
        0x00 => {
            if let Some(end) = data.iter().position(|byte| *byte == 0) {
                data.truncate(end);
            }
            data = apple_text(data);
        }
        0x04 | 0x40 if data.len() >= 4 => data.truncate((4 + le16(&data, 2)).min(data.len())),
        0x01 | 0x02 | 0x20 if data.len() >= 2 => data.truncate((2 + le16(&data, 0)).min(data.len())),
        _ => {}
    }
    data
}

fn dos33(apple: &Apple) -> Result<Vec<Entry>, String> {
    let vtoc = apple.dos_sector(17, 0).ok_or("this disk has no DOS 3.3 volume table")?;
    let (mut track, mut sector) = (usize::from(vtoc[1]), usize::from(vtoc[2]));
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut total = 0usize;
    while seen.insert((track, sector)) && seen.len() <= 64 {
        let Some(catalog) = apple.dos_sector(track, sector) else { break };
        for index in 0..7 {
            let record = &catalog[0x0b + index * 35..0x0b + (index + 1) * 35];
            if record[0] == 0 || record[0] == 0xff {
                continue;
            }
            let name: String = record[3..33].iter().map(|byte| char::from(byte & 0x7f)).collect();
            let name = clean(name.trim_end());
            let kind = record[2] & 0x7f;
            let data = dos_file(apple, usize::from(record[0]), usize::from(record[1]), kind);
            total += data.len();
            if total > FILES_TOTAL_MAX || entries.len() >= ENTRIES_MAX {
                return Err("the files of this disk add up to more than is read".to_string());
            }
            entries.push(Entry { name: format!("{name}{}", dos_type_suffix(kind)), data, modified: None, is_dir: false });
        }
        (track, sector) = (usize::from(catalog[1]), usize::from(catalog[2]));
        if track == 0 {
            break;
        }
    }
    Ok(entries)
}

/// A ProDOS date and time (two words, then the minute and the hour).
fn prodos_time(bytes: &[u8]) -> Option<String> {
    let date = le16(bytes, 0);
    let (day, month, year) = (date & 31, (date >> 5) & 15, date >> 9);
    let (minute, hour) = (usize::from(bytes[2]), usize::from(bytes[3]));
    ((1..=12).contains(&month) && day >= 1 && hour < 24 && minute < 60).then(|| format!("{:04}-{month:02}-{day:02} {hour:02}:{minute:02}:00", if year < 40 { 2000 + year } else { 1900 + year }))
}

struct ProDos<'a> {
    apple: &'a Apple,
    total: usize,
}

impl ProDos<'_> {
    fn block(&self, number: usize) -> Result<Vec<u8>, String> {
        self.apple.block(number).ok_or_else(|| "a ProDOS block lies outside this disk".to_string())
    }

    /// The bytes of a file by its storage type (1 seedling, 2 sapling, 3 tree), as many as its end of file says.
    fn file(&mut self, storage: u8, key: usize, eof: usize) -> Result<Vec<u8>, String> {
        if eof > FILE_MAX {
            return Err("a file of this ProDOS disk is larger than is read".to_string());
        }
        self.total += eof;
        if self.total > FILES_TOTAL_MAX {
            return Err("the files of this disk add up to more than is read".to_string());
        }
        let wanted = eof.div_ceil(512);
        let mut data_blocks: Vec<usize> = Vec::new();
        match storage {
            1 => data_blocks.push(key),
            2 => {
                let index = self.block(key)?;
                data_blocks.extend((0..256).map(|i| usize::from(index[i]) | usize::from(index[256 + i]) << 8));
            }
            _ => {
                let master = self.block(key)?;
                for slot in 0..128 {
                    if data_blocks.len() >= wanted {
                        break;
                    }
                    let pointer = usize::from(master[slot]) | usize::from(master[256 + slot]) << 8;
                    if pointer == 0 {
                        data_blocks.extend(std::iter::repeat_n(0, 256));
                    } else {
                        let index = self.block(pointer)?;
                        data_blocks.extend((0..256).map(|i| usize::from(index[i]) | usize::from(index[256 + i]) << 8));
                    }
                }
            }
        }
        let mut data = Vec::with_capacity(eof);
        for pointer in data_blocks.into_iter().take(wanted) {
            // A pointer of zero is a hole of a sparse file.
            if pointer == 0 && storage != 1 {
                data.extend_from_slice(&[0u8; 512]);
            } else {
                data.extend_from_slice(&self.block(pointer)?);
            }
        }
        data.truncate(eof);
        Ok(data)
    }

    /// The entries of the directory whose key block is `key`, under `prefix`.
    fn directory(&mut self, key: usize, prefix: &str, depth: usize, entries: &mut Vec<Entry>) -> Result<(), String> {
        let mut seen = HashSet::new();
        let mut block = key;
        let mut first = true;
        while seen.insert(block) && seen.len() <= 1024 {
            let data = self.block(block)?;
            for index in 0..13 {
                if first && index == 0 {
                    continue;
                }
                let at = 4 + index * 39;
                let record = &data[at..at + 39];
                let (storage, name_len) = (record[0] >> 4, usize::from(record[0] & 15));
                if storage == 0 || name_len == 0 {
                    continue;
                }
                let name = clean(&String::from_utf8_lossy(&record[1..1 + name_len]));
                let (file_type, key_block) = (record[0x10], le16(record, 0x11));
                let eof = usize::from(record[0x15]) | usize::from(record[0x16]) << 8 | usize::from(record[0x17]) << 16;
                let modified = prodos_time(&record[0x21..0x25]).or_else(|| prodos_time(&record[0x18..0x1c]));
                if entries.len() >= ENTRIES_MAX {
                    return Err("this disk has too many files".to_string());
                }
                let mut shown = format!("{prefix}{name}");
                match storage {
                    1..=3 => {
                        // A text file with no extension is given one, so that it opens as text.
                        if file_type == 0x04 && !name.contains('.') {
                            shown.push_str(".txt");
                        }
                        let mut data = self.file(storage, key_block, eof)?;
                        if file_type == 0x04 {
                            data = apple_text(data);
                        }
                        entries.push(Entry { name: shown, data, modified, is_dir: false });
                    }
                    0x0d => {
                        entries.push(Entry { name: shown.clone(), data: Vec::new(), modified, is_dir: true });
                        if depth < DEPTH_MAX {
                            self.directory(key_block, &format!("{shown}/"), depth + 1, entries)?;
                        }
                    }
                    // A GS/OS file with two forks: the key block holds one small entry for each.
                    5 => {
                        let extended = self.block(key_block)?;
                        for (fork, suffix) in [(0usize, ""), (256, ".rsrc")] {
                            let part = &extended[fork..fork + 8];
                            let fork_eof = usize::from(part[5]) | usize::from(part[6]) << 8 | usize::from(part[7]) << 16;
                            if (1..=3).contains(&(part[0] & 15)) && (fork_eof > 0 || fork == 0) {
                                let data = self.file(part[0] & 15, le16(part, 1), fork_eof)?;
                                entries.push(Entry { name: format!("{shown}{suffix}"), data, modified: modified.clone(), is_dir: false });
                            }
                        }
                    }
                    _ => {}
                }
            }
            first = false;
            block = le16(&data, 2);
            if block == 0 {
                break;
            }
        }
        Ok(())
    }
}

fn prodos(apple: &Apple) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    ProDos { apple, total: 0 }.directory(2, "", 0, &mut entries)?;
    Ok(entries)
}

fn apple_entries(apple: &Apple) -> Result<Vec<Entry>, String> {
    if apple.is_dos33() {
        dos33(apple)
    } else if apple.is_prodos() {
        prodos(apple)
    } else {
        Err("this Apple II disk holds neither a DOS 3.3 nor a ProDOS file system that is read".to_string())
    }
}

/// The nibbles Apple II disks write: the 64 values a six-bit number goes by.
const NIBBLES: [u8; 64] = [
    0x96, 0x97, 0x9a, 0x9b, 0x9d, 0x9e, 0x9f, 0xa6, 0xa7, 0xab, 0xac, 0xad, 0xae, 0xaf, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb9, 0xba, 0xbb, 0xbc, 0xbd, 0xbe, 0xbf, 0xcb, 0xcd, 0xce, 0xcf, 0xd3, 0xd6, 0xd7, 0xd9, 0xda,
    0xdb, 0xdc, 0xdd, 0xde, 0xdf, 0xe5, 0xe6, 0xe7, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff,
];

/// The nibbles of a track's bitstream, which is read round twice so that a sector across the end of the track is whole.
fn track_nibbles(bits: &[u8], bit_count: usize) -> Vec<u8> {
    let bit_count = bit_count.min(bits.len() * 8);
    let mut out = Vec::with_capacity(bit_count / 8 * 2);
    let mut value = 0u8;
    for _ in 0..2 {
        for index in 0..bit_count {
            value = value << 1 | (bits[index >> 3] >> (7 - (index & 7))) & 1;
            if value & 0x80 != 0 {
                out.push(value);
                value = 0;
            }
        }
    }
    out
}

fn four_and_four(first: u8, second: u8) -> u8 {
    (first << 1 | 1) & second
}

/// The 256 bytes of a data field's 342 nibbles and its checksum nibble (none when a nibble is not one a disk writes, or the checksum is wrong).
fn decode_sector(nibbles: &[u8]) -> Option<[u8; 256]> {
    let mut table = [0xffu8; 256];
    for (value, nibble) in NIBBLES.iter().enumerate() {
        table[usize::from(*nibble)] = value as u8;
    }
    let mut buffer = [0u8; 342];
    let mut running = 0u8;
    for (index, nibble) in nibbles.iter().take(342).enumerate() {
        let value = table[usize::from(*nibble)];
        if value == 0xff {
            return None;
        }
        running ^= value;
        buffer[index] = running;
    }
    if table[usize::from(*nibbles.get(342)?)] != running {
        return None;
    }
    // The first 86 bytes hold the low two bits (in reverse order) of the 256 that follow, for three bytes each.
    let mut out = [0u8; 256];
    for (index, byte) in out.iter_mut().enumerate() {
        let low = buffer[index % 86] >> (index / 86 * 2) & 3;
        *byte = buffer[86 + index] << 2 | (low & 1) << 1 | low >> 1;
    }
    Some(out)
}

/// The sectors of a WOZ image of a 5.25-inch disk.
fn woz_disk(bytes: &[u8]) -> Result<Apple, String> {
    let bad = || "this WOZ image is not readable".to_string();
    if bytes.len() < 12 || bytes[4..8] != [0xff, 0x0a, 0x0d, 0x0a] {
        return Err(bad());
    }
    let version = bytes[3].wrapping_sub(b'0');
    let (mut info, mut tmap, mut trks) = (None::<&[u8]>, None::<&[u8]>, None::<&[u8]>);
    let mut at = 12usize;
    while at + 8 <= bytes.len() {
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
        let Some(body) = bytes.get(at + 8..at + 8 + size) else { break };
        match &bytes[at..at + 4] {
            b"INFO" => info = Some(body),
            b"TMAP" => tmap = Some(body),
            b"TRKS" => trks = Some(body),
            _ => {}
        }
        at += 8 + size;
    }
    let (info, tmap, trks) = (info.ok_or_else(bad)?, tmap.ok_or_else(bad)?, trks.ok_or_else(bad)?);
    if info.len() < 2 || info[1] != 1 {
        return Err("this WOZ image is of a disk that is not a 5.25-inch one".to_string());
    }
    let tracks = 35usize;
    let mut sectors = vec![0u8; tracks * 4096];
    let mut found = vec![false; tracks * 16];
    for track in 0..tracks {
        // The whole track sits at the quarter-track a multiple of four, and the ones next to it.
        let Some(index) = [track * 4, track * 4 + 1, (track * 4).wrapping_sub(1)].into_iter().filter_map(|quarter| tmap.get(quarter).copied()).find(|index| *index != 0xff) else { continue };
        let index = usize::from(index);
        let (bits, bit_count): (&[u8], usize) = if version == 1 {
            let Some(entry) = trks.get(index * 6656..(index + 1) * 6656) else { continue };
            (&entry[..6646], usize::from(entry[6648]) | usize::from(entry[6649]) << 8)
        } else {
            let Some(head) = trks.get(index * 8..index * 8 + 8) else { continue };
            let (block, count) = (usize::from(head[0]) | usize::from(head[1]) << 8, usize::from(head[2]) | usize::from(head[3]) << 8);
            let bit_count = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
            let Some(data) = bytes.get(block * 512..block * 512 + count * 512) else { continue };
            (data, bit_count)
        };
        let nibbles = track_nibbles(bits, bit_count);
        let mut position = 0usize;
        while position + 11 <= nibbles.len() {
            if nibbles[position..position + 3] != [0xd5, 0xaa, 0x96] {
                position += 1;
                continue;
            }
            let field = &nibbles[position + 3..position + 11];
            let (found_track, sector) = (usize::from(four_and_four(field[2], field[3])), usize::from(four_and_four(field[4], field[5])));
            position += 11;
            if found_track != track || sector >= 16 {
                continue;
            }
            // The data field follows within a few nibbles.
            let Some(data_at) = (position..(position + 60).min(nibbles.len().saturating_sub(2))).find(|at| nibbles[*at..*at + 3] == [0xd5, 0xaa, 0xad]) else { continue };
            if let Some(bytes) = nibbles.get(data_at + 3..data_at + 3 + 343).and_then(decode_sector) {
                if !found[track * 16 + sector] {
                    sectors[(track * 16 + sector) * 256..(track * 16 + sector + 1) * 256].copy_from_slice(&bytes);
                    found[track * 16 + sector] = true;
                }
                position = data_at + 3 + 343;
            }
        }
    }
    if !found.iter().any(|sector| *sector) {
        return Err("no sector of this WOZ image could be decoded (a disk in a format of its own)".to_string());
    }
    Ok(Apple { sectors, tracks })
}

fn read_image(file: &mut File) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
    file.take(IMAGE_MAX).read_to_end(&mut bytes).map_err(super::io_text)?;
    Ok(bytes)
}

/// The directory of a CP/M disk (the Amstrad CPC's, the Spectrum +3's) in a `.dsk`.
fn cpc(bytes: &[u8]) -> Result<Vec<Entry>, String> {
    let bad = |words: &str| format!("this CPC disk image is not readable ({words})");
    if bytes.len() < 256 {
        return Err(bad("too short"));
    }
    let extended = bytes.starts_with(b"EXTENDED");
    let (tracks, sides) = (usize::from(bytes[0x30]), usize::from(bytes[0x31]));
    let standard_size = usize::from(bytes[0x32]) | usize::from(bytes[0x33]) << 8;
    if tracks == 0 || sides == 0 || tracks > 100 || sides > 2 {
        return Err(bad("tracks"));
    }
    // Each track: its sectors in the order of their ids.
    let mut disk_tracks: Vec<Vec<(u8, Vec<u8>)>> = Vec::new();
    let mut offset = 256usize;
    for number in 0..tracks * sides {
        let size = if extended { usize::from(*bytes.get(0x34 + number).ok_or_else(|| bad("track table"))?) * 256 } else { standard_size };
        if size == 0 {
            disk_tracks.push(Vec::new());
            continue;
        }
        let track = bytes.get(offset..offset + size.min(bytes.len().saturating_sub(offset))).ok_or_else(|| bad("track"))?;
        if track.len() < 0x18 || !track.starts_with(b"Track-Info") {
            return Err(bad("track mark"));
        }
        let count = usize::from(track[0x15]);
        let mut sectors: Vec<(u8, Vec<u8>)> = Vec::new();
        let mut data_at = 0x100usize;
        for index in 0..count.min(29) {
            let info = track.get(0x18 + index * 8..0x20 + index * 8).ok_or_else(|| bad("sector table"))?;
            let nominal = 128usize << (info[3] & 7).min(6);
            let stored = if extended { le16(info, 6) } else { nominal };
            if stored == 0 {
                continue;
            }
            if let Some(data) = track.get(data_at..data_at + stored.min(nominal)) {
                sectors.push((info[2], data.to_vec()));
            }
            data_at += stored;
        }
        sectors.sort_by_key(|(id, _)| *id);
        disk_tracks.push(sectors);
        offset += size;
    }
    let first_id = disk_tracks.iter().flatten().map(|(id, _)| *id).min().ok_or_else(|| bad("no sectors"))?;
    let preferred = match first_id & 0xc0 {
        0xc0 => 0usize,
        0x40 => 2,
        _ => 1,
    };
    let mut candidates = vec![preferred];
    candidates.extend((0..4).filter(|reserved| *reserved != preferred));
    let mut fallback: Option<(Vec<u8>, usize)> = None;
    for reserved in candidates {
        let logical: Vec<u8> = disk_tracks.iter().skip(reserved).flatten().flat_map(|(_, data)| data.iter().copied()).collect();
        if logical.len() < 2048 {
            continue;
        }
        let (valid, live) = cpm_directory_check(&logical[..2048]);
        if valid && live > 0 {
            return cpm_files(&logical);
        }
        if valid && fallback.is_none() {
            fallback = Some((logical, live));
        }
    }
    match fallback {
        Some((logical, _)) => cpm_files(&logical),
        None => Err(bad("no CP/M directory")),
    }
}

/// Whether 2048 bytes are a CP/M directory, and how many of its 64 records are files.
fn cpm_directory_check(directory: &[u8]) -> (bool, usize) {
    let mut live = 0;
    for record in directory.as_chunks::<32>().0 {
        match record[0] {
            0xe5 => {}
            0..=15 => {
                if record[1..12].iter().any(|byte| !(0x20..0x7f).contains(&(byte & 0x7f))) {
                    return (false, 0);
                }
                live += 1;
            }
            _ => return (false, 0),
        }
    }
    (true, live)
}

/// One directory record of a file: its extent number, its record count, its block pointers.
type Extent = (usize, usize, Vec<usize>);

fn cpm_files(logical: &[u8]) -> Result<Vec<Entry>, String> {
    const BLOCK: usize = 1024;
    let blocks = logical.len() / BLOCK;
    let wide = blocks >= 256;
    // The extents of each file, by (user, name).
    let mut files: BTreeMap<(u8, String), Vec<Extent>> = BTreeMap::new();
    for record in logical[..2048].as_chunks::<32>().0 {
        if record[0] > 15 {
            continue;
        }
        let name: String = record[1..9].iter().map(|byte| char::from(byte & 0x7f)).collect();
        let extension: String = record[9..12].iter().map(|byte| char::from(byte & 0x7f)).collect();
        let (name, extension) = (name.trim_end().to_string(), extension.trim_end().to_string());
        let full = if extension.is_empty() { name } else { format!("{name}.{extension}") };
        let extent = usize::from(record[12] & 0x1f) | usize::from(record[14]) << 5;
        let pointers: Vec<usize> = if wide { record[16..32].as_chunks::<2>().0.iter().map(|pair| usize::from(pair[0]) | usize::from(pair[1]) << 8).collect() } else { record[16..32].iter().map(|byte| usize::from(*byte)).collect() };
        files.entry((record[0], full)).or_default().push((extent, usize::from(record[15]), pointers));
    }
    let mut entries = Vec::new();
    for ((user, name), mut extents) in files {
        extents.sort_by_key(|(extent, _, _)| *extent);
        let mut data = Vec::new();
        let mut records = 0usize;
        for (_, count, pointers) in &extents {
            records += count;
            for pointer in pointers.iter().take_while(|pointer| **pointer != 0).copied() {
                if let Some(block) = logical.get(pointer * BLOCK..(pointer + 1) * BLOCK) {
                    data.extend_from_slice(block);
                }
            }
        }
        data.truncate(records * 128);
        let name = clean(&name);
        entries.push(Entry { name: if user == 0 { name } else { format!("user{user}/{name}") }, data, modified: None, is_dir: false });
        if entries.len() > ENTRIES_MAX {
            return Err("this disk has too many files".to_string());
        }
    }
    Ok(entries)
}

/// Every file of the floppy image `file`, whatever it holds.
pub(super) fn walk(file: &mut File, only: Option<&str>, visit: Visit) -> Result<(), String> {
    let length = file.metadata().map_err(super::io_text)?.len();
    let mut head = [0u8; 512];
    file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
    let have = file.read(&mut head).map_err(super::io_text)?;
    let head = &head[..have];
    if head.starts_with(b"MV - CPC") || head.starts_with(b"EXTENDED") {
        return emit(cpc(&read_image(file)?)?, only, visit);
    }
    if head.starts_with(b"WOZ1") || head.starts_with(b"WOZ2") {
        let apple = woz_disk(&read_image(file)?)?;
        return emit(apple_entries(&apple)?, only, visit);
    }
    if matches!(length, 143_360 | 163_840) {
        let bytes = read_image(file)?;
        // The sectors come in DOS 3.3's order, or in ProDOS's.
        for prodos_order in [false, true] {
            let apple = Apple::from_image(&bytes, prodos_order);
            if apple.is_dos33() || apple.is_prodos() {
                return emit(apple_entries(&apple)?, only, visit);
            }
        }
    }
    if fsimage::is_floppy_fat(head, length) {
        return fsimage::walk_fat(file, only, visit);
    }
    Err("this .dsk is not an Apple II (DOS 3.3 or ProDOS), Amstrad CPC or FAT floppy image that is read".to_string())
}

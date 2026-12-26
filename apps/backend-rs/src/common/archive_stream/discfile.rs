//! The disc images that are not the sectors themselves: a CSO (CISO, the
//! zlib-compressed blocks of a PSP or PS2 disc), which is read as the disc
//! it holds (its ISO 9660 volume, by the reader of `optical`), and the two
//! descriptions of a disc whose sectors are in the neighbouring file, which
//! the archive reader is not given: an Alcohol 120% `.mds` (the `.mdf` beside
//! it) and a CloneCD `.ccd` (the `.img` beside it). Of those, what the
//! description says is shown as one text.

use super::{diskimage, optical, Cut, Flow, Item, Visit};
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Cso,
    Mds,
    Ccd,
}

impl Kind {
    pub(super) fn of_name(name: &str) -> Option<Self> {
        let ends = |suffix: &str| name.ends_with(suffix);
        Some(if ends(".cso") {
            Kind::Cso
        } else if ends(".mds") {
            Kind::Mds
        } else if ends(".ccd") {
            Kind::Ccd
        } else {
            return None;
        })
    }

    pub(super) fn token(self) -> &'static str {
        match self {
            Kind::Cso => "cso",
            Kind::Mds => "mds",
            Kind::Ccd => "ccd",
        }
    }

    pub(super) fn parse(token: &str) -> Option<Self> {
        Some(match token {
            "cso" => Kind::Cso,
            "mds" => Kind::Mds,
            "ccd" => Kind::Ccd,
            _ => return None,
        })
    }
}

/// The most blocks a CSO may index, and the largest block it may have.
const BLOCKS_MAX: u64 = 16 * 1024 * 1024;
const BLOCK_MAX: u64 = 1024 * 1024;
/// How many decoded blocks are kept.
const KEPT: usize = 16;
/// The most of a description read.
const DESCRIPTION_MAX: u64 = 4 * 1024 * 1024;

/// A CSO as a disk: a read decodes the blocks it touches.
struct Cso<'a> {
    file: &'a mut File,
    index: Vec<u32>,
    shift: u32,
    block: u64,
    length: u64,
    at: u64,
    kept: Vec<(u64, Vec<u8>)>,
    budget: u64,
    cut: Cut,
}

impl<'a> Cso<'a> {
    fn open(file: &'a mut File, budget: u64, cut: &Cut) -> Result<Self, String> {
        let io = super::io_text;
        let total = file.seek(SeekFrom::End(0)).map_err(io)?;
        file.seek(SeekFrom::Start(0)).map_err(io)?;
        let mut head = [0u8; 24];
        file.read_exact(&mut head).map_err(|_| "this is not a CSO".to_string())?;
        if &head[..4] != b"CISO" {
            return Err("this is not a CSO (no CISO mark)".to_string());
        }
        let header_size = u64::from(u32::from_le_bytes([head[4], head[5], head[6], head[7]]));
        let length = u64::from_le_bytes([head[8], head[9], head[10], head[11], head[12], head[13], head[14], head[15]]);
        let block = u64::from(u32::from_le_bytes([head[16], head[17], head[18], head[19]]));
        let shift = u32::from(head[21]);
        if !(512..=BLOCK_MAX).contains(&block) || !block.is_power_of_two() || shift > 8 {
            return Err("the blocks of this CSO are not of a size that is read".to_string());
        }
        let count = length.div_ceil(block);
        if count == 0 || count > BLOCKS_MAX || header_size < 24 || header_size + (count + 1) * 4 > total {
            return Err("the index of this CSO is not readable".to_string());
        }
        let mut raw = vec![0u8; ((count + 1) * 4) as usize];
        file.seek(SeekFrom::Start(header_size)).map_err(io)?;
        file.read_exact(&mut raw).map_err(io)?;
        let index = raw.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]])).collect();
        Ok(Self { file, index, shift, block, length, at: 0, kept: Vec::new(), budget, cut: cut.clone() })
    }

    fn decode(&mut self, number: u64) -> std::io::Result<Vec<u8>> {
        let other = |text: &str| std::io::Error::other(text.to_string());
        let (first, last) = (self.index[number as usize], self.index[number as usize + 1]);
        let (from, to) = (u64::from(first & 0x7fff_ffff) << self.shift, u64::from(last & 0x7fff_ffff) << self.shift);
        let expect = self.block.min(self.length - number * self.block);
        if to < from || to - from > self.block * 2 {
            return Err(other("a block of this CSO has an impossible size"));
        }
        let mut packed = vec![0u8; (to - from) as usize];
        self.file.seek(SeekFrom::Start(from))?;
        self.file.read_exact(&mut packed)?;
        let mut out = Vec::new();
        if first & 0x8000_0000 != 0 {
            out = packed;
            out.truncate(expect as usize);
        } else {
            if self.budget < expect {
                self.cut.0.set(true);
                return Err(other("the disc image decodes to more than is read"));
            }
            self.budget -= expect;
            flate2::read::DeflateDecoder::new(&packed[..]).take(expect + 1).read_to_end(&mut out)?;
            if out.len() as u64 > expect {
                return Err(other("a block of this CSO decodes to more than it says"));
            }
        }
        // A block that decodes short leaves the rest as it was: zero.
        out.resize(expect as usize, 0);
        Ok(out)
    }
}

impl Read for Cso<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.length || buf.is_empty() {
            return Ok(0);
        }
        let number = self.at / self.block;
        let inside = (self.at % self.block) as usize;
        let slot = match self.kept.iter().position(|(kept, _)| *kept == number) {
            Some(slot) => slot,
            None => {
                let bytes = self.decode(number)?;
                if self.kept.len() >= KEPT {
                    self.kept.remove(0);
                }
                self.kept.push((number, bytes));
                self.kept.len() - 1
            }
        };
        let block = &self.kept[slot].1;
        let count = buf.len().min(block.len().saturating_sub(inside));
        buf[..count].copy_from_slice(&block[inside..inside + count]);
        self.at += count as u64;
        Ok(count)
    }
}

impl Seek for Cso<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let target = match to {
            SeekFrom::Start(place) => i128::from(place),
            SeekFrom::Current(by) => i128::from(self.at) + i128::from(by),
            SeekFrom::End(by) => i128::from(self.length) + i128::from(by),
        };
        self.at = u64::try_from(target).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        Ok(self.at)
    }
}

fn number(bytes: &[u8], at: usize, width: usize) -> Option<u64> {
    let part = bytes.get(at..at.checked_add(width)?)?;
    Some(part.iter().rev().fold(0u64, |acc, byte| acc << 8 | u64::from(*byte)))
}

/// What an Alcohol 120% `.mds` says: the sessions and tracks, and the file the sectors are in.
fn mds_text(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() < 0x58 || &bytes[..16] != b"MEDIA DESCRIPTOR" {
        return Err("this is not an Alcohol 120% descriptor (no MEDIA DESCRIPTOR mark)".to_string());
    }
    let bad = || "this Alcohol 120% descriptor is not readable".to_string();
    let medium = number(bytes, 18, 2).ok_or_else(bad)?;
    let medium_name = match medium {
        0x00 => "CD-ROM",
        0x01 => "CD-R",
        0x02 => "CD-RW",
        0x10 => "DVD-ROM",
        0x12 => "DVD-R",
        _ => "unknown",
    };
    let sessions = number(bytes, 20, 2).ok_or_else(bad)?;
    let sessions_at = number(bytes, 0x50, 4).ok_or_else(bad)? as usize;
    let mut text = format!(
        "Alcohol 120% media descriptor\nVersion: {}.{}\nMedium: {medium_name} (0x{medium:04x})\nSessions: {sessions}\n",
        bytes[16], bytes[17]
    );
    if sessions > 99 {
        return Err(bad());
    }
    let mut file_name: Option<String> = None;
    let mut tracks: Vec<String> = Vec::new();
    for session in 0..sessions as usize {
        let at = sessions_at + session * 24;
        let (Some(start), Some(end), Some(all), Some(first), Some(last), Some(tracks_at)) =
            (number(bytes, at, 4), number(bytes, at + 4, 4), number(bytes, at + 10, 1), number(bytes, at + 12, 2), number(bytes, at + 14, 2), number(bytes, at + 20, 4))
        else {
            return Err(bad());
        };
        text.push_str(&format!("Session {}: sectors {} to {}, tracks {first} to {last}\n", session + 1, start as u32 as i32, end as u32 as i32));
        for entry in 0..all.min(255) as usize {
            let track_at = tracks_at as usize + entry * 80;
            let (Some(mode), Some(point), Some(sector_size), Some(start_sector), Some(start_offset), Some(footer)) =
                (number(bytes, track_at, 1), number(bytes, track_at + 4, 1), number(bytes, track_at + 16, 2), number(bytes, track_at + 36, 4), number(bytes, track_at + 40, 8), number(bytes, track_at + 52, 4))
            else {
                return Err(bad());
            };
            // Points 1 to 99 are tracks; the others describe the lead-in.
            if !(1..=99).contains(&point) {
                continue;
            }
            let mode_name = match mode {
                0xa9 => "audio",
                0xaa => "mode 1",
                0xab => "mode 2",
                0xac => "mode 2 form 1",
                0xad => "mode 2 form 2",
                0xec => "mode 2 (XA, forms mixed)",
                0x00 => "DVD data",
                _ => "unknown",
            };
            tracks.push(format!("  Track {point}: {mode_name}, {sector_size} bytes a sector, starts at sector {start_sector} (byte {start_offset} of the data file)\n"));
            if file_name.is_none() && footer != 0 {
                let footer = footer as usize;
                if let (Some(name_at), Some(wide)) = (number(bytes, footer, 4), number(bytes, footer + 4, 4)) {
                    let rest = bytes.get(name_at as usize..).unwrap_or(&[]);
                    file_name = Some(if wide != 0 {
                        let units: Vec<u16> = rest.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes([pair[0], pair[1]])).take_while(|unit| *unit != 0).collect();
                        String::from_utf16_lossy(&units)
                    } else {
                        String::from_utf8_lossy(rest.split(|byte| *byte == 0).next().unwrap_or(&[])).into_owned()
                    });
                }
            }
        }
        for line in tracks.drain(..) {
            text.push_str(&line);
        }
    }
    if let Some(name) = file_name {
        text.push_str(&format!("Data file: {name} (the .mdf beside this descriptor)\n"));
    }
    Ok(text)
}

/// What a CloneCD `.ccd` says: its sessions and tracks (the `.img` is beside it).
fn ccd_text(bytes: &[u8]) -> Result<String, String> {
    let source = String::from_utf8_lossy(bytes);
    let mut sections: Vec<(String, Vec<(String, String)>)> = Vec::new();
    for line in source.lines() {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            sections.push((name.trim().to_string(), Vec::new()));
        } else if let (Some((key, value)), Some(section)) = (line.split_once('='), sections.last_mut()) {
            section.1.push((key.trim().to_string(), value.trim().to_string()));
        }
    }
    if !sections.iter().any(|(name, _)| name.eq_ignore_ascii_case("CloneCD")) {
        return Err("this is not a CloneCD control file (no [CloneCD] section)".to_string());
    }
    let find = |section: &str, key: &str| -> Option<String> {
        sections.iter().find(|(name, _)| name.eq_ignore_ascii_case(section))?.1.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)).map(|(_, value)| value.clone())
    };
    let mut text = String::from("CloneCD control file\n");
    for (label, section, key) in [("Version", "CloneCD", "Version"), ("TOC entries", "Disc", "TocEntries"), ("Sessions", "Disc", "Sessions"), ("CD-Text length", "Disc", "CDTextLength"), ("Catalog", "Disc", "CATALOG")] {
        if let Some(value) = find(section, key) {
            text.push_str(&format!("{label}: {value}\n"));
        }
    }
    for (name, pairs) in &sections {
        let get = |key: &str| pairs.iter().find(|(pair_key, _)| pair_key.eq_ignore_ascii_case(key)).map(|(_, value)| value.as_str());
        let lower = name.to_ascii_lowercase();
        if lower.starts_with("entry") {
            if let Some(point) = get("Point").and_then(|value| value.strip_prefix("0x").or(Some(value)).and_then(|value| u32::from_str_radix(value, 16).ok())) {
                if (1..=99).contains(&point) {
                    text.push_str(&format!("Track {point}: session {}, start sector {}\n", get("Session").unwrap_or("?"), get("PLBA").unwrap_or("?")));
                }
            }
        } else if lower.starts_with("track") {
            let mode = match get("MODE") {
                Some("0") => "audio",
                Some("1") => "mode 1",
                Some("2") => "mode 2",
                Some(other) => other,
                None => "?",
            };
            text.push_str(&format!("{name}: {mode}\n"));
        }
    }
    text.push_str("Sectors: the .img file beside this control file\n");
    Ok(text)
}

/// Every file of the disc a CSO holds, or the one text of a description.
pub(super) fn walk(kind: Kind, file: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    match kind {
        Kind::Cso => {
            let mut disk = Cso::open(file, budget, cut)?;
            match optical::walk_optical(&mut disk, only, false, &mut *visit) {
                Err(words) if words == optical::NO_ISO => diskimage::walk_disk(&mut disk, only, visit),
                other => other,
            }
        }
        Kind::Mds | Kind::Ccd => {
            let mut bytes = Vec::new();
            file.seek(SeekFrom::Start(0)).map_err(super::io_text)?;
            file.take(DESCRIPTION_MAX).read_to_end(&mut bytes).map_err(super::io_text)?;
            let (name, text) = if kind == Kind::Mds { ("mds-info.txt", mds_text(&bytes)?) } else { ("ccd-info.txt", ccd_text(&bytes)?) };
            if only.is_some_and(|wanted| wanted != name) {
                return Ok(());
            }
            let item = Item { name: name.to_string(), size: text.len() as u64, is_dir: false, last_modified: None };
            let _ = matches!(visit(&item, &mut Cursor::new(text.into_bytes()))?, Flow::Stop);
            Ok(())
        }
    }
}

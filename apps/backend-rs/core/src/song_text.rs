//! The words a song file carries, read from the file's first bytes: a PMD
//! song's title, composer, arranger and memo (fm-music-viewer-f12-2026-11-15.md,
//! the plan fm-music-viewer-2026-11-14.md F12).
//!
//! The bytes are a stranger's: a song uploaded to the drive, or one a share's
//! visitor wrote. Nothing here indexes past the slice it was given (every
//! read goes through [`at`] and `get`), every loop is bounded by a constant,
//! and the result is a few kilobytes at most whatever the file says. What is
//! returned is the song's own bytes (Shift_JIS for the PC-98 formats), not
//! yet text: the caller decodes them (`common::song_tags`), which is where
//! the `encoding_rs` crate is.
//!
//! The layout is read from 98fmplayer's `pmd_get_memo` and `pmd_data_init`
//! (fmdriver/fmdriver_pmd.c) and checked against the two real songs of
//! `scripts/fm-audio/pmd-test/fixtures`, not copied; the browser's sniff of
//! the same layout is `pmdSniff.ts` of the FM viewer, which this must agree
//! with (a test holds the two to the same fixtures).

/// The largest song the engine loads: the parts' addresses are 16 bits.
pub const PMD_SONG_MAX: usize = 0xffff;

/// How many first bytes the sniff and the text read are given: a song of
/// [`PMD_SONG_MAX`] bytes whole, and one byte more, which says that a longer
/// file is not one (the engine takes none).
pub const PMD_HEAD_BYTES: usize = PMD_SONG_MAX + 1;

/// The extensions a PMD song has that other types have too (`.m` is MATLAB
/// and Objective-C, `.m2` Macaulay2, `.mz` is not PMD's alone). By its name
/// alone a file of these is nothing; its bytes decide ([`looks_like_pmd`]).
pub const PMD_EXTENSIONS: [&str; 3] = ["m", "m2", "mz"];

/// The extension of an MGS song (MGSDRV's): its own, and claimed by name; its
/// bytes still decide whether the title is read ([`looks_like_mgs`]).
pub const MGS_EXTENSIONS: [&str; 1] = ["mgs"];

/// Whether the server reads a title out of a file of this extension. The
/// other song types (MDX, KSS, VGM, S98...) are claimed by name and read by
/// the stages that bring their engines.
pub fn reads_text(extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    PMD_EXTENSIONS.contains(&extension.as_str()) || MGS_EXTENSIONS.contains(&extension.as_str()) || extension == SYX_EXTENSION || extension == OPM_EXTENSION || extension == MUC_EXTENSION || extension == MDX_EXTENSION
}

/// Whether the extension is an MGS song's.
pub fn is_mgs_extension(extension: &str) -> bool {
    MGS_EXTENSIONS.contains(&extension.trim_start_matches('.').to_ascii_lowercase().as_str())
}

/// How far into an MGS file the text block may end: the title is at most 1 KiB
/// (MGSC's manual), after the 8 bytes of `MGS` + version + CR LF.
const MGS_TEXT_MAX: usize = 8 + 1024 + 2;
const MGS_EOF: u8 = 0x1a;

/// Whether the first bytes of a file are an MGS song's text block: `MGS`, a
/// version of three letters or digits (`313`, or `A13` for a compressed one),
/// CR LF, a title line, CR LF and the 0x1A that ends the text (the public
/// analysis of the format: digital-sound-antiques/mgsc `mgs-format.md`; the
/// engine's own test is only the three letters, libkss's `KSS_isMGSdata`).
/// The binary header after it is the engine's to check; this reads no more
/// than the text.
pub fn looks_like_mgs(head: &[u8]) -> bool {
    if head.len() < 11 || !head.starts_with(b"MGS") || !head[3..6].iter().all(u8::is_ascii_alphanumeric) || head[6..8] != *b"\r\n" {
        return false;
    }
    // MGS_TEXT_MAX is where the 0x1A of the longest title is: it is inside the window
    let window = &head[8..head.len().min(MGS_TEXT_MAX + 1)];
    window.iter().position(|&byte| byte == MGS_EOF).is_some_and(|end| end >= 2 && window[end - 2..end] == *b"\r\n")
}

/// An MGS song's title (the line after the version, as libkss reads it: up to
/// the CR), as the file has it (Shift_JIS or ASCII). `None` when the bytes are
/// not the text block of an MGS song; a song with an empty title has no title
/// and no other words (MGS has no composer line).
pub fn mgs_lines(head: &[u8]) -> Option<SongLines> {
    if !looks_like_mgs(head) {
        return None;
    }
    let line = &head[8..];
    let end = line.iter().position(|&byte| byte == b'\r')?;
    let title = &line[..end.min(MAX_LINE_BYTES)];
    Some(SongLines { title: (!title.is_empty()).then(|| title.to_vec()), ..SongLines::default() })
}

const PART_COUNT: usize = 11;
/// Where the tone table's address is, in the data after the chip byte.
const TONE_ADDRESS_AT: usize = 0x18;
const HEADER_WITH_TONES: usize = 0x1a;
const HEADER_WITHOUT_TONES: usize = 0x18;
const END_OF_PART: u8 = 0x80;

/// A little-endian 16-bit word at `offset` of `data`; `None` past its end.
fn at(data: &[u8], offset: usize) -> Option<usize> {
    let low = *data.get(offset)?;
    let high = *data.get(offset.checked_add(1)?)?;
    Some(usize::from(low) | (usize::from(high) << 8))
}

/// Whether the first bytes of a file are a PMD song: a chip byte of 0 (the
/// YM2608) or 1 (the X68000's YM2151), the addresses of the eleven parts in
/// the header after it, each inside the file and not inside the header, the
/// tone table's address when the header has one, and a 0x80 (a part's end)
/// at or after the last part's start. The first part is where the data
/// starts or one byte after. A text starts with neither a 0 nor a 1.
///
/// `head` is the whole file when it is a song (at most [`PMD_SONG_MAX`]
/// bytes); a longer one is none.
pub fn looks_like_pmd(head: &[u8]) -> bool {
    if head.len() <= HEADER_WITHOUT_TONES + 1 || head.len() > PMD_SONG_MAX {
        return false;
    }
    if head[0] > 1 {
        return false;
    }
    let data = &head[1..];
    let tones = data[0] != HEADER_WITHOUT_TONES as u8;
    let header_end = if tones { HEADER_WITH_TONES } else { HEADER_WITHOUT_TONES };
    if data.len() <= header_end {
        return false;
    }
    let Some(first) = at(data, 0) else { return false };
    if first > header_end + 1 {
        return false;
    }
    let mut last = 0usize;
    for part in 0..PART_COUNT {
        let Some(start) = at(data, part * 2) else { return false };
        if start < header_end || start >= data.len() {
            return false;
        }
        last = last.max(start);
    }
    if tones {
        let Some(table) = at(data, TONE_ADDRESS_AT) else { return false };
        if table < header_end || table > data.len() {
            return false;
        }
    }
    data.get(last..).is_some_and(|rest| rest.contains(&END_OF_PART))
}

/// The most strings of the table that are looked at: the table's entries
/// before the title (up to 3) and the title, composer, arranger and memo
/// lines after it. A real song has a handful; the driver's own limit is a
/// byte-sized index.
const MAX_ENTRIES: usize = 3 + 3 + MAX_MEMO_LINES;
/// The memo lines kept.
pub const MAX_MEMO_LINES: usize = 64;
/// The most bytes of one line kept (a title or a memo line is a few dozen
/// characters; a longer string is cut, not refused).
pub const MAX_LINE_BYTES: usize = 1024;

/// A song's words as the file has them: Shift_JIS (a PMD song's, and a `.muc` that is not UTF-8)
/// without the end 0, an empty line left out.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SongLines {
    pub title: Option<Vec<u8>>,
    pub composer: Option<Vec<u8>>,
    pub arranger: Option<Vec<u8>>,
    pub memo: Vec<Vec<u8>>,
    /// The lines are UTF-8 and not Shift_JIS (a `.muc` file whose bytes are UTF-8).
    pub utf8: bool,
}

impl SongLines {
    pub fn is_empty(&self) -> bool {
        self.title.is_none() && self.composer.is_none() && self.arranger.is_none() && self.memo.is_empty()
    }
}

/// A PMD song's title, composer, arranger and memo (98fmplayer's
/// `pmd_get_memo`). `song` is the whole file. A file without the table (the
/// first part at 0x18, no tone table, or a table with no memo flag) has none
/// of them: `None`, which is not an error. A string that never ends before
/// the file does is left out.
///
/// The memo table sits just before the tone table: its address four bytes
/// before, a flag two bytes before (0x40, or 0x41 and above with 0xfe after
/// it). The table is addresses of 0-ended strings, ended by a 0 address: the
/// names of the PCM files first (one, two from flag 0x42, three from 0x48),
/// then the title, the composer, the arranger and the memo.
pub fn pmd_lines(song: &[u8]) -> Option<SongLines> {
    if song.len() > PMD_SONG_MAX || *song.first()? > 1 {
        return None;
    }
    let data = &song[1..];
    if data.len() < 2 {
        return None;
    }
    if at(data, 0)? == HEADER_WITHOUT_TONES {
        return None;
    }
    if data.len() < TONE_ADDRESS_AT + 2 {
        return None;
    }
    let tone_ptr = at(data, TONE_ADDRESS_AT)?;
    if tone_ptr < 4 || data.len() < tone_ptr {
        return None;
    }
    let flag_low = *data.get(tone_ptr - 2)?;
    let flag_high = *data.get(tone_ptr - 1)?;
    if flag_low != 0x40 && (flag_high != 0xfe || flag_low < 0x41) {
        return None;
    }
    let skip = 1 + usize::from(flag_low >= 0x42) + usize::from(flag_low >= 0x48);
    let mut table = at(data, tone_ptr - 4)?;

    let mut strings: Vec<Option<&[u8]>> = Vec::new();
    for _ in 0..MAX_ENTRIES {
        // `data.len() >= table + 2` and a non-zero address: the table's end is a zero.
        let Some(address) = at(data, table) else { break };
        if address == 0 {
            break;
        }
        strings.push(string_at(data, address));
        table += 2;
    }

    let line = |index: usize| -> Option<Vec<u8>> {
        let bytes = strings.get(index).copied().flatten()?;
        (!bytes.is_empty()).then(|| bytes.to_vec())
    };
    let lines = SongLines {
        title: line(skip),
        composer: line(skip + 1),
        arranger: line(skip + 2),
        memo: (skip + 3..strings.len()).filter_map(line).take(MAX_MEMO_LINES).collect(),
        utf8: false,
    };
    Some(lines)
}

/// The 0-ended string at `address`, without its end; `None` when no 0 comes
/// before the data ends (98fmplayer's `pmd_check_str`). Only as many bytes
/// as one line keeps (and one to see whether the string goes on) are looked
/// at: a longer string is cut, which the caller cannot tell from a short one
/// that ends there.
fn string_at(data: &[u8], address: usize) -> Option<&[u8]> {
    let tail = data.get(address..)?;
    let end = tail.iter().position(|&byte| byte == 0)?;
    Some(&tail[..end.min(MAX_LINE_BYTES)])
}

// ---------------------------------------------------------------- `.syx`: a bank of a Yamaha FM synthesizer's voices

/// `.syx` is the extension of every MIDI System Exclusive file there is; the server claims it only when the first message is a voice dump of the DX7 (six
/// operators) or of the DX21, TX81Z or DX11 (four): [`looks_like_syx`]. The page's own sniff is `syxSniff.ts`, which this agrees with.
pub const SYX_EXTENSION: &str = "syx";

/// How many first bytes the sniff and the names are read from: a bulk dump of 32 voices whole (`F0 43 0n 09 20 00`, 4096 bytes, a checksum, `F7`).
pub const SYX_HEAD_BYTES: usize = 6 + 32 * 128 + 2;

/// The machines whose voices a `.syx` file may hold, as the first message says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyxFamily {
    /// The DX7: six operators (`09 20 00`, 32 voices; or `00 01 1B`, one voice).
    Dx7,
    /// The DX21, DX100, TX81Z and DX11: four operators (`04 20 00` or `04 10 00`, 32 voices).
    Tx81z,
}

impl SyxFamily {
    /// What [`crate::song_text`]'s caller names the format.
    pub fn format(self) -> &'static str {
        match self {
            SyxFamily::Dx7 => "syx-dx7",
            SyxFamily::Tx81z => "syx-tx81z",
        }
    }
}

const SYX_VOICE_BYTES: usize = 128;
const SYX_EXPANDED_BYTES: usize = 155;
const SYX_NAME_BYTES: usize = 10;

/// Which machine's voices the first message of `head` holds: Yamaha's id 0x43, a dump (the high four bits of the next byte are 0, whatever the channel in
/// the low four), and the format and length bytes of one of the three kinds of dump.
pub fn syx_family(head: &[u8]) -> Option<SyxFamily> {
    let header = head.get(..6)?;
    if header[0] != 0xf0 || header[1] != 0x43 || header[2] & 0xf0 != 0 {
        return None;
    }
    match (header[3], header[4], header[5]) {
        (0x09, 0x20, 0x00) | (0x00, 0x01, 0x1b) => Some(SyxFamily::Dx7),
        (0x04, 0x20 | 0x10, 0x00) => Some(SyxFamily::Tx81z),
        _ => None,
    }
}

/// Whether the first bytes of a file are a voice dump of these machines.
pub fn looks_like_syx(head: &[u8]) -> bool {
    syx_family(head).is_some()
}

/// The names of the voices of the first message of `head`, as the file has them (ten bytes each, trailing spaces kept: the caller makes them text). **Only a message the page
/// would read** (`syxParse.ts`'s rule): its length is the format's (4104 for a bank, 163 for the DX7's one voice), it is closed by an `F7`, and no byte of it between the header and
/// the `F7` has the high bit (a status byte ends a message). A cut message, a longer one or one with a status byte inside has no names, and nothing is read past the message's end.
/// The checksum is not looked at: a dump whose sum is wrong is read all the same, by the page as here.
pub fn syx_voice_names(head: &[u8]) -> Option<(SyxFamily, Vec<[u8; SYX_NAME_BYTES]>)> {
    let family = syx_family(head)?;
    let single = family == SyxFamily::Dx7 && head[3] == 0x00;
    let (voices, stride, name_at, length) = match (family, single) {
        (SyxFamily::Dx7, true) => (1, SYX_EXPANDED_BYTES, 145, 6 + SYX_EXPANDED_BYTES + 2),
        (SyxFamily::Dx7, false) => (32, SYX_VOICE_BYTES, 118, SYX_HEAD_BYTES),
        (SyxFamily::Tx81z, _) => (32, SYX_VOICE_BYTES, 57, SYX_HEAD_BYTES),
    };
    let message = head.get(..length)?;
    if message[length - 1] != 0xf7 || message[1..length - 1].iter().any(|&byte| byte >= 0x80) {
        return None;
    }
    let names = (0..voices)
        .filter_map(|voice| {
            let from = 6 + voice * stride + name_at;
            message[..length - 2].get(from..from + SYX_NAME_BYTES)?.try_into().ok()
        })
        .collect();
    Some((family, names))
}

// ---- Furnace's `.fur` and DefleMask's `.dmf`: told by the first 16 bytes of the module, unpacked as far as that.
//
// Both are zlib streams (the engine also reads them raw). `.dmf` is also the extension of X-Tracker's modules (a tracker the viewer's tracker player
// plays), so neither is taken by its name: the sniff is the page's (`furnaceSniff.ts`), which this agrees with (fm-music-viewer-f10-2026-11-20.md).

/// Furnace's extension.
pub const FUR_EXTENSION: &str = "fur";
/// DefleMask's extension.
pub const DMF_EXTENSION: &str = "dmf";
/// How many first bytes the sniffs read (a zlib stream's first block is far shorter than this).
pub const FURNACE_HEAD_BYTES: usize = 4096;

const FUR_MAGIC: &[u8; 16] = b"-Furnace module-";
const FUR_MAGIC_DS0: &[u8; 16] = b"Furnace-B module";
const DMF_MAGIC: &[u8; 16] = b".DelekDefleMask.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FurnaceKind {
    Fur,
    Dmf,
}

/// Which module the first bytes are: Furnace's mark or DefleMask's, raw or at the start of a zlib stream (a first byte whose low nibble is 8 and a
/// header whose 16-bit value is a multiple of 31, as zlib's own check says).
pub fn furnace_kind(head: &[u8]) -> Option<FurnaceKind> {
    use std::io::Read;
    let head = &head[..head.len().min(FURNACE_HEAD_BYTES)];
    let mark = |m: &[u8]| -> Option<FurnaceKind> {
        if m == FUR_MAGIC || m == FUR_MAGIC_DS0 {
            Some(FurnaceKind::Fur)
        } else if m == DMF_MAGIC {
            Some(FurnaceKind::Dmf)
        } else {
            None
        }
    };
    if head.len() >= 16 {
        if let Some(kind) = mark(&head[..16]) {
            return Some(kind);
        }
    }
    if head.len() < 2 || head[0] & 0x0f != 8 || ((u16::from(head[0]) << 8) | u16::from(head[1])) % 31 != 0 {
        return None;
    }
    let mut unpacked = [0u8; 16];
    flate2::read::ZlibDecoder::new(head).read_exact(&mut unpacked).ok()?;
    mark(&unpacked)
}

/// Whether the first bytes of a file are a Furnace module.
pub fn looks_like_fur(head: &[u8]) -> bool {
    furnace_kind(head) == Some(FurnaceKind::Fur)
}

/// Whether the first bytes of a file are a DefleMask module.
pub fn looks_like_dmf(head: &[u8]) -> bool {
    furnace_kind(head) == Some(FurnaceKind::Dmf)
}

// ---- FM voice files (`.opm`, `.tfi`, `.dmp`, `.y12`): one voice (a bank, for `.opm`) of the OPM or the OPN family, told from the other files that share the extension by what each is.
//
// The sniffs are the browser's (`voiceFileSniff.ts` of the FM viewer), which these must agree with (fm-music-viewer-f11-2026-11-20.md). None has a mark inside, so each says
// what the format's own layout fixes: its length where it has one (`.tfi` is 42 bytes, `.y12` 128, `.dmp` 50 or 51: a longer file is not one), and every field inside the range
// the format gives it. A `.dmp` of a macro instrument (Game Boy, NES, ...) has no operators: it is not claimed. A Windows minidump (`MDMP`) and any file whose first byte is over 11
// are not a `.dmp` of DefleMask.

/// VOPM's bank: its voices' names are read (`@:n name` lines).
pub const OPM_EXTENSION: &str = "opm";

/// The extensions of the FM voice files.
pub const VOICE_FILE_EXTENSIONS: [&str; 4] = ["opm", "tfi", "dmp", "y12"];

/// A `.tfi` file is 42 bytes; a read of one more byte tells a longer file.
pub const TFI_HEAD_BYTES: usize = 43;
/// A `.y12` file is 128 bytes.
pub const Y12_HEAD_BYTES: usize = 129;
/// A `.dmp` of an FM instrument is 50 bytes (version 10) or 51 (versions 9 and 11).
pub const DMP_HEAD_BYTES: usize = 52;
/// How many first bytes the `.opm` sniff reads (the viewer judges a longer file by the same).
pub const OPM_HEAD_BYTES: usize = 64 * 1024;

/// One operator's bytes in the order MULT TL AR D1R D1L RR AM RS DT D2R SSG-EG (a `.dmp`'s), checked against each field's range. The YM2151's DT byte is DT (0 to 7) and DT2 (0 to 3) << 4.
fn dmp_operator_ok(op: &[u8], arcade: bool) -> bool {
    let dt_ok = if arcade { op[8] & 15 <= 7 && op[8] >> 4 <= 3 } else { op[8] <= 7 };
    op.len() == 11 && op[0] <= 15 && op[1] <= 127 && op[2] <= 31 && op[3] <= 31 && op[4] <= 15 && op[5] <= 15 && op[6] <= 1 && op[7] <= 3 && dt_ok && op[9] <= 31 && op[10] <= 15
}

/// Whether the first bytes of a file are a DefleMask preset (`.dmp`) of a four-operator FM instrument (the YM2612's or the YM2151's): the version byte (9, 10 or 11), the
/// system byte (version 11: 2 = Genesis, 8 = YM2151), the instrument mode (FM), the operator count (version 9: 4), and 4 + 44 bytes of fields in range. The length is the format's.
pub fn looks_like_dmp(head: &[u8]) -> bool {
    let (system, fields) = match (head.first(), head.len()) {
        (Some(9), 51) if head[1] == 1 && head[2] == 1 => (2, 3),
        (Some(10), 50) if head[1] == 1 => (2, 2),
        (Some(11), 51) if matches!(head[1], 2 | 8) && head[2] == 1 => (head[1], 3),
        _ => return false,
    };
    // LFO (FMS or PMS), FB, ALG, LFO2 (AMS)
    let global = &head[fields..fields + 4];
    if global[0] > 7 || global[1] > 7 || global[2] > 7 || global[3] > 3 {
        return false;
    }
    head[fields + 4..].chunks(11).all(|op| dmp_operator_ok(op, system == 8))
}

/// Whether the first bytes of a file are a TFM Music Maker instrument (`.tfi`): 42 bytes, the algorithm and the feedback (0 to 7) and four operators of ten fields in range.
pub fn looks_like_tfi(head: &[u8]) -> bool {
    if head.len() != 42 || head[0] > 7 || head[1] > 7 {
        return false;
    }
    head[2..].chunks(10).all(|op| op[0] <= 15 && op[1] <= 7 && op[2] <= 127 && op[3] <= 3 && op[4] <= 31 && op[5] <= 31 && op[6] <= 31 && op[7] <= 15 && op[8] <= 15 && op[9] <= 15)
}

/// Whether the first bytes of a file are a Gens KMod voice dump (`.y12`): 128 bytes, four blocks of 16 (the YM2612's registers of an operator, then 9 bytes the format does not use)
/// and the algorithm and the feedback (0 to 7) after them.
pub fn looks_like_y12(head: &[u8]) -> bool {
    if head.len() != 128 || head[64] > 7 || head[65] > 7 {
        return false;
    }
    // DT/MUL, TL (0 to 127), RS/AR (bit 5 unused), AM/D1R (bits 5 and 6 unused), D2R (0 to 31), SL/RR, SSG-EG (0 to 15)
    head[..64].chunks(16).all(|op| op[1] <= 127 && op[2] & 0x20 == 0 && op[3] & 0x60 == 0 && op[4] <= 31 && op[6] <= 15)
}

/// The names of the voices of a VOPM bank (the rest of each `@:n name` line, as bytes), empty names left out. None when `head` is not a bank ([`looks_like_opm`]).
pub fn opm_voice_names(head: &[u8]) -> Option<Vec<&[u8]>> {
    if !looks_like_opm(head) {
        return None;
    }
    let mut names = Vec::new();
    for line in head.split(|&byte| byte == b'\n' || byte == b'\r') {
        let Some(rest) = line.trim_ascii_start().strip_prefix(b"@:") else { continue };
        // the first word is the voice's number
        let rest = rest.trim_ascii_start();
        let name = rest.iter().position(|byte| byte.is_ascii_whitespace()).map_or(&rest[rest.len()..], |at| &rest[at..]).trim_ascii();
        if !name.is_empty() {
            names.push(name);
        }
    }
    Some(names)
}

/// Whether the first bytes of a file are a VOPM bank (`.opm`): a text with a line `@:`, a line `CH:` and the four operator lines `M1:` `C1:` `M2:` `C2:` (a line may start with spaces
/// or tabs). A NUL byte is not text.
pub fn looks_like_opm(head: &[u8]) -> bool {
    if head.len() > OPM_HEAD_BYTES || head.contains(&0) {
        return false;
    }
    let mut seen = [false; 6];
    for line in head.split(|&byte| byte == b'\n' || byte == b'\r') {
        let line = line.trim_ascii_start();
        for (i, tag) in [&b"@:"[..], b"CH:", b"M1:", b"C1:", b"M2:", b"C2:"].into_iter().enumerate() {
            if line.starts_with(tag) {
                seen[i] = true;
            }
        }
    }
    seen.iter().all(|&found| found)
}

// ---- MUCOM88's MML (`.muc`): a text, told from the other texts that share the extension by what it is made of.
//
// The sniff is the browser's (`mucText.ts` of the FM viewer, `looksLikeMuc`), which this must agree with: a known tag line and a part line that
// is MML, or three part lines that are MML. Every decision is on ASCII: MML is ASCII, a part line's MML comes before its comment, and the
// non-ASCII bytes of a Shift_JIS or UTF-8 file are in its comments and its tags, which are only copied out.

/// The one extension of MUCOM88's MML.
pub const MUC_EXTENSION: &str = "muc";

/// How many first bytes the sniff and the tags read: the viewer reads the same, and judges a longer file by what it starts with.
pub const MUC_HEAD_BYTES: usize = 64 * 1024;

/// The largest `.muc` the engine reads.
pub const MUC_SONG_MAX: usize = 256 * 1024;

/// A line is read this far (bytes); the browser cuts at the same length (in characters).
const MUC_LINE_MAX: usize = 8192;
/// A file has this many lines read at most.
const MUC_LINES_MAX: usize = 20000;

/// The tags the MML reference names: the table of tags of the wiki's About-MUCOM88-Windows, all 17.
const MUC_KNOWN_TAGS: [&str; 17] = [
    "mucom88", "title", "composer", "author", "voice", "pcm", "date", "time", "comment", "driver", "invert", "album", "copyright", "ver", "mucver",
    "mmlhash", "uuid",
];

/// The lines of `head`: CR LF, CR and LF are each one break, a line is cut at [`MUC_LINE_MAX`] bytes, and the first [`MUC_LINES_MAX`] are given.
fn muc_text_lines(head: &[u8]) -> Vec<&[u8]> {
    let mut lines = Vec::new();
    let mut at = 0usize;
    while at <= head.len() && lines.len() < MUC_LINES_MAX {
        let mut end = at;
        while end < head.len() && head[end] != b'\n' && head[end] != b'\r' {
            end += 1;
        }
        lines.push(&head[at..end.min(at + MUC_LINE_MAX)]);
        if end >= head.len() {
            break;
        }
        at = if head[end] == b'\r' && head.get(end + 1) == Some(&b'\n') { end + 2 } else { end + 1 };
    }
    lines
}

fn is_blank(byte: u8) -> bool {
    byte == b' ' || byte == b'\t'
}

fn trim_blanks(mut bytes: &[u8]) -> &[u8] {
    while let [first, rest @ ..] = bytes {
        if !is_blank(*first) {
            break;
        }
        bytes = rest;
    }
    while let [rest @ .., last] = bytes {
        if !is_blank(*last) {
            break;
        }
        bytes = rest;
    }
    bytes
}

/// A tag line `#name value`: the name in lower case and the value's bytes (trimmed). A macro definition `#*1{..}` is none.
fn muc_tag(line: &[u8]) -> Option<(String, &[u8])> {
    let mut at = line.iter().position(|byte| !is_blank(*byte))?;
    if line.get(at) != Some(&b'#') {
        return None;
    }
    at += 1;
    while line.get(at).is_some_and(|byte| is_blank(*byte)) {
        at += 1;
    }
    let start = at;
    if !line.get(at).is_some_and(|byte| byte.is_ascii_alphabetic()) {
        return None;
    }
    while line.get(at).is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_') {
        at += 1;
    }
    // the name ends at a blank or the end of the line
    if line.get(at).is_some_and(|byte| !is_blank(*byte)) {
        return None;
    }
    let name = String::from_utf8_lossy(&line[start..at]).to_ascii_lowercase();
    Some((name, trim_blanks(&line[at..])))
}

/// A part line `ABC mml`: one to eleven part letters (A to K), blanks, and the MML (the rest of the line).
fn muc_part_body(line: &[u8]) -> Option<&[u8]> {
    let start = line.iter().position(|byte| !is_blank(*byte))?;
    let mut at = start;
    while line.get(at).is_some_and(|byte| (b'A'..=b'K').contains(byte)) {
        at += 1;
    }
    if at == start || at - start > 11 || !line.get(at).is_some_and(|byte| is_blank(*byte)) {
        return None;
    }
    while line.get(at).is_some_and(|byte| is_blank(*byte)) {
        at += 1;
    }
    Some(&line[at..])
}

/// Whether a part line's MML (before its `;` comment) is made of what MML is written with, and has a command a prose line does not.
fn muc_is_mml(body: &[u8]) -> bool {
    let body = body.split(|byte| *byte == b';').next().unwrap_or(&[]);
    let body = {
        let mut end = body.len();
        while end > 0 && is_blank(body[end - 1]) {
            end -= 1;
        }
        &body[..end]
    };
    const ALLOWED: &[u8] = b"@%^&|{}()[]<>/\\*+-=.,$:!\" \t";
    if body.is_empty() || !body.iter().all(|byte| byte.is_ascii_alphanumeric() || ALLOWED.contains(byte)) {
        return false;
    }
    body.windows(2).any(|pair| {
        let (command, next) = (pair[0], pair[1]);
        next.is_ascii_digit() && matches!(command, b't' | b'T' | b'@' | b'o' | b'l' | b'v' | b'C')
    })
}

/// The bytes the sniff and the tags are judged by, made as the viewer makes them (`decodeMuc` and `looksLikeMuc` of `mucText.ts`): a head as long as the
/// preview reads is cut at its last line break (the line the cut ended in the middle of is not read), a UTF-8 byte order mark is dropped, and so are the
/// 0x1a bytes that end a file the way MS-DOS and N88-BASIC ended it.
fn muc_judged(head: &[u8]) -> &[u8] {
    let mut head = head;
    if head.len() >= MUC_HEAD_BYTES {
        head = &head[..head.iter().rposition(|&byte| byte == b'\n').filter(|&at| at > 0).unwrap_or(head.len())];
    }
    if let Some(rest) = head.strip_prefix(&[0xef, 0xbb, 0xbf][..]) {
        head = rest;
    }
    while let [rest @ .., 0x1a] = head {
        head = rest;
    }
    head
}

/// Whether the first bytes of a file are MUCOM88's MML. Strict: the `.muc` extension is shared with other texts.
pub fn looks_like_muc(head: &[u8]) -> bool {
    if head.is_empty() || head.len() > MUC_SONG_MAX {
        return false;
    }
    let plain = head.iter().all(|&byte| byte != 0 && byte != 0x7f && (byte >= 0x20 || matches!(byte, 0x09 | 0x0a | 0x0d | 0x1a)));
    if !plain {
        return false;
    }
    let (mut tag, mut mml) = (false, 0usize);
    for line in muc_text_lines(muc_judged(head)) {
        if let Some((name, _)) = muc_tag(line) {
            if MUC_KNOWN_TAGS.contains(&name.as_str()) {
                tag = true;
            }
        }
        if muc_part_body(line).is_some_and(muc_is_mml) {
            mml += 1;
        }
    }
    (tag && mml >= 1) || mml >= 3
}

/// Whether `bytes` are UTF-8, or UTF-8 that ends in the middle of a character (the head was cut there: the preview's 64 KiB do not stop at a character).
fn is_utf8_or_cut(bytes: &[u8]) -> bool {
    match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none(),
    }
}

/// A `.muc` file's title, composer, author (as the arranger) and comment, as the file has them (UTF-8 or Shift_JIS: `utf8` says which). `None` for bytes
/// that are not MML.
///
/// The rule, the same as the viewer's (`readTags` of `mucCompile.ts`; `muc_lines_agree_with_the_viewer` holds the two to one corpus): a tag is any line that
/// begins `#name` wherever it is in the file; the first line of each name is the tag and **stays what it is when it is empty** (a later `#title` does not fill
/// an empty first one); the memo is the first `#comment` and nothing else (the reference has no `#memo`).
pub fn muc_lines(head: &[u8]) -> Option<SongLines> {
    if !looks_like_muc(head) {
        return None;
    }
    let body = muc_judged(head);
    let mut lines = SongLines { utf8: is_utf8_or_cut(body), ..SongLines::default() };
    let mut seen: Vec<String> = Vec::new();
    for line in muc_text_lines(body) {
        let Some((name, value)) = muc_tag(line) else { continue };
        if seen.contains(&name) {
            continue;
        }
        seen.push(name.clone());
        let value = &value[..value.len().min(MAX_LINE_BYTES)];
        if value.is_empty() {
            continue;
        }
        match name.as_str() {
            "title" => lines.title = Some(value.to_vec()),
            "composer" => lines.composer = Some(value.to_vec()),
            "author" => lines.arranger = Some(value.to_vec()),
            "comment" => lines.memo.push(value.to_vec()),
            _ => {}
        }
    }
    Some(lines)
}

// ---------------------------------------------------------------- `.mdx`: MXDRV's song (the X68000), `.bgm`: MuSICA's (MSX)

// `.mdx` is also Markdown with JSX, and `.bgm` is a name games gave to music of every format. Both are claimed only by their bytes: the same tests as
// the page's (`mdxSniff.ts`, `kssSniff.ts` of the FM viewer), which these must agree with.

/// The extension of MXDRV's songs, shared with Markdown + JSX.
pub const MDX_EXTENSION: &str = "mdx";
/// The first bytes the MDX sniff and the title are read from: what the preview reads. A file this long may be longer still, and then its offsets need not lie inside the bytes.
pub const MDX_HEAD_BYTES: usize = 64 * 1024;
/// The largest song the engine loads.
pub const MDX_SONG_MAX: usize = 1024 * 1024;
const MDX_TITLE_SEARCH: usize = 1024 + 3;
const MDX_NAME_MAX: usize = 255;
const MDX_SET_PCM8_MODE: u8 = 0xe8;

/// Where an MDX song's title ends, when `head` is the start of one: the title, CR LF, 0x1a, the name of the PDX file ended by 0, then the offsets of the
/// voices and of each track (9 tracks, 16 when the first begins with PCM8's 0xe8), big-endian 16 bits from the end of the name, in the file and not in
/// the table of offsets itself.
fn mdx_title_end(head: &[u8]) -> Option<usize> {
    if head.len() < 16 || head.len() > MDX_SONG_MAX {
        return None;
    }
    let limit = (head.len() - 3).min(MDX_TITLE_SEARCH);
    let mut end = None;
    for i in 0..limit {
        let byte = head[i];
        if byte == 0x00 {
            return None;
        }
        if byte == 0x0d && head[i + 1] == 0x0a && head[i + 2] == 0x1a {
            end = Some(i);
            break;
        }
        if byte == 0x1a {
            return None;
        }
    }
    let end = end?;
    let name_start = end + 3;
    let mut at = name_start;
    while at < head.len() && head[at] != 0x00 {
        if head[at] < 0x20 || at - name_start >= MDX_NAME_MAX {
            return None;
        }
        at += 1;
    }
    if at >= head.len() {
        return None;
    }
    let base = at + 1;
    if base + 4 > head.len() {
        return None;
    }
    let u16_at = |offset: usize| (usize::from(head[base + offset]) << 8) | usize::from(head[base + offset + 1]);
    let maybe_longer = head.len() >= MDX_HEAD_BYTES;
    let room = head.len() - base;
    let first = u16_at(2);
    let tracks = if first < room && head[base + first] == MDX_SET_PCM8_MODE { 16 } else { 9 };
    let table_end = 2 + 2 * tracks;
    if base + table_end > head.len() {
        return None;
    }
    let ok = |offset: usize| offset >= table_end && (maybe_longer || offset <= room);
    if !ok(u16_at(0)) || (0..tracks).any(|track| !ok(u16_at(2 + 2 * track))) {
        return None;
    }
    Some(end)
}

/// Whether the first bytes of a file are an MXDRV song's.
pub fn looks_like_mdx(head: &[u8]) -> bool {
    mdx_title_end(head).is_some()
}

/// An MDX song's title (Shift_JIS, as the file has it); a song with an empty title has no words. `None` for bytes that are not an MDX song.
pub fn mdx_lines(head: &[u8]) -> Option<SongLines> {
    let end = mdx_title_end(head)?;
    let title = &head[..end.min(MAX_LINE_BYTES)];
    Some(SongLines { title: (!title.is_empty()).then(|| title.to_vec()), ..SongLines::default() })
}

/// The extension of MuSICA's songs, shared with the music of every game that named it so.
pub const BGM_EXTENSION: &str = "bgm";
/// A BSAVE file's data is 64 KiB at most, and the 7-byte header.
pub const BGM_SONG_MAX: usize = 7 + 65535;
/// The first bytes the sniff reads: a song whole, and one byte more, which says that a longer file is not one.
pub const BGM_HEAD_BYTES: usize = BGM_SONG_MAX + 1;

/// Whether the first bytes of a file are a MuSICA song: libkss's `KSS_isBGMdata` (Kaens's detection), a weight for each sign and the file taken when the
/// sum is above 0, in the same order and with the same numbers as the page's `looksLikeMusica`. The 16-bit wraps of the C are kept.
pub fn looks_like_musica(head: &[u8]) -> bool {
    let size = head.len() as i64;
    if size < 7 + 1 + 17 * 2 || head[0] != 0xfe || head.len() > BGM_SONG_MAX {
        return false;
    }
    // a byte, or nothing where the index is outside the file (JS `undefined`)
    let byte = |at: i64| usize::try_from(at).ok().and_then(|at| head.get(at)).copied();
    let u16_at = |at: i64| -> i64 {
        if at + 1 < size {
            i64::from(byte(at).unwrap_or(0)) | (i64::from(byte(at + 1).unwrap_or(0)) << 8)
        } else if at < size {
            i64::from(byte(at).unwrap_or(0))
        } else {
            0
        }
    };
    let within = |x: i64, low: i64, high: i64| low <= x && x <= high;
    let base = u16_at(1);
    let sz = (8 + u16_at(3) - base) & 0xffff;
    let max_offset = sz.min(size);
    if base != 0 && !within(base, 0x4000, 0xff80) {
        return false;
    }
    let mut p = 7 + u16_at(5) - base;
    let mut y: i64 = 20;
    if !within(p, 0, size) {
        return false;
    }
    let mut min_offset = (p + 1 + 17 * 2) & 0xffff;
    if sz <= min_offset || size <= min_offset {
        return false;
    }
    if sz > size {
        y -= 15;
    } else {
        y += 5;
    }
    if !within(sz, 80, 16384) {
        y -= 10;
    }
    if byte(p).is_some_and(|b| b > 1) {
        y -= 20;
    } else {
        y += 5;
    }
    if size >= 0x60 && byte(0x50) == Some(0x42) && byte(0x51) == Some(0x54) && byte(0x52) == Some(0x4f) {
        y += 30;
    }
    if y <= 0 {
        return false;
    }
    let mut chp: Vec<i64> = Vec::new();
    p += 1;
    let mut i = 0;
    while i < 17 && y > 0 && p < max_offset {
        let mut t = u16_at(p);
        if t != 0 {
            t += 7 - base;
            if within(t, min_offset, sz - 1) {
                y += 3;
                chp.push(t);
                if p + chp.len() as i64 * 4 > min_offset {
                    min_offset = (p + chp.len() as i64 * 4) & 0xffff;
                }
            } else {
                y -= 15;
            }
        }
        i += 1;
        p += 2;
    }
    if chp.is_empty() || y <= 0 {
        return false;
    }
    let mut total_blocks = 0;
    let mut ff_seen = false;
    let mut c = 0;
    while c < chp.len() && y > 0 {
        p = chp[c];
        let mut t = u16_at(p);
        let mut blocks = 0;
        while y > 0 && p < max_offset {
            if t == 0 {
                p += 2;
                break;
            }
            t += 7 - base;
            if within(t, min_offset, max_offset - 1) {
                y += 10;
                if byte(p + 2).unwrap_or(0) == 0 {
                    y -= 10;
                }
                if byte(t - 1) == Some(0xff) {
                    y += 15;
                    ff_seen = true;
                }
            } else {
                y -= 15;
            }
            p += 3;
            t = u16_at(p);
            blocks += 1;
        }
        total_blocks += blocks;
        if blocks == 0 {
            y -= 15;
        }
        c += 1;
    }
    if total_blocks > 1 && !ff_seen {
        y -= 50;
    }
    p <= max_offset && y > 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOFI3: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI3.M2");
    const LOFI5: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI5.M2");
    const PLAY6: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/CC0-PLAY6.M86");

    /// A song of the layout `pmd_data_init` reads, after the chip byte: the
    /// addresses of eleven parts and the rhythm table (0x18 bytes), the tone
    /// table's address, the parts (a rest and a 0x80 each), the memo table's
    /// address and a flag (`flag_low` and 0xfe), then the tone table (empty),
    /// the memo table and its strings. The table has the PCM names first
    /// (as many as the flag says: one, two from 0x42, three from 0x48, all
    /// empty), then `strings`.
    fn song_with(flag_low: u8, strings: &[&[u8]]) -> Vec<u8> {
        let mut data = vec![0u8; HEADER_WITH_TONES];
        for part in 0..PART_COUNT {
            let address = (HEADER_WITH_TONES + part * 2) as u16;
            data[part * 2..part * 2 + 2].copy_from_slice(&address.to_le_bytes());
            data.extend_from_slice(&[0x00, END_OF_PART]);
        }
        let memo_at = data.len();
        data.extend_from_slice(&[0x00, 0x00, flag_low, 0xfe]);
        let tone_ptr = data.len();
        data[TONE_ADDRESS_AT..TONE_ADDRESS_AT + 2].copy_from_slice(&(tone_ptr as u16).to_le_bytes());
        // The memo table follows the (empty) tone table; the strings follow it.
        data[memo_at..memo_at + 2].copy_from_slice(&(tone_ptr as u16).to_le_bytes());
        let pcm_names = 1 + usize::from(flag_low >= 0x42) + usize::from(flag_low >= 0x48);
        let mut string_at = tone_ptr + (pcm_names + strings.len() + 1) * 2;
        let mut body = vec![0u8];
        for _ in 0..pcm_names {
            data.extend_from_slice(&(string_at as u16).to_le_bytes());
        }
        string_at += 1;
        for text in strings {
            data.extend_from_slice(&(string_at as u16).to_le_bytes());
            body.extend_from_slice(text);
            body.push(0);
            string_at += text.len() + 1;
        }
        data.extend_from_slice(&[0, 0]);
        data.extend_from_slice(&body);
        let mut file = vec![0u8];
        file.extend_from_slice(&data);
        file
    }

    fn song(strings: &[&[u8]]) -> Vec<u8> {
        song_with(0x48, strings)
    }

    #[test]
    fn the_two_real_songs_have_their_words() {
        let lofi3 = pmd_lines(LOFI3).unwrap();
        assert_eq!(lofi3.title.as_deref(), Some(&b"A Day at the Beach"[..]));
        assert_eq!(lofi3.composer.as_deref(), Some(&b"Ian Johnson"[..]));
        assert_eq!(lofi3.arranger.as_deref(), Some(&b"Ian Johnson"[..]));
        assert!(lofi3.memo.is_empty());
        let lofi5 = pmd_lines(LOFI5).unwrap();
        assert_eq!(lofi5.title.as_deref(), Some(&b"Rainy Day"[..]));
        assert_eq!(lofi5.composer.as_deref(), Some(&b"Ian Johnson"[..]));
    }

    #[test]
    fn the_sniff_takes_the_songs_and_not_the_texts() {
        assert!(looks_like_pmd(LOFI3) && looks_like_pmd(LOFI5));
        // A text of the languages that share the extension starts with neither a 0 nor a 1.
        for text in [&b"% a MATLAB script\nx = 1;\n"[..], b"#import <Foundation/Foundation.h>\n", b"R = QQ[x,y];\nS = R/(x^2);\n"] {
            assert!(!looks_like_pmd(text), "{text:?}");
        }
        // Too short, too long, any other first byte.
        assert!(!looks_like_pmd(&[]) && !looks_like_pmd(&[0u8; 25]));
        assert!(!looks_like_pmd(&vec![0u8; PMD_SONG_MAX + 1]));
        let mut other = LOFI3.to_vec();
        other[0] = 2;
        assert!(!looks_like_pmd(&other));
        // The UTF-16 text that begins with a 0 byte (big endian) is not one.
        let utf16: Vec<u8> = "x = 1; y = 2; z = 3; w = 4; v = 5;\n".encode_utf16().flat_map(u16::to_be_bytes).collect();
        assert!(!looks_like_pmd(&utf16));
        assert!(looks_like_pmd(&song(&[b"T", b"C", b"A"])));
    }

    #[test]
    fn the_words_come_in_the_order_the_table_has_them() {
        let lines = pmd_lines(&song(&[b"Title", b"Composer", b"Arranger", b"memo 1", b"", b"memo 3"])).unwrap();
        assert_eq!(lines.title.as_deref(), Some(&b"Title"[..]));
        assert_eq!(lines.composer.as_deref(), Some(&b"Composer"[..]));
        assert_eq!(lines.arranger.as_deref(), Some(&b"Arranger"[..]));
        assert_eq!(lines.memo, vec![b"memo 1".to_vec(), b"memo 3".to_vec()], "an empty line is left out");
    }

    /// One PCM name before the title for flag 0x40 and 0x41, two from 0x42, three from 0x48.
    #[test]
    fn the_flag_says_how_many_names_come_before_the_title() {
        for flag in [0x40, 0x41, 0x42, 0x47, 0x48, 0x50, 0xff] {
            let lines = pmd_lines(&song_with(flag, &[b"Title", b"Composer", b"Arranger", b"memo"])).unwrap_or_else(|| panic!("flag {flag:#x}"));
            assert_eq!(lines.title.as_deref(), Some(&b"Title"[..]), "flag {flag:#x}");
            assert_eq!(lines.composer.as_deref(), Some(&b"Composer"[..]), "flag {flag:#x}");
            assert_eq!(lines.memo, vec![b"memo".to_vec()], "flag {flag:#x}");
        }
        // 0x3f is no memo flag; 0x41 needs the 0xfe after it, 0x40 does not.
        assert_eq!(pmd_lines(&song_with(0x3f, &[b"Title"])), None);
        let mut plain = song_with(0x40, &[b"Title"]);
        let tone_ptr = usize::from(plain[1 + TONE_ADDRESS_AT]) | usize::from(plain[2 + TONE_ADDRESS_AT]) << 8;
        plain[1 + tone_ptr - 1] = 0x00;
        assert_eq!(pmd_lines(&plain).and_then(|lines| lines.title), Some(b"Title".to_vec()));
        let mut odd = song_with(0x41, &[b"Title"]);
        odd[1 + tone_ptr - 1] = 0x00;
        assert_eq!(pmd_lines(&odd), None);
    }

    /// A song with no tone table (the first part at 0x18), or whose table has
    /// no memo flag, has no words: not an error.
    #[test]
    fn a_song_without_the_memo_table_has_none() {
        let mut no_tones = vec![0u8, 0x18, 0x00];
        no_tones.resize(0x40, 0x18);
        assert_eq!(pmd_lines(&no_tones), None);
        let mut no_flag = song(&[b"T"]);
        let tone_ptr = usize::from(no_flag[1 + TONE_ADDRESS_AT]) | usize::from(no_flag[2 + TONE_ADDRESS_AT]) << 8;
        no_flag[1 + tone_ptr - 1] = 0x00;
        assert_eq!(pmd_lines(&no_flag), None);
    }

    #[test]
    fn what_the_file_cuts_short_is_cut_not_a_failure() {
        // A string with no end before the file's: left out; the others stay.
        let mut file = song(&[b"Title", b"Composer"]);
        file.truncate(file.len() - 1);
        let lines = pmd_lines(&file).unwrap();
        assert_eq!(lines.title.as_deref(), Some(&b"Title"[..]));
        assert_eq!(lines.composer, None);
        // A line longer than a line is kept is kept to that.
        let long = vec![b'x'; MAX_LINE_BYTES * 3];
        let lines = pmd_lines(&song(&[&long])).unwrap();
        assert_eq!(lines.title.map(|title| title.len()), Some(MAX_LINE_BYTES));
        // Memo lines past the limit are not read.
        let many: Vec<Vec<u8>> = (0..MAX_MEMO_LINES * 3).map(|n| format!("line {n}").into_bytes()).collect();
        let mut strings: Vec<&[u8]> = vec![b"T", b"C", b"A"];
        strings.extend(many.iter().map(Vec::as_slice));
        for flag in [0x40, 0x48] {
            assert!(pmd_lines(&song_with(flag, &strings)).unwrap().memo.len() <= MAX_MEMO_LINES, "flag {flag:#x}");
        }
    }

    /// The engine takes no song past 65,535 bytes: a real one padded past it is none, to the sniff and to the reader.
    #[test]
    fn a_song_past_the_engine_s_limit_is_not_one() {
        let mut padded = LOFI3.to_vec();
        padded.resize(PMD_SONG_MAX, 0);
        assert!(looks_like_pmd(&padded) && pmd_lines(&padded).is_some());
        padded.push(0);
        assert!(!looks_like_pmd(&padded) && pmd_lines(&padded).is_none());
    }

    /// A part that starts where the data ends, or a table address near zero, is not a song's.
    #[test]
    fn an_address_at_the_edge_is_refused() {
        let mut bytes = LOFI3.to_vec();
        let end = bytes.len() - 1;
        bytes[1 + 20..1 + 22].copy_from_slice(&(end as u16).to_le_bytes());
        assert!(!looks_like_pmd(&bytes));
        // A tone table too near the start of the data to have a memo table before it, whatever
        // the bytes there say (the flag is made to pass: the check that refuses it is the address's).
        for tone_ptr in 0..12u16 {
            let mut bytes = LOFI3.to_vec();
            bytes[1 + TONE_ADDRESS_AT..1 + TONE_ADDRESS_AT + 2].copy_from_slice(&tone_ptr.to_le_bytes());
            if tone_ptr >= 2 {
                bytes[1 + usize::from(tone_ptr) - 2] = 0x40;
            }
            let lines = pmd_lines(&bytes);
            if tone_ptr < 4 {
                assert_eq!(lines, None, "{tone_ptr}");
            }
        }
    }

    #[test]
    fn a_song_that_is_not_a_pmd_song_has_no_words() {
        // An FMP-family file is read without a panic, whichever way the sniff goes.
        let _ = (looks_like_pmd(PLAY6), pmd_lines(PLAY6));
        assert!(pmd_lines(&[]).is_none() && pmd_lines(&[0]).is_none() && pmd_lines(&[2; 100]).is_none());
        assert!(pmd_lines(&vec![0u8; PMD_SONG_MAX + 1]).is_none());
        assert!(reads_text("M") && reads_text(".mz") && !reads_text("vgm") && !reads_text("bgm") && reads_text("mdx"));
    }

    /// Whatever the bytes are: no panic, no unbounded result. Random songs
    /// laid out right (so the table is reached), random bytes, every cut of
    /// a real song, a table that points at itself, and addresses at the ends
    /// of the file.
    #[test]
    fn nothing_the_bytes_say_panics_or_grows() {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let check = |bytes: &[u8]| {
            let _ = looks_like_pmd(bytes);
            if let Some(lines) = pmd_lines(bytes) {
                for line in lines.title.iter().chain(&lines.composer).chain(&lines.arranger).chain(&lines.memo) {
                    assert!(line.len() <= MAX_LINE_BYTES && !line.is_empty());
                }
                assert!(lines.memo.len() <= MAX_MEMO_LINES);
            }
        };
        for cut in 0..=LOFI5.len() {
            check(&LOFI5[..cut]);
        }
        for _ in 0..6000 {
            let length = (next() % 3000) as usize;
            let bytes: Vec<u8> = (0..length).map(|_| next() as u8).collect();
            check(&bytes);
        }
        // Real songs with a few bytes changed: addresses, the flag, the table.
        for _ in 0..8000 {
            let mut bytes = if next() % 2 == 0 { LOFI3.to_vec() } else { LOFI5.to_vec() };
            for _ in 0..1 + next() % 6 {
                let index = (next() as usize) % bytes.len();
                bytes[index] = next() as u8;
            }
            check(&bytes);
        }
        // The table's address names the table, the strings and the end of the file.
        for target in [0usize, 1, 2, 0x18, 0x19, 0x1a, LOFI3.len() - 2, LOFI3.len() - 1, LOFI3.len(), 0xfffe, 0xffff] {
            let mut bytes = LOFI3.to_vec();
            let tone_ptr = usize::from(bytes[1 + TONE_ADDRESS_AT]) | usize::from(bytes[2 + TONE_ADDRESS_AT]) << 8;
            for at in [tone_ptr - 3, tone_ptr - 4] {
                bytes[1 + at] = target as u8;
                if let Some(high) = bytes.get_mut(2 + at) {
                    *high = (target >> 8) as u8;
                }
            }
            check(&bytes);
        }
        // The largest file the engine takes, all 0x80 and all 0.
        check(&vec![END_OF_PART; PMD_SONG_MAX]);
        check(&vec![0u8; PMD_SONG_MAX]);
    }

    /// The text block of an MGS song, and a few bytes after it for the binary header.
    fn mgs(version: &str, title: &[u8]) -> Vec<u8> {
        let mut bytes = format!("MGS{version}\r\n").into_bytes();
        bytes.extend_from_slice(title);
        bytes.extend_from_slice(b"\r\n\x1a");
        bytes.extend_from_slice(&[0u8; 40]);
        bytes
    }

    #[test]
    fn an_mgs_song_s_title_is_the_line_after_the_version() {
        for version in ["313", "304", "A13", "300"] {
            let bytes = mgs(version, b"A Test Song");
            assert!(looks_like_mgs(&bytes), "{version}");
            assert_eq!(mgs_lines(&bytes).unwrap().title.as_deref(), Some(&b"A Test Song"[..]), "{version}");
        }
        // an empty title is a song with no words, not a refusal
        assert_eq!(mgs_lines(&mgs("313", b"")), Some(SongLines::default()));
        // Shift_JIS stays bytes here (the caller decodes it)
        assert_eq!(mgs_lines(&mgs("313", &[0x83, 0x65, 0x83, 0x58, 0x83, 0x67])).unwrap().title.as_deref(), Some(&[0x83, 0x65, 0x83, 0x58, 0x83, 0x67][..]));
        assert!(reads_text("mgs") && reads_text(".MGS") && is_mgs_extension("Mgs") && !is_mgs_extension("m"));
    }

    #[test]
    fn a_file_that_is_not_an_mgs_text_block_has_no_words() {
        let good = mgs("313", b"T");
        assert!(mgs_lines(&good).is_some());
        for bad in [
            &good[..0], &good[..3], &good[..10], &b"MGS313\r\nTitle with no end\r\n"[..], &b"MGS313\nTitle\r\n\x1a......"[..], &b"MGS3 3\r\nT\r\n\x1a......"[..],
            &b"mgs313\r\nT\r\n\x1a......"[..], &b"MGS313\r\nT\x1a....................."[..],
        ] {
            assert!(!looks_like_mgs(bad) && mgs_lines(bad).is_none(), "{bad:?}");
        }
        // the 0x1A past the 1 KiB a title may have is not the end of the text
        let mut far = b"MGS313\r\n".to_vec();
        far.extend(std::iter::repeat_n(b'x', MGS_TEXT_MAX));
        far.extend_from_slice(b"\r\n\x1a");
        assert!(!looks_like_mgs(&far));
    }

    /// Whatever the bytes are: no panic and a title no longer than a line keeps.
    #[test]
    fn nothing_an_mgs_file_says_panics_or_grows() {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let check = |bytes: &[u8]| {
            let _ = looks_like_mgs(bytes);
            if let Some(lines) = mgs_lines(bytes) {
                assert!(lines.title.is_none_or(|title| title.len() <= MAX_LINE_BYTES && !title.is_empty()) && lines.composer.is_none() && lines.arranger.is_none() && lines.memo.is_empty());
            }
        };
        let real = mgs("313", b"A Title");
        for cut in 0..=real.len() {
            check(&real[..cut]);
        }
        for _ in 0..6000 {
            let bytes: Vec<u8> = (0..(next() % 3000) as usize).map(|_| next() as u8).collect();
            check(&bytes);
        }
        for _ in 0..8000 {
            let mut bytes = mgs("313", &vec![b'q'; (next() % 1500) as usize]);
            for _ in 0..1 + next() % 5 {
                let index = (next() as usize) % bytes.len();
                bytes[index] = next() as u8;
            }
            check(&bytes);
        }
        let long = mgs("313", &vec![b'L'; 1024]);
        assert_eq!(mgs_lines(&long).unwrap().title.map(|title| title.len()), Some(MAX_LINE_BYTES));
        check(&vec![0x1a; PMD_SONG_MAX]);
        check(&vec![b'\r'; PMD_SONG_MAX]);
    }

    /// A DX7 bulk dump of 32 voices whose names are `NAME 0`..`NAME 31`, on channel `n`.
    fn dx7_bank(channel: u8) -> Vec<u8> {
        let mut bytes = vec![0xf0, 0x43, channel, 0x09, 0x20, 0x00];
        for voice in 0..32 {
            let mut v = vec![0u8; SYX_VOICE_BYTES];
            for (i, c) in format!("NAME {voice:<5}").bytes().enumerate() {
                v[118 + i] = c;
            }
            bytes.extend(v);
        }
        let sum: u32 = bytes[6..].iter().map(|&b| u32::from(b)).sum();
        bytes.push((0u32.wrapping_sub(sum) & 0x7f) as u8);
        bytes.push(0xf7);
        bytes
    }

    #[test]
    fn a_voice_dump_of_a_yamaha_fm_synthesizer_is_told_by_its_header_on_any_channel() {
        for channel in 0..16u8 {
            let bank = dx7_bank(channel);
            assert_eq!(bank.len(), SYX_HEAD_BYTES);
            assert!(looks_like_syx(&bank) && syx_family(&bank) == Some(SyxFamily::Dx7), "channel {channel}");
            let mut four = bank.clone();
            four[3] = 0x04;
            assert_eq!(syx_family(&four), Some(SyxFamily::Tx81z));
            four[4] = 0x10;
            assert_eq!(syx_family(&four), Some(SyxFamily::Tx81z), "the TX81Z manual's byte count");
        }
        let single = [0xf0, 0x43, 0x03, 0x00, 0x01, 0x1b];
        assert_eq!(syx_family(&single), Some(SyxFamily::Dx7));
        // each header byte changed, a head that is too short, other makers and messages
        let bank = dx7_bank(0);
        for (at, value) in [(0usize, 0xf1u8), (1, 0x41), (2, 0x10), (2, 0x20), (3, 0x03), (3, 0x7e), (4, 0x21), (5, 0x01)] {
            let mut changed = bank.clone();
            changed[at] = value;
            assert!(!looks_like_syx(&changed), "byte {at} = {value}");
        }
        assert!(!looks_like_syx(&bank[..5]) && !looks_like_syx(&[]) && !looks_like_syx(b"MThd\0\0\0\x06"));
        let mut four = bank.clone();
        four[3] = 0x04;
        four[4] = 0x30;
        assert!(!looks_like_syx(&four));
    }

    #[test]
    fn the_names_of_a_bank_are_the_ten_bytes_each_voice_has_and_no_more_than_the_head_holds() {
        let bank = dx7_bank(5);
        let (family, names) = syx_voice_names(&bank).unwrap();
        assert_eq!(family, SyxFamily::Dx7);
        assert_eq!(names.len(), 32);
        assert_eq!(&names[0], b"NAME 0    ");
        assert_eq!(&names[31], b"NAME 31   ");
        // only a message the page would read has names: cut, longer, not closed, or with a status byte inside has none, and the sum is not looked at
        assert!(syx_voice_names(&bank[..6 + 19 * SYX_VOICE_BYTES + 118 + 4]).is_none() && syx_voice_names(&bank[..6]).is_none());
        assert!(syx_voice_names(&bank[..SYX_HEAD_BYTES - 1]).is_none());
        let mut longer = bank.clone();
        longer.insert(SYX_HEAD_BYTES - 1, 0x10);
        assert!(syx_voice_names(&longer).is_none(), "4105 bytes: longer than a bank");
        let mut open = bank.clone();
        open[SYX_HEAD_BYTES - 1] = 0x00;
        assert!(syx_voice_names(&open).is_none());
        let mut status = bank.clone();
        status[500] = 0x90;
        assert!(syx_voice_names(&status).is_none());
        let mut sum = bank.clone();
        sum[SYX_HEAD_BYTES - 2] ^= 0x55;
        assert_eq!(syx_voice_names(&sum).unwrap().1.len(), 32, "a wrong checksum is read");
        // a message past the head's first 4104 bytes is not looked at: what follows a bank is not its names
        let mut two = bank.clone();
        two.extend(&bank);
        assert_eq!(syx_voice_names(&two).unwrap().1.len(), 32);
        // four operators: the name is at 57
        let mut four = vec![0xf0, 0x43, 0x00, 0x04, 0x20, 0x00];
        four.extend(vec![0u8; 32 * SYX_VOICE_BYTES]);
        four.extend([0, 0xf7]);
        four[6 + 57..6 + 67].copy_from_slice(b"TX VOICE 1");
        let (family, names) = syx_voice_names(&four).unwrap();
        assert_eq!((family, &names[0]), (SyxFamily::Tx81z, b"TX VOICE 1"));
        // one voice of the DX7: the expanded form has the name at 145
        let mut single = vec![0xf0, 0x43, 0x00, 0x00, 0x01, 0x1b];
        single.extend(vec![0u8; SYX_EXPANDED_BYTES]);
        single.extend([0, 0xf7]);
        single[6 + 145..6 + 155].copy_from_slice(b"ONE VOICE ");
        assert_eq!(syx_voice_names(&single).unwrap().1, vec![*b"ONE VOICE "]);
        // a one-voice dump with a byte too many or too few is not read
        let mut long_single = single.clone();
        long_single.insert(100, 0);
        assert!(syx_voice_names(&long_single).is_none() && syx_voice_names(&single[..single.len() - 1]).is_none());
        assert!(reads_text("syx") && reads_text(".SYX") && reads_text("m") && reads_text("mdx") && !reads_text("vgm"));
    }

    /// Whatever the bytes are: no panic, no read past the head. Cuts of a real-shaped bank, random bytes, banks with a few bytes changed, headers at the ends.
    #[test]
    fn nothing_a_syx_file_says_panics_or_reads_past_its_head() {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let bank = dx7_bank(2);
        let check = |bytes: &[u8]| {
            let _ = looks_like_syx(bytes);
            if let Some((_, names)) = syx_voice_names(bytes) {
                assert!(names.len() <= 32);
            }
        };
        for cut in 0..=bank.len() {
            check(&bank[..cut]);
        }
        for _ in 0..6000 {
            let length = (next() % 5000) as usize;
            let bytes: Vec<u8> = (0..length).map(|_| next() as u8).collect();
            check(&bytes);
        }
        for _ in 0..8000 {
            let mut bytes = bank.clone();
            for _ in 0..1 + next() % 8 {
                let index = (next() as usize) % bytes.len().min(32);
                bytes[index] = next() as u8;
            }
            let cut = (next() as usize) % (bytes.len() + 1);
            check(&bytes[..cut]);
        }
    }

    // ---- `.muc`: MUCOM88's MML

    const MUC_SINGLE: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/single.muc");
    const MUC_SJIS: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/sjis.muc");
    const MUC_UTF8_BOM: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/utf8-bom.muc");
    const MUC_ERRORS: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/errors.muc");
    const MUC_LOOP: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/loop.muc");
    const MUC_EFFECTS: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/effects.muc");

    /// The same cases as the viewer's (`mucCompile.test.ts`, "the sniff of the shared extension"): the two must agree.
    #[test]
    fn the_muc_sniff_takes_mml_and_not_the_texts_that_share_the_extension() {
        for song in [MUC_SINGLE, MUC_SJIS, MUC_UTF8_BOM, MUC_ERRORS, MUC_LOOP, MUC_EFFECTS] {
            assert!(looks_like_muc(song));
        }
        assert!(looks_like_muc(b"#title x\nA t200 @1 o4 c\n"));
        assert!(looks_like_muc(b"A t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n"));
        for text in [
            &b"#title x\n#composer y\n"[..],
            b"A t200 @1 o4 c\n",
            b"A quick brown fox\nB jumps over\nC the lazy dog\n",
            b"# Heading\n\nA list of things t2 o3\n",
            b"#include <stdio.h>\nint main() { return 0; }\n",
            b"#title x\nA hello world, a title.\n",
            b"id,name\n1,\"A t200 @1\"\n",
            b"{\"A\": \"t200 @1 o4\"}\n",
            b"#title x\nA t200 @1 o4 c\n\x00",
            b"#title x\nA t200 @1 o4 c\n\x1b[0m",
            "#title x\nA t200 日本語 @1\n".as_bytes(),
            b"",
        ] {
            assert!(!looks_like_muc(text), "{:?}", String::from_utf8_lossy(text));
        }
        assert!(!looks_like_muc(&vec![b' '; MUC_SONG_MAX + 1]));
        // a longer file is judged by its first 64 KiB, without the line the cut ended in the middle of
        let mut long = b"A t200 @1 o4 c\n#title x\n".to_vec();
        while long.len() < MUC_HEAD_BYTES * 2 {
            long.extend_from_slice(b"; filler\n");
        }
        assert!(looks_like_muc(&long[..MUC_HEAD_BYTES]));
        let mut cut = b"; filler\n".repeat(6560);
        cut.extend_from_slice(b"#title x\nA t200 @1 o4 c");
        assert!(looks_like_muc(&cut[..MUC_HEAD_BYTES.min(cut.len())]));
        // twelve letters are not part letters; a macro definition is not a tag
        assert!(!looks_like_muc(b"#title x\nABCDEFGHIJKA t200 @1\n"));
        assert!(muc_tag(b"#*1{c}").is_none());
        assert_eq!(muc_tag(b"  #Title  a b ").map(|(name, value)| (name, value.to_vec())), Some(("title".to_string(), b"a b".to_vec())));
    }

    /// The viewer's sniff and this one are held to one corpus (`mucSniffCorpus.test.ts` writes and checks it for the viewer): a verdict and the bytes in hex.
    #[test]
    fn the_muc_sniff_says_what_the_viewers_sniff_says_of_the_shared_corpus() {
        const CORPUS: &str = include_str!("../../../../scripts/fm-audio/muc-test/sniff-corpus.tsv");
        let (mut yes, mut no) = (0usize, 0usize);
        for (number, line) in CORPUS.lines().enumerate() {
            let (verdict, hex) = line.split_once('\t').expect("a verdict and the bytes");
            let bytes: Vec<u8> = (0..hex.len() / 2).map(|at| u8::from_str_radix(&hex[at * 2..at * 2 + 2], 16).unwrap()).collect();
            let expected = verdict == "yes";
            assert_eq!(looks_like_muc(&bytes), expected, "line {}: {:?}", number + 1, String::from_utf8_lossy(&bytes));
            if expected {
                yes += 1;
            } else {
                no += 1;
            }
        }
        assert!(yes > 100 && no > 100, "{yes} {no}");
    }

    #[test]
    fn a_muc_files_words_are_its_tags_in_the_encoding_it_is_in() {
        let single = muc_lines(MUC_SINGLE).unwrap();
        assert_eq!(single.title.as_deref(), Some(&b"Single note"[..]));
        assert_eq!(single.composer.as_deref(), Some(&b"RAG-System tests"[..]));
        assert_eq!(single.arranger, None);
        assert_eq!(single.memo, vec![b"one FM note, A4, in a sine".to_vec()]);
        assert!(single.utf8);
        // Shift_JIS: the bytes are given as they are, and said not to be UTF-8
        let sjis = muc_lines(MUC_SJIS).unwrap();
        assert!(!sjis.utf8);
        assert_eq!(sjis.title.as_deref(), Some(&b"\x93\xfa\x96\x7b\x8c\xea\x82\xcc\x83\x5e\x83\x43\x83\x67\x83\x8b"[..]));
        let utf8 = muc_lines(MUC_UTF8_BOM).unwrap();
        assert!(utf8.utf8);
        assert_eq!(utf8.title.as_deref(), Some("日本語のタイトル".as_bytes()));
        assert!(muc_lines(b"# a note\nsome prose\n").is_none());
    }

    /// A head that ends in the middle of a UTF-8 character is UTF-8 still; one that is not UTF-8 at all is not.
    #[test]
    fn a_cut_utf8_head_is_utf8_and_a_shift_jis_one_is_not() {
        let japanese = "日本語".as_bytes();
        for cut in 0..=japanese.len() {
            assert!(is_utf8_or_cut(&japanese[..cut]), "cut at {cut}");
        }
        // a byte that cannot be there, in the middle (not at the end): not UTF-8
        assert!(!is_utf8_or_cut(b"a\xff\xfeb"));
        assert!(!is_utf8_or_cut(b"\x93\xfa\x96\x7b\x8c\xea"));
        assert!(!is_utf8_or_cut(&[0xe6, 0x97, b'a']));
    }

    /// The byte order mark, a 0x1a that ends the file with no line break before it, and U+2028 in a comment: the viewer reads them as part of the text the same way.
    #[test]
    fn the_muc_sniff_reads_a_byte_order_mark_a_dos_end_and_a_line_separator_as_the_viewer_does() {
        let bom = |text: &str| [&[0xef, 0xbb, 0xbf][..], text.as_bytes()].concat();
        assert!(looks_like_muc(&bom("#title x\nA t200 @1 o4 c\n")));
        assert!(looks_like_muc(&bom("A t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n")));
        assert!(!looks_like_muc(&bom("A t200 @1 o4 c\n")));
        assert!(looks_like_muc(b"#title x\nA t200 @1 o4 c\x1a"));
        assert!(looks_like_muc("#title x\nA t200 @1 o4 c ; a\u{2028}b\n".as_bytes()));
        assert!(!looks_like_muc("#title x\nA t200 @1 o4\u{2028}c\n".as_bytes()));
    }

    #[test]
    fn no_bytes_make_the_muc_reader_panic_or_hang() {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for song in [MUC_SINGLE, MUC_SJIS, MUC_UTF8_BOM, MUC_ERRORS, MUC_LOOP, MUC_EFFECTS] {
            for cut in 0..=song.len() {
                let _ = (looks_like_muc(&song[..cut]), muc_lines(&song[..cut]));
            }
            for _ in 0..2000 {
                let mut bytes = song.to_vec();
                for _ in 0..1 + next() % 6 {
                    let at = (next() as usize) % bytes.len();
                    bytes[at] = next() as u8;
                }
                if let Some(lines) = muc_lines(&bytes) {
                    assert!(lines.memo.len() <= MAX_MEMO_LINES);
                    assert!(lines.title.as_ref().is_none_or(|title| title.len() <= MAX_LINE_BYTES));
                }
            }
        }
        // very many lines, very long ones
        let many = b"; x\n".repeat(100_000);
        assert!(!looks_like_muc(&many));
        let long = [b"#title ".as_slice(), &vec![b'x'; 1_000_000], b"\nA t200 @1 o4 c\n"].concat();
        let _ = (looks_like_muc(&long), muc_lines(&long));
        assert!(reads_text("muc") && reads_text(".MUC") && reads_text("m") && !reads_text("mub"));
    }

    /// An MXDRV song the way `mdx-test/song-builder.mjs` lays one out: the title, CR LF, 0x1a, the PDX name and 0, then the offsets and the tracks.
    fn mdx_song(title: &[u8], pdx: &[u8]) -> Vec<u8> {
        let mut data = title.to_vec();
        data.extend_from_slice(b"\r\n\x1a");
        data.extend_from_slice(pdx);
        data.push(0);
        // 9 tracks: the offsets of the voices and of each track, all at the stub (`0xf1 0x00`) right after the table
        let table = 2 + 2 * 9;
        for _ in 0..10 {
            data.extend_from_slice(&(table as u16).to_be_bytes());
        }
        data.extend_from_slice(&[0xf1, 0x00]);
        data
    }

    #[test]
    fn an_mdx_song_is_told_from_markdown_and_has_its_title() {
        let song = mdx_song(b"\x83e\x83X\x83g", b"DRUMS");
        assert!(looks_like_mdx(&song));
        assert_eq!(mdx_lines(&song).unwrap().title.as_deref(), Some(&b"\x83e\x83X\x83g"[..]));
        // no title: no words; the title may be there and the PDX name not
        assert_eq!(mdx_lines(&mdx_song(b"", b"")).unwrap(), SongLines::default());
        // Markdown with JSX, noise and a cut song are not songs
        assert!(!looks_like_mdx(b"# Title\n\nimport { Chart } from './chart'\n\n<Chart />\n"));
        assert!(!looks_like_mdx(b"") && mdx_lines(b"short").is_none());
        assert!(!looks_like_mdx(&song[..song.len() - 8]));
        // a 0x00 in the title, or a 0x1a before its end, is not a song
        let mut bad = song.clone();
        bad[1] = 0;
        assert!(!looks_like_mdx(&bad));
        // an offset that points into the table of offsets is not a song
        let mut bad = song.clone();
        let table_at = song.iter().position(|&byte| byte == 0).unwrap() + 1;
        bad[table_at + 3] = 0;
        assert!(!looks_like_mdx(&bad));
    }

    #[test]
    fn a_musica_song_is_told_from_the_other_bgm_files() {
        // nothing a plain text or a short file has is a song, and a file that does not begin with the BSAVE byte is not one
        assert!(!looks_like_musica(b"") && !looks_like_musica(b"BGM: a title\n") && !looks_like_musica(&[0u8; 64]));
        assert!(!looks_like_musica(&[0xfe; 40]) && !looks_like_musica(&vec![0xfe; BGM_HEAD_BYTES]));
    }

    // ---- FM voice files (`voiceFileSniff.test.ts` holds the same examples: the two sniffs must agree)

    /// A `.dmp` of version 11 for the Genesis: 51 bytes, every field in range.
    fn dmp_v11() -> Vec<u8> {
        let mut file = vec![11, 2, 1, 3, 5, 4, 2];
        for _ in 0..4 {
            file.extend_from_slice(&[1, 40, 31, 10, 4, 7, 0, 1, 3, 2, 0]);
        }
        file
    }

    fn tfi_file() -> Vec<u8> {
        let mut file = vec![4, 5];
        for _ in 0..4 {
            file.extend_from_slice(&[1, 3, 30, 1, 31, 8, 2, 6, 4, 0]);
        }
        file
    }

    fn y12_file() -> Vec<u8> {
        let mut file = Vec::new();
        for _ in 0..4 {
            file.extend_from_slice(&[0x31, 30, 0x5f, 0x88, 2, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        }
        file.extend_from_slice(&[4, 5]);
        file.resize(128, 0);
        file
    }

    #[test]
    fn voice_files_are_told_by_their_layout() {
        let dmp = dmp_v11();
        assert_eq!(dmp.len(), 51);
        assert!(looks_like_dmp(&dmp));
        // version 10 (no system byte, 50 bytes) and version 9 (an operator count)
        let mut v10 = vec![10, 1, 3, 5, 4, 2];
        v10.extend_from_slice(&dmp[7..]);
        assert!(looks_like_dmp(&v10) && v10.len() == 50);
        let mut v9 = vec![9, 1, 1];
        v9.extend_from_slice(&dmp[3..]);
        assert!(looks_like_dmp(&v9) && v9.len() == 51);
        // YM2151: the DT byte carries DT2 in its high nibble
        let mut arcade = dmp.clone();
        arcade[1] = 8;
        arcade[7 + 8] = 0x23;
        assert!(looks_like_dmp(&arcade));
        arcade[7 + 8] = 0x43;
        assert!(!looks_like_dmp(&arcade));
        arcade[7 + 8] = 0x2f;
        assert!(!looks_like_dmp(&arcade), "DT of 15");
        // not an FM instrument of four operators, not the format's length, a field out of range, a minidump
        let mut other = dmp.clone();
        other[1] = 3;
        assert!(!looks_like_dmp(&other), "SMS");
        other = dmp.clone();
        other[2] = 0;
        assert!(!looks_like_dmp(&other), "macro mode");
        assert!(!looks_like_dmp(&dmp[..50]) && !looks_like_dmp(&[dmp.clone(), vec![0]].concat()));
        other = dmp.clone();
        other[7 + 1] = 128;
        assert!(!looks_like_dmp(&other), "TL");
        other = dmp.clone();
        other[5] = 8;
        assert!(!looks_like_dmp(&other), "ALG");
        assert!(!looks_like_dmp(b"MDMP\x93\xa7\x00\x00") && !looks_like_dmp(b"") && !looks_like_dmp(&[12; 51]));

        let tfi = tfi_file();
        assert_eq!(tfi.len(), 42);
        assert!(looks_like_tfi(&tfi));
        let mut other = tfi.clone();
        other[0] = 8;
        assert!(!looks_like_tfi(&other));
        other = tfi.clone();
        other[2 + 10 + 2] = 128;
        assert!(!looks_like_tfi(&other));
        assert!(!looks_like_tfi(&tfi[..41]) && !looks_like_tfi(&[tfi.clone(), vec![0]].concat()) && !looks_like_tfi(&[0; 0]));

        let y12 = y12_file();
        assert!(looks_like_y12(&y12));
        other = y12.clone();
        other[64] = 8;
        assert!(!looks_like_y12(&other));
        other = y12.clone();
        other[16 + 1] = 200;
        assert!(!looks_like_y12(&other));
        other = y12.clone();
        other[2] |= 0x20;
        assert!(!looks_like_y12(&other));
        assert!(!looks_like_y12(&y12[..127]) && !looks_like_y12(&[y12.clone(), vec![0]].concat()) && !looks_like_y12(&[0xff; 128]));

        let opm = b"//MiOPMdrv sound bank Paramer Ver2002.04.22\r\n@:0 Piano\r\nLFO: 0 0 0 0 0\r\nCH: 64 5 4 0 0 120 0\r\nM1: 31 5 0 7 4 20 1 1 3 0 0\r\nC1: 31 5 0 7 4 0 1 1 3 0 0\r\nM2: 31 5 0 7 4 20 1 1 3 0 0\r\nC2: 31 5 0 7 4 0 1 1 3 0 0\r\n";
        assert!(looks_like_opm(opm));
        let tabbed = b"  @:1\n\tCH:64 5 4 0 0 120 0\nM1:1\nC1:1\nM2:1\nC2:1";
        assert!(looks_like_opm(tabbed));
        // a tag missing, a NUL, the text of another thing
        assert!(!looks_like_opm(b"@:0 A\nCH: 64 5 4 0 0 120 0\nM1: 1\nC1: 1\nM2: 1\n"));
        assert!(!looks_like_opm(b"@:0 A\nCH: 1\nM1: 1\nC1: 1\nM2: 1\nC2: 1\n\0"));
        assert!(!looks_like_opm(b"OPM is a package manager\n") && !looks_like_opm(b""));
        assert!(!looks_like_opm(&vec![b'a'; OPM_HEAD_BYTES + 1]));
    }

    #[test]
    fn a_vopm_banks_voice_names_are_the_rest_of_each_at_line() {
        let bank = b"@:0 Piano\r\nCH: 1\r\nM1:1\r\nC1:1\r\nM2:1\r\nC2:1\r\n@:1\r\n@:2   Strings  A \r\n";
        let names = opm_voice_names(bank).unwrap();
        assert_eq!(names, vec![&b"Piano"[..], &b"Strings  A"[..]]);
        assert!(opm_voice_names(b"@:0 Piano\n").is_none() && opm_voice_names(b"").is_none());
    }

    // ---- Furnace's and DefleMask's modules (`furnaceSniff.test.ts` holds the same examples: the two sniffs must agree)

    fn zlib(data: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(data).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn a_furnace_or_deflemask_module_is_told_by_the_mark_of_its_unpacked_head() {
        let fur = [&b"-Furnace module-"[..], &[0xd2, 0, 0, 0], &[7u8; 300]].concat();
        let dmf = [&b".DelekDefleMask."[..], &[24u8], &[1u8; 300]].concat();
        let older = [&b"Furnace-B module"[..], &[1u8; 40]].concat();
        for (bytes, kind) in [(&fur, FurnaceKind::Fur), (&dmf, FurnaceKind::Dmf), (&older, FurnaceKind::Fur)] {
            assert_eq!(furnace_kind(bytes), Some(kind), "raw");
            assert_eq!(furnace_kind(&zlib(bytes)), Some(kind), "zlib");
        }
        assert!(looks_like_fur(&zlib(&fur)) && !looks_like_dmf(&zlib(&fur)) && looks_like_dmf(&zlib(&dmf)));
        // a stream cut after its first block's start still says what it is; a module of another kind, a tracker's DMF, a text and nothing do not
        let packed = zlib(&fur);
        assert_eq!(furnace_kind(&packed[..20]), Some(FurnaceKind::Fur));
        assert_eq!(furnace_kind(&packed[..8]), None);
        assert_eq!(furnace_kind(&zlib(b"DDMF\x0a X-Tracker module with a long enough name for sixteen bytes")), None);
        assert_eq!(furnace_kind(&zlib(&[b'x'; 15])), None);
        for other in [&b""[..], b"-Furnace module", b"just some text, nothing more", &[0x78, 0x9c], &[0x78, 0x9d, 1, 2, 3], &[0xff; 64]] {
            assert_eq!(furnace_kind(other), None, "{other:?}");
        }
    }
}

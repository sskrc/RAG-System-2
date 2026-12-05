//! The archives that are text: a shell archive (`.shar`) and a BinHex 4
//! (`.hqx`). Both are read as data. A shar is a script, but nothing in it is
//! ever run: only the here-documents that write files are read, by their
//! delimiter. A BinHex is six-bit text, then a run-length coding, then a
//! header and two forks, each with a CRC.

use super::{decode, read_exact, Cut, Flow, Item, Visit};
use std::fs::File;
use std::io::{BufRead, BufReader, Cursor, Read};

/// The longest line read: one without an end is cut here, so no line costs
/// more memory than this.
const LINE_PIECE: u64 = 16 * 1024 * 1024;
/// The most of one shar member held when it is wanted.
const SHAR_MEMBER_MAX: usize = 256 * 1024 * 1024;

/// One piece of a line: its bytes (with the newline when there is one).
fn line_piece<R: BufRead>(reader: &mut R, line: &mut Vec<u8>) -> Result<bool, String> {
    line.clear();
    let read = reader.by_ref().take(LINE_PIECE).read_until(b'\n', line).map_err(super::io_text)?;
    Ok(read > 0)
}

/// What a line that opens a here-document says: the file it writes (if any),
/// the delimiter that ends it, whether the body's lines may be indented with
/// tabs (`<<-`), and the prefix `sed` takes off (`sed 's/^X//'`).
struct Heredoc {
    name: Option<String>,
    delimiter: Vec<u8>,
    strip_tabs: bool,
    prefix: Vec<u8>,
}

fn unquote(word: &str) -> String {
    let word = word.trim_start_matches('\\');
    let quoted = word.len() >= 2 && (word.starts_with('\'') && word.ends_with('\'') || word.starts_with('"') && word.ends_with('"'));
    if quoted { word[1..word.len() - 1].to_string() } else { word.to_string() }
}

fn heredoc_of(line: &str) -> Option<Heredoc> {
    let trimmed = line.trim();
    if trimmed.starts_with('#') {
        return None;
    }
    let at = trimmed.find("<<")?;
    if trimmed[at..].starts_with("<<<") {
        return None;
    }
    let after = &trimmed[at + 2..];
    let (strip_tabs, after) = match after.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, after),
    };
    let word = after.trim_start().split(|c: char| c.is_whitespace() || c == '>' || c == ';').next().unwrap_or("");
    let delimiter = unquote(word);
    if delimiter.is_empty() {
        return None;
    }
    // The file: the word after a `>` or `>>` that is not part of the here-document's own `<<`.
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    let mut name = None;
    for (index, word) in words.iter().enumerate() {
        if let Some(target) = word.strip_prefix(">>").or_else(|| word.strip_prefix('>')) {
            if target.starts_with('&') {
                continue;
            }
            let target = if target.is_empty() { words.get(index + 1).copied().unwrap_or("") } else { target };
            if !target.is_empty() {
                name = Some(unquote(target.trim_end_matches(';')));
            }
        }
    }
    // `sed 's/^X//'`: what comes between `s/^` and the next `/`.
    let prefix = trimmed
        .find("s/^")
        .and_then(|start| {
            let rest = &trimmed[start + 3..];
            rest.find('/').map(|end| rest.as_bytes()[..end].to_vec())
        })
        .unwrap_or_default();
    Some(Heredoc { name, delimiter: delimiter.into_bytes(), strip_tabs, prefix })
}

/// The members of a shell archive: each here-document that writes a file.
pub(super) fn walk_shar(file: &mut File, only: Option<&str>, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let mut reader = BufReader::new(decode(None, &mut *file, budget, cut)?);
    let mut line = Vec::new();
    let mut seen_text = false;
    // The here-document being read: how it opens, the bytes it holds so far, those kept, whether they are wanted.
    let mut open: Option<(Heredoc, u64, Vec<u8>, bool)> = None;
    while line_piece(&mut reader, &mut line)? {
        let complete = line.last() == Some(&b'\n');
        match open.take() {
            None => {
                let text = String::from_utf8_lossy(&line);
                seen_text |= !text.trim().is_empty();
                if let Some(heredoc) = heredoc_of(&text) {
                    let wanted = heredoc.name.as_deref().is_some_and(|name| only.is_none_or(|wanted| super::normalize(name) == wanted));
                    open = Some((heredoc, 0, Vec::new(), wanted));
                }
            }
            Some((heredoc, mut size, mut kept, wanted)) => {
                let mut content: &[u8] = &line;
                if complete {
                    content = &content[..content.len() - 1];
                    if content.last() == Some(&b'\r') {
                        content = &content[..content.len() - 1];
                    }
                }
                let test = if heredoc.strip_tabs { content.trim_ascii_start_tabs() } else { content };
                if test == heredoc.delimiter.as_slice() {
                    if let Some(name) = &heredoc.name {
                        let item = Item { name: super::normalize(name).to_string(), size, is_dir: false, last_modified: None };
                        if let Flow::Stop = visit(&item, &mut Cursor::new(kept))? {
                            return Ok(());
                        }
                    }
                    continue;
                }
                // A line of the body, with the prefix taken off.
                let mut piece: &[u8] = &line;
                if !heredoc.prefix.is_empty() && piece.starts_with(&heredoc.prefix) {
                    piece = &piece[heredoc.prefix.len()..];
                }
                size += piece.len() as u64;
                if wanted {
                    if kept.len() + piece.len() > SHAR_MEMBER_MAX {
                        return Err(super::ARCHIVE_ENTRY_TOO_LARGE.to_string());
                    }
                    kept.extend_from_slice(piece);
                }
                open = Some((heredoc, size, kept, wanted));
            }
        }
    }
    if !seen_text {
        return Err("not a shell archive".to_string());
    }
    Ok(())
}

trait TrimTabs {
    fn trim_ascii_start_tabs(&self) -> &[u8];
}

impl TrimTabs for [u8] {
    fn trim_ascii_start_tabs(&self) -> &[u8] {
        let skip = self.iter().take_while(|byte| **byte == b'\t').count();
        &self[skip..]
    }
}

/// CRC-16/XMODEM (poly 0x1021, start 0), the BinHex CRC.
pub(super) const fn crc_ccitt_table() -> [u16; 256] {
    let mut table = [0u16; 256];
    let mut index = 0;
    while index < 256 {
        let mut crc = (index as u16) << 8;
        let mut bit = 0;
        while bit < 8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
            bit += 1;
        }
        table[index] = crc;
        index += 1;
    }
    table
}

const CCITT: [u16; 256] = crc_ccitt_table();

fn crc_ccitt(mut crc: u16, bytes: &[u8]) -> u16 {
    for byte in bytes {
        crc = (crc << 8) ^ CCITT[usize::from((crc >> 8) as u8 ^ byte)];
    }
    crc
}

const HQX_ALPHABET: &[u8; 64] = b"!\"#$%&'()*+,-012345689@ABCDEFGHIJKLMNPQRSTUVXYZ[`abcdefhijklmpqr";

/// The six-bit text of a BinHex, as bytes: from the first `:` to the next.
struct HqxBits<R> {
    inner: R,
    table: [u8; 256],
    acc: u32,
    bits: u32,
    ended: bool,
}

impl<R: Read> HqxBits<R> {
    fn new(inner: R) -> Self {
        let mut table = [255u8; 256];
        for (value, letter) in HQX_ALPHABET.iter().enumerate() {
            table[usize::from(*letter)] = value as u8;
        }
        Self { inner, table, acc: 0, bits: 0, ended: false }
    }
}

impl<R: Read> Read for HqxBits<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() || self.ended {
            return Ok(0);
        }
        loop {
            if self.bits >= 8 {
                self.bits -= 8;
                buf[0] = (self.acc >> self.bits) as u8;
                self.acc &= (1 << self.bits) - 1;
                return Ok(1);
            }
            let mut byte = [0u8; 1];
            if self.inner.read(&mut byte)? == 0 {
                self.ended = true;
                return Ok(0);
            }
            match byte[0] {
                b'\r' | b'\n' | b'\t' | b' ' => {}
                b':' => {
                    self.ended = true;
                    return Ok(0);
                }
                other => {
                    let value = self.table[usize::from(other)];
                    if value == 255 {
                        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "a BinHex file holds a character that is not in its alphabet"));
                    }
                    self.acc = (self.acc << 6) | u32::from(value);
                    self.bits += 6;
                }
            }
        }
    }
}

/// The run-length coding of BinHex and ARC: `0x90 n` repeats the byte before
/// it `n - 1` more times, `0x90 0` is a `0x90`.
pub(super) struct Rle90<R> {
    inner: R,
    last: Option<u8>,
    repeat: u32,
}

impl<R: Read> Rle90<R> {
    pub(super) fn new(inner: R) -> Self {
        Self { inner, last: None, repeat: 0 }
    }

    fn byte(&mut self) -> std::io::Result<Option<u8>> {
        let mut byte = [0u8; 1];
        loop {
            return match self.inner.read(&mut byte) {
                Ok(0) => Ok(None),
                Ok(_) => Ok(Some(byte[0])),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => Err(error),
            };
        }
    }
}

impl<R: Read> Read for Rle90<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut filled = 0;
        while filled < buf.len() {
            if self.repeat > 0 {
                buf[filled] = self.last.unwrap_or(0);
                self.repeat -= 1;
                filled += 1;
                continue;
            }
            let Some(byte) = self.byte()? else { break };
            if byte != 0x90 {
                self.last = Some(byte);
                buf[filled] = byte;
                filled += 1;
                continue;
            }
            match self.byte()? {
                None => break,
                Some(0) => {
                    self.last = Some(0x90);
                    buf[filled] = 0x90;
                    filled += 1;
                }
                Some(count) => {
                    if self.last.is_none() {
                        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "a run-length code has nothing to repeat"));
                    }
                    self.repeat = u32::from(count) - 1;
                }
            }
        }
        Ok(filled)
    }
}

/// One fork of a BinHex: reads its bytes, then the CRC after them, and fails
/// at the end if the CRC is not the bytes'.
struct Fork<'a, R: Read> {
    inner: &'a mut R,
    left: u64,
    crc: u16,
    checked: bool,
}

impl<R: Read> Read for Fork<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.left == 0 {
            self.check()?;
            return Ok(0);
        }
        let room = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..room])?;
        if read == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        self.crc = crc_ccitt(self.crc, &buf[..read]);
        self.left -= read as u64;
        if self.left == 0 {
            self.check()?;
        }
        Ok(read)
    }
}

impl<R: Read> Fork<'_, R> {
    fn check(&mut self) -> std::io::Result<()> {
        if self.checked {
            return Ok(());
        }
        self.checked = true;
        let mut stored = [0u8; 2];
        self.inner.read_exact(&mut stored)?;
        if self.crc != u16::from_be_bytes(stored) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "the checksum of a BinHex fork is wrong"));
        }
        Ok(())
    }

    fn finish(&mut self) -> std::io::Result<()> {
        std::io::copy(self, &mut std::io::sink()).map(|_| ())
    }
}

/// A Mac name (MacRoman) as text.
pub(super) fn mac_name(bytes: &[u8]) -> String {
    encoding_rs::MACINTOSH.decode_without_bom_handling(bytes).0.into_owned()
}

/// The forks of a BinHex 4 file, as two entries: `name`, and `name.rsrc` when there is a resource fork.
pub(super) fn walk_hqx(file: &mut File, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let mut text = BufReader::new(&mut *file);
    // The banner line, then the first `:` opens the data.
    let mut line = Vec::new();
    loop {
        if !line_piece(&mut text, &mut line)? {
            return Err("not a BinHex file".to_string());
        }
        if let Some(at) = line.iter().position(|byte| *byte == b':') {
            let before = &line[..at];
            if before.iter().all(u8::is_ascii_whitespace) {
                // The rest of the line is data: put it back in front.
                let rest = line[at + 1..].to_vec();
                let mut bits = HqxBits::new(Cursor::new(rest).chain(&mut text));
                return hqx_forks(&mut bits, budget, cut, visit);
            }
        }
    }
}

fn hqx_forks(bits: &mut dyn Read, budget: u64, cut: &Cut, visit: Visit) -> Result<(), String> {
    let mut data = decode(None, Rle90::new(bits), budget, cut)?;
    let mut name_len = [0u8; 1];
    read_exact(&mut data, &mut name_len)?;
    let mut head = vec![0u8; usize::from(name_len[0]) + 19 + 2];
    read_exact(&mut data, &mut head)?;
    let name_end = usize::from(name_len[0]);
    // The CRC covers the length byte and everything up to it.
    let mut covered = vec![name_len[0]];
    covered.extend_from_slice(&head[..head.len() - 2]);
    let stored = u16::from_be_bytes([head[head.len() - 2], head[head.len() - 1]]);
    if crc_ccitt(0, &covered) != stored {
        return Err("the header of this BinHex file is damaged".to_string());
    }
    let name = mac_name(&head[..name_end]);
    let lengths = &head[name_end + 11..name_end + 19];
    let data_len = u64::from(u32::from_be_bytes([lengths[0], lengths[1], lengths[2], lengths[3]]));
    let rsrc_len = u64::from(u32::from_be_bytes([lengths[4], lengths[5], lengths[6], lengths[7]]));
    for (entry, length) in [(name.clone(), data_len), (format!("{name}.rsrc"), rsrc_len)] {
        let is_data = entry == name;
        if !is_data && length == 0 {
            continue;
        }
        let mut fork = Fork { inner: &mut data, left: length, crc: 0, checked: false };
        let item = Item { name: entry, size: length, is_dir: false, last_modified: None };
        let flow = visit(&item, &mut fork)?;
        fork.finish().map_err(super::io_text)?;
        if let Flow::Stop = flow {
            break;
        }
    }
    Ok(())
}

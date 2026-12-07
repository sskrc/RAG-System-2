//! Two block-framed compressions that are read as a stream: framed Snappy
//! (`.snappy`, the `sNaPpY` stream) and lzop (`.lzo`). Each reads one block at
//! a time into a buffer bounded by a constant, so a small file that stands for
//! a great deal costs what the caller's budget (`Decoded`) allows and no more.

use std::io::Read;

/// The most one framed-Snappy chunk may decode to (the format's own limit is 64 KiB; a writer's slack is allowed).
const SNAPPY_CHUNK_MAX: usize = 4 * 1024 * 1024;
/// The most one lzop block may decode to (lzop writes 256 KiB).
const LZOP_BLOCK_MAX: u64 = 64 * 1024 * 1024;

fn bad(words: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, words.to_string())
}

/// Fill `buf`; false when the stream ended before its first byte.
fn fill<R: Read>(reader: &mut R, buf: &mut [u8]) -> std::io::Result<bool> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err(std::io::ErrorKind::UnexpectedEof.into()),
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(true)
}

/// `count` bytes of `reader`, or an error when it ends first (the count is checked against `max` before anything is allocated).
fn take_exact<R: Read>(reader: &mut R, count: u64, max: u64) -> std::io::Result<Vec<u8>> {
    if count > max {
        return Err(bad("a block of this stream is larger than is read"));
    }
    let mut bytes = Vec::new();
    reader.take(count).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != count {
        return Err(std::io::ErrorKind::UnexpectedEof.into());
    }
    Ok(bytes)
}

const fn crc_table(polynomial: u32) -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut index = 0;
    while index < 256 {
        let mut value = index as u32;
        let mut bit = 0;
        while bit < 8 {
            value = if value & 1 != 0 { (value >> 1) ^ polynomial } else { value >> 1 };
            bit += 1;
        }
        table[index] = value;
        index += 1;
    }
    table
}

const CRC32C: [u32; 256] = crc_table(0x82f6_3b78);
const CRC32: [u32; 256] = crc_table(0xedb8_8320);

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc = CRC32[((crc ^ u32::from(*byte)) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}

/// The masked CRC-32C that framed Snappy stores.
fn masked_crc32c(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc = CRC32C[((crc ^ u32::from(*byte)) & 0xff) as usize] ^ (crc >> 8);
    }
    (!crc).rotate_right(15).wrapping_add(0xa282_ead8)
}

/// The bytes a raw Snappy block decodes to (at most `max`).
fn snappy_block(src: &[u8], max: usize) -> Result<Vec<u8>, std::io::Error> {
    let mut at = 0usize;
    let mut expect = 0u64;
    let mut shift = 0u32;
    loop {
        let byte = *src.get(at).ok_or_else(|| bad("a Snappy block ends in its length"))?;
        at += 1;
        expect |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            break;
        }
        shift += 7;
        if shift > 28 {
            return Err(bad("a Snappy block has an impossible length"));
        }
    }
    if expect > max as u64 {
        return Err(bad("a Snappy block decodes to more than is read"));
    }
    let expect = expect as usize;
    let mut out: Vec<u8> = Vec::with_capacity(expect);
    while at < src.len() {
        let tag = src[at];
        at += 1;
        let (length, offset) = match tag & 3 {
            0 => {
                let mut length = usize::from(tag >> 2);
                if length >= 60 {
                    let width = length - 59;
                    let field = src.get(at..at + width).ok_or_else(|| bad("a Snappy block ends in a literal"))?;
                    length = field.iter().rev().fold(0usize, |acc, byte| acc << 8 | usize::from(*byte));
                    at += width;
                }
                length += 1;
                let end = at.checked_add(length).filter(|end| *end <= src.len()).ok_or_else(|| bad("a Snappy literal runs past its block"))?;
                if out.len() + length > expect {
                    return Err(bad("a Snappy block decodes to more than it says"));
                }
                out.extend_from_slice(&src[at..end]);
                at = end;
                continue;
            }
            1 => {
                let low = *src.get(at).ok_or_else(|| bad("a Snappy block ends in a copy"))?;
                at += 1;
                (4 + usize::from((tag >> 2) & 7), usize::from(tag >> 5) << 8 | usize::from(low))
            }
            2 => {
                let field = src.get(at..at + 2).ok_or_else(|| bad("a Snappy block ends in a copy"))?;
                at += 2;
                (1 + usize::from(tag >> 2), usize::from(field[0]) | usize::from(field[1]) << 8)
            }
            _ => {
                let field = src.get(at..at + 4).ok_or_else(|| bad("a Snappy block ends in a copy"))?;
                at += 4;
                (1 + usize::from(tag >> 2), field.iter().rev().fold(0usize, |acc, byte| acc << 8 | usize::from(*byte)))
            }
        };
        if offset == 0 || offset > out.len() || out.len() + length > expect {
            return Err(bad("a Snappy copy points outside its block"));
        }
        let from = out.len() - offset;
        for index in 0..length {
            let value = out[from + index];
            out.push(value);
        }
    }
    if out.len() != expect {
        return Err(bad("a Snappy block decodes to less than it says"));
    }
    Ok(out)
}

/// A framed Snappy stream (`sNaPpY`): chunks of a checksum and a block.
pub(super) struct SnappyFramed<R> {
    inner: R,
    started: bool,
    buffer: Vec<u8>,
    at: usize,
}

impl<R: Read> SnappyFramed<R> {
    pub(super) fn new(inner: R) -> Self {
        Self { inner, started: false, buffer: Vec::new(), at: 0 }
    }

    /// The next chunk's data into the buffer; false at the end of the stream.
    fn chunk(&mut self) -> std::io::Result<bool> {
        loop {
            let mut head = [0u8; 4];
            if !fill(&mut self.inner, &mut head)? {
                return if self.started { Ok(false) } else { Err(bad("this is not a framed Snappy stream")) };
            }
            let length = u64::from(head[1]) | u64::from(head[2]) << 8 | u64::from(head[3]) << 16;
            if !self.started {
                if head[0] != 0xff || length != 6 {
                    return Err(bad("this is not a framed Snappy stream"));
                }
                let mark = take_exact(&mut self.inner, 6, 6)?;
                if mark != b"sNaPpY" {
                    return Err(bad("this is not a framed Snappy stream"));
                }
                self.started = true;
                continue;
            }
            match head[0] {
                0x00 | 0x01 => {
                    let body = take_exact(&mut self.inner, length, SNAPPY_CHUNK_MAX as u64 + 65_536)?;
                    if body.len() < 4 {
                        return Err(bad("a Snappy chunk is too short"));
                    }
                    let crc = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                    self.buffer = if head[0] == 0 {
                        snappy_block(&body[4..], SNAPPY_CHUNK_MAX)?
                    } else {
                        body[4..].to_vec()
                    };
                    if self.buffer.len() > SNAPPY_CHUNK_MAX || masked_crc32c(&self.buffer) != crc {
                        return Err(bad("a Snappy chunk does not match its checksum"));
                    }
                    self.at = 0;
                    if !self.buffer.is_empty() {
                        return Ok(true);
                    }
                }
                // A repeated stream identifier, padding and the skippable chunks.
                0x80..=0xff => {
                    let copied = std::io::copy(&mut Read::take(&mut self.inner, length), &mut std::io::sink())?;
                    if copied < length {
                        return Err(std::io::ErrorKind::UnexpectedEof.into());
                    }
                }
                _ => return Err(bad("a Snappy chunk is of a kind that is not read")),
            }
        }
    }
}

impl<R: Read> Read for SnappyFramed<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.buffer.len() && !self.chunk()? {
            return Ok(0);
        }
        let count = out.len().min(self.buffer.len() - self.at);
        out[..count].copy_from_slice(&self.buffer[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

const LZOP_MAGIC: [u8; 9] = [0x89, b'L', b'Z', b'O', 0, 0x0d, 0x0a, 0x1a, 0x0a];

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for chunk in bytes.chunks(5552) {
        for byte in chunk {
            a += u32::from(*byte);
            b += a;
        }
        a %= 65_521;
        b %= 65_521;
    }
    b << 16 | a
}

/// An lzop file: a header, then blocks of LZO1X (stored when a block did not shrink).
pub(super) struct Lzop<R> {
    inner: R,
    flags: u32,
    started: bool,
    finished: bool,
    buffer: Vec<u8>,
    at: usize,
}

impl<R: Read> Lzop<R> {
    pub(super) fn new(inner: R) -> Self {
        Self { inner, flags: 0, started: false, finished: false, buffer: Vec::new(), at: 0 }
    }

    fn word(&mut self) -> std::io::Result<u32> {
        let mut bytes = [0u8; 4];
        self.inner.read_exact(&mut bytes)?;
        Ok(u32::from_be_bytes(bytes))
    }

    fn short(&mut self) -> std::io::Result<u16> {
        let mut bytes = [0u8; 2];
        self.inner.read_exact(&mut bytes)?;
        Ok(u16::from_be_bytes(bytes))
    }

    fn byte(&mut self) -> std::io::Result<u8> {
        let mut bytes = [0u8; 1];
        self.inner.read_exact(&mut bytes)?;
        Ok(bytes[0])
    }

    fn header(&mut self) -> std::io::Result<()> {
        let mut magic = [0u8; 9];
        self.inner.read_exact(&mut magic)?;
        if magic != LZOP_MAGIC {
            return Err(bad("this is not an lzop file"));
        }
        let version = self.short()?;
        let _library = self.short()?;
        if version >= 0x0940 {
            let _needed = self.short()?;
        }
        let method = self.byte()?;
        if version >= 0x0940 {
            let _level = self.byte()?;
        }
        let flags = self.word()?;
        if flags & 0x0400 != 0 {
            return Err(bad("this lzop file is one part of several"));
        }
        if !(1..=3).contains(&method) {
            return Err(bad("this lzop file is packed with a method that is not read (only LZO1X is)"));
        }
        if flags & 0x0800 != 0 {
            let _filter = self.word()?;
        }
        let _mode = self.word()?;
        let _mtime = self.word()?;
        if version >= 0x0940 {
            let _high = self.word()?;
        }
        let name_len = u64::from(self.byte()?);
        take_exact(&mut self.inner, name_len, 255)?;
        let _checksum = self.word()?;
        if flags & 0x0040 != 0 {
            let extra = u64::from(self.word()?);
            take_exact(&mut self.inner, extra, 1024 * 1024)?;
            let _extra_checksum = self.word()?;
        }
        self.flags = flags;
        Ok(())
    }

    /// The next block into the buffer; false at the end mark.
    fn block(&mut self) -> std::io::Result<bool> {
        if self.finished {
            return Ok(false);
        }
        if !self.started {
            self.header()?;
            self.started = true;
        }
        let size = u64::from(self.word()?);
        if size == 0 {
            self.finished = true;
            return Ok(false);
        }
        let packed = u64::from(self.word()?);
        if size > LZOP_BLOCK_MAX || packed > size {
            return Err(bad("an lzop block has an impossible size"));
        }
        let (adler, crc) = (self.flags & 0x01 != 0, self.flags & 0x100 != 0);
        let check_plain = if adler || crc { Some(self.word()?) } else { None };
        if packed < size && (self.flags & 0x02 != 0 || self.flags & 0x200 != 0) {
            let _packed_checksum = self.word()?;
        }
        let body = take_exact(&mut self.inner, packed, LZOP_BLOCK_MAX)?;
        self.buffer = if packed == size { body } else { super::fsimage::lzo_block(&body, size as usize).map_err(|words| bad(&words))? };
        if self.buffer.len() as u64 != size {
            return Err(bad("an lzop block decodes to less than it says"));
        }
        if let Some(expected) = check_plain {
            let actual = if adler { adler32(&self.buffer) } else { crc32(&self.buffer) };
            if actual != expected {
                return Err(bad("an lzop block does not match its checksum"));
            }
        }
        self.at = 0;
        Ok(true)
    }
}

impl<R: Read> Read for Lzop<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        while self.at >= self.buffer.len() {
            if !self.block()? {
                return Ok(0);
            }
        }
        let count = out.len().min(self.buffer.len() - self.at);
        out[..count].copy_from_slice(&self.buffer[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

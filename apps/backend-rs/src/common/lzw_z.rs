//! The decoder of `compress`'s `.Z` (adaptive LZW, 9 to 16 bit codes), as a
//! reader: it is the one part of a `.Z` that is ours, and it reads a
//! stranger's bytes, so it runs where the other stream decoders do (the
//! parser helper, `common::archive_stream`), through the same byte budget.
//!
//! The format is the one `ncompress` writes: a two-byte magic, a flags byte
//! (the widest code, and whether code 256 clears the table), then codes of a
//! width that grows as the table fills, packed low bit first in groups of
//! eight. When the width changes, or the table is cleared, the rest of the
//! group in hand is dropped; that is the part that is easy to get wrong.
//!
//! What it costs is bounded without the reader's help: the table is 2^16
//! entries, and one code stands for at most 2^16 bytes, held in a buffer that
//! is emptied before the next code is read.

use std::io::{self, Read};

const MAGIC: [u8; 2] = [0x1f, 0x9d];
const CLEAR: usize = 256;
const MIN_BITS: u32 = 9;
const MAX_BITS_LIMIT: u32 = 16;

pub struct LzwReader<R> {
    inner: R,
    started: bool,
    max_bits: u32,
    block_mode: bool,
    bits: u32,
    /// Bits taken since the group of codes in hand began.
    group_pos: u64,
    acc: u64,
    acc_bits: u32,
    free_entry: usize,
    prefix: Vec<u16>,
    suffix: Vec<u8>,
    old_code: usize,
    first_char: u8,
    /// A code was read after the stream started: the first is only a byte.
    have_old: bool,
    out: Vec<u8>,
    out_pos: usize,
    stack: Vec<u8>,
    finished: bool,
}

impl<R: Read> LzwReader<R> {
    pub fn new(inner: R) -> Self {
        Self {
            inner,
            started: false,
            max_bits: MAX_BITS_LIMIT,
            block_mode: true,
            bits: MIN_BITS,
            group_pos: 0,
            acc: 0,
            acc_bits: 0,
            free_entry: 257,
            prefix: vec![0; 1 << MAX_BITS_LIMIT],
            suffix: (0..1u32 << MAX_BITS_LIMIT).map(|index| index as u8).collect(),
            old_code: 0,
            first_char: 0,
            have_old: false,
            out: Vec::new(),
            out_pos: 0,
            stack: Vec::new(),
            finished: false,
        }
    }

    fn header(&mut self) -> io::Result<()> {
        let mut head = [0u8; 3];
        self.inner.read_exact(&mut head)?;
        if head[..2] != MAGIC {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "not a compress (.Z) file"));
        }
        self.max_bits = u32::from(head[2] & 0x1f);
        self.block_mode = head[2] & 0x80 != 0;
        if !(MIN_BITS..=MAX_BITS_LIMIT).contains(&self.max_bits) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "a .Z file asks for an impossible code width"));
        }
        self.free_entry = if self.block_mode { CLEAR + 1 } else { CLEAR };
        Ok(())
    }

    /// The next `count` bits, low bit first; `None` at the end of the stream.
    fn take_bits(&mut self, count: u32) -> io::Result<Option<u32>> {
        while self.acc_bits < count {
            let mut byte = [0u8; 1];
            loop {
                match self.inner.read(&mut byte) {
                    Ok(0) => return Ok(None),
                    Ok(_) => break,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(error) => return Err(error),
                }
            }
            self.acc |= u64::from(byte[0]) << self.acc_bits;
            self.acc_bits += 8;
        }
        let value = (self.acc & ((1u64 << count) - 1)) as u32;
        self.acc >>= count;
        self.acc_bits -= count;
        self.group_pos += u64::from(count);
        Ok(Some(value))
    }

    /// Drop what is left of the group of eight codes in hand.
    fn end_group(&mut self) -> io::Result<()> {
        let group = u64::from(self.bits) * 8;
        let mut rest = (group - self.group_pos % group) % group;
        while rest > 0 {
            let take = rest.min(8) as u32;
            if self.take_bits(take)?.is_none() {
                break;
            }
            rest -= u64::from(take);
        }
        self.group_pos = 0;
        Ok(())
    }

    fn max_code(&self) -> usize {
        if self.bits == self.max_bits { 1 << self.max_bits } else { (1 << self.bits) - 1 }
    }

    /// The next code; `None` at the end of the stream.
    fn code(&mut self) -> io::Result<Option<usize>> {
        if self.free_entry > self.max_code() && self.bits < self.max_bits {
            self.end_group()?;
            self.bits += 1;
        }
        Ok(self.take_bits(self.bits)?.map(|code| code as usize))
    }

    /// Decode codes into `self.out` until it holds something or the stream ends.
    fn fill(&mut self) -> io::Result<()> {
        self.out.clear();
        self.out_pos = 0;
        while self.out.is_empty() && !self.finished {
            let Some(mut code) = self.code()? else {
                self.finished = true;
                break;
            };
            if !self.have_old {
                if code >= 256 {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "a .Z file begins with a code that is not a byte"));
                }
                self.have_old = true;
                self.old_code = code;
                self.first_char = code as u8;
                self.out.push(self.first_char);
                continue;
            }
            if self.block_mode && code == CLEAR {
                self.free_entry = CLEAR;
                self.end_group()?;
                self.bits = MIN_BITS;
                let Some(next) = self.code()? else {
                    self.finished = true;
                    break;
                };
                code = next;
            }
            let incode = code;
            self.stack.clear();
            if code >= self.free_entry {
                // The one code that is not in the table yet: the previous string and its first byte.
                if code > self.free_entry {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "a .Z file is not readable (a code is past the table)"));
                }
                self.stack.push(self.first_char);
                code = self.old_code;
            }
            while code >= 256 {
                self.stack.push(self.suffix[code]);
                code = usize::from(self.prefix[code]);
                if self.stack.len() > 1 << MAX_BITS_LIMIT {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "a .Z file is not readable (a string loops)"));
                }
            }
            self.first_char = self.suffix[code];
            self.stack.push(self.first_char);
            self.out.extend(self.stack.iter().rev());
            if self.free_entry < (1 << self.max_bits) {
                self.prefix[self.free_entry] = self.old_code as u16;
                self.suffix[self.free_entry] = self.first_char;
                self.free_entry += 1;
            }
            self.old_code = incode;
        }
        Ok(())
    }
}

impl<R: Read> Read for LzwReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if !self.started {
            self.started = true;
            self.header()?;
        }
        if self.out_pos >= self.out.len() {
            self.fill()?;
        }
        let count = buf.len().min(self.out.len() - self.out_pos);
        buf[..count].copy_from_slice(&self.out[self.out_pos..self.out_pos + count]);
        self.out_pos += count;
        Ok(count)
    }
}

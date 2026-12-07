//! The two chunk codecs of a WIM that are read here: XPRESS (the LZ77 with
//! Huffman of MS-XCA) and LZX (the WIM flavour: every chunk starts afresh, the
//! x86 call translation is always on with a file size of 12,000,000). Each
//! chunk is decoded alone into a buffer of the size the chunk should have.
//!
//! Both read a bit stream of little-endian 16-bit words, the bits taken from
//! the high end, with whole bytes of the stream woven between them. The
//! reader loads a word only when it needs the bits, so that the bytes taken
//! for a match length come from the place the compressor put them.

/// The bits of a chunk, and the bytes between them.
struct Bits<'a> {
    data: &'a [u8],
    next: usize,
    buffer: u32,
    left: u32,
}

impl<'a> Bits<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, next: 0, buffer: 0, left: 0 }
    }

    fn word(&mut self) -> Option<u32> {
        let pair = self.data.get(self.next..self.next + 2)?;
        self.next += 2;
        Some(u32::from(u16::from_le_bytes([pair[0], pair[1]])))
    }

    /// At least `count` bits (up to 17) in the buffer; past the end of the data they are zeros.
    fn ensure(&mut self, count: u32) {
        if self.left >= count {
            return;
        }
        let Some(word) = self.word() else {
            self.left = 32;
            return;
        };
        self.buffer |= word << (16 - self.left);
        self.left += 16;
        if count == 17 && self.left == 16 {
            let Some(word) = self.word() else {
                self.left = 32;
                return;
            };
            self.buffer |= word;
            self.left = 32;
        }
    }

    fn peek(&self, count: u32) -> u32 {
        if count == 0 { 0 } else { self.buffer >> (32 - count) }
    }

    fn remove(&mut self, count: u32) {
        self.buffer = if count >= 32 { 0 } else { self.buffer << count };
        self.left = self.left.saturating_sub(count);
    }

    fn pop(&mut self, count: u32) -> u32 {
        let bits = self.peek(count);
        self.remove(count);
        bits
    }

    fn read(&mut self, count: u32) -> u32 {
        self.ensure(count);
        self.pop(count)
    }

    fn byte(&mut self) -> u32 {
        match self.data.get(self.next) {
            Some(byte) => {
                self.next += 1;
                u32::from(*byte)
            }
            None => 0,
        }
    }

    fn u16(&mut self) -> u32 {
        self.word().unwrap_or(0)
    }

    fn u32(&mut self) -> u32 {
        match self.data.get(self.next..self.next + 4) {
            Some(bytes) => {
                self.next += 4;
                u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
            }
            None => 0,
        }
    }

    /// Drops the bits left in the word being read.
    fn align(&mut self) {
        self.left = 0;
        self.buffer = 0;
    }
}

/// A canonical Huffman code, codewords read from the high bit.
pub(super) struct Huffman {
    first: [u32; 18],
    count: [u32; 18],
    offset: [u32; 18],
    symbols: Vec<u16>,
    longest: u32,
}

impl Huffman {
    pub(super) fn new(lengths: &[u8], longest: u32) -> Result<Self, String> {
        let mut count = [0u32; 18];
        for length in lengths {
            let length = u32::from(*length);
            if length > longest {
                return Err("a Huffman code of this WIM is not valid".to_string());
            }
            count[length as usize] += 1;
        }
        count[0] = 0;
        // A code that uses more than all the bit strings there are is not a code.
        let used: u64 = (1..=longest).map(|length| u64::from(count[length as usize]) << (longest - length)).sum();
        if used > 1 << longest {
            return Err("a Huffman code of this WIM is not valid".to_string());
        }
        let (mut first, mut offset) = ([0u32; 18], [0u32; 18]);
        let (mut code, mut index) = (0u32, 0u32);
        for length in 1..=longest as usize {
            first[length] = code;
            offset[length] = index;
            code = (code + count[length]) << 1;
            index += count[length];
        }
        let mut symbols = vec![0u16; index as usize];
        let mut next = offset;
        for (symbol, length) in lengths.iter().enumerate() {
            if *length != 0 {
                symbols[next[usize::from(*length)] as usize] = symbol as u16;
                next[usize::from(*length)] += 1;
            }
        }
        Ok(Self { first, count, offset, symbols, longest })
    }

    /// The symbol and the length of the codeword that starts `window` (the next `bits` bits of the stream).
    pub(super) fn lookup(&self, window: u32, bits: u32) -> Option<(usize, u32)> {
        for length in 1..=self.longest {
            let code = window >> (bits - length);
            let slot = length as usize;
            if self.count[slot] > 0 && code >= self.first[slot] && code - self.first[slot] < self.count[slot] {
                return Some((usize::from(self.symbols[(self.offset[slot] + code - self.first[slot]) as usize]), length));
            }
        }
        None
    }

    fn decode(&self, bits: &mut Bits) -> Result<usize, String> {
        bits.ensure(self.longest);
        let window = bits.peek(self.longest);
        let (symbol, length) = self.lookup(window, self.longest).ok_or_else(|| "a Huffman codeword of this WIM is not valid".to_string())?;
        bits.remove(length);
        Ok(symbol)
    }
}

/// Copies `length` bytes from `offset` back, as far as there is room.
fn copy_match(out: &mut Vec<u8>, offset: usize, length: usize, limit: usize) -> Result<(), String> {
    if offset == 0 || offset > out.len() || out.len() + length > limit {
        return Err("a match of this WIM reaches outside the chunk".to_string());
    }
    for _ in 0..length {
        let byte = out[out.len() - offset];
        out.push(byte);
    }
    Ok(())
}

/// A chunk of XPRESS (LZ77 + Huffman) data that decodes to `size` bytes.
pub(super) fn xpress(packed: &[u8], size: usize) -> Result<Vec<u8>, String> {
    if packed.len() < 256 {
        return Err("an XPRESS chunk of this WIM is cut short".to_string());
    }
    let mut lengths = [0u8; 512];
    for (index, byte) in packed[..256].iter().enumerate() {
        lengths[2 * index] = byte & 15;
        lengths[2 * index + 1] = byte >> 4;
    }
    let code = Huffman::new(&lengths, 15)?;
    let mut bits = Bits::new(&packed[256..]);
    let mut out: Vec<u8> = Vec::with_capacity(size);
    while out.len() < size {
        let symbol = code.decode(&mut bits)?;
        if symbol < 256 {
            out.push(symbol as u8);
            continue;
        }
        let mut length = (symbol & 15) as u32;
        let log2_offset = ((symbol >> 4) & 15) as u32;
        bits.ensure(16);
        let offset = (1usize << log2_offset) | bits.pop(log2_offset) as usize;
        if length == 15 {
            length += bits.byte();
            if length == 15 + 255 {
                length = bits.u16();
            }
        }
        copy_match(&mut out, offset, length as usize + 3, size)?;
    }
    Ok(out)
}

const LZX_OFFSET_BASE: [i64; 51] = [
    -2, -1, 0, 1, 2, 4, 6, 10, 14, 22, 30, 46, 62, 94, 126, 190, 254, 382, 510, 766, 1022, 1534, 2046, 3070, 4094, 6142, 8190, 12286, 16382, 24574, 32766, 49150, 65534, 98302, 131070,
    196606, 262142, 393214, 524286, 655358, 786430, 917502, 1048574, 1179646, 1310718, 1441790, 1572862, 1703934, 1835006, 1966078, 2097150,
];
const LZX_EXTRA_BITS: [u8; 50] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17,
];
const LZX_CHARS: usize = 256;
const LZX_LEN_HEADERS: usize = 8;
const LZX_PRIMARY_LENS: usize = 7;
const LZX_LEN_SYMBOLS: usize = 249;
const LZX_MIN_ALIGNED_SLOT: usize = 8;
const LZX_E8_FILE_SIZE: i64 = 12_000_000;

/// Reads `lengths.len()` codeword lengths, each coded as the change from the
/// one it had in the last block, through a code of its own.
fn lzx_lengths(bits: &mut Bits, lengths: &mut [u8]) -> Result<(), String> {
    let mut pre = [0u8; 20];
    for length in &mut pre {
        *length = bits.read(4) as u8;
    }
    let code = Huffman::new(&pre, 15)?;
    let step = |old: u8, by: usize| -> u8 {
        let value = i32::from(old) - by as i32;
        (if value < 0 { value + 17 } else { value }) as u8
    };
    let mut at = 0usize;
    while at < lengths.len() {
        let symbol = code.decode(bits)?;
        let (run, value) = match symbol {
            0..=16 => {
                lengths[at] = step(lengths[at], symbol);
                at += 1;
                continue;
            }
            17 => (4 + bits.read(4) as usize, 0),
            18 => (20 + bits.read(5) as usize, 0),
            _ => {
                let run = 4 + bits.read(1) as usize;
                let symbol = code.decode(bits)?;
                if symbol > 17 {
                    return Err("a length code of this WIM is not valid".to_string());
                }
                (run, step(lengths[at], symbol))
            }
        };
        if at + run > lengths.len() {
            return Err("a run of lengths in this WIM goes past the code".to_string());
        }
        lengths[at..at + run].fill(value);
        at += run;
    }
    Ok(())
}

/// A chunk of WIM LZX data that decodes to `size` bytes, from a window of `1 << window_order`.
pub(super) fn lzx(packed: &[u8], size: usize, window_order: u32) -> Result<Vec<u8>, String> {
    if !(15..=21).contains(&window_order) {
        return Err("this WIM has an LZX window that is not read".to_string());
    }
    let max_offset = (1i64 << window_order) - 2 - 1;
    let mut slots = 30;
    while LZX_OFFSET_BASE.get(slots).is_some_and(|base| max_offset >= *base) {
        slots += 1;
    }
    let main_symbols = LZX_CHARS + slots * LZX_LEN_HEADERS;
    let mut main_lengths = vec![0u8; main_symbols];
    let mut len_lengths = vec![0u8; LZX_LEN_SYMBOLS];
    let mut bits = Bits::new(packed);
    let mut out: Vec<u8> = Vec::with_capacity(size);
    let mut recent = [1u32; 3];
    let mut may_have_e8 = false;
    while out.len() < size {
        bits.ensure(4);
        let kind = bits.pop(3);
        let block = if bits.pop(1) == 1 {
            32768usize
        } else {
            let mut block = bits.read(16) as usize;
            if window_order >= 16 {
                block = (block << 8) | bits.read(8) as usize;
            }
            block
        };
        if block == 0 || block > size - out.len() {
            return Err("a block of this WIM does not fit the chunk".to_string());
        }
        match kind {
            1 | 2 => {
                let mut aligned_lengths = [0u8; 8];
                if kind == 2 {
                    for length in &mut aligned_lengths {
                        *length = bits.read(3) as u8;
                    }
                }
                lzx_lengths(&mut bits, &mut main_lengths[..LZX_CHARS])?;
                lzx_lengths(&mut bits, &mut main_lengths[LZX_CHARS..])?;
                lzx_lengths(&mut bits, &mut len_lengths)?;
                let main = Huffman::new(&main_lengths, 16)?;
                let long = Huffman::new(&len_lengths, 16)?;
                let aligned = if kind == 2 { Some(Huffman::new(&aligned_lengths, 8)?) } else { None };
                let end = out.len() + block;
                while out.len() < end {
                    let symbol = main.decode(&mut bits)?;
                    if symbol < LZX_CHARS {
                        out.push(symbol as u8);
                        continue;
                    }
                    let mut length = (symbol - LZX_CHARS) % LZX_LEN_HEADERS;
                    let slot = (symbol - LZX_CHARS) / LZX_LEN_HEADERS;
                    if length == LZX_PRIMARY_LENS {
                        length += long.decode(&mut bits)?;
                    }
                    length += 2;
                    let offset = if slot < 3 {
                        let offset = recent[slot];
                        recent[slot] = recent[0];
                        offset
                    } else {
                        let extra = u32::from(LZX_EXTRA_BITS[slot]);
                        let mut offset = if let (Some(code), true) = (&aligned, slot >= LZX_MIN_ALIGNED_SLOT) {
                            let high = if extra > 3 { bits.read(extra - 3) } else { 0 };
                            (high << 3) | code.decode(&mut bits)? as u32
                        } else {
                            bits.read(extra)
                        };
                        offset = (i64::from(offset) + LZX_OFFSET_BASE[slot]) as u32;
                        recent[2] = recent[1];
                        recent[1] = recent[0];
                        offset
                    };
                    recent[0] = offset;
                    copy_match(&mut out, offset as usize, length, end)?;
                }
                may_have_e8 |= main_lengths[0xe8] != 0;
            }
            3 => {
                bits.ensure(1);
                bits.align();
                recent = [bits.u32(), bits.u32(), bits.u32()];
                if recent.contains(&0) {
                    return Err("an uncompressed block of this WIM has an offset of zero".to_string());
                }
                let raw = packed.get(bits.next..bits.next + block).ok_or("an uncompressed block of this WIM is cut short")?;
                out.extend_from_slice(raw);
                bits.next += block;
                if block & 1 == 1 {
                    bits.byte();
                }
                may_have_e8 = true;
            }
            _ => return Err("a block of this WIM has a type that is not read".to_string()),
        }
    }
    if may_have_e8 {
        undo_e8(&mut out);
    }
    Ok(out)
}

/// Puts the call targets that the compressor made absolute back to relative.
fn undo_e8(data: &mut [u8]) {
    if data.len() <= 10 {
        return;
    }
    let end = data.len() - 10;
    let mut at = 0usize;
    while at < end {
        if data[at] != 0xe8 {
            at += 1;
            continue;
        }
        let target = i32::from_le_bytes([data[at + 1], data[at + 2], data[at + 3], data[at + 4]]);
        let position = at as i64;
        let value = i64::from(target);
        if value >= 0 {
            if value < LZX_E8_FILE_SIZE {
                data[at + 1..at + 5].copy_from_slice(&((value - position) as i32).to_le_bytes());
            }
        } else if value >= -position {
            data[at + 1..at + 5].copy_from_slice(&((value + LZX_E8_FILE_SIZE) as i32).to_le_bytes());
        }
        at += 5;
    }
}

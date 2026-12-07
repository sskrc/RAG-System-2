//! LZMS, the compression of an `.esd` and of the solid resources of a WIM.
//!
//! A chunk is decoded alone, into a buffer of the size the chunk should have.
//! The chunk is read from two ends in 16-bit little-endian words, high bit
//! first: a binary range coder runs forwards from the start and says what
//! comes next (a literal, an LZ match, a delta match, and which of the
//! recent offsets a repeat uses); Huffman codes and verbatim bits run
//! backwards from the end and say the byte, the length, the offset and the
//! power of a delta match. Every context starts afresh in every chunk, and
//! the Huffman codes are rebuilt from the symbols seen so far every 512 or
//! 1024 symbols. When the bytes are out, the x86 call and jump targets that
//! the compressor made absolute are made relative again.

use super::wim_codec::Huffman;

const CODEWORD_MAX: u32 = 15;
const LENGTH_SYMBOLS: usize = 54;
const POWER_SYMBOLS: usize = 8;
const LITERAL_SYMBOLS: usize = 256;
/// The most the offset slots can come to (an offset of up to 1,180,427,428).
const OFFSET_SLOTS: usize = 799;

/// How many offset slots have each number of extra bits (the bits, then the count).
const OFFSET_RUNS: [(u8, usize); 21] = [
    (0, 8), (2, 9), (3, 7), (4, 10), (5, 15), (6, 15), (7, 20), (8, 20), (9, 30), (10, 33), (11, 40),
    (12, 42), (13, 45), (14, 60), (15, 73), (16, 80), (17, 85), (18, 95), (19, 105), (20, 6), (30, 1),
];
/// The same for the length slots.
const LENGTH_RUNS: [(u8, usize); 13] = [(0, 26), (1, 4), (2, 6), (3, 4), (4, 5), (5, 2), (6, 1), (7, 1), (8, 1), (9, 1), (10, 1), (16, 1), (30, 1)];

/// A slot's first value and its number of extra bits; each slot starts where the one before it ends.
struct Slots<const N: usize> {
    base: [u32; N],
    extra: [u8; N],
}

/// The slots of `runs`, which must come to exactly `N` (a mismatch fails the build).
const fn slots<const N: usize, const R: usize>(runs: &[(u8, usize); R]) -> Slots<N> {
    let (mut base, mut extra) = ([0u32; N], [0u8; N]);
    let (mut next, mut at, mut run) = (1u64, 0usize, 0usize);
    while run < R {
        let (bits, count) = runs[run];
        let mut done = 0;
        while done < count {
            base[at] = next as u32;
            extra[at] = bits;
            at += 1;
            next += 1u64 << bits;
            done += 1;
        }
        run += 1;
    }
    assert!(at == N, "the runs do not come to the slot count");
    Slots { base, extra }
}

const OFFSETS: Slots<OFFSET_SLOTS> = slots(&OFFSET_RUNS);
const LENGTHS: Slots<LENGTH_SYMBOLS> = slots(&LENGTH_RUNS);

fn cut_short() -> String {
    "an LZMS chunk of this WIM is not valid".to_string()
}

/// How likely a bit is to be zero, from the last 64 bits coded in its context.
#[derive(Clone, Copy)]
struct Probability {
    zeros: u32,
    recent: u64,
}

const FRESH: Probability = Probability { zeros: 48, recent: 0x0000_0000_5555_5555 };

/// The probabilities of one context, and the bits that last chose among them.
struct Context {
    entries: Vec<Probability>,
    state: u32,
}

impl Context {
    fn new(size: usize) -> Self {
        Self { entries: vec![FRESH; size], state: 0 }
    }
}

/// The binary range decoder, reading forwards.
struct Range<'a> {
    range: u32,
    code: u32,
    data: &'a [u8],
    next: usize,
}

impl<'a> Range<'a> {
    fn new(data: &'a [u8]) -> Self {
        let code = u32::from(u16::from_le_bytes([data[0], data[1]])) << 16 | u32::from(u16::from_le_bytes([data[2], data[3]]));
        Self { range: 0xffff_ffff, code, data, next: 4 }
    }

    /// One bit, by the probability that the last bits of this context select.
    fn bit(&mut self, context: &mut Context) -> u32 {
        let mask = context.entries.len() as u32 - 1;
        let entry = &mut context.entries[context.state as usize];
        // Neither certainty is allowed.
        let probability = entry.zeros.clamp(1, 63);
        if self.range >> 16 == 0 {
            self.range <<= 16;
            self.code <<= 16;
            if let Some(pair) = self.data.get(self.next..self.next + 2) {
                self.code |= u32::from(u16::from_le_bytes([pair[0], pair[1]]));
                self.next += 2;
            }
        }
        let bound = (self.range >> 6) * probability;
        let bit = if self.code < bound {
            self.range = bound;
            0
        } else {
            self.range -= bound;
            self.code -= bound;
            1
        };
        // The oldest of the 64 bits leaves and the new one comes in.
        entry.zeros = (entry.zeros as i32 + (entry.recent >> 63) as i32 - bit as i32) as u32;
        entry.recent = entry.recent << 1 | u64::from(bit);
        context.state = (context.state << 1 & mask) | bit;
        bit
    }
}

/// The bits read backwards from the end, a 16-bit word at a time.
struct Back<'a> {
    data: &'a [u8],
    next: usize,
    buffer: u64,
    left: u32,
}

impl<'a> Back<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, next: data.len(), buffer: 0, left: 0 }
    }

    /// At least `count` (up to 32) bits in the buffer; past the start of the data they are zeros.
    fn ensure(&mut self, count: u32) {
        if self.left >= count {
            return;
        }
        let room = 64 - self.left;
        for round in 0..2 {
            if self.next >= 2 {
                self.next -= 2;
                let word = u64::from(u16::from_le_bytes([self.data[self.next], self.data[self.next + 1]]));
                self.buffer |= word << (room - 16 - 16 * round);
            }
        }
        self.left += 32;
    }

    fn peek(&self, count: u32) -> u32 {
        if count == 0 { 0 } else { (self.buffer >> (64 - count)) as u32 }
    }

    fn remove(&mut self, count: u32) {
        self.buffer <<= count;
        self.left -= count;
    }

    fn read(&mut self, count: u32) -> u32 {
        self.ensure(count);
        let bits = self.peek(count);
        self.remove(count);
        bits
    }
}

/// The lengths of a Huffman code for these frequencies (all above zero): the
/// tree is built the plain way, the two lowest nodes joined at each step with a
/// leaf winning a tie, and the lengths it comes to go to the symbols from the
/// rarest (longest) to the most frequent.
fn code_lengths(freqs: &[u32]) -> Result<Vec<u8>, String> {
    let count = freqs.len();
    if count < 2 {
        return Ok(vec![1; count]);
    }
    let mut leaves: Vec<(u32, usize)> = freqs.iter().enumerate().map(|(symbol, freq)| (*freq, symbol)).collect();
    leaves.sort_unstable();
    let mut nodes: Vec<u64> = Vec::with_capacity(count - 1);
    let mut parent_of_node = vec![0usize; count - 1];
    let mut parent_of_leaf = vec![0usize; count];
    let (mut leaf, mut node) = (0usize, 0usize);
    for made in 0..count - 1 {
        let mut total = 0u64;
        for _ in 0..2 {
            let take_leaf = leaf < count && (node >= nodes.len() || u64::from(leaves[leaf].0) <= nodes[node]);
            if take_leaf {
                total += u64::from(leaves[leaf].0);
                parent_of_leaf[leaf] = made;
                leaf += 1;
            } else {
                total += nodes[node];
                parent_of_node[node] = made;
                node += 1;
            }
        }
        nodes.push(total);
    }
    let mut depth = vec![0u32; count - 1];
    for index in (0..count - 2).rev() {
        depth[index] = depth[parent_of_node[index]] + 1;
    }
    let mut per_length = [0usize; 64];
    for parent in &parent_of_leaf {
        let length = depth[*parent] + 1;
        if length > CODEWORD_MAX {
            return Err(cut_short());
        }
        per_length[length as usize] += 1;
    }
    let mut lengths = vec![0u8; count];
    let mut at = 0usize;
    for length in (1..=CODEWORD_MAX as usize).rev() {
        for _ in 0..per_length[length] {
            lengths[leaves[at].1] = length as u8;
            at += 1;
        }
    }
    Ok(lengths)
}

/// A Huffman code that is rebuilt from the symbols it has decoded.
struct Adaptive {
    freqs: Vec<u32>,
    code: Huffman,
    every: u32,
    until_rebuild: u32,
}

impl Adaptive {
    fn new(symbols: usize, every: u32) -> Result<Self, String> {
        let freqs = vec![1u32; symbols];
        let code = Huffman::new(&code_lengths(&freqs)?, CODEWORD_MAX)?;
        Ok(Self { freqs, code, every, until_rebuild: every })
    }

    fn decode(&mut self, bits: &mut Back) -> Result<usize, String> {
        bits.ensure(CODEWORD_MAX);
        let (symbol, length) = self.code.lookup(bits.peek(CODEWORD_MAX), CODEWORD_MAX).ok_or_else(cut_short)?;
        bits.remove(length);
        self.freqs[symbol] += 1;
        self.until_rebuild -= 1;
        if self.until_rebuild == 0 {
            self.code = Huffman::new(&code_lengths(&self.freqs)?, CODEWORD_MAX)?;
            for freq in &mut self.freqs {
                *freq = (*freq >> 1) + 1;
            }
            self.until_rebuild = self.every;
        }
        Ok(symbol)
    }
}

/// The offsets of the matches used most lately. An offset put in the front is
/// held back for one item (a literal or a match), and one that is used is taken
/// out at once; so a fourth place is kept for what moves up.
struct Recent {
    queue: [u64; 4],
    pending: Option<u64>,
}

impl Recent {
    fn new() -> Self {
        Self { queue: [1, 2, 3, 4], pending: None }
    }

    fn take(&mut self, index: usize) -> u64 {
        let value = self.queue[index];
        for at in index..3 {
            self.queue[at] = self.queue[at + 1];
        }
        value
    }

    /// After an item: the offset held back from the one before goes in, and this item's (if it was a match of this kind) is held back.
    fn settle(&mut self, used: Option<u64>) {
        if let Some(held) = self.pending.take() {
            self.queue = [held, self.queue[0], self.queue[1], self.queue[2]];
        }
        self.pending = used;
    }
}

/// A chunk of LZMS data that decodes to `size` bytes.
pub(super) fn decompress(packed: &[u8], size: usize) -> Result<Vec<u8>, String> {
    if !packed.len().is_multiple_of(2) || packed.len() < 4 {
        return Err(cut_short());
    }
    let offsets = &OFFSETS;
    let lengths = &LENGTHS;
    let slot_count = if size < 2 { 0 } else { offsets.base.partition_point(|base| u64::from(*base) < size as u64) };
    let mut range = Range::new(packed);
    let mut bits = Back::new(packed);
    let mut main = Context::new(16);
    let mut matches = Context::new(32);
    let mut lz = Context::new(64);
    let mut lz_repeat = [Context::new(64), Context::new(64)];
    let mut delta = Context::new(64);
    let mut delta_repeat = [Context::new(64), Context::new(64)];
    let mut literal_code = Adaptive::new(LITERAL_SYMBOLS, 1024)?;
    let mut lz_offset_code = Adaptive::new(slot_count.min(OFFSET_SLOTS), 1024)?;
    let mut length_code = Adaptive::new(LENGTH_SYMBOLS, 512)?;
    let mut delta_offset_code = Adaptive::new(slot_count.min(OFFSET_SLOTS), 1024)?;
    let mut power_code = Adaptive::new(POWER_SYMBOLS, 512)?;
    let mut lz_recent = Recent::new();
    let mut delta_recent = Recent::new();
    let mut out: Vec<u8> = Vec::with_capacity(size);
    let read_slot = |code: &mut Adaptive, bits: &mut Back| -> Result<u32, String> {
        let slot = code.decode(bits)?;
        Ok(offsets.base[slot] + bits.read(u32::from(offsets.extra[slot])))
    };
    while out.len() < size {
        if range.bit(&mut main) == 0 {
            out.push(literal_code.decode(&mut bits)? as u8);
            lz_recent.settle(None);
            delta_recent.settle(None);
        } else if range.bit(&mut matches) == 0 {
            let offset = if range.bit(&mut lz) == 0 {
                u64::from(read_slot(&mut lz_offset_code, &mut bits)?)
            } else if range.bit(&mut lz_repeat[0]) == 0 {
                lz_recent.take(0)
            } else if range.bit(&mut lz_repeat[1]) == 0 {
                lz_recent.take(1)
            } else {
                lz_recent.take(2)
            };
            let slot = length_code.decode(&mut bits)?;
            let length = lengths.base[slot] as usize + bits.read(u32::from(lengths.extra[slot])) as usize;
            lz_recent.settle(Some(offset));
            delta_recent.settle(None);
            if offset == 0 || offset as usize > out.len() || length > size - out.len() {
                return Err(cut_short());
            }
            for _ in 0..length {
                let byte = out[out.len() - offset as usize];
                out.push(byte);
            }
        } else {
            let (power, raw) = if range.bit(&mut delta) == 0 {
                let power = power_code.decode(&mut bits)? as u64;
                (power, u64::from(read_slot(&mut delta_offset_code, &mut bits)?))
            } else {
                let pair = if range.bit(&mut delta_repeat[0]) == 0 {
                    delta_recent.take(0)
                } else if range.bit(&mut delta_repeat[1]) == 0 {
                    delta_recent.take(1)
                } else {
                    delta_recent.take(2)
                };
                (pair >> 32, pair & 0xffff_ffff)
            };
            let slot = length_code.decode(&mut bits)?;
            let length = lengths.base[slot] as usize + bits.read(u32::from(lengths.extra[slot])) as usize;
            delta_recent.settle(Some(power << 32 | raw));
            lz_recent.settle(None);
            let (span, offset) = (1usize << power, (raw as usize) << power);
            if offset.checked_add(span).is_none_or(|reach| reach > out.len()) || length > size - out.len() {
                return Err(cut_short());
            }
            for _ in 0..length {
                let at = out.len();
                let byte = out[at - offset].wrapping_add(out[at - span]).wrapping_sub(out[at - offset - span]);
                out.push(byte);
            }
        }
    }
    undo_x86(&mut out);
    Ok(out)
}

/// Puts the targets of x86 calls and rip-relative instructions that the
/// compressor made absolute back to relative. Only places that look like
/// code are touched: where the same target was named twice within 64 KiB.
fn undo_x86(data: &mut [u8]) {
    const WINDOW: i32 = 65535;
    const TRANSLATE: i32 = 1023;
    let size = data.len();
    if size <= 17 {
        return;
    }
    let mut usages = vec![-WINDOW - 1; 65536];
    let mut last: i32 = -TRANSLATE - 1;
    let tail = size - 16;
    let mut at = 1usize;
    loop {
        while at < tail && !matches!(data[at], 0x48 | 0x4c | 0xe8 | 0xe9 | 0xf0 | 0xff) {
            at += 1;
        }
        if at >= tail {
            break;
        }
        let byte = data[at];
        let mut reach = TRANSLATE;
        let opcode = if byte >= 0xf0 {
            if byte & 0x0f != 0 {
                (data[at + 1] == 0x15).then_some(2)
            } else {
                (data[at + 1] == 0x83 && data[at + 2] == 0x05).then_some(3)
            }
        } else if byte <= 0x4c {
            let mode = data[at + 2];
            (mode & 7 == 5 && (data[at + 1] == 0x8d || (data[at + 1] == 0x8b && byte & 4 == 0 && mode & 0xf0 == 0))).then_some(3)
        } else if byte & 1 != 0 {
            // A jump is deliberately left alone.
            at += 4;
            None
        } else {
            reach >>= 1;
            Some(1)
        };
        let Some(opcode) = opcode else {
            at += 1;
            continue;
        };
        let place = at as i32;
        let target = at + opcode;
        if place - last <= reach {
            let value = u32::from_le_bytes([data[target], data[target + 1], data[target + 2], data[target + 3]]);
            data[target..target + 4].copy_from_slice(&value.wrapping_sub(place as u32).to_le_bytes());
        }
        let low = u16::from_le_bytes([data[target], data[target + 1]]);
        let key = usize::from((place as u16).wrapping_add(low));
        let end = place + opcode as i32 + 3;
        if end - usages[key] <= WINDOW {
            last = end;
        }
        usages[key] = end;
        at = target + 4;
    }
}

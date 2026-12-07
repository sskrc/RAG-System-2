//! The two Huffman-coded methods of StuffIt: method 3 (a static Huffman tree,
//! bits read from the top of each byte) and method 13 (LZ with a 64 KiB
//! window and three Huffman codes, bits read from the bottom of each byte).
//!
//! Both are written from the public descriptions of the formats (the method 13
//! stream layout in the module notes of KarpelesLab/compcol (MIT) and the tree
//! of method 3 as PSX-SPX and the Old File Viewer notes give it). The fixed
//! tables of method 13 are in `sit13_tables.rs`.
//!
//! A decoder produces exactly the number of bytes the member header declares
//! and never more, however the stream is crafted; a match that points before
//! the start of the output is an error.

use super::sit13_tables as tables;
use std::io::{self, BufReader, Read};

fn invalid(words: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, words.to_string())
}

/// A prefix code as a binary trie: a child is `NONE`, the index of a node, or
/// a symbol marked with `LEAF`.
struct Trie {
    nodes: Vec<[u32; 2]>,
}

const NONE: u32 = u32::MAX;
const LEAF: u32 = 0x8000_0000;

impl Trie {
    fn new() -> Self {
        Self { nodes: vec![[NONE, NONE]] }
    }

    /// Add `symbol` under the bits `code` (in the order they are read).
    fn insert(&mut self, code: impl Iterator<Item = u32>, symbol: u32) -> io::Result<()> {
        let mut node = 0usize;
        let mut last: Option<(usize, usize)> = None;
        for bit in code {
            let slot = bit as usize & 1;
            if let Some((parent, side)) = last {
                let next = self.nodes[parent][side];
                if next == NONE {
                    self.nodes.push([NONE, NONE]);
                    self.nodes[parent][side] = (self.nodes.len() - 1) as u32;
                } else if next & LEAF != 0 {
                    return Err(invalid("a prefix code of a StuffIt entry is not valid"));
                }
                node = self.nodes[parent][side] as usize;
            }
            last = Some((node, slot));
        }
        let Some((parent, side)) = last else { return Err(invalid("a prefix code of a StuffIt entry has an empty code")) };
        if self.nodes[parent][side] != NONE {
            return Err(invalid("a prefix code of a StuffIt entry is not valid"));
        }
        self.nodes[parent][side] = LEAF | symbol;
        Ok(())
    }

    /// The canonical code of per-symbol lengths (0 = unused): shorter codes first, equal lengths in symbol order.
    fn from_lengths(lengths: &[u8]) -> io::Result<Self> {
        let mut trie = Self::new();
        let mut count = [0u64; 33];
        for &length in lengths {
            if length > 32 {
                return Err(invalid("a prefix code of a StuffIt entry is too long"));
            }
            count[usize::from(length)] += 1;
        }
        count[0] = 0;
        let mut next = [0u64; 34];
        let mut code = 0u64;
        for length in 1..=32usize {
            code = (code + count[length - 1]) << 1;
            next[length] = code;
        }
        for (symbol, &length) in lengths.iter().enumerate() {
            if length == 0 {
                continue;
            }
            let length = u32::from(length);
            let value = next[length as usize];
            next[length as usize] += 1;
            if value >= 1u64 << length {
                return Err(invalid("a prefix code of a StuffIt entry is over-subscribed"));
            }
            trie.insert((0..length).rev().map(|shift| ((value >> shift) & 1) as u32), symbol as u32)?;
        }
        Ok(trie)
    }

    /// Codes given as values read from the lowest bit up.
    fn from_values(values: &[u32], lengths: &[u8]) -> io::Result<Self> {
        let mut trie = Self::new();
        for (symbol, (&value, &length)) in values.iter().zip(lengths).enumerate() {
            trie.insert((0..u32::from(length)).map(|shift| (value >> shift) & 1), symbol as u32)?;
        }
        Ok(trie)
    }

    /// Walk the trie with `bit` until a symbol.
    fn decode(&self, mut bit: impl FnMut() -> io::Result<u32>) -> io::Result<u32> {
        let mut node = 0usize;
        loop {
            let next = self.nodes[node][bit()? as usize & 1];
            if next == NONE {
                return Err(invalid("a StuffIt entry holds a code that is not in its table"));
            }
            if next & LEAF != 0 {
                return Ok(next & !LEAF);
            }
            node = next as usize;
        }
    }
}

/// Bits from the top of each byte.
struct MsbBits<R> {
    inner: BufReader<R>,
    byte: u8,
    left: u32,
}

impl<R: Read> MsbBits<R> {
    fn bit(&mut self) -> io::Result<u32> {
        if self.left == 0 {
            let mut one = [0u8; 1];
            self.inner.read_exact(&mut one)?;
            self.byte = one[0];
            self.left = 8;
        }
        self.left -= 1;
        Ok(u32::from(self.byte >> self.left) & 1)
    }

    fn bits(&mut self, count: u32) -> io::Result<u32> {
        let mut value = 0;
        for _ in 0..count {
            value = (value << 1) | self.bit()?;
        }
        Ok(value)
    }
}

/// Bits from the bottom of each byte.
struct LsbBits<R> {
    inner: BufReader<R>,
    acc: u64,
    count: u32,
}

impl<R: Read> LsbBits<R> {
    fn bits(&mut self, count: u32) -> io::Result<u32> {
        while self.count < count {
            let mut one = [0u8; 1];
            self.inner.read_exact(&mut one)?;
            self.acc |= u64::from(one[0]) << self.count;
            self.count += 8;
        }
        let value = (self.acc & ((1u64 << count) - 1)) as u32;
        self.acc >>= count;
        self.count -= count;
        Ok(value)
    }

    fn bit(&mut self) -> io::Result<u32> {
        self.bits(1)
    }
}

/// Method 3: the tree comes first, one bit a node (1 and eight bits for a leaf, 0 and the two children
/// for a branch), then one code a byte.
pub(super) struct SitHuffman<R> {
    bits: MsbBits<R>,
    tree: Option<(Trie, Option<u8>)>,
    left: u64,
}

/// A StuffIt tree has at most 256 leaves, so at most 511 nodes.
const TREE_NODES_MAX: usize = 511;

impl<R: Read> SitHuffman<R> {
    pub(super) fn new(inner: R, size: u64) -> Self {
        Self { bits: MsbBits { inner: BufReader::new(inner), byte: 0, left: 0 }, tree: None, left: size }
    }

    /// One subtree: the child reference to store in its parent.
    fn subtree(&mut self, nodes: &mut Vec<[u32; 2]>) -> io::Result<u32> {
        if self.bits.bit()? == 1 {
            return Ok(LEAF | self.bits.bits(8)?);
        }
        if nodes.len() >= TREE_NODES_MAX {
            return Err(invalid("the Huffman tree of a StuffIt entry is too large"));
        }
        let index = nodes.len();
        nodes.push([NONE, NONE]);
        for side in 0..2 {
            let child = self.subtree(nodes)?;
            nodes[index][side] = child;
        }
        Ok(index as u32)
    }

    fn read_tree(&mut self) -> io::Result<(Trie, Option<u8>)> {
        let mut nodes = Vec::new();
        let root = self.subtree(&mut nodes)?;
        // A tree of one leaf: every byte is that leaf, with no bits to read.
        if root & LEAF != 0 {
            return Ok((Trie::new(), Some((root & 0xff) as u8)));
        }
        Ok((Trie { nodes }, None))
    }
}

impl<R: Read> Read for SitHuffman<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let count = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        if count == 0 {
            return Ok(0);
        }
        if self.tree.is_none() {
            self.tree = Some(self.read_tree()?);
        }
        let Some((trie, only)) = self.tree.take() else { return Ok(0) };
        let mut result = Ok(count);
        for slot in &mut buf[..count] {
            if let Some(byte) = only {
                *slot = byte;
                continue;
            }
            let bits = &mut self.bits;
            match trie.decode(|| bits.bit()) {
                Ok(symbol) => *slot = symbol as u8,
                Err(error) => {
                    result = Err(error);
                    break;
                }
            }
        }
        self.tree = Some((trie, only));
        if result.is_ok() {
            self.left -= count as u64;
        }
        result
    }
}

const WINDOW: usize = 64 * 1024;
const END_SYMBOL: u32 = 0x140;

/// The codes of a method 13 stream.
struct Codes {
    /// After a literal (and at the start).
    first: Trie,
    /// After a match.
    second: Trie,
    offset: Trie,
}

/// Method 13.
pub(super) struct Sit13<R> {
    bits: LsbBits<R>,
    codes: Option<Codes>,
    window: Vec<u8>,
    position: usize,
    pending: usize,
    distance: usize,
    after_match: bool,
    ended: bool,
    left: u64,
}

impl<R: Read> Sit13<R> {
    pub(super) fn new(inner: R, size: u64) -> Self {
        Self {
            bits: LsbBits { inner: BufReader::new(inner), acc: 0, count: 0 },
            codes: None,
            window: vec![0; WINDOW],
            position: 0,
            pending: 0,
            distance: 0,
            after_match: false,
            ended: false,
            left: size,
        }
    }

    /// A list of `count` code lengths, written as moves from the last length by the fixed meta-code.
    fn lengths(&mut self, meta: &Trie, count: usize) -> io::Result<Vec<u8>> {
        let mut lengths = Vec::with_capacity(count);
        let mut length = 0i32;
        while lengths.len() < count {
            let bits = &mut self.bits;
            let code = meta.decode(|| bits.bit())?;
            let mut more = 0usize;
            match code {
                0..=30 => length = code as i32 + 1,
                31 => length = -1,
                32 => length += 1,
                33 => length -= 1,
                34 => more = self.bits.bit()? as usize,
                35 => more = self.bits.bits(3)? as usize + 2,
                _ => more = self.bits.bits(6)? as usize + 10,
            }
            if length > 32 {
                return Err(invalid("a code length of a StuffIt entry is out of range"));
            }
            let value = if length >= 1 { length as u8 } else { 0 };
            for _ in 0..=more {
                if lengths.len() == count {
                    break;
                }
                lengths.push(value);
            }
        }
        Ok(lengths)
    }

    fn start(&mut self) -> io::Result<Codes> {
        let control = self.bits.bits(8)? as u8;
        match control >> 4 {
            0 => {
                let meta = Trie::from_values(&tables::META_CODE_VALUES, &tables::META_CODE_LENGTHS)?;
                let first = self.lengths(&meta, tables::LITLEN_SYMBOLS)?;
                let second = if control & 0x08 != 0 { first.clone() } else { self.lengths(&meta, tables::LITLEN_SYMBOLS)? };
                let offset = self.lengths(&meta, usize::from(control & 7) + 10)?;
                Ok(Codes { first: Trie::from_lengths(&first)?, second: Trie::from_lengths(&second)?, offset: Trie::from_lengths(&offset)? })
            }
            set @ 1..=5 => {
                let set = usize::from(set) - 1;
                Ok(Codes {
                    first: Trie::from_lengths(tables::PREDEFINED_FIRST[set])?,
                    second: Trie::from_lengths(tables::PREDEFINED_SECOND[set])?,
                    offset: Trie::from_lengths(tables::PREDEFINED_OFFSET[set])?,
                })
            }
            _ => Err(invalid("a StuffIt entry starts with a method 13 header that is not known")),
        }
    }

    fn put(&mut self, byte: u8, buf: &mut [u8], at: usize) {
        self.window[self.position % WINDOW] = byte;
        self.position += 1;
        buf[at] = byte;
    }

    /// The next literal or match: a literal's byte, or the length of a match (its distance is set).
    fn token(&mut self, codes: &Codes) -> io::Result<Option<(Option<u8>, usize)>> {
        let trie = if self.after_match { &codes.second } else { &codes.first };
        let bits = &mut self.bits;
        let symbol = trie.decode(|| bits.bit())?;
        if symbol <= 0xff {
            self.after_match = false;
            return Ok(Some((Some(symbol as u8), 0)));
        }
        if symbol == END_SYMBOL {
            return Ok(None);
        }
        let length = match symbol {
            0x100..=0x13d => symbol as usize - 0x100 + 3,
            0x13e => self.bits.bits(10)? as usize + 65,
            _ => self.bits.bits(15)? as usize + 65,
        };
        let bits = &mut self.bits;
        let class = codes.offset.decode(|| bits.bit())?;
        self.distance = match class {
            0 => 1,
            1 => 2,
            _ => (1usize << (class - 1)) + self.bits.bits(class - 1)? as usize + 1,
        };
        if self.distance > self.position.min(WINDOW) {
            return Err(invalid("a StuffIt entry points before its start"));
        }
        self.after_match = true;
        Ok(Some((None, length)))
    }
}

impl<R: Read> Read for Sit13<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let limit = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        if limit == 0 || self.ended {
            return Ok(0);
        }
        if self.codes.is_none() {
            self.codes = Some(self.start()?);
        }
        let Some(codes) = self.codes.take() else { return Ok(0) };
        let mut filled = 0;
        let mut failure = None;
        while filled < limit {
            if self.pending > 0 {
                let byte = self.window[(self.position + WINDOW - self.distance) % WINDOW];
                self.put(byte, buf, filled);
                self.pending -= 1;
                filled += 1;
                continue;
            }
            match self.token(&codes) {
                Ok(Some((Some(byte), _))) => {
                    self.put(byte, buf, filled);
                    filled += 1;
                }
                Ok(Some((None, length))) => self.pending = length,
                Ok(None) => {
                    self.ended = true;
                    break;
                }
                Err(error) => {
                    failure = Some(error);
                    break;
                }
            }
        }
        self.codes = Some(codes);
        self.left -= filled as u64;
        match failure {
            Some(error) => Err(error),
            None => Ok(filled),
        }
    }
}

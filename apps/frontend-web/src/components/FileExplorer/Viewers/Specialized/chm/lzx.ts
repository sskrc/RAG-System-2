/**
 * LZX decompression as CHM uses it (the format of Microsoft's cabinet LZX, written from the public
 * description and cabextract's / libmspack's documented behaviour).
 *
 * The data is cut into frames of 32 KiB of output. Every `resetFrames` frames the decoder starts over (fresh
 * state, a bit stream that begins at the frame's own offset in the compressed data, which the CHM's reset table
 * gives), so any frame can be had by decoding from the reset frame at or before it.
 *
 * The bit stream is read as 16-bit little-endian words, most significant bit first. A match may run past the end
 * of a frame; the frame is closed at the first symbol boundary at or after it, and the stream is re-aligned to a
 * 16-bit word there.
 */

export const LZX_FRAME = 0x8000;

class LzxError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LzxError';
    }
}

const MIN_MATCH = 2;
const NUM_CHARS = 256;
const PRETREE_SYMBOLS = 20;
const ALIGNED_SYMBOLS = 8;
const LENGTH_SYMBOLS = 249;
const MAX_BITS = 16;

const BLOCK_VERBATIM = 1;
const BLOCK_ALIGNED = 2;
const BLOCK_UNCOMPRESSED = 3;

const EXTRA_BITS: number[] = [];
const POSITION_BASE: number[] = [];
{
    let j = 0;
    for (let i = 0; i <= 50; i += 2) {
        EXTRA_BITS[i] = EXTRA_BITS[i + 1] = j;
        if (i !== 0 && j < 17) j++;
    }
    let base = 0;
    for (let i = 0; i <= 50; i++) {
        POSITION_BASE[i] = base;
        base += 1 << EXTRA_BITS[i];
    }
}

/** 2^15 through 2^21 are the window sizes LZX has. */
const positionSlots = (windowBits: number): number => (windowBits === 21 ? 50 : windowBits === 20 ? 42 : windowBits << 1);

interface Huffman {
    /** Symbols in canonical order. */
    symbols: Uint16Array;
    count: Uint16Array;
}

/** A canonical Huffman code from code lengths (0 = unused, at most 16 bits); null when the lengths are not a usable code. */
function buildHuffman(lengths: Uint8Array, n: number): Huffman | null {
    const count = new Uint16Array(MAX_BITS + 1);
    for (let i = 0; i < n; i++) count[lengths[i]]++;
    count[0] = 0;
    let left = 1;
    for (let len = 1; len <= MAX_BITS; len++) {
        left = (left << 1) - count[len];
        if (left < 0) return null;
    }
    const offsets = new Uint16Array(MAX_BITS + 2);
    for (let len = 1; len <= MAX_BITS; len++) offsets[len + 1] = offsets[len] + count[len];
    const symbols = new Uint16Array(n);
    for (let i = 0; i < n; i++) if (lengths[i] !== 0) symbols[offsets[lengths[i]]++] = i;
    return { symbols, count };
}

class Bits {
    private buffer = 0;
    bitCount = 0;
    constructor(readonly data: Uint8Array, public pos: number) {}

    /** At least 16 bits in the buffer (zeros past the end: a stream cut short fails on its own checks). */
    ensure16(): void {
        if (this.bitCount < 16) {
            const lo = this.pos < this.data.length ? this.data[this.pos] : 0;
            const hi = this.pos + 1 < this.data.length ? this.data[this.pos + 1] : 0;
            this.pos += 2;
            this.buffer = ((this.buffer << 16) | (hi << 8) | lo) >>> 0;
            this.bitCount += 16;
        }
    }

    peek(n: number): number {
        this.ensure16();
        return (this.buffer >>> (this.bitCount - n)) & ((1 << n) - 1);
    }

    read(n: number): number {
        if (n === 0) return 0;
        if (n > 16) {
            const high = this.read(n - 16);
            return high * 65536 + this.read(16);
        }
        const v = this.peek(n);
        this.bitCount -= n;
        return v;
    }

    decode(h: Huffman): number {
        const bits = this.peek(MAX_BITS);
        let code = 0;
        let first = 0;
        let index = 0;
        for (let len = 1; len <= MAX_BITS; len++) {
            code |= (bits >>> (MAX_BITS - len)) & 1;
            const count = h.count[len];
            if (code - count < first) {
                this.bitCount -= len;
                return h.symbols[index + (code - first)];
            }
            index += count;
            first += count;
            first <<= 1;
            code <<= 1;
        }
        throw new LzxError('bad Huffman code');
    }

    /** Drops the bits of the 16-bit word being read (frame ends). */
    alignWord(): void {
        this.bitCount -= this.bitCount % 16;
    }

    /** Before an uncompressed block: to the next 16-bit boundary, 1 to 16 bits away (cabextract's rule). */
    alignForRaw(): void {
        this.ensure16();
        if (this.bitCount > 16) this.pos -= 2;
        this.bitCount = 0;
        this.buffer = 0;
    }

    jump(pos: number): void {
        this.pos = pos;
        this.bitCount = 0;
        this.buffer = 0;
    }
}

export interface LzxParams {
    windowBits: number;
    /** Frames between resets (the reset interval in 32 KiB units). */
    resetFrames: number;
    /** Compressed offset of each frame, and one more for the end (the reset table). */
    frameOffsets: ArrayLike<number>;
}

/**
 * Decodes frames `from` to `to` (inclusive; `from` is a reset frame) of the stream in `data`.
 * Returns their output, 32 KiB per frame (the last frame of the stream may fall short; the caller trims).
 */
export function lzxFrames(data: Uint8Array, params: LzxParams, from: number, to: number): Uint8Array {
    const { windowBits, resetFrames, frameOffsets } = params;
    if (windowBits < 15 || windowBits > 21) throw new LzxError('bad window size');
    const mainSymbols = NUM_CHARS + (positionSlots(windowBits) << 3);
    const out = new Uint8Array((to - from + 1) * LZX_FRAME);
    const mainLens = new Uint8Array(mainSymbols);
    const lengthLens = new Uint8Array(LENGTH_SYMBOLS);
    const bits = new Bits(data, frameOffsets[from]);

    let r0 = 1;
    let r1 = 1;
    let r2 = 1;
    let headerRead = false;
    let intelSize = 0;
    let blockType = 0;
    let blockRemaining = 0;
    let rawPad = false;
    let mainTree: Huffman | null = null;
    let lengthTree: Huffman | null = null;
    let alignedTree: Huffman | null = null;
    let pos = 0;
    let frame = from;

    const reset = () => {
        r0 = r1 = r2 = 1;
        headerRead = false;
        blockType = 0;
        blockRemaining = 0;
        rawPad = false;
        mainLens.fill(0);
        lengthLens.fill(0);
    };
    reset();

    const readLens = (lens: Uint8Array, first: number, last: number) => {
        const pretreeLens = new Uint8Array(PRETREE_SYMBOLS);
        for (let i = 0; i < PRETREE_SYMBOLS; i++) pretreeLens[i] = bits.read(4);
        const pretree = buildHuffman(pretreeLens, PRETREE_SYMBOLS);
        if (!pretree) throw new LzxError('bad pretree');
        for (let i = first; i < last;) {
            let z = bits.decode(pretree);
            if (z === 17) {
                let run = bits.read(4) + 4;
                while (run-- > 0 && i < last) lens[i++] = 0;
            } else if (z === 18) {
                let run = bits.read(5) + 20;
                while (run-- > 0 && i < last) lens[i++] = 0;
            } else if (z === 19) {
                let run = bits.read(1) + 4;
                z = bits.decode(pretree);
                z = lens[i] - z;
                if (z < 0) z += 17;
                while (run-- > 0 && i < last) lens[i++] = z;
            } else {
                z = lens[i] - z;
                if (z < 0) z += 17;
                lens[i++] = z;
            }
        }
    };

    const total = out.length;
    const e8: Array<{ start: number; absFrame: number; size: number }> = [];
    let boundary = LZX_FRAME;
    while (frame <= to) {
        if (blockRemaining === 0) {
            if (blockType === BLOCK_UNCOMPRESSED && rawPad) { bits.pos++; rawPad = false; }
            if (!headerRead) {
                if (bits.read(1)) intelSize = bits.read(16) * 65536 + bits.read(16);
                else intelSize = 0;
                headerRead = true;
            }
            blockType = bits.read(3);
            const hi = bits.read(16);
            const lo = bits.read(8);
            blockRemaining = hi * 256 + lo;
            if (blockType === BLOCK_ALIGNED) {
                const lens = new Uint8Array(ALIGNED_SYMBOLS);
                for (let i = 0; i < ALIGNED_SYMBOLS; i++) lens[i] = bits.read(3);
                alignedTree = buildHuffman(lens, ALIGNED_SYMBOLS);
                if (!alignedTree) throw new LzxError('bad aligned tree');
            }
            if (blockType === BLOCK_ALIGNED || blockType === BLOCK_VERBATIM) {
                readLens(mainLens, 0, NUM_CHARS);
                readLens(mainLens, NUM_CHARS, mainSymbols);
                mainTree = buildHuffman(mainLens, mainSymbols);
                readLens(lengthLens, 0, LENGTH_SYMBOLS);
                lengthTree = buildHuffman(lengthLens, LENGTH_SYMBOLS);
                if (!mainTree) throw new LzxError('bad main tree');
            } else if (blockType === BLOCK_UNCOMPRESSED) {
                bits.alignForRaw();
                const d = bits.data;
                const p = bits.pos;
                if (p + 12 > d.length) throw new LzxError('cut short');
                const word = (k: number) => (d[p + k] | (d[p + k + 1] << 8) | (d[p + k + 2] << 16) | (d[p + k + 3] << 24)) >>> 0;
                r0 = word(0); r1 = word(4); r2 = word(8);
                bits.pos = p + 12;
                rawPad = (blockRemaining & 1) === 1;
            } else {
                throw new LzxError('bad block type');
            }
        }

        const runEnd = Math.min(pos + blockRemaining, boundary);
        if (blockType === BLOCK_UNCOMPRESSED) {
            const n = runEnd - pos;
            if (bits.pos + n > bits.data.length) throw new LzxError('cut short');
            out.set(bits.data.subarray(bits.pos, bits.pos + n), pos);
            bits.pos += n;
            pos += n;
            blockRemaining -= n;
        } else {
            const start = pos;
            while (pos < runEnd) {
                const sym = bits.decode(mainTree as Huffman);
                if (sym < NUM_CHARS) { out[pos++] = sym; continue; }
                const m = sym - NUM_CHARS;
                let length = m & 7;
                if (length === 7) length += bits.decode(lengthTree as Huffman);
                length += MIN_MATCH;
                const slot = m >> 3;
                let offset: number;
                if (slot > 2) {
                    if (slot !== 3) {
                        const extra = EXTRA_BITS[slot];
                        let footer: number;
                        if (blockType === BLOCK_ALIGNED && extra >= 3) {
                            footer = extra > 3 ? bits.read(extra - 3) * 8 : 0;
                            footer += bits.decode(alignedTree as Huffman);
                        } else footer = bits.read(extra);
                        offset = POSITION_BASE[slot] - 2 + footer;
                    } else offset = 1;
                    r2 = r1; r1 = r0; r0 = offset;
                } else if (slot === 0) offset = r0;
                else if (slot === 1) { offset = r1; r1 = r0; r0 = offset; }
                else { offset = r2; r2 = r0; r0 = offset; }
                if (offset > pos || offset <= 0 || pos + length > total) throw new LzxError('bad match');
                for (let k = 0; k < length; k++, pos++) out[pos] = out[pos - offset];
            }
            blockRemaining -= pos - start;
            if (blockRemaining < 0) throw new LzxError('block overrun');
        }

        if (pos >= boundary) {
            // E8 translation is applied to a copy at the end: later matches read the window as it was decoded
            if (intelSize !== 0) e8.push({ start: boundary - LZX_FRAME, absFrame: from + boundary / LZX_FRAME - 1, size: intelSize });
            boundary += LZX_FRAME;
            frame++;
            if (blockType !== BLOCK_UNCOMPRESSED) bits.alignWord();
            if (frame <= to && frame % resetFrames === 0) {
                reset();
                bits.jump(frameOffsets[frame]);
            }
        }
    }
    return e8.length ? translateE8(out, e8) : out;
}

/** Intel E8 call translation (the stream says whether it is on, and the file size it is relative to), on a copy of the output. */
function translateE8(window: Uint8Array, frames: Array<{ start: number; absFrame: number; size: number }>): Uint8Array {
    const out = window.slice();
    const view = new DataView(out.buffer);
    for (const { start, absFrame, size } of frames) {
        if (absFrame >= 32768) continue;
        const end = Math.min(out.length, start + LZX_FRAME);
        if (end - start <= 10) continue;
        let curpos = absFrame * LZX_FRAME;
        const limit = end - 10;
        let i = start;
        while (i < limit) {
            if (out[i++] !== 0xe8) { curpos++; continue; }
            const abs = view.getInt32(i, true);
            if (abs >= -curpos && abs < size) view.setInt32(i, abs >= 0 ? abs - curpos : abs + size, true);
            i += 4;
            curpos += 5;
        }
    }
    return out;
}

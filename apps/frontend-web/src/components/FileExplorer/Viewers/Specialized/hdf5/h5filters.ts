/**
 * The HDF5 filters h5wasm cannot run (LZF, Blosc, LZ4, Zstandard, bzip2, Bitshuffle, VBZ), run here.
 *
 * h5wasm loads filter plugins as WebAssembly side modules, and none ship with the package. So the chunks
 * are decoded before the file reaches the library: this module walks the file's object headers, and for
 * every chunked dataset whose pipeline has a filter outside HDF5's own set it
 *   1. reads each chunk out of its B-tree (layout version 3) or the layout message (version 4, one chunk),
 *   2. runs the pipeline backwards on it,
 *   3. appends the plain chunk at the end of the file and points the B-tree entry at it (stored size,
 *      filter mask 0),
 *   4. turns the dataset's filter pipeline message into a NIL message.
 * The library then reads an ordinary file. Checksummed structures it touches (a version 2 object header
 * chunk, a version 2 or 3 superblock) get their Jenkins lookup3 checksum recomputed.
 *
 * What it does not do: groups kept in dense storage (a fractal heap), and chunk indexes other than the
 * version 1 B-tree and the single chunk (fixed array, extensible array, version 2 B-tree). Those datasets
 * keep their filter and `describeDataset` reports it, as before.
 *
 * The formats are written from their public descriptions: the HDF5 file format specification, liblzf's
 * description, the Blosc 1 chunk format, the bitshuffle layout, ONT's VBZ (zstd over a delta-zigzag
 * stream-vbyte stream of 16-bit integers).
 */
import { unzlibSync } from 'fflate';
import { decompress as zstd } from 'fzstd';
import { bunzip2 } from '../dataModel/bzip2';
import { lz4Block } from '../gameData/codec';

/** All the plain chunks appended to one file stay under this. */
const MAX_EXPANDED = 256 * 1024 * 1024;
const MAX_OBJECTS = 200_000;
/** Filters HDF5 itself carries: deflate, shuffle, fletcher32, szip, nbit, scaleoffset. */
const BUILT_IN = new Set([1, 2, 3, 4, 5, 6]);

class FilterError extends Error {}
const fail = (msg: string): never => {
    throw new FilterError(msg);
};

export interface FilterPatch {
    bytes: Uint8Array;
    /** Filters that were decoded, by name. */
    decoded: string[];
    /** Datasets left as they were, with the reason. */
    skipped: string[];
}

// ---------------------------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------------------------

/** liblzf: a control byte below 32 starts a literal run, above it a back reference. */
function lzf(src: Uint8Array, outLen: number): Uint8Array {
    const out = new Uint8Array(outLen);
    let ip = 0;
    let op = 0;
    while (ip < src.length) {
        const ctrl = src[ip++];
        if (ctrl < 32) {
            const n = ctrl + 1;
            if (ip + n > src.length || op + n > outLen) fail('corrupt LZF chunk');
            out.set(src.subarray(ip, ip + n), op);
            ip += n;
            op += n;
        } else {
            let len = ctrl >> 5;
            if (len === 7) len += src[ip++];
            const ref = op - ((ctrl & 31) << 8) - 1 - src[ip++];
            len += 2;
            if (ref < 0 || op + len > outLen) fail('corrupt LZF chunk');
            for (let i = 0; i < len; i++) out[op++] = out[ref + i];
        }
    }
    if (op !== outLen) fail('short LZF chunk');
    return out;
}

/** BloscLZ (FastLZ's descendant), the compressor Blosc uses unless told otherwise. */
function blosclz(src: Uint8Array, outLen: number): Uint8Array {
    const out = new Uint8Array(outLen);
    let ip = 0;
    let op = 0;
    if (src.length === 0) return out;
    let ctrl = src[ip++] & 31;
    for (;;) {
        if (ctrl >= 32) {
            let len = (ctrl >> 5) - 1;
            let ofs = (ctrl & 31) << 8;
            if (len === 6) {
                let code: number;
                do { code = src[ip++]; len += code; } while (code === 255 && ip < src.length);
            }
            const code = src[ip++];
            let ref = op - ofs - code - 1;
            if (code === 255 && ofs === 31 << 8) {
                ofs = (src[ip] << 8) | src[ip + 1];
                ip += 2;
                ref = op - ofs - 8191 - 1;
            }
            len += 3;
            if (ref < 0 || op + len > outLen) fail('corrupt BloscLZ block');
            for (let i = 0; i < len; i++) out[op++] = out[ref++];
        } else {
            const n = ctrl + 1;
            if (ip + n > src.length || op + n > outLen) fail('corrupt BloscLZ block');
            out.set(src.subarray(ip, ip + n), op);
            ip += n;
            op += n;
        }
        if (ip >= src.length) break;
        ctrl = src[ip++];
    }
    if (op !== outLen) fail('short BloscLZ block');
    return out;
}

function byteUnshuffle(src: Uint8Array, typesize: number): Uint8Array {
    if (typesize <= 1) return src;
    const n = Math.floor(src.length / typesize);
    const out = new Uint8Array(src.length);
    for (let j = 0; j < typesize; j++) {
        const row = j * n;
        for (let i = 0; i < n; i++) out[i * typesize + j] = src[row + i];
    }
    out.set(src.subarray(n * typesize), n * typesize);
    return out;
}

/**
 * Bitshuffle's inverse for a multiple of 8 elements. The input is `es * 8` planes of `n` bits each (plane
 * `k * 8 + j` holds bit `j` of byte `k` of every element, element 0 in the lowest bit of the first byte).
 */
function bitUnshuffle(src: Uint8Array, n: number, es: number): Uint8Array {
    const out = new Uint8Array(n * es);
    const row = n >> 3;
    for (let p = 0; p < es * 8; p++) {
        const k = p >> 3;
        const j = p & 7;
        const base = p * row;
        for (let g = 0; g < row; g++) {
            const byte = src[base + g];
            if (byte === 0) continue;
            for (let i = 0; i < 8; i++) if ((byte >> i) & 1) out[(g * 8 + i) * es + k] |= 1 << j;
        }
    }
    return out;
}

const u32le = (b: Uint8Array, p: number) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
const u32be = (b: Uint8Array, p: number) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;

/** A Blosc 1 chunk: a 16-byte header, a table of block offsets, then the blocks. */
function blosc(src: Uint8Array): Uint8Array {
    if (src.length < 16) fail('short Blosc chunk');
    const version = src[0];
    if (version !== 2) fail(`Blosc format ${version} (Blosc 1 only)`);
    const flags = src[2];
    const typesize = Math.max(1, src[3]);
    const nbytes = u32le(src, 4);
    const blocksize = u32le(src, 8);
    if (nbytes > MAX_EXPANDED) fail('Blosc chunk too large');
    if (flags & 0x2) return src.slice(16, 16 + nbytes);
    if (blocksize === 0) fail('corrupt Blosc header');
    const codec = flags >> 5;
    const doShuffle = (flags & 1) !== 0;
    const doBit = (flags & 4) !== 0;
    const dontSplit = (flags & 0x10) !== 0;
    if ((flags & 8) !== 0) fail('Blosc delta filter');
    if (codec === 2) fail('Blosc with Snappy');
    if (codec > 4) fail(`Blosc codec ${codec}`);
    const nblocks = Math.ceil(nbytes / blocksize);
    const out = new Uint8Array(nbytes);
    for (let b = 0; b < nblocks; b++) {
        const bsize = b === nblocks - 1 && nbytes % blocksize ? nbytes % blocksize : blocksize;
        const leftover = bsize !== blocksize;
        let ip = u32le(src, 16 + b * 4);
        const nsplits = !dontSplit && typesize <= 16 && bsize / typesize >= 128 && !leftover ? typesize : 1;
        const neblock = Math.floor(bsize / nsplits);
        let block: Uint8Array = new Uint8Array(bsize);
        for (let s = 0; s < nsplits; s++) {
            if (ip + 4 > src.length) fail('corrupt Blosc block');
            const cbytes = u32le(src, ip);
            ip += 4;
            if (ip + cbytes > src.length) fail('corrupt Blosc block');
            const part = src.subarray(ip, ip + cbytes);
            ip += cbytes;
            let plain: Uint8Array;
            if (cbytes === neblock) plain = part;
            else if (codec === 0) plain = blosclz(part, neblock);
            else if (codec === 1) plain = lz4Block(part, neblock);
            else if (codec === 3) plain = unzlibSync(part);
            else plain = zstd(part);
            if (plain.length < neblock) fail('short Blosc stream');
            block.set(plain.subarray(0, neblock), s * neblock);
        }
        if (doShuffle && typesize > 1) block = byteUnshuffle(block, typesize);
        else if (doBit && bsize / typesize >= 1 && (bsize / typesize) % 8 === 0) block = bitUnshuffle(block, bsize / typesize, typesize);
        out.set(block, b * blocksize);
    }
    return out;
}

/** The HDF5 LZ4 filter: 8-byte original size, 4-byte block size (big endian), then size-prefixed blocks. */
function hdfLz4(src: Uint8Array): Uint8Array {
    if (src.length < 12) fail('short LZ4 chunk');
    const total = u32be(src, 4);
    const blockSize = u32be(src, 8);
    if (total > MAX_EXPANDED || blockSize === 0) fail('corrupt LZ4 header');
    const out = new Uint8Array(total);
    let ip = 12;
    let op = 0;
    while (op < total) {
        const want = Math.min(blockSize, total - op);
        const csize = u32be(src, ip);
        ip += 4;
        if (ip + csize > src.length) fail('corrupt LZ4 chunk');
        const part = src.subarray(ip, ip + csize);
        ip += csize;
        out.set(csize === want ? part : lz4Block(part, want), op);
        op += want;
    }
    return out;
}

/** The Bitshuffle filter: 8-byte size and 4-byte block size (big endian), blocks (optionally LZ4) of bit-shuffled elements. */
function bshuf(src: Uint8Array, es: number, lz4: boolean): Uint8Array {
    if (src.length < 12) fail('short Bitshuffle chunk');
    const total = u32be(src, 4);
    if (total > MAX_EXPANDED) fail('Bitshuffle chunk too large');
    const nElems = Math.floor(total / es);
    let blockElems = u32be(src, 8);
    if (blockElems === 0) blockElems = Math.max(8, Math.floor(8192 / es / 8) * 8);
    const out = new Uint8Array(total);
    let ip = 12;
    let done = 0;
    while (done < nElems) {
        let n = Math.min(blockElems, nElems - done);
        n = Math.floor(n / 8) * 8;
        if (n === 0) break;
        const bytes = n * es;
        let packed: Uint8Array;
        if (lz4) {
            const csize = u32be(src, ip);
            ip += 4;
            if (ip + csize > src.length) fail('corrupt Bitshuffle chunk');
            packed = lz4Block(src.subarray(ip, ip + csize), bytes);
            ip += csize;
        } else {
            packed = src.subarray(ip, ip + bytes);
            ip += bytes;
        }
        out.set(bitUnshuffle(packed, n, es), done * es);
        done += n;
    }
    const rest = total - done * es;
    out.set(src.subarray(ip, ip + rest), done * es);
    return out;
}

/**
 * ONT's VBZ for integers: zstd over a stream-vbyte stream of zigzagged deltas. 16-bit values use one key bit
 * each (0: one byte, 1: two bytes); 32-bit values use two key bits (length - 1). The key bytes come first.
 */
function vbz(src: Uint8Array, integerSize: number, outBytes: number): Uint8Array {
    const sv = zstd(src);
    const out = new Uint8Array(outBytes);
    const dv = new DataView(out.buffer);
    if (integerSize === 2) {
        const count = outBytes >> 1;
        let dp = (count + 7) >> 3;
        let prev = 0;
        for (let i = 0; i < count; i++) {
            const two = (sv[i >> 3] >> (i & 7)) & 1;
            let z = sv[dp++];
            if (two) z |= sv[dp++] << 8;
            prev = (prev + ((z >>> 1) ^ -(z & 1))) << 16 >> 16;
            dv.setInt16(i * 2, prev, true);
        }
        if (dp > sv.length) fail('short VBZ stream');
    } else if (integerSize === 4) {
        const count = outBytes >> 2;
        let dp = (count + 3) >> 2;
        let prev = 0;
        for (let i = 0; i < count; i++) {
            const len = ((sv[i >> 2] >> ((i & 3) * 2)) & 3) + 1;
            let z = 0;
            for (let k = 0; k < len; k++) z |= sv[dp++] << (8 * k);
            z >>>= 0;
            prev = (prev + ((z >>> 1) ^ -(z & 1))) | 0;
            dv.setInt32(i * 4, prev, true);
        }
        if (dp > sv.length) fail('short VBZ stream');
    } else fail(`VBZ with ${integerSize}-byte integers`);
    return out;
}

interface FilterSpec {
    id: number;
    name: string;
    cd: number[];
}

const FILTER_NAMES: Record<number, string> = { 307: 'bzip2', 32000: 'lzf', 32001: 'blosc', 32004: 'lz4', 32008: 'bitshuffle', 32015: 'zstd', 32020: 'vbz' };
const filterLabel = (f: FilterSpec) => FILTER_NAMES[f.id] ?? (f.name || `#${f.id}`);

/** Runs a dataset's pipeline backwards on one stored chunk. */
function decodeChunk(stored: Uint8Array, filters: FilterSpec[], mask: number, chunkBytes: number, elemSize: number): Uint8Array {
    let buf = stored;
    for (let i = filters.length - 1; i >= 0; i--) {
        if (mask & (1 << i)) continue;
        const f = filters[i];
        switch (f.id) {
            case 1: buf = unzlibSync(buf); break;
            case 2: buf = byteUnshuffle(buf, f.cd[0] || elemSize); break;
            case 3: buf = buf.subarray(0, buf.length - 4); break;
            case 307: buf = bunzip2(buf, chunkBytes + 1024); break;
            case 32000: buf = lzf(buf, chunkBytes); break;
            case 32001: buf = blosc(buf); break;
            case 32004: buf = hdfLz4(buf); break;
            case 32008: buf = bshuf(buf, f.cd[2] || elemSize, f.cd[4] === 2); break;
            case 32015: buf = zstd(buf); break;
            case 32020: buf = vbz(buf, f.cd[1] || elemSize, chunkBytes); break;
            default: fail(`filter ${f.name || f.id} (${f.id}) has no decoder`);
        }
    }
    if (buf.length !== chunkBytes) fail(`a chunk decoded to ${buf.length} bytes, not ${chunkBytes}`);
    return buf;
}

// ---------------------------------------------------------------------------------------------
// The file structure
// ---------------------------------------------------------------------------------------------

/** Bob Jenkins' lookup3 (hashlittle with initval 0), HDF5's metadata checksum. */
function lookup3(k: Uint8Array, start: number, length: number): number {
    const rot = (x: number, r: number) => ((x << r) | (x >>> (32 - r))) >>> 0;
    let a = (0xdeadbeef + length) >>> 0;
    let b = a;
    let c = a;
    let p = start;
    let len = length;
    while (len > 12) {
        a = (a + u32le(k, p)) >>> 0;
        b = (b + u32le(k, p + 4)) >>> 0;
        c = (c + u32le(k, p + 8)) >>> 0;
        a = (a - c) >>> 0; a ^= rot(c, 4); c = (c + b) >>> 0;
        b = (b - a) >>> 0; b ^= rot(a, 6); a = (a + c) >>> 0;
        c = (c - b) >>> 0; c ^= rot(b, 8); b = (b + a) >>> 0;
        a = (a - c) >>> 0; a ^= rot(c, 16); c = (c + b) >>> 0;
        b = (b - a) >>> 0; b ^= rot(a, 19); a = (a + c) >>> 0;
        c = (c - b) >>> 0; c ^= rot(b, 4); b = (b + a) >>> 0;
        a >>>= 0; b >>>= 0; c >>>= 0;
        p += 12;
        len -= 12;
    }
    if (len === 0) return c;
    for (let i = len - 1; i >= 0; i--) {
        const v = k[p + i];
        if (i >= 8) c = (c + (v << (8 * (i - 8)))) >>> 0;
        else if (i >= 4) b = (b + (v << (8 * (i - 4)))) >>> 0;
        else a = (a + (v << (8 * i))) >>> 0;
    }
    c ^= b; c = (c - rot(b, 14)) >>> 0;
    a ^= c; a = (a - rot(c, 11)) >>> 0;
    b ^= a; b = (b - rot(a, 25)) >>> 0;
    c ^= b; c = (c - rot(b, 16)) >>> 0;
    a ^= c; a = (a - rot(c, 4)) >>> 0;
    b ^= a; b = (b - rot(a, 14)) >>> 0;
    c ^= b; c = (c - rot(b, 24)) >>> 0;
    return c >>> 0;
}

interface Ctx {
    b: Uint8Array;
    /** File position of the superblock's base address (the user block's end). */
    base: number;
    so: number;
    sl: number;
}

/** A little-endian unsigned integer of `n` bytes (up to 8, exact below 2^53). */
const uint = (b: Uint8Array, pos: number, n: number): number => {
    let v = 0;
    for (let i = n - 1; i >= 0; i--) v = v * 256 + b[pos + i];
    return v;
};
const isUndefinedAddr = (b: Uint8Array, pos: number, n: number) => {
    for (let i = 0; i < n; i++) if (b[pos + i] !== 0xff) return false;
    return true;
};

interface Superblock extends Ctx {
    version: number;
    /** Where the end-of-file address sits, and (versions 2 and 3) the checksum and what it covers. */
    eofPos: number;
    sumPos: number;
    sumStart: number;
    rootHeader: number;
}

const SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

function readSuperblock(b: Uint8Array): Superblock {
    let at = 0;
    const has = (p: number) => p + 8 <= b.length && SIGNATURE.every((x, i) => b[p + i] === x);
    while (!has(at)) {
        at = at === 0 ? 512 : at * 2;
        if (at + 8 > b.length) fail('no HDF5 signature');
    }
    const version = b[at + 8];
    if (version <= 1) {
        const so = b[at + 13];
        const sl = b[at + 14];
        const p = at + (version === 0 ? 24 : 28);
        const base = at + uint(b, p, so);
        const root = uint(b, p + 4 * so + so, so);
        return { b, base, so, sl, version, eofPos: p + 2 * so, sumPos: -1, sumStart: -1, rootHeader: root };
    }
    if (version === 2 || version === 3) {
        const so = b[at + 9];
        const sl = b[at + 10];
        const p = at + 12;
        return { b, base: at + uint(b, p, so), so, sl, version, eofPos: p + 2 * so, sumPos: p + 4 * so, sumStart: at, rootHeader: uint(b, p + 3 * so, so) };
    }
    return fail(`superblock version ${version}`);
}

interface Chunk0 {
    /** First byte covered by the checksum, and where the 4 checksum bytes sit (version 2 headers only). */
    start: number;
    sumPos: number;
}

interface Msg {
    type: number;
    /** Where the message's type field is, how wide it is, and where its data begins. */
    typePos: number;
    typeWidth: number;
    pos: number;
    size: number;
    chunk: Chunk0 | null;
}

function readObjectHeader(c: Ctx, addr: number): Msg[] {
    const { b } = c;
    const p0 = c.base + addr;
    const msgs: Msg[] = [];
    if (p0 + 16 > b.length) fail('object header out of range');
    if (b[p0] === 0x4f && b[p0 + 1] === 0x48 && b[p0 + 2] === 0x44 && b[p0 + 3] === 0x52) {
        const flags = b[p0 + 5];
        let p = p0 + 6;
        if (flags & 0x20) p += 16;
        if (flags & 0x10) p += 4;
        const sizeWidth = 1 << (flags & 3);
        const size0 = uint(b, p, sizeWidth);
        p += sizeWidth;
        const blocks: Array<{ start: number; msgs: number; end: number }> = [{ start: p0, msgs: p, end: p + size0 }];
        const order = (flags & 4) !== 0;
        for (let bi = 0; bi < blocks.length && bi < 64; bi++) {
            const blk = blocks[bi];
            const chunk: Chunk0 = { start: blk.start, sumPos: blk.end };
            let q = blk.msgs;
            while (q + 4 + (order ? 2 : 0) <= blk.end) {
                const type = b[q];
                const size = b[q + 1] | (b[q + 2] << 8);
                const dataPos = q + 4 + (order ? 2 : 0);
                if (dataPos + size > blk.end) break;
                msgs.push({ type, typePos: q, typeWidth: 1, pos: dataPos, size, chunk });
                if (type === 0x10) {
                    const off = c.base + uint(b, dataPos, c.so);
                    const len = uint(b, dataPos + c.so, c.sl);
                    if (off + len <= b.length && len > 8) blocks.push({ start: off, msgs: off + 4, end: off + len - 4 });
                }
                q = dataPos + size;
            }
        }
        return msgs;
    }
    if (b[p0] !== 1) fail('unknown object header');
    const nmsgs = b[p0 + 2] | (b[p0 + 3] << 8);
    const hsize = u32le(b, p0 + 8);
    const blocks: Array<{ start: number; end: number }> = [{ start: p0 + 16, end: p0 + 16 + hsize }];
    let count = 0;
    for (let bi = 0; bi < blocks.length && bi < 64; bi++) {
        let q = blocks[bi].start;
        while (q + 8 <= blocks[bi].end && count < nmsgs) {
            const type = b[q] | (b[q + 1] << 8);
            const size = b[q + 2] | (b[q + 3] << 8);
            if (q + 8 + size > blocks[bi].end) break;
            msgs.push({ type, typePos: q, typeWidth: 2, pos: q + 8, size, chunk: null });
            count++;
            if (type === 0x10) {
                const off = c.base + uint(b, q + 8, c.so);
                const len = uint(b, q + 8 + c.so, c.sl);
                if (off + len <= b.length) blocks.push({ start: off, end: off + len });
            }
            q += 8 + size;
        }
    }
    return msgs;
}

/** The object headers reachable by hard links, with the messages of each. */
function walk(sb: Superblock): { headers: Msg[][]; dense: boolean } {
    const { b, so, sl } = sb;
    const seen = new Set<number>();
    const headers: Msg[][] = [];
    let dense = false;
    const queue = [sb.rootHeader];
    const heaps = new Set<number>();
    const visitTree = (addr: number, depth: number) => {
        const p = sb.base + addr;
        if (depth > 16 || p + 8 > b.length || b[p] !== 0x54 || b[p + 1] !== 0x52) return;
        const level = b[p + 5];
        const used = b[p + 6] | (b[p + 7] << 8);
        let q = p + 8 + 2 * so + sl;
        for (let i = 0; i < used; i++) {
            const child = uint(b, q, so);
            q += so + sl;
            if (level > 0) visitTree(child, depth + 1);
            else {
                const s = sb.base + child;
                if (s + 8 > b.length || b[s] !== 0x53 || b[s + 1] !== 0x4e) continue;
                const n = b[s + 6] | (b[s + 7] << 8);
                for (let e = 0; e < n; e++) queue.push(uint(b, s + 8 + e * (2 * so + 24) + so, so));
            }
        }
    };
    while (queue.length) {
        const addr = queue.pop() as number;
        if (seen.has(addr)) continue;
        seen.add(addr);
        if (seen.size > MAX_OBJECTS) fail('too many objects');
        let msgs: Msg[];
        try {
            msgs = readObjectHeader(sb, addr);
        } catch (e) {
            if (e instanceof FilterError) continue;
            throw e;
        }
        headers.push(msgs);
        for (const m of msgs) {
            if (m.type === 0x11) {
                const key = uint(b, m.pos, so);
                if (!heaps.has(key)) { heaps.add(key); visitTree(key, 0); }
            } else if (m.type === 0x06) {
                const flags = b[m.pos + 1];
                let q = m.pos + 2;
                const type = flags & 8 ? b[q++] : 0;
                if (flags & 4) q += 8;
                if (flags & 16) q += 1;
                const w = 1 << (flags & 3);
                q += w + uint(b, q, w);
                if (type === 0 && q + so <= m.pos + m.size) queue.push(uint(b, q, so));
            } else if (m.type === 0x02) {
                const flags = b[m.pos + 1];
                const q = m.pos + 2 + (flags & 1 ? 8 : 0);
                if (!isUndefinedAddr(b, q, so)) dense = true;
            }
        }
    }
    return { headers, dense };
}

function readPipeline(b: Uint8Array, m: Msg): FilterSpec[] {
    const version = b[m.pos];
    const n = b[m.pos + 1];
    const out: FilterSpec[] = [];
    let q = version === 1 ? m.pos + 8 : m.pos + 2;
    for (let i = 0; i < n; i++) {
        const id = b[q] | (b[q + 1] << 8);
        q += 2;
        let nameLen = 0;
        if (version === 1 || id >= 256) { nameLen = b[q] | (b[q + 1] << 8); q += 2; }
        q += 2;
        const nvals = b[q] | (b[q + 1] << 8);
        q += 2;
        let name = '';
        if (nameLen) {
            let e = q;
            while (e < q + nameLen && b[e] !== 0) e++;
            name = String.fromCharCode(...b.subarray(q, e));
            q += nameLen;
        }
        const cd: number[] = [];
        for (let k = 0; k < nvals; k++) cd.push(u32le(b, q + k * 4));
        q += nvals * 4;
        if (version === 1 && nvals % 2 === 1) q += 4;
        out.push({ id, name, cd });
    }
    return out;
}

interface StoredChunk {
    addrPos: number;
    sizePos: number;
    sizeWidth: number;
    maskPos: number;
    size: number;
    mask: number;
    addr: number;
    /** Checksummed blocks the entry lives in (a fixed array's data block or page). */
    sums?: Chunk0[];
}

function collectBtree(sb: Superblock, addr: number, dims: number, out: StoredChunk[], depth: number): void {
    const { b, so } = sb;
    const p = sb.base + addr;
    if (depth > 16 || p + 8 > b.length || b[p] !== 0x54 || b[p + 1] !== 0x52) fail('chunk B-tree node missing');
    const level = b[p + 5];
    const used = b[p + 6] | (b[p + 7] << 8);
    const keySize = 8 + 8 * dims;
    let q = p + 8 + 2 * so;
    for (let i = 0; i < used; i++) {
        const key = q;
        const child = uint(b, q + keySize, so);
        if (level > 0) collectBtree(sb, child, dims, out, depth + 1);
        else out.push({ addr: child, addrPos: q + keySize, sizePos: key, sizeWidth: 4, maskPos: key + 4, size: u32le(b, key), mask: u32le(b, key + 4) });
        q += keySize + so;
    }
}

/** A fixed array chunk index (layout version 4): one entry per chunk, in chunk order, in a data block or in pages. */
function collectFixedArray(sb: Superblock, headerAddr: number, out: StoredChunk[]): void {
    const { b, so, sl } = sb;
    const h = sb.base + headerAddr;
    if (h + 12 > b.length || b[h] !== 0x46 || b[h + 1] !== 0x41 || b[h + 2] !== 0x48 || b[h + 3] !== 0x44) fail('fixed array header missing');
    const entrySize = b[h + 6];
    const pageBits = b[h + 7];
    const count = uint(b, h + 8, sl);
    const dataAddr = uint(b, h + 8 + sl, so);
    const d = sb.base + dataAddr;
    if (d + 8 > b.length || b[d] !== 0x46 || b[d + 1] !== 0x41 || b[d + 2] !== 0x44 || b[d + 3] !== 0x42) fail('fixed array data block missing');
    const sizeWidth = entrySize - so - 4;
    if (sizeWidth < 1 || sizeWidth > 8) fail('unfiltered fixed array');
    const perPage = 2 ** pageBits;
    const entry = (pos: number, sums: Chunk0[]) => {
        if (isUndefinedAddr(b, pos, so)) return;
        out.push({ addr: uint(b, pos, so), addrPos: pos, sizePos: pos + so, sizeWidth, maskPos: pos + so + sizeWidth, size: uint(b, pos + so, sizeWidth), mask: u32le(b, pos + so + sizeWidth), sums });
    };
    const prefix = d + 6 + so;
    if (count <= perPage) {
        const sum: Chunk0 = { start: d, sumPos: prefix + count * entrySize };
        for (let i = 0; i < count; i++) entry(prefix + i * entrySize, [sum]);
        return;
    }
    const pages = Math.ceil(count / perPage);
    const bitmapBytes = Math.ceil(pages / 8);
    let q = prefix + bitmapBytes + 4;
    for (let pg = 0; pg < pages; pg++) {
        const n = pg === pages - 1 ? count - pg * perPage : perPage;
        const isInit = (b[prefix + (pg >> 3)] >> (7 - (pg & 7)) & 1) !== 0 || (b[prefix + (pg >> 3)] >> (pg & 7) & 1) !== 0;
        if (isInit) {
            const sum: Chunk0 = { start: q, sumPos: q + n * entrySize };
            for (let i = 0; i < n; i++) entry(q + i * entrySize, [sum]);
        }
        q += n * entrySize + 4;
    }
}

interface Edit {
    msg: Msg;
    /** Version 4 layouts keep their filtered index form, so the pipeline becomes a shuffle of 1-byte items (a no-op) instead of nothing. */
    keepIndexFiltered: boolean;
    chunks: Array<{ at: StoredChunk; plain: Uint8Array }>;
}

/** Decodes the extra filters of every dataset that has them; the result is a file the library reads as is. */
export function decodeExtraFilters(bytes: Uint8Array): FilterPatch {
    const result: FilterPatch = { bytes, decoded: [], skipped: [] };
    let sb: Superblock;
    let headers: Msg[][];
    try {
        sb = readSuperblock(bytes);
        const w = walk(sb);
        headers = w.headers;
        if (w.dense) result.skipped.push('groups in dense storage (not listed)');
    } catch (e) {
        if (e instanceof FilterError) return result;
        throw e;
    }
    const { b, so, sl } = sb;
    const edits: Edit[] = [];
    const names = new Set<string>();
    let expanded = 0;
    const work: Array<{ pipeline: Msg; layout: Msg; filters: FilterSpec[]; stored: number }> = [];
    for (const msgs of headers) {
        const pipeline = msgs.find((m) => m.type === 0x0b);
        const layout = msgs.find((m) => m.type === 0x08);
        if (!pipeline || !layout) continue;
        let filters: FilterSpec[];
        try { filters = readPipeline(b, pipeline); } catch { continue; }
        if (!filters.some((f) => !BUILT_IN.has(f.id))) continue;
        work.push({ pipeline, layout, filters, stored: 0 });
    }
    for (const w of work) {
        const label = w.filters.map(filterLabel).join('+');
        try {
            const d = w.layout.pos;
            const version = b[d];
            if (b[d + 1] !== 2) throw new FilterError('not chunked');
            let dims: number[] = [];
            const stored: StoredChunk[] = [];
            if (version === 3) {
                const n = b[d + 2];
                dims = Array.from({ length: n }, (_, i) => u32le(b, d + 3 + so + i * 4));
                if (!isUndefinedAddr(b, d + 3, so)) collectBtree(sb, uint(b, d + 3, so), n, stored, 0);
            } else if (version === 4) {
                const flags = b[d + 2];
                const n = b[d + 3];
                const enc = b[d + 4];
                dims = Array.from({ length: n }, (_, i) => uint(b, d + 5 + i * enc, enc));
                let q = d + 5 + n * enc;
                const index = b[q++];
                if (index === 3) {
                    q += 1;
                    if (flags & 1) throw new FilterError('partial edge chunks stored unfiltered');
                    if (!isUndefinedAddr(b, q, so)) collectFixedArray(sb, uint(b, q, so), stored);
                } else if (index !== 1) throw new FilterError(`chunk index type ${index}`);
                if (index === 1) {
                let size = 0;
                let sizePos = -1;
                let maskPos = -1;
                let mask = 0;
                if (flags & 2) {
                    sizePos = q;
                    size = uint(b, q, sl);
                    maskPos = q + sl;
                    mask = u32le(b, maskPos);
                    q += sl + 4;
                }
                if (!isUndefinedAddr(b, q, so)) {
                    if (sizePos < 0) throw new FilterError('unfiltered single chunk');
                    stored.push({ addr: uint(b, q, so), addrPos: q, sizePos, sizeWidth: sl, maskPos, size, mask });
                }
                }
            } else throw new FilterError(`layout version ${version}`);
            const chunkBytes = dims.reduce((a, x) => a * x, 1);
            const elemSize = dims[dims.length - 1];
            const chunks: Edit['chunks'] = [];
            let add = 0;
            for (const s of stored) {
                const from = sb.base + s.addr;
                if (from + s.size > b.length) throw new FilterError('chunk out of range');
                const plain = decodeChunk(b.subarray(from, from + s.size), w.filters, s.mask, chunkBytes, elemSize);
                add += plain.length;
                if (expanded + add > MAX_EXPANDED) throw new FilterError('decoded chunks would exceed the memory cap');
                chunks.push({ at: s, plain });
            }
            expanded += add;
            if (version === 4 && w.pipeline.size < (b[w.pipeline.pos] === 1 ? 24 : 12)) throw new FilterError('pipeline message too small to replace');
            edits.push({ msg: w.pipeline, chunks, keepIndexFiltered: version === 4 });
            for (const f of w.filters) if (!BUILT_IN.has(f.id)) names.add(filterLabel(f));
        } catch (e) {
            if (!(e instanceof Error)) throw e;
            result.skipped.push(`${label}: ${e.message}`);
        }
    }
    if (!edits.length) return result;

    const total = b.length + edits.reduce((a, e) => a + e.chunks.reduce((s, c) => s + c.plain.length, 0), 0);
    const out = new Uint8Array(total);
    out.set(b);
    const dv = new DataView(out.buffer);
    let end = b.length;
    const touched = new Map<number, Chunk0>();
    for (const e of edits) {
        for (const c of e.chunks) {
            out.set(c.plain, end);
            const rel = end - sb.base;
            for (let i = 0; i < so; i++) out[c.at.addrPos + i] = Math.floor(rel / 256 ** i) % 256;
            if (c.at.sizeWidth === 4) dv.setUint32(c.at.sizePos, c.plain.length, true);
            else for (let i = 0; i < c.at.sizeWidth; i++) out[c.at.sizePos + i] = Math.floor(c.plain.length / 256 ** i) % 256;
            dv.setUint32(c.at.maskPos, 0, true);
            for (const sum of c.at.sums ?? []) touched.set(sum.sumPos, sum);
            end += c.plain.length;
        }
        if (e.keepIndexFiltered) {
            const v1 = b[e.msg.pos] === 1;
            const note = v1 ? [1, 1, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0] : [2, 1, 2, 0, 0, 0, 1, 0, 1, 0, 0, 0];
            out.fill(0, e.msg.pos, e.msg.pos + e.msg.size);
            out.set(note, e.msg.pos);
        } else {
            out[e.msg.typePos] = 0;
            if (e.msg.typeWidth === 2) out[e.msg.typePos + 1] = 0;
        }
        if (e.msg.chunk) touched.set(e.msg.chunk.sumPos, e.msg.chunk);
    }
    // The layout message sits in a checksummed chunk too, when its object header is version 2.
    for (const msgs of headers) for (const m of msgs) if (m.chunk && edits.some((e) => e.chunks.some((c) => c.at.addrPos >= m.pos && c.at.addrPos < m.pos + m.size))) touched.set(m.chunk.sumPos, m.chunk);
    const eof = end - sb.base;
    for (let i = 0; i < so; i++) out[sb.eofPos + i] = Math.floor(eof / 256 ** i) % 256;
    for (const t of touched.values()) dv.setUint32(t.sumPos, lookup3(out, t.start, t.sumPos - t.start), true);
    if (sb.sumPos >= 0) dv.setUint32(sb.sumPos, lookup3(out, sb.sumStart, sb.sumPos - sb.sumStart), true);
    result.bytes = out;
    result.decoded = [...names];
    return result;
}

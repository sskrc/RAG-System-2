/**
 * An xz reader (RData and RDS files saved with `compress = "xz"`).
 *
 * The container is read block by block: the 12-byte stream header, each block
 * header (filter list, optional sizes), the compressed data, padding and the
 * check field, until the index. Only the LZMA2 filter is decoded, which is what
 * every `xz`/`liblzma` writer uses without options; a delta or BCJ filter in
 * front of it is refused. Check values are skipped, not verified. Concatenated
 * streams are joined. Output is capped.
 *
 * LZMA2 is a chunk format over the LZMA coder: a chunk is stored raw or
 * range-coded, and its control byte says whether to reset the probability state,
 * take new lc/lp/pb, or reset the dictionary. The decoder below keeps its state
 * between chunks and writes into one growing output buffer, which doubles as
 * the dictionary.
 */

const MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];

export function isXz(b: Uint8Array): boolean {
    return MAGIC.every((m, i) => b[i] === m);
}

class Lzma2 {
    out: Uint8Array;
    n = 0;
    private src: Uint8Array = new Uint8Array(0);
    private ip = 0;
    private range = 0;
    private code = 0;
    private lc = 0;
    private lp = 0;
    private pb = 0;
    private state = 0;
    private rep0 = 0;
    private rep1 = 0;
    private rep2 = 0;
    private rep3 = 0;
    private isMatch = new Uint16Array(0);
    private isRep = new Uint16Array(0);
    private isRepG0 = new Uint16Array(0);
    private isRepG1 = new Uint16Array(0);
    private isRepG2 = new Uint16Array(0);
    private isRep0Long = new Uint16Array(0);
    private posSlot = new Uint16Array(0);
    private posSpec = new Uint16Array(0);
    private align = new Uint16Array(0);
    private lit = new Uint16Array(0);
    private lenA = this.newLen();
    private lenB = this.newLen();
    private dictStart = 0;

    constructor(private readonly cap: number) {
        this.out = new Uint8Array(1 << 20);
    }

    private newLen() {
        const init = (k: number) => new Uint16Array(k).fill(1024);
        return { choice: init(2), low: init(16 << 3), mid: init(16 << 3), high: init(256) };
    }

    private resetState(): void {
        const init = (k: number) => new Uint16Array(k).fill(1024);
        this.isMatch = init(12 << 4);
        this.isRep = init(12);
        this.isRepG0 = init(12);
        this.isRepG1 = init(12);
        this.isRepG2 = init(12);
        this.isRep0Long = init(12 << 4);
        this.posSlot = init(4 << 6);
        this.posSpec = init(115);
        this.align = init(16);
        this.lit = init(0x300 << (this.lc + this.lp));
        this.lenA = this.newLen();
        this.lenB = this.newLen();
        this.state = 0;
        this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
    }

    private grow(extra: number): void {
        const need = this.n + extra;
        if (need > this.cap) throw new Error('large');
        if (need <= this.out.length) return;
        let size = this.out.length;
        while (size < need) size *= 2;
        const next = new Uint8Array(Math.min(size, this.cap));
        next.set(this.out.subarray(0, this.n));
        this.out = next;
    }

    /** Decode one LZMA2 stream that starts at `src[at]`; returns the offset after its end byte. */
    run(src: Uint8Array, at: number, limit: number): number {
        let p = at;
        let needProps = true;
        let needDict = true;
        for (;;) {
            if (p >= limit) throw new Error('xz: cut short');
            const control = src[p++];
            if (control === 0) return p;
            if (control === 1 || control === 2) {
                if (control === 1) { needDict = false; this.dictStart = this.n; } else if (needDict) throw new Error('xz: corrupt');
                const size = ((src[p] << 8) | src[p + 1]) + 1;
                p += 2;
                if (p + size > limit) throw new Error('xz: cut short');
                this.grow(size);
                this.out.set(src.subarray(p, p + size), this.n);
                this.n += size;
                p += size;
                continue;
            }
            if (control < 0x80) throw new Error('xz: corrupt');
            const usize = (((control & 0x1f) << 16) | (src[p] << 8) | src[p + 1]) + 1;
            const csize = ((src[p + 2] << 8) | src[p + 3]) + 1;
            p += 4;
            const reset = (control >> 5) & 3;
            if (reset === 3) { needDict = false; this.dictStart = this.n; } else if (needDict) throw new Error('xz: corrupt');
            if (reset >= 2) {
                let d = src[p++];
                if (d >= 225) throw new Error('xz: corrupt');
                this.lc = d % 9; d = (d / 9) | 0;
                this.lp = d % 5;
                this.pb = (d / 5) | 0;
                if (this.lc + this.lp > 4) throw new Error('xz: corrupt');
                needProps = false;
            } else if (needProps) throw new Error('xz: corrupt');
            if (reset >= 1) this.resetState();
            if (p + csize > limit) throw new Error('xz: cut short');
            this.grow(usize);
            this.chunk(src, p, p + csize, usize);
            p += csize;
        }
    }

    private bit(probs: Uint16Array, i: number): number {
        const pr = probs[i];
        const bound = (this.range >>> 11) * pr;
        let r: number;
        if (this.code < bound) { this.range = bound; probs[i] = pr + ((2048 - pr) >> 5); r = 0; } else {
            this.range -= bound;
            this.code -= bound;
            probs[i] = pr - (pr >> 5);
            r = 1;
        }
        if (this.range < 0x1000000) {
            this.range = (this.range << 8) >>> 0;
            this.code = ((this.code << 8) | this.src[this.ip++]) >>> 0;
        }
        return r;
    }

    private tree(probs: Uint16Array, base: number, bits: number): number {
        let m = 1;
        for (let i = 0; i < bits; i++) m = (m << 1) | this.bit(probs, base + m);
        return m - (1 << bits);
    }

    private reverse(probs: Uint16Array, base: number, bits: number): number {
        let m = 1;
        let sym = 0;
        for (let i = 0; i < bits; i++) {
            const b = this.bit(probs, base + m);
            m = (m << 1) | b;
            sym |= b << i;
        }
        return sym;
    }

    private direct(bits: number): number {
        let res = 0;
        for (let i = 0; i < bits; i++) {
            this.range >>>= 1;
            let b = 0;
            if (this.code >= this.range) { this.code -= this.range; b = 1; }
            res = ((res << 1) | b) >>> 0;
            if (this.range < 0x1000000) {
                this.range = (this.range << 8) >>> 0;
                this.code = ((this.code << 8) | this.src[this.ip++]) >>> 0;
            }
        }
        return res;
    }

    private length(l: ReturnType<Lzma2['newLen']>, posState: number): number {
        if (this.bit(l.choice, 0) === 0) return this.tree(l.low, posState << 3, 3);
        if (this.bit(l.choice, 1) === 0) return 8 + this.tree(l.mid, posState << 3, 3);
        return 16 + this.tree(l.high, 0, 8);
    }

    private chunk(src: Uint8Array, start: number, end: number, usize: number): void {
        this.src = src;
        this.ip = start + 1; // the first byte of a range-coded chunk is always 0
        this.range = 0xffffffff;
        this.code = 0;
        for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | src[this.ip++]) >>> 0;
        const out = this.out;
        const stop = this.n + usize;
        const pbMask = (1 << this.pb) - 1;
        const lpMask = (1 << this.lp) - 1;
        const lc = this.lc;
        let op = this.n;
        let state = this.state;
        while (op < stop) {
            if (this.ip > end + 4) throw new Error('xz: corrupt');
            const posState = op & pbMask;
            if (this.bit(this.isMatch, (state << 4) + posState) === 0) {
                const prev = op > this.dictStart ? out[op - 1] : 0;
                const base = 0x300 * (((op & lpMask) << lc) + (prev >> (8 - lc)));
                let sym = 1;
                if (state >= 7) {
                    let mb = out[op - this.rep0 - 1];
                    do {
                        const matchBit = (mb >> 7) & 1;
                        mb <<= 1;
                        const b = this.bit(this.lit, base + ((1 + matchBit) << 8) + sym);
                        sym = (sym << 1) | b;
                        if (matchBit !== b) break;
                    } while (sym < 0x100);
                }
                while (sym < 0x100) sym = (sym << 1) | this.bit(this.lit, base + sym);
                out[op++] = sym & 255;
                state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
                continue;
            }
            let len: number;
            if (this.bit(this.isRep, state) !== 0) {
                if (op === this.dictStart) throw new Error('xz: corrupt');
                if (this.bit(this.isRepG0, state) === 0) {
                    if (this.bit(this.isRep0Long, (state << 4) + posState) === 0) {
                        state = state < 7 ? 9 : 11;
                        out[op] = out[op - this.rep0 - 1];
                        op++;
                        continue;
                    }
                } else {
                    let dist: number;
                    if (this.bit(this.isRepG1, state) === 0) dist = this.rep1;
                    else {
                        if (this.bit(this.isRepG2, state) === 0) dist = this.rep2;
                        else { dist = this.rep3; this.rep3 = this.rep2; }
                        this.rep2 = this.rep1;
                    }
                    this.rep1 = this.rep0;
                    this.rep0 = dist;
                }
                len = this.length(this.lenB, posState);
                state = state < 7 ? 8 : 11;
            } else {
                this.rep3 = this.rep2;
                this.rep2 = this.rep1;
                this.rep1 = this.rep0;
                len = this.length(this.lenA, posState);
                state = state < 7 ? 7 : 10;
                const slot = this.tree(this.posSlot, (len < 4 ? len : 3) << 6, 6);
                if (slot < 4) this.rep0 = slot;
                else {
                    const nd = (slot >> 1) - 1;
                    let d = ((2 | (slot & 1)) << nd) >>> 0;
                    if (slot < 14) d += this.reverse(this.posSpec, d - slot, nd);
                    else {
                        d = (d + (this.direct(nd - 4) << 4)) >>> 0;
                        d += this.reverse(this.align, 0, 4);
                    }
                    this.rep0 = d;
                    if (d === 0xffffffff) throw new Error('xz: corrupt');
                }
            }
            len += 2;
            if (this.rep0 >= op - this.dictStart || op + len > stop) throw new Error('xz: corrupt');
            const from = op - this.rep0 - 1;
            for (let i = 0; i < len; i++) out[op + i] = out[from + i];
            op += len;
        }
        this.state = state;
        this.n = op;
    }
}

/** A variable-length integer: 7 bits per byte, low first (at most 9 bytes). */
function vli(b: Uint8Array, at: number): [number, number] {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 9; i++) {
        const c = b[at + i];
        if (c === undefined) throw new Error('xz: cut short');
        v += (c & 0x7f) * mul;
        if (!(c & 0x80)) return [v, at + i + 1];
        mul *= 128;
    }
    throw new Error('xz: corrupt');
}

const CHECK_SIZE = [0, 4, 4, 4, 8, 8, 8, 16, 16, 16, 32, 32, 32, 64, 64, 64];

export function unxz(raw: Uint8Array, cap: number): Uint8Array {
    const dec = new Lzma2(cap);
    let p = 0;
    while (p < raw.length && isXz(raw.subarray(p))) {
        const checkSize = CHECK_SIZE[raw[p + 7] & 15];
        p += 12;
        for (;;) {
            if (p >= raw.length) throw new Error('xz: cut short');
            if (raw[p] === 0) break; // the index
            const hdrSize = (raw[p] + 1) * 4;
            const flags = raw[p + 1];
            let q = p + 2;
            if (flags & 0x40) q = vli(raw, q)[1];
            if (flags & 0x80) q = vli(raw, q)[1];
            const nFilters = (flags & 3) + 1;
            let lzma2 = false;
            for (let i = 0; i < nFilters; i++) {
                const [id, a] = vli(raw, q);
                const [psize, b] = vli(raw, a);
                q = b + psize;
                if (id !== 0x21) throw new Error('xz: filter');
                lzma2 = true;
            }
            if (!lzma2) throw new Error('xz: filter');
            const dataStart = p + hdrSize;
            const end = dec.run(raw, dataStart, raw.length);
            // padding to 4 bytes (counted from the block start), then the check
            p = p + Math.ceil((end - p) / 4) * 4 + checkSize;
        }
        // index: indicator 0, record count, records, padding, CRC32; then the 12-byte footer
        let [count, q] = vli(raw, p + 1);
        for (; count > 0; count--) { q = vli(raw, q)[1]; q = vli(raw, q)[1]; }
        q = Math.ceil((q - p) / 4) * 4 + p + 4;
        p = q + 12;
        while (p < raw.length && raw[p] === 0) p += 4; // stream padding
    }
    return dec.out.subarray(0, dec.n);
}

// The two block codecs of UnityFS: LZ4 (also LZ4HC) and the raw LZMA stream of the LZMA
// bundles (a 5-byte properties header, no length). Each is bounded by the output size
// the file states, which the caller has already limited.

import { fail } from '../gameAsset/binary';

export function lz4Block(src: Uint8Array, outSize: number): Uint8Array {
    const out = new Uint8Array(outSize);
    let ip = 0, op = 0;
    while (ip < src.length) {
        const token = src[ip++];
        let lit = token >> 4;
        if (lit === 15) { let s: number; do { s = src[ip++]; lit += s; } while (s === 255 && ip < src.length); }
        if (ip + lit > src.length || op + lit > outSize) fail('corrupt LZ4 block');
        out.set(src.subarray(ip, ip + lit), op);
        ip += lit; op += lit;
        if (ip >= src.length) break;
        const offset = src[ip] | (src[ip + 1] << 8);
        ip += 2;
        let len = token & 15;
        if (len === 15) { let s: number; do { s = src[ip++]; len += s; } while (s === 255 && ip < src.length); }
        len += 4;
        if (offset === 0 || offset > op || op + len > outSize) fail('corrupt LZ4 block');
        for (let i = 0; i < len; i++, op++) out[op] = out[op - offset];
    }
    return op === outSize ? out : out.subarray(0, op);
}

export function lzmaRaw(src: Uint8Array, outSize: number): Uint8Array {
    if (src.length < 6) fail('corrupt LZMA stream');
    let d = src[0];
    const lc = d % 9; d = (d / 9) | 0;
    const lp = d % 5, pb = (d / 5) | 0;
    let ip = 5;
    let range = 0xffffffff, code = 0;
    ip++; // the first byte is always 0
    for (let i = 0; i < 4; i++) code = ((code << 8) | src[ip++]) >>> 0;
    const init = (n: number) => new Uint16Array(n).fill(1024);
    const isMatch = init(12 << 4), isRep = init(12), isRepG0 = init(12), isRepG1 = init(12), isRepG2 = init(12), isRep0Long = init(12 << 4);
    const posSlot = init(4 << 6), posSpec = init(115), align = init(16);
    const lit = init(0x300 << (lc + lp));
    const newLen = () => ({ choice: init(2), low: init(16 << 3), mid: init(16 << 3), high: init(256) });
    const lenDec = newLen(), repLenDec = newLen();

    const bit = (probs: Uint16Array, i: number): number => {
        const p = probs[i];
        const bound = (range >>> 11) * p;
        let r: number;
        if (code < bound) { range = bound; probs[i] = p + ((2048 - p) >> 5); r = 0; }
        else { range -= bound; code -= bound; probs[i] = p - (p >> 5); r = 1; }
        if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | (src[ip++] ?? 0)) >>> 0; }
        return r;
    };
    const tree = (probs: Uint16Array, base: number, bits: number): number => {
        let m = 1;
        for (let i = 0; i < bits; i++) m = (m << 1) | bit(probs, base + m);
        return m - (1 << bits);
    };
    const reverse = (probs: Uint16Array, base: number, bits: number): number => {
        let m = 1, sym = 0;
        for (let i = 0; i < bits; i++) { const b = bit(probs, base + m); m = (m << 1) | b; sym |= b << i; }
        return sym;
    };
    const direct = (bits: number): number => {
        let res = 0;
        for (let i = 0; i < bits; i++) {
            range >>>= 1;
            let b = 0;
            if (code >= range) { code -= range; b = 1; }
            res = ((res << 1) | b) >>> 0;
            if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | (src[ip++] ?? 0)) >>> 0; }
        }
        return res;
    };
    const length = (l: ReturnType<typeof newLen>, posState: number): number => {
        if (bit(l.choice, 0) === 0) return tree(l.low, posState << 3, 3);
        if (bit(l.choice, 1) === 0) return 8 + tree(l.mid, posState << 3, 3);
        return 16 + tree(l.high, 0, 8);
    };

    const out = new Uint8Array(outSize);
    const pbMask = (1 << pb) - 1, lpMask = (1 << lp) - 1;
    let state = 0, rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0, op = 0;
    while (op < outSize) {
        if (ip > src.length + 8) fail('corrupt LZMA stream');
        const posState = op & pbMask;
        if (bit(isMatch, (state << 4) + posState) === 0) {
            const prev = op ? out[op - 1] : 0;
            const base = 0x300 * (((op & lpMask) << lc) + (prev >> (8 - lc)));
            let sym = 1;
            if (state >= 7) {
                let mb = out[op - rep0 - 1];
                do {
                    const matchBit = (mb >> 7) & 1;
                    mb <<= 1;
                    const b = bit(lit, base + ((1 + matchBit) << 8) + sym);
                    sym = (sym << 1) | b;
                    if (matchBit !== b) break;
                } while (sym < 0x100);
            }
            while (sym < 0x100) sym = (sym << 1) | bit(lit, base + sym);
            out[op++] = sym & 255;
            state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
            continue;
        }
        let len: number;
        if (bit(isRep, state) !== 0) {
            if (op === 0) fail('corrupt LZMA stream');
            if (bit(isRepG0, state) === 0) {
                if (bit(isRep0Long, (state << 4) + posState) === 0) {
                    state = state < 7 ? 9 : 11;
                    out[op] = out[op - rep0 - 1];
                    op++;
                    continue;
                }
            } else {
                let dist: number;
                if (bit(isRepG1, state) === 0) dist = rep1;
                else {
                    if (bit(isRepG2, state) === 0) dist = rep2;
                    else { dist = rep3; rep3 = rep2; }
                    rep2 = rep1;
                }
                rep1 = rep0; rep0 = dist;
            }
            len = length(repLenDec, posState);
            state = state < 7 ? 8 : 11;
        } else {
            rep3 = rep2; rep2 = rep1; rep1 = rep0;
            len = length(lenDec, posState);
            state = state < 7 ? 7 : 10;
            const slot = tree(posSlot, (len < 4 ? len : 3) << 6, 6);
            if (slot < 4) rep0 = slot;
            else {
                const nd = (slot >> 1) - 1;
                rep0 = ((2 | (slot & 1)) << nd) >>> 0;
                if (slot < 14) rep0 += reverse(posSpec, rep0 - slot, nd);
                else { rep0 = (rep0 + (direct(nd - 4) << 4)) >>> 0; rep0 += reverse(align, 0, 4); }
                if (rep0 === 0xffffffff) break;
            }
        }
        len += 2;
        if (rep0 >= op) fail('corrupt LZMA stream');
        for (let i = 0; i < len && op < outSize; i++, op++) out[op] = out[op - rep0 - 1];
    }
    return out;
}

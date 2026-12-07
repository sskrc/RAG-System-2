/**
 * A bzip2 decoder (RData and RDS files saved with `compress = "bzip2"`).
 * Blocks are decoded one by one: Huffman symbols, move-to-front and zero-run
 * decoding, the inverse Burrows-Wheeler transform, then the initial
 * run-length step. The block checksums are not verified. Output is capped.
 */

class BitReader {
    private pos = 0;
    private buf = 0;
    private cnt = 0;
    constructor(private readonly data: Uint8Array) {}

    bits(n: number): number {
        while (this.cnt < n) {
            if (this.pos >= this.data.length) throw new Error('bzip2: cut short');
            this.buf = ((this.buf << 8) | this.data[this.pos++]) >>> 0;
            this.cnt += 8;
        }
        this.cnt -= n;
        const v = (this.buf >>> this.cnt) & ((1 << n) - 1);
        this.buf &= (1 << this.cnt) - 1;
        return v;
    }

    bit(): number {
        return this.bits(1);
    }
}

interface Table {
    limit: Int32Array;
    base: Int32Array;
    perm: Int32Array;
    minLen: number;
    maxLen: number;
}

function buildTable(lengths: Uint8Array, alphaSize: number): Table {
    let minLen = 32;
    let maxLen = 0;
    for (let i = 0; i < alphaSize; i++) {
        if (lengths[i] > maxLen) maxLen = lengths[i];
        if (lengths[i] < minLen) minLen = lengths[i];
    }
    const perm = new Int32Array(alphaSize);
    let pp = 0;
    for (let i = minLen; i <= maxLen; i++) {
        for (let j = 0; j < alphaSize; j++) if (lengths[j] === i) perm[pp++] = j;
    }
    const base = new Int32Array(23);
    const limit = new Int32Array(23);
    for (let i = 0; i < alphaSize; i++) base[lengths[i] + 1]++;
    for (let i = 1; i < 23; i++) base[i] += base[i - 1];
    let vec = 0;
    for (let i = minLen; i <= maxLen; i++) {
        vec += base[i + 1] - base[i];
        limit[i] = vec - 1;
        vec <<= 1;
    }
    for (let i = minLen + 1; i <= maxLen; i++) base[i] = ((limit[i - 1] + 1) << 1) - base[i];
    return { limit, base, perm, minLen, maxLen };
}

export function bunzip2(data: Uint8Array, maxOut: number): Uint8Array {
    const br = new BitReader(data);
    if (br.bits(8) !== 0x42 || br.bits(8) !== 0x5a || br.bits(8) !== 0x68) throw new Error('bzip2: signature');
    const level = br.bits(8) - 0x30;
    if (level < 1 || level > 9) throw new Error('bzip2: level');
    const blockMax = level * 100000;
    const chunks: Uint8Array[] = [];
    let total = 0;
    const tt = new Uint32Array(blockMax);

    for (;;) {
        const m1 = br.bits(24);
        const m2 = br.bits(24);
        if (m1 === 0x177245 && m2 === 0x385090) {
            br.bits(16); br.bits(16); // combined CRC
            // Another stream may follow (pbzip2 writes several), starting on a byte boundary.
            break;
        }
        if (m1 !== 0x314159 || m2 !== 0x265359) throw new Error('bzip2: block magic');
        br.bits(16); br.bits(16); // block CRC
        if (br.bit()) throw new Error('bzip2: randomised blocks');
        const origPtr = br.bits(24);

        const used = br.bits(16);
        const seqToUnseq: number[] = [];
        for (let i = 0; i < 16; i++) {
            if (used & (0x8000 >> i)) {
                const sub = br.bits(16);
                for (let j = 0; j < 16; j++) if (sub & (0x8000 >> j)) seqToUnseq.push(i * 16 + j);
            }
        }
        const nInUse = seqToUnseq.length;
        if (nInUse === 0) throw new Error('bzip2: empty alphabet');
        const alphaSize = nInUse + 2;
        const nGroups = br.bits(3);
        if (nGroups < 2 || nGroups > 6) throw new Error('bzip2: groups');
        const nSelectors = br.bits(15);
        if (nSelectors < 1) throw new Error('bzip2: selectors');
        const mtfSel = Array.from({ length: nGroups }, (_, i) => i);
        const selectors = new Uint8Array(nSelectors);
        for (let i = 0; i < nSelectors; i++) {
            let j = 0;
            while (br.bit()) {
                j++;
                if (j >= nGroups) throw new Error('bzip2: selector');
            }
            const v = mtfSel[j];
            mtfSel.splice(j, 1);
            mtfSel.unshift(v);
            selectors[i] = v;
        }
        const tables: Table[] = [];
        for (let g = 0; g < nGroups; g++) {
            const lens = new Uint8Array(alphaSize);
            let len = br.bits(5);
            for (let i = 0; i < alphaSize; i++) {
                for (;;) {
                    if (len < 1 || len > 20) throw new Error('bzip2: code length');
                    if (!br.bit()) break;
                    len += br.bit() ? -1 : 1;
                }
                lens[i] = len;
            }
            tables.push(buildTable(lens, alphaSize));
        }

        // Symbols: zero runs (RUNA/RUNB) and move-to-front indexes.
        const counts = new Int32Array(256);
        const mtf = Uint8Array.from({ length: nInUse }, (_, i) => i);
        const eob = nInUse + 1;
        let n = 0;
        let groupPos = 0;
        let selIdx = 0;
        let table = tables[selectors[0]];
        let runLen = 0;
        let runBit = 1;
        for (;;) {
            if (groupPos === 0) {
                if (selIdx >= nSelectors) throw new Error('bzip2: selectors exhausted');
                table = tables[selectors[selIdx++]];
                groupPos = 50;
            }
            groupPos--;
            let zn = table.minLen;
            let zvec = br.bits(zn);
            while (zvec > table.limit[zn]) {
                zn++;
                if (zn > table.maxLen) throw new Error('bzip2: bad code');
                zvec = (zvec << 1) | br.bit();
            }
            const sym = table.perm[zvec - table.base[zn]];
            if (sym <= 1) {
                runLen += runBit << sym;
                runBit <<= 1;
                if (runLen > blockMax) throw new Error('bzip2: run too long');
                continue;
            }
            if (runLen) {
                const byte = seqToUnseq[mtf[0]];
                if (n + runLen > blockMax) throw new Error('bzip2: block overflow');
                counts[byte] += runLen;
                tt.fill(byte, n, n + runLen);
                n += runLen;
                runLen = 0;
                runBit = 1;
            }
            if (sym === eob) break;
            const idx = sym - 1;
            const v = mtf[idx];
            mtf.copyWithin(1, 0, idx);
            mtf[0] = v;
            const byte = seqToUnseq[v];
            if (n >= blockMax) throw new Error('bzip2: block overflow');
            counts[byte]++;
            tt[n++] = byte;
        }
        if (origPtr >= n && n > 0) throw new Error('bzip2: origin pointer');

        // Inverse BWT: tt holds the last column in its low byte; link rows in the high 24 bits.
        const cf = new Int32Array(256);
        let sum = 0;
        for (let i = 0; i < 256; i++) { cf[i] = sum; sum += counts[i]; }
        for (let i = 0; i < n; i++) {
            const b = tt[i] & 0xff;
            tt[cf[b]++] |= i << 8;
        }
        // Walk the block, undoing the first-stage run-length coding (4 equal bytes + count).
        let tPos = n ? tt[origPtr] >>> 8 : 0;
        let run = 0;
        let last = -1;
        let part = new Uint8Array(Math.max(n, 16));
        let pl = 0;
        const push = (b: number) => {
            if (pl >= part.length) {
                if (part.length > maxOut) throw new Error('large');
                const bigger = new Uint8Array(part.length * 2);
                bigger.set(part);
                part = bigger;
            }
            part[pl++] = b;
        };
        for (let i = 0; i < n; i++) {
            const e = tt[tPos];
            const ch = e & 0xff;
            tPos = e >>> 8;
            if (run === 4) {
                for (let k = 0; k < ch; k++) push(last);
                run = 0;
                last = -1;
                continue;
            }
            if (ch === last) run++;
            else { run = 1; last = ch; }
            push(ch);
        }
        total += pl;
        if (total > maxOut) throw new Error('large');
        chunks.push(part.slice(0, pl));
    }
    const result = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { result.set(c, at); at += c.length; }
    return result;
}

// JBIG1 (ITU-T T.82 / ISO 11544, `.jbg` `.jbig` `.bie`): the first plane of a
// sequential or progressive stream, every resolution layer. The QM arithmetic
// decoder, the 10-pixel templates of the lowest layer (3-line and 2-line, with the
// adaptive pixel), the differential-layer contexts, typical and deterministic
// prediction follow the standard; the default deterministic-prediction table is
// the standard's (DPTABLE, 1728 bytes). Multi-plane (grey) images are reported,
// not drawn.

export interface JbigImage {
    width: number;
    height: number;
    /** 1 = black, row by row. */
    pixels: Uint8Array;
    /** Layers in the resolution pyramid; the picture is the highest. */
    layers: number;
    planes: number;
    stripes: number;
    options: string[];
}

const MAX_PIXELS = 64_000_000;

/** The default deterministic-prediction table, as a BIH's DPTABLE holds it (4 entries of 2 bits per byte). */
const DPTABLE_B64 = 'KqqqqqqqqqoqqqqqqqqqqiqqqqqqqqqqCqqqqqqqqqoqqqqqCqqqqiIqqqoiqqqqCqqqqqqqqqkiCqqqqqqqqqqqqqqqqqAAKqqqqgqqpVWqqqqqqqqVVSqqpVWqqqWpKqqqqiqqqqoKqqqgiqqqqiqqpVWqqqqSWqqqpqoKqqaKqqqqCiqqqoAqqqoACqqpiqqqqlqqqqmqqqqpqlqqqYIKqqqgCqqqiIKqqooCqqqgCqqqCgqqqZmiqqqqAqqqqqpqqqqqqqoqqmqqKqpaqqqqqqoqqmqqKqpaqqpaqqoIqlVVCCpVVQqqlqpKqqVqKqpaqgqqmqqqqqioqgqlqoqqmqqCCqqqgCqqqKAKqqaKKqlVoiqlmqAKppqgqqqqggqqoKAKqqaoiqqqiKKqpqiKqqAAiqqmqqKqqaCoqakqqqVaKqpaqqmaqgCmmqiAAACqqiqqoACgqqqqoJaqqoqqmlqKqqZqoAqlmiqqqaqKqqqKAqqVaiAKqqCgpqqqoiqlWqqKqqCqiqqmqqKqqaAKqqoIaqqooqKqqqCgqqqoqqqqqqKqqaqqqqmoqKqqqqqqqqCiqqmIqKqqoKiqqqqqVVWqqlVVKqqVVaqqqqqqqlVVKqqqqiqqmqqqqqqCCqpVVaqiqllqqqqmoKKqVSqqmqqqqqhiqiqkaqAKqqmKqqWVUiqpVaiCqqoIqqqmogqqpaAKqqaqiqqmqqKqpqCKqWWqpqqpmpKqqaqqqpmmWqqqpVqqKqqgqqmgAqqpAABVVSqqmqqKqqZVqiqmWgqqqqqqqpZqgiqlVaoKqZqKCqVVogqqWaAKqpqqCqqlgiqlVaCqqVpWqqqVqqKqpKgKqqqmiqqmqqKqpaqgqqmqiqqqpmqqqqAAqqWgAKqlqqKqpaqoqqmqqKqpqqqqqqqgqqmqqKqpqqqqqqqoqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqKqpqqqqqqqqqqqKqpqqoqqmqqqqqqqKqpqqqVZoAiqWqoKqqqqqoAAlVWAAJVVoAqlWoKqlqqqaqoqqCqpaqCqpaqAAJVVoAqlWqiKqZqIiJmZqZWogACKVZqqpqqioqqmqiqqaqqqqqqqoiCmZallqCAAAFVVAABVVaAApVWgqKWpqqqqqoqqmqqqaqoqIhpmSoAAlVUqqmqqIBBlRaCopamqqqqqqpWqgKqKqpqqoqqmoAClVQiAWZWioKaloKSloaimqaKqpqqiqqqqqqioqamqqKqpoKKlpoiomamgqKWpqqqqqqqqqqoqqmqqKqpqqqqqqqoqqmqqKqpqqqpWqgKqqqqqqqKqpqVZoAilqqCqKqpqqqWmoKKpmqiKoRqkSooqmmqmqqKqqZWogAgKWVqlWqAKoAqlWqqKqpqqqqqqooqmmqoKqlqqpqqiqiqqaqiqqaqqqqqqqqKqpqVWoAKqqqqqKqpqqoqqmqqqqqqqAABVVaqqqqqKqpqqoiqmaoqqmqqlpqCioSqkaqpaqgqaqoqqoqqmqqhqqSqqqKqpqVWoAKiKqZqqqqqqqqKqpqqAqpWqoqqmpVqgCqBapQqqqqqqqqqqqqqqqqqqqqqqqqKqpqqqqqqqqqqqqqiqqSqqaqqqqqqqqqqqqoqqmqqqqqqqqqqqqoqqmqqqVqoCogCmVaaVooCmqqKqISpkaoqqmqqqqqqqohqmSqWqoKqqqqqqqaWooKqGqpKqpqqipZWggKiKqZqqqqqqqqqqqqiqqaqqoqqmqqqqqqqIqpmqqqqqqqKqpqqoqqmqqqqqpVqgCoqqmqqlqqCqoiqmaqqqqqqaqoqqqgCqVaqAqpWqWqoKoiqmaqqqqqqlWqAKoCClZahqqSqqqqqqqqCqpaiKqZqqqqqqqqKqpqqoqqmqoKqlqlKqBqqoqqmqqqqqqqKqpqqoqqmqqKqpqqqqqqqoqqmqqKqpqqqqqqqqqqoAAFVVAABVVYAAlVUqqmqqAABVVaqqqqqaqoqqqiqqaqAApVWqCKpZIQBkVaoIqlmKqpqqoiqmaqaKopqqqKqpoAClVQiAWZWqqKqpqgKqVqigqaWqoqqmqqKqpqqqqqqqIKplqgSqUYqImpmqCKpZpVqgCqWKoJqqqqqqqqiqqaqqqqqaqoqqogCmVaaKopqgAKVVkiqGaqiAqZWgqqWqoKClpaigqaWqqqqqqqCqpaiAqZWqCqpaAABVVaqqqqqqoKqlpaKgpqqoqqmqqqqqqqCqpaZmoiKqqqqqqqqqqqqoqqmqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';


// QM-coder states: Qe, next state after LPS, next after MPS, switch (ITU-T T.81 table D.3 = T.82 table 24).
const QE = [
    0x5a1d, 0x2586, 0x1114, 0x080b, 0x03d8, 0x01da, 0x00e5, 0x006f, 0x0036, 0x001a, 0x000d, 0x0006, 0x0003, 0x0001,
    0x5a7f, 0x3f25, 0x2cf2, 0x207c, 0x17b9, 0x1182, 0x0cef, 0x09a1, 0x072f, 0x055c, 0x0406, 0x0303, 0x0240, 0x01b1, 0x0144, 0x00f5, 0x00b7, 0x008a, 0x0068, 0x004e, 0x003b, 0x002c,
    0x5ae1, 0x484c, 0x3a0d, 0x2ef1, 0x261f, 0x1f33, 0x19a8, 0x1518, 0x1177, 0x0e74, 0x0bfb, 0x09f8, 0x0861, 0x0706, 0x05cd, 0x04de, 0x040f, 0x0363, 0x02d4, 0x025c, 0x01f8, 0x01a4, 0x0160, 0x0125, 0x00f6, 0x00cb, 0x00ab, 0x008f,
    0x5b12, 0x4d04, 0x412c, 0x37d8, 0x2fe8, 0x293c, 0x2379, 0x1edf, 0x1aa9, 0x174e, 0x1424, 0x119c, 0x0f6b, 0x0d51, 0x0bb6, 0x0a40,
    0x5832, 0x4d1c, 0x438e, 0x3bdd, 0x34ee, 0x2eae, 0x299a, 0x2516,
    0x5570, 0x4ca9, 0x44d9, 0x3e22, 0x3824, 0x32b4, 0x2e17,
    0x56a8, 0x4f46, 0x47e5, 0x41cf, 0x3c3d, 0x375e,
    0x5231, 0x4c0f, 0x4639, 0x415e,
    0x5627, 0x50e7, 0x4b85, 0x5597, 0x504f, 0x5a10, 0x5522, 0x59eb,
];
const NLPS = [
    1, 14, 16, 18, 20, 23, 25, 28, 30, 33, 35, 9, 10, 12,
    15, 36, 38, 39, 40, 42, 43, 45, 46, 48, 49, 51, 52, 54, 56, 57, 59, 60, 62, 63, 32, 33,
    37, 64, 65, 67, 68, 69, 70, 72, 73, 74, 75, 77, 78, 79, 48, 50, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 61, 61,
    65, 80, 81, 82, 83, 84, 86, 87, 87, 72, 72, 74, 74, 75, 77, 77,
    80, 88, 89, 90, 91, 92, 93, 86,
    88, 95, 96, 97, 99, 99, 93,
    95, 101, 102, 103, 104, 99,
    105, 106, 107, 103,
    105, 108, 109, 110, 111, 110, 112, 112,
];
const NMPS = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 13,
    15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 9,
    37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 32,
    65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 48,
    81, 82, 83, 84, 85, 86, 87, 71,
    89, 90, 91, 92, 93, 94, 86,
    96, 97, 98, 99, 100, 93,
    102, 103, 104, 99,
    106, 107, 103, 109, 107, 111, 109, 111,
];
// States that swap the meaning of MPS on an LPS: 0, 14, 36, 64, 80, 88, 95, 105, 110, 112.
const SWITCH = new Uint8Array(113);
for (const s of [0, 14, 36, 64, 80, 88, 95, 105, 110, 112]) SWITCH[s] = 1;

const TPB3CX = 0x0e5;
const TPB2CX = 0x195;

class QmDecoder {
    private c = 0;
    private a = 1;
    private ct = 0;
    private startup = true;
    private p = 0;
    /** Context states: bit 7 is the MPS, bits 0..6 the state index. */
    readonly st = new Uint8Array(4096);

    constructor(private data: Uint8Array) {}

    /** A new stripe: the registers restart, the learned states stay unless `keep` is false. */
    restart(data: Uint8Array, keep: boolean) {
        this.data = data;
        this.p = 0;
        this.c = 0;
        this.a = 1;
        this.ct = 0;
        this.startup = true;
        if (!keep) this.st.fill(0);
    }

    decode(cx: number): number {
        const d = this.data;
        while (this.a < 0x8000 || this.startup) {
            while (this.ct <= 8 && this.ct >= 0) {
                if (this.p >= d.length) {
                    this.ct = -1; // past the data: zero bytes follow
                    break;
                }
                // The caller has already unstuffed 0xff 0x00.
                this.c += d[this.p++] * 2 ** (8 - this.ct);
                this.ct += 8;
            }
            this.c *= 2;
            this.a *= 2;
            if (this.ct >= 0) this.ct--;
            if (this.a === 0x10000) this.startup = false;
        }
        const st = this.st[cx];
        const index = st & 0x7f;
        const mps = st >> 7;
        const lsz = QE[index];
        this.a -= lsz;
        let pix: number;
        if (Math.floor(this.c / 65536) < this.a) {
            if (this.a & 0xffff8000) return mps;
            // MPS exchange.
            if (this.a < lsz) {
                pix = 1 - mps;
                this.st[cx] = (SWITCH[index] ? 1 - mps : mps) << 7 | NLPS[index];
            } else {
                pix = mps;
                this.st[cx] = (mps << 7) | NMPS[index];
            }
        } else {
            // LPS exchange.
            this.c -= this.a * 65536;
            const big = this.a;
            this.a = lsz;
            if (big < lsz) {
                pix = mps;
                this.st[cx] = (mps << 7) | NMPS[index];
            } else {
                pix = 1 - mps;
                this.st[cx] = (SWITCH[index] ? 1 - mps : mps) << 7 | NLPS[index];
            }
        }
        return pix;
    }
}

const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const ceilHalf = (x: number, n: number) => Math.ceil(x / 2 ** n);

/** One stripe's data: stuffed 0xff 0x00 turned into 0xff, an ATMOVE (0xff 0x06) noted, up to its end marker. */
interface Segment { data: Uint8Array; end: number; resets: boolean; moves: { line: number; tx: number }[] }

function readSegment(b: Uint8Array, from: number): Segment | null {
    const out: number[] = [];
    const moves: { line: number; tx: number }[] = [];
    let p = from;
    while (p < b.length) {
        const v = b[p];
        if (v !== 0xff) {
            out.push(v);
            p++;
            continue;
        }
        const m = b[p + 1];
        if (m === 0x00) {
            out.push(0xff);
            p += 2;
        } else if (m === 0x02 || m === 0x03) {
            return { data: Uint8Array.from(out), end: p + 2, resets: m === 0x03, moves };
        } else if (m === 0x06) {
            moves.push({ line: be32(b, p + 2), tx: (b[p + 6] << 24) >> 24 });
            p += 8;
        } else if (m === 0x07 || m === 0x05) {
            p += 2 + 4; // comment (skipped by its length below) or new length: 4-byte value
            if (m === 0x07) p += be32(b, p - 4);
        } else return null; // ABORT or unknown
    }
    return out.length ? { data: Uint8Array.from(out), end: b.length, resets: false, moves } : null;
}


/** The 6912-entry lookup the decoder indexes, built from the packed DPTABLE (T.82 figure 13). */
function unpackDpTable(packed: Uint8Array): Uint8Array {
    const out = new Uint8Array(6912);
    const trans = [
        [1, 0, 3, 2, 7, 6, 5, 4],
        [1, 0, 3, 2, 8, 7, 6, 5, 4],
        [1, 0, 3, 2, 10, 9, 8, 7, 6, 5, 4],
        [1, 0, 3, 2, 11, 10, 9, 8, 7, 6, 5, 4],
    ];
    const parts: [number, number][] = [[0, 256], [256, 512], [768, 2048], [2816, 4096]];
    parts.forEach(([offset, len], t) => {
        for (let i = 0; i < len; i++) {
            let k = 0;
            for (let j = 0; i >> j; j++) k |= ((i >> j) & 1) << trans[t][j];
            out[k + offset] = (packed[(i + offset) >> 2] >> ((3 - (i & 3)) << 1)) & 3;
        }
    });
    return out;
}

let defaultDpTable: Uint8Array | null = null;
const defaultDp = (): Uint8Array => {
    if (!defaultDpTable) {
        const bin = atob(DPTABLE_B64);
        defaultDpTable = unpackDpTable(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    }
    return defaultDpTable;
};

interface Layer { w: number; h: number; stride: number; img: Uint8Array }

const PAD = 8;
const newLayer = (w: number, h: number): Layer => ({ w, h, stride: w + 2 * PAD, img: new Uint8Array((h + 4) * (w + 2 * PAD)) });
/** Offset of the first pixel of row y (rows -2 .. h+1 exist, as zeros outside the picture). */
const rowAt = (l: Layer, y: number) => (y + 2) * l.stride + PAD;

interface LayerState {
    qm: QmDecoder;
    lntp: number;
    resetPrev: boolean;
}

const TPDCX = 0xc3f;

export function decodeJbig(b: Uint8Array): JbigImage {
    if (b.length < 20) throw new Error('JBIG: the header is cut short');
    const dl = b[0];
    const d = b[1];
    const planes = b[2];
    const xd = be32(b, 4);
    const yd = be32(b, 8);
    const l0 = be32(b, 12);
    const mx = b[16];
    const order = b[18];
    const options = b[19];
    if (b[1] < b[0] || b[3] !== 0 || xd === 0 || yd === 0 || yd === 0xffffffff || l0 === 0 || planes === 0) throw new Error('JBIG: not a valid header');
    if (dl !== 0) throw new Error('JBIG: the stream does not start at the lowest layer');
    if (d > 20) throw new Error('JBIG: too many layers');
    if (planes !== 1) throw new Error(`JBIG: ${planes} bit planes (only a one-plane image is drawn)`);
    if (order & 0x08) throw new Error('JBIG: high-to-low layer order is not supported');
    if (xd * yd > MAX_PIXELS) throw new Error('JBIG: the image is too large');
    const stripes = Math.ceil(yd / (l0 * 2 ** d));
    const twoLine = (options & 0x40) !== 0;
    const tpbon = (options & 0x08) !== 0;
    const tpdon = (options & 0x10) !== 0;
    const dpon = (options & 0x04) !== 0;
    // Order of the stripes and layers in the file (one plane): stripe-major when the stripe loop is outer.
    const iindex = [[2, 1, 0], [-1, -1, -1], [2, 0, 1], [1, 0, 2], [0, 2, 1], [1, 2, 0], [0, 1, 2], [-1, -1, -1]][order & 7];
    if (iindex[0] < 0) throw new Error('JBIG: unsupported SDE order');
    const stripeOuter = iindex[0] < iindex[1];
    const layerCount = d + 1;
    let p = 20;
    let dp = defaultDp();
    if ((options & 0x07) === 0x06) {
        if (p + 1728 > b.length) throw new Error('JBIG: the prediction table is cut short');
        dp = unpackDpTable(b.subarray(p, p + 1728));
        p += 1728;
    }

    const layers: Layer[] = [];
    for (let l = 0; l <= d; l++) layers.push(newLayer(ceilHalf(xd, d - l), ceilHalf(yd, d - l)));
    const states: LayerState[] = layers.map(() => ({ qm: new QmDecoder(new Uint8Array(0)), lntp: 1, resetPrev: true }));

    let done = 0;
    for (let sde = 0; sde < stripes * layerCount; sde++) {
        const seg = readSegment(b, p);
        if (!seg) break;
        p = seg.end;
        const stripe = stripeOuter ? Math.floor(sde / layerCount) : sde % stripes;
        const layer = stripeOuter ? sde % layerCount : Math.floor(sde / stripes);
        const st = states[layer];
        const cur = layers[layer];
        const low = layer > 0 ? layers[layer - 1] : null;
        st.qm.restart(seg.data, stripe > 0 && !st.resetPrev);
        if (stripe === 0 || st.resetPrev) st.lntp = 1;
        const { qm } = st;
        const hl = l0 * 2 ** layer;
        const y0 = stripe * hl;
        const yEnd = Math.min(y0 + hl, cur.h);
        const prevStripeUsable = stripe > 0 && !st.resetPrev;
        let tx = stripe === 0 || st.resetPrev ? 0 : (st as LayerState & { tx?: number }).tx ?? 0;
        let pseudo = true;
        for (let y = y0; y < yEnd; y++) {
            for (const m of seg.moves) if (m.line === y - y0) tx = Math.max(0, Math.min(m.tx, mx));
            const rc = rowAt(cur, y);
            const have1 = y - 1 >= y0 || (y - 1 >= 0 && prevStripeUsable);
            const have2 = y - 2 >= y0 || (y - 2 >= 0 && prevStripeUsable);
            const r1 = have1 ? rowAt(cur, y - 1) : -1;
            const r2 = have2 ? rowAt(cur, y - 2) : -1;
            const img = cur.img;
            if (!low) {
                if (tpbon && pseudo) {
                    const s = qm.decode(twoLine ? TPB2CX : TPB3CX);
                    st.lntp = 1 - (s ^ st.lntp);
                    if (st.lntp === 0) {
                        if (r1 >= 0) img.copyWithin(rc - PAD, r1 - PAD, r1 - PAD + cur.stride);
                        continue;
                    }
                }
                for (let x = 0; x < cur.w; x++) {
                    const u1 = (k: number) => (r1 < 0 ? 0 : img[r1 + x + k]);
                    const u2 = (k: number) => (r2 < 0 ? 0 : img[r2 + x + k]);
                    const a = tx === 0 || tx > x ? 0 : img[rc + x - tx];
                    let cx: number;
                    if (twoLine) {
                        cx = img[rc + x - 1] | (img[rc + x - 2] << 1) | (img[rc + x - 3] << 2) | (img[rc + x - 4] << 3)
                            | ((tx ? a : u1(2)) << 4) | (u1(1) << 5) | (u1(0) << 6) | (u1(-1) << 7) | (u1(-2) << 8) | (u1(-3) << 9);
                    } else {
                        cx = img[rc + x - 1] | (img[rc + x - 2] << 1)
                            | ((tx ? a : u1(2)) << 2) | (u1(1) << 3) | (u1(0) << 4) | (u1(-1) << 5) | (u1(-2) << 6)
                            | (u2(1) << 7) | (u2(0) << 8) | (u2(-1) << 9);
                    }
                    img[rc + x] = qm.decode(cx);
                }
                pseudo = true;
                continue;
            }
            // Differential layer: the layer below supplies a 3 x 3 neighbourhood of the pixel's parent.
            const ly = y >> 1;
            const lowStripeStart = (stripe * hl) >> 1;
            const lAbove = ly - 1 >= lowStripeStart || (ly - 1 >= 0 && prevStripeUsable) ? rowAt(low, ly - 1) : -1;
            const lRow = rowAt(low, ly);
            const lastLowRow = ly - lowStripeStart >= (hl >> 1) - 1 || ly >= low.h - 1;
            const lBelow = lastLowRow ? lRow : rowAt(low, ly + 1);
            const li = low.img;
            if (tpdon && pseudo) st.lntp = qm.decode(TPDCX);
            pseudo = false;
            const odd = y & 1;
            for (let x = 0; x < cur.w; x++) {
                const X = x >> 1;
                const L = (row: number, dc: number) => (row < 0 ? 0 : li[row + X + dc]);
                if ((x & 1) === 0 && st.lntp === 0) {
                    const c9 = (L(lAbove, -1) << 2) | (L(lAbove, 0) << 1) | L(lAbove, 1)
                        | (L(lRow, -1) << 5) | (L(lRow, 0) << 4) | (L(lRow, 1) << 3)
                        | (L(lBelow, -1) << 8) | (L(lBelow, 0) << 7) | (L(lBelow, 1) << 6);
                    if (c9 === 0 || c9 === 0x1ff) {
                        img[rc + x] = c9 & 1;
                        if (x + 1 < cur.w) img[rc + x + 1] = c9 & 1;
                        x++;
                        // The skipped pair also ends the odd pixel's turn; nothing is read from it.
                        continue;
                    }
                }
                const H = (dy: number, dx: number) => {
                    const row = dy === 0 ? rc : dy === -1 ? r1 : r2;
                    return row < 0 ? 0 : img[row + x + dx];
                };
                let pix = 2;
                if (dpon) {
                    const lowBits = L(lAbove, 0) | (L(lAbove, -1) << 1) | (L(lRow, 0) << 2) | (L(lRow, -1) << 3);
                    if (!odd) {
                        pix = (x & 1) === 0
                            ? dp[lowBits | (H(0, -1) << 4) | (H(-1, 1) << 5) | (H(-1, 0) << 6) | (H(-1, -1) << 7)]
                            : dp[256 + (lowBits | (H(0, -1) << 4) | (H(0, -2) << 5) | (H(-1, 0) << 6) | (H(-1, -1) << 7) | (H(-1, -2) << 8))];
                    } else {
                        pix = (x & 1) === 0
                            ? dp[768 + (lowBits | (H(0, -1) << 4) | (H(-1, 1) << 5) | (H(-1, 0) << 6) | (H(-1, -1) << 7) | (H(-2, 1) << 8) | (H(-2, 0) << 9) | (H(-2, -1) << 10))]
                            : dp[2816 + (lowBits | (H(0, -1) << 4) | (H(0, -2) << 5) | (H(-1, 0) << 6) | (H(-1, -1) << 7) | (H(-1, -2) << 8) | (H(-2, 0) << 9) | (H(-2, -1) << 10) | (H(-2, -2) << 11))];
                    }
                }
                if (pix & 2) {
                    let cx = H(0, -1) | (H(0, -2) << 1) | (H(-1, 1) << 2) | (H(-1, 0) << 3) | (H(-2, 0) << 5);
                    cx |= (tx ? (x - tx >= -PAD ? img[rc + x - tx] : 0) : H(-1, -1)) << 4;
                    if (x & 1) cx |= (L(lRow, 1) << 6) | (L(lRow, 0) << 7) | (L(lBelow, 1) << 8) | (L(lBelow, 0) << 9) | (1 << 10);
                    else cx |= (L(lRow, 0) << 6) | (L(lRow, -1) << 7) | (L(lBelow, 0) << 8) | (L(lBelow, -1) << 9);
                    cx |= odd << 11;
                    pix = qm.decode(cx);
                }
                img[rc + x] = pix;
            }
            if (odd) pseudo = true;
        }
        st.resetPrev = seg.resets;
        (st as LayerState & { tx?: number }).tx = tx;
        done++;
    }
    if (done === 0) throw new Error('JBIG: no image data');
    const top = layers[d];
    const pixels = new Uint8Array(top.w * top.h);
    for (let y = 0; y < top.h; y++) pixels.set(top.img.subarray(rowAt(top, y), rowAt(top, y) + top.w), y * top.w);
    const flags: string[] = [];
    if (tpbon) flags.push('TPBON');
    if (tpdon) flags.push('TPDON');
    if (dpon) flags.push('DPON');
    if (twoLine) flags.push('LRLTWO');
    return { width: top.w, height: top.h, pixels, layers: layerCount, planes, stripes, options: flags };
}

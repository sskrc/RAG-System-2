import { husExpand } from './husLzh';
import { CHARTS, DEFAULT_THREADS, chartColor } from './palette';

// Machine embroidery files: a list of needle penetrations and commands.
//   DST (Tajima), EXP (Melco), JEF (Janome), SEW (Janome), XXX (Singer),
//   PES / PEC (Brother; the PEC block is what is read), VP3 (Pfaff / Husqvarna),
//   HUS / VIP (Husqvarna Viking; three compressed streams: command, x, y), SHV (Husqvarna Viking).
// Positions are in tenths of a millimetre, y down.

export const STITCH = 0;
export const JUMP = 1;
const TRIM = 2;
const COLOR_CHANGE = 3;

export interface Embroidery {
    format: string;
    name: string;
    xs: number[];
    ys: number[];
    kinds: number[];
    /** The thread (index into `threads`) in use at each entry. */
    thread: number[];
    /** One colour per colour block, `#rrggbb`. */
    threads: string[];
    stitchCount: number;
    colorChanges: number;
    jumps: number;
    trims: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    meta: Array<[string, string]>;
}

class Builder {
    x = 0;
    y = 0;
    block = 0;
    xs: number[] = [];
    ys: number[] = [];
    kinds: number[] = [];
    thread: number[] = [];
    colors: Array<string | null> = [];
    meta: Array<[string, string]> = [];
    name = '';

    private push(kind: number) {
        this.xs.push(this.x);
        this.ys.push(this.y);
        this.kinds.push(kind);
        this.thread.push(this.block);
    }

    stitch(dx: number, dy: number) { this.x += dx; this.y += dy; this.push(STITCH); }
    move(dx: number, dy: number) { this.x += dx; this.y += dy; this.push(JUMP); }
    moveAbs(x: number, y: number) { this.x = x; this.y = y; this.push(JUMP); }
    trim() { this.push(TRIM); }
    colorChange(dx = 0, dy = 0) {
        this.x += dx; this.y += dy;
        this.push(COLOR_CHANGE);
        this.block++;
    }

    finish(format: string): Embroidery {
        let stitchCount = 0;
        let jumps = 0;
        let trims = 0;
        let colorChanges = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < this.kinds.length; i++) {
            const k = this.kinds[i];
            if (k === STITCH) {
                stitchCount++;
                if (this.xs[i] < minX) minX = this.xs[i];
                if (this.xs[i] > maxX) maxX = this.xs[i];
                if (this.ys[i] < minY) minY = this.ys[i];
                if (this.ys[i] > maxY) maxY = this.ys[i];
            } else if (k === JUMP) jumps++;
            else if (k === TRIM) trims++;
            else if (k === COLOR_CHANGE) colorChanges++;
        }
        if (stitchCount === 0) throw new Error('empty');
        const blocks = this.block + 1;
        const threads: string[] = [];
        for (let i = 0; i < blocks; i++) threads.push(this.colors[i] ?? DEFAULT_THREADS[i % DEFAULT_THREADS.length]);
        return {
            format, name: this.name, xs: this.xs, ys: this.ys, kinds: this.kinds, thread: this.thread, threads,
            stitchCount, colorChanges, jumps, trims, minX, minY, maxX, maxY, meta: this.meta,
        };
    }
}

const s8 = (b: number) => (b > 127 ? b - 256 : b);
const MAX_STITCHES = 3_000_000;

// ---- DST -------------------------------------------------------------------------

const bit = (b: number, pos: number) => (b >> pos) & 1;

function dstDx(b0: number, b1: number, b2: number): number {
    return bit(b2, 2) * 81 - bit(b2, 3) * 81 + bit(b1, 2) * 27 - bit(b1, 3) * 27 + bit(b0, 2) * 9 - bit(b0, 3) * 9
        + bit(b1, 0) * 3 - bit(b1, 1) * 3 + bit(b0, 0) - bit(b0, 1);
}

function dstDy(b0: number, b1: number, b2: number): number {
    return -(bit(b2, 5) * 81 - bit(b2, 4) * 81 + bit(b1, 5) * 27 - bit(b1, 4) * 27 + bit(b0, 5) * 9 - bit(b0, 4) * 9
        + bit(b1, 7) * 3 - bit(b1, 6) * 3 + bit(b0, 7) - bit(b0, 6));
}

function readDst(d: Uint8Array): Embroidery {
    const b = new Builder();
    const header = new TextDecoder('latin1').decode(d.subarray(0, 512));
    for (const line of header.split(/[\r\n]/)) {
        const m = /^([A-Za-z+-]{2}[XY]?):\s*(.*?)\s*$/.exec(line);
        if (!m || m[2] === '') continue;
        if (m[1] === 'LA') b.name = m[2];
        else if (['AU', 'CP'].includes(m[1])) b.meta.push([m[1], m[2]]);
    }
    for (let i = 512; i + 2 < d.length && b.xs.length < MAX_STITCHES; i += 3) {
        const [b0, b1, b2] = [d[i], d[i + 1], d[i + 2]];
        const dx = dstDx(b0, b1, b2);
        const dy = dstDy(b0, b1, b2);
        if ((b2 & 0xf3) === 0xf3) break;
        if ((b2 & 0xc3) === 0xc3) b.colorChange(dx, dy);
        else if ((b2 & 0x43) === 0x43) continue; // sequin mode switch: no needle movement
        else if ((b2 & 0x83) === 0x83) b.move(dx, dy);
        else b.stitch(dx, dy);
    }
    return b.finish('DST');
}

// ---- EXP / JEF / SEW share the `0x80 control` shape --------------------------------

function readExp(d: Uint8Array): Embroidery {
    const b = new Builder();
    for (let i = 0; i + 1 < d.length && b.xs.length < MAX_STITCHES; i += 2) {
        if (d[i] !== 0x80) { b.stitch(s8(d[i]), -s8(d[i + 1])); continue; }
        const control = d[i + 1];
        if (i + 3 >= d.length) break;
        const x = s8(d[i + 2]);
        const y = -s8(d[i + 3]);
        i += 2;
        if (control === 0x80) b.trim();
        else if (control === 0x02) b.stitch(x, y);
        else if (control === 0x04) b.move(x, y);
        else if (control === 0x01) { b.colorChange(); if (x || y) b.move(x, y); }
        else break;
    }
    return b.finish('EXP');
}

const le32 = (d: Uint8Array, o: number) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
const le16 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8);
const be16 = (d: Uint8Array, o: number) => (d[o] << 8) | d[o + 1];
const be32 = (d: Uint8Array, o: number) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) | 0;

function readJef(d: Uint8Array): Embroidery {
    const b = new Builder();
    const offset = le32(d, 0);
    const count = Math.min(le32(d, 24), 200);
    for (let i = 0; i < count; i++) {
        const idx = Math.abs(le32(d, 116 + i * 4) | 0);
        b.colors.push(idx === 0 ? null : chartColor(CHARTS.jef, idx, i));
    }
    for (let i = offset; i + 1 < d.length && b.xs.length < MAX_STITCHES; i += 2) {
        if (d[i] !== 0x80) { b.stitch(s8(d[i]), -s8(d[i + 1])); continue; }
        const ctrl = d[i + 1];
        if (i + 3 >= d.length) break;
        const x = s8(d[i + 2]);
        const y = -s8(d[i + 3]);
        i += 2;
        if (ctrl === 0x02) b.move(x, y);
        else if (ctrl === 0x01) b.colorChange(0, 0);
        else break;
    }
    return b.finish('JEF');
}

function readSew(d: Uint8Array): Embroidery {
    const b = new Builder();
    const count = Math.min(le16(d, 0), 200);
    for (let i = 0; i < count; i++) b.colors.push(chartColor(CHARTS.sew, le16(d, 2 + i * 2), i));
    for (let i = 0x1d78; i + 1 < d.length && b.xs.length < MAX_STITCHES; i += 2) {
        if (d[i] !== 0x80) { b.stitch(s8(d[i]), -s8(d[i + 1])); continue; }
        const control = d[i + 1];
        if (i + 3 >= d.length) break;
        const x = s8(d[i + 2]);
        const y = -s8(d[i + 3]);
        i += 2;
        if (control & 1) b.colorChange();
        else if (control === 0x04 || control === 0x02) b.move(x, y);
        else if (control === 0x10) b.stitch(x, y);
        else break;
    }
    return b.finish('SEW');
}

// ---- XXX (Singer) ---------------------------------------------------------------------

function readXxx(d: Uint8Array): Embroidery {
    const b = new Builder();
    const colors = le16(d, 0x27);
    let i = 0x100;
    let end = d.length;
    while (i < d.length && b.xs.length < MAX_STITCHES) {
        const b1 = d[i++];
        if (b1 === 0x7d || b1 === 0x7e) {
            if (i + 3 >= d.length) break;
            const x = le16(d, i);
            const y = le16(d, i + 2);
            i += 4;
            b.move(x > 0x7fff ? x - 0x10000 : x, y > 0x7fff ? -(y - 0x10000) : -y);
            continue;
        }
        const b2 = d[i++];
        if (b1 !== 0x7f) { b.stitch(s8(b1), -s8(b2)); continue; }
        const b3 = d[i++];
        const b4 = d[i++];
        if (b2 === 0x01) b.move(s8(b3), -s8(b4));
        else if (b2 === 0x03) { b.trim(); if (s8(b3) || s8(b4)) b.move(s8(b3), -s8(b4)); }
        else if (b2 === 0x08 || (b2 >= 0x0a && b2 <= 0x17)) b.colorChange();
        else if (b2 === 0x7f || b2 === 0x18) { end = i; break; }
    }
    let p = end + 2;
    for (let c = 0; c < colors && p + 3 < d.length; c++, p += 4) {
        const rgb = be32(d, p) & 0xffffff;
        b.colors.push(`#${rgb.toString(16).padStart(6, '0')}`);
    }
    return b.finish('XXX');
}

// ---- SHV (Husqvarna Viking) --------------------------------------------------------------

/**
 * A 0x56-byte header text, the design's name, its size, a preview bitmap (half a byte per pixel, rows
 * paired), then the colour table (a stitch count and a chart code per colour) and the stitches: pairs of
 * signed bytes, with `80 01` followed by two big-endian words for a jump and `80 02` / `80 03` as markers.
 * A colour change falls where the stitch count of the colour is reached.
 */
function readShv(d: Uint8Array): Embroidery {
    const b = new Builder();
    if (d.length < 0x60) throw new Error('format');
    let p = 0x56;
    const nameLength = d[p++];
    b.name = new TextDecoder('latin1').decode(d.subarray(p, p + nameLength));
    p += nameLength;
    const width = d[p];
    const height = d[p + 1];
    p += 2 + 4 + Math.ceil(height / 2) * width;
    const colors = d[p++];
    p += 18;
    const counts: number[] = [];
    for (let c = 0; c < colors && p + 14 <= d.length; c++, p += 14) {
        counts.push(be32(d, p) >>> 0);
        b.colors.push(chartColor(CHARTS.shv, d[p + 4], c));
    }
    p -= 2;
    let inJump = false;
    let sinceStop = 0;
    let index = 0;
    let limit = counts[0] ?? 0;
    const s16 = (o: number) => { const v = be16(d, o); return v > 0x7fff ? v - 0x10000 : v; };
    while (p + 1 < d.length && b.xs.length < MAX_STITCHES) {
        const b0 = d[p++];
        const b1 = d[p++];
        if (sinceStop >= limit) {
            b.colorChange();
            sinceStop = 0;
            index++;
            limit = counts[index] ?? 0xffffffff;
        }
        if (b0 === 0x80) {
            sinceStop++;
            if (b1 === 3) continue;
            if (b1 === 2) { inJump = false; continue; }
            if (b1 === 1) {
                if (p + 4 > d.length) break;
                sinceStop += 2;
                b.move(s16(p), s16(p + 2));
                p += 4;
                inJump = true;
                continue;
            }
        }
        sinceStop++;
        if (inJump) b.move(s8(b0), s8(b1));
        else b.stitch(s8(b0), s8(b1));
    }
    return b.finish('SHV');
}

// ---- PEC / PES ---------------------------------------------------------------------------

const signed12 = (v: number) => { const x = v & 0xfff; return x > 0x7ff ? x - 0x1000 : x; };
const signed7 = (v: number) => (v > 63 ? v - 128 : v);

function readPecBlock(d: Uint8Array, start: number, b: Builder) {
    // From "LA:" : label, graphic size, the colour table, then the stitches.
    let p = start + 3;
    const label = new TextDecoder('latin1').decode(d.subarray(p, p + 16)).trim();
    if (label) b.name = label;
    p += 16 + 0xf + 2 + 0xc;
    const changes = d[p++];
    const count = changes + 1;
    for (let i = 0; i < count; i++) b.colors.push(chartColor(CHARTS.pec, d[p + i], i));
    p += count + (0x1d0 - changes);
    // The stitch block length (3 bytes), then 0x0B bytes of block header.
    p += 3 + 0x0b;
    while (p + 1 < d.length && b.xs.length < MAX_STITCHES) {
        const v1 = d[p++];
        let v2 = d[p++];
        if (v1 === 0xff && v2 === 0x00) break;
        if (v1 === 0xfe && v2 === 0xb0) { p++; b.colorChange(0, 0); continue; }
        let jump = false;
        let trim = false;
        let x: number;
        let y: number;
        if (v1 & 0x80) {
            if (v1 & 0x20) trim = true;
            if (v1 & 0x10) jump = true;
            x = signed12((v1 << 8) | v2);
            if (p >= d.length) break;
            v2 = d[p++];
        } else {
            x = signed7(v1);
        }
        if (v2 & 0x80) {
            if (v2 & 0x20) trim = true;
            if (v2 & 0x10) jump = true;
            if (p >= d.length) break;
            y = signed12((v2 << 8) | d[p++]);
        } else {
            y = signed7(v2);
        }
        if (jump) b.move(x, y);
        else if (trim) { b.trim(); b.move(x, y); }
        else b.stitch(x, y);
    }
}

function readPec(d: Uint8Array, format: 'PES' | 'PEC'): Embroidery {
    const b = new Builder();
    const magic = new TextDecoder('latin1').decode(d.subarray(0, 8));
    let start: number;
    if (magic === '#PEC0001') start = 8;
    else if (magic.startsWith('#PES')) {
        start = le32(d, 8);
        b.meta.push(['version', `${magic.slice(4, 6)}.${magic.slice(6)}`.replace(/^0/, '')]);
    } else throw new Error('format');
    if (start <= 0 || start >= d.length) throw new Error('format');
    readPecBlock(d, start, b);
    return b.finish(format);
}

// ---- VP3 ---------------------------------------------------------------------------------

function readVp3(d: Uint8Array): Embroidery {
    const b = new Builder();
    let p = 6;
    const skipString = () => { p += 2 + be16(d, p); };
    skipString();
    p += 7;
    skipString();
    p += 32;
    const cx = be32(d, p) / 100;
    const cy = -(be32(d, p + 4) / 100);
    p += 8;
    p += 27;
    skipString();
    p += 24;
    skipString();
    const colors = be16(d, p);
    p += 2;
    for (let i = 0; i < Math.min(colors, 500); i++) {
        p += 3;
        const next = be32(d, p);
        p += 4;
        const blockEnd = p + next;
        const ax = be32(d, p) / 100 + cx;
        const ay = -(be32(d, p + 4) / 100) + cy;
        p += 8;
        if (ax !== 0 && ay !== 0) b.moveAbs(ax, ay);
        const parts = d[p];
        p += 2;
        let rgb = 0;
        for (let k = 0; k < parts; k++) { rgb = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2]; p += 3 + 1 + 2; }
        p += 2;
        for (let k = 0; k < 3; k++) { const len = be16(d, p); p += 2 + len; }
        b.colors.push(`#${rgb.toString(16).padStart(6, '0')}`);
        p += 15;
        p += 3;
        while (p + 1 < blockEnd && p + 1 < d.length && b.xs.length < MAX_STITCHES) {
            const x = d[p];
            const y = d[p + 1];
            p += 2;
            if (x !== 0x80) { b.stitch(s8(x), s8(y)); continue; }
            if (y === 0x01) {
                const sx = be16(d, p);
                const sy = be16(d, p + 2);
                p += 6;
                b.stitch(sx > 0x7fff ? sx - 0x10000 : sx, sy > 0x7fff ? sy - 0x10000 : sy);
            } else if (y === 0x03) b.trim();
        }
        p = blockEnd;
        if (i + 1 < colors) b.colorChange();
    }
    return b.finish('VP3');
}

// Husqvarna VIP scrambles its colour table with this key (the same for every file).
const VIP_KEY = [
    0x2e, 0x82, 0xe4, 0x6f, 0x38, 0xa9, 0xdc, 0xc6, 0x7b, 0xb6, 0x28, 0xac, 0xfd, 0xaa, 0x8a, 0x4e,
    0x76, 0x2e, 0xf0, 0xe4, 0x25, 0x1b, 0x8a, 0x68, 0x4e, 0x92, 0xb9, 0xb4, 0x95, 0xf0, 0x3e, 0xef,
    0xf7, 0x40, 0x24, 0x18, 0x39, 0x31, 0xbb, 0xe1, 0x53, 0xa8, 0x1f, 0xb1, 0x3a, 0x07, 0xfb, 0xcb,
    0xe6, 0x00, 0x81, 0x50, 0x0e, 0x40, 0xe1, 0x2c, 0x73, 0x50, 0x0d, 0x91, 0xd6, 0x0a, 0x5d, 0xd6,
    0x8b, 0xb8, 0x62, 0xae, 0x47, 0x00, 0x53, 0x5a, 0xb7, 0x80, 0xaa, 0x28, 0xf7, 0x5d, 0x70, 0x5e,
    0x2c, 0x0b, 0x98, 0xe3, 0xa0, 0x98, 0x60, 0x47, 0x89, 0x9b, 0x82, 0xfb, 0x40, 0xc9, 0xb4, 0x00,
    0x0e, 0x68, 0x6a, 0x1e, 0x09, 0x85, 0xc0, 0x53, 0x81, 0xd1, 0x98, 0x89, 0xaf, 0xe8, 0x85, 0x4f,
    0xe3, 0x69, 0x89, 0x03, 0xa1, 0x2e, 0x8f, 0xcf, 0xed, 0x91, 0x9f, 0x58, 0x1e, 0xd6, 0x84, 0x3c,
    0x09, 0x27, 0xbd, 0xf4, 0xc3, 0x90, 0xc0, 0x51, 0x1b, 0x2b, 0x63, 0xbc, 0xb9, 0x3d, 0x40, 0x4d,
    0x62, 0x6f, 0xe0, 0x8c, 0xf5, 0x5d, 0x08, 0xfd, 0x3d, 0x50, 0x36, 0xd7, 0xc9, 0xc9, 0x43, 0xe4,
    0x2d, 0xcb, 0x95, 0xb6, 0xf4, 0x0d, 0xea, 0xc2, 0xfd, 0x66, 0x3f, 0x5e, 0xbd, 0x69, 0x06, 0x2a,
    0x03, 0x19, 0x47, 0x2b, 0xdf, 0x38, 0xea, 0x4f, 0x80, 0x49, 0x95, 0xb2, 0xd6, 0xf9, 0x9a, 0x75,
    0xf4, 0xd8, 0x9b, 0x1d, 0xb0, 0xa4, 0x69, 0xdb, 0xa9, 0x21, 0x79, 0x6f, 0xd8, 0xde, 0x33, 0xfe,
    0x9f, 0x04, 0xe5, 0x9a, 0x6b, 0x9b, 0x73, 0x83, 0x62, 0x7c, 0xb9, 0x66, 0x76, 0xf2, 0x5b, 0xc9,
    0x5e, 0xfc, 0x74, 0xaa, 0x6c, 0xf1, 0xcd, 0x93, 0xce, 0xe9, 0x80, 0x53, 0x03, 0x3b, 0x97, 0x4b,
    0x39, 0x76, 0xc2, 0xc1, 0x56, 0xcb, 0x70, 0xfd, 0x3b, 0x3e, 0x52, 0x57, 0x81, 0x5d, 0x56, 0x8d,
    0x51, 0x90, 0xd4, 0x76, 0xd7, 0xd5, 0x16, 0x02, 0x6d, 0xf2, 0x4d, 0xe1, 0x0e, 0x96, 0x4f, 0xa1,
    0x3a, 0xa0, 0x60, 0x59, 0x64, 0x04, 0x1a, 0xe4, 0x67, 0xb6, 0xed, 0x3f, 0x74, 0x20, 0x55, 0x1f,
    0xfb, 0x23, 0x92, 0x91, 0x53, 0xc8, 0x65, 0xab, 0x9d, 0x51, 0xd6, 0x73, 0xde, 0x01, 0xb1, 0x80,
    0xb7, 0xc0, 0xd6, 0x80, 0x1c, 0x2e, 0x3c, 0x83, 0x63, 0xee, 0xbc, 0x33, 0x25, 0xe2, 0x0e, 0x7a,
    0x67, 0xde, 0x3f, 0x71, 0x14, 0x49, 0x9c, 0x92, 0x93, 0x0d, 0x26, 0x9a, 0x0e, 0xda, 0xed, 0x6f,
    0xa4, 0x89, 0x0c, 0x1b, 0xf0, 0xa1, 0xdf, 0xe1, 0x9e, 0x3c, 0x04, 0x78, 0xe4, 0xab, 0x6d, 0xff,
    0x9c, 0xaf, 0xca, 0xc7, 0x88, 0x17, 0x9c, 0xe5, 0xb7, 0x33, 0x6d, 0xdc, 0xed, 0x8f, 0x6c, 0x18,
    0x1d, 0x71, 0x06, 0xb1, 0xc5, 0xe2, 0xcf, 0x13, 0x77, 0x81, 0xc5, 0xb7, 0x0a, 0x14, 0x0a, 0x6b,
    0x40, 0x26, 0xa0, 0x88, 0xd1, 0x62, 0x6a, 0xb3, 0x50, 0x12, 0xb9, 0x9b, 0xb5, 0x83, 0x9b, 0x37,
];

/** HUS and VIP share the layout of the three streams: a command byte, and a signed dx and dy per stitch. */
function readHusFamily(d: Uint8Array, vip: boolean): Embroidery {
    const b = new Builder();
    if (d.length < 46) throw new Error('format');
    const stitches = le32(d, 4);
    const colors = le32(d, 8);
    const commandAt = le32(d, 20);
    const xAt = le32(d, 24);
    const yAt = le32(d, 28);
    if (colors > 1000 || !(commandAt < xAt && xAt < yAt && yAt <= d.length) || stitches < 1 || stitches > MAX_STITCHES) throw new Error('format');
    if (vip) {
        // the colours follow the header, four bytes each (r, g, b, unknown), chained with the previous byte
        let prev = 0;
        for (let i = 0; i < colors * 4 && 46 + i < d.length; i++) {
            const raw = d[46 + i];
            const v = (raw ^ VIP_KEY[i % VIP_KEY.length] ^ prev) & 0xff;
            prev = raw;
            if (i % 4 < 3) {
                if (i % 4 === 0) b.colors.push('#');
                b.colors[b.colors.length - 1] += v.toString(16).padStart(2, '0');
            }
        }
    } else {
        for (let i = 0; i < colors && 42 + i * 2 + 1 < d.length; i++) b.colors.push(chartColor(CHARTS.hus, le16(d, 42 + i * 2), i));
    }
    const commands = husExpand(d.subarray(commandAt, xAt), stitches);
    const xs = husExpand(d.subarray(xAt, yAt), stitches);
    const ys = husExpand(d.subarray(yAt), stitches);
    const n = Math.min(commands.length, xs.length, ys.length);
    for (let i = 0; i < n; i++) {
        const c = commands[i];
        const x = s8(xs[i]);
        const y = -s8(ys[i]);
        if (c === 0x80) b.stitch(x, y);
        else if (c === 0x81) b.move(x, y);
        else if (c === 0x84) b.colorChange(x, y);
        else if (c === 0x88) { if (x || y) b.move(x, y); b.trim(); }
        else if (c === 0x90) break;
        else if (vip) b.stitch(x, y); // VIP reads unknown commands as plain stitches
        else break;
    }
    return b.finish(vip ? 'VIP' : 'HUS');
}

export function parseEmbroidery(d: Uint8Array, filename: string): Embroidery {
    const ext = filename.toLowerCase().replace(/^.*\./, '');
    switch (ext) {
        case 'dst': return readDst(d);
        case 'exp': return readExp(d);
        case 'jef': return readJef(d);
        case 'sew': return readSew(d);
        case 'xxx': return readXxx(d);
        case 'shv': return readShv(d);
        case 'pes': return readPec(d, 'PES');
        case 'pec': return readPec(d, 'PEC');
        case 'vp3': return readVp3(d);
        case 'hus': return readHusFamily(d, false);
        case 'vip': return readHusFamily(d, true);
        default: throw new Error('format');
    }
}

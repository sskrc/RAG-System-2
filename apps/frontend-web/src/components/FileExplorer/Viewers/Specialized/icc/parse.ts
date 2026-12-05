// ICC colour profiles (.icc .icm): the header, the tag table, the texts, the
// colorants and the tone curves.

export type Xyz = [number, number, number];

export interface IccTag { sig: string; type: string; offset: number; size: number; summary: string }

export interface ToneCurve {
    sig: string;
    kind: 'identity' | 'gamma' | 'table' | 'parametric';
    /** The curve sampled at SAMPLES + 1 evenly spaced inputs from 0 to 1. */
    samples: number[];
    /** The exponent that matches the curve at its middle (a fit for table curves). */
    gamma: number;
}

export interface IccProfile {
    size: number;
    version: string;
    profileClass: string;
    colorSpace: string;
    pcs: string;
    created: string;
    cmm: string;
    platform: string;
    manufacturer: string;
    model: string;
    intent: string;
    illuminant: Xyz;
    creator: string;
    flags: string[];
    tags: IccTag[];
    description: string;
    copyright: string;
    deviceMfg: string;
    deviceModel: string;
    whitePoint: Xyz | null;
    primaries: [Xyz, Xyz, Xyz] | null;
    curves: ToneCurve[];
}

const SAMPLES = 64;
const MAX_TAGS = 512;

const CLASSES: Record<string, string> = {
    scnr: 'Input (scanner / camera)', mntr: 'Display (monitor)', prtr: 'Output (printer)', link: 'Device link',
    spac: 'Color space conversion', abst: 'Abstract', nmcl: 'Named colors',
};
const INTENTS = ['Perceptual', 'Relative colorimetric', 'Saturation', 'Absolute colorimetric'];
const PLATFORMS: Record<string, string> = { APPL: 'Apple', MSFT: 'Microsoft', SGI: 'SGI', SUNW: 'Sun', 'ADBE': 'Adobe' };

const sig = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]).replace(/[^\x20-\x7e]/g, '?');

const isIcc = (b: Uint8Array): boolean => b.length >= 132 && sig(b, 36) === 'acsp';

const s15 = (dv: DataView, o: number) => dv.getInt32(o, false) / 65536;

const readText = (b: Uint8Array, dv: DataView, off: number, size: number): string => {
    if (off + 8 > b.length) return '';
    const type = sig(b, off);
    const end = Math.min(b.length, off + size);
    if (type === 'desc') {
        const n = dv.getUint32(off + 8, false);
        return new TextDecoder('latin1').decode(b.subarray(off + 12, Math.min(end, off + 12 + n))).replace(/\0+$/, '');
    }
    if (type === 'mluc') {
        const count = dv.getUint32(off + 8, false), recSize = dv.getUint32(off + 12, false);
        let pick = off + 16;
        for (let i = 0; i < Math.min(count, 64); i++) {
            const r = off + 16 + i * recSize;
            if (r + 12 > end) break;
            if (sig(b, r).startsWith('en')) { pick = r; break; }
        }
        if (pick + 12 > end) return '';
        const len = dv.getUint32(pick + 4, false), o = off + dv.getUint32(pick + 8, false);
        let s = '';
        for (let i = 0; i + 1 < len && o + i + 2 <= end; i += 2) s += String.fromCharCode(dv.getUint16(o + i, false));
        return s;
    }
    if (type === 'text') return new TextDecoder('latin1').decode(b.subarray(off + 8, end)).replace(/\0+$/, '');
    return '';
};

const readXyz = (dv: DataView, off: number, size: number, len: number): Xyz | null =>
    off + 20 <= len && size >= 20 ? [s15(dv, off + 8), s15(dv, off + 12), s15(dv, off + 16)] : null;

const parametric = (fn: number, p: number[], x: number): number => {
    const [g, a, b, c, d, e, f] = p;
    const pw = (v: number) => (v <= 0 ? 0 : Math.pow(v, g));
    switch (fn) {
        case 0: return pw(x);
        case 1: return x >= -b / a ? pw(a * x + b) : 0;
        case 2: return x >= -b / a ? pw(a * x + b) + c : c;
        case 3: return x >= d ? pw(a * x + b) : c * x;
        default: return x >= d ? pw(a * x + b) + e : c * x + f;
    }
};

const readCurve = (b: Uint8Array, dv: DataView, off: number, size: number, name: string): ToneCurve | null => {
    if (off + 12 > b.length) return null;
    const type = sig(b, off);
    let fn: (x: number) => number;
    let kind: ToneCurve['kind'];
    if (type === 'curv') {
        const n = dv.getUint32(off + 8, false);
        if (n === 0) { fn = (x) => x; kind = 'identity'; } else if (n === 1) {
            const g = dv.getUint16(off + 12, false) / 256;
            fn = (x) => Math.pow(x, g); kind = 'gamma';
        } else {
            const count = Math.min(n, Math.floor((Math.min(b.length, off + size) - off - 12) / 2));
            if (count < 2) return null;
            const table = Array.from({ length: count }, (_, i) => dv.getUint16(off + 12 + i * 2, false) / 65535);
            fn = (x) => { const t = x * (count - 1), i = Math.min(count - 2, Math.floor(t)); return table[i] + (table[i + 1] - table[i]) * (t - i); };
            kind = 'table';
        }
    } else if (type === 'para') {
        const f = dv.getUint16(off + 8, false);
        const counts = [1, 3, 4, 5, 7];
        if (f > 4 || off + 12 + counts[f] * 4 > b.length) return null;
        const p = Array.from({ length: counts[f] }, (_, i) => s15(dv, off + 12 + i * 4));
        fn = (x) => parametric(f, p, x); kind = 'parametric';
    } else return null;
    const samples = Array.from({ length: SAMPLES + 1 }, (_, i) => Math.min(1, Math.max(0, fn(i / SAMPLES))));
    const mid = fn(0.5);
    return { sig: name, kind, samples, gamma: mid > 0 && mid < 1 ? Math.log(mid) / Math.log(0.5) : 0 };
};

export const parseIcc = (b: Uint8Array): IccProfile => {
    if (!isIcc(b)) throw new Error('not an ICC profile');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const yr = dv.getUint16(24, false), mo = dv.getUint16(26, false), da = dv.getUint16(28, false);
    const hh = dv.getUint16(30, false), mi = dv.getUint16(32, false), ss = dv.getUint16(34, false);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const flagsWord = dv.getUint32(44, false);
    const count = Math.min(dv.getUint32(128, false), MAX_TAGS, Math.floor((b.length - 132) / 12));
    const tags: IccTag[] = [];
    const byName = new Map<string, IccTag>();
    for (let i = 0; i < count; i++) {
        const o = 132 + i * 12;
        const t: IccTag = { sig: sig(b, o), type: '', offset: dv.getUint32(o + 4, false), size: dv.getUint32(o + 8, false), summary: '' };
        if (t.offset + 8 <= b.length) {
            t.type = sig(b, t.offset);
            if (['desc', 'mluc', 'text'].includes(t.type)) t.summary = readText(b, dv, t.offset, t.size).slice(0, 80);
            else if (t.type === 'XYZ ') { const x = readXyz(dv, t.offset, t.size, b.length); if (x) t.summary = x.map((v) => v.toFixed(4)).join(', '); }
            else if (t.type === 'sig ' && t.offset + 12 <= b.length) t.summary = sig(b, t.offset + 8);
        }
        tags.push(t);
        if (!byName.has(t.sig)) byName.set(t.sig, t);
    }
    const text = (name: string) => { const t = byName.get(name); return t ? readText(b, dv, t.offset, t.size) : ''; };
    const xyz = (name: string): Xyz | null => { const t = byName.get(name); return t ? readXyz(dv, t.offset, t.size, b.length) : null; };
    const r = xyz('rXYZ'), g = xyz('gXYZ'), bl = xyz('bXYZ');
    const curves: ToneCurve[] = [];
    for (const name of ['rTRC', 'gTRC', 'bTRC', 'kTRC']) {
        const t = byName.get(name);
        const c = t ? readCurve(b, dv, t.offset, t.size, name) : null;
        if (c) curves.push(c);
    }
    const major = b[8], minor = b[9] >> 4, bugfix = b[9] & 15;
    return {
        size: dv.getUint32(0, false),
        version: `${major}.${minor}.${bugfix}`,
        profileClass: CLASSES[sig(b, 12)] ?? sig(b, 12),
        colorSpace: sig(b, 16).trim(),
        pcs: sig(b, 20).trim(),
        created: yr ? `${yr}-${p2(mo)}-${p2(da)} ${p2(hh)}:${p2(mi)}:${p2(ss)}` : '',
        cmm: sig(b, 4).trim(),
        platform: PLATFORMS[sig(b, 40).trim()] ?? sig(b, 40).trim(),
        manufacturer: sig(b, 48).trim(),
        model: sig(b, 52).trim(),
        intent: INTENTS[dv.getUint32(64, false)] ?? '',
        illuminant: [s15(dv, 68), s15(dv, 72), s15(dv, 76)],
        creator: sig(b, 80).trim(),
        flags: [flagsWord & 1 ? 'embedded' : '', flagsWord & 2 ? 'not independent' : ''].filter(Boolean),
        tags,
        description: text('desc'),
        copyright: text('cprt'),
        deviceMfg: text('dmnd'),
        deviceModel: text('dmdd'),
        whitePoint: xyz('wtpt'),
        primaries: r && g && bl ? [r, g, bl] : null,
        curves,
    };
};

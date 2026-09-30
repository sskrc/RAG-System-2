// Touchstone (.sNp / .snp) parser, versions 1.x and 2.0 (best effort).
//
// Everything is converted to complex re/im on the way in, so the rest of the
// viewer never needs to know whether the file wrote DB, MA or RI. Version 1
// Y/Z data are normalised to R in the file; they are de-normalised here so the
// raw matrix is always in ohms / siemens, whichever version wrote it.

import { fromDbAngle, fromMagAngle, yToS, zToS, type C } from './complex';

export type ParamType = 'S' | 'Y' | 'Z' | 'H' | 'G';
export type DataFormat = 'DB' | 'MA' | 'RI';
export type MatrixFormat = 'Full' | 'Lower' | 'Upper';

export interface NoisePoint {
    /** Hz */
    f: number;
    /** Minimum noise figure, dB. */
    nfMin: number;
    /** Optimum source reflection coefficient. */
    gOpt: C;
    /** Effective noise resistance, ohms (v1 writes it normalised to R, v2 in ohms). */
    rn: number;
}

export type TouchstoneWarning =
    | 'portsInferred'
    | 'nonMonotonic'
    | 'incomplete'
    | 'convertFailed'
    | 'freqCountMismatch'
    | 'mixedMode';

export interface Touchstone {
    version: 1 | 2;
    nPorts: number;
    /** The unit the option line named, for display ('GHz'). */
    freqUnit: string;
    param: ParamType;
    format: DataFormat;
    /** Reference resistance per port, ohms. */
    refs: number[];
    optionLine: string | null;
    comments: string[];
    /** Frequencies in Hz. */
    freqs: Float64Array;
    /** Network data as written (after DB/MA → RI and v1 de-normalisation): nf · n · n · 2. */
    raw: Float64Array;
    /** Scattering parameters (raw when param is S, converted from Y/Z otherwise), or null. */
    s: Float64Array | null;
    noise: NoisePoint[];
    twoPortOrder: '21_12' | '12_21';
    matrixFormat: MatrixFormat;
    /** Stopped at the point cap. */
    truncated: boolean;
    warnings: TouchstoneWarning[];
}

export interface ParseOptions {
    /** Cap on stored values (re and im count separately). */
    maxValues?: number;
}

const UNITS: Record<string, [string, number]> = {
    HZ: ['Hz', 1], KHZ: ['kHz', 1e3], MHZ: ['MHz', 1e6], GHZ: ['GHz', 1e9], THZ: ['THz', 1e12],
};

/**
 * Most ports a file may have: the ceiling the extension form already had
 * (.s64p). `[Number of Ports]` was taken as written, and the Z/Y→S
 * conversion is O(n³) per point, the pair picker n² buttons (PA-207).
 */
export const MAX_PORTS = 64;

/** Port count named by the extension (.s2p → 2), or null for .snp / anything else. */
export function portsFromFilename(filename: string): number | null {
    const m = /\.s(\d+)p$/i.exec(filename.trim());
    if (!m) return null;
    const n = Number(m[1]);
    return n >= 1 && n <= MAX_PORTS ? n : null;
}

interface DataLine { vals: number[]; noise: boolean }

class Grow {
    buf: Float64Array;
    len = 0;
    constructor(cap: number) { this.buf = new Float64Array(Math.max(16, cap)); }
    push(v: number) {
        if (this.len === this.buf.length) {
            const next = new Float64Array(this.buf.length * 2);
            next.set(this.buf);
            this.buf = next;
        }
        this.buf[this.len++] = v;
    }
    done(): Float64Array { return this.buf.slice(0, this.len); }
}

const NUM = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?$/;
const toNum = (s: string): number => Number(s.replace(/[dD]/, 'e'));

/** Parse the option line after '#'. Unknown tokens are ignored. */
export function parseOptionLine(rest: string) {
    const out: { unit: string; mult: number; param: ParamType; format: DataFormat; r: number | null } = {
        unit: 'GHz', mult: 1e9, param: 'S', format: 'MA', r: null,
    };
    const tok = rest.trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tok.length; i++) {
        const u = tok[i].toUpperCase();
        if (UNITS[u]) { [out.unit, out.mult] = UNITS[u]; continue; }
        if (u === 'S' || u === 'Y' || u === 'Z' || u === 'H' || u === 'G') { out.param = u; continue; }
        if (u === 'DB' || u === 'MA' || u === 'RI') { out.format = u; continue; }
        if (u === 'R' && i + 1 < tok.length && NUM.test(tok[i + 1])) { out.r = toNum(tok[++i]); continue; }
    }
    return out;
}

/**
 * Guess the port count of a v1 file that does not say (.snp): the record
 * length must make every record start on a line start and the frequencies
 * increase. The first n that fits wins.
 */
function inferPorts(lines: DataLine[]): number | null {
    const flat: number[] = [];
    const starts = new Set<number>();
    for (const l of lines) {
        if (flat.length > 200000) break;
        starts.add(flat.length);
        for (const v of l.vals) flat.push(v);
    }
    if (!flat.length) return null;
    for (let n = 1; n <= 32; n++) {
        const L = 1 + 2 * n * n;
        if (flat.length < L) break;
        let ok = true, prev = -Infinity, records = 0;
        for (let p = 0; p + L <= flat.length && records < 200; p += L, records++) {
            if (!starts.has(p) || !(flat[p] > prev)) { ok = false; break; }
            prev = flat[p];
        }
        if (ok && records > 0) return n;
    }
    return null;
}

export function parseTouchstone(text: string, filename: string, opts: ParseOptions = {}): Touchstone {
    const lines = text.split(/\r\n|\n|\r/);
    let version: 1 | 2 = 1;
    let nPorts: number | null = null;
    let optionSeen = false;
    let option = parseOptionLine('');
    let optionLine: string | null = null;
    const comments: string[] = [];
    let refs: number[] = [];
    let refPending = false;
    let twoPortOrder: '21_12' | '12_21' | null = null;
    let matrixFormat: MatrixFormat = 'Full';
    let nFreqExpected: number | null = null;
    let mode: 'none' | 'net' | 'noise' = 'none';
    let inInfo = false;
    let sawKeyword = false;
    let bad = 0;
    const warnings = new Set<TouchstoneWarning>();
    const data: DataLine[] = [];

    for (const rawLine of lines) {
        const bang = rawLine.indexOf('!');
        const content = (bang >= 0 ? rawLine.slice(0, bang) : rawLine).trim();
        if (!content) {
            if (bang >= 0 && data.length === 0 && comments.length < 400) comments.push(rawLine.slice(bang + 1).trimEnd());
            continue;
        }
        if (content.startsWith('[')) {
            const m = /^\[([^\]]+)\]\s*(.*)$/.exec(content);
            if (!m) { bad++; continue; }
            sawKeyword = true;
            const key = m[1].trim().toLowerCase().replace(/\s+/g, ' ');
            const val = m[2].trim();
            if (inInfo) { if (key === 'end information') inInfo = false; continue; }
            refPending = false;
            switch (key) {
                case 'version': if (/^2/.test(val)) version = 2; break;
                case 'number of ports': {
                    const n = parseInt(val, 10);
                    if (n > MAX_PORTS) throw new Error(`TOO_MANY_PORTS:${n}`);
                    if (n > 0) nPorts = n;
                    break;
                }
                case 'two-port data order': twoPortOrder = /12_21/.test(val) ? '12_21' : '21_12'; break;
                case 'number of frequencies': { const n = parseInt(val, 10); if (n > 0) nFreqExpected = n; break; }
                case 'reference':
                    refs = val.split(/\s+/).filter(t => NUM.test(t)).map(toNum);
                    refPending = true;
                    break;
                case 'matrix format': {
                    const v = val.toLowerCase();
                    matrixFormat = v.startsWith('lower') ? 'Lower' : v.startsWith('upper') ? 'Upper' : 'Full';
                    break;
                }
                case 'mixed-mode order': warnings.add('mixedMode'); break;
                case 'network data': mode = 'net'; break;
                case 'noise data': mode = 'noise'; break;
                case 'begin information': inInfo = true; break;
                default: break;
            }
            if (key === 'end') break;
            continue;
        }
        if (inInfo) continue;
        if (content.startsWith('#')) {
            if (!optionSeen) {
                optionSeen = true;
                optionLine = content;
                option = parseOptionLine(content.slice(1));
            }
            continue;
        }
        const tok = content.split(/[\s,]+/).filter(Boolean);
        if (!tok.every(t => NUM.test(t))) {
            bad++;
            if (data.length === 0 && bad > 20) throw new Error('NOT_TOUCHSTONE');
            continue;
        }
        const vals = tok.map(toNum);
        if (refPending && (nPorts === null || refs.length < nPorts) && mode === 'none') {
            for (const v of vals) refs.push(v);
            continue;
        }
        refPending = false;
        data.push({ vals, noise: mode === 'noise' });
    }

    if (!optionSeen && !sawKeyword) {
        // No option line and no keyword: only trust it if the numbers look
        // like a network (checked below by the port inference / records).
        if (!data.length) throw new Error('NOT_TOUCHSTONE');
    }
    if (!data.length) throw new Error('NO_DATA');

    const extPorts = portsFromFilename(filename);
    let n = nPorts ?? extPorts;
    if (n === null) {
        n = inferPorts(data.filter(d => !d.noise));
        if (n === null) throw new Error('NO_PORTS');
        warnings.add('portsInferred');
    }
    if (version === 1 && twoPortOrder === null) twoPortOrder = '21_12';
    const order = twoPortOrder ?? '21_12';

    // Reference resistances: v2 [Reference] per port, else the option line's R.
    const r0 = option.r ?? 50;
    const refArr: number[] = [];
    for (let i = 0; i < n; i++) refArr.push(refs[i] ?? (refs.length ? refs[refs.length - 1] : r0));

    const nn = n * n;
    const perRecord = matrixFormat === 'Full' ? 2 * nn : n * (n + 1);
    const maxValues = opts.maxValues ?? 16_000_000;
    const maxPoints = Math.max(1, Math.floor(maxValues / (2 * nn)));

    // Sized from the values actually in the file: 1024 points up front was
    // 2048·n² doubles even for a one-point file (1.5 GB at n = 300).
    let totalValues = 0;
    for (const d of data) totalValues += d.vals.length;
    const expectedPoints = Math.min(maxPoints, Math.ceil(totalValues / (1 + perRecord)) + 1);
    const freqs = new Grow(expectedPoints);
    const raw = new Grow(expectedPoints * 2 * nn);
    const noise: NoisePoint[] = [];
    let buf: number[] = [];
    let noiseMode = false;
    let noiseBuf: number[] = [];
    let lastF = -Infinity;
    let nonMono = false;
    let truncated = false;
    const mult = option.mult;
    const normalised = version === 1 && (option.param === 'Y' || option.param === 'Z');

    const pair = (a: number, b: number): C =>
        option.format === 'RI' ? [a, b] : option.format === 'DB' ? fromDbAngle(a, b) : fromMagAngle(a, b);

    // Where the k-th value pair of a record goes, as matrix index i*n+j.
    const slots: number[][] = [];
    if (matrixFormat === 'Full') {
        for (let k = 0; k < nn; k++) {
            if (n === 2 && order === '21_12') slots.push([[0, 2, 1, 3][k]]);
            else slots.push([k]);
        }
    } else {
        for (let i = 0; i < n; i++) {
            const js = matrixFormat === 'Lower' ? Array.from({ length: i + 1 }, (_, j) => j) : Array.from({ length: n - i }, (_, j) => i + j);
            for (const j of js) slots.push(i === j ? [i * n + j] : [i * n + j, j * n + i]);
        }
    }

    const emit = () => {
        const f = buf[0] * mult;
        if (f <= lastF) nonMono = true;
        lastF = f;
        freqs.push(f);
        const m = new Float64Array(2 * nn);
        for (let k = 0; k < slots.length; k++) {
            let [re, im] = pair(buf[1 + 2 * k], buf[2 + 2 * k]);
            if (normalised) {
                if (option.param === 'Z') { re *= r0; im *= r0; } else { re /= r0; im /= r0; }
            }
            for (const idx of slots[k]) { m[2 * idx] = re; m[2 * idx + 1] = im; }
        }
        for (let k = 0; k < m.length; k++) raw.push(m[k]);
        buf = [];
    };

    outer: for (const line of data) {
        if (!noiseMode && line.noise) noiseMode = true;
        if (!noiseMode && version === 1 && n === 2 && buf.length === 0 && freqs.len > 0
            && (line.vals.length === 5 || line.vals[0] * mult <= lastF)) noiseMode = true;
        if (noiseMode) {
            if (buf.length) { warnings.add('incomplete'); buf = []; }
            for (const v of line.vals) {
                noiseBuf.push(v);
                if (noiseBuf.length === 5) {
                    const [f, nf, mag, ang, rn] = noiseBuf;
                    noise.push({ f: f * mult, nfMin: nf, gOpt: fromMagAngle(mag, ang), rn: version === 1 ? rn * r0 : rn });
                    noiseBuf = [];
                }
            }
            continue;
        }
        for (const v of line.vals) {
            buf.push(v);
            if (buf.length === 1 + perRecord) {
                if (freqs.len >= maxPoints) { truncated = true; buf = []; break outer; }
                emit();
            }
        }
    }
    if (buf.length || noiseBuf.length) warnings.add('incomplete');
    if (nonMono) warnings.add('nonMonotonic');
    if (!freqs.len) throw new Error('NO_DATA');
    if (nFreqExpected !== null && !truncated && nFreqExpected !== freqs.len) warnings.add('freqCountMismatch');

    const f = freqs.done();
    const r = raw.done();
    let s: Float64Array | null = null;
    if (option.param === 'S') s = r;
    else if (option.param === 'Z' || option.param === 'Y') {
        s = new Float64Array(r.length);
        let failed = false;
        for (let k = 0; k < f.length; k++) {
            const m = r.subarray(k * 2 * nn, (k + 1) * 2 * nn);
            const conv = option.param === 'Z' ? zToS(m, n, refArr) : yToS(m, n, refArr);
            if (conv) s.set(conv, k * 2 * nn);
            else { failed = true; s.fill(NaN, k * 2 * nn, (k + 1) * 2 * nn); }
        }
        if (failed) warnings.add('convertFailed');
    }

    return {
        version, nPorts: n, freqUnit: option.unit, param: option.param, format: option.format,
        refs: refArr, optionLine, comments: trimComments(comments), freqs: f, raw: r, s, noise,
        twoPortOrder: order, matrixFormat, truncated, warnings: [...warnings],
    };
}

/** Drop blank lines at both ends of the leading comment block. */
function trimComments(c: string[]): string[] {
    let a = 0, b = c.length;
    while (a < b && !c[a].trim()) a++;
    while (b > a && !c[b - 1].trim()) b--;
    return c.slice(a, b);
}

/** Entry (i, j) at frequency index k of a packed network array. */
export function entry(arr: Float64Array, n: number, k: number, i: number, j: number): C {
    const p = 2 * ((k * n + i) * n + j);
    return [arr[p], arr[p + 1]];
}

import { boundedCount } from '../../Common/parseLimits';

// 3D and 1D colour look-up tables for grading: .cube (Adobe, Resolve), .3dl (Autodesk/Lustre),
// .csp (Cinespace), and .look (an XML wrapper that may or may not carry a table).

export interface Curve { xs: number[]; ys: number[] }

export interface LutModel {
    format: string;
    title: string;
    domainMin: [number, number, number];
    domainMax: [number, number, number];
    /** A 1D table (or a CSP pre-LUT) applied per channel before the cube. */
    curves: Curve[] | null;
    cube: { size: number; data: Float32Array; redFastest: boolean } | null;
    /** Label of the table's outputs when they were integers (3DL: 10, 12 or 16 bit). */
    bitDepth: number | null;
    notes: string[];
}

const MAX_CUBE = 129;
const MAX_ENTRIES = 3 * MAX_CUBE ** 3;

export const looksLikeCubeLut = (head: Uint8Array): boolean =>
    /^\s*LUT_(1D|3D)_SIZE\b/m.test(new TextDecoder('latin1').decode(head.subarray(0, 8192)));

const numbers = (line: string): number[] | null => {
    const parts = line.trim().split(/\s+/);
    const out: number[] = [];
    for (const p of parts) {
        const v = Number(p);
        if (!Number.isFinite(v)) return null;
        out.push(v);
    }
    return out.length ? out : null;
};

const empty = (format: string): LutModel => ({
    format, title: '', domainMin: [0, 0, 0], domainMax: [1, 1, 1], curves: null, cube: null, bitDepth: null, notes: [],
});

const uniformCurves = (data: number[], n: number): Curve[] =>
    [0, 1, 2].map((c) => ({ xs: Array.from({ length: n }, (_, i) => i / Math.max(1, n - 1)), ys: Array.from({ length: n }, (_, i) => data[i * 3 + c]) }));

const parseCube = (text: string): LutModel => {
    const m = empty('CUBE');
    let size1 = 0, size3 = 0;
    const rows: number[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        if (!line) continue;
        const kw = /^([A-Z_0-9]+)\b\s*(.*)$/.exec(line);
        if (kw && !/^[-+.\d]/.test(line)) {
            const [, key, rest] = kw;
            if (key === 'TITLE') m.title = rest.replace(/^"|"$/g, '');
            else if (key === 'LUT_1D_SIZE') size1 = Number.parseInt(rest, 10) || 0;
            else if (key === 'LUT_3D_SIZE') size3 = Number.parseInt(rest, 10) || 0;
            else if (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX') {
                const v = numbers(rest);
                if (v && v.length >= 3) {
                    if (key === 'DOMAIN_MIN') m.domainMin = [v[0], v[1], v[2]]; else m.domainMax = [v[0], v[1], v[2]];
                }
            }
            continue;
        }
        const v = numbers(line);
        if (v && v.length >= 3 && rows.length < MAX_ENTRIES + 3 * 65536) rows.push(v[0], v[1], v[2]);
    }
    const n1 = boundedCount(size1, rows.length / 3, 65536);
    if (n1) m.curves = uniformCurves(rows.slice(0, n1 * 3), n1);
    if (size3 >= 2 && size3 <= MAX_CUBE) {
        const cells = size3 ** 3;
        if (rows.length / 3 - n1 >= cells) m.cube = { size: size3, data: Float32Array.from(rows.slice(n1 * 3, n1 * 3 + cells * 3)), redFastest: true };
    } else if (size3 > MAX_CUBE) m.notes.push(`LUT_3D_SIZE ${size3} is too large to show`);
    if (!m.curves && !m.cube) throw new Error('the CUBE file has no table');
    return m;
};

const parse3dl = (text: string): LutModel => {
    const m = empty('3DL');
    const rows: number[] = [];
    let first = true;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const v = numbers(line);
        if (!v) continue;
        if (first) { first = false; if (v.length !== 3) continue; }
        if (v.length === 3 && rows.length < MAX_ENTRIES) rows.push(v[0], v[1], v[2]);
    }
    const entries = rows.length / 3;
    const side = Math.min(MAX_CUBE, Math.round(Math.cbrt(entries)));
    if (side < 2) throw new Error('the 3DL file has no table');
    const cells = side ** 3;
    if (cells !== entries) m.notes.push(`${entries} entries, a ${side}³ cube was read`);
    let max = 0;
    for (let i = 0; i < cells * 3; i++) max = Math.max(max, rows[i]);
    const depth = max <= 1023 ? 10 : max <= 4095 ? 12 : 16;
    const scale = (2 ** depth - 1);
    m.bitDepth = depth;
    m.cube = { size: side, data: Float32Array.from(rows.slice(0, cells * 3), (v) => v / scale), redFastest: false };
    return m;
};

const parseCsp = (text: string): LutModel => {
    const m = empty('CSP');
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    if (!/^CSPLUTV100/.test(lines[0] ?? '')) throw new Error('not a Cinespace LUT');
    const type = lines[1] ?? '';
    // Drop the metadata block, then read numbers as a stream.
    let body = lines.slice(2).filter((l) => l !== '');
    const mb = body.findIndex((l) => l === 'BEGIN METADATA');
    if (mb >= 0) {
        const me = body.findIndex((l) => l === 'END METADATA');
        body = [...body.slice(0, mb), ...body.slice(me + 1)];
    }
    const tokens: number[] = [];
    for (const l of body) {
        const v = numbers(l);
        if (v) tokens.push(...v);
        if (tokens.length > MAX_ENTRIES + 10000) break;
    }
    let p = 0;
    const curves: Curve[] = [];
    for (let c = 0; c < 3; c++) {
        const n = boundedCount(tokens[p++], (tokens.length - p) / 2, 65536);
        curves.push({ xs: tokens.slice(p, p + n), ys: tokens.slice(p + n, p + 2 * n) });
        p += 2 * n;
    }
    const identity = curves.every((c) => c.xs.length === 2 && c.xs[0] === 0 && c.xs[1] === 1 && c.ys[0] === 0 && c.ys[1] === 1);
    if (!identity) m.curves = curves;
    if (type !== '1D' && m.curves) {
        // The pre-LUT's outputs are the cube's input range: bring them to 0..1.
        m.curves = m.curves.map((c) => {
            const lo = c.ys[0] ?? 0, hi = c.ys[c.ys.length - 1] ?? 1;
            return { xs: c.xs, ys: c.ys.map((y) => (y - lo) / (hi - lo || 1)) };
        });
    }
    if (type === '1D') {
        const n = boundedCount(tokens[p++], (tokens.length - p) / 3, 65536);
        m.curves = uniformCurves(tokens.slice(p, p + n * 3), n);
    } else {
        const sx = tokens[p], sy = tokens[p + 1], sz = tokens[p + 2];
        p += 3;
        const side = Math.min(MAX_CUBE, sx);
        if (!(sx === sy && sy === sz) || !(side >= 2)) throw new Error('the CSP file has an unusual cube size');
        const cells = side ** 3;
        if ((tokens.length - p) / 3 < cells) throw new Error('the CSP table is cut short');
        m.cube = { size: side, data: Float32Array.from(tokens.slice(p, p + cells * 3)), redFastest: true };
    }
    return m;
};

const parseLook = (text: string): LutModel => {
    const m = empty('LOOK');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('the LOOK file is not XML');
    const leaves = [...doc.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent ?? '').trim());
    for (const e of leaves) {
        const body = (e.textContent ?? '').trim();
        const v = body.split(/\s+/).map(Number);
        if (v.length >= 24 && v.every(Number.isFinite) && v.length % 3 === 0) {
            const side = Math.round(Math.cbrt(v.length / 3));
            if (side ** 3 * 3 === v.length && side <= MAX_CUBE) { m.cube = { size: side, data: Float32Array.from(v), redFastest: true }; break; }
        }
    }
    m.title = doc.querySelector('Description, description, title, Title')?.textContent?.trim() ?? '';
    if (!m.cube) {
        m.notes = leaves.slice(0, 40).map((e) => `${e.tagName}: ${(e.textContent ?? '').trim().slice(0, 80)}`);
    }
    return m;
};

export const parseLut = (bytes: Uint8Array, filename: string): LutModel => {
    const ext = filename.toLowerCase().split('.').pop();
    const text = new TextDecoder('utf-8').decode(bytes);
    if (ext === 'cube') return parseCube(text);
    if (ext === '3dl') return parse3dl(text);
    if (ext === 'csp') return parseCsp(text);
    return parseLook(text);
};

const sampleCurve = (c: Curve, x: number): number => {
    const n = c.xs.length;
    if (!n) return x;
    if (x <= c.xs[0]) return c.ys[0];
    if (x >= c.xs[n - 1]) return c.ys[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c.xs[mid] <= x) lo = mid; else hi = mid; }
    const span = c.xs[hi] - c.xs[lo];
    return span > 0 ? c.ys[lo] + ((c.ys[hi] - c.ys[lo]) * (x - c.xs[lo])) / span : c.ys[lo];
};

/** The table applied to one colour (each channel 0..1 over the table's domain), trilinearly for the cube. */
export const applyLut = (lut: LutModel, rgb: [number, number, number]): [number, number, number] => {
    const t = rgb.map((v, c) => {
        const span = lut.domainMax[c] - lut.domainMin[c] || 1;
        return Math.min(1, Math.max(0, (v - lut.domainMin[c]) / span));
    });
    if (lut.curves) for (let c = 0; c < 3; c++) t[c] = Math.min(1, Math.max(0, sampleCurve(lut.curves[c], t[c])));
    if (!lut.cube) return [t[0], t[1], t[2]];
    const { size, data, redFastest } = lut.cube;
    const f = t.map((v) => v * (size - 1));
    const i0 = f.map((v) => Math.min(size - 2, Math.floor(v)));
    const d = f.map((v, c) => v - i0[c]);
    const at = (r: number, g: number, b: number, c: number) => data[(redFastest ? (b * size + g) * size + r : (r * size + g) * size + b) * 3 + c];
    const out: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
        let acc = 0;
        for (let k = 0; k < 8; k++) {
            const dr = k & 1, dg = (k >> 1) & 1, db = (k >> 2) & 1;
            const w = (dr ? d[0] : 1 - d[0]) * (dg ? d[1] : 1 - d[1]) * (db ? d[2] : 1 - d[2]);
            acc += w * at(i0[0] + dr, i0[1] + dg, i0[2] + db, c);
        }
        out[c] = Math.min(1, Math.max(0, acc));
    }
    return out;
};

/** A test picture: a hue disc, and below the ramps of gray, red, green and blue. 8-bit RGBA. */
export const buildSample = (size: number): Uint8ClampedArray<ArrayBuffer> => {
    const w = size * 2, h = size;
    const px = new Uint8ClampedArray(w * h * 4);
    const hsv = (hue: number, s: number, v: number): [number, number, number] => {
        const k = (n: number) => { const q = (n + hue / 60) % 6; return v - v * s * Math.max(0, Math.min(q, 4 - q, 1)); };
        return [k(5), k(3), k(1)];
    };
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            let rgb: [number, number, number] = [0.5, 0.5, 0.5];
            if (x < size) {
                const dx = (x - size / 2) / (size / 2), dy = (y - size / 2) / (size / 2);
                const r = Math.hypot(dx, dy);
                rgb = r <= 1 ? hsv(((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360, r, 1) : [0.12, 0.12, 0.12];
            } else {
                const t = (x - size) / (size - 1), band = Math.floor((y / h) * 4);
                rgb = band === 0 ? [t, t, t] : band === 1 ? [t, 0, 0] : band === 2 ? [0, t, 0] : [0, 0, t];
            }
            px[o] = rgb[0] * 255; px[o + 1] = rgb[1] * 255; px[o + 2] = rgb[2] * 255; px[o + 3] = 255;
        }
    }
    return px;
};

// Mass-spectrometry exchange formats: mzML, mzXML and MGF. The files are read
// as text and cut into one block per spectrum; only the numbers shown in the
// list (level, retention time, TIC, precursor) are taken out up front. The
// peak arrays (base64, optionally zlib) are decoded for the spectrum the
// reader selects.

import { unzlibSync } from 'fflate';

export interface Peaks { mz: Float64Array; intensity: Float64Array }

export interface Spectrum {
    index: number;
    id: string;
    msLevel: number;
    /** Retention time in seconds. */
    rt: number | null;
    tic: number | null;
    basePeakMz: number | null;
    basePeakIntensity: number | null;
    precursorMz: number | null;
    charge: string;
    polarity: '+' | '-' | '';
    centroid: boolean | null;
    peakCount: number;
    decode: () => Peaks | null;
}

export interface MsFile {
    format: 'mzml' | 'mzxml' | 'mgf';
    spectra: Spectrum[];
    info: [string, string][];
    truncated: boolean;
}

export class MassSpecError extends Error {
    constructor(readonly code: 'notMs' | 'empty') { super(code); }
}

const MAX_SPECTRA = 60_000;

const attr = (tag: string, name: string): string | null => {
    const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
    return m ? m[1] : null;
};

const numOrNull = (v: string | null): number | null => {
    if (v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const b64 = (s: string): Uint8Array => {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};

const floats = (bytes: Uint8Array, bits: 32 | 64, little: boolean): Float64Array => {
    const size = bits / 8;
    const n = Math.floor(bytes.length / size);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = bits === 32 ? dv.getFloat32(i * 4, little) : dv.getFloat64(i * 8, little);
    return out;
};

const inflateIf = (bytes: Uint8Array, zlib: boolean): Uint8Array => (zlib ? unzlibSync(bytes) : bytes);

// ───────────── mzML ─────────────

const CV_TAG = /<cvParam\b[^>]*>/g;

interface Cv { acc: string; value: string | null; unit: string | null }

const cvParams = (block: string): Cv[] => {
    const out: Cv[] = [];
    for (const m of block.matchAll(CV_TAG)) {
        const acc = attr(m[0], 'accession');
        if (acc) out.push({ acc, value: attr(m[0], 'value'), unit: attr(m[0], 'unitName') });
    }
    return out;
};

const seconds = (value: number, unit: string | null): number => (unit === 'minute' ? value * 60 : unit === 'millisecond' ? value / 1000 : value);

function decodeMzml(block: string): Peaks | null {
    let mz: Float64Array | null = null;
    let intensity: Float64Array | null = null;
    for (const m of block.matchAll(/<binaryDataArray\b[\s\S]*?<\/binaryDataArray>/g)) {
        const part = m[0];
        const bin = /<binary>([\s\S]*?)<\/binary>/.exec(part);
        const cv = cvParams(part).map(c => c.acc);
        if (!cv.includes('MS:1000521') && !cv.includes('MS:1000523')) return null;
        const bits: 32 | 64 = cv.includes('MS:1000521') ? 32 : 64;
        const arr = bin && bin[1] ? floats(inflateIf(b64(bin[1]), cv.includes('MS:1000574')), bits, true) : new Float64Array(0);
        if (cv.includes('MS:1000514')) mz = arr;
        else if (cv.includes('MS:1000515')) intensity = arr;
    }
    if (!mz || !intensity) return null;
    const n = Math.min(mz.length, intensity.length);
    return { mz: mz.subarray(0, n), intensity: intensity.subarray(0, n) };
}

export function parseMzml(text: string, truncated: boolean): MsFile {
    const spectra: Spectrum[] = [];
    let pos = 0;
    let capped = false;
    while (true) {
        const s = text.indexOf('<spectrum ', pos);
        if (s < 0) break;
        const e = text.indexOf('</spectrum>', s);
        if (e < 0) { truncated = true; break; }
        if (spectra.length >= MAX_SPECTRA) { capped = true; break; }
        pos = e + 11;
        const block = text.substring(s, e);
        const open = block.substring(0, block.indexOf('>') + 1);
        const metaEnd = block.indexOf('<binaryDataArrayList');
        const cvs = cvParams(metaEnd < 0 ? block : block.substring(0, metaEnd));
        const get = (acc: string) => cvs.find(c => c.acc === acc);
        const rt = get('MS:1000016');
        const sel = cvs.find(c => c.acc === 'MS:1000744') ?? get('MS:1000827');
        const charge = get('MS:1000041')?.value ?? '';
        spectra.push({
            index: spectra.length,
            id: attr(open, 'id') ?? String(spectra.length),
            msLevel: numOrNull(get('MS:1000511')?.value ?? null) ?? numOrNull(attr(open, 'msLevel')) ?? 1,
            rt: rt && numOrNull(rt.value) !== null ? seconds(Number(rt.value), rt.unit) : null,
            tic: numOrNull(get('MS:1000285')?.value ?? null),
            basePeakMz: numOrNull(get('MS:1000504')?.value ?? null),
            basePeakIntensity: numOrNull(get('MS:1000505')?.value ?? null),
            precursorMz: numOrNull(sel?.value ?? null),
            charge,
            polarity: get('MS:1000130') ? '+' : get('MS:1000129') ? '-' : '',
            centroid: get('MS:1000127') ? true : get('MS:1000128') ? false : null,
            peakCount: numOrNull(attr(open, 'defaultArrayLength')) ?? 0,
            decode: () => decodeMzml(block),
        });
    }
    if (spectra.length === 0) throw new MassSpecError(/<mzML\b|<indexedmzML\b/.test(text.substring(0, 4096)) ? 'empty' : 'notMs');
    return { format: 'mzml', spectra, info: fileInfo(text.substring(0, 20000), 'mzml'), truncated: truncated || capped };
}

// ───────────── mzXML ─────────────

const duration = (v: string | null): number | null => {
    if (!v) return null;
    const m = /^PT(?:([\d.]+)M)?(?:([\d.]+)S)?$/.exec(v);
    if (!m) return numOrNull(v);
    return (m[1] ? Number(m[1]) * 60 : 0) + (m[2] ? Number(m[2]) : 0);
};

function decodeMzxml(open: string, body: string): Peaks | null {
    const bits: 32 | 64 = attr(open, 'precision') === '64' ? 64 : 32;
    const little = attr(open, 'byteOrder') === 'little';
    const zlib = attr(open, 'compressionType') === 'zlib';
    if (!body) return null;
    const f = floats(inflateIf(b64(body), zlib), bits, little);
    const n = Math.floor(f.length / 2);
    const mz = new Float64Array(n);
    const intensity = new Float64Array(n);
    for (let i = 0; i < n; i++) { mz[i] = f[2 * i]; intensity[i] = f[2 * i + 1]; }
    return { mz, intensity };
}

export function parseMzxml(text: string, truncated: boolean): MsFile {
    const spectra: Spectrum[] = [];
    const starts = /<scan\b/g;
    let capped = false;
    for (let m = starts.exec(text); m; m = starts.exec(text)) {
        if (spectra.length >= MAX_SPECTRA) { capped = true; break; }
        const s = m.index;
        // A scan may hold its fragment scans: its own block ends at the next scan tag or its close.
        const next = text.indexOf('<scan', s + 5);
        const close = text.indexOf('</scan>', s);
        const e = next >= 0 && (close < 0 || next < close) ? next : close;
        const block = text.substring(s, e < 0 ? Math.min(text.length, s + 4_000_000) : e);
        const open = block.substring(0, block.indexOf('>') + 1);
        const peaks = /<peaks\b[^>]*>/.exec(block);
        const body = peaks ? /<peaks\b[^>]*>([\s\S]*?)<\/peaks>/.exec(block)?.[1] ?? '' : '';
        const pre = /<precursorMz\b[^>]*>([^<]*)<\/precursorMz>/.exec(block);
        const pol = attr(open, 'polarity');
        spectra.push({
            index: spectra.length,
            id: attr(open, 'num') ?? String(spectra.length),
            msLevel: numOrNull(attr(open, 'msLevel')) ?? 1,
            rt: duration(attr(open, 'retentionTime')),
            tic: numOrNull(attr(open, 'totIonCurrent')),
            basePeakMz: numOrNull(attr(open, 'basePeakMz')),
            basePeakIntensity: numOrNull(attr(open, 'basePeakIntensity')),
            precursorMz: pre ? numOrNull(pre[1].trim()) : null,
            charge: pre ? attr(pre[0], 'precursorCharge') ?? '' : '',
            polarity: pol === '+' ? '+' : pol === '-' ? '-' : '',
            centroid: attr(open, 'centroided') === '1' ? true : attr(open, 'centroided') === '0' ? false : null,
            peakCount: numOrNull(attr(open, 'peaksCount')) ?? 0,
            decode: () => (peaks ? decodeMzxml(peaks[0], body) : null),
        });
        if (e >= 0) starts.lastIndex = Math.max(starts.lastIndex, s + 5);
    }
    if (spectra.length === 0) throw new MassSpecError(/<mzXML\b/.test(text.substring(0, 4096)) ? 'empty' : 'notMs');
    return { format: 'mzxml', spectra, info: fileInfo(text.substring(0, 20000), 'mzxml'), truncated: truncated || capped };
}

// ───────────── MGF ─────────────

function decodeMgf(lines: string[]): Peaks {
    const mz: number[] = [];
    const inten: number[] = [];
    for (const l of lines) {
        const c = l.charCodeAt(0);
        if (!(c >= 48 && c <= 57) && c !== 45 && c !== 46) continue;
        const p = l.split(/\s+/);
        const a = Number(p[0]);
        const b = Number(p[1] ?? '1');
        if (Number.isFinite(a) && Number.isFinite(b)) { mz.push(a); inten.push(b); }
    }
    return { mz: Float64Array.from(mz), intensity: Float64Array.from(inten) };
}

export function parseMgf(text: string, truncated: boolean): MsFile {
    const spectra: Spectrum[] = [];
    const lines = text.split(/\r?\n/);
    let cur: { head: Map<string, string>; peaks: string[] } | null = null;
    let capped = false;
    const flush = () => {
        if (!cur) return;
        const { head, peaks } = cur;
        const pm = (head.get('PEPMASS') ?? '').split(/\s+/);
        const peaksDecoded = decodeMgf(peaks);
        let tic = 0;
        let bpI = 0;
        let bpMz = 0;
        for (let i = 0; i < peaksDecoded.mz.length; i++) {
            tic += peaksDecoded.intensity[i];
            if (peaksDecoded.intensity[i] > bpI) { bpI = peaksDecoded.intensity[i]; bpMz = peaksDecoded.mz[i]; }
        }
        spectra.push({
            index: spectra.length,
            id: head.get('TITLE') ?? String(spectra.length + 1),
            msLevel: numOrNull(head.get('MSLEVEL') ?? null) ?? 2,
            rt: numOrNull(head.get('RTINSECONDS')?.split('-')[0] ?? null),
            tic,
            basePeakMz: peaksDecoded.mz.length ? bpMz : null,
            basePeakIntensity: peaksDecoded.mz.length ? bpI : null,
            precursorMz: numOrNull(pm[0] ?? null),
            charge: head.get('CHARGE') ?? '',
            polarity: '',
            centroid: true,
            peakCount: peaksDecoded.mz.length,
            decode: () => peaksDecoded,
        });
        cur = null;
    };
    for (const raw of lines) {
        const l = raw.trim();
        if (l === 'BEGIN IONS') {
            flush();
            if (spectra.length >= MAX_SPECTRA) { capped = true; break; }
            cur = { head: new Map(), peaks: [] };
        } else if (l === 'END IONS') flush();
        else if (cur && l) {
            const eq = l.indexOf('=');
            if (eq > 0 && /^[A-Z_]+$/.test(l.substring(0, eq))) cur.head.set(l.substring(0, eq), l.substring(eq + 1));
            else cur.peaks.push(l);
        }
    }
    flush();
    if (spectra.length === 0) throw new MassSpecError('notMs');
    return { format: 'mgf', spectra, info: [], truncated: truncated || capped };
}

function fileInfo(head: string, kind: 'mzml' | 'mzxml'): [string, string][] {
    const out: [string, string][] = [];
    if (kind === 'mzml') {
        const model = /<cvParam\b[^>]*name="([^"]*)"[^>]*\/?>/.exec(/<instrumentConfiguration[\s\S]*?<\/instrumentConfiguration>/.exec(head)?.[0] ?? '');
        if (model) out.push(['instrument', model[1]]);
        const sw = /<software\b[^>]*id="([^"]*)"[^>]*version="([^"]*)"/.exec(head);
        if (sw) out.push(['software', `${sw[1]} ${sw[2]}`]);
    } else {
        const model = /<msModel\b[^>]*>/.exec(head);
        const ms = /<msInstrument\b[\s\S]*?<\/msInstrument>/.exec(head)?.[0] ?? '';
        const val = /<msModel\b[^>]*value="([^"]*)"/.exec(ms) ?? (model ? /value="([^"]*)"/.exec(model[0]) : null);
        if (val) out.push(['instrument', val[1]]);
        const sw = /<dataProcessing\b[\s\S]*?<software\b[^>]*name="([^"]*)"[^>]*version="([^"]*)"/.exec(head);
        if (sw) out.push(['software', `${sw[1]} ${sw[2]}`]);
    }
    return out;
}

/** Fill a missing TIC by summing the peaks (only when the file is small enough for that to be cheap). */
export function fillTic(file: MsFile): void {
    if (file.spectra.length > 4000) return;
    for (const s of file.spectra) {
        if (s.tic !== null) continue;
        try {
            const p = s.decode();
            if (p) { let t = 0; for (let i = 0; i < p.intensity.length; i++) t += p.intensity[i]; s.tic = t; }
        } catch { /* undecodable: no TIC */ }
    }
}

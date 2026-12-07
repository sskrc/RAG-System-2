// A bare Bruker NMR data file (`fid`, `1r`, `2rr`). The numbers carry no
// header: their type, the dwell time and the spectrometer frequency live in
// the neighbouring `acqus` / `procs`, which a single-file preview does not
// have. So the sample type is guessed from the bytes (and can be changed),
// and the axes are point numbers, not ppm.

export type NmrSampleType = 'i32le' | 'i32be' | 'f32le' | 'f32be' | 'f64le' | 'f64be';

export const NMR_TYPES: readonly NmrSampleType[] = ['i32le', 'i32be', 'f32le', 'f32be', 'f64le', 'f64be'];

const SIZE: Record<NmrSampleType, number> = { i32le: 4, i32be: 4, f32le: 4, f32be: 4, f64le: 8, f64be: 8 };

export class NmrError extends Error {
    constructor(readonly code: 'empty') { super(code); }
}

export function readSamples(bytes: Uint8Array, type: NmrSampleType, max: number): Float64Array {
    const size = SIZE[type];
    const n = Math.min(max, Math.floor(bytes.length / size));
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const little = type.endsWith('le');
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const o = i * size;
        out[i] = type.startsWith('i32') ? dv.getInt32(o, little) : type.startsWith('f32') ? dv.getFloat32(o, little) : dv.getFloat64(o, little);
    }
    return out;
}

/**
 * Roughness of a candidate reading: how far each point is from the one two
 * before it (real and imaginary parts alternate), against the signal size.
 * A decaying wave is smooth; the wrong byte order is noise. Infinity when the
 * reading is not finite.
 */
function roughness(v: Float64Array): number {
    let num = 0;
    let den = 0;
    for (let i = 0; i < v.length; i++) {
        if (!Number.isFinite(v[i])) return Infinity;
        den += Math.abs(v[i]);
        if (i >= 2) num += Math.abs(v[i] - v[i - 2]);
    }
    return den > 0 ? num / den : Infinity;
}

export function guessSampleType(bytes: Uint8Array): NmrSampleType {
    const probe = (t: NmrSampleType) => roughness(readSamples(bytes, t, 4096));
    const ints = (['i32le', 'i32be'] as const).map(t => [t, probe(t)] as const).sort((a, b) => a[1] - b[1]);
    // Real data is smooth in the right reading and far from it in the wrong one.
    if (ints[0][1] < 0.6) return ints[0][0];
    const floats = (['f32le', 'f32be', 'f64le', 'f64be'] as const).map(t => [t, probe(t)] as const).sort((a, b) => a[1] - b[1]);
    return floats[0][1] < ints[0][1] ? floats[0][0] : ints[0][0];
}

/** In-place radix-2 FFT. `re.length` must be a power of two. */
function fft(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            const tr = re[i]; re[i] = re[j]; re[j] = tr;
            const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1;
            let ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k;
                const b = a + len / 2;
                const xr = re[b] * cr - im[b] * ci;
                const xi = re[b] * ci + im[b] * cr;
                re[b] = re[a] - xr; im[b] = im[a] - xi;
                re[a] += xr; im[a] += xi;
                const nr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = nr;
            }
        }
    }
}

export interface Fid { real: Float64Array; imag: Float64Array }

/** Interleaved (re, im, re, im ...) samples to two series. */
export function splitComplex(v: Float64Array): Fid {
    const n = Math.floor(v.length / 2);
    const real = new Float64Array(n);
    const imag = new Float64Array(n);
    for (let i = 0; i < n; i++) { real[i] = v[2 * i]; imag[i] = v[2 * i + 1]; }
    return { real, imag };
}

const MAX_FFT = 1 << 20;

/** Spectrum of a complex FID, zero-filled up to a power of two, with the DC half moved to the middle. */
export function spectrumOf(f: Fid): { magnitude: Float64Array; real: Float64Array } {
    const n = Math.min(f.real.length, MAX_FFT);
    let size = 1;
    while (size < n) size <<= 1;
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    for (let i = 0; i < n; i++) {
        // Half a Hann window keeps the tail from ringing.
        const w = 0.5 + 0.5 * Math.cos((Math.PI * i) / n);
        re[i] = f.real[i] * w;
        im[i] = f.imag[i] * w;
    }
    // The first point of an FID counts half in a discrete transform.
    re[0] *= 0.5; im[0] *= 0.5;
    fft(re, im);
    const magnitude = new Float64Array(size);
    const real = new Float64Array(size);
    const half = size >> 1;
    for (let i = 0; i < size; i++) {
        const j = (i + half) % size;
        magnitude[i] = Math.hypot(re[j], im[j]);
        real[i] = re[j];
    }
    return { magnitude, real };
}

/** What the neighbouring `acqus` / `procs` (JCAMP-like `##$KEY= value` lines) say about a bare data file. */
export interface NmrParameters {
    /** Stored sample type (`BYTORDA`/`DTYPA`, `BYTORDP`/`DTYPP`). */
    type?: NmrSampleType;
    /** The axis in ppm, left to right, when the spectrometer frequency and width are known. */
    axis?: { kind: 'ppm'; left: number; right: number };
    /** The time axis of a FID, in milliseconds: the total acquisition time. */
    acquisitionMs?: number;
    nucleus?: string;
}

/** The `##$KEY= value` lines of an `acqus` / `procs` file, by key (first line of a multi-line value). */
export function parseBrukerPar(text: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
        const m = /^##\$([A-Za-z0-9_]+)=\s*(.*)$/.exec(line);
        if (m && !out.has(m[1])) out.set(m[1], m[2].trim());
    }
    return out;
}

const num = (par: Map<string, string> | null, key: string): number | undefined => {
    const v = par?.get(key);
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
};

const sampleTypeOf = (byteOrder: number | undefined, dtype: number | undefined): NmrSampleType | undefined => {
    if (byteOrder === undefined) return undefined;
    const big = byteOrder === 1;
    return dtype === 2 ? (big ? 'f64be' : 'f64le') : (big ? 'i32be' : 'i32le');
};

/** Sample type and axis of `kind` from the parameter files next to it (`acqus` for a FID, `procs` for a spectrum). */
export function nmrParameters(kind: 'fid' | '1r' | '2rr', acqus: Map<string, string> | null, procs: Map<string, string> | null): NmrParameters {
    if (kind === 'fid') {
        const sw = num(acqus, 'SW_h');
        const td = num(acqus, 'TD');
        const sfo = num(acqus, 'SFO1') ?? num(acqus, 'BF1');
        const bf = num(acqus, 'BF1') ?? sfo;
        const o1 = num(acqus, 'O1');
        const params: NmrParameters = {
            type: sampleTypeOf(num(acqus, 'BYTORDA'), num(acqus, 'DTYPA')),
            nucleus: acqus?.get('NUC1')?.replace(/[<>]/g, ''),
        };
        if (sw && td) params.acquisitionMs = ((td / 2) / sw) * 1000;
        if (sw && sfo && bf && o1 !== undefined) {
            const half = sw / bf / 2;
            const centre = o1 / bf;
            params.axis = { kind: 'ppm', left: centre + half, right: centre - half };
        }
        return params;
    }
    const swp = num(procs, 'SW_p');
    const sf = num(procs, 'SF');
    const offset = num(procs, 'OFFSET');
    const params: NmrParameters = {
        type: sampleTypeOf(num(procs, 'BYTORDP'), num(procs, 'DTYPP')),
        nucleus: acqus?.get('NUC1')?.replace(/[<>]/g, ''),
    };
    if (kind === '1r' && swp && sf && offset !== undefined) params.axis = { kind: 'ppm', left: offset, right: offset - swp / sf };
    return params;
}

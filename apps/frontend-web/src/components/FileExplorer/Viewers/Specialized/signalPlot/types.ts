// The common model the signal-plot viewer draws, whatever the file format.
// Each parser turns its bytes into one of these four shapes; the viewer then
// picks a canvas view for the shape (SignalPlotPreview.tsx).

/** Row of the info tab: label, value. */
export type InfoRow = [string, string];

export class SignalError extends Error {
    constructor(readonly code: 'FORMAT' | 'EMPTY' | 'UNSUPPORTED' | 'TRUNCATED', message?: string) {
        super(message ?? code);
    }
}

export interface Series {
    name: string;
    /** Palette index (or a `color` override) the line is drawn with. */
    colorIndex?: number;
    color?: string;
    x: ArrayLike<number>;
    y: ArrayLike<number>;
}

export interface Peak {
    x: number;
    y: number;
    label?: string;
}

/** One base call of a Sanger trace: x is the sample index the call sits on. */
export interface BaseCall {
    x: number;
    base: string;
    /** Phred quality, or -1 when the file has none. */
    qual: number;
}

/** Lines: chromatograms, spectra, seismograms. Many series, a shared x. */
export interface SeriesDoc {
    kind: 'series';
    format: string;
    title: string;
    series: Series[];
    /** `overlay`: every series can be on at once. `single`: pick one. */
    select: 'overlay' | 'single';
    xLabel: string;
    yLabel: string;
    /** The x axis runs from high to low (wavenumber, ppm). */
    xReverse?: boolean;
    /** Vertical sticks instead of a line (mass spectra, peak tables). */
    sticks?: boolean;
    peaks?: Peak[];
    bases?: BaseCall[];
    info: InfoRow[];
    rawText?: string;
    notes: string[];
}

export interface FcsParam {
    index: number;
    name: string;
    stain: string;
    range: number;
    /** `$PnE` decades (0 = linear). */
    decades: number;
    /** Smallest and largest value of the events read. */
    min: number;
    max: number;
    /** Smallest positive value, for a log axis. */
    minPositive: number;
}

export interface FcsDoc {
    kind: 'fcs';
    format: string;
    title: string;
    params: FcsParam[];
    /** `data[p][e]`: display values (log channels already converted to linear). */
    data: Float32Array[];
    /** Events read, and events the file declares. */
    events: number;
    total: number;
    info: InfoRow[];
    keywords: InfoRow[];
    notes: string[];
}

export interface SegyDoc {
    kind: 'segy';
    format: string;
    title: string;
    traces: number;
    samples: number;
    /** Seconds per sample. */
    dt: number;
    /** Time of the first sample, seconds. */
    delay: number;
    /** `data[trace * samples + i]` */
    data: Float32Array;
    /** Amplitude that saturates the colour scale and the wiggle width. */
    clip: number;
    textHeader: string;
    info: InfoRow[];
    notes: string[];
}

export interface LasCurve {
    name: string;
    unit: string;
    description: string;
    data: Float64Array;
}

export interface LasDoc {
    kind: 'las';
    format: string;
    title: string;
    /** The index curve (depth or time) is `curves[0]`. */
    curves: LasCurve[];
    info: InfoRow[];
    rawText: string;
    notes: string[];
}

export type SignalDoc = SeriesDoc | FcsDoc | SegyDoc | LasDoc;

/** Largest file head any of the parsers is handed. */
export const MAX_SIGNAL_BYTES = 192 * 1024 * 1024;

export const latin1 = (b: Uint8Array, start: number, end: number): string => {
    let s = '';
    const e = Math.min(end, b.length);
    for (let i = Math.max(0, start); i < e; i++) s += String.fromCharCode(b[i]);
    return s;
};

/** Latin-1 text up to the first NUL, trimmed. */
export const cstr = (b: Uint8Array, start: number, len: number): string => {
    const s = latin1(b, start, start + len);
    const z = s.indexOf('\0');
    return (z >= 0 ? s.slice(0, z) : s).trim();
};

/** Significant-digit number for the info table. */
export function fmt(v: number, sig = 6): string {
    if (!Number.isFinite(v)) return String(v);
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e9 || a < 1e-4) return v.toExponential(sig - 1).replace(/\.?0+e/, 'e');
    const s = v.toPrecision(sig);
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

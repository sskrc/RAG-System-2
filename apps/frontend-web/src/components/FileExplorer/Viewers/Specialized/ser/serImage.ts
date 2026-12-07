// Display scaling for SER frames: a histogram, the black and white points (automatic from the
// histogram, or set by hand), a gamma, and the 8-bit RGBA the canvas takes.

export type StretchMode = 'auto' | 'manual' | 'full';

export const HIST_BINS = 1024;

/** The largest value the display scale spans: the declared bit depth, unless the data is wider than it says. */
export function valueTop(depth: number, observedMax: number): number {
    const nominal = 2 ** depth - 1;
    if (observedMax <= nominal) return nominal;
    return observedMax <= 255 ? 255 : 65535;
}

export function maxOf(samples: Uint16Array): number {
    let m = 0;
    for (let i = 0; i < samples.length; i++) if (samples[i] > m) m = samples[i];
    return m;
}

/** Counts of all samples in HIST_BINS equal bins over 0..top. */
export function histogram(samples: Uint16Array, top: number): Uint32Array {
    const bins = new Uint32Array(HIST_BINS);
    const scale = HIST_BINS / (top + 1);
    for (let i = 0; i < samples.length; i++) bins[Math.min(HIST_BINS - 1, Math.floor(samples[i] * scale))]++;
    return bins;
}

const LOW_QUANTILE = 0.001;
const HIGH_QUANTILE = 0.9995;

/** Black and white points that clip the darkest 0.1 % and the brightest 0.05 % of the samples. */
export function autoRange(bins: Uint32Array, total: number, top: number): [number, number] {
    const binWidth = (top + 1) / HIST_BINS;
    let acc = 0;
    let lo = 0;
    let hi = top;
    let haveLo = false;
    for (let i = 0; i < HIST_BINS; i++) {
        acc += bins[i];
        if (!haveLo && acc >= total * LOW_QUANTILE) { lo = i * binWidth; haveLo = true; }
        if (acc >= total * HIGH_QUANTILE) { hi = (i + 1) * binWidth; break; }
    }
    if (hi - lo < 1) hi = Math.min(top, lo + 1);
    return [lo, Math.max(hi, lo + 1)];
}

/** Interleaved samples (1 or 3 per pixel) to RGBA through the black point, white point and gamma. */
export function toRgba(samples: Uint16Array, planes: number, lo: number, hi: number, gamma: number, top: number, out: Uint8ClampedArray): void {
    const lut = new Uint8ClampedArray(top + 1);
    const span = hi - lo;
    const inv = 1 / gamma;
    for (let v = 0; v <= top; v++) lut[v] = Math.round(255 * Math.pow(Math.min(1, Math.max(0, (v - lo) / span)), inv));
    const pixels = samples.length / planes;
    for (let i = 0, o = 0; i < pixels; i++, o += 4) {
        if (planes === 1) {
            const g = lut[Math.min(top, samples[i])];
            out[o] = g; out[o + 1] = g; out[o + 2] = g;
        } else {
            out[o] = lut[Math.min(top, samples[i * 3])];
            out[o + 1] = lut[Math.min(top, samples[i * 3 + 1])];
            out[o + 2] = lut[Math.min(top, samples[i * 3 + 2])];
        }
        out[o + 3] = 255;
    }
}

/** BGR to RGB in place (SER colour id 101). */
export function swapRedBlue(samples: Uint16Array): void {
    for (let i = 0; i + 2 < samples.length; i += 3) {
        const t = samples[i]; samples[i] = samples[i + 2]; samples[i + 2] = t;
    }
}

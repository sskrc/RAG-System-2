// Display scaling for FITS images: pick the value range (clip), map it onto
// 0..1 (stretch), then onto a colour (colormap LUT).
//
// Astronomical images have most pixels near the sky level and a few very
// bright stars, so a min-max linear scale shows a black frame with dots.
// The default is IRAF's zscale, which fits a line to the sorted sample and
// takes a range around the median scaled by the slope — the "what ds9 shows
// first" look.

import type { DecodedPlane } from './fitsImage';

export type ClipMode = 'minmax' | 'p995' | 'p99' | 'p95' | 'zscale';
export type StretchMode = 'linear' | 'log' | 'sqrt' | 'asinh' | 'histeq';

export const CLIP_MODES: ClipMode[] = ['zscale', 'p995', 'p99', 'p95', 'minmax'];
export const STRETCH_MODES: StretchMode[] = ['linear', 'log', 'sqrt', 'asinh', 'histeq'];

/** Value at quantile q (0..1) of an ascending sample, linearly interpolated. */
export function quantile(sorted: ArrayLike<number>, q: number): number {
    const n = sorted.length;
    if (n === 0) return NaN;
    const pos = Math.max(0, Math.min(n - 1, q * (n - 1)));
    const i = Math.floor(pos);
    const f = pos - i;
    return i + 1 < n ? sorted[i] * (1 - f) + sorted[i + 1] * f : sorted[i];
}

export interface ZScaleOptions {
    nSamples?: number;
    contrast?: number;
    maxReject?: number;
    minNpixels?: number;
    krej?: number;
    maxIterations?: number;
}

/**
 * IRAF zscale, following astropy's ZScaleInterval: fit a straight line to the
 * sorted sample with iterative k-sigma rejection (rejected points grow by 1 %
 * of the sample on each side), divide the slope by `contrast` and take the
 * range it spans around the median, clamped to the data.
 *
 * `values` need not be sorted; it is subsampled to `nSamples` evenly.
 */
export function zscale(values: ArrayLike<number>, opts: ZScaleOptions = {}): [number, number] {
    const {
        nSamples = 1000, contrast = 0.25, maxReject = 0.5, minNpixels = 5, krej = 2.5, maxIterations = 5,
    } = opts;
    const finite: number[] = [];
    const step = Math.max(1, values.length / nSamples);
    for (let p = 0; p < values.length && finite.length < nSamples; p += step) {
        const v = values[Math.floor(p)];
        if (Number.isFinite(v)) finite.push(v);
    }
    if (finite.length === 0) return [0, 1];
    const s = Float64Array.from(finite).sort();
    const n = s.length;
    let vmin = s[0];
    let vmax = s[n - 1];

    const minpix = Math.max(minNpixels, Math.floor(n * maxReject));
    const ngrow = Math.max(1, Math.floor(n * 0.01));
    let bad = new Uint8Array(n);
    let ngood = n;
    let lastNgood = n + 1;
    let slope = 0, intercept = 0;
    let fitted = false;

    for (let iter = 0; iter < maxIterations; iter++) {
        if (ngood >= lastNgood || ngood < minpix) break;
        // Weighted least squares on the good points.
        let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (let i = 0; i < n; i++) {
            if (bad[i]) continue;
            sw++; sx += i; sy += s[i]; sxx += i * i; sxy += i * s[i];
        }
        const den = sw * sxx - sx * sx;
        slope = den !== 0 ? (sw * sxy - sx * sy) / den : 0;
        intercept = (sy - slope * sx) / sw;
        fitted = true;

        let mean = 0, m2 = 0, k = 0;
        const flat = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            flat[i] = s[i] - (intercept + slope * i);
            if (!bad[i]) { k++; const d = flat[i] - mean; mean += d / k; m2 += d * (flat[i] - mean); }
        }
        const threshold = krej * Math.sqrt(k > 0 ? m2 / k : 0);
        const rej = new Uint8Array(n);
        for (let i = 0; i < n; i++) if (bad[i] || flat[i] < -threshold || flat[i] > threshold) rej[i] = 1;
        // numpy.convolve(bad, ones(ngrow), mode='same'): each rejected point
        // also rejects the ngrow-wide window centred on it.
        const grown = new Uint8Array(n);
        const lo = Math.floor((ngrow - 1) / 2), hi = ngrow - 1 - lo;
        for (let i = 0; i < n; i++) {
            if (!rej[i]) continue;
            for (let j = Math.max(0, i - hi); j <= Math.min(n - 1, i + lo); j++) grown[j] = 1;
        }
        bad = grown;
        lastNgood = ngood;
        ngood = 0;
        for (let i = 0; i < n; i++) if (!bad[i]) ngood++;
    }

    if (fitted && ngood >= minpix) {
        if (contrast > 0) slope /= contrast;
        const center = Math.floor((n - 1) / 2);
        const median = n % 2 ? s[center] : (s[center] + s[center + 1]) / 2;
        vmin = Math.max(vmin, median - (center - 1) * slope);
        vmax = Math.min(vmax, median + (n - center) * slope);
    }
    return [vmin, vmax];
}

export function clipRange(plane: DecodedPlane, mode: ClipMode): [number, number] {
    const { sample } = plane;
    if (sample.length === 0) return [0, 1];
    let lo: number, hi: number;
    switch (mode) {
        case 'minmax': lo = plane.min; hi = plane.max; break;
        case 'p995': lo = quantile(sample, 0.0025); hi = quantile(sample, 0.9975); break;
        case 'p99': lo = quantile(sample, 0.005); hi = quantile(sample, 0.995); break;
        case 'p95': lo = quantile(sample, 0.025); hi = quantile(sample, 0.975); break;
        case 'zscale': [lo, hi] = zscale(sample); break;
    }
    if (!(hi > lo)) {
        // A flat image (or a flat core): widen so something is drawn.
        if (plane.max > plane.min) { lo = plane.min; hi = plane.max; } else { hi = lo + 1; }
    }
    return [lo, hi];
}

/** Levels the 0..1 input is quantised to before the stretch is applied. */
export const LEVELS = 4096;

/**
 * Stretch as a table: index = quantised normalised value (0..LEVELS-1),
 * entry = output 0..255. `histeq` needs the data's distribution inside the
 * clip range, taken from the sorted sample.
 */
export function stretchTable(mode: StretchMode, sample?: ArrayLike<number>, lo = 0, hi = 1): Uint8Array {
    const out = new Uint8Array(LEVELS);
    if (mode === 'histeq') {
        const hist = new Float64Array(LEVELS);
        let total = 0;
        if (sample && hi > lo) {
            for (let i = 0; i < sample.length; i++) {
                const t = (sample[i] - lo) / (hi - lo);
                if (!(t >= 0 && t <= 1)) continue;
                hist[Math.min(LEVELS - 1, Math.floor(t * LEVELS))]++;
                total++;
            }
        }
        if (total === 0) return stretchTable('linear');
        let acc = 0;
        for (let i = 0; i < LEVELS; i++) {
            acc += hist[i];
            out[i] = Math.round((acc / total) * 255);
        }
        return out;
    }
    const a = 1000; // ds9's log exponent
    const asinhK = 10;
    for (let i = 0; i < LEVELS; i++) {
        const t = i / (LEVELS - 1);
        let y: number;
        switch (mode) {
            case 'log': y = Math.log10(a * t + 1) / Math.log10(a + 1); break;
            case 'sqrt': y = Math.sqrt(t); break;
            case 'asinh': y = Math.asinh(asinhK * t) / Math.asinh(asinhK); break;
            default: y = t;
        }
        out[i] = Math.round(Math.max(0, Math.min(1, y)) * 255);
    }
    return out;
}

/**
 * Paint a decoded plane into RGBA, flipped so the first output row is the
 * TOP of the picture (FITS row 0 is the bottom). `lut` is 256 RGB triples.
 * NaN pixels are left transparent so the stage shows through.
 */
export function renderRGBA(
    plane: DecodedPlane, lo: number, hi: number, table: Uint8Array, lut: Uint8Array, invert: boolean,
    out?: Uint8ClampedArray,
): Uint8ClampedArray {
    const { data, dw, dh } = plane;
    const rgba = out ?? new Uint8ClampedArray(dw * dh * 4);
    const scale = hi > lo ? (LEVELS - 1) / (hi - lo) : 0;
    for (let r = 0; r < dh; r++) {
        const src = (dh - 1 - r) * dw;
        let o = r * dw * 4;
        for (let c = 0; c < dw; c++, o += 4) {
            const v = data[src + c];
            if (v !== v) { rgba[o + 3] = 0; continue; }
            let q = (v - lo) * scale;
            q = q < 0 ? 0 : q > LEVELS - 1 ? LEVELS - 1 : q;
            let idx = table[q | 0];
            if (invert) idx = 255 - idx;
            const l = idx * 3;
            rgba[o] = lut[l]; rgba[o + 1] = lut[l + 1]; rgba[o + 2] = lut[l + 2]; rgba[o + 3] = 255;
        }
    }
    return rgba;
}

/**
 * Histogram of the sorted sample over [min, max], `bins` buckets. Returned
 * with its own range so the caller can place the clip markers.
 */
export function histogram(sorted: ArrayLike<number>, bins = 128): { counts: Float64Array; min: number; max: number } {
    const counts = new Float64Array(bins);
    const n = sorted.length;
    if (n === 0) return { counts, min: 0, max: 1 };
    // Use the 0.1..99.9 % range: one hot pixel would otherwise squash the rest into a single bar.
    let min = quantile(sorted, 0.001);
    let max = quantile(sorted, 0.999);
    if (!(max > min)) { min = sorted[0]; max = sorted[n - 1]; }
    if (!(max > min)) max = min + 1;
    const k = bins / (max - min);
    for (let i = 0; i < n; i++) {
        const b = Math.floor((sorted[i] - min) * k);
        if (b >= 0 && b < bins) counts[b]++;
        else if (b === bins) counts[bins - 1]++;
    }
    return { counts, min, max };
}

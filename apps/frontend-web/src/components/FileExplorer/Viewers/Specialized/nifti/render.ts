import type { NiftiVolume } from './niftiParser';
import { sliceIndexing, type SliceGeometry } from './orientation';

// Intensity statistics and slice → RGBA. All loops write into caller-owned
// typed arrays; nothing allocates per voxel.

export interface VolumeStats {
    min: number;
    max: number;
    /** 2nd / 98th percentile, from a strided sample. */
    p2: number;
    p98: number;
    /** Count of voxels sampled for the percentiles. */
    sampled: number;
}

/** Cap on the percentile sample. */
export const STATS_SAMPLE = 1 << 18;

/** Min/max over the whole volume `t`, percentiles over a strided sample of it. */
export function volumeStats(vol: NiftiVolume, t: number): VolumeStats {
    const vs = vol.nx * vol.ny * vol.nz;
    const { data, slope, inter } = vol;
    const start = t * vs;
    let min = Infinity, max = -Infinity;
    for (let i = start, e = start + vs; i < e; i++) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
    }
    const stride = Math.max(1, Math.floor(vs / STATS_SAMPLE));
    const sample = new Float32Array(Math.ceil(vs / stride));
    let n = 0;
    for (let i = start, e = start + vs; i < e; i += stride) {
        const v = data[i];
        if (v === v && v !== Infinity && v !== -Infinity) sample[n++] = v;
    }
    const s = sample.subarray(0, n).sort();
    const pick = (q: number) => (n ? s[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))] : 0);
    const scale = (v: number) => v * slope + inter;
    let lo = scale(min), hi = scale(max);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = scale(pick(0)); hi = scale(pick(1)); }
    let p2 = scale(pick(0.02)), p98 = scale(pick(0.98));
    if (slope < 0) { [lo, hi] = [hi, lo]; [p2, p98] = [p98, p2]; }
    return { min: lo, max: hi, p2, p98, sampled: n };
}

/**
 * Scalar slice → RGBA via a 256-entry LUT. NaN (and anything outside a
 * degenerate window) is left transparent so the stage shows through.
 */
export function renderScalar(
    values: Float32Array, count: number, lo: number, hi: number, lut: Uint8Array, out: Uint8ClampedArray,
): void {
    const span = hi - lo;
    for (let p = 0, q = 0; p < count; p++, q += 4) {
        const v = values[p];
        if (v !== v) { out[q + 3] = 0; continue; }
        let idx = span > 0 ? ((v - lo) * 255) / span + 0.5 : (v >= lo ? 255 : 0);
        idx = idx < 0 ? 0 : idx > 255 ? 255 : idx | 0;
        const l = idx * 3;
        out[q] = lut[l]; out[q + 1] = lut[l + 1]; out[q + 2] = lut[l + 2]; out[q + 3] = 255;
    }
}

/** RGB24 / RGBA32 slice straight to RGBA (the file's own colours); `stride` as in `extractSlice`. */
export function renderColor(vol: NiftiVolume, g: SliceGeometry, fixed: number, t: number, out: Uint8ClampedArray, stride = 1): void {
    const { base, colStep, rowStep } = sliceIndexing(vol, g, fixed, t);
    const c = vol.components;
    const d = vol.data;
    let q = 0;
    for (let r = 0; r < g.height; r += stride) {
        let idx = base + r * rowStep;
        for (let col = 0; col < g.width; col += stride, idx += colStep * stride) {
            const o = idx * c;
            out[q] = d[o]; out[q + 1] = d[o + 1]; out[q + 2] = d[o + 2];
            out[q + 3] = c === 4 ? d[o + 3] : 255;
            q += 4;
        }
    }
}

/** Human formatting for a voxel value. */
export function formatValue(v: number): string {
    if (!Number.isFinite(v)) return String(v);
    if (Number.isInteger(v) && Math.abs(v) < 1e9) return String(v);
    const a = Math.abs(v);
    if (a !== 0 && (a < 1e-3 || a >= 1e6)) return v.toExponential(3);
    const s = v.toPrecision(5);
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

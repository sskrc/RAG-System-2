import type { HdrSamples } from './types';

/** The linear-light to display step: sRGB's curve. */
const encode = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/**
 * The float samples as 8-bit RGBA: scaled by 2^exposure, then (for linear
 * light with `toneMap`) squeezed by Reinhard's `v / (1 + v)` so highlights
 * roll off; then sRGB-encoded. Display-referred samples only get the
 * exposure and a clamp.
 */
export const renderHdr = (hdr: HdrSamples, width: number, height: number, exposure: number, toneMap: boolean): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(width * height * 4);
    const gain = Math.pow(2, exposure);
    for (let i = 0, n = width * height; i < n; i++) {
        for (let c = 0; c < 3; c++) {
            let v = hdr.data[i * 3 + c] * gain;
            if (!Number.isFinite(v)) v = 0;
            if (hdr.linear) {
                if (toneMap) v = v / (1 + v);
                v = encode(Math.min(Math.max(v, 0), 1));
            }
            out[i * 4 + c] = v * 255;
        }
        out[i * 4 + 3] = 255;
    }
    return out;
};

/** The exposure (in stops) that puts the average linear luminance near middle grey: a starting point for a dark or bright PFM. */
export const autoExposure = (hdr: HdrSamples): number => {
    if (!hdr.linear) return 0;
    let sum = 0;
    let count = 0;
    const step = Math.max(1, Math.floor(hdr.data.length / 3 / 20000));
    for (let i = 0; i < hdr.data.length; i += 3 * step) {
        const y = 0.2126 * hdr.data[i] + 0.7152 * hdr.data[i + 1] + 0.0722 * hdr.data[i + 2];
        if (Number.isFinite(y) && y > 0) { sum += Math.log2(y); count++; }
    }
    if (!count) return 0;
    return Math.max(-6, Math.min(6, Math.round((-2.5 - sum / count) * 2) / 2));
};

// Pixel access for FITS image HDUs.
//
// Pixels are big-endian integers (BITPIX 8, 16, 32, 64; 8 is unsigned) or
// IEEE floats (BITPIX -32, -64). The physical value is BZERO + BSCALE * raw;
// an integer equal to BLANK is undefined and becomes NaN.
//
// For display a plane is decoded into a Float32Array, strided down so it never
// exceeds MAX_DISPLAY_PIXELS. The cursor readout does NOT use that copy: it
// reads the one pixel it needs from the original bytes, so the value shown is
// exact at every zoom and every stride.

import { hduNumber, imageShape, type FitsHdu } from './fitsParser';

/** Display budget: a 4096 x 4096 plane decodes at full resolution, anything larger is strided. */
export const MAX_DISPLAY_PIXELS = 4096 * 4096;

export interface PixelFormat {
    bytes: number;
    read: (dv: DataView, off: number) => number;
    integer: boolean;
    bscale: number;
    bzero: number;
    blank: number | null;
}

export function pixelFormat(h: FitsHdu): PixelFormat {
    const bscale = hduNumber(h, 'BSCALE', 1);
    const bzero = hduNumber(h, 'BZERO', 0);
    const b = h.values.get('BLANK');
    const blank = typeof b === 'number' ? b : null;
    const base = { bscale, bzero, blank };
    switch (h.bitpix) {
        case 8: return { ...base, bytes: 1, integer: true, read: (dv, o) => dv.getUint8(o) };
        case 16: return { ...base, bytes: 2, integer: true, read: (dv, o) => dv.getInt16(o, false) };
        case 32: return { ...base, bytes: 4, integer: true, read: (dv, o) => dv.getInt32(o, false) };
        case 64: return { ...base, bytes: 8, integer: true, read: (dv, o) => Number(dv.getBigInt64(o, false)) };
        case -32: return { ...base, bytes: 4, integer: false, blank: null, read: (dv, o) => dv.getFloat32(o, false) };
        case -64: return { ...base, bytes: 8, integer: false, blank: null, read: (dv, o) => dv.getFloat64(o, false) };
        default: throw new Error(`BITPIX ${h.bitpix}`);
    }
}

const physical = (f: PixelFormat, raw: number): number => {
    if (f.blank !== null && raw === f.blank) return NaN;
    return f.bzero + f.bscale * raw;
};

/**
 * One pixel's physical value. x, y are 0-based (x along NAXIS1, y along
 * NAXIS2); NaN outside the image or past the end of a truncated file.
 */
export function readPixel(buf: ArrayBuffer, h: FitsHdu, x: number, y: number, plane = 0): number {
    const { width, height, planes } = imageShape(h);
    if (x < 0 || y < 0 || x >= width || y >= height || plane < 0 || plane >= planes) return NaN;
    const f = pixelFormat(h);
    const off = h.dataStart + ((plane * height + y) * width + x) * f.bytes;
    if (off + f.bytes > buf.byteLength) return NaN;
    return physical(f, f.read(new DataView(buf), off));
}

export interface DecodedPlane {
    /** Row-major, row 0 = FITS y = 0 (the BOTTOM of the picture). */
    data: Float32Array;
    /** Displayed size. */
    dw: number;
    dh: number;
    /** Every `stride`-th pixel in each direction. */
    stride: number;
    width: number;
    height: number;
    min: number;
    max: number;
    /** Count of finite pixels in `data`. */
    finite: number;
    /** Sorted sample of finite values (at most SAMPLE_SIZE), for percentiles and zscale. */
    sample: Float32Array;
}

export const SAMPLE_SIZE = 100_000;

/**
 * The smallest stride whose strided plane fits `budget` pixels. The pixel
 * count only falls as the stride grows, so a binary search over
 * [1, longest side] finds it in at most ~50 steps; counting up one by one
 * took ~2 x 10^11 steps for a (truncated) 10^15 x 10^15 image (PA-205).
 * Sides must be finite.
 */
export function strideFor(width: number, height: number, budget = MAX_DISPLAY_PIXELS): number {
    const fits = (s: number) => Math.ceil(width / s) * Math.ceil(height / s) <= budget;
    if (fits(1)) return 1;
    let lo = 1; // does not fit
    let hi = Math.max(1, width, height); // fits: at most one pixel per side
    if (!Number.isFinite(hi)) throw new RangeError('image size is not finite');
    while (hi - lo > 1) {
        const mid = Math.floor(lo + (hi - lo) / 2);
        if (fits(mid)) hi = mid;
        else lo = mid;
    }
    return hi;
}

export function decodePlane(buf: ArrayBuffer, h: FitsHdu, plane = 0, budget = MAX_DISPLAY_PIXELS): DecodedPlane {
    const { width, height } = imageShape(h);
    const f = pixelFormat(h);
    const stride = strideFor(width, height, budget);
    const dw = Math.ceil(width / stride);
    const dh = Math.ceil(height / stride);
    const data = new Float32Array(dw * dh);
    const dv = new DataView(buf);
    const planeStart = h.dataStart + plane * width * height * f.bytes;
    const end = buf.byteLength;
    let min = Infinity, max = -Infinity, finite = 0;
    const { bscale, bzero, blank, read, bytes } = f;
    const identity = bscale === 1 && bzero === 0;

    for (let r = 0; r < dh; r++) {
        const rowOff = planeStart + r * stride * width * bytes;
        const outRow = r * dw;
        for (let c = 0; c < dw; c++) {
            const off = rowOff + c * stride * bytes;
            let v: number;
            if (off + bytes > end) v = NaN;
            else {
                const raw = read(dv, off);
                v = blank !== null && raw === blank ? NaN : (identity ? raw : bzero + bscale * raw);
            }
            data[outRow + c] = v;
            if (v === v && v !== Infinity && v !== -Infinity) {
                finite++;
                if (v < min) min = v;
                if (v > max) max = v;
            }
        }
    }
    return { data, dw, dh, stride, width, height, min, max, finite, sample: sampleSorted(data, finite) };
}

/** Evenly spaced finite values, sorted ascending. */
export function sampleSorted(data: Float32Array, finiteCount?: number, size = SAMPLE_SIZE): Float32Array {
    const n = finiteCount ?? data.reduce((a, v) => (Number.isFinite(v) ? a + 1 : a), 0);
    if (n === 0) return new Float32Array(0);
    const step = Math.max(1, n / size);
    const out = new Float32Array(Math.min(n, size));
    let k = 0, seen = 0, next = 0;
    for (let i = 0; i < data.length && k < out.length; i++) {
        const v = data[i];
        if (!Number.isFinite(v)) continue;
        if (seen >= next) { out[k++] = v; next += step; }
        seen++;
    }
    return out.subarray(0, k).sort();
}

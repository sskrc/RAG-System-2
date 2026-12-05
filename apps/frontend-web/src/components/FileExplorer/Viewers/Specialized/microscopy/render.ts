import type { PixelArray } from './types';

export interface PlaneStats {
    min: number;
    max: number;
    /** The display range the viewer starts with: where 0.5 % and 99.5 % of the samples lie. */
    lo: number;
    hi: number;
}

const BINS = 2048;

/** Range and a robust starting window of a plane (non-finite samples are skipped). */
export function planeStats(data: PixelArray): PlaneStats {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
    }
    if (!(min <= max)) return { min: 0, max: 1, lo: 0, hi: 1 };
    const span = max - min || 1;
    const hist = new Uint32Array(BINS);
    let n = 0;
    for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (!Number.isFinite(v)) continue;
        hist[Math.min(BINS - 1, Math.floor(((v - min) / span) * BINS))]++;
        n++;
    }
    const at = (fraction: number) => {
        let sum = 0;
        for (let b = 0; b < BINS; b++) {
            sum += hist[b];
            if (sum >= n * fraction) return min + ((b + 1) / BINS) * span;
        }
        return max;
    };
    const lo = at(0.005), hi = at(0.995);
    return { min, max, lo: Math.min(lo, hi), hi: hi > lo ? hi : max > min ? max : min + 1 };
}

export interface Layer {
    data: PixelArray;
    lo: number;
    hi: number;
    /** 0xRRGGBB */
    color: number;
}

/** The layers added into RGBA pixels, each scaled over its own display range. */
export function compositeLayers(layers: Layer[], pixels: number, out: Uint8ClampedArray): void {
    out.fill(255);
    const red = new Float32Array(pixels), green = new Float32Array(pixels), blue = new Float32Array(pixels);
    for (const layer of layers) {
        const r = ((layer.color >> 16) & 255) / 255, g = ((layer.color >> 8) & 255) / 255, b = (layer.color & 255) / 255;
        const scale = 1 / (layer.hi - layer.lo || 1);
        const { data } = layer;
        for (let i = 0; i < pixels; i++) {
            const t = (data[i] - layer.lo) * scale;
            const v = t < 0 || Number.isNaN(t) ? 0 : t > 1 ? 1 : t;
            red[i] += v * r;
            green[i] += v * g;
            blue[i] += v * b;
        }
    }
    for (let i = 0; i < pixels; i++) {
        out[i * 4] = Math.min(1, red[i]) * 255;
        out[i * 4 + 1] = Math.min(1, green[i]) * 255;
        out[i * 4 + 2] = Math.min(1, blue[i]) * 255;
    }
}

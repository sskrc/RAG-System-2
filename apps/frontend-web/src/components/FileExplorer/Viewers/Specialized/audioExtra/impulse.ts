/**
 * Room-acoustics views of an impulse response: the Schroeder energy decay curve, reverberation
 * times read off it, and the magnitude response.
 *
 * The decay curve is the backward integral of the squared response, `EDC(t) = ∫t..T h²`, in dB
 * relative to the whole. The integral stops where the tail meets the noise floor (taken from the
 * last tenth of the file), so noise does not bend the end of the curve upward. RT60 is the slope
 * of a straight line fitted over -5..-25 dB (T20) or -5..-35 dB (T30), taken as the time for a
 * 60 dB fall; EDT fits 0..-10 dB.
 */

import type { PcmClip } from './pcm';

export interface Rt60 {
    edt: number | null;
    t20: number | null;
    t30: number | null;
}

export interface IrAnalysis {
    /** Seconds from the start of the file to the loudest sample. */
    peakTime: number;
    peakDb: number;
    /** Seconds the decay was integrated over (peak to noise floor). */
    usedSeconds: number;
    noiseDb: number;
    /** Decay curve in dB, evenly spaced from the peak to the end of `usedSeconds`. */
    edc: Float32Array;
    rt60: Rt60;
    /** Log-spaced frequencies in Hz and the magnitude in dB (0 at the maximum). */
    freqs: Float32Array;
    magnitudeDb: Float32Array;
}

const EDC_POINTS = 800;
const SPECTRUM_POINTS = 240;
const MAX_FFT = 65536;

function fft(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k, b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr; im[b] = im[a] - ti;
                re[a] += tr; im[a] += ti;
                const nr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr; cr = nr;
            }
        }
    }
}

/** Time in seconds for a 60 dB decay from a line fitted to the curve between `from` and `to` dB (both negative). */
function fitDecay(edc: Float32Array, step: number, from: number, to: number): number | null {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < edc.length; i++) {
        const y = edc[i];
        if (y <= from && y >= to) {
            const x = i * step;
            n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
        }
    }
    if (n < 4) return null;
    const den = n * sxx - sx * sx;
    if (den === 0) return null;
    const slope = (n * sxy - sx * sy) / den; // dB per second
    if (!(slope < 0)) return null;
    // The curve has to actually reach the lower bound, or the line is an extrapolation of noise.
    if (edc[edc.length - 1] > to + 1) return null;
    return -60 / slope;
}

export function analyzeIr(clip: PcmClip, channel: number): IrAnalysis {
    const x = clip.channels[Math.min(channel, clip.channels.length - 1)];
    const n = x.length;
    const rate = clip.sampleRate;
    let peak = 0, peakAt = 0;
    for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) { peak = a; peakAt = i; } }

    // The noise floor: mean energy over the last tenth.
    const tail = Math.max(1, Math.floor(n / 10));
    let noise = 0;
    for (let i = n - tail; i < n; i++) noise += x[i] * x[i];
    noise = Math.max(noise / tail, 1e-16);

    // End of the usable decay: the first 10 ms block after the peak at (or under) twice the noise energy.
    const block = Math.max(16, Math.round(rate * 0.01));
    let end = n;
    for (let s = peakAt + block; s + block <= n; s += block) {
        let e = 0;
        for (let i = s; i < s + block; i++) e += x[i] * x[i];
        if (e / block <= noise * 2) { end = s; break; }
    }
    end = Math.max(end, Math.min(n, peakAt + block * 4));

    // Backward integral, then sampled to a fixed number of points.
    const len = end - peakAt;
    const cum = new Float64Array(len + 1);
    for (let i = len - 1; i >= 0; i--) cum[i] = cum[i + 1] + x[peakAt + i] * x[peakAt + i];
    const total = cum[0] || 1e-30;
    const points = Math.min(EDC_POINTS, Math.max(2, len));
    const edc = new Float32Array(points);
    for (let k = 0; k < points; k++) {
        const v = cum[Math.min(len, Math.floor((k * len) / (points - 1)))] / total;
        edc[k] = 10 * Math.log10(Math.max(v, 1e-12));
    }
    const step = len / rate / (points - 1);
    const rt60: Rt60 = { edt: fitDecay(edc, step, 0, -10), t20: fitDecay(edc, step, -5, -25), t30: fitDecay(edc, step, -5, -35) };

    // Magnitude response of the response from its peak on.
    const take = Math.min(len, MAX_FFT);
    let size = 1;
    while (size < take) size <<= 1;
    size = Math.max(256, size);
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < take; i++) re[i] = x[peakAt + i];
    fft(re, im);
    const half = size / 2;
    const power = new Float64Array(half);
    let maxP = 1e-30;
    for (let i = 0; i < half; i++) { power[i] = re[i] * re[i] + im[i] * im[i]; if (power[i] > maxP) maxP = power[i]; }
    const top = Math.min(20000, rate / 2 * 0.98);
    const freqs = new Float32Array(SPECTRUM_POINTS), magnitudeDb = new Float32Array(SPECTRUM_POINTS);
    const lo = 20;
    for (let k = 0; k < SPECTRUM_POINTS; k++) {
        const f = lo * (top / lo) ** (k / (SPECTRUM_POINTS - 1));
        // Average the power over a sixth of an octave either side.
        const a = Math.max(1, Math.floor((f * 2 ** (-1 / 6) * size) / rate));
        const b = Math.min(half - 1, Math.max(a, Math.ceil((f * 2 ** (1 / 6) * size) / rate)));
        let p = 0;
        for (let i = a; i <= b; i++) p += power[i];
        p /= b - a + 1;
        freqs[k] = f;
        magnitudeDb[k] = 10 * Math.log10(Math.max(p / maxP, 1e-14));
    }
    return {
        peakTime: peakAt / rate, peakDb: 20 * Math.log10(Math.max(peak, 1e-9)),
        usedSeconds: len / rate, noiseDb: 10 * Math.log10(noise), edc, rt60, freqs, magnitudeDb,
    };
}

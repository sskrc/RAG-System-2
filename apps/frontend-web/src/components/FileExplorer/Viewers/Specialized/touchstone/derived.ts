// Quantities derived from one network parameter trace. Pure functions over
// packed arrays so they can be tested without a canvas.

import { cabs, cdiv, cmul, type C } from './complex';

/** One (i, j) entry across all frequencies, as separate re / im arrays. */
export interface Trace { re: Float64Array; im: Float64Array }

export function extractTrace(arr: Float64Array, n: number, nf: number, i: number, j: number): Trace {
    const re = new Float64Array(nf), im = new Float64Array(nf);
    for (let k = 0; k < nf; k++) {
        const p = 2 * ((k * n + i) * n + j);
        re[k] = arr[p];
        im[k] = arr[p + 1];
    }
    return { re, im };
}

export const magDb = (m: number): number => 20 * Math.log10(m);

export function dbTrace(t: Trace): Float64Array {
    const out = new Float64Array(t.re.length);
    for (let k = 0; k < out.length; k++) out[k] = magDb(Math.hypot(t.re[k], t.im[k]));
    return out;
}

export function magTrace(t: Trace): Float64Array {
    const out = new Float64Array(t.re.length);
    for (let k = 0; k < out.length; k++) out[k] = Math.hypot(t.re[k], t.im[k]);
    return out;
}

/** Phase in radians, wrapped to (−π, π]. */
export function phaseRad(t: Trace): Float64Array {
    const out = new Float64Array(t.re.length);
    for (let k = 0; k < out.length; k++) out[k] = Math.atan2(t.im[k], t.re[k]);
    return out;
}

/** Remove the 2π jumps between neighbouring samples. */
export function unwrap(ph: Float64Array): Float64Array {
    const out = new Float64Array(ph.length);
    let off = 0;
    for (let k = 0; k < ph.length; k++) {
        if (k > 0) {
            const d = ph[k] - ph[k - 1];
            if (d > Math.PI) off -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
            else if (d < -Math.PI) off += 2 * Math.PI * Math.round(-d / (2 * Math.PI));
        }
        out[k] = ph[k] + off;
    }
    return out;
}

export function phaseDeg(t: Trace, unwrapped: boolean): Float64Array {
    const r = phaseRad(t);
    const p = unwrapped ? unwrap(r) : r;
    const out = new Float64Array(p.length);
    for (let k = 0; k < p.length; k++) out[k] = (p[k] * 180) / Math.PI;
    return out;
}

/**
 * Group delay τ = −dφ/dω in seconds, from the unwrapped phase. Central
 * differences inside, one-sided at the ends; NaN where two samples share a
 * frequency.
 */
export function groupDelay(t: Trace, freqs: Float64Array): Float64Array {
    const ph = unwrap(phaseRad(t));
    const n = ph.length;
    const out = new Float64Array(n);
    if (n < 2) { out.fill(NaN); return out; }
    for (let k = 0; k < n; k++) {
        const a = k === 0 ? 0 : k - 1;
        const b = k === n - 1 ? n - 1 : k + 1;
        const dw = 2 * Math.PI * (freqs[b] - freqs[a]);
        out[k] = dw !== 0 ? -(ph[b] - ph[a]) / dw : NaN;
    }
    return out;
}

export const vswr = (g: number): number => (g >= 1 ? Infinity : (1 + g) / (1 - g));
export const returnLoss = (g: number): number => -magDb(g);

/** Z = R (1 + Γ) / (1 − Γ). */
export const gammaToZ = (g: C, r: number): C => {
    const z = cdiv([1 + g[0], g[1]], [1 - g[0], -g[1]]);
    return [z[0] * r, z[1] * r];
};

export interface Stability { k: Float64Array; delta: Float64Array; mu: Float64Array }

/** Rollett K, |Δ| and the Edwards-Sinsky μ for a 2-port S matrix array. */
export function stability2(s: Float64Array, nf: number): Stability {
    const k = new Float64Array(nf), delta = new Float64Array(nf), mu = new Float64Array(nf);
    for (let q = 0; q < nf; q++) {
        const o = 8 * q;
        const s11: C = [s[o], s[o + 1]], s12: C = [s[o + 2], s[o + 3]];
        const s21: C = [s[o + 4], s[o + 5]], s22: C = [s[o + 6], s[o + 7]];
        const p1 = cmul(s11, s22), p2 = cmul(s12, s21);
        const d: C = [p1[0] - p2[0], p1[1] - p2[1]];
        const dm = cabs(d);
        const a11 = cabs(s11), a22 = cabs(s22), a1221 = cabs(p2);
        k[q] = (1 - a11 * a11 - a22 * a22 + dm * dm) / (2 * a1221);
        delta[q] = dm;
        // μ = (1 − |S11|²) / (|S22 − Δ·S11*| + |S12 S21|)
        const ds = cmul(d, [s11[0], -s11[1]]);
        mu[q] = (1 - a11 * a11) / (Math.hypot(s22[0] - ds[0], s22[1] - ds[1]) + a1221);
    }
    return { k, delta, mu };
}

/** Index of the sample nearest to f in an ascending array. */
export function nearestIndex(freqs: Float64Array, f: number): number {
    let lo = 0, hi = freqs.length - 1;
    if (hi <= 0) return 0;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (freqs[mid] < f) lo = mid; else hi = mid;
    }
    return Math.abs(freqs[lo] - f) <= Math.abs(freqs[hi] - f) ? lo : hi;
}

/**
 * Lazily computed per-trace series for one parsed file, so switching tabs or
 * toggling a trace does not recompute the other 63 entries of an 8-port.
 */
export interface TraceCache {
    trace(i: number, j: number): Trace;
    db(i: number, j: number): Float64Array;
    phase(i: number, j: number, unwrapped: boolean): Float64Array;
    delay(i: number, j: number): Float64Array;
}

export function createTraceCache(arr: Float64Array, n: number, freqs: Float64Array): TraceCache {
    const nf = freqs.length;
    const memo = new Map<string, Float64Array | Trace>();
    const get = <T extends Float64Array | Trace>(key: string, make: () => T): T => {
        let v = memo.get(key) as T | undefined;
        if (!v) { v = make(); memo.set(key, v); }
        return v;
    };
    const trace = (i: number, j: number) => get(`t${i},${j}`, () => extractTrace(arr, n, nf, i, j));
    return {
        trace,
        db: (i, j) => get(`d${i},${j}`, () => dbTrace(trace(i, j))),
        phase: (i, j, u) => get(`p${u ? 'u' : 'w'}${i},${j}`, () => phaseDeg(trace(i, j), u)),
        delay: (i, j) => get(`g${i},${j}`, () => groupDelay(trace(i, j), freqs)),
    };
}

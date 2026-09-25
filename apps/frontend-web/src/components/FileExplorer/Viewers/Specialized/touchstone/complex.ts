// Small complex-number and complex-matrix helpers for the Touchstone viewer.
// Matrices are row-major arrays of [re, im] pairs packed into a Float64Array
// of length 2·n·n; the parser stores every frequency point that way.

export type C = [number, number];

export const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
export const cdiv = (a: C, b: C): C => {
    const d = b[0] * b[0] + b[1] * b[1];
    return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
export const cabs = (a: C): number => Math.hypot(a[0], a[1]);

/** dB / angle(deg) → re, im. */
export const fromDbAngle = (db: number, deg: number): C => {
    const m = 10 ** (db / 20);
    const r = (deg * Math.PI) / 180;
    return [m * Math.cos(r), m * Math.sin(r)];
};

/** magnitude / angle(deg) → re, im. */
export const fromMagAngle = (mag: number, deg: number): C => {
    const r = (deg * Math.PI) / 180;
    return [mag * Math.cos(r), mag * Math.sin(r)];
};

/** Complex matrix product, both n×n packed. */
export function matMul(a: Float64Array, b: Float64Array, n: number): Float64Array {
    const out = new Float64Array(2 * n * n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            let re = 0, im = 0;
            for (let k = 0; k < n; k++) {
                const ar = a[2 * (i * n + k)], ai = a[2 * (i * n + k) + 1];
                const br = b[2 * (k * n + j)], bi = b[2 * (k * n + j) + 1];
                re += ar * br - ai * bi;
                im += ar * bi + ai * br;
            }
            out[2 * (i * n + j)] = re;
            out[2 * (i * n + j) + 1] = im;
        }
    }
    return out;
}

/** Complex matrix inverse by Gauss-Jordan with partial pivoting. Null when singular. */
export function matInv(m: Float64Array, n: number): Float64Array | null {
    const a = Float64Array.from(m);
    const inv = new Float64Array(2 * n * n);
    for (let i = 0; i < n; i++) inv[2 * (i * n + i)] = 1;
    for (let col = 0; col < n; col++) {
        let piv = col, best = -1;
        for (let r = col; r < n; r++) {
            const v = Math.hypot(a[2 * (r * n + col)], a[2 * (r * n + col) + 1]);
            if (v > best) { best = v; piv = r; }
        }
        if (!(best > 1e-300)) return null;
        if (piv !== col) {
            for (let k = 0; k < 2 * n; k++) {
                const ia = 2 * col * n + k, ib = 2 * piv * n + k;
                let t = a[ia]; a[ia] = a[ib]; a[ib] = t;
                t = inv[ia]; inv[ia] = inv[ib]; inv[ib] = t;
            }
        }
        const p: C = [a[2 * (col * n + col)], a[2 * (col * n + col) + 1]];
        for (let k = 0; k < n; k++) {
            const x = cdiv([a[2 * (col * n + k)], a[2 * (col * n + k) + 1]], p);
            a[2 * (col * n + k)] = x[0]; a[2 * (col * n + k) + 1] = x[1];
            const y = cdiv([inv[2 * (col * n + k)], inv[2 * (col * n + k) + 1]], p);
            inv[2 * (col * n + k)] = y[0]; inv[2 * (col * n + k) + 1] = y[1];
        }
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const f: C = [a[2 * (r * n + col)], a[2 * (r * n + col) + 1]];
            if (f[0] === 0 && f[1] === 0) continue;
            for (let k = 0; k < n; k++) {
                const x = cmul(f, [a[2 * (col * n + k)], a[2 * (col * n + k) + 1]]);
                a[2 * (r * n + k)] -= x[0]; a[2 * (r * n + k) + 1] -= x[1];
                const y = cmul(f, [inv[2 * (col * n + k)], inv[2 * (col * n + k) + 1]]);
                inv[2 * (r * n + k)] -= y[0]; inv[2 * (r * n + k) + 1] -= y[1];
            }
        }
    }
    return inv;
}

/**
 * Z (ohms) → S for real per-port reference resistances R:
 *   z = R^-1/2 · Z · R^-1/2,  S = (z − I)(z + I)^-1
 */
export function zToS(z: Float64Array, n: number, refs: number[]): Float64Array | null {
    const zn = new Float64Array(2 * n * n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const s = 1 / Math.sqrt(refs[i] * refs[j]);
            zn[2 * (i * n + j)] = z[2 * (i * n + j)] * s;
            zn[2 * (i * n + j) + 1] = z[2 * (i * n + j) + 1] * s;
        }
    }
    const minus = Float64Array.from(zn), plus = Float64Array.from(zn);
    for (let i = 0; i < n; i++) { minus[2 * (i * n + i)] -= 1; plus[2 * (i * n + i)] += 1; }
    const inv = matInv(plus, n);
    return inv ? matMul(minus, inv, n) : null;
}

/**
 * Y (siemens) → S:
 *   y = R^1/2 · Y · R^1/2,  S = (I − y)(I + y)^-1
 */
export function yToS(y: Float64Array, n: number, refs: number[]): Float64Array | null {
    const yn = new Float64Array(2 * n * n);
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const s = Math.sqrt(refs[i] * refs[j]);
            yn[2 * (i * n + j)] = y[2 * (i * n + j)] * s;
            yn[2 * (i * n + j) + 1] = y[2 * (i * n + j) + 1] * s;
        }
    }
    const minus = new Float64Array(2 * n * n), plus = new Float64Array(2 * n * n);
    for (let k = 0; k < yn.length; k++) { minus[k] = -yn[k]; plus[k] = yn[k]; }
    for (let i = 0; i < n; i++) { minus[2 * (i * n + i)] += 1; plus[2 * (i * n + i)] += 1; }
    const inv = matInv(plus, n);
    return inv ? matMul(minus, inv, n) : null;
}

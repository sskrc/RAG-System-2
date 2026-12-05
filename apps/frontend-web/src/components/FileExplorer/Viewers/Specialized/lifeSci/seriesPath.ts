// SVG path data for the plots of the life-science viewers. The paths are drawn
// into a fixed `viewBox` stretched over the box (`preserveAspectRatio="none"`),
// so only unit coordinates are produced here.

export const PLOT_W = 1000;
export const PLOT_H = 100;

const f = (v: number) => (Math.round(v * 10) / 10).toString();

/** Vertical sticks (a centroided spectrum). Peaks closer than a column are merged by their maximum. */
export function stickPath(xs: ArrayLike<number>, ys: ArrayLike<number>, x0: number, x1: number, yMax: number): string {
    const span = x1 - x0 || 1;
    const col = new Float64Array(PLOT_W + 1);
    let any = false;
    for (let i = 0; i < xs.length; i++) {
        const c = Math.round(((xs[i] - x0) / span) * PLOT_W);
        if (c < 0 || c > PLOT_W) continue;
        if (ys[i] > col[c]) col[c] = ys[i];
        any = true;
    }
    if (!any) return '';
    let d = '';
    for (let c = 0; c <= PLOT_W; c++) {
        if (col[c] <= 0) continue;
        d += `M${c} ${PLOT_H}V${f(PLOT_H - Math.min(1, col[c] / yMax) * PLOT_H)}`;
    }
    return d;
}

/** A polyline through (xs, ys), thinned to one min/max pair per column. */
export function linePath(xs: ArrayLike<number>, ys: ArrayLike<number>, x0: number, x1: number, y0: number, y1: number): string {
    const spanX = x1 - x0 || 1;
    const spanY = y1 - y0 || 1;
    const n = xs.length;
    if (n === 0) return '';
    const px = (x: number) => ((x - x0) / spanX) * PLOT_W;
    const py = (y: number) => PLOT_H - ((y - y0) / spanY) * PLOT_H;
    if (n <= PLOT_W * 2) {
        let d = '';
        for (let i = 0; i < n; i++) d += `${i === 0 ? 'M' : 'L'}${f(px(xs[i]))} ${f(py(ys[i]))}`;
        return d;
    }
    const lo = new Float64Array(PLOT_W + 1).fill(Infinity);
    const hi = new Float64Array(PLOT_W + 1).fill(-Infinity);
    for (let i = 0; i < n; i++) {
        const c = Math.max(0, Math.min(PLOT_W, Math.round(px(xs[i]))));
        if (ys[i] < lo[c]) lo[c] = ys[i];
        if (ys[i] > hi[c]) hi[c] = ys[i];
    }
    let d = '';
    for (let c = 0; c <= PLOT_W; c++) {
        if (lo[c] === Infinity) continue;
        d += `${d ? 'L' : 'M'}${c} ${f(py(lo[c]))}L${c} ${f(py(hi[c]))}`;
    }
    return d;
}

export function extent(a: ArrayLike<number>): [number, number] {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < a.length; i++) {
        if (a[i] < lo) lo = a[i];
        if (a[i] > hi) hi = a[i];
    }
    return lo === Infinity ? [0, 1] : [lo, hi];
}

export const compact = (v: number): string => {
    const a = Math.abs(v);
    if (a >= 1e6 || (a > 0 && a < 1e-2)) return v.toExponential(2);
    return a >= 100 ? Math.round(v).toString() : v.toFixed(2);
};

// Canvas drawing for the Touchstone viewer: a frequency-axis line plot and a
// Smith chart. Both paint on the fixed media stage, so the furniture (grid,
// axes, labels) takes STAGE.* and only the traces carry their own colours.

import { STAGE } from '../../Common/viewerPalette';

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

/* ───────────────────────── number formatting ───────────────────────── */

/** Unit a frequency axis is labelled in, chosen from its top value. */
export function freqUnit(fmax: number): { unit: string; div: number } {
    const a = Math.abs(fmax);
    if (a >= 1e12) return { unit: 'THz', div: 1e12 };
    if (a >= 1e9) return { unit: 'GHz', div: 1e9 };
    if (a >= 1e6) return { unit: 'MHz', div: 1e6 };
    if (a >= 1e3) return { unit: 'kHz', div: 1e3 };
    return { unit: 'Hz', div: 1 };
}

/** Trim a number to `sig` significant digits without trailing zeros. */
export function fmtNum(v: number, sig = 4): string {
    if (!Number.isFinite(v)) return v > 0 ? '∞' : v < 0 ? '−∞' : '—';
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e6 || a < 1e-4) return v.toExponential(Math.max(0, sig - 1)).replace(/\.?0+e/, 'e');
    const s = v.toPrecision(sig);
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** A frequency with its own unit ("2.45 GHz"). */
export function fmtFreq(hz: number, sig = 6): string {
    const { unit, div } = freqUnit(hz);
    return `${fmtNum(hz / div, sig)} ${unit}`;
}

/** Seconds scaled to the unit that suits the largest magnitude. */
export function timeUnit(maxAbs: number): { unit: string; mul: number } {
    if (maxAbs >= 1) return { unit: 's', mul: 1 };
    if (maxAbs >= 1e-3) return { unit: 'ms', mul: 1e3 };
    if (maxAbs >= 1e-6) return { unit: 'µs', mul: 1e6 };
    if (maxAbs >= 1e-9) return { unit: 'ns', mul: 1e9 };
    return { unit: 'ps', mul: 1e12 };
}

export function niceTicks(lo: number, hi: number, count: number): number[] {
    if (!(hi > lo)) return [lo];
    const raw = (hi - lo) / Math.max(1, count);
    const mag = 10 ** Math.floor(Math.log10(raw));
    const r = raw / mag;
    const step = (r > 5 ? 10 : r > 2 ? 5 : r > 1 ? 2 : 1) * mag;
    const out: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return out;
}

/* ───────────────────────── frequency plot ───────────────────────── */

export interface XYSeries {
    id: string;
    y: Float64Array;
    color: string;
    dash: number[];
}

export interface XYPlotOptions {
    freqs: Float64Array;
    series: XYSeries[];
    logX: boolean;
    /** Y-axis caption, unit included. */
    yLabel: string;
    /** X-axis caption; the unit is appended. */
    xLabel: string;
    hoverIndex: number | null;
    /** Pointer position, for the horizontal half of the crosshair. */
    pointer: [number, number] | null;
    /** Fix the value range instead of fitting it (wrapped phase). */
    yRange?: [number, number];
    /** Dashed horizontal reference lines, each in its own colour. */
    refLines?: { y: number; color: string }[];
    compact?: boolean;
}

export interface XYGeometry {
    x0: number; x1: number; y0: number; y1: number;
    xToF: (x: number) => number;
    yToV: (y: number) => number;
    X: (f: number) => number;
    Y: (v: number) => number;
}

export function drawXYPlot(ctx: CanvasRenderingContext2D, w: number, h: number, o: XYPlotOptions): XYGeometry | null {
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const nf = o.freqs.length;
    if (!nf) return null;
    const small = !!o.compact || w < 480;
    const padL = small ? 46 : 60, padR = small ? 10 : 18, padT = small ? 10 : 16, padB = small ? 34 : 40;
    const x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
    if (x1 - x0 < 40 || y1 - y0 < 40) return null;

    // x range
    let kStart = 0;
    if (o.logX) while (kStart < nf && !(o.freqs[kStart] > 0)) kStart++;
    const logX = o.logX && kStart < nf && o.freqs[nf - 1] > o.freqs[kStart];
    if (!logX) kStart = 0;
    const fmin = o.freqs[kStart], fmax = o.freqs[nf - 1];
    const span = fmax > fmin ? fmax - fmin : 1;
    const lmin = logX ? Math.log10(fmin) : 0, lmax = logX ? Math.log10(fmax) : 1;
    const X = logX
        ? (f: number) => x0 + ((Math.log10(f) - lmin) / (lmax - lmin)) * (x1 - x0)
        : (f: number) => x0 + ((f - fmin) / span) * (x1 - x0) + (fmax > fmin ? 0 : (x1 - x0) / 2);
    const xToF = logX
        ? (x: number) => 10 ** (lmin + ((x - x0) / (x1 - x0)) * (lmax - lmin))
        : (x: number) => fmin + ((x - x0) / (x1 - x0)) * span;

    // y range
    let lo = Infinity, hi = -Infinity;
    if (o.yRange) [lo, hi] = o.yRange;
    else {
        for (const s of o.series) {
            for (let k = kStart; k < nf; k++) {
                const v = s.y[k];
                if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
            }
        }
        for (const r of o.refLines ?? []) { lo = Math.min(lo, r.y); hi = Math.max(hi, r.y); }
        if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
        if (hi - lo < 1e-12) { const d = Math.abs(lo) * 0.1 || 1; lo -= d; hi += d; }
        const pad = (hi - lo) * 0.06;
        lo -= pad; hi += pad;
    }
    const yTicks = niceTicks(lo, hi, Math.max(3, Math.floor((y1 - y0) / 44)));
    const Y = (v: number) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
    const yToV = (y: number) => lo + ((y1 - y) / (y1 - y0)) * (hi - lo);

    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = `${small ? 10 : 11}px ${FONT}`;

    // x grid + labels
    const { unit, div } = freqUnit(fmax);
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    if (logX) {
        const d0 = Math.floor(lmin), d1 = Math.ceil(lmax);
        const decades = d1 - d0;
        for (let d = d0; d <= d1; d++) {
            for (let m = 1; m < 10; m++) {
                const f = m * 10 ** d;
                if (f < fmin * 0.9999 || f > fmax * 1.0001) continue;
                const xx = Math.round(X(f)) + 0.5;
                ctx.strokeStyle = m === 1 ? STAGE.gridMajor : STAGE.gridMinor;
                ctx.beginPath(); ctx.moveTo(xx, y0); ctx.lineTo(xx, y1); ctx.stroke();
                const label = m === 1 || (decades <= 2 && (m === 2 || m === 5)) || (decades < 1 && m % 1 === 0);
                if (label) {
                    ctx.fillStyle = STAGE.ink;
                    ctx.globalAlpha = m === 1 ? 0.85 : 0.6;
                    ctx.fillText(fmtNum(f / div, 3), xx, y1 + 5);
                    ctx.globalAlpha = 1;
                }
            }
        }
    } else {
        const xt = niceTicks(fmin / div, fmax / div, Math.max(2, Math.floor((x1 - x0) / 80)));
        for (const t of xt) {
            const xx = Math.round(X(t * div)) + 0.5;
            if (xx < x0 - 1 || xx > x1 + 1) continue;
            ctx.strokeStyle = STAGE.gridMinor;
            ctx.beginPath(); ctx.moveTo(xx, y0); ctx.lineTo(xx, y1); ctx.stroke();
            ctx.fillStyle = STAGE.ink;
            ctx.globalAlpha = 0.8;
            ctx.fillText(fmtNum(t, 4), xx, y1 + 5);
            ctx.globalAlpha = 1;
        }
    }
    // y grid + labels
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yTicks) {
        const yy = Math.round(Y(t)) + 0.5;
        if (yy < y0 - 1 || yy > y1 + 1) continue;
        ctx.strokeStyle = t === 0 ? STAGE.gridMajor : STAGE.gridMinor;
        ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1, yy); ctx.stroke();
        ctx.fillStyle = STAGE.ink;
        ctx.globalAlpha = 0.8;
        ctx.fillText(fmtNum(t, 4), x0 - 6, yy);
        ctx.globalAlpha = 1;
    }
    // frame
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
    // captions
    ctx.fillStyle = STAGE.ink;
    ctx.globalAlpha = 0.6;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${o.xLabel} [${unit}]`, x1, h - 2);
    ctx.save();
    ctx.translate(12, (y0 + y1) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(o.yLabel, 0, -8);
    ctx.restore();
    ctx.globalAlpha = 1;

    // plot area clip
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.clip();

    for (const r of o.refLines ?? []) {
        const yy = Math.round(Y(r.y)) + 0.5;
        ctx.strokeStyle = r.color;
        ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1, yy); ctx.stroke();
        ctx.setLineDash([]);
    }

    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    const dense = nf - kStart > (x1 - x0) * 3;
    for (const s of o.series) {
        ctx.strokeStyle = s.color;
        ctx.setLineDash(s.dash);
        ctx.beginPath();
        let pen = false;
        if (!dense) {
            for (let k = kStart; k < nf; k++) {
                const v = s.y[k];
                if (!Number.isFinite(v)) { pen = false; continue; }
                const xx = X(o.freqs[k]), yy = Y(v);
                if (pen) ctx.lineTo(xx, yy); else { ctx.moveTo(xx, yy); pen = true; }
            }
        } else {
            // Min/max envelope per pixel column: the shape survives, the
            // path stays a few thousand segments whatever the point count.
            let col = NaN, mn = Infinity, mx = -Infinity, first = NaN, last = NaN;
            const flush = () => {
                if (!Number.isFinite(mn)) return;
                const yA = Y(first), yMn = Y(mn), yMx = Y(mx), yZ = Y(last);
                if (pen) ctx.lineTo(col, yA); else { ctx.moveTo(col, yA); pen = true; }
                ctx.lineTo(col, first > last ? yMx : yMn);
                ctx.lineTo(col, first > last ? yMn : yMx);
                ctx.lineTo(col, yZ);
            };
            for (let k = kStart; k < nf; k++) {
                const v = s.y[k];
                const c = Math.round(X(o.freqs[k]));
                if (c !== col) { flush(); col = c; mn = Infinity; mx = -Infinity; first = NaN; }
                if (!Number.isFinite(v)) { flush(); pen = false; mn = Infinity; mx = -Infinity; first = NaN; continue; }
                if (Number.isNaN(first)) first = v;
                last = v;
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
            flush();
        }
        ctx.stroke();
        // Sparse data: mark the samples themselves, or a one-point file shows nothing.
        if (nf - kStart <= 60) {
            ctx.fillStyle = s.color;
            for (let k = kStart; k < nf; k++) {
                const v = s.y[k];
                if (!Number.isFinite(v)) continue;
                ctx.beginPath(); ctx.arc(X(o.freqs[k]), Y(v), 2.5, 0, Math.PI * 2); ctx.fill();
            }
        }
    }
    ctx.setLineDash([]);

    // crosshair
    if (o.hoverIndex !== null && o.hoverIndex >= kStart && o.hoverIndex < nf) {
        const xx = Math.round(X(o.freqs[o.hoverIndex])) + 0.5;
        ctx.strokeStyle = STAGE.ink;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xx, y0); ctx.lineTo(xx, y1); ctx.stroke();
        if (o.pointer) {
            const yy = Math.round(o.pointer[1]) + 0.5;
            ctx.setLineDash([3, 3]);
            ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1, yy); ctx.stroke();
            ctx.setLineDash([]);
        }
        ctx.globalAlpha = 1;
        for (const s of o.series) {
            const v = s.y[o.hoverIndex];
            if (!Number.isFinite(v)) continue;
            ctx.fillStyle = s.color;
            ctx.strokeStyle = STAGE.ground;
            ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(xx, Y(v), 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
    }
    ctx.restore();
    ctx.restore();
    return { x0, x1, y0, y1, xToF, yToV, X, Y };
}

/* ───────────────────────── Smith chart ───────────────────────── */

export interface SmithTrace {
    id: string;
    re: Float64Array;
    im: Float64Array;
    color: string;
    dash: number[];
}

export interface SmithGeometry { cx: number; cy: number; r: number }

const R_CIRCLES = [0.2, 0.5, 1, 2, 5];
const X_ARCS = [0.2, 0.5, 1, 2, 5];

export function smithGeometry(w: number, h: number): SmithGeometry {
    const r = Math.max(10, Math.min(w, h) / 2 - (Math.min(w, h) < 360 ? 22 : 34));
    return { cx: w / 2, cy: h / 2, r };
}

export function drawSmith(
    ctx: CanvasRenderingContext2D, w: number, h: number,
    traces: SmithTrace[], hover: { trace: number; index: number } | null,
): SmithGeometry {
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const g = smithGeometry(w, h);
    const { cx, cy, r } = g;
    const P = (re: number, im: number): [number, number] => [cx + re * r, cy - im * r];
    const small = r < 150;

    ctx.save();
    ctx.lineWidth = 1;
    // clip grid to the unit circle
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
    ctx.strokeStyle = STAGE.gridMinor;
    for (const rv of R_CIRCLES) {
        ctx.strokeStyle = rv === 1 ? STAGE.gridMajor : STAGE.gridMinor;
        ctx.beginPath(); ctx.arc(cx + (rv / (1 + rv)) * r, cy, r / (1 + rv), 0, Math.PI * 2); ctx.stroke();
    }
    for (const xv of X_ARCS) {
        for (const sgn of [1, -1]) {
            ctx.strokeStyle = xv === 1 ? STAGE.gridMajor : STAGE.gridMinor;
            ctx.beginPath(); ctx.arc(cx + r, cy - (sgn / xv) * r, r / xv, 0, Math.PI * 2); ctx.stroke();
        }
    }
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();

    // labels
    ctx.fillStyle = STAGE.ink;
    ctx.globalAlpha = 0.6;
    ctx.font = `${small ? 9 : 10}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const rv of [0, ...R_CIRCLES]) {
        const gx = (rv - 1) / (rv + 1);
        ctx.fillText(fmtNum(rv, 2), cx + gx * r + (rv === 0 ? 8 : 0), cy - 2);
    }
    ctx.textBaseline = 'middle';
    for (const xv of X_ARCS) {
        for (const sgn of [1, -1]) {
            // z = j·x on the rim: Γ = (jx − 1) / (jx + 1)
            const x = sgn * xv;
            const d = 1 + x * x;
            const gr = (x * x - 1) / d, gi = (2 * x) / d;
            const [px, py] = P(gr * 1.07, gi * 1.07);
            ctx.fillText(`${sgn > 0 ? '+' : '−'}j${fmtNum(xv, 2)}`, px, py);
        }
    }
    ctx.globalAlpha = 1;

    // traces
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    for (const t of traces) {
        const nf = t.re.length;
        if (!nf) continue;
        const step = Math.max(1, Math.floor(nf / 6000));
        ctx.strokeStyle = t.color;
        ctx.setLineDash(t.dash);
        ctx.beginPath();
        let pen = false;
        for (let k = 0; k < nf; k += step) {
            if (!Number.isFinite(t.re[k]) || !Number.isFinite(t.im[k])) { pen = false; continue; }
            const [px, py] = P(t.re[k], t.im[k]);
            if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
        }
        if ((nf - 1) % step && Number.isFinite(t.re[nf - 1])) { const [px, py] = P(t.re[nf - 1], t.im[nf - 1]); ctx.lineTo(px, py); }
        ctx.stroke();
        ctx.setLineDash([]);
        // start: hollow ring, end: filled square
        const [sx, sy] = P(t.re[0], t.im[0]);
        ctx.strokeStyle = t.color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(sx, sy, 4.5, 0, Math.PI * 2); ctx.stroke();
        const [ex, ey] = P(t.re[nf - 1], t.im[nf - 1]);
        ctx.fillStyle = t.color;
        ctx.fillRect(ex - 4, ey - 4, 8, 8);
        ctx.lineWidth = 1.8;
    }

    if (hover && traces[hover.trace]) {
        const t = traces[hover.trace];
        const [px, py] = P(t.re[hover.index], t.im[hover.index]);
        ctx.strokeStyle = STAGE.ink;
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = t.color;
        ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    return g;
}

/** Nearest trace sample to a screen point, within `maxDist` pixels. */
export function nearestSmithPoint(
    g: SmithGeometry, traces: SmithTrace[], sx: number, sy: number, maxDist = 40,
): { trace: number; index: number } | null {
    let best: { trace: number; index: number } | null = null;
    let bd = maxDist * maxDist;
    for (let ti = 0; ti < traces.length; ti++) {
        const t = traces[ti];
        for (let k = 0; k < t.re.length; k++) {
            const dx = g.cx + t.re[k] * g.r - sx, dy = g.cy - t.im[k] * g.r - sy;
            const d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = { trace: ti, index: k }; }
        }
    }
    return best;
}

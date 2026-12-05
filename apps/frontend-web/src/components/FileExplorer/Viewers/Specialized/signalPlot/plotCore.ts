// Shared canvas geometry for the signal plots: the plot box, a view over data
// coordinates, zoom / pan arithmetic and the axes (linear or log), drawn the
// way the Touchstone and EDF viewers draw theirs.

import { STAGE } from '../../Common/viewerPalette';
import { niceTicks } from '../../Common/ticks';
import { fmtNum } from '../touchstone/plot';

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export interface Box { x: number; y: number; w: number; h: number }

/** Visible data range (in log10 for a log axis). Always x0 < x1 and y0 < y1. */
export interface View { x0: number; x1: number; y0: number; y1: number }

export interface AxisOptions {
    xLabel?: string;
    yLabel?: string;
    xLog?: boolean;
    yLog?: boolean;
    xReverse?: boolean;
    /** y grows downward (time of a seismic section, depth of a log). */
    yDown?: boolean;
    /** Skip the horizontal grid and labels (a viewer that draws its own). */
    noY?: boolean;
}

export function plotBox(w: number, h: number, o: { left?: number; right?: number; top?: number; bottom?: number } = {}): Box {
    const small = w < 480;
    const left = o.left ?? (small ? 46 : 62), right = o.right ?? (small ? 8 : 16), top = o.top ?? 12, bottom = o.bottom ?? (small ? 32 : 38);
    return { x: left, y: top, w: Math.max(20, w - left - right), h: Math.max(20, h - top - bottom) };
}

export interface Mapper {
    px(x: number): number;
    py(y: number): number;
    dataX(px: number): number;
    dataY(py: number): number;
}

function mapper(box: Box, v: View, xReverse = false, yDown = false): Mapper {
    const sx = box.w / (v.x1 - v.x0 || 1), sy = box.h / (v.y1 - v.y0 || 1);
    return {
        px: x => (xReverse ? box.x + (v.x1 - x) * sx : box.x + (x - v.x0) * sx),
        py: y => (yDown ? box.y + (y - v.y0) * sy : box.y + box.h - (y - v.y0) * sy),
        dataX: p => (xReverse ? v.x1 - (p - box.x) / sx : v.x0 + (p - box.x) / sx),
        dataY: p => (yDown ? v.y0 + (p - box.y) / sy : v.y0 + (box.y + box.h - p) / sy),
    };
}

/** Zoom by `factor` (> 1 zooms in) keeping the data point (ax, ay) fixed on screen. */
export function zoomView(v: View, factor: number, ax: number, ay: number, axes: 'both' | 'x' | 'y' = 'both', limit?: View): View {
    const f = Math.min(Math.max(factor, 0.05), 20);
    const next: View = { ...v };
    if (axes !== 'y') { next.x0 = ax + (v.x0 - ax) / f; next.x1 = ax + (v.x1 - ax) / f; }
    if (axes !== 'x') { next.y0 = ay + (v.y0 - ay) / f; next.y1 = ay + (v.y1 - ay) / f; }
    return limit ? clampZoom(next, limit) : next;
}

/** Zoom-out is bounded by 4x the full range; zoom-in by a tiny fraction of it. */
function clampZoom(v: View, full: View): View {
    const fix = (a0: number, a1: number, f0: number, f1: number): [number, number] => {
        const span = f1 - f0 || 1;
        const w = a1 - a0;
        const c = (a0 + a1) / 2;
        const nw = Math.min(Math.max(w, span * 1e-6), span * 4);
        return [c - nw / 2, c + nw / 2];
    };
    const [x0, x1] = fix(v.x0, v.x1, full.x0, full.x1);
    const [y0, y1] = fix(v.y0, v.y1, full.y0, full.y1);
    return { x0, x1, y0, y1 };
}

export function panView(v: View, box: Box, dxPx: number, dyPx: number, axes: 'both' | 'x' | 'y' = 'both', xReverse = false, yDown = false): View {
    const dx = (dxPx / box.w) * (v.x1 - v.x0) * (xReverse ? 1 : -1);
    const dy = (dyPx / box.h) * (v.y1 - v.y0) * (yDown ? -1 : 1);
    return {
        x0: axes === 'y' ? v.x0 : v.x0 + dx, x1: axes === 'y' ? v.x1 : v.x1 + dx,
        y0: axes === 'x' ? v.y0 : v.y0 + dy, y1: axes === 'x' ? v.y1 : v.y1 + dy,
    };
}

/** Range of a data span with a margin, widened when it is empty. */
export function paddedRange(lo: number, hi: number, pad = 0.05): [number, number] {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    if (hi - lo < 1e-300) { const d = Math.abs(lo) * 0.1 || 1; return [lo - d, hi + d]; }
    const p = (hi - lo) * pad;
    return [lo - p, hi + p];
}

const tickText = (v: number, log: boolean) => fmtNum(log ? 10 ** v : v, 4);

interface TickSet { major: number[]; minor: number[] }

function ticksFor(lo: number, hi: number, px: number, log: boolean, minGap: number): TickSet {
    if (!log) {
        const t = niceTicks(lo, hi, Math.max(2, Math.floor(px / minGap)));
        const minor: number[] = [];
        if (t.step > 0) {
            const ms = t.step / 5;
            const first = Math.ceil(lo / ms) * ms;
            for (let i = 0; i < 400; i++) { const m = first + i * ms; if (m > hi) break; minor.push(m); }
        }
        return { major: t.ticks, minor };
    }
    const major: number[] = [], minor: number[] = [];
    const d0 = Math.floor(lo), d1 = Math.ceil(hi);
    const decades = d1 - d0;
    const every = Math.max(1, Math.ceil(decades / Math.max(2, Math.floor(px / minGap))));
    for (let d = d0; d <= d1; d++) {
        if ((d - d0) % every === 0 && d >= lo - 1e-9 && d <= hi + 1e-9) major.push(d);
        if (every === 1) for (let m = 2; m < 10; m++) { const l = d + Math.log10(m); if (l >= lo && l <= hi) minor.push(l); }
    }
    return { major, minor };
}

/** Grid, tick labels, frame and captions. The caller has filled the background. */
export function drawAxes(ctx: CanvasRenderingContext2D, box: Box, v: View, o: AxisOptions = {}): Mapper {
    const m = mapper(box, v, o.xReverse, o.yDown);
    const small = box.w < 420;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.font = `${small ? 10 : 11}px ${FONT}`;
    const xt = ticksFor(v.x0, v.x1, box.w, !!o.xLog, 76);
    const yt = ticksFor(v.y0, v.y1, box.h, !!o.yLog, 40);

    ctx.strokeStyle = STAGE.gridMinor;
    ctx.beginPath();
    for (const t of xt.minor) { const x = Math.round(m.px(t)) + 0.5; ctx.moveTo(x, box.y); ctx.lineTo(x, box.y + box.h); }
    if (!o.noY) for (const t of yt.minor) { const y = Math.round(m.py(t)) + 0.5; ctx.moveTo(box.x, y); ctx.lineTo(box.x + box.w, y); }
    ctx.stroke();
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.beginPath();
    for (const t of xt.major) { const x = Math.round(m.px(t)) + 0.5; ctx.moveTo(x, box.y); ctx.lineTo(x, box.y + box.h); }
    if (!o.noY) for (const t of yt.major) { const y = Math.round(m.py(t)) + 0.5; ctx.moveTo(box.x, y); ctx.lineTo(box.x + box.w, y); }
    ctx.stroke();

    ctx.fillStyle = STAGE.ink;
    ctx.globalAlpha = 0.8;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    for (const t of xt.major) {
        const x = m.px(t);
        if (x < box.x - 2 || x > box.x + box.w + 2) continue;
        ctx.fillText(tickText(t, !!o.xLog), x, box.y + box.h + 5);
    }
    if (!o.noY) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (const t of yt.major) {
            const y = m.py(t);
            if (y < box.y - 2 || y > box.y + box.h + 2) continue;
            ctx.fillText(tickText(t, !!o.yLog), box.x - 6, y);
        }
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);

    ctx.fillStyle = STAGE.ink;
    ctx.globalAlpha = 0.6;
    if (o.xLabel) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(o.xLabel, box.x + box.w, box.y + box.h + (small ? 32 : 38) - 2);
    }
    if (o.yLabel && !o.noY) {
        ctx.save();
        ctx.translate(11, box.y + box.h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(o.yLabel, 0, -6);
        ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    return m;
}

export const withClip = (ctx: CanvasRenderingContext2D, box: Box, draw: () => void) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x + 1, box.y + 1, box.w - 2, box.h - 2);
    ctx.clip();
    draw();
    ctx.restore();
};

/** The index of the first element >= x in a sorted (ascending or descending) array. */
export function lowerBound(a: ArrayLike<number>, x: number, asc: boolean): number {
    let lo = 0, hi = a.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const before = asc ? a[mid] < x : a[mid] > x;
        if (before) lo = mid + 1; else hi = mid;
    }
    return lo;
}

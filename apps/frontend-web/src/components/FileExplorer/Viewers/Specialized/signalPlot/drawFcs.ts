// Flow cytometry plots: a 1-D histogram or a 2-D dot plot coloured by local
// density, on linear or log10 axes.

import { STAGE } from '../../Common/viewerPalette';
import { DENSITY_RAMP, HISTOGRAM_FILL, HISTOGRAM_LINE } from './palette';
import { drawAxes, paddedRange, plotBox, withClip, type Mapper, type View } from './plotCore';
import type { FcsDoc, FcsParam } from './types';

/** Events drawn at most; a thin, even sample of the rest. */
export const MAX_DRAWN = 200_000;

const logFloor = (p: FcsParam) => Math.max(p.minPositive, p.max / 1e6, 1e-9);

/** An axis value (log10 for a log axis, clamped to the floor). */
function axisValue(v: number, p: FcsParam, log: boolean): number {
    return log ? Math.log10(Math.max(v, logFloor(p))) : v;
}

export const fromAxis = (a: number, log: boolean) => (log ? 10 ** a : a);

export function axisRange(p: FcsParam, log: boolean): [number, number] {
    if (log) return paddedRange(Math.log10(logFloor(p)), Math.log10(Math.max(p.max, logFloor(p) * 10)), 0.03);
    return paddedRange(p.min, p.max, 0.04);
}

/** The column of one parameter, sampled and put on its axis. */
export function axisColumn(doc: FcsDoc, p: FcsParam, log: boolean): Float32Array {
    const stride = Math.max(1, Math.ceil(doc.events / MAX_DRAWN));
    const n = Math.ceil(doc.events / stride);
    const out = new Float32Array(n);
    const col = doc.data[p.index];
    for (let i = 0; i < n; i++) out[i] = axisValue(col[i * stride], p, log);
    return out;
}

export interface FcsDrawInput {
    xName: string;
    yName: string | null;
    xLog: boolean;
    yLog: boolean;
    xs: Float32Array;
    ys: Float32Array | null;
    view: View;
}

const BINS = 256;
const CELL = 5;

export function drawFcsPlot(ctx: CanvasRenderingContext2D, w: number, h: number, inp: FcsDrawInput): { m: Mapper; view: View } {
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const box = plotBox(w, h);
    let view = inp.view;
    if (!inp.ys) {
        // Histogram: count events in the visible bins, then fit the height.
        const counts = new Uint32Array(BINS);
        const span = view.x1 - view.x0;
        let max = 1;
        for (let i = 0; i < inp.xs.length; i++) {
            const b = Math.floor(((inp.xs[i] - view.x0) / span) * BINS);
            if (b >= 0 && b < BINS) { counts[b]++; if (counts[b] > max) max = counts[b]; }
        }
        view = { ...view, y0: 0, y1: max * 1.08 };
        const m = drawAxes(ctx, box, view, { xLabel: inp.xName, yLabel: 'events', xLog: inp.xLog });
        withClip(ctx, box, () => {
            ctx.beginPath();
            ctx.moveTo(m.px(view.x0), m.py(0));
            for (let b = 0; b < BINS; b++) {
                const xa = m.px(view.x0 + (b / BINS) * span), xb = m.px(view.x0 + ((b + 1) / BINS) * span);
                const y = m.py(counts[b]);
                ctx.lineTo(xa, y); ctx.lineTo(xb, y);
            }
            ctx.lineTo(m.px(view.x1), m.py(0));
            ctx.closePath();
            ctx.fillStyle = HISTOGRAM_FILL;
            ctx.fill();
            ctx.strokeStyle = HISTOGRAM_LINE;
            ctx.lineWidth = 1.25;
            ctx.stroke();
        });
        return { m, view };
    }
    const ycol: Float32Array = inp.ys;
    const m = drawAxes(ctx, box, view, { xLabel: inp.xName, yLabel: inp.yName ?? '', xLog: inp.xLog, yLog: inp.yLog });
    const gw = Math.ceil(box.w / CELL), gh = Math.ceil(box.h / CELL);
    const grid = new Uint16Array(gw * gh);
    const n = inp.xs.length;
    const sx = box.w / (view.x1 - view.x0), sy = box.h / (view.y1 - view.y0);
    let max = 1;
    for (let i = 0; i < n; i++) {
        const px: number = (inp.xs[i] - view.x0) * sx;
        const py: number = box.h - (ycol[i] - view.y0) * sy;
        if (px < 0 || py < 0 || px >= box.w || py >= box.h) continue;
        const c = Math.floor(py / CELL) * gw + Math.floor(px / CELL);
        const v = ++grid[c];
        if (v > max) max = v;
    }
    // Dots go in one pass per colour step, dense last.
    const steps = DENSITY_RAMP.length;
    const buckets: number[][] = Array.from({ length: steps }, () => []);
    for (let i = 0; i < n; i++) {
        const px: number = (inp.xs[i] - view.x0) * sx;
        const py: number = box.h - (ycol[i] - view.y0) * sy;
        if (px < 0 || py < 0 || px >= box.w || py >= box.h) continue;
        const cnt = grid[Math.floor(py / CELL) * gw + Math.floor(px / CELL)];
        const k = Math.min(steps - 1, Math.floor(Math.sqrt(cnt / max) * steps));
        buckets[k].push(box.x + px, box.y + py);
    }
    withClip(ctx, box, () => {
        for (let k = 0; k < steps; k++) {
            ctx.fillStyle = DENSITY_RAMP[k];
            const b = buckets[k];
            for (let i = 0; i < b.length; i += 2) ctx.fillRect(b[i] - 1, b[i + 1] - 1, 2, 2);
        }
    });
    return { m, view };
}

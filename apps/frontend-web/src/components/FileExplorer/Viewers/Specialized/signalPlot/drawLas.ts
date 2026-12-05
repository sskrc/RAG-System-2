// Well-log display: one track per curve side by side, depth down the page.

import { STAGE } from '../../Common/viewerPalette';
import { niceTicks } from '../../Common/ticks';
import { seriesColor } from './palette';
import { FONT, drawAxes, lowerBound, plotBox, withClip, type Box, type View } from './plotCore';
import { fmtNum } from '../touchstone/plot';
import type { LasCurve, LasDoc } from './types';

export interface CurveStat { min: number; max: number; log: boolean }

export function curveStats(c: LasCurve): CurveStat {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < c.data.length; i++) {
        const v = c.data[i];
        if (Number.isNaN(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
    }
    if (!Number.isFinite(min)) return { min: 0, max: 1, log: false };
    // A positive curve spanning three decades (resistivity) reads on a log scale.
    return { min, max, log: min > 0 && max / min >= 1000 };
}

export function depthRange(doc: LasDoc): View {
    const d = doc.curves[0].data;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < d.length; i++) { if (Number.isNaN(d[i])) continue; if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-9) hi = lo + 1;
    return { x0: 0, x1: 1, y0: lo, y1: hi };
}

export interface LasDrawInput {
    doc: LasDoc;
    /** Curve indices (>= 1) drawn, in track order. */
    visible: number[];
    stats: CurveStat[];
    view: View;
}

const HEADER = 46;

export function lasLayout(w: number, h: number, tracks: number): { depthBox: Box; trackBoxes: Box[] } {
    const base = plotBox(w, h, { left: 58, top: HEADER + 6, bottom: 8, right: 8 });
    const n = Math.max(1, tracks);
    const gap = 6;
    const tw = (base.w - gap * (n - 1)) / n;
    return {
        depthBox: base,
        trackBoxes: Array.from({ length: n }, (_, i) => ({ x: base.x + i * (tw + gap), y: base.y, w: tw, h: base.h })),
    };
}

export function drawLasPlot(ctx: CanvasRenderingContext2D, w: number, h: number, inp: LasDrawInput): void {
    const { doc, view } = inp;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const { depthBox, trackBoxes } = lasLayout(w, h, inp.visible.length);
    const dep = doc.curves[0];
    const depthView: View = { x0: 0, x1: 1, y0: view.y0, y1: view.y1 };
    const dm = drawAxes(ctx, depthBox, depthView, { yDown: true, yLabel: `${dep.name}${dep.unit ? ` (${dep.unit})` : ''}` });
    const depthTicks = niceTicks(view.y0, view.y1, Math.max(2, Math.floor(depthBox.h / 40))).ticks;
    // The shared axes drew one grid over the whole width; the tracks cover it with their own.
    inp.visible.forEach((ci, k) => {
        const box = trackBoxes[k];
        const c = doc.curves[ci];
        const st = inp.stats[ci];
        const color = seriesColor(k);
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(box.x - 2, box.y - HEADER, box.w + 4, box.h + HEADER + 2);
        // Header: name, unit and the scale at both ends.
        ctx.font = `bold 11px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = color;
        ctx.fillText(c.name, box.x + box.w / 2, box.y - HEADER + 2, box.w);
        ctx.font = `10px ${FONT}`;
        ctx.fillStyle = STAGE.ink;
        ctx.globalAlpha = 0.7;
        ctx.fillText(c.unit ? `(${c.unit})${st.log ? ' log' : ''}` : st.log ? 'log' : '', box.x + box.w / 2, box.y - HEADER + 16, box.w);
        ctx.textAlign = 'left';
        ctx.fillText(fmtNum(st.min, 3), box.x + 2, box.y - 14);
        ctx.textAlign = 'right';
        ctx.fillText(fmtNum(st.max, 3), box.x + box.w - 2, box.y - 14);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(box.x, box.y - 4); ctx.lineTo(box.x + box.w, box.y - 4); ctx.stroke();

        // Body: vertical scale lines, horizontal depth lines, the curve.
        ctx.lineWidth = 1;
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath();
        for (let q = 0; q <= 4; q++) { const x = Math.round(box.x + (q / 4) * box.w) + 0.5; ctx.moveTo(x, box.y); ctx.lineTo(x, box.y + box.h); }
        ctx.stroke();
        ctx.strokeStyle = STAGE.gridMajor;
        ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
        const lo = st.log ? Math.log10(st.min > 0 ? st.min : 1e-9) : st.min;
        const hi = st.log ? Math.log10(st.max) : st.max;
        const span = hi - lo || 1;
        withClip(ctx, box, () => {
            ctx.strokeStyle = STAGE.gridMinor;
            ctx.beginPath();
            for (const t of depthTicks) { const y = Math.round(dm.py(t)) + 0.5; ctx.moveTo(box.x, y); ctx.lineTo(box.x + box.w, y); }
            ctx.stroke();
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.25;
            const d = dep.data;
            const asc = d[0] <= d[d.length - 1];
            const a = Math.max(0, lowerBound(d, asc ? view.y0 : view.y1, asc) - 1);
            ctx.beginPath();
            let pen = false;
            for (let i = a; i < d.length; i++) {
                const dv = d[i];
                if (asc ? dv > view.y1 : dv < view.y0) { if (i > a + 1) break; }
                const v = c.data[i];
                if (Number.isNaN(v) || Number.isNaN(dv)) { pen = false; continue; }
                const t = ((st.log ? Math.log10(Math.max(v, 1e-12)) : v) - lo) / span;
                const px = box.x + Math.max(-0.05, Math.min(1.05, t)) * box.w;
                const py = dm.py(dv);
                if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
            }
            ctx.stroke();
        });
    });
}

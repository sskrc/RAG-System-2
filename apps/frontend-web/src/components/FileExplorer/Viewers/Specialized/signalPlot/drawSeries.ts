// Canvas drawing of line / stick series (chromatograms, spectra, seismograms),
// with base calls above a Sanger trace and peak markers on a spectrum.

import { STAGE } from '../../Common/viewerPalette';
import { BASE_COLORS, CURSOR_COLOR, PEAK_COLOR, QUAL_HIGH, QUAL_LOW, QUAL_MID, baseColor, seriesColor } from './palette';
import { FONT, drawAxes, lowerBound, paddedRange, plotBox, withClip, type Box, type Mapper, type View } from './plotCore';
import { fmtNum } from '../touchstone/plot';
import type { Series, SeriesDoc } from './types';

const BASE_BAND = 38;

export const seriesColorOf = (s: Series, i: number): string => s.color ?? seriesColor(s.colorIndex ?? i);

export function seriesBox(w: number, h: number, doc: SeriesDoc): Box {
    const box = plotBox(w, h);
    if (!doc.bases?.length) return box;
    return { ...box, y: box.y + BASE_BAND, h: Math.max(20, box.h - BASE_BAND) };
}

/** Full extent of the visible series, padded. */
export function fullView(doc: SeriesDoc, visible: number[]): View {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const i of visible) {
        const s = doc.series[i];
        for (let k = 0; k < s.x.length; k++) {
            const x = s.x[k], y = s.y[k];
            if (Number.isNaN(y)) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    if (doc.sticks) { y0 = Math.min(y0, 0); }
    if (!Number.isFinite(x0)) return { x0: 0, x1: 1, y0: 0, y1: 1 };
    const [px0, px1] = paddedRange(x0, x1, 0.02);
    const [py0, py1] = paddedRange(y0, y1, 0.06);
    return { x0: px0, x1: px1, y0: doc.sticks ? Math.min(0, py0) : py0, y1: py1 };
}

/** y range that fits the series within the current x range. */
export function fitY(doc: SeriesDoc, visible: number[], v: View): View {
    let y0 = Infinity, y1 = -Infinity;
    for (const i of visible) {
        const s = doc.series[i];
        const asc = s.x[0] <= s.x[s.x.length - 1];
        const lo = Math.min(v.x0, v.x1), hi = Math.max(v.x0, v.x1);
        let a = lowerBound(s.x, asc ? lo : hi, asc);
        a = Math.max(0, a - 1);
        for (let k = a; k < s.x.length; k++) {
            const x = s.x[k];
            if (asc ? x > hi : x < lo) break;
            const y = s.y[k];
            if (Number.isNaN(y)) continue;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    if (!Number.isFinite(y0)) return v;
    if (doc.sticks) y0 = Math.min(0, y0);
    const [a, b] = paddedRange(y0, y1, 0.06);
    return { ...v, y0: doc.sticks ? Math.min(0, a) : a, y1: b };
}

function drawLine(ctx: CanvasRenderingContext2D, m: Mapper, box: Box, v: View, s: Series) {
    const n = s.x.length;
    if (n === 0) return;
    const asc = s.x[0] <= s.x[n - 1];
    const lo = Math.min(v.x0, v.x1), hi = Math.max(v.x0, v.x1);
    const a = Math.max(0, lowerBound(s.x, asc ? lo : hi, asc) - 1);
    let b = n - 1;
    {
        // The first index past the visible span.
        let l = a, r = n;
        while (l < r) { const mid = (l + r) >> 1; const past = asc ? s.x[mid] > hi : s.x[mid] < lo; if (past) r = mid; else l = mid + 1; }
        b = Math.min(n - 1, l);
    }
    const count = b - a + 1;
    ctx.beginPath();
    if (count <= box.w * 2) {
        let pen = false;
        for (let i = a; i <= b; i++) {
            const y = s.y[i];
            if (Number.isNaN(y)) { pen = false; continue; }
            const px = m.px(s.x[i]), py = m.py(y);
            if (pen) ctx.lineTo(px, py); else { ctx.moveTo(px, py); pen = true; }
        }
    } else {
        // More samples than pixels: the min-max envelope of each pixel column.
        let col = NaN, mn = 0, mx = 0;
        // A column whose samples are all equal (a constant channel) is a zero-length vertical line, which a butt cap does not draw: make it one pixel wide.
        const flush = () => {
            if (Number.isNaN(col)) return;
            ctx.moveTo(col + 0.5, m.py(mn));
            if (mn === mx) ctx.lineTo(col + 1.5, m.py(mx)); else ctx.lineTo(col + 0.5, m.py(mx));
        };
        for (let i = a; i <= b; i++) {
            const y = s.y[i];
            if (Number.isNaN(y)) continue;
            const c = Math.floor(m.px(s.x[i]));
            if (c !== col) { flush(); col = c; mn = y; mx = y; } else { if (y < mn) mn = y; if (y > mx) mx = y; }
        }
        flush();
    }
    ctx.stroke();
}

export interface SeriesDrawInput {
    doc: SeriesDoc;
    visible: number[];
    view: View;
    showPeaks: boolean;
}

export function drawSeriesPlot(ctx: CanvasRenderingContext2D, w: number, h: number, inp: SeriesDrawInput): Mapper {
    const { doc, visible, view } = inp;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    const box = seriesBox(w, h, doc);
    const m = drawAxes(ctx, box, view, { xLabel: doc.xLabel, yLabel: doc.yLabel, xReverse: doc.xReverse });
    withClip(ctx, box, () => {
        ctx.lineWidth = 1.25;
        ctx.lineJoin = 'round';
        const zeroY = m.py(0);
        for (const i of visible) {
            const s = doc.series[i];
            ctx.strokeStyle = seriesColorOf(s, i);
            if (doc.sticks) {
                ctx.beginPath();
                for (let k = 0; k < s.x.length; k++) {
                    const px = Math.round(m.px(s.x[k])) + 0.5;
                    if (px < box.x || px > box.x + box.w) continue;
                    ctx.moveTo(px, zeroY); ctx.lineTo(px, m.py(s.y[k]));
                }
                ctx.stroke();
            } else drawLine(ctx, m, box, view, s);
        }
        if (inp.showPeaks && doc.peaks?.length) {
            const inView = doc.peaks.filter(p => p.x >= Math.min(view.x0, view.x1) && p.x <= Math.max(view.x0, view.x1));
            ctx.fillStyle = PEAK_COLOR;
            ctx.strokeStyle = PEAK_COLOR;
            ctx.font = `10px ${FONT}`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            const labelled = inView.length <= 60;
            for (const p of inView.slice(0, 2000)) {
                const px = m.px(p.x), py = m.py(p.y);
                ctx.beginPath(); ctx.moveTo(px, py - 3); ctx.lineTo(px - 3, py - 8); ctx.lineTo(px + 3, py - 8); ctx.closePath(); ctx.fill();
                if (labelled) ctx.fillText(fmtNum(p.x, 5), px, py - 9);
            }
        }
    });
    if (doc.bases?.length) drawBases(ctx, m, doc, box, view);
    return m;
}

function drawBases(ctx: CanvasRenderingContext2D, m: Mapper, doc: SeriesDoc, box: Box, v: View) {
    const bases = doc.bases ?? [];
    const lo = Math.min(v.x0, v.x1), hi = Math.max(v.x0, v.x1);
    const top = box.y - BASE_BAND + 2;
    const visible = bases.filter(b => b.x >= lo && b.x <= hi);
    const spacing = visible.length > 1 ? box.w / visible.length : box.w;
    const letters = spacing >= 8;
    ctx.save();
    ctx.font = `bold 12px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const b of visible.slice(0, 4000)) {
        const px = m.px(b.x);
        if (letters) {
            ctx.fillStyle = baseColor(b.base);
            ctx.fillText(b.base, px, top + 10);
        } else {
            ctx.fillStyle = BASE_COLORS[b.base.toUpperCase()] ?? BASE_COLORS.N;
            ctx.fillRect(px - 0.5, top + 12, 1.5, 10);
        }
        if (b.qual >= 0) {
            const hgt = Math.max(1, Math.min(10, (b.qual / 60) * 10));
            ctx.fillStyle = b.qual >= 30 ? QUAL_HIGH : b.qual >= 15 ? QUAL_MID : QUAL_LOW;
            ctx.fillRect(px - (letters ? 2 : 0.5), top + 8 - hgt, letters ? 4 : 1.5, hgt);
        }
    }
    ctx.restore();
}

export function drawCursor(ctx: CanvasRenderingContext2D, box: Box, x: number) {
    ctx.save();
    ctx.strokeStyle = CURSOR_COLOR;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, box.y);
    ctx.lineTo(Math.round(x) + 0.5, box.y + box.h);
    ctx.stroke();
    ctx.restore();
}

/** The sample of series `s` nearest to data x. */
export function nearestSample(s: Series, x: number): { x: number; y: number } | null {
    const n = s.x.length;
    if (!n) return null;
    const asc = s.x[0] <= s.x[n - 1];
    const i = lowerBound(s.x, x, asc);
    let best = Math.min(n - 1, i);
    if (i > 0 && Math.abs(s.x[i - 1] - x) < Math.abs(s.x[best] - x)) best = i - 1;
    if (Number.isNaN(s.y[best])) return null;
    return { x: s.x[best], y: s.y[best] };
}

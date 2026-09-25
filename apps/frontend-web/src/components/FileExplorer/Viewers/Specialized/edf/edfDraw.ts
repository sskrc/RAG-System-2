/**
 * Canvas drawing for the stacked multichannel trace view.
 *
 * The canvas is split into three bands and a left column:
 *
 *   ┌────────┬──────────────────────────────┐
 *   │        │ annotation strip (labels)    │  annH
 *   │ labels ├──────────────────────────────┤
 *   │        │ one row per visible channel  │  plotH
 *   ├────────┼──────────────────────────────┤
 *   │        │ time axis                    │  axisH
 *   └────────┴──────────────────────────────┘
 *
 * Everything is in CSS pixels; the caller has scaled the context by the DPR.
 */

import { STAGE } from '../../Common/viewerPalette';
import { ANNOTATION_BAND, ANNOTATION_COLOR, BASELINE, CURSOR_COLOR, GAP_FILL, ROW_HIGHLIGHT } from './palette';
import { formatClock, type Segment } from './edfParser';

export interface TraceRow {
    label: string;
    color: string;
    segments: Segment[];
    /** Value drawn on the row's centre line. */
    center: number;
    /** Value distance from centre that reaches the row's half height. */
    halfRange: number;
    /** e.g. "±50 µV", printed under the label. */
    scaleText: string;
}

export interface WindowAnnotation {
    onset: number;
    duration: number | null;
    text: string;
}

export interface Layout {
    plotX: number;
    plotY: number;
    plotW: number;
    plotH: number;
    rowH: number;
    annH: number;
    axisH: number;
}

export function computeLayout(width: number, height: number, rows: number, narrow: boolean): Layout {
    const labelW = narrow ? 64 : 104;
    const annH = 18;
    const axisH = 22;
    const plotX = labelW;
    const plotY = annH;
    const plotW = Math.max(10, width - labelW - (narrow ? 4 : 10));
    const plotH = Math.max(10, height - annH - axisH);
    return { plotX, plotY, plotW, plotH, rowH: rows > 0 ? plotH / rows : plotH, annH, axisH };
}

const STEPS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** Major tick step (s) so that labels are at least `minPx` apart. */
export function tickStep(span: number, plotW: number, minPx = 76): number {
    for (const s of STEPS) if ((s / span) * plotW >= minPx) return s;
    return STEPS[STEPS.length - 1];
}

/** Tick times inside [t0, t0 + span], aligned to multiples of `step`. */
export function ticksIn(t0: number, span: number, step: number): number[] {
    const out: number[] = [];
    const first = Math.ceil((t0 - 1e-9) / step) * step;
    for (let t = first; t <= t0 + span + 1e-9 && out.length < 500; t += step) out.push(Math.round(t / step) * step);
    return out;
}

export interface DrawInput {
    width: number;
    height: number;
    narrow: boolean;
    t0: number;
    span: number;
    rows: TraceRow[];
    annotations: WindowAnnotation[];
    gaps: [number, number][];
    /** Seconds of day at t = 0 (header start time), or null when the axis shows relative time only. */
    clockAt0: number | null;
    hoverX: number | null;
    hoverRow: number | null;
}

const FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_SMALL = '10px system-ui, -apple-system, "Segoe UI", sans-serif';

export function drawTraces(ctx: CanvasRenderingContext2D, inp: DrawInput): Layout {
    const { width, height, t0, span, rows } = inp;
    const L = computeLayout(width, height, rows.length, inp.narrow);
    const { plotX, plotY, plotW, plotH, rowH } = L;
    const xOf = (t: number) => plotX + ((t - t0) / span) * plotW;

    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, width, height);

    // Gaps of a discontinuous recording.
    ctx.fillStyle = GAP_FILL;
    for (const [a, b] of inp.gaps) {
        const xa = Math.max(plotX, xOf(a)), xb = Math.min(plotX + plotW, xOf(b));
        if (xb > xa) ctx.fillRect(xa, plotY, xb - xa, plotH);
    }

    // Annotation duration bands.
    ctx.fillStyle = ANNOTATION_BAND;
    for (const a of inp.annotations) {
        if (!a.duration || a.duration <= 0) continue;
        const xa = Math.max(plotX, xOf(a.onset)), xb = Math.min(plotX + plotW, xOf(a.onset + a.duration));
        if (xb > xa) ctx.fillRect(xa, plotY, xb - xa, plotH);
    }

    // Hovered row.
    if (inp.hoverRow !== null && inp.hoverRow >= 0 && inp.hoverRow < rows.length) {
        ctx.fillStyle = ROW_HIGHLIGHT;
        ctx.fillRect(0, plotY + inp.hoverRow * rowH, plotX + plotW, rowH);
    }

    // Time grid.
    const step = tickStep(span, plotW, inp.narrow ? 64 : 76);
    const minor = step / 5;
    ctx.lineWidth = 1;
    if ((minor / span) * plotW >= 8) {
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath();
        for (const t of ticksIn(t0, span, minor)) {
            const x = Math.round(xOf(t)) + 0.5;
            ctx.moveTo(x, plotY); ctx.lineTo(x, plotY + plotH);
        }
        ctx.stroke();
    }
    const majors = ticksIn(t0, span, step);
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.beginPath();
    for (const t of majors) {
        const x = Math.round(xOf(t)) + 0.5;
        ctx.moveTo(x, plotY); ctx.lineTo(x, plotY + plotH + 4);
    }
    ctx.stroke();

    // Row separators / baselines.
    ctx.strokeStyle = BASELINE;
    ctx.beginPath();
    for (let i = 0; i < rows.length; i++) {
        const y = Math.round(plotY + (i + 0.5) * rowH) + 0.5;
        ctx.moveTo(plotX, y); ctx.lineTo(plotX + plotW, y);
    }
    ctx.stroke();

    // Traces, clipped to the plot.
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, plotY, plotW, plotH);
    ctx.clip();
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const cy = plotY + (i + 0.5) * rowH;
        const k = row.halfRange > 0 ? (rowH * 0.5) / row.halfRange : 0;
        ctx.strokeStyle = row.color;
        ctx.beginPath();
        for (const seg of row.segments) traceSegment(ctx, seg, row.center, cy, k, t0, span, plotX, plotW);
        ctx.stroke();
    }
    ctx.restore();

    // Label column.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let i = 0; i < rows.length; i++) {
        if (rowH < 8) break;
        const row = rows[i];
        const cy = plotY + (i + 0.5) * rowH;
        const showScale = rowH >= 26;
        ctx.font = FONT;
        ctx.fillStyle = row.color;
        const maxW = plotX - 10;
        ctx.fillText(fit(ctx, row.label, maxW), 6, showScale ? cy - 6 : cy);
        if (showScale) {
            ctx.font = FONT_SMALL;
            ctx.fillStyle = STAGE.ink;
            ctx.globalAlpha = 0.55;
            ctx.fillText(fit(ctx, row.scaleText, maxW), 6, cy + 7);
            ctx.globalAlpha = 1;
        }
    }

    // Time axis labels.
    ctx.font = FONT_SMALL;
    ctx.fillStyle = STAGE.ink;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    const digits = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
    let lastRight = -Infinity;
    for (const t of majors) {
        const x = xOf(t);
        const text = inp.clockAt0 !== null ? formatClock(inp.clockAt0 + t, digits) : formatRelative(t, digits);
        const w = ctx.measureText(text).width;
        if (x - w / 2 < lastRight + 6 || x + w / 2 > width) continue;
        ctx.fillText(text, x, plotY + plotH + 6);
        lastRight = x + w / 2;
    }

    // Annotation markers and labels.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = FONT_SMALL;
    let lastLabelEnd = -Infinity;
    for (const a of inp.annotations) {
        let x = xOf(a.onset);
        if (x > plotX + plotW + 0.5) continue;
        if (x < plotX - 0.5) {
            // A band that began before the window keeps its label at the left edge.
            if (!(a.duration && xOf(a.onset + a.duration) > plotX + 16)) continue;
            x = plotX;
        } else {
            const xr = Math.round(x) + 0.5;
            ctx.strokeStyle = ANNOTATION_COLOR;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(xr, plotY - 4); ctx.lineTo(xr, plotY + plotH);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        if (x > lastLabelEnd + 4) {
            const room = Math.min(160, plotX + plotW - x - 4);
            if (room > 16) {
                const text = fit(ctx, a.text, room);
                ctx.fillStyle = ANNOTATION_COLOR;
                ctx.fillText(text, x + 3, L.annH / 2);
                lastLabelEnd = x + 3 + ctx.measureText(text).width;
            }
        }
    }

    // Hover cursor.
    if (inp.hoverX !== null && inp.hoverX >= plotX && inp.hoverX <= plotX + plotW) {
        const xr = Math.round(inp.hoverX) + 0.5;
        ctx.strokeStyle = CURSOR_COLOR;
        ctx.beginPath();
        ctx.moveTo(xr, plotY); ctx.lineTo(xr, plotY + plotH);
        ctx.stroke();
    }

    return L;
}

/** Polyline, or a min/max envelope per pixel column when samples outnumber pixels. */
function traceSegment(
    ctx: CanvasRenderingContext2D, seg: Segment, center: number, cy: number, k: number,
    t0: number, span: number, plotX: number, plotW: number,
) {
    const { data, fs } = seg;
    const n = data.length;
    if (!n) return;
    const pxPerSample = (plotW / span) / fs;
    const xAt = (i: number) => plotX + ((seg.t0 + i / fs - t0) / span) * plotW;
    const yOf = (v: number) => cy - (v - center) * k;
    if (pxPerSample >= 0.5) {
        ctx.moveTo(xAt(0), yOf(data[0]));
        for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yOf(data[i]));
        return;
    }
    // One vertical stroke per pixel column, joined to the next.
    const firstCol = Math.floor(xAt(0));
    let col = firstCol;
    let lo = Infinity, hi = -Infinity;
    let started = false;
    for (let i = 0; i <= n; i++) {
        const c = i < n ? Math.floor(xAt(i)) : Infinity;
        if (c !== col) {
            if (lo <= hi) {
                const x = col + 0.5;
                if (!started) { ctx.moveTo(x, yOf(lo)); started = true; } else ctx.lineTo(x, yOf(lo));
                ctx.lineTo(x, yOf(hi));
            }
            col = c;
            lo = Infinity; hi = -Infinity;
        }
        if (i < n) {
            const v = data[i];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
    }
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
    }
    return lo > 0 ? text.slice(0, lo) + '…' : '';
}

/** "+1:02:03.5"-style relative time. */
export function formatRelative(t: number, digits = 0): string {
    const sign = t < 0 ? '-' : '';
    const a = Math.abs(t);
    if (a < 60) return `${sign}${a.toFixed(digits)}s`;
    return sign + formatClock(a, digits, false).replace(/^00:/, '');
}

/** Row under a y coordinate, or null. */
export function rowAt(L: Layout, rows: number, y: number): number | null {
    if (y < L.plotY || y >= L.plotY + L.plotH || rows <= 0) return null;
    return Math.min(rows - 1, Math.floor((y - L.plotY) / L.rowH));
}

/** Nearest sample value at time t in a row's segments. */
export function valueAt(segments: Segment[], t: number): number | null {
    for (const s of segments) {
        const i = Math.round((t - s.t0) * s.fs);
        if (i >= 0 && i < s.data.length) return s.data[i];
    }
    return null;
}

/**
 * Centre and half-range that fit a trace into its row: median, and the 99th
 * percentile of the absolute deviation (so a single artefact does not squash
 * the rest). Works on a strided subsample to stay cheap.
 */
export function autoScale(segments: Segment[], fallback: number): { center: number; halfRange: number } {
    let total = 0;
    for (const s of segments) total += s.data.length;
    if (total === 0) return { center: 0, halfRange: fallback > 0 ? fallback : 1 };
    const stride = Math.max(1, Math.floor(total / 20000));
    const vals: number[] = [];
    for (const s of segments) for (let i = 0; i < s.data.length; i += stride) vals.push(s.data[i]);
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = sorted[sorted.length >> 1];
    const dev = vals.map(v => Math.abs(v - mid)).sort((a, b) => a - b);
    let half = dev[Math.min(dev.length - 1, Math.floor(dev.length * 0.99))] * 1.15;
    if (!(half > 0)) half = dev[dev.length - 1] || (fallback > 0 ? fallback : 1);
    return { center: mid, halfRange: half };
}

/** Mean of a row's samples, for per-window DC removal. */
export function meanOf(segments: Segment[]): number {
    let s = 0, n = 0;
    for (const seg of segments) {
        const stride = Math.max(1, Math.floor(seg.data.length / 5000));
        for (let i = 0; i < seg.data.length; i += stride) { s += seg.data[i]; n++; }
    }
    return n ? s / n : 0;
}

/** "±50 µV" with 2–3 significant digits. */
export function formatScale(halfRange: number, unit: string): string {
    const v = Math.abs(halfRange);
    const txt = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1).replace(/\.0$/, '') : v >= 1 ? v.toFixed(2).replace(/\.?0+$/, '') : v.toPrecision(2);
    return `±${txt}${unit ? ' ' + unit : ''}`;
}

/** A readout value with sensible precision. */
export function formatValue(v: number): string {
    const a = Math.abs(v);
    if (a >= 1000) return v.toFixed(0);
    if (a >= 100) return v.toFixed(1);
    if (a >= 1) return v.toFixed(2);
    if (a === 0) return '0';
    return v.toPrecision(3);
}

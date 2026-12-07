import type { PfSlice, PfTrack } from './perfetto';
import { TIMELINE_GROUND, TIMELINE_INK, TIMELINE_LABEL, TIMELINE_LANE, TIMELINE_SELECT, sliceFill } from './palette';

// The timeline of a Perfetto trace on one canvas: a lane per track, a row per
// nesting depth in it, a sparkline for a counter. `hit` and `drawLanes` read the
// same `Lane`s, so what is drawn is what is clicked.

const ROW_H = 16;
const HEAD_H = 18;
const COUNTER_H = 44;
const GAP = 6;
export const RULER_H = 22;

export interface Lane { track: PfTrack; y: number; h: number }

export function layoutLanes(tracks: readonly PfTrack[]): { lanes: Lane[]; height: number } {
    const lanes: Lane[] = [];
    let y = 0;
    for (const track of tracks) {
        const h = HEAD_H + (track.slices.length > 0 ? (Math.min(track.maxDepth, 60) + 1) * ROW_H : 0) + (track.counter.length > 0 ? COUNTER_H : 0) + GAP;
        lanes.push({ track, y, h });
        y += h;
    }
    return { lanes, height: y };
}

export function formatNs(ns: number): string {
    const a = Math.abs(ns);
    if (a < 1e3) return `${Math.round(ns)} ns`;
    if (a < 1e6) return `${(ns / 1e3).toFixed(a < 1e4 ? 2 : 1)} µs`;
    if (a < 1e9) return `${(ns / 1e6).toFixed(a < 1e7 ? 2 : 1)} ms`;
    return `${(ns / 1e9).toFixed(a < 1e10 ? 3 : 2)} s`;
}

const STEPS = [1, 2, 5];

/** Draw the time axis: `t0..t1` are nanoseconds from the start of the trace. */
export function drawRuler(ctx: CanvasRenderingContext2D, width: number, t0: number, t1: number): void {
    ctx.fillStyle = TIMELINE_GROUND;
    ctx.fillRect(0, 0, width, RULER_H);
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = TIMELINE_LABEL;
    ctx.strokeStyle = TIMELINE_LABEL;
    const span = t1 - t0;
    if (span <= 0) return;
    const rough = span / Math.max(2, width / 110);
    const mag = 10 ** Math.floor(Math.log10(rough));
    const step = (STEPS.find(s => s * mag >= rough) ?? 10) * mag;
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
        const x = Math.round(((t - t0) / span) * width) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, RULER_H - 6);
        ctx.lineTo(x, RULER_H);
        ctx.stroke();
        ctx.fillText(formatNs(t), x + 3, RULER_H / 2 - 2);
    }
}

export function drawLanes(
    ctx: CanvasRenderingContext2D,
    lanes: readonly Lane[],
    width: number,
    height: number,
    base: number,
    t0: number,
    t1: number,
    selected: PfSlice | null,
): void {
    ctx.fillStyle = TIMELINE_GROUND;
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    const span = t1 - t0;
    if (span <= 0) return;
    const scale = width / span;
    lanes.forEach((lane, i) => {
        const { track } = lane;
        if (i % 2 === 0) {
            ctx.fillStyle = TIMELINE_LANE;
            ctx.fillRect(0, lane.y, width, lane.h - GAP / 2);
        }
        ctx.fillStyle = TIMELINE_LABEL;
        ctx.fillText(track.name, 4, lane.y + HEAD_H / 2);
        const top = lane.y + HEAD_H;
        for (const s of track.slices) {
            const x = (s.ts - base - t0) * scale;
            const w = s.dur * scale;
            if (x + w < 0 || x > width || w < 0.4 || s.depth > 60) continue;
            const y = top + s.depth * ROW_H;
            ctx.fillStyle = sliceFill(s.name);
            const drawW = Math.max(1, w - 0.5);
            ctx.fillRect(x, y, drawW, ROW_H - 1);
            if (s === selected) {
                ctx.strokeStyle = TIMELINE_SELECT;
                ctx.lineWidth = 1.5;
                ctx.strokeRect(x + 0.75, y + 0.75, Math.max(1, drawW - 1.5), ROW_H - 2.5);
            }
            if (w > 36 && s.name) {
                const chars = Math.floor((w - 6) / 6.6);
                ctx.fillStyle = TIMELINE_INK;
                ctx.fillText(s.name.length > chars ? `${s.name.slice(0, Math.max(1, chars - 1))}…` : s.name, x + 3, y + ROW_H / 2);
            }
        }
        if (track.counter.length > 0) {
            const cy = top + (track.slices.length > 0 ? (Math.min(track.maxDepth, 60) + 1) * ROW_H : 0);
            let lo = Infinity;
            let hi = -Infinity;
            for (const [, v] of track.counter) { if (v < lo) lo = v; if (v > hi) hi = v; }
            const range = hi - lo || 1;
            ctx.strokeStyle = sliceFill(track.name);
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            track.counter.forEach(([ts, v], k) => {
                const x = (ts - base - t0) * scale;
                const y = cy + COUNTER_H - 4 - ((v - lo) / range) * (COUNTER_H - 8);
                if (k === 0) ctx.moveTo(x, y); else { ctx.lineTo(x, y); }
            });
            ctx.stroke();
            ctx.fillStyle = TIMELINE_LABEL;
            ctx.fillText(`${lo} … ${hi}`, 4, cy + 8);
        }
    });
}

export function hit(lanes: readonly Lane[], width: number, base: number, t0: number, t1: number, x: number, y: number): { slice: PfSlice; track: PfTrack } | null {
    const span = t1 - t0;
    if (span <= 0) return null;
    const lane = lanes.find(l => y >= l.y && y < l.y + l.h);
    if (!lane) return null;
    const depth = Math.floor((y - lane.y - HEAD_H) / ROW_H);
    if (depth < 0) return null;
    const t = t0 + (x / width) * span + base;
    const slack = (span / width) * 1.5;
    let best: PfSlice | null = null;
    for (const s of lane.track.slices) {
        if (s.depth !== depth) continue;
        if (t >= s.ts - slack && t <= s.ts + s.dur + slack && (!best || s.dur < best.dur)) best = s;
    }
    return best ? { slice: best, track: lane.track } : null;
}

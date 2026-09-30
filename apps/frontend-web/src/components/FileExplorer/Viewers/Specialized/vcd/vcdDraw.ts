// Canvas drawing for the VCD waveform: time ruler, one row per signal, cursor.
//
// The cost of a row is bounded by the canvas width, not the dump: `segments`
// walks the change list but jumps a whole pixel column at a time with a
// binary search, so a clock with ten million edges zoomed out to 1000 px is
// ~1000 steps, drawn as a solid "busy" band where edges pile up.

import { STAGE } from '../../Common/viewerPalette';
import { indexAt, rawValue, type Timescale, type VcdVar, type Wave } from './vcdParser';
import { formatTimeIn, formatValue, niceStep, pickUnit, valueClass, type Radix } from './vcdFormat';
import { tickValues } from '../../Common/ticks';
import { WAVE } from './vcdPalette';

export const RULER_H = 26;
export const ROW_H = 24;

export interface Segment {
    x0: number;
    x1: number;
    /** Change index whose value holds over the segment; -1 = before the first change. */
    idx: number;
    /** Several transitions squeezed into these pixels. */
    dense: boolean;
}

/** First index with times[i] > t. */
function upper(w: Wave, t: number): number {
    let lo = 0, hi = w.n;
    const a = w.times;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (a[mid] <= t) lo = mid + 1; else hi = mid;
    }
    return lo;
}

/**
 * Constant-value runs of `w` across [0, width) px, for a view whose left edge
 * is tick `t0` at `k` px per tick.
 */
export function segments(w: Wave, t0: number, k: number, width: number): Segment[] {
    const out: Segment[] = [];
    const tEnd = t0 + width / k;
    const a = w.times;
    let curIdx = indexAt(w, t0);
    let curX = 0;
    let next = curIdx + 1;
    const push = (x0: number, x1: number, idx: number, dense: boolean) => {
        if (x1 <= x0 && !dense) return;
        const last = out[out.length - 1];
        if (dense && last && last.dense && last.x1 >= x0 - 0.001) { last.x1 = Math.max(last.x1, x1); return; }
        out.push({ x0, x1, idx, dense });
    };
    while (next < w.n && a[next] <= tEnd) {
        const x = (a[next] - t0) * k;
        const px = Math.floor(x);
        // Everything that lands in this same pixel column.
        const lastInPx = upper(w, t0 + (px + 1) / k - 1e-12 / k) - 1;
        const end = Math.max(next, Math.min(lastInPx, w.n - 1));
        if (end > next && a[end] !== a[next]) {
            push(curX, px, curIdx, false);
            push(px, px + 1, end, true);
            curX = px + 1;
            curIdx = end;
            next = end + 1;
        } else {
            // Several changes at the very same time: only the last one counts.
            push(curX, x, curIdx, false);
            curX = x;
            curIdx = end;
            next = end + 1;
        }
    }
    push(curX, width, curIdx, false);
    return out;
}

export interface DrawRow {
    v: VcdVar;
    wave: Wave;
}

export interface DrawState {
    w: number;
    h: number;
    t0: number;
    k: number;
    scrollTop: number;
    rows: DrawRow[];
    radix: Radix;
    cursor: number | null;
    selected: number;
    timescale: Timescale | null;
    endTime: number;
}

const FONT = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function fitText(ctx: CanvasRenderingContext2D, s: string, room: number): string {
    if (room < 8) return '';
    if (ctx.measureText(s).width <= room) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(s.slice(0, mid) + '…').width <= room) lo = mid; else hi = mid - 1;
    }
    return lo > 0 ? s.slice(0, lo) + '…' : '';
}

function drawBit(ctx: CanvasRenderingContext2D, segs: Segment[], wave: Wave, y: number) {
    const top = y + 5, bot = y + ROW_H - 5, mid = (top + bot) / 2;
    let prevY: number | null = null;
    for (const s of segs) {
        if (s.dense) {
            ctx.fillStyle = WAVE.dense;
            ctx.fillRect(s.x0, top, Math.max(1, s.x1 - s.x0), bot - top);
            prevY = null;
            continue;
        }
        if (s.idx < 0) { prevY = null; continue; }
        const cls = valueClass('bit', rawValue(wave, s.idx));
        const x0 = Math.round(s.x0) + 0.5, x1 = Math.round(s.x1) + 0.5;
        if (cls === 'x') {
            ctx.fillStyle = WAVE.unknownFill;
            ctx.fillRect(x0, top, x1 - x0, bot - top);
            ctx.strokeStyle = WAVE.unknown;
            ctx.beginPath();
            ctx.moveTo(x0, top); ctx.lineTo(x1, top);
            ctx.moveTo(x0, bot); ctx.lineTo(x1, bot);
            if (prevY !== null) { ctx.moveTo(x0, top); ctx.lineTo(x0, bot); }
            ctx.stroke();
            prevY = null;
            continue;
        }
        const ly = cls === '1' ? top : cls === '0' ? bot : mid;
        ctx.strokeStyle = cls === 'z' ? WAVE.highZ : WAVE.data;
        ctx.beginPath();
        if (prevY !== null && prevY !== ly) { ctx.moveTo(x0, prevY); ctx.lineTo(x0, ly); }
        ctx.moveTo(x0, ly);
        ctx.lineTo(x1, ly);
        ctx.stroke();
        prevY = ly;
    }
}

function drawBus(ctx: CanvasRenderingContext2D, segs: Segment[], row: DrawRow, y: number, radix: Radix, w: number) {
    const { wave, v } = row;
    const top = y + 4, bot = y + ROW_H - 4, mid = (top + bot) / 2;
    const isReal = wave.kind === 'real';
    for (const s of segs) {
        if (s.dense) {
            ctx.fillStyle = isReal ? WAVE.real : WAVE.dense;
            ctx.fillRect(s.x0, top, Math.max(1, s.x1 - s.x0), bot - top);
            continue;
        }
        if (s.idx < 0) continue;
        const raw = rawValue(wave, s.idx);
        const cls = valueClass(wave.kind, raw);
        const stroke = cls === 'x' ? WAVE.unknown : cls === 'z' ? WAVE.highZ : isReal ? WAVE.real : WAVE.data;
        const fill = cls === 'x' ? WAVE.unknownFill : isReal ? WAVE.realFill : WAVE.busFill;
        const x0 = s.x0, x1 = s.x1;
        const bev = Math.min(3, (x1 - x0) / 2);
        ctx.beginPath();
        if (cls === 'z') {
            ctx.moveTo(x0, mid); ctx.lineTo(x1, mid);
            ctx.strokeStyle = stroke;
            ctx.stroke();
        } else {
            ctx.moveTo(x0, mid);
            ctx.lineTo(x0 + bev, top);
            ctx.lineTo(x1 - bev, top);
            ctx.lineTo(x1, mid);
            ctx.lineTo(x1 - bev, bot);
            ctx.lineTo(x0 + bev, bot);
            ctx.closePath();
            ctx.fillStyle = fill;
            ctx.fill();
            ctx.strokeStyle = stroke;
            ctx.stroke();
        }
        // Label inside the visible part of the segment.
        const vx0 = Math.max(x0 + bev + 2, 2), vx1 = Math.min(x1 - bev - 2, w - 2);
        const room = vx1 - vx0;
        if (room >= 10) {
            const text = fitText(ctx, formatValue(wave.kind, v.width, raw, radix), room);
            if (text) {
                ctx.fillStyle = cls === 'x' ? WAVE.unknown : cls === 'z' ? WAVE.highZ : STAGE.ink;
                ctx.fillText(text, (vx0 + vx1) / 2, mid + 0.5);
            }
        }
    }
}

export function drawWaves(ctx: CanvasRenderingContext2D, st: DrawState) {
    const { w, h, t0, k } = st;
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, w, h);
    ctx.font = FONT;
    ctx.lineWidth = 1;

    // Grid step: labels at least ~90 px apart.
    const step = niceStep(90 / k);
    const unit = pickUnit(st.timescale, step);
    const tEnd = t0 + w / k;
    // Counted by index: past ~1.1e15 ticks `t += 0.1` no longer moves t and
    // the three loops below hung the tab (PA-235).
    const majors = tickValues(t0, tEnd, step);

    // Vertical grid through the rows.
    ctx.strokeStyle = STAGE.gridMinor;
    ctx.beginPath();
    for (const t of majors) {
        const x = Math.round((t - t0) * k) + 0.5;
        ctx.moveTo(x, RULER_H); ctx.lineTo(x, h);
    }
    ctx.stroke();
    // Beyond the end of the dump.
    const xEnd = (st.endTime - t0) * k;
    if (xEnd < w) {
        ctx.fillStyle = STAGE.checkerB;
        ctx.fillRect(Math.max(0, xEnd), RULER_H, w - Math.max(0, xEnd), h - RULER_H);
    }

    // Rows (clipped under the ruler).
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, w, h - RULER_H);
    ctx.clip();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const firstRow = Math.max(0, Math.floor(st.scrollTop / ROW_H));
    const lastRow = Math.min(st.rows.length - 1, Math.ceil((st.scrollTop + h - RULER_H) / ROW_H));
    for (let r = firstRow; r <= lastRow; r++) {
        const row = st.rows[r];
        const y = RULER_H + r * ROW_H - st.scrollTop;
        if (r === st.selected) {
            ctx.fillStyle = WAVE.selected;
            ctx.fillRect(0, y, w, ROW_H);
        }
        ctx.strokeStyle = STAGE.gridMinor;
        ctx.beginPath();
        ctx.moveTo(0, y + ROW_H - 0.5); ctx.lineTo(w, y + ROW_H - 0.5);
        ctx.stroke();
        const segs = segments(row.wave, t0, k, w);
        if (row.wave.kind === 'bit') drawBit(ctx, segs, row.wave, y);
        else drawBus(ctx, segs, row, y, st.radix, w);
    }
    ctx.restore();

    // Ruler.
    ctx.fillStyle = STAGE.gridMinor;
    ctx.fillRect(0, 0, w, RULER_H);
    ctx.strokeStyle = STAGE.gridMajor;
    ctx.fillStyle = STAGE.ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.beginPath();
    for (const t of majors) {
        const x = Math.round((t - t0) * k) + 0.5;
        ctx.moveTo(x, RULER_H - 8); ctx.lineTo(x, RULER_H);
        ctx.fillText(formatTimeIn(t, unit), x + 3, RULER_H / 2 - 2);
    }
    // Minor ticks at a fifth of the step.
    const minor = step / 5;
    if (minor * k >= 6) {
        for (const t of tickValues(t0, tEnd, minor)) {
            const x = Math.round((t - t0) * k) + 0.5;
            ctx.moveTo(x, RULER_H - 4); ctx.lineTo(x, RULER_H);
        }
    }
    ctx.moveTo(0, RULER_H - 0.5); ctx.lineTo(w, RULER_H - 0.5);
    ctx.stroke();

    // Cursor.
    if (st.cursor !== null) {
        const x = Math.round((st.cursor - t0) * k) + 0.5;
        if (x >= 0 && x <= w) {
            ctx.strokeStyle = WAVE.cursor;
            ctx.beginPath();
            ctx.moveTo(x, 0); ctx.lineTo(x, h);
            ctx.stroke();
        }
    }
}

/** Snap a clicked time to the nearest transition of any drawn row within `px`. */
export function snapTime(rows: DrawRow[], t: number, k: number, px = 5): number {
    let best = t, bestD = px / k;
    for (const { wave } of rows) {
        const i = indexAt(wave, t);
        for (const j of [i, i + 1]) {
            if (j < 0 || j >= wave.n) continue;
            const d = Math.abs(wave.times[j] - t);
            if (d < bestD) { bestD = d; best = wave.times[j]; }
        }
    }
    return best;
}

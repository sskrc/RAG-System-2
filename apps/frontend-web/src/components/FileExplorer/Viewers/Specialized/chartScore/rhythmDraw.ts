/** Paints a window of a chart: vertical lanes that scroll downward, or one horizontal Taiko track. */

import { STAGE } from '../../Common/viewerPalette';
import {
    BEAT_LINE, GOGO_BAND, HOLD_BODY_ALPHA, LANE_DIVIDER, MARKER_TEXT, MEASURE_LINE, NOTE_COLORS, NOTE_OUTLINE,
} from './palette';
import type { RhythmChart, RhythmNote } from './rhythm';

export interface DrawOptions {
    chart: RhythmChart;
    width: number;
    height: number;
    /** First beat shown (top of a vertical chart, left of a horizontal one). */
    beat0: number;
    pixelsPerBeat: number;
}

const HEADER = 22;
const LEFT_PAD = 16;

interface Layout {
    horizontal: boolean;
    laneW: number;
    x0: number;
    /** Pixels along the time axis for a beat. */
    along: (beat: number) => number;
    /** Beats visible. */
    span: number;
    centre: number;
}

export function windowBeats(options: DrawOptions): number {
    const horizontal = options.chart.orientation === 'horizontal';
    const extent = horizontal ? options.width - LEFT_PAD : options.height - HEADER;
    return Math.max(1, extent / options.pixelsPerBeat);
}

function layout(o: DrawOptions): Layout {
    const horizontal = o.chart.orientation === 'horizontal';
    const count = Math.max(1, o.chart.lanes.length);
    const laneW = horizontal ? 0 : Math.max(8, Math.min(56, Math.floor((o.width - 40) / count)));
    return {
        horizontal,
        laneW,
        x0: horizontal ? 0 : Math.floor((o.width - laneW * count) / 2),
        along: (beat: number) => (horizontal ? LEFT_PAD : HEADER) + (beat - o.beat0) * o.pixelsPerBeat,
        span: windowBeats(o),
        centre: Math.floor(o.height / 2),
    };
}

function noteColor(n: RhythmNote, chart: RhythmChart): string {
    if (n.type === 'tap' || n.type === 'hold') return chart.lanes[Math.min(chart.lanes.length - 1, Math.floor(n.lane))]?.color || NOTE_COLORS[n.type];
    return NOTE_COLORS[n.type];
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = NOTE_OUTLINE;
    ctx.lineWidth = 1.5;
    ctx.stroke();
}

function drawVertical(ctx: CanvasRenderingContext2D, o: DrawOptions, l: Layout): void {
    const { chart } = o;
    const noteH = Math.max(6, Math.min(12, o.pixelsPerBeat / 6));
    const left = (lane: number) => l.x0 + lane * l.laneW;
    for (const n of chart.notes) {
        const end = n.endBeat ?? n.beat;
        if (end < o.beat0 - 1 || n.beat > o.beat0 + l.span + 1) continue;
        const color = noteColor(n, chart);
        const x = left(n.lane) + 1;
        const w = Math.max(4, n.width * l.laneW - 2);
        const y = l.along(n.beat);
        if (n.path && n.path.length > 1) {
            ctx.globalAlpha = n.type === 'guide' ? 0.3 : HOLD_BODY_ALPHA + 0.1;
            ctx.fillStyle = color;
            for (let i = 0; i + 1 < n.path.length; i++) {
                const a = n.path[i];
                const b = n.path[i + 1];
                const ya = l.along(a.beat);
                const yb = l.along(b.beat);
                if (Math.max(ya, yb) < 0 || Math.min(ya, yb) > o.height) continue;
                ctx.beginPath();
                ctx.moveTo(left(a.lane) + 1, ya);
                ctx.lineTo(left(a.lane + a.width) - 1, ya);
                ctx.lineTo(left(b.lane + b.width) - 1, yb);
                ctx.lineTo(left(b.lane) + 1, yb);
                ctx.closePath();
                ctx.fill();
            }
            ctx.globalAlpha = 1;
            for (const p of n.path.slice(1, -1)) {
                const py = l.along(p.beat);
                ctx.fillStyle = color;
                ctx.fillRect(left(p.lane) + w / 4, py - 2, (p.width * l.laneW) / 2, 4);
            }
            const tail = n.path[n.path.length - 1];
            if (n.type !== 'guide') {
                ctx.fillStyle = color;
                ctx.fillRect(left(tail.lane) + 1, l.along(tail.beat) - noteH / 2, Math.max(4, tail.width * l.laneW - 2), noteH);
            }
        } else if (n.endBeat !== undefined && n.endBeat > n.beat) {
            const y2 = l.along(n.endBeat);
            ctx.globalAlpha = HOLD_BODY_ALPHA;
            ctx.fillStyle = color;
            ctx.fillRect(x + w * 0.2, y, w * 0.6, y2 - y);
            ctx.globalAlpha = 1;
            ctx.fillRect(x, y2 - noteH / 2, w, noteH);
        }
        if (n.type === 'mine') {
            disc(ctx, x + w / 2, y, Math.min(w / 2, 7), color);
            continue;
        }
        if (n.path && n.type === 'guide') continue;
        ctx.fillStyle = color;
        ctx.fillRect(x, y - noteH / 2, w, noteH);
        ctx.strokeStyle = NOTE_OUTLINE;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y - noteH / 2 + 0.5, w - 1, noteH - 1);
        if (n.type === 'flick') {
            ctx.fillStyle = NOTE_COLORS.flick;
            ctx.beginPath();
            ctx.moveTo(x + w / 2, y - noteH / 2 - 9);
            ctx.lineTo(x + w / 2 + 6, y - noteH / 2 - 1);
            ctx.lineTo(x + w / 2 - 6, y - noteH / 2 - 1);
            ctx.closePath();
            ctx.fill();
        }
    }
}

function drawHorizontal(ctx: CanvasRenderingContext2D, o: DrawOptions, l: Layout): void {
    const unit = Math.max(8, Math.min(20, o.pixelsPerBeat / 4));
    for (const n of o.chart.notes) {
        const end = n.endBeat ?? n.beat;
        if (end < o.beat0 - 1 || n.beat > o.beat0 + l.span + 1) continue;
        const x = l.along(n.beat);
        const big = n.type === 'bigDon' || n.type === 'bigKa' || n.type === 'bigDrumroll';
        const r = big ? unit * 1.3 : unit;
        const color = NOTE_COLORS[n.type];
        if (n.endBeat !== undefined && n.endBeat > n.beat) {
            const x2 = l.along(n.endBeat);
            ctx.fillStyle = color;
            ctx.globalAlpha = 0.55;
            ctx.fillRect(x, l.centre - r * 0.8, x2 - x, r * 1.6);
            ctx.globalAlpha = 1;
            ctx.strokeStyle = NOTE_OUTLINE;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(x, l.centre - r * 0.8, x2 - x, r * 1.6);
        }
        disc(ctx, x, l.centre, r, color);
        if (n.type === 'balloon' && n.hits) {
            ctx.fillStyle = STAGE.ink;
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(String(n.hits), x, l.centre - r - 4);
        }
    }
}

export function drawChart(ctx: CanvasRenderingContext2D, o: DrawOptions): void {
    const { chart, width, height } = o;
    const l = layout(o);
    ctx.fillStyle = STAGE.ground;
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px sans-serif';
    ctx.textBaseline = 'middle';
    const count = Math.max(1, chart.lanes.length);

    if (l.horizontal) {
        const r = 34;
        for (const g of chart.ranges) {
            if (g.to < o.beat0 || g.from > o.beat0 + l.span) continue;
            ctx.fillStyle = GOGO_BAND;
            ctx.fillRect(l.along(g.from), l.centre - r - 8, (g.to - g.from) * o.pixelsPerBeat, 2 * r + 16);
        }
        ctx.fillStyle = STAGE.gridMinor;
        ctx.fillRect(0, l.centre - r, width, 2 * r);
    } else {
        ctx.fillStyle = STAGE.gridMinor;
        ctx.fillRect(l.x0, HEADER, l.laneW * count, height - HEADER);
        ctx.textAlign = 'center';
        for (let i = 0; i < count; i++) {
            const x = l.x0 + i * l.laneW;
            ctx.fillStyle = LANE_DIVIDER;
            ctx.fillRect(x, HEADER, 1, height - HEADER);
            ctx.fillStyle = chart.lanes[i].color || STAGE.ink;
            if (l.laneW >= 14) ctx.fillText(chart.lanes[i].label, x + l.laneW / 2, HEADER / 2);
        }
        ctx.fillStyle = LANE_DIVIDER;
        ctx.fillRect(l.x0 + count * l.laneW, HEADER, 1, height - HEADER);
    }

    // Beat lines, then the measure lines with their numbers.
    const first = Math.max(0, Math.floor(o.beat0));
    if (o.pixelsPerBeat >= 14) {
        ctx.fillStyle = BEAT_LINE;
        for (let b = first; b <= o.beat0 + l.span; b++) {
            const p = Math.round(l.along(b));
            if (l.horizontal) ctx.fillRect(p, l.centre - 34, 1, 68);
            else ctx.fillRect(l.x0, p, l.laneW * count, 1);
        }
    }
    ctx.textAlign = l.horizontal ? 'left' : 'right';
    chart.measures.forEach((b, i) => {
        if (b < o.beat0 - 0.01 || b > o.beat0 + l.span) return;
        const p = Math.round(l.along(b));
        ctx.fillStyle = MEASURE_LINE;
        if (l.horizontal) {
            ctx.fillRect(p, l.centre - 34, 1, 68);
            ctx.fillStyle = STAGE.ink;
            ctx.fillText(String(i + 1), p + 3, l.centre - 44);
        } else {
            ctx.fillRect(l.x0, p, l.laneW * count, 1);
            ctx.fillStyle = STAGE.ink;
            ctx.fillText(String(i + 1), l.x0 - 4, p);
        }
    });
    ctx.textAlign = 'left';
    for (const m of chart.markers) {
        if (m.beat < o.beat0 || m.beat > o.beat0 + l.span) continue;
        const p = l.along(m.beat);
        ctx.fillStyle = MARKER_TEXT;
        if (l.horizontal) ctx.fillText(m.label, p + 3, l.centre + 46);
        else ctx.fillText(m.label, l.x0 + l.laneW * count + 4, p);
    }

    ctx.save();
    ctx.beginPath();
    if (l.horizontal) ctx.rect(0, 0, width, height);
    else ctx.rect(0, HEADER, width, height - HEADER);
    ctx.clip();
    if (l.horizontal) drawHorizontal(ctx, o, l);
    else drawVertical(ctx, o, l);
    ctx.restore();
}

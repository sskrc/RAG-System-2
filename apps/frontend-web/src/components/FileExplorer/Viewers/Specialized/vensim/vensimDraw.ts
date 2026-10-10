// Canvas rendering for the Vensim preview: stock/flow diagram and line charts.

import type { Viewport2D } from '../../Common/useCanvasViewport';
import { toWorld } from '../../Common/useCanvasViewport';
import { niceStep, niceTicks as sharedNiceTicks, tickValues } from '../../Common/ticks';
import type { GraphDef, MdlModel, NodeObj, SketchView, VarObj } from './mdlModel';
import type { SeriesCache } from './mdlSim';

export const SERIES_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#3fa03f', '#9085e9', '#e66767'];
export const C = {
    canvas: '#0c0f14', grid: 'rgba(255,255,255,.035)', stock: '#3987e5', stockFill: '#182338', pipe: '#a6b1c0', valve: '#d9dfe8',
    text: '#e7ecf2', dim: '#8d99a9', arrow: '#7c8896', pos: '#7fb4ff', neg: '#e66767', cloud: '#6e7a8a', const: '#e3a93a',
    sel: '#ffb74d', hover: '#ffffff', spark: '#8fb6ea', graphBox: '#141a24', shadow: '#6e7a8a', dep: '#ffd9a3',
};
const FONT = 'system-ui, -apple-system, "Segoe UI", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", sans-serif';

export function fmt(v: number | undefined | null): string {
    if (v === undefined || v === null) return '-';
    if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : (v > 0 ? '∞' : '-∞');
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1e7 || a < 1e-4) return v.toExponential(3);
    if (a >= 1e4) return Math.round(v).toLocaleString('en-US');
    return String(+v.toPrecision(5));
}
export function fmtAxis(v: number): string {
    if (!Number.isFinite(v)) return '';
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1e9) return +(v / 1e9).toPrecision(3) + 'G';
    if (a >= 1e6) return +(v / 1e6).toPrecision(3) + 'M';
    if (a >= 1e4) return +(v / 1e3).toPrecision(3) + 'k';
    if (a < 1e-3) return v.toExponential(1);
    return String(+v.toPrecision(4));
}
/**
 * The shared ticks with this viewer's rounding (to the nearest 1-2-5 step).
 * The old loop here was `x += st` with no progress check and hung on a range
 * a few ulps wide, e.g. values near 1e16 (PA-229).
 */
export const niceTicks = (lo: number, hi: number, n: number) => sharedNiceTicks(lo, hi, n, 'nearest');

/* ---------------- geometry ---------------- */
export function objRect(o: NodeObj): [number, number, number, number] {
    if (o.type === 'var') { const pad = o.shape === 3 ? 0 : 3; return [o.x - o.w - pad, o.y - o.h - pad, o.x + o.w + pad, o.y + o.h + pad]; }
    if (o.type === 'valve') return [o.x - 9, o.y - 9, o.x + 9, o.y + 9];
    if (o.type === 'cloud') { const r = Math.max(o.w, o.h) * 0.9; return [o.x - r, o.y - r, o.x + r, o.y + r]; }
    return [o.x - o.w, o.y - o.h, o.x + o.w, o.y + o.h];
}
function inside(o: NodeObj | undefined, x: number, y: number) {
    if (!o) return false;
    if (o.type === 'cloud') { const r = Math.max(o.w, o.h) * 0.9; return Math.hypot(x - o.x, y - o.y) <= r; }
    const r = objRect(o);
    return x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
}
type Pt = [number, number];
interface Poly extends Array<Pt> { center?: Pt }
function arcPoints(A: Pt, P: Pt, B: Pt, n: number): Poly {
    const [ax, ay] = A, [bx, by] = B, [px, py] = P;
    const d = 2 * (ax * (py - by) + px * (by - ay) + bx * (ay - py));
    if (Math.abs(d) < 1e-6) return [A, B];
    const a2 = ax * ax + ay * ay, p2 = px * px + py * py, b2 = bx * bx + by * by;
    const cx = (a2 * (py - by) + p2 * (by - ay) + b2 * (ay - py)) / d, cy = (a2 * (bx - px) + p2 * (ax - bx) + b2 * (px - ax)) / d;
    const r = Math.hypot(ax - cx, ay - cy);
    if (r > 20000) return [A, B];
    const t0 = Math.atan2(ay - cy, ax - cx), t1 = Math.atan2(by - cy, bx - cx), tp = Math.atan2(py - cy, px - cx);
    const TAU = Math.PI * 2, ccw = (t1 - t0 + TAU) % TAU, ccwP = (tp - t0 + TAU) % TAU;
    const sweep = ccwP < ccw ? ccw : ccw - TAU;
    const out: Poly = [];
    for (let i = 0; i <= n; i++) { const t = t0 + sweep * i / n; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
    out.center = [cx, cy];
    return out;
}
function clipEnd(pts: Pt[], o: NodeObj | undefined): Pt[] {
    if (!o) return pts;
    while (pts.length > 1 && inside(o, pts[pts.length - 2][0], pts[pts.length - 2][1])) pts.pop();
    const last = pts[pts.length - 1];
    if (pts.length < 2 || !inside(o, last[0], last[1])) return pts;
    let a = pts[pts.length - 2], b = last;
    for (let i = 0; i < 18; i++) { const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (inside(o, mid[0], mid[1])) b = mid; else a = mid; }
    pts[pts.length - 1] = a;
    return pts;
}
function clipStart(pts: Pt[], o: NodeObj | undefined): Pt[] { pts.reverse(); clipEnd(pts, o); pts.reverse(); return pts; }
function polyPath(ctx: CanvasRenderingContext2D, pts: Pt[]) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]); }
function arrowHead(ctx: CanvasRenderingContext2D, pts: Pt[], len: number, half: number, color: string) {
    const n = pts.length;
    if (n < 2) return;
    let i = n - 2;
    while (i > 0 && Math.hypot(pts[n - 1][0] - pts[i][0], pts[n - 1][1] - pts[i][1]) < 1) i--;
    const [x1, y1] = pts[n - 1], [x0, y0] = pts[i];
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - ux * len - uy * half, y1 - uy * len + ux * half);
    ctx.lineTo(x1 - ux * len + uy * half, y1 - uy * len - ux * half);
    ctx.closePath();
    ctx.fill();
}
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxW: number) {
    const hasSp = text.includes(' ');
    const words = hasSp ? text.split(' ') : [...text];
    const sep = hasSp ? ' ' : '';
    const lines: string[] = [];
    let cur = '';
    for (const w of words) { const t = cur ? cur + sep + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
    if (cur) lines.push(cur);
    return lines;
}
function vColor(spec: string, dflt: string) {
    if (!spec || spec === '-1--1--1') return dflt;
    const p = spec.split('-').map(Number);
    if (p.length < 3 || p.some(x => !Number.isFinite(x))) return dflt;
    let [r, g, b] = p;
    if (r === 0 && g === 0 && b === 0) return dflt;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (lum < 140) { const f = (140 - lum) / 255; r = r + (255 - r) * f * 0.9; g = g + (255 - g) * f * 0.9; b = b + (255 - b) * f * 0.9; }
    return `rgb(${r | 0},${g | 0},${b | 0})`;
}
export function diagramBBox(view: SketchView): [number, number, number, number] {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const put = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
    for (const o of view.objs) {
        if (o.type === 'arrow') { for (const p of o.pts) put(p[0], p[1]); continue; }
        if (o.hid) continue;
        const r = objRect(o); put(r[0], r[1]); put(r[2], r[3]);
    }
    if (!Number.isFinite(x0)) return [0, 0, 400, 300];
    return [x0 - 30, y0 - 30, x1 + 30, y1 + 30];
}
export function hitTest(view: SketchView, wx: number, wy: number): VarObj | null {
    for (let i = view.objs.length - 1; i >= 0; i--) {
        const o = view.objs[i];
        if (o.type === 'arrow' || o.hid) continue;
        if (o.type === 'var' && inside(o, wx, wy)) return o;
        if (o.type === 'valve' && o.label && inside(o, wx, wy)) return o.label;
    }
    return null;
}

/* ---------------- charts ---------------- */
export interface ChartSeries { key: string; name: string; data: Float64Array; color: string; off?: boolean }
export interface ChartPanel { series: ChartSeries[]; ymin?: number | null; ymax?: number | null }
export interface DrawPanelsOptions { mini?: boolean; labels?: boolean; cursor?: number | null; hover?: number | null; xlabel?: string }
export interface PanelGeometry { X: (t: number) => number; x0: number; x1: number }

export function drawPanels(ctx: CanvasRenderingContext2D, x: number, y: number, W: number, H: number, panels: ChartPanel[], times: Float64Array, opt: DrawPanelsOptions): PanelGeometry | null {
    const mini = !!opt.mini;
    const n = panels.length;
    if (!n || times.length < 2) return null;
    const padL = mini ? 4 : 56, padR = mini ? 4 : (opt.labels ? 116 : 16), padT = mini ? 2 : 10, padB = mini ? 4 : 24, gap = mini ? 5 : 16;
    const ph = (H - padT - padB - gap * (n - 1)) / n;
    if (ph < 8) return null;
    const x0 = x + padL, x1 = x + W - padR;
    const tmin = times[0], tmax = times[times.length - 1];
    const X = (t: number) => x0 + (t - tmin) / (tmax - tmin || 1) * (x1 - x0);
    const layout: { y0: number; y1: number; Y: (v: number) => number; p: ChartPanel }[] = [];
    ctx.save();
    ctx.textBaseline = 'middle';
    panels.forEach((p, i) => {
        const y0 = y + padT + i * (ph + gap), y1 = y0 + ph;
        let lo = Infinity, hi = -Infinity;
        for (const s of p.series) { if (s.off) continue; for (const val of s.data) { if (Number.isFinite(val)) { if (val < lo) lo = val; if (val > hi) hi = val; } } }
        if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
        if (p.ymin != null) lo = Math.min(lo, p.ymin);
        if (p.ymax != null) hi = Math.max(hi, p.ymax);
        if (hi === lo) { hi = lo === 0 ? 1 : lo + Math.abs(lo) * 0.5; lo = lo === 0 ? 0 : lo - Math.abs(lo) * 0.5; }
        if (lo > 0 && lo < hi * 0.35) lo = 0;
        if (hi < 0 && hi > lo * 0.35) hi = 0;
        const tk = niceTicks(lo, hi, mini ? 2 : Math.max(2, Math.floor(ph / 34)));
        if (p.ymin == null && tk.ticks[0] !== undefined) lo = Math.min(lo, tk.ticks[0]);
        if (p.ymax == null && tk.ticks[tk.ticks.length - 1] !== undefined) hi = Math.max(hi, tk.ticks[tk.ticks.length - 1]);
        const Y = (v: number) => y1 - (v - lo) / (hi - lo || 1) * (y1 - y0);
        ctx.lineWidth = 1; ctx.strokeStyle = '#232a35';
        if (!mini) { ctx.font = `10.5px ${FONT}`; ctx.fillStyle = '#8d99a9'; ctx.textAlign = 'right'; }
        for (const t of tk.ticks) {
            const yy = Y(t);
            if (yy < y0 - 1 || yy > y1 + 1) continue;
            ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x1, yy); ctx.stroke();
            if (!mini) ctx.fillText(fmtAxis(t), x0 - 7, yy);
        }
        if (mini) { ctx.font = `7.5px ${FONT}`; ctx.fillStyle = '#6e7a8a'; ctx.textAlign = 'left'; ctx.fillText(fmtAxis(hi), x0 + 1, y0 + 4); ctx.fillText(fmtAxis(lo), x0 + 1, y1 - 4); }
        ctx.strokeStyle = '#3a4351'; ctx.beginPath(); ctx.moveTo(x0, y1 + 0.5); ctx.lineTo(x1, y1 + 0.5); ctx.stroke();
        ctx.lineWidth = mini ? 1.2 : 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        const step = Math.max(1, Math.floor(times.length / (mini ? 150 : 2000)));
        const ends: { s: ChartSeries; yy: number }[] = [];
        for (const s of p.series) {
            if (s.off) continue;
            ctx.strokeStyle = s.color; ctx.beginPath();
            let pen = false;
            for (let k = 0; k < times.length; k += step) {
                const val = s.data[k];
                if (!Number.isFinite(val)) { pen = false; continue; }
                const xx = X(times[k]), yy = Math.max(y0 - 2, Math.min(y1 + 2, Y(val)));
                if (!pen) { ctx.moveTo(xx, yy); pen = true; } else ctx.lineTo(xx, yy);
            }
            const last = times.length - 1;
            if (last % step && Number.isFinite(s.data[last])) ctx.lineTo(X(times[last]), Y(s.data[last]));
            ctx.stroke();
            const lv = s.data[last];
            if (Number.isFinite(lv)) { const yy = Math.max(y0, Math.min(y1, Y(lv))); ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x1, yy, mini ? 1.8 : 3.2, 0, 7); ctx.fill(); ends.push({ s, yy }); }
        }
        if (!mini && opt.labels) {
            ends.sort((a, b) => a.yy - b.yy);
            const minGap = 13;
            for (let k = 1; k < ends.length; k++) if (ends[k].yy - ends[k - 1].yy < minGap) ends[k].yy = ends[k - 1].yy + minGap;
            for (let k = ends.length - 1; k >= 0; k--) { if (ends[k].yy > y1 + 4) ends[k].yy = y1 + 4; if (k < ends.length - 1 && ends[k + 1].yy - ends[k].yy < minGap) ends[k].yy = ends[k + 1].yy - minGap; }
            ctx.font = `11px ${FONT}`; ctx.textAlign = 'left';
            for (const e of ends) {
                ctx.fillStyle = e.s.color; ctx.beginPath(); ctx.arc(x1 + 9, e.yy, 3, 0, 7); ctx.fill();
                ctx.fillStyle = '#e7ecf2';
                let nm = e.s.name;
                while (ctx.measureText(nm).width > padR - 24 && nm.length > 2) nm = nm.slice(0, -2) + '…';
                ctx.fillText(nm, x1 + 16, e.yy);
            }
        }
        layout.push({ y0, y1, Y, p });
    });
    const xt = niceTicks(tmin, tmax, mini ? 2 : Math.max(2, Math.floor((x1 - x0) / 90)));
    const yb = y + H - padB;
    ctx.textAlign = 'center'; ctx.fillStyle = '#8d99a9';
    if (!mini) {
        ctx.font = `10.5px ${FONT}`;
        for (const t of xt.ticks) { const xx = X(t); ctx.strokeStyle = '#3a4351'; ctx.beginPath(); ctx.moveTo(xx, yb + 0.5); ctx.lineTo(xx, yb + 4); ctx.stroke(); ctx.fillText(fmtAxis(t), xx, yb + 12); }
        if (opt.xlabel) { ctx.textAlign = 'right'; ctx.fillStyle = '#6e7a8a'; ctx.fillText(opt.xlabel, x1, yb + 12); }
    }
    if (opt.cursor != null && opt.cursor < times.length) {
        const xx = X(times[opt.cursor]);
        ctx.strokeStyle = 'rgba(255,183,77,.7)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(xx, y + padT); ctx.lineTo(xx, yb); ctx.stroke(); ctx.setLineDash([]);
    }
    if (opt.hover != null && opt.hover < times.length) {
        const xx = X(times[opt.hover]);
        ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xx, y + padT); ctx.lineTo(xx, yb); ctx.stroke();
        for (const L of layout) for (const s of L.p.series) {
            if (s.off) continue;
            const val = s.data[opt.hover];
            if (!Number.isFinite(val)) continue;
            const yy = Math.max(L.y0, Math.min(L.y1, L.Y(val)));
            ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(xx, yy, 3.5, 0, 7); ctx.fill();
            ctx.strokeStyle = C.canvas; ctx.lineWidth = 1.5; ctx.stroke();
        }
    }
    ctx.restore();
    return { X, x0, x1 };
}

export function graphPanels(m: MdlModel, sc: SeriesCache, def: GraphDef): ChartPanel[] {
    const panels: ChartPanel[] = [];
    let ci = 0;
    for (const grp of def.groups) {
        const ser: ChartSeries[] = [];
        let ymin: number | null = null, ymax: number | null = null;
        for (const g of grp) {
            if (!sc.has(g.key)) continue;
            const s = sc.series(g.key);
            if (!s) continue;
            ser.push({ key: g.key, name: m.vars.get(g.key)?.name ?? g.name, data: s, color: SERIES_COLORS[ci % 8] });
            ci++;
            if (g.ymin != null) ymin = ymin == null ? g.ymin : Math.min(ymin, g.ymin);
            if (g.ymax != null) ymax = ymax == null ? g.ymax : Math.max(ymax, g.ymax);
        }
        if (ser.length) panels.push({ series: ser, ymin, ymax });
    }
    return panels;
}

function drawMiniTable(ctx: CanvasRenderingContext2D, m: MdlModel, sc: SeriesCache, def: GraphDef, x0: number, y0: number, W: number, H: number) {
    const vars = def.groups.flat().filter(g => sc.has(g.key));
    if (!vars.length) return;
    const rowsN = Math.max(1, Math.floor((H - 14) / 12));
    const r = sc.results;
    const step = Math.max(1, Math.floor((r.nsave - 1) / Math.max(rowsN - 1, 1)));
    const cw = Math.min(90, (W - 40) / vars.length);
    ctx.font = `9px ${FONT}`; ctx.textAlign = 'right'; ctx.fillStyle = C.dim;
    ctx.fillText('Time', x0 + 34, y0 + 6);
    vars.forEach((g, i) => ctx.fillText(m.vars.get(g.key)?.name ?? g.name, x0 + 40 + cw * (i + 1) - 4, y0 + 6));
    let y = y0 + 18;
    for (let i = 0; i < r.nsave && y < y0 + H; i += step) {
        ctx.fillStyle = C.dim; ctx.fillText(fmt(r.times[i]), x0 + 34, y);
        ctx.fillStyle = C.text;
        vars.forEach((g, j) => ctx.fillText(fmt(sc.valueAt(g.key, i)), x0 + 40 + cw * (j + 1) - 4, y));
        y += 12;
    }
    ctx.textAlign = 'center';
}

/* ---------------- diagram ---------------- */
export interface DiagramDrawState {
    model: MdlModel;
    viewIdx: number;
    sc: SeriesCache | null;
    cursor: number;
    sel: string | null;
    hover: string | null;
    showSpark: boolean;
    showVals: boolean;
    emptyText: string;
    noSketchText: string;
    pendingText: string;
}

/** The dots of the background grid are never closer than this on the screen. */
const MIN_GRID_PITCH_PX = 8;
/** Per axis; a wide window at the closest pitch needs a few hundred at most. */
const MAX_GRID_TICKS = 400;

/**
 * World x and y of the background grid dots in view. The step is 50 or 100
 * world units, and is widened to a 1-2-5 step when that would put the dots
 * closer than a few pixels (a diagram zoomed far out): the number of dots then
 * follows the window, not the coordinates the file wrote. Each axis is
 * counted by index in `tickValues`, so a view whose bounds are a few ulps
 * apart returns at most one value instead of a loop that does not advance
 * (SD-31).
 */
export function gridDots(v: Viewport2D): { xs: number[]; ys: number[] } {
    let step = v.k > 0.7 ? 50 : 100;
    if (!(step * v.k >= MIN_GRID_PITCH_PX)) step = niceStep(MIN_GRID_PITCH_PX / v.k);
    const p0 = toWorld(v, 0, 0), p1 = toWorld(v, v.w, v.h);
    return {
        xs: tickValues(Math.min(p0[0], p1[0]), Math.max(p0[0], p1[0]), step, MAX_GRID_TICKS),
        ys: tickValues(Math.min(p0[1], p1[1]), Math.max(p0[1], p1[1]), step, MAX_GRID_TICKS),
    };
}

export function drawDiagram(ctx: CanvasRenderingContext2D, v: Viewport2D, st: DiagramDrawState | null) {
    const dpr = v.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.canvas;
    ctx.fillRect(0, 0, v.w, v.h);
    if (!st) return;
    const m = st.model;
    const view = m.views[st.viewIdx];
    if (!view) {
        ctx.fillStyle = C.dim; ctx.font = `14px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(st.noSketchText, v.w / 2, v.h / 2);
        return;
    }
    ctx.fillStyle = C.grid;
    const { xs, ys } = gridDots(v);
    for (const x of xs)
        for (const y of ys) ctx.fillRect(x * v.k + v.ox - 1, y * v.k + v.oy - 1, 2, 2);

    ctx.setTransform(dpr * v.k, 0, 0, dpr * v.k, dpr * v.ox, dpr * v.oy);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const px = 1 / v.k;
    const sc = st.sc, row = st.cursor;
    const selKey = st.sel, hovKey = st.hover;
    const selVar = selKey ? m.vars.get(selKey) : undefined;
    const depSet = selVar ? selVar.deps : null;
    const nodeOf = (id: number): NodeObj | undefined => { const o = view.byId.get(id); return o && o.type !== 'arrow' ? o : undefined; };

    /* flow pipes */
    for (const o of view.objs) {
        if (o.type !== 'valve') continue;
        const draw = (a: typeof o.srcArrow, head: boolean) => {
            if (!a) return;
            const tgt = nodeOf(a.to);
            if (!tgt) return;
            let pts: Pt[] = [[o.x, o.y], ...a.pts, [tgt.x, tgt.y]];
            pts = clipEnd(pts, tgt);
            const hl = !!o.label && o.label.key === selKey;
            polyPath(ctx, pts); ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
            ctx.lineWidth = 9; ctx.strokeStyle = hl ? C.sel : C.pipe; ctx.stroke();
            ctx.lineWidth = 5.5; ctx.strokeStyle = C.canvas; ctx.stroke();
            if (head) arrowHead(ctx, pts, 15, 9, hl ? C.sel : C.pipe);
            ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        };
        draw(o.srcArrow, false); draw(o.dstArrow, true);
    }
    /* info arrows */
    for (const a of view.objs) {
        if (a.type !== 'arrow') continue;
        const fr = nodeOf(a.from), to = nodeOf(a.to);
        if (!fr || !to || fr.type === 'valve' || fr.type === 'cloud' || to.type === 'cloud') continue;
        let pts: Poly;
        const A: Pt = [fr.x, fr.y], B: Pt = [to.x, to.y];
        if (a.pts.length === 1 && a.shape !== 0) pts = arcPoints(A, a.pts[0], B, 40);
        else if (a.pts.length > 1) pts = [A, ...a.pts, B];
        else pts = [A, B];
        const center = pts.center;
        let pp: Pt[] = clipStart(pts.slice(), fr);
        pp = clipEnd(pp, to);
        if (pp.length < 2) continue;
        const toKey = to.type === 'valve' ? (to.label && to.label.key) : (to.type === 'var' ? to.key : null);
        const frKey = fr.type === 'var' ? fr.key : null;
        const isSel = !!selKey && (toKey === selKey || frKey === selKey);
        const isDim = !!selKey && !isSel;
        let col = vColor(a.color, C.arrow);
        if (a.pol === 45 && a.color === '-1--1--1') col = C.neg;
        if (a.pol === 43 && a.color === '-1--1--1') col = C.pos;
        if (isSel) col = toKey === selKey ? C.sel : C.dep;
        ctx.globalAlpha = isDim ? 0.28 : 1;
        polyPath(ctx, pp); ctx.lineWidth = isSel ? 2.2 : 1.4; ctx.strokeStyle = col; ctx.stroke();
        arrowHead(ctx, pp, 9, 4, col);
        if (a.pol && a.pol > 32) {
            const ch = String.fromCharCode(a.pol);
            const n = pp.length;
            const [x1, y1] = pp[n - 1], [x0, y0] = pp[Math.max(0, n - 4)];
            let dx = x1 - x0, dy = y1 - y0;
            const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
            let nx = -dy, ny = dx;
            if (center) { const cx = center[0] - x1, cy = center[1] - y1; if (cx * nx + cy * ny > 0) { nx = -nx; ny = -ny; } }
            const lx = x1 - dx * 14 + nx * 11, ly = y1 - dy * 14 + ny * 11;
            ctx.font = `bold 14px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillStyle = a.pol === 45 ? C.neg : a.pol === 43 ? C.pos : col;
            ctx.fillText(ch === '-' ? '−' : ch, lx, ly);
        }
        ctx.globalAlpha = 1;
    }
    /* clouds, valves */
    for (const o of view.objs) {
        if (o.type === 'cloud') {
            const r = Math.max(o.w, o.h) * 0.62;
            const bumps: [number, number, number][] = [[0, -0.35, 0.75], [-0.62, 0.05, 0.62], [0.62, 0.05, 0.62], [-0.28, 0.42, 0.6], [0.3, 0.42, 0.6]];
            ctx.strokeStyle = C.cloud; ctx.lineWidth = 1.4;
            for (const b of bumps) { ctx.beginPath(); ctx.arc(o.x + b[0] * r, o.y + b[1] * r, b[2] * r, 0, 7); ctx.stroke(); }
            ctx.fillStyle = C.canvas;
            for (const b of bumps) { ctx.beginPath(); ctx.arc(o.x + b[0] * r, o.y + b[1] * r, b[2] * r - 0.2, 0, 7); ctx.fill(); }
        } else if (o.type === 'valve') {
            const hl = !!o.label && o.label.key === selKey, hv = !!o.label && o.label.key === hovKey;
            ctx.fillStyle = hl ? C.sel : hv ? C.hover : C.valve;
            ctx.beginPath();
            ctx.moveTo(o.x - 8, o.y - 8); ctx.lineTo(o.x - 8, o.y + 8); ctx.lineTo(o.x + 8, o.y - 8); ctx.lineTo(o.x + 8, o.y + 8);
            ctx.closePath(); ctx.fill();
        }
    }
    /* variables */
    ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    for (const o of view.objs) {
        if (o.type !== 'var' || o.hid) continue;
        const mv = m.vars.get(o.key);
        const isSel = o.key === selKey, isHov = o.key === hovKey, isDep = !!depSet && depSet.has(o.key);
        const shadow = o.bits === 2 || (!mv && o.shape !== 3);
        const ser = sc && sc.has(o.key) ? sc.series(o.key) : null;
        const shape = o.shape;
        let textCol = C.text;
        if (shadow) textCol = C.shadow; else if (mv && mv.role === 'const') textCol = C.const; else if (mv && mv.err) textCol = C.neg;
        if (isSel) textCol = C.sel; else if (isHov) textCol = C.hover; else if (isDep) textCol = C.dep;
        if (shape === 3) {
            ctx.fillStyle = C.stockFill;
            ctx.strokeStyle = isSel ? C.sel : isHov ? C.hover : isDep ? C.dep : C.stock;
            ctx.lineWidth = isSel || isHov ? 2.4 : 1.6;
            ctx.beginPath(); ctx.rect(o.x - o.w, o.y - o.h, o.w * 2, o.h * 2); ctx.fill(); ctx.stroke();
        }
        const spark = st.showSpark && ser && ser.length > 1 && !(mv && mv.role === 'const');
        let ty = o.y;
        if (spark && ser) {
            let sx0: number, sy0: number, sx1: number, sy1: number;
            if (shape === 3) { sx0 = o.x - o.w + 4; sx1 = o.x + o.w - 4; sy0 = o.y + 2; sy1 = o.y + o.h - 3; ty = o.y - o.h * 0.45; }
            else { sx0 = o.x - Math.max(o.w, 22); sx1 = o.x + Math.max(o.w, 22); sy0 = o.y + o.h + 3; sy1 = sy0 + 12; }
            let lo = Infinity, hi = -Infinity;
            for (const y of ser) if (Number.isFinite(y)) { if (y < lo) lo = y; if (y > hi) hi = y; }
            if (Number.isFinite(lo)) {
                if (hi === lo) { hi = lo + 1; lo = lo - 1; }
                if (lo > 0 && lo < hi * 0.3) lo = 0;
                if (hi < 0 && hi > lo * 0.3) hi = 0;
                const n = ser.length;
                const X = (i: number) => sx0 + (sx1 - sx0) * i / (n - 1), Y = (y: number) => sy1 - (sy1 - sy0) * (y - lo) / (hi - lo);
                if (lo < 0 && hi > 0) { ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = px; ctx.beginPath(); ctx.moveTo(sx0, Y(0)); ctx.lineTo(sx1, Y(0)); ctx.stroke(); }
                ctx.strokeStyle = isSel ? C.sel : C.spark; ctx.lineWidth = 1.3; ctx.beginPath();
                let pen = false;
                const stepN = Math.max(1, Math.floor(n / 120));
                for (let i = 0; i < n; i += stepN) { const y = ser[i]; if (!Number.isFinite(y)) { pen = false; continue; } if (!pen) { ctx.moveTo(X(i), Y(y)); pen = true; } else ctx.lineTo(X(i), Y(y)); }
                const yl = ser[n - 1];
                if (Number.isFinite(yl) && (n - 1) % stepN) ctx.lineTo(X(n - 1), Y(yl));
                ctx.stroke();
                const cy = ser[Math.min(row, n - 1)];
                if (Number.isFinite(cy)) { ctx.fillStyle = C.sel; ctx.beginPath(); ctx.arc(X(Math.min(row, n - 1)), Y(cy), 2.2, 0, 7); ctx.fill(); }
                if (st.showVals && v.k > 0.75) { ctx.font = `9px ${FONT}`; ctx.textAlign = 'right'; ctx.fillStyle = C.sel; ctx.fillText(fmt(cy), sx1, shape === 3 ? sy0 + 3 : sy1 + 7); ctx.textAlign = 'center'; }
            }
        } else if (st.showVals && sc && sc.has(o.key) && v.k > 0.75 && !st.showSpark && !(mv && mv.role === 'const')) {
            ctx.font = `9px ${FONT}`; ctx.fillStyle = C.sel; ctx.fillText(fmt(sc.valueAt(o.key, row)), o.x, o.y + o.h + 8);
        }
        const bold = shape === 3;
        const fs = shape === 40 ? 11.5 : 12.5;
        ctx.font = `${bold ? '600 ' : ''}${shadow ? 'italic ' : ''}${fs}px ${FONT}`;
        ctx.fillStyle = textCol;
        const label = shadow && o.bits === 2 ? '<' + o.name + '>' : o.name;
        const lines = wrapText(ctx, label, Math.max(o.w * 2 - 4, 30));
        const lh = fs * 1.15;
        let y = ty - (lines.length - 1) * lh / 2;
        for (const L of lines) { ctx.fillText(L, o.x, y); y += lh; }
        if (mv && mv.role === 'const' && mv.range && v.k > 0.6 && !shadow) {
            const tw = Math.max(...lines.map(L => ctx.measureText(L).width));
            ctx.fillStyle = C.const; ctx.globalAlpha = .75; ctx.font = '10px sans-serif'; ctx.fillText('⇕', o.x + tw / 2 + 7, ty); ctx.globalAlpha = 1;
        }
    }
    /* comments, loop marks, graph objects */
    for (const o of view.objs) {
        if (o.type === 'comment') {
            const t = o.text;
            const isLoop = (t === '+' || t === '-' || t === 'R' || t === 'B') && o.w <= 30;
            if (isLoop) {
                const r = Math.min(o.w, o.h) * 0.75;
                ctx.strokeStyle = C.dim; ctx.lineWidth = 1.3;
                const cw = o.shape === 5;
                const a0 = cw ? -Math.PI * 0.35 : Math.PI * 1.35, a1 = cw ? Math.PI * 1.2 : -Math.PI * 0.2;
                ctx.beginPath(); ctx.arc(o.x, o.y, r, a0, a1, !cw); ctx.stroke();
                const ex = o.x + r * Math.cos(a1), ey = o.y + r * Math.sin(a1);
                const tx = cw ? -Math.sin(a1) : Math.sin(a1), tyy = cw ? Math.cos(a1) : -Math.cos(a1);
                ctx.fillStyle = C.dim; ctx.beginPath();
                ctx.moveTo(ex + tx * 5, ey + tyy * 5); ctx.lineTo(ex - tyy * 3.5 - tx * 3, ey + tx * 3.5 - tyy * 3); ctx.lineTo(ex + tyy * 3.5 - tx * 3, ey - tx * 3.5 - tyy * 3);
                ctx.closePath(); ctx.fill();
                ctx.font = `bold 15px ${FONT}`; ctx.fillStyle = t === '-' || t === 'B' ? C.neg : C.pos; ctx.textAlign = 'center';
                ctx.fillText(t === '-' ? '−' : t, o.x, o.y + 0.5);
            } else {
                ctx.font = `12px ${FONT}`; ctx.fillStyle = C.dim; ctx.textAlign = 'center';
                const lines = wrapText(ctx, t, Math.max(o.w * 2, 40));
                let y = o.y - (lines.length - 1) * 7;
                for (const L of lines) { ctx.fillText(L, o.x, y); y += 14; }
            }
        } else if (o.type === 'graph') {
            const x0 = o.x - o.w, y0 = o.y - o.h, W = o.w * 2, H = o.h * 2;
            ctx.fillStyle = C.graphBox; ctx.strokeStyle = '#2b333f'; ctx.lineWidth = 1;
            ctx.beginPath();
            if (typeof ctx.roundRect === 'function') ctx.roundRect(x0, y0, W, H, 6); else ctx.rect(x0, y0, W, H);
            ctx.fill(); ctx.stroke();
            ctx.font = `600 11px ${FONT}`; ctx.fillStyle = C.dim; ctx.textAlign = 'left'; ctx.fillText(o.def.title, x0 + 8, y0 + 10); ctx.textAlign = 'center';
            if (sc && o.def.kind === 'graph') {
                const panels = graphPanels(m, sc, o.def);
                if (panels.length) drawPanels(ctx, x0 + 6, y0 + 20, W - 12, H - 26, panels, sc.times, { mini: true, cursor: row });
            } else if (sc && o.def.kind === 'table') {
                drawMiniTable(ctx, m, sc, o.def, x0 + 6, y0 + 22, W - 12, H - 28);
            } else {
                ctx.font = '10px sans-serif'; ctx.fillStyle = C.dim; ctx.fillText(st.pendingText, o.x, o.y);
            }
        }
    }
}

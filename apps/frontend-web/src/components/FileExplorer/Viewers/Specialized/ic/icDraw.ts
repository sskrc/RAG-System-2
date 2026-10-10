import type { Viewport2D } from '../../Common/useCanvasViewport';
import { toWorld } from '../../Common/useCanvasViewport';
import { tickValues } from '../../Common/ticks';
import type { FlatShape, GdsLayerInfo } from './gdsParser';
import type { SymbolLibrary, XschemDoc } from './xschemParser';
import { baseName, symKind, symShapes, xcol } from './xschemParser';

export const IC_BG = '#0b0e13';

function niceStep(x: number) {
    const p = Math.pow(10, Math.floor(Math.log10(Math.max(x, 1e-12))));
    const r = x / p;
    return (r < 2 ? 2 : r < 5 ? 5 : 10) * p;
}

export interface LayoutDrawState {
    layers: Map<string, GdsLayerInfo>;
    buckets: Map<string, FlatShape[]>;
}

/** GDS layout renderer (world = DB units, y up). */
export function drawLayout(ctx: CanvasRenderingContext2D, v: Viewport2D, st: LayoutDrawState | null) {
    const dpr = v.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = IC_BG;
    ctx.fillRect(0, 0, v.w, v.h);
    if (!st) return;

    const p0 = toWorld(v, 0, 0), p1 = toWorld(v, v.w, v.h);
    const wx0 = Math.min(p0[0], p1[0]), wx1 = Math.max(p0[0], p1[0]);
    const wy0 = Math.min(p0[1], p1[1]), wy1 = Math.max(p0[1], p1[1]);

    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.04)';
    ctx.lineWidth = 1;
    const step = niceStep(120 / v.k);
    ctx.beginPath();
    // Counted by index and capped (SD-31): a view a few ulps wide, far from the
    // origin, has a step smaller than the spacing of the floats there, and
    // `x += step` would not advance.
    for (const x of tickValues(wx0, wx1, step)) { const sx = Math.round(x * v.k + v.ox) + .5; ctx.moveTo(sx, 0); ctx.lineTo(sx, v.h); }
    for (const y of tickValues(wy0, wy1, step)) { const sy = Math.round(v.oy - y * v.k) + .5; ctx.moveTo(0, sy); ctx.lineTo(v.w, sy); }
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.setTransform(dpr * v.k, 0, 0, -dpr * v.k, dpr * v.ox, dpr * v.oy);
    ctx.lineJoin = 'round';
    const texts: Array<[FlatShape & { type: 'text' }, GdsLayerInfo]> = [];
    const mg = 4 / v.k;
    const cx0 = wx0 - mg, cx1 = wx1 + mg, cy0 = wy0 - mg, cy1 = wy1 + mg;
    const hair = 1.1 / v.k, lod = 0.6 / v.k;
    const edge = 4 / v.k;
    for (const [key, L] of st.layers) {
        if (!L.on) continue;
        const bucket = st.buckets.get(key);
        if (!bucket) continue;
        ctx.fillStyle = L.color + '55';
        ctx.strokeStyle = L.color;
        ctx.lineWidth = hair;
        ctx.lineCap = 'butt';
        for (const s of bucket) {
            if (s.x1 < cx0 || s.x0 > cx1 || s.y1 < cy0 || s.y0 > cy1) continue;
            if (s.type === 'poly') {
                const pts = s.pts;
                if (pts.length < 6) continue;
                if (s.x1 - s.x0 < lod && s.y1 - s.y0 < lod) continue;
                ctx.beginPath();
                ctx.moveTo(pts[0], pts[1]);
                for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
                ctx.closePath();
                ctx.fill();
                if (s.x1 - s.x0 > edge || s.y1 - s.y0 > edge) ctx.stroke();
            } else if (s.type === 'path') {
                const pts = s.pts;
                if (pts.length < 4) continue;
                ctx.beginPath();
                ctx.moveTo(pts[0], pts[1]);
                for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
                ctx.lineWidth = Math.max(s.width, 0.5 / v.k);
                ctx.lineCap = s.pathtype === 1 ? 'round' : (s.pathtype === 2 ? 'square' : 'butt');
                ctx.strokeStyle = L.color + '66';
                ctx.stroke();
                if (s.width > edge) { ctx.lineWidth = hair; ctx.lineCap = 'butt'; ctx.strokeStyle = L.color; ctx.stroke(); }
                ctx.lineWidth = hair; ctx.lineCap = 'butt'; ctx.strokeStyle = L.color;
            } else {
                texts.push([s, L]);
            }
        }
    }
    ctx.restore();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '600 12px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const [s, L] of texts) {
        const sx = s.x * v.k + v.ox, sy = v.oy - s.y * v.k;
        if (sx < -80 || sx > v.w + 80 || sy < -20 || sy > v.h + 20) continue;
        ctx.fillStyle = L.color;
        ctx.beginPath(); ctx.arc(sx, sy, 2.5, 0, 7); ctx.fill();
        const w = ctx.measureText(s.text).width;
        ctx.fillStyle = 'rgba(11,14,19,.8)';
        ctx.fillRect(sx + 5, sy - 8, w + 7, 16);
        ctx.fillStyle = L.color;
        ctx.fillText(s.text, sx + 8, sy + 1);
    }
}

export interface SchDrawState {
    doc: XschemDoc;
    lib: SymbolLibrary;
    showLabels: boolean;
}

/** xschem schematic renderer (world = xschem units, y down). */
export function drawSch(ctx: CanvasRenderingContext2D, v: Viewport2D, st: SchDrawState | null) {
    const dpr = v.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = IC_BG;
    ctx.fillRect(0, 0, v.w, v.h);
    if (!st) return;
    const d = st.doc;
    const X = (x: number) => x * v.k + v.ox;
    const Y = (y: number) => y * v.k + v.oy;
    const placed: number[][] = [];
    const hits = (r: number[]) => placed.some(q => !(r[0] > q[2] || r[2] < q[0] || r[1] > q[3] || r[3] < q[1]));

    // Symbol-level primitives that live directly in the file (used by .sym files)
    const drawPrim = (lay: number, kind: 'l' | 'r' | 'p' | 'a', a: number[]) => {
        const col = xcol(lay);
        ctx.strokeStyle = col; ctx.fillStyle = col;
        ctx.lineWidth = Math.max(1.2, 1.7 * Math.min(v.k, 1.4));
        if (kind === 'l') { ctx.beginPath(); ctx.moveTo(X(a[0]), Y(a[1])); ctx.lineTo(X(a[2]), Y(a[3])); ctx.stroke(); }
        else if (kind === 'r') {
            const x = X(Math.min(a[0], a[2])), y = Y(Math.min(a[1], a[3])), w = Math.abs(a[2] - a[0]) * v.k, h = Math.abs(a[3] - a[1]) * v.k;
            if (lay === 5) { ctx.fillStyle = xcol(5); ctx.globalAlpha = .9; ctx.fillRect(x - (w < 3 ? (3 - w) / 2 : 0), y - (h < 3 ? (3 - h) / 2 : 0), Math.max(w, 3), Math.max(h, 3)); ctx.globalAlpha = 1; }
            else ctx.strokeRect(x, y, w, h);
        } else if (kind === 'p') {
            if (a.length < 4) return;
            ctx.beginPath(); ctx.moveTo(X(a[0]), Y(a[1]));
            for (let i = 2; i + 1 < a.length; i += 2) ctx.lineTo(X(a[i]), Y(a[i + 1]));
            ctx.stroke();
        } else {
            ctx.beginPath();
            ctx.arc(X(a[0]), Y(a[1]), Math.max(a[2] * v.k, 0.5), -(a[3] + a[4]) * Math.PI / 180, -a[3] * Math.PI / 180);
            ctx.stroke();
        }
    };
    for (const l of d.lines) drawPrim(l.lay, 'l', [l.x1, l.y1, l.x2, l.y2]);
    for (const b of d.rects) drawPrim(b.lay, 'r', [b.x1, b.y1, b.x2, b.y2]);
    for (const g of d.polys) drawPrim(g.lay, 'p', g.pts);
    for (const a of d.arcs) drawPrim(a.lay, 'a', [a.x, a.y, a.r, a.a, a.b]);

    ctx.lineWidth = Math.max(1.4, 2 * Math.min(v.k, 1.4));
    ctx.lineCap = 'round';
    ctx.strokeStyle = xcol(3);
    ctx.beginPath();
    for (const w of d.wires) { ctx.moveTo(X(w.x1), Y(w.y1)); ctx.lineTo(X(w.x2), Y(w.y2)); }
    ctx.stroke();

    const cnt = new Map<string, number>();
    for (const w of d.wires) {
        for (const p of [[w.x1, w.y1], [w.x2, w.y2]]) { const k = p[0] + ',' + p[1]; cnt.set(k, (cnt.get(k) || 0) + 1); }
    }
    ctx.fillStyle = xcol(3);
    for (const [k, n] of cnt) {
        if (n > 2) {
            const a = k.split(',').map(Number);
            ctx.beginPath(); ctx.arc(X(a[0]), Y(a[1]), Math.max(2.2, 2.6 * Math.min(v.k, 1.2)), 0, 7); ctx.fill();
        }
    }

    for (const c of d.comps) {
        const r = symShapes(c, st.lib);
        for (const s of r.shapes) {
            const col = xcol(s.lay);
            ctx.strokeStyle = col; ctx.fillStyle = col;
            ctx.lineWidth = Math.max(1.2, 1.7 * Math.min(v.k, 1.4));
            if (s.t === 'l') { ctx.beginPath(); ctx.moveTo(X(s.p[0]), Y(s.p[1])); ctx.lineTo(X(s.q[0]), Y(s.q[1])); ctx.stroke(); }
            else if (s.t === 'r') {
                const x = X(s.x), y = Y(s.y), w = s.w * v.k, h = s.h * v.k;
                if (s.pin) {
                    ctx.fillStyle = xcol(5); ctx.globalAlpha = .9;
                    ctx.fillRect(x - (w < 3 ? (3 - w) / 2 : 0), y - (h < 3 ? (3 - h) / 2 : 0), Math.max(w, 3), Math.max(h, 3));
                    ctx.globalAlpha = 1;
                } else ctx.strokeRect(x, y, w, h);
            } else if (s.t === 'p') {
                if (s.pts.length < 4) continue;
                ctx.beginPath(); ctx.moveTo(X(s.pts[0]), Y(s.pts[1]));
                for (let i = 2; i + 1 < s.pts.length; i += 2) ctx.lineTo(X(s.pts[i]), Y(s.pts[i + 1]));
                ctx.stroke();
            } else if (s.t === 'a') {
                ctx.beginPath();
                ctx.arc(X(s.x), Y(s.y), Math.max(s.r * v.k, 0.5), -(s.a0 + s.a1) * Math.PI / 180, -s.a0 * Math.PI / 180);
                ctx.stroke();
            } else if (s.t === 't' && v.k > 0.25) {
                ctx.font = Math.max(9, s.hs * 30 * v.k) + 'px ui-monospace, Consolas, monospace';
                ctx.textBaseline = 'top'; ctx.textAlign = 'left';
                ctx.fillText(s.txt, X(s.x), Y(s.y));
            }
        }
        if (v.k > 0.28) {
            const kind = symKind(c), nm = c.p.name || '', lab = c.p.lab || '';
            ctx.font = Math.max(9, 11 * Math.min(v.k, 1.35)) + 'px ui-monospace, Consolas, monospace';
            ctx.textBaseline = 'middle';
            if (kind === 'ipin' || kind === 'opin' || kind === 'iopin') {
                ctx.fillStyle = xcol(5);
                if (kind === 'ipin') { ctx.textAlign = 'right'; ctx.fillText(lab || nm, X(c.x) - 38 * Math.min(v.k, 1.6), Y(c.y)); }
                else if (kind === 'opin') { ctx.textAlign = 'left'; ctx.fillText(lab || nm, X(c.x) + 38 * Math.min(v.k, 1.6), Y(c.y)); }
                else { ctx.textAlign = 'center'; ctx.fillText(lab || nm, X(c.x), Y(c.y) - 20 * Math.min(v.k, 1.6)); }
                ctx.textAlign = 'left';
            } else if (!r.exact) {
                ctx.fillStyle = xcol(6); ctx.textAlign = 'left';
                const info = [nm];
                if (c.p.w) info.push('W=' + c.p.w);
                if (c.p.l) info.push('L=' + c.p.l);
                if (c.p.model) info.push(c.p.model);
                const txt = info.filter(Boolean).join('  '), tx = X(c.x + 48), ty = Y(c.y - 46);
                placed.push([tx - 2, ty - 9, tx + ctx.measureText(txt).width + 2, ty + 9]);
                ctx.fillText(txt, tx, ty);
            }
        }
    }
    ctx.fillStyle = xcol(2); ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    for (const t of d.texts) {
        ctx.font = Math.max(9, t.hs * 45 * v.k) + 'px system-ui, sans-serif';
        ctx.fillText(t.txt, X(t.x), Y(t.y));
    }

    if (st.showLabels && v.k > 0.3) {
        const best = new Map<string, { len: number; x: number; y: number }>();
        for (const w of d.wires) {
            if (!w.lab) continue;
            const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1), cur = best.get(w.lab);
            if (!cur || len > cur.len) best.set(w.lab, { len, x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2 });
        }
        ctx.font = '11px ui-monospace, Consolas, monospace';
        ctx.textBaseline = 'middle';
        for (const [lab, o] of best) {
            const x = X(o.x), w = ctx.measureText(lab).width;
            let y = Y(o.y);
            let r: number[] | null = null;
            for (const dy of [0, 18, -18, 36]) {
                r = [x + 5, y + dy - 8, x + 13 + w, y + dy + 8];
                if (!hits(r)) { y += dy; break; }
                r = null;
            }
            if (!r) continue;
            placed.push(r);
            ctx.fillStyle = 'rgba(11,14,19,.82)';
            ctx.fillRect(x + 5, y - 8, w + 8, 16);
            ctx.fillStyle = xcol(11);
            ctx.fillText(lab, x + 9, y + 1);
        }
    }
}

export const symDisplayName = (sym: string) => baseName(sym).replace(/\.sym$/, '');

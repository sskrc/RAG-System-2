// Canvas renderers for the KiCad previews: board, schematic and a single
// library item (symbol or footprint). World units are millimetres with y down,
// matching the file format, so `useCanvasViewport` runs with `yUp: false`.

import type { Viewport2D } from '../../Common/useCanvasViewport';
import { arc3, bbOk, type BB } from './kicadSexpr';
import { colOf, isCu, type Pad, type PcbDoc } from './kicadPcb';
import { PINDIR, symBB, symFind, type KiSymbol, type SymbolIndex } from './kicadSym';
import { compBB, XANG, XMIR, XP, type SchComp, type SchDoc, type SchLabel } from './kicadSch';
import { drawText, textPoints, textWidth } from './kicadText';

export const KICAD_BG = '#0b0e12';

const hex2rgba = (h: string, a: number): string => {
    const n = parseInt(h.slice(1), 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
};

/** Apply the viewport to the context; returns one screen pixel in world units. */
function applyView(ctx: CanvasRenderingContext2D, v: Viewport2D): number {
    ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    ctx.fillStyle = KICAD_BG;
    ctx.fillRect(0, 0, v.w, v.h);
    ctx.setTransform(v.dpr * v.k, 0, 0, v.dpr * v.k, v.dpr * v.ox, v.dpr * v.oy);
    return 1 / v.k;
}

/* ------------------------------------------------------------------------ board */

export interface PcbOptions {
    tracks: boolean;
    pads: boolean;
    zones: boolean;
    text: boolean;
    holes: boolean;
}

export const defaultPcbOptions = (): PcbOptions => ({ tracks: true, pads: true, zones: true, text: true, holes: true });

export interface PcbDrawState {
    pcb: PcbDoc;
    vis: Map<string, boolean>;
    /** Net code to highlight, 0 for none. */
    net: number;
    sel: BB | null;
    opt: PcbOptions;
}

function padPath(ctx: CanvasRenderingContext2D, p: Pad, grow = 0): void {
    const w = Math.max(p.w + grow * 2, 0.001);
    const h = Math.max(p.h + grow * 2, 0.001);
    ctx.save();
    // The drill offset is expressed in the pad's own rotated frame.
    const a = p.rot * Math.PI / 180;
    const ox = p.off ? p.off[0] * Math.cos(a) + p.off[1] * Math.sin(a) : 0;
    const oy = p.off ? -p.off[0] * Math.sin(a) + p.off[1] * Math.cos(a) : 0;
    ctx.translate(p.x + ox, p.y + oy);
    if (p.rot) ctx.rotate(-a);
    ctx.beginPath();
    const sh = p.shape;
    if (sh === 'circle') {
        ctx.arc(0, 0, Math.max(w, h) / 2, 0, Math.PI * 2);
    } else if (sh === 'oval' || sh === 'roundrect' || sh === 'custom') {
        const r = sh === 'oval' ? Math.min(w, h) / 2 : Math.min(w, h) * (p.rr || 0.25);
        ctx.moveTo(-w / 2 + r, -h / 2);
        ctx.arcTo(w / 2, -h / 2, w / 2, h / 2, r);
        ctx.arcTo(w / 2, h / 2, -w / 2, h / 2, r);
        ctx.arcTo(-w / 2, h / 2, -w / 2, -h / 2, r);
        ctx.arcTo(-w / 2, -h / 2, w / 2, -h / 2, r);
        ctx.closePath();
    } else {
        ctx.rect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
}

function holePath(ctx: CanvasRenderingContext2D, h: { x: number; y: number; w: number; h: number; oval: boolean; rot: number }): void {
    ctx.save();
    ctx.translate(h.x, h.y);
    if (h.rot) ctx.rotate(-h.rot * Math.PI / 180);
    ctx.beginPath();
    if (h.oval && h.w !== h.h) {
        const w = h.w, hh = h.h, r = Math.min(w, hh) / 2;
        ctx.moveTo(-w / 2 + r, -hh / 2);
        ctx.arcTo(w / 2, -hh / 2, w / 2, hh / 2, r);
        ctx.arcTo(w / 2, hh / 2, -w / 2, hh / 2, r);
        ctx.arcTo(-w / 2, hh / 2, -w / 2, -hh / 2, r);
        ctx.arcTo(-w / 2, -hh / 2, w / 2, -hh / 2, r);
        ctx.closePath();
    } else {
        ctx.arc(0, 0, h.w / 2, 0, Math.PI * 2);
    }
    ctx.restore();
}

function polyPath(ctx: CanvasRenderingContext2D, pts: number[]): void {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath();
}

export function drawPcb(ctx: CanvasRenderingContext2D, v: Viewport2D, st: PcbDrawState | null): void {
    const px = applyView(ctx, v);
    if (!st) return;
    const P = st.pcb;
    const vok = (n: string) => st.vis.get(n) !== false;
    const o = st.opt;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const name of P.order) {
        if (!vok(name)) continue;
        const L = P.byLayer.get(name);
        if (!L || !L.n) continue;
        const col = colOf(P, name);

        if (o.zones && L.zones.length) {
            ctx.fillStyle = hex2rgba(col, 0.42);
            ctx.strokeStyle = hex2rgba(col, 0.75);
            ctx.lineWidth = px;
            for (const z of L.zones) {
                for (const f of z.fills) {
                    if (f.layer && f.layer !== name) continue;
                    polyPath(ctx, f.pts);
                    ctx.fill();
                }
                if ((z.keepout || !z.fills.length) && z.outline.length >= 6) {
                    polyPath(ctx, z.outline);
                    ctx.setLineDash([3 * px, 3 * px]);
                    ctx.stroke();
                    ctx.setLineDash([]);
                }
            }
        }

        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        // Lines are batched by width so a dense board is a handful of paths, not thousands.
        if (o.tracks) {
            for (const [w, arr] of L.lines) {
                ctx.lineWidth = Math.max(w, px * 0.7);
                ctx.beginPath();
                for (let i = 0; i < arr.length; i += 4) {
                    ctx.moveTo(arr[i], arr[i + 1]);
                    ctx.lineTo(arr[i + 2], arr[i + 3]);
                }
                ctx.stroke();
            }
        }
        for (const a of L.arcs) {
            ctx.lineWidth = Math.max(a.w, px * 0.7);
            ctx.beginPath();
            ctx.arc(a.cx, a.cy, a.r, a.a0, a.a0 + a.sweep, a.sweep < 0);
            if (a.fill) ctx.fill(); else ctx.stroke();
        }
        for (const c of L.circs) {
            ctx.beginPath();
            ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
            if (c.fill) ctx.fill();
            else { ctx.lineWidth = Math.max(c.w, px * 0.7); ctx.stroke(); }
        }
        for (const p of L.polys) {
            polyPath(ctx, p.pts);
            if (p.fill) ctx.fill();
            else { ctx.lineWidth = Math.max(p.w, px * 0.7); ctx.stroke(); }
        }
        if (o.pads) for (const p of L.pads) { padPath(ctx, p); ctx.fill(); }
        for (const vv of L.vias) { ctx.beginPath(); ctx.arc(vv.x, vv.y, vv.size / 2, 0, Math.PI * 2); ctx.fill(); }
        if (o.text) {
            for (const t of L.texts) {
                if (t.h * v.k < 3.5) continue;   // unreadable at this zoom
                drawText(ctx, t.t, t.x, t.y, t.h, t.w, t);
            }
        }
    }

    // Holes are punched in the board colour.
    if (o.pads && o.holes) {
        ctx.fillStyle = KICAD_BG;
        for (const h of P.holes) { holePath(ctx, h); ctx.fill(); }
        for (const vv of P.vias) {
            if (vv.layers.length && !vv.layers.some(vok)) continue;
            ctx.beginPath();
            ctx.arc(vv.x, vv.y, vv.drill / 2, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    if (st.net) {
        ctx.strokeStyle = '#ffffff';
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = 0.9;
        for (const t of P.tracks) {
            if (t.net !== st.net || !vok(t.layer)) continue;
            ctx.lineWidth = Math.max(t.w, px * 1.2);
            ctx.beginPath();
            ctx.moveTo(t.x1, t.y1);
            ctx.lineTo(t.x2, t.y2);
            ctx.stroke();
        }
        for (const p of P.pads) { if (p.net === st.net) { padPath(ctx, p, px * 0.6); ctx.fill(); } }
        for (const vv of P.vias) {
            if (vv.net !== st.net) continue;
            ctx.beginPath();
            ctx.arc(vv.x, vv.y, vv.size / 2, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.lineWidth = px * 1.5;
        for (const z of P.zones) {
            if (z.net !== st.net) continue;
            for (const f of z.fills) { polyPath(ctx, f.pts); ctx.stroke(); }
        }
        ctx.globalAlpha = 1;
    }

    if (st.sel && bbOk(st.sel)) {
        const b = st.sel;
        ctx.strokeStyle = '#4fc3f7';
        ctx.lineWidth = px * 1.6;
        ctx.setLineDash([5 * px, 4 * px]);
        ctx.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        ctx.setLineDash([]);
    }
}

/** Layer rows for the side panel, in painting order with the copper flagged. */
export function layerRows(P: PcbDoc): Array<{ name: string; color: string; count: number; cu: boolean }> {
    return P.order.map(name => ({
        name, color: colOf(P, name), count: P.byLayer.get(name)?.n ?? 0, cu: isCu(name),
    }));
}

/* -------------------------------------------------------------------- schematic */

const SC = {
    wire: '#3fbf7f', bus: '#5b8ff9', notes: '#7ea8ff', junc: '#3fbf7f', nc: '#7f9fff',
    body: '#d1615d', fillFg: 'rgba(209,97,93,0.30)', fillBg: 'rgba(255,232,150,0.13)',
    pin: '#d1615d', pinName: '#dfe6ee', pinNum: '#9fb4c8',
    lab: '#8fd6ff', glab: '#ff9f9f', hlab: '#ffcf8f', sheet: '#c78fff',
    ref: '#66d9e8', val: '#a8d98a', field: '#8b98a8', frame: '#4a5361', text: '#7ea8ff', miss: '#ef9a9a',
};
export const SCH_COLORS = SC;

const WIRE_W = 0.152, BUS_W = 0.34, BODY_W = 0.152;

const fillStyleFor = (fill: string): string | null => (fill === 'F' ? SC.fillFg : fill === 'f' ? SC.fillBg : null);

export interface SchOptions {
    frame: boolean;
    fields: boolean;
    allFields: boolean;
    hidden: boolean;
}

export const defaultSchOptions = (): SchOptions => ({ frame: true, fields: true, allFields: false, hidden: false });

/**
 * Symbol graphics drawn in one frame of a schematic, summed over its parts. A
 * polyline or polygon is as many graphics as it has points (SE-70).
 */
export const MAX_SCH_FRAME_WORK = 200_000;

const symWeights = new WeakMap<KiSymbol, { items: number; pins: number; w: number }>();

/**
 * What one part of `sym` costs a frame: the points of its poly items, one for
 * every other graphic and pin, and one for the part. A text, and the name and
 * number of a pin, add their length too (SE-70). Counted once per symbol;
 * the counts of items and pins are kept to notice a symbol that grew after.
 */
function symFrameWork(sym: KiSymbol): number {
    const hit = symWeights.get(sym);
    if (hit && hit.items === sym.items.length && hit.pins === sym.pins.length) return hit.w;
    let w = sym.pins.length + 1;
    for (const p of sym.pins) w += textPoints(p.name) + textPoints(p.num);
    for (const it of sym.items) w += it.k === 'poly' ? Math.max(it.pts.length >> 1, 1) : it.k === 'text' ? 1 + textPoints(it.t) : 1;
    symWeights.set(sym, { items: sym.items.length, pins: sym.pins.length, w });
    return w;
}

export interface SchDrawState {
    doc: SchDoc;
    index: SymbolIndex;
    opt: SchOptions;
    sel: BB | null;
}

function drawSymbolAt(
    ctx: CanvasRenderingContext2D,
    sym: KiSymbol,
    c: SchComp,
    px: number,
    k: number,
    showHidden: boolean
): void {
    const unit = c.unit || 1, conv = c.conv || 1;
    const inUnit = (it: { unit: number; conv: number }) => (!it.unit || it.unit === unit) && (!it.conv || it.conv === conv);
    const ang = XANG(c), mir = XMIR(c);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = SC.body;

    for (const it of sym.items) {
        if (!inUnit(it)) continue;
        const lw = Math.max(it.w || 0, BODY_W, px * 0.8);
        const fs = it.k === 'text' ? null : fillStyleFor(it.fill);
        if (it.k === 'poly') {
            const p: Array<[number, number]> = [];
            for (let i = 0; i < it.pts.length; i += 2) p.push(XP(c, it.pts[i], it.pts[i + 1]));
            if (!p.length) continue;
            ctx.beginPath();
            ctx.moveTo(p[0][0], p[0][1]);
            for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]);
            const closed = Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 1e-6;
            if (fs) { ctx.closePath(); ctx.fillStyle = fs; ctx.fill(); }
            else if (closed) ctx.closePath();
            ctx.lineWidth = lw;
            ctx.stroke();
        } else if (it.k === 'rect') {
            const q = ([[it.x1, it.y1], [it.x2, it.y1], [it.x2, it.y2], [it.x1, it.y2]] as Array<[number, number]>)
                .map(p => XP(c, p[0], p[1]));
            ctx.beginPath();
            ctx.moveTo(q[0][0], q[0][1]);
            for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]);
            ctx.closePath();
            if (fs) { ctx.fillStyle = fs; ctx.fill(); }
            ctx.lineWidth = lw;
            ctx.stroke();
        } else if (it.k === 'circle') {
            const p = XP(c, it.x, it.y);
            ctx.beginPath();
            ctx.arc(p[0], p[1], it.r, 0, Math.PI * 2);
            if (fs) { ctx.fillStyle = fs; ctx.fill(); }
            ctx.lineWidth = lw;
            ctx.stroke();
        } else if (it.k === 'arc') {
            const a = XP(c, it.sx, it.sy), m = XP(c, it.mx, it.my), e = XP(c, it.ex, it.ey);
            const A = arc3(a[0], a[1], m[0], m[1], e[0], e[1]);
            ctx.beginPath();
            if (A) ctx.arc(A.cx, A.cy, A.r, A.a0, A.a0 + A.sweep, A.sweep < 0);
            else { ctx.moveTo(a[0], a[1]); ctx.lineTo(e[0], e[1]); }
            if (fs) { ctx.fillStyle = fs; ctx.fill(); }
            ctx.lineWidth = lw;
            ctx.stroke();
        } else if (it.k === 'text') {
            if (it.h * k < 3.5) continue;
            const p = XP(c, it.x, it.y);
            ctx.fillStyle = SC.pinName;
            drawText(ctx, it.t, p[0], p[1], it.h, it.h, {
                rot: ang + (it.rot || 0), hj: it.hj, vj: it.vj, italic: it.italic, bold: it.bold, mirror: mir,
            });
        }
    }

    for (const p of sym.pins) {
        if (!inUnit(p)) continue;
        if (p.hidden && !showHidden) continue;
        const d = PINDIR[p.dir] || PINDIR.R;
        const a = XP(c, p.x, p.y);
        const b = XP(c, p.x + d[0] * p.len, p.y + d[1] * p.len);
        ctx.strokeStyle = p.hidden ? '#6b7a8d' : SC.pin;
        ctx.lineWidth = Math.max(BODY_W, px * 0.8);
        const sh = String(p.shape || '').toLowerCase();
        const inv = sh === 'i' || sh === 'ic' || sh.startsWith('inverted');
        const clk = sh === 'c' || sh === 'ic' || sh === 'cl' || sh.includes('clock');
        const ux = (b[0] - a[0]) / Math.max(p.len, 1e-9);
        const uy = (b[1] - a[1]) / Math.max(p.len, 1e-9);
        const r = Math.min(p.len * 0.25, 0.635);
        ctx.beginPath();
        if (inv) {
            ctx.moveTo(a[0] + ux * r * 2, a[1] + uy * r * 2);
            ctx.lineTo(b[0], b[1]);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(a[0] + ux * r, a[1] + uy * r, r, 0, Math.PI * 2);
            ctx.stroke();
        } else {
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(b[0], b[1]);
            ctx.stroke();
        }
        if (clk) {
            const t = r, px1 = -uy * t, py1 = ux * t;
            ctx.beginPath();
            ctx.moveTo(b[0] + px1, b[1] + py1);
            ctx.lineTo(b[0] + ux * t * 1.6, b[1] + uy * t * 1.6);
            ctx.lineTo(b[0] - px1, b[1] - py1);
            ctx.stroke();
        }
        if (!p.hidden && k > 3) {
            ctx.fillStyle = SC.pin;
            ctx.beginPath();
            ctx.arc(a[0], a[1], Math.max(px * 1.3, 0.12), 0, Math.PI * 2);
            ctx.fill();
        }

        const off = sym.textOff || 0;
        // Pin name sits inside the body; with offset 0 KiCad puts it outside instead.
        if (sym.drawName && p.name && p.nameSize * k > 3.5) {
            let q: [number, number];
            let hj: 'L' | 'R';
            if (off > 0) {
                q = XP(c, p.x + d[0] * (p.len + off), p.y + d[1] * (p.len + off));
                hj = (p.dir === 'R' || p.dir === 'U') ? 'L' : 'R';
            } else {
                q = XP(c, p.x - d[0] * 0.5, p.y - d[1] * 0.5);
                hj = (p.dir === 'R' || p.dir === 'U') ? 'R' : 'L';
            }
            const vert = p.dir === 'U' || p.dir === 'D';
            let rr = vert ? 90 : 0;
            let hh: 'L' | 'R' = hj;
            const tot = (rr + ang) % 360;
            if (tot === 180 || tot === -180) { rr = 0; hh = hj === 'L' ? 'R' : 'L'; }
            else if (tot === 270 || tot === -90) { rr = 90; hh = hj === 'L' ? 'R' : 'L'; }
            else rr = tot;
            ctx.fillStyle = p.hidden ? '#6b7a8d' : SC.pinName;
            drawText(ctx, p.name, q[0], q[1], p.nameSize, p.nameSize, { rot: rr, hj: hh, vj: 'C' });
        }
        if (sym.drawNum && p.num && p.numSize * k > 3.5) {
            const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
            const q: [number, number] = [mx + -uy * p.numSize * 0.7, my + ux * p.numSize * 0.7];
            const rr = (p.dir === 'U' || p.dir === 'D') ? 90 : 0;
            let tot = (rr + ang) % 360;
            if (tot === 180 || tot === -180) tot = 0;
            if (tot === 270 || tot === -90) tot = 90;
            ctx.fillStyle = SC.pinNum;
            drawText(ctx, p.num, q[0], q[1], p.numSize, p.numSize, { rot: tot, hj: 'C', vj: 'C' });
        }
    }
}

/** Dashed placeholder for a symbol the library could not supply. */
function drawMissing(ctx: CanvasRenderingContext2D, c: SchComp, px: number, k: number): void {
    const w = 6.35;
    ctx.strokeStyle = SC.miss;
    ctx.lineWidth = Math.max(px, 0.15);
    ctx.setLineDash([1, 0.8]);
    ctx.strokeRect(c.x - w / 2, c.y - w / 2, w, w);
    ctx.setLineDash([]);
    if (1.5 * k > 4) {
        ctx.fillStyle = SC.miss;
        drawText(ctx, '?', c.x, c.y, 2.5, 2.5, { hj: 'C', vj: 'C' });
    }
}

function drawLabel(ctx: CanvasRenderingContext2D, l: SchLabel, px: number, k: number): void {
    const col = l.k === 'global' ? SC.glab : l.k === 'hier' ? SC.hlab : SC.lab;
    ctx.fillStyle = col;
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(px, 0.1);
    const h = l.h || 1.27;
    let rot = ((l.rot || 0) % 360 + 360) % 360;
    let hj: 'L' | 'R' = 'L';
    if (rot === 180) { rot = 0; hj = 'R'; } else if (rot === 270) { rot = 90; hj = 'R'; }
    const gap = h * 0.55 + (l.k === 'local' ? 0 : h * 0.9);
    const dir = hj === 'L' ? 1 : -1;
    const dx = rot === 0 ? dir * gap : 0;
    const dy = rot === 90 ? -dir * gap : 0;
    if (h * k > 3) {
        drawText(ctx, l.t, l.x + dx, l.y + dy, h, h, { rot, hj, vj: 'C', italic: l.italic, bold: l.bold });
        if (l.k !== 'local') {
            const w = textWidth(l.t, h, h, l.bold) + h * 1.1;
            const hh = h * 1.5;
            ctx.save();
            ctx.translate(l.x, l.y);
            if (rot === 90) ctx.rotate(-Math.PI / 2);
            if (hj === 'R') ctx.scale(-1, 1);
            const tip = hh / 2;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(tip, -hh / 2);
            ctx.lineTo(tip + w, -hh / 2);
            if (l.k === 'global') { ctx.lineTo(tip + w + tip, 0); ctx.lineTo(tip + w, hh / 2); }
            else ctx.lineTo(tip + w, hh / 2);
            ctx.lineTo(tip, hh / 2);
            ctx.closePath();
            ctx.stroke();
            ctx.restore();
        }
    }
    ctx.beginPath();
    ctx.arc(l.x, l.y, Math.max(px * 1.2, 0.16), 0, Math.PI * 2);
    ctx.fill();
}

function drawFrame(ctx: CanvasRenderingContext2D, D: SchDoc, px: number, k: number): void {
    if (D.paperless) {
        // Imported sheets carry their own border or none at all; there is no
        // KiCad page or title block to draw around them.
        const f = D.frame;
        if (!f) return;
        ctx.strokeStyle = SC.frame;
        ctx.lineWidth = Math.max(px, 0.2);
        ctx.strokeRect(f[0], f[1], f[2] - f[0], f[3] - f[1]);
        return;
    }
    const w = D.paper.w, h = D.paper.h;
    ctx.strokeStyle = SC.frame;
    ctx.lineWidth = Math.max(px, 0.2);
    ctx.strokeRect(0, 0, w, h);
    const m = 5;
    ctx.lineWidth = Math.max(px, 0.12);
    ctx.strokeRect(m, m, w - 2 * m, h - 2 * m);
    const bw = Math.min(105, w * 0.35), bh = 26;
    const x0 = w - m - bw, y0 = h - m - bh;
    ctx.strokeRect(x0, y0, bw, bh);
    if (4 * k < 3.5) return;
    const T = D.title || {};
    const rows: Array<[string, string]> = [
        ['Title', T.title || D.name], ['Date', T.date || ''], ['Rev', T.rev || ''], ['Company', T.company || ''],
    ];
    let y = y0 + 5;
    for (const r of rows) {
        if (!r[1]) { y += 5.5; continue; }
        ctx.fillStyle = '#7a8698';
        drawText(ctx, r[0], x0 + 2.5, y, 2.2, 2.2, { hj: 'L', vj: 'C' });
        ctx.fillStyle = '#aab4c0';
        drawText(ctx, r[1], x0 + 18, y, r[0] === 'Title' ? 3 : 2.4, undefined, { hj: 'L', vj: 'C', bold: r[0] === 'Title' });
        y += 5.5;
    }
}

export function drawSch(ctx: CanvasRenderingContext2D, v: Viewport2D, st: SchDrawState | null): void {
    const px = applyView(ctx, v);
    if (!st) return;
    const D = st.doc;
    const k = v.k;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (st.opt.frame) drawFrame(ctx, D, px, k);

    ctx.strokeStyle = SC.notes;
    ctx.lineWidth = Math.max(WIRE_W, px * 0.8);
    ctx.setLineDash([1.2, 0.9]);
    ctx.beginPath();
    for (const w of D.notes) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = SC.bus;
    ctx.lineWidth = Math.max(BUS_W, px * 1.2);
    ctx.beginPath();
    for (const w of D.buses) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    for (const e of D.entries) if (e.bus) { ctx.moveTo(e.x1, e.y1); ctx.lineTo(e.x2, e.y2); }
    ctx.stroke();

    ctx.strokeStyle = SC.wire;
    ctx.lineWidth = Math.max(WIRE_W, px * 0.8);
    ctx.beginPath();
    for (const w of D.wires) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
    for (const e of D.entries) if (!e.bus) { ctx.moveTo(e.x1, e.y1); ctx.lineTo(e.x2, e.y2); }
    ctx.stroke();

    ctx.fillStyle = SC.junc;
    for (const j of D.junctions) {
        ctx.beginPath();
        ctx.arc(j.x, j.y, Math.max((j.d || 0.9) / 2, px * 1.6), 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.strokeStyle = SC.nc;
    ctx.lineWidth = Math.max(WIRE_W, px * 0.8);
    ctx.beginPath();
    for (const n of D.noconns) {
        const r = 0.7;
        ctx.moveTo(n.x - r, n.y - r); ctx.lineTo(n.x + r, n.y + r);
        ctx.moveTo(n.x + r, n.y - r); ctx.lineTo(n.x - r, n.y + r);
    }
    ctx.stroke();

    for (const sh of D.sheets) {
        ctx.strokeStyle = SC.sheet;
        ctx.lineWidth = Math.max(px, 0.2);
        ctx.fillStyle = 'rgba(199,143,255,0.07)';
        ctx.beginPath();
        ctx.rect(sh.x, sh.y, sh.w, sh.h);
        ctx.fill();
        ctx.stroke();
        if (2 * k <= 3.5) continue;
        ctx.fillStyle = SC.sheet;
        drawText(ctx, sh.name, sh.x, sh.y - 1.2, 2.2, 2.2, { hj: 'L', vj: 'B', bold: true });
        ctx.fillStyle = '#8b98a8';
        drawText(ctx, sh.file, sh.x, sh.y + sh.h + 1.2, 1.8, 1.8, { hj: 'L', vj: 'T' });
        for (const p of sh.pins) {
            ctx.fillStyle = SC.hlab;
            const hj = p.side === 'L' ? 'L' : p.side === 'R' ? 'R' : 'C';
            const rot = (p.side === 'T' || p.side === 'B') ? 90 : 0;
            drawText(ctx, p.t, p.x + (p.side === 'L' ? 0.9 : p.side === 'R' ? -0.9 : 0), p.y, p.h || 1.5, undefined, { hj, vj: 'C', rot });
            ctx.beginPath();
            ctx.arc(p.x, p.y, Math.max(px * 1.2, 0.16), 0, Math.PI * 2);
            ctx.fill();
        }
    }

    // Every part draws every graphic of its symbol, so the work of a frame is
    // (parts x graphics): 5000 parts of a 5000-line symbol were 25 million
    // strokes per pan. The graphics drawn in a frame are added up, and the
    // parts after the limit are left out (SD-37).
    let work = 0;
    let clipped = false;
    for (const c of D.comps) {
        const sym = symFind(st.index, c.lib);
        if (sym) {
            work += symFrameWork(sym);
            if (work > MAX_SCH_FRAME_WORK) { clipped = true; continue; }
        }
        if (!sym) { D.missing.add(c.lib || '?'); drawMissing(ctx, c, px, k); }
        else drawSymbolAt(ctx, sym, c, px, k, st.opt.hidden);
        if (c.dnp) {
            const b = compBB(c, sym);
            ctx.strokeStyle = SC.miss;
            ctx.lineWidth = Math.max(px * 1.5, 0.2);
            ctx.beginPath();
            ctx.moveTo(b[0], b[1]); ctx.lineTo(b[2], b[3]);
            ctx.moveTo(b[2], b[1]); ctx.lineTo(b[0], b[3]);
            ctx.stroke();
        }
        // Field positions are absolute page coordinates, not symbol-relative.
        if (!st.opt.fields) continue;
        for (const f of c.fields) {
            if (!f.vis || !f.t || f.h * k < 3.5) continue;
            if (f.n > 1 && !st.opt.allFields) continue;
            ctx.fillStyle = f.n === 0 ? SC.ref : f.n === 1 ? SC.val : SC.field;
            drawText(ctx, f.t, f.x, f.y, f.h, f.h, {
                rot: f.rot, hj: f.hj, vj: f.vj === 'T' ? 'T' : f.vj === 'B' ? 'B' : 'C',
                italic: f.italic, bold: f.bold,
            });
        }
    }

    D.clipped = clipped || !!D.loadClipped;
    for (const l of D.labels) drawLabel(ctx, l, px, k);
    for (const t of D.texts) {
        if ((t.h || 1.27) * k < 3.5) continue;
        ctx.fillStyle = SC.text;
        drawText(ctx, t.t, t.x, t.y, t.h || 1.27, undefined, {
            rot: t.rot, hj: t.hj || 'L', vj: t.vj || 'B', italic: t.italic, bold: t.bold,
        });
    }

    if (st.sel && bbOk(st.sel)) {
        const b = st.sel;
        ctx.strokeStyle = '#4fc3f7';
        ctx.lineWidth = Math.max(px * 1.6, 0.12);
        ctx.setLineDash([1.4, 1.1]);
        ctx.strokeRect(b[0] - 0.6, b[1] - 0.6, b[2] - b[0] + 1.2, b[3] - b[1] + 1.2);
        ctx.setLineDash([]);
    }
}

/* ----------------------------------------------------------------- library item */

export type LibSelection =
    | { kind: 'sym'; sym: KiSymbol; name: string; src: string }
    | { kind: 'fp'; pcb: PcbDoc; name: string; src: string };

export interface LibDrawState {
    sel: LibSelection;
    unit: number;
    conv: number;
    vis: Map<string, boolean>;
    /** Only used by the footprint branch, which reuses the board renderer. */
    opt: PcbOptions;
}

export function drawLib(ctx: CanvasRenderingContext2D, v: Viewport2D, st: LibDrawState | null): void {
    if (!st) { applyView(ctx, v); return; }
    if (st.sel.kind === 'fp') {
        drawPcb(ctx, v, { pcb: st.sel.pcb, vis: st.vis, net: 0, sel: null, opt: st.opt });
        return;
    }
    const px = applyView(ctx, v);
    const k = v.k;
    const sym = st.sel.sym;
    const c: SchComp = {
        lib: sym.name, ref: '', val: '', unit: st.unit || 1, conv: st.conv || 1,
        x: 0, y: 0, m: [1, 0, 0, -1], fields: [], dnp: false, i: 0,
    };
    const b = symBB(sym, c.unit, c.conv, true);
    const r = Math.max(b[2] - b[0], b[3] - b[1]) * 0.08 + 1;
    ctx.strokeStyle = '#39414d';
    ctx.lineWidth = px;
    ctx.beginPath();
    ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
    ctx.moveTo(0, -r); ctx.lineTo(0, r);
    ctx.stroke();
    drawSymbolAt(ctx, sym, c, px, k, true);
    for (const f of sym.fields) {
        if (!f.vis || !f.t || f.h * k < 3.5) continue;
        ctx.fillStyle = f.n === 0 ? SC.ref : f.n === 1 ? SC.val : SC.field;
        const p = XP(c, f.x, f.y);
        drawText(ctx, f.n === 0 ? f.t + '?' : f.t, p[0], p[1], f.h, f.h, {
            rot: f.rot, hj: f.hj, vj: f.vj, italic: f.italic, bold: f.bold,
        });
    }
}

/** Fit box for the library tab: symbols are stored y-up, the view is y-down. */
export function libBBox(sel: LibSelection, unit: number, conv: number): BB {
    if (sel.kind === 'fp') {
        const b = bbOk(sel.pcb.gbox) ? sel.pcb.gbox : sel.pcb.bbox;
        return [b[0] - 0.8, b[1] - 0.8, b[2] + 0.8, b[3] + 0.8];
    }
    const b = symBB(sel.sym, unit || 1, conv || 1, true);
    return [b[0] - 1.27, -b[3] - 1.27, b[2] + 1.27, -b[1] + 1.27];
}

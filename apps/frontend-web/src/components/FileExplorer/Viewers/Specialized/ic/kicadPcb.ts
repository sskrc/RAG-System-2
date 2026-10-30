// KiCad board parsing: `.kicad_pcb` plus the standalone footprint file
// (`.kicad_mod`), which is read by wrapping the module in a minimal board so it
// can reuse the same renderer.
//
// KiCad 4/5 wrote `(module …)` where 6+ writes `(footprint …)`; both take the
// same path here.

import {
    AT, arc3, arcCSA, bbAdd, bbNew, bbOk, baseName, effectsOf, expandVars, fillOf, formatSexpr, hasAtom,
    isL, kid, kids, layerList, layerOf, N, N1, parseSexpr, ptsOf, rot, S1, strokeW, XY,
    type Arc, type BB, type SNode,
} from './kicadSexpr';
import { textBB } from './kicadText';
import { ExpansionBudget } from '../../Common/parseLimits';

const CU_PAL = ['#c2c200', '#c200c2', '#c20000', '#0000c2', '#008c8c', '#00c200', '#a0a0a0', '#8a6ec8',
    '#c88a4e', '#4ec8c8', '#c86ea0', '#6ec8a0', '#a0c86e', '#c8a06e', '#6ea0c8', '#d0d0d0'];

const LCOL: Record<string, string> = {
    'F.Cu': '#c83434', 'B.Cu': '#4d7fc4',
    'F.SilkS': '#e8e2c0', 'B.SilkS': '#cba184', 'F.Silkscreen': '#e8e2c0', 'B.Silkscreen': '#cba184',
    'F.Mask': '#a648a6', 'B.Mask': '#7648a6',
    'F.Paste': '#969696', 'B.Paste': '#2eaaaa',
    'F.Adhes': '#8f8fd0', 'B.Adhes': '#d08f8f',
    'F.CrtYd': '#b06cb0', 'B.CrtYd': '#6c8cb0', 'F.Courtyard': '#b06cb0', 'B.Courtyard': '#6c8cb0',
    'F.Fab': '#c2b280', 'B.Fab': '#8092b0',
    'Edge.Cuts': '#d0d200', 'Margin': '#c83434',
    'Dwgs.User': '#bcc4cc', 'Cmts.User': '#7fc87f', 'Eco1.User': '#3ec2c2', 'Eco2.User': '#c2c200',
    'User.1': '#bcc4cc', 'User.2': '#7fc87f', 'User.3': '#3ec2c2', 'User.4': '#c2c200',
    'User.5': '#bcc4cc', 'User.6': '#7fc87f', 'User.7': '#3ec2c2', 'User.8': '#c2c200', 'User.9': '#bcc4cc',
};

export const isCu = (n: string): boolean => /\.Cu$/.test(String(n));

function layerColor(n: string): string {
    if (LCOL[n]) return LCOL[n];
    const m = /^In(\d+)\.Cu$/.exec(n);
    if (m) return CU_PAL[(+m[1] - 1) % CU_PAL.length];
    return '#9aa4b0';
}

// Painting order: back auxiliaries → copper (back to front) → front auxiliaries
// → user layers → board outline.
const BACK_R: Record<string, number> = { 'B.Adhes': 0, 'B.Paste': 1, 'B.Mask': 2, 'B.SilkS': 3, 'B.Silkscreen': 3, 'B.CrtYd': 4, 'B.Courtyard': 4, 'B.Fab': 5 };
const FRONT_R: Record<string, number> = { 'F.Fab': 60, 'F.CrtYd': 61, 'F.Courtyard': 61, 'F.Mask': 62, 'F.SilkS': 63, 'F.Silkscreen': 63, 'F.Paste': 64, 'F.Adhes': 65 };

function layerRank(n: string): number {
    if (BACK_R[n] !== undefined) return BACK_R[n];
    if (FRONT_R[n] !== undefined) return FRONT_R[n];
    if (n === 'F.Cu') return 51;
    if (n === 'B.Cu') return 20;
    const m = /^In(\d+)\.Cu$/.exec(n);
    if (m) return 20 + (31 - Math.min(30, +m[1]));
    if (n === 'Margin') return 90;
    if (n === 'Edge.Cuts') return 95;
    return 80;
}

export interface PcbLayer { ord: number; name: string; type: string; user: string; hide: boolean }

export interface Pad {
    num: string;
    type: string;
    shape: string;
    x: number; y: number; rot: number;
    w: number; h: number;
    drill: { w: number; h: number; oval: boolean; off: [number, number] } | null;
    off: [number, number];
    rr: number;
    layers: string[];
    net: number;
    netName: string;
    fp: string;
    fpName: string;
    pinfn: string;
    pintype: string;
    i: number;
    bb: BB;
}

export interface Via { x: number; y: number; size: number; drill: number; layers: string[]; net: number; type: string; i: number }
export interface Track { x1: number; y1: number; x2: number; y2: number; w: number; layer: string; net: number; arc?: boolean }
/** `pad` is absent for a bare mounting hole (EAGLE `<hole>`), which has no pad. */
export interface Hole { x: number; y: number; w: number; h: number; oval: boolean; rot: number; plated: boolean; pad?: Pad }
export interface ZoneFill { layer: string | null; pts: number[] }
export interface Zone { net: number; netName: string; layers: string[]; keepout: boolean; outline: number[]; fills: ZoneFill[]; name: string; i: number }

export interface PcbText {
    t: string; x: number; y: number; h: number; w: number; rot: number; mirror: boolean;
    hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B'; bold: boolean; italic: boolean; kind: string; ref: string;
}

export interface Footprint {
    name: string; layer: string; x: number; y: number; rot: number;
    ref: string; value: string; descr: string; tags: string; attr: string;
    pads: number; bb: BB; path: string; i: number; models: string[];
}

export interface LayerBucket {
    name: string;
    lines: Map<number, number[]>;
    arcs: Array<Arc & { w: number; fill: boolean }>;
    circs: Array<{ x: number; y: number; r: number; w: number; fill: boolean }>;
    polys: Array<{ pts: number[]; w: number; fill: boolean }>;
    texts: PcbText[];
    pads: Pad[];
    vias: Via[];
    zones: Zone[];
    n: number;
}

export interface PcbDoc {
    name: string;
    version: number;
    host: string;
    page: string;
    thickness: number;
    layers: PcbLayer[];
    cu: string[];
    byLayer: Map<string, LayerBucket>;
    order: string[];
    tracks: Track[];
    vias: Via[];
    pads: Pad[];
    holes: Hole[];
    fps: Footprint[];
    fpNodes: Map<string, SNode>;
    zones: Zone[];
    nets: Map<number, string>;
    netUse: Map<number, number>;
    title: { title?: string; date?: string; rev?: string; company?: string; comments?: string[] };
    bbox: BB;
    /** Geometry-only box: text is excluded so a tiny part with a huge label still fits. */
    gbox: BB;
    edge: BB;
    ordOf: Map<string, number>;
    colorOf: Map<string, string>;
    isFp?: boolean;
    /** Part of the file was left out because it expands past a limit (EAGLE packages, KiCad layer lists). */
    clipped?: boolean;
}

/**
 * Copper layers kept from the board's `(layers …)`. KiCad has 32 (F, B and 30
 * inner); the rest is slack. Every `*.Cu` pad, via and zone expands to this
 * many names, so the count is a multiplier on every shape (SE-10).
 */
export const MAX_COPPER_LAYERS = 64;
/**
 * Points the polygons of one board may add up to, each counted once per layer
 * it is drawn on (47f). A polygon on `*.Cu` is drawn on every copper layer,
 * so a file's points are multiplied by the layer count; the same number as
 * the EAGLE board's MAX_PACKAGE_SHAPES (eagleXml.ts). Past it a polygon is
 * left out and the board is marked clipped.
 */
export const MAX_PCB_POLY_POINTS = 400_000;
/** All declared layers kept: copper plus the fixed technical and user layers (about 60 in KiCad). */
export const MAX_DECLARED_LAYERS = 256;

/** File format version that renumbered the layer ids (KiCad 9.0). */
const NEW_LAYER_IDS = 20241229;

/**
 * Stack position of a copper layer: 0 = F.Cu, 31 = B.Cu, 1..30 = inner, top down.
 *
 * KiCad 9.0 renumbered the ids in `(layers …)` — B.Cu moved from 31 to 2 and
 * inner copper became 4, 6, 8 … — so the raw id means different things in
 * different files and cannot decide colour or painting order on its own. The
 * canonical name is authoritative (renaming a layer in KiCad only sets its
 * user name, the `In3.Cu` stays), and the id is the fallback, normalised to
 * the old numbering when the file uses the new one.
 */
function cuIndex(P: PcbDoc, name: string): number | undefined {
    if (name === 'F.Cu') return 0;
    if (name === 'B.Cu') return 31;
    const m = /^In(\d+)\.Cu$/.exec(name);
    if (m) return +m[1];
    const o = P.ordOf.get(name);
    if (o === undefined || !Number.isFinite(o)) return undefined;
    if (P.version < NEW_LAYER_IDS) return o;
    return o === 0 ? 0 : o === 2 ? 31 : Math.max(1, o / 2 - 1);
}

function boardRank(P: PcbDoc, name: string): number {
    if (isCu(name)) {
        const o = cuIndex(P, name);
        if (o !== undefined) return o === 0 ? 51 : o >= 31 ? 20 : 20 + (31 - o);
    }
    return layerRank(name);
}

function boardColor(P: PcbDoc, name: string): string {
    if (LCOL[name]) return LCOL[name];
    if (isCu(name)) {
        const o = cuIndex(P, name);
        if (o === 0) return LCOL['F.Cu'];
        if (o !== undefined && o >= 31) return LCOL['B.Cu'];
        if (o !== undefined) return CU_PAL[(o - 1) % CU_PAL.length];
    }
    return layerColor(name);
}

export const colOf = (P: PcbDoc, name: string): string => P.colorOf.get(name) || layerColor(name);

/** Expand the `*.Cu` / `*.Mask` wildcards pads and zones use into real layers. */
function expandLayers(P: PcbDoc, list: string[]): string[] {
    const out: string[] = [];
    for (const l of list) {
        if (l === '*.Cu') out.push(...P.cu);
        else if (l === 'F&B.Cu') out.push('F.Cu', 'B.Cu');
        else if (l === '*.Mask') out.push('F.Mask', 'B.Mask');
        else if (l === '*.Paste') out.push('F.Paste', 'B.Paste');
        else if (l === '*.SilkS' || l === '*.Silkscreen') out.push('F.SilkS', 'B.SilkS');
        else if (l.startsWith('*.')) out.push('F.' + l.slice(2), 'B.' + l.slice(2));
        else out.push(l);
    }
    // A Set keeps the first-seen order and costs one lookup per name, where
    // indexOf made a list of n names cost n^2 (SE-10).
    return [...new Set(out)];
}

interface Tf { x: number; y: number; rot: number; ref: string; value?: string; name?: string }

export function parsePCB(src: string, fname: string): PcbDoc {
    const T = parseSexpr(src);
    if (T[0] !== 'kicad_pcb') throw new Error('not a kicad_pcb file');
    const P: PcbDoc = {
        name: fname, version: N1(T, 'version', 0), host: '', page: '', thickness: 1.6,
        layers: [], cu: [], byLayer: new Map(), order: [],
        tracks: [], vias: [], pads: [], holes: [], fps: [], fpNodes: new Map(), zones: [],
        nets: new Map(), netUse: new Map(), title: {}, bbox: bbNew(), gbox: bbNew(), edge: bbNew(),
        ordOf: new Map(), colorOf: new Map(),
    };
    const h = kid(T, 'host') || kid(T, 'generator');
    if (h) P.host = h.slice(1).map(String).join(' ');
    const gv = kid(T, 'generator_version');
    if (gv) P.host += ' ' + String(gv[1]);
    const tb = kid(T, 'title_block');
    if (tb) {
        for (const k of ['title', 'date', 'rev', 'company'] as const) {
            const c = kid(tb, k);
            if (c) P.title[k] = String(c[1]);
        }
        P.title.comments = kids(tb, 'comment').map(c => String(c[2] ?? '')).filter(Boolean);
    }
    const pg = kid(T, 'page') || kid(T, 'paper');
    if (pg) P.page = pg.slice(1).map(String).join(' ');
    const gen = kid(T, 'general');
    if (gen) P.thickness = N1(gen, 'thickness', 1.6);

    const lys = kid(T, 'layers');
    if (lys) {
        for (let i = 1; i < lys.length; i++) {
            const l = lys[i];
            if (!isL(l)) continue;
            const name = String(l[1]);
            if (P.layers.length >= MAX_DECLARED_LAYERS || (isCu(name) && P.cu.length >= MAX_COPPER_LAYERS)) {
                P.clipped = true;
                continue;
            }
            const type = String(l[2] ?? 'user');
            P.layers.push({
                ord: parseInt(String(l[0]), 10), name, type,
                user: (l[3] && l[3] !== 'hide') ? String(l[3]) : '',
                hide: hasAtom(l, 'hide') || l[3] === 'hide' || l[4] === 'hide',
            });
            P.ordOf.set(name, parseInt(String(l[0]), 10));
            if (isCu(name)) P.cu.push(name);
        }
    }
    if (!P.cu.length) P.cu = ['F.Cu', 'B.Cu'];

    // KiCad 10.0 dropped net codes: pads, tracks, vias and zones name their net
    // directly — `(net "GND")` — and the board carries no net table any more.
    // Names are interned into synthetic codes so highlighting, the net list and
    // hit-testing keep working on numbers regardless of the file format.
    const synthetic = new Map<string, number>();
    function netRef(n: SNode | null | undefined): number {
        if (!n || n[1] === undefined || isL(n[1])) return 0;
        const raw = String(n[1]);
        if (/^-?\d+$/.test(raw)) {
            const code = parseInt(raw, 10);
            // The board's net table and every pad both spell out the name, so a
            // board written without a table still ends up with named nets.
            if (!P.nets.get(code)) P.nets.set(code, n[2] === undefined ? '' : String(n[2]));
            return code;
        }
        if (!raw) return 0;
        let code = synthetic.get(raw);
        if (code === undefined) {
            code = synthetic.size + 1;
            synthetic.set(raw, code);
            P.nets.set(code, raw);
        }
        return code;
    }

    function lay(name: string | null | undefined): LayerBucket | null {
        if (!name) return null;
        let L = P.byLayer.get(name);
        if (!L) {
            L = { name, lines: new Map(), arcs: [], circs: [], polys: [], texts: [], pads: [], vias: [], zones: [], n: 0 };
            P.byLayer.set(name, L);
        }
        return L;
    }

    const addLine = (name: string, x1: number, y1: number, x2: number, y2: number, w: number) => {
        const L = lay(name);
        if (!L) return;
        let a = L.lines.get(w);
        if (!a) { a = []; L.lines.set(w, a); }
        a.push(x1, y1, x2, y2);
        L.n++;
        bbAdd(P.bbox, x1, y1); bbAdd(P.bbox, x2, y2);
        bbAdd(P.gbox, x1, y1); bbAdd(P.gbox, x2, y2);
        if (name === 'Edge.Cuts') { bbAdd(P.edge, x1, y1); bbAdd(P.edge, x2, y2); }
    };

    // Footprint children are rotated by `(at x y rot)` then translated. Back-side
    // coordinates are already mirrored in the file, so nothing is flipped here.
    const TF = (tf: Tf | null, x: number, y: number): [number, number] => {
        if (!tf) return [x, y];
        const p = rot(x, y, tf.rot);
        return [tf.x + p[0], tf.y + p[1]];
    };

    const polyBudget = new ExpansionBudget(MAX_PCB_POLY_POINTS);
    /** Charges a polygon of `points` points on `layers` layers; false (and the board clipped) once spent. */
    const takePoly = (points: number, layers: number): boolean => {
        if (polyBudget.take(Math.max(1, points) * Math.max(1, layers))) return true;
        P.clipped = true;
        return false;
    };

    function itemLayers(n: SNode): string[] {
        const l = kid(n, 'layer');
        if (l) return expandLayers(P, [String(l[1])]);
        const ls = kid(n, 'layers');
        if (ls) return expandLayers(P, layerList(n));
        return ['Dwgs.User'];
    }

    /**
     * One KiCad text variable. Board-wide names resolve everywhere; the
     * footprint ones only inside a footprint. Anything else stays as written —
     * user-defined variables live in the `.kicad_pro`, which is a separate file.
     */
    function varOf(name: string, tf: Tf | null, layer: string | undefined): string | undefined {
        switch (name) {
            case 'TITLE': return P.title.title ?? '';
            case 'REVISION': return P.title.rev ?? '';
            case 'ISSUE_DATE': return P.title.date ?? '';
            case 'COMPANY': return P.title.company ?? '';
            case 'PAPER': return P.page;
            case 'FILENAME': return P.name;
            case 'PROJECTNAME': return P.name.replace(/\.[^.]*$/, '');
            case 'LAYER': return layer ?? '';
        }
        const c = /^COMMENT([1-9])$/.exec(name);
        if (c) return P.title.comments?.[+c[1] - 1] ?? '';
        if (!tf) return undefined;
        switch (name) {
            case 'REFERENCE': return tf.ref;
            case 'VALUE': return tf.value ?? '';
            case 'FOOTPRINT_NAME': return (tf.name ?? '').replace(/^[^:]*:/, '');
            case 'FOOTPRINT_LIBRARY': return (tf.name ?? '').includes(':') ? (tf.name ?? '').split(':')[0] : '';
        }
        return undefined;
    }

    /** `gr_*` and `fp_*` graphics share one path. */
    function shape(n: SNode, tf: Tf | null, bb: BB | null): void {
        const k = String(n[0]);
        const lyrs = itemLayers(n);
        const w0 = strokeW(n, 0.15);
        const fill = fillOf(n);
        const filled = fill !== 'none';
        const push = (fn: (ly: string) => void) => { for (const ly of lyrs) fn(ly); };
        const mark = (x: number, y: number, isText = false) => {
            bbAdd(P.bbox, x, y);
            if (!isText) bbAdd(P.gbox, x, y);
            if (bb && !isText) bbAdd(bb, x, y);
            if (lyrs.includes('Edge.Cuts')) bbAdd(P.edge, x, y);
        };

        if (k === 'gr_line' || k === 'fp_line') {
            const s = XY(n, 'start'), e = XY(n, 'end');
            if (!s || !e) return;
            const a = TF(tf, s[0], s[1]), b = TF(tf, e[0], e[1]);
            mark(a[0], a[1]); mark(b[0], b[1]);
            push(ly => addLine(ly, a[0], a[1], b[0], b[1], w0));
        } else if (k === 'gr_rect' || k === 'fp_rect') {
            const s = XY(n, 'start'), e = XY(n, 'end');
            if (!s || !e) return;
            const c = ([[s[0], s[1]], [e[0], s[1]], [e[0], e[1]], [s[0], e[1]]] as Array<[number, number]>)
                .map(p => TF(tf, p[0], p[1]));
            for (const p of c) mark(p[0], p[1]);
            if (filled) {
                if (!takePoly(4, lyrs.length)) return;
                const pts: number[] = [];
                for (const p of c) pts.push(p[0], p[1]);
                push(ly => { const L = lay(ly)!; L.polys.push({ pts, w: w0, fill: true }); L.n++; });
            } else {
                push(ly => {
                    for (let i = 0; i < 4; i++) {
                        const a = c[i], b = c[(i + 1) % 4];
                        addLine(ly, a[0], a[1], b[0], b[1], w0);
                    }
                });
            }
        } else if (k === 'gr_circle' || k === 'fp_circle') {
            const c = XY(n, 'center'), e = XY(n, 'end');
            if (!c || !e) return;
            const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
            const p = TF(tf, c[0], c[1]);
            mark(p[0] - r, p[1] - r); mark(p[0] + r, p[1] + r);
            push(ly => { const L = lay(ly)!; L.circs.push({ x: p[0], y: p[1], r, w: w0, fill: filled }); L.n++; });
        } else if (k === 'gr_arc' || k === 'fp_arc') {
            const s = XY(n, 'start'), m = XY(n, 'mid'), e = XY(n, 'end');
            const ang = kid(n, 'angle');
            let A: Arc | null = null;
            if (m && s && e) {
                const a = TF(tf, s[0], s[1]), b = TF(tf, m[0], m[1]), c = TF(tf, e[0], e[1]);
                A = arc3(a[0], a[1], b[0], b[1], c[0], c[1]);
            } else if (s && e && ang) {
                // KiCad 5: start is the centre, end the arc's start point.
                const a = TF(tf, s[0], s[1]), b = TF(tf, e[0], e[1]);
                A = arcCSA(a[0], a[1], b[0], b[1], N(ang, 1));
            }
            if (!A) return;
            const arc = A;
            mark(arc.cx - arc.r, arc.cy - arc.r); mark(arc.cx + arc.r, arc.cy + arc.r);
            push(ly => { const L = lay(ly)!; L.arcs.push({ ...arc, w: w0, fill: fill === 'solid' || fill === 'outline' }); L.n++; });
        } else if (k === 'gr_poly' || k === 'fp_poly') {
            const raw = ptsOf(n);
            if (raw.length < 4) return;
            if (!takePoly(raw.length / 2, lyrs.length)) return;
            const pts: number[] = [];
            for (let i = 0; i < raw.length; i += 2) {
                const p = TF(tf, raw[i], raw[i + 1]);
                pts.push(p[0], p[1]);
                mark(p[0], p[1]);
            }
            push(ly => { const L = lay(ly)!; L.polys.push({ pts, w: w0, fill: filled }); L.n++; });
        } else if (k === 'gr_curve' || k === 'fp_curve') {
            const raw = ptsOf(n);
            if (raw.length < 8) return;
            const q: Array<[number, number]> = [];
            for (let i = 0; i < 8; i += 2) q.push(TF(tf, raw[i], raw[i + 1]));
            let prev = q[0];
            for (let i = 1; i <= 16; i++) {
                const t = i / 16, u = 1 - t;
                const x = u * u * u * q[0][0] + 3 * u * u * t * q[1][0] + 3 * u * t * t * q[2][0] + t * t * t * q[3][0];
                const y = u * u * u * q[0][1] + 3 * u * u * t * q[1][1] + 3 * u * t * t * q[2][1] + t * t * t * q[3][1];
                mark(x, y);
                const a = prev;
                push(ly => addLine(ly, a[0], a[1], x, y, w0));
                prev = [x, y];
            }
        } else if (k === 'gr_text' || k === 'fp_text' || k === 'gr_text_box' || k === 'fp_text_box'
            || k === 'property') {
            // KiCad 8.0 replaced `(fp_text reference "R1" …)` with a positioned
            // `(property "Reference" "R1" …)`; both are drawn the same way.
            const named = k === 'fp_text' || k === 'property';
            const isFp = k[0] === 'f' || k === 'property';
            const ef = effectsOf(n);
            if (ef.hide) return;
            const txt = expandVars(String((named ? n[2] : n[1]) ?? ''), name => varOf(name, tf, lyrs[0]));
            const at = AT(n);
            const p = TF(tf, at[0], at[1]);
            const ang = at[3] ? at[2] : (tf ? tf.rot : 0);
            const Tx: PcbText = {
                t: txt, x: p[0], y: p[1], h: ef.h, w: ef.w, rot: ang, mirror: ef.mirror,
                hj: ef.hj, vj: ef.vj, bold: ef.bold, italic: ef.italic,
                kind: isFp ? String(n[1] ?? 'user').toLowerCase() : 'gr', ref: tf ? tf.ref : '',
            };
            const bbT = textBB(txt, p[0], p[1], ef.h, ef.w, Tx);
            mark(bbT[0], bbT[1], true); mark(bbT[2], bbT[3], true);
            push(ly => { const L = lay(ly)!; L.texts.push(Tx); L.n++; });
        } else if (k === 'dimension') {
            for (const c of kids(n, 'gr_text')) shape(c, tf, bb);
            for (const key of ['feature1', 'feature2', 'crossbar', 'arrow1a', 'arrow1b', 'arrow2a', 'arrow2b']) {
                const f = kid(n, key);
                if (!f) continue;
                const raw = ptsOf(f);
                const ly = itemLayers(n);
                for (let i = 0; i + 3 < raw.length; i += 2) {
                    const a = TF(tf, raw[i], raw[i + 1]), b = TF(tf, raw[i + 2], raw[i + 3]);
                    mark(a[0], a[1]); mark(b[0], b[1]);
                    for (const l of ly) addLine(l, a[0], a[1], b[0], b[1], N1(n, 'width', 0.15));
                }
            }
        } else if (k === 'target') {
            const at = AT(n), sz = N1(n, 'size', 1), w = N1(n, 'width', 0.15), ly = itemLayers(n);
            const p = TF(tf, at[0], at[1]);
            mark(p[0] - sz, p[1] - sz); mark(p[0] + sz, p[1] + sz);
            for (const l of ly) {
                addLine(l, p[0] - sz / 2, p[1], p[0] + sz / 2, p[1], w);
                addLine(l, p[0], p[1] - sz / 2, p[0], p[1] + sz / 2, w);
                const L = lay(l)!;
                L.circs.push({ x: p[0], y: p[1], r: sz / 2, w, fill: false });
                L.n++;
            }
        }
    }

    function parsePad(n: SNode, tf: Tf | null, fp: Footprint | null): void {
        const at = kid(n, 'at');
        if (!at) return;
        const p = TF(tf, N(at, 1), N(at, 2));
        const prot = at[3] !== undefined ? parseFloat(String(at[3])) : (tf ? tf.rot : 0);
        const sz = XY(n, 'size') || [0.5, 0.5];
        const dr = kid(n, 'drill');
        let drill: Pad['drill'] = null;
        if (dr) {
            let i = 1;
            let oval = false;
            if (dr[1] === 'oval') { oval = true; i = 2; }
            const d1 = parseFloat(String(dr[i]));
            let d2 = oval ? parseFloat(String(dr[i + 1])) : d1;
            if (!Number.isFinite(d2)) d2 = d1;
            const off = XY(dr, 'offset') || [0, 0];
            if (Number.isFinite(d1)) drill = { w: d1, h: d2, oval, off: off as [number, number] };
        }
        const netCode = netRef(kid(n, 'net'));
        // The `(drill … (offset x y))` offset shifts the pad shape relative to the hole.
        const off: [number, number] = drill ? drill.off : [0, 0];
        const pad: Pad = {
            num: String(n[1] ?? ''), type: String(n[2] ?? ''), shape: String(n[3] ?? ''),
            x: p[0], y: p[1], rot: prot, w: sz[0], h: sz[1], drill, off,
            rr: N1(n, 'roundrect_rratio', 0.25),
            layers: expandLayers(P, layerList(n)),
            net: netCode,
            netName: P.nets.get(netCode) ?? '',
            fp: fp ? fp.ref : '', fpName: fp ? fp.name : '',
            pinfn: S1(n, 'pinfunction', ''), pintype: S1(n, 'pintype', ''),
            i: P.pads.length, bb: [0, 0, 0, 0],
        };
        const rad = Math.hypot(sz[0], sz[1]) / 2 + (drill ? Math.max(drill.w, drill.h) / 2 : 0);
        pad.bb = [p[0] - rad, p[1] - rad, p[0] + rad, p[1] + rad];
        bbAdd(P.bbox, pad.bb[0], pad.bb[1]); bbAdd(P.bbox, pad.bb[2], pad.bb[3]);
        bbAdd(P.gbox, pad.bb[0], pad.bb[1]); bbAdd(P.gbox, pad.bb[2], pad.bb[3]);
        if (fp) { bbAdd(fp.bb, pad.bb[0], pad.bb[1]); bbAdd(fp.bb, pad.bb[2], pad.bb[3]); fp.pads++; }
        P.pads.push(pad);
        for (const l of pad.layers) { const L = lay(l); if (L) { L.pads.push(pad); L.n++; } }
        if (drill) {
            P.holes.push({
                x: p[0], y: p[1], w: drill.w, h: drill.h, oval: drill.oval, rot: prot,
                plated: pad.type !== 'np_thru_hole', pad,
            });
        }
        if (pad.net) P.netUse.set(pad.net, (P.netUse.get(pad.net) || 0) + 1);
        const pr = kid(n, 'primitives');
        if (pr) {
            for (const c of pr.slice(1)) {
                if (!isL(c) || !/^gr_/.test(String(c[0]))) continue;
                const cc = c.slice();
                cc.push(['layer', pad.layers[0] || 'F.Cu']);
                shape(cc, { x: pad.x, y: pad.y, rot: pad.rot, ref: pad.fp }, fp ? fp.bb : null);
            }
        }
    }

    function parseFP(n: SNode): void {
        const at = AT(n);
        const fp: Footprint = {
            name: String(n[1] ?? ''), layer: layerOf(n) || 'F.Cu', x: at[0], y: at[1], rot: at[2],
            ref: '', value: '', descr: S1(n, 'descr', ''), tags: S1(n, 'tags', ''), attr: '',
            pads: 0, bb: bbNew(), path: S1(n, 'path', ''), i: P.fps.length,
            models: kids(n, 'model').map(m => baseName(String(m[1] ?? ''))),
        };
        const a = kid(n, 'attr');
        if (a) fp.attr = a.slice(1).map(String).join(' ');
        for (const t of kids(n, 'fp_text')) {
            if (t[1] === 'reference') fp.ref = String(t[2] ?? '');
            else if (t[1] === 'value') fp.value = String(t[2] ?? '');
        }
        for (const pr of kids(n, 'property')) {
            if (pr[1] === 'Reference') fp.ref = String(pr[2] ?? '');
            else if (pr[1] === 'Value') fp.value = String(pr[2] ?? '');
        }
        const tf: Tf = { x: at[0], y: at[1], rot: at[2], ref: fp.ref, value: fp.value, name: fp.name };
        bbAdd(fp.bb, at[0], at[1]);
        for (let i = 1; i < n.length; i++) {
            const c = n[i];
            if (!isL(c)) continue;
            const k = String(c[0]);
            if (k === 'pad') parsePad(c, tf, fp);
            else if (/^(fp_|gr_|dimension$|target$)/.test(k)) shape(c, tf, fp.bb);
            // A property with a position is a drawn field (Reference, Value and
            // any user field placed on the board); one without is metadata.
            else if (k === 'property' && kid(c, 'at')) shape(c, tf, fp.bb);
            else if (k === 'zone') parseZone(c, tf);
        }
        P.fps.push(fp);
        // Keep the first S-expression per name so the library tab can show it alone.
        if (!P.fpNodes.has(fp.name)) P.fpNodes.set(fp.name, n);
    }

    function parseZone(n: SNode, tf: Tf | null): void {
        const zoneNet = netRef(kid(n, 'net')), nn = kid(n, 'net_name');
        const lys = kid(n, 'layers') ? expandLayers(P, layerList(n)) : (layerOf(n) ? [layerOf(n) as string] : []);
        const z: Zone = {
            net: zoneNet,
            netName: nn ? String(nn[1] ?? '') : (P.nets.get(zoneNet) ?? ''),
            layers: lys, keepout: !!kid(n, 'keepout'),
            outline: ptsOf(kid(n, 'polygon')), fills: [], name: S1(n, 'name', ''), i: P.zones.length,
        };
        if (tf && z.outline.length) {
            for (let i = 0; i < z.outline.length; i += 2) {
                const p = TF(tf, z.outline[i], z.outline[i + 1]);
                z.outline[i] = p[0]; z.outline[i + 1] = p[1];
            }
        }
        for (const f of kids(n, 'filled_polygon')) {
            const l = kid(f, 'layer');
            const pts = ptsOf(f);
            if (tf) {
                for (let i = 0; i < pts.length; i += 2) {
                    const p = TF(tf, pts[i], pts[i + 1]);
                    pts[i] = p[0]; pts[i + 1] = p[1];
                }
            }
            if (pts.length >= 6) z.fills.push({ layer: l ? String(l[1]) : (lys[0] || null), pts });
        }
        for (let i = 0; i < z.outline.length; i += 2) { bbAdd(P.bbox, z.outline[i], z.outline[i + 1]); bbAdd(P.gbox, z.outline[i], z.outline[i + 1]); }
        for (const f of z.fills) for (let i = 0; i < f.pts.length; i += 2) { bbAdd(P.bbox, f.pts[i], f.pts[i + 1]); bbAdd(P.gbox, f.pts[i], f.pts[i + 1]); }
        P.zones.push(z);
        const set = new Set(z.fills.map(f => f.layer).filter(Boolean) as string[]);
        if (!set.size) for (const l of lys) set.add(l);
        for (const l of set) { const L = lay(l); if (L) { L.zones.push(z); L.n++; } }
        if (z.net) P.netUse.set(z.net, (P.netUse.get(z.net) || 0) + 1);
    }

    for (let i = 1; i < T.length; i++) {
        const n = T[i];
        if (!isL(n)) continue;
        const k = String(n[0]);
        if (k === 'net') {
            netRef(n);
        } else if (k === 'module' || k === 'footprint') {
            parseFP(n);
        } else if (k === 'segment' || k === 'arc') {
            const ly = layerOf(n) || 'F.Cu';
            const w = N1(n, 'width', strokeW(n, 0.2));
            const net = netRef(kid(n, 'net'));
            const s = XY(n, 'start'), e = XY(n, 'end'), m = XY(n, 'mid');
            if (!s || !e) continue;
            if (m) {
                const A = arc3(s[0], s[1], m[0], m[1], e[0], e[1]);
                if (A) {
                    const L = lay(ly)!;
                    L.arcs.push({ ...A, w, fill: false });
                    L.n++;
                    bbAdd(P.bbox, A.cx - A.r, A.cy - A.r); bbAdd(P.bbox, A.cx + A.r, A.cy + A.r);
                    bbAdd(P.gbox, A.cx - A.r, A.cy - A.r); bbAdd(P.gbox, A.cx + A.r, A.cy + A.r);
                    // Flattened for hit-testing and net highlighting.
                    const seg = Math.max(3, Math.ceil(Math.abs(A.sweep) / (Math.PI / 8)));
                    for (let q = 0; q < seg; q++) {
                        const a0 = A.a0 + A.sweep * q / seg, a1 = A.a0 + A.sweep * (q + 1) / seg;
                        P.tracks.push({
                            x1: A.cx + A.r * Math.cos(a0), y1: A.cy + A.r * Math.sin(a0),
                            x2: A.cx + A.r * Math.cos(a1), y2: A.cy + A.r * Math.sin(a1),
                            w, layer: ly, net, arc: true,
                        });
                    }
                }
            } else {
                addLine(ly, s[0], s[1], e[0], e[1], w);
                P.tracks.push({ x1: s[0], y1: s[1], x2: e[0], y2: e[1], w, layer: ly, net });
            }
            if (net) P.netUse.set(net, (P.netUse.get(net) || 0) + 1);
        } else if (k === 'via') {
            const at = AT(n), size = N1(n, 'size', 0.8), drill = N1(n, 'drill', 0.4);
            const net = netRef(kid(n, 'net')), lys = expandLayers(P, layerList(n));
            const type = hasAtom(n, 'micro') ? 'micro' : hasAtom(n, 'blind') ? 'blind' : 'through';
            const via: Via = { x: at[0], y: at[1], size, drill, layers: lys, net, type, i: P.vias.length };
            P.vias.push(via);
            bbAdd(P.bbox, at[0] - size / 2, at[1] - size / 2); bbAdd(P.bbox, at[0] + size / 2, at[1] + size / 2);
            bbAdd(P.gbox, at[0] - size / 2, at[1] - size / 2); bbAdd(P.gbox, at[0] + size / 2, at[1] + size / 2);
            for (const l of (lys.length ? lys : P.cu)) { const L = lay(l); if (L) { L.vias.push(via); L.n++; } }
            if (net) P.netUse.set(net, (P.netUse.get(net) || 0) + 1);
        } else if (k === 'zone') {
            parseZone(n, null);
        } else if (/^(gr_|dimension$|target$)/.test(k)) {
            shape(n, null, null);
        }
    }

    // Declared-but-unused layers still get a row; empty ones sort last.
    for (const l of P.layers) if (!P.byLayer.has(l.name)) lay(l.name);
    P.order = [...P.byLayer.keys()].sort((a, b) => boardRank(P, a) - boardRank(P, b));
    for (const name of P.byLayer.keys()) P.colorOf.set(name, boardColor(P, name));
    if (!bbOk(P.bbox)) P.bbox = [0, 0, 100, 100];
    return P;
}

/** A `.kicad_mod` is one module dropped into a minimal board so the renderer is reused. */
export function parseFootprintFile(src: string, fname: string): PcbDoc {
    const body = src.replace(/^\s*\(\s*(module|footprint)\b/, '(module');
    const layers = '(layers (0 F.Cu signal) (31 B.Cu signal) (32 B.Adhes user) (33 F.Adhes user)'
        + ' (34 B.Paste user) (35 F.Paste user) (36 B.SilkS user) (37 F.SilkS user) (38 B.Mask user)'
        + ' (39 F.Mask user) (40 Dwgs.User user) (41 Cmts.User user) (42 Eco1.User user)'
        + ' (43 Eco2.User user) (44 Edge.Cuts user) (45 Margin user) (46 B.CrtYd user)'
        + ' (47 F.CrtYd user) (48 B.Fab user) (49 F.Fab user))';
    const P = parsePCB('(kicad_pcb (version 20171130) ' + layers + ' ' + body + ')', fname);
    P.isFp = true;
    return P;
}

/** Re-read one footprint out of a board so it can be shown on its own. */
export function footprintBoard(node: SNode, name: string): PcbDoc {
    return parseFootprintFile(formatSexpr(node), name);
}

export type PcbHit =
    | { kind: 'pad'; pad: Pad; net: number; netName: string; bb: BB }
    | { kind: 'via'; via: Via; net: number; netName: string; bb: BB }
    | { kind: 'track'; track: Track; net: number; netName: string; bb: BB }
    | { kind: 'fp'; fp: Footprint; bb: BB };

/** Click resolution order: pad → via → track → footprint body. */
export function pcbHit(P: PcbDoc, vis: Map<string, boolean>, x: number, y: number, tol: number): PcbHit | null {
    const ok = (n: string) => vis.get(n) !== false;
    for (const p of P.pads) {
        if (!p.layers.some(ok)) continue;
        const d = rot(x - p.x, y - p.y, -p.rot);
        if (Math.abs(d[0]) <= p.w / 2 + tol && Math.abs(d[1]) <= p.h / 2 + tol) {
            return { kind: 'pad', pad: p, net: p.net, netName: p.netName || P.nets.get(p.net) || '', bb: p.bb };
        }
    }
    for (const vv of P.vias) {
        if (Math.hypot(x - vv.x, y - vv.y) <= vv.size / 2 + tol) {
            return {
                kind: 'via', via: vv, net: vv.net, netName: P.nets.get(vv.net) || '',
                bb: [vv.x - vv.size / 2, vv.y - vv.size / 2, vv.x + vv.size / 2, vv.y + vv.size / 2],
            };
        }
    }
    let best: Track | null = null;
    let bd = Infinity;
    for (const t of P.tracks) {
        if (!ok(t.layer)) continue;
        const dx = t.x2 - t.x1, dy = t.y2 - t.y1, l2 = dx * dx + dy * dy;
        let s = l2 ? ((x - t.x1) * dx + (y - t.y1) * dy) / l2 : 0;
        s = Math.max(0, Math.min(1, s));
        const d = Math.hypot(x - (t.x1 + s * dx), y - (t.y1 + s * dy)) - t.w / 2;
        if (d <= tol && d < bd) { bd = d; best = t; }
    }
    if (best) {
        return {
            kind: 'track', track: best, net: best.net, netName: P.nets.get(best.net) || '',
            bb: [Math.min(best.x1, best.x2), Math.min(best.y1, best.y2), Math.max(best.x1, best.x2), Math.max(best.y1, best.y2)],
        };
    }
    for (const f of P.fps) {
        if (bbOk(f.bb) && x >= f.bb[0] && x <= f.bb[2] && y >= f.bb[1] && y <= f.bb[3]) {
            return { kind: 'fp', fp: f, bb: f.bb };
        }
    }
    return null;
}

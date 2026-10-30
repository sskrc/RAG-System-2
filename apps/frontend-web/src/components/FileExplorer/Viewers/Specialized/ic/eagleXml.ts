// Autodesk EAGLE XML (file format v6 and later) → the same intermediate models
// the KiCad viewer already renders.
//
// Doing it this way rather than writing a second renderer means Eagle boards get
// the layer panel, net highlighting, hit-testing and schematic navigation for
// free, and any fix to the drawing code lands in both.
//
// Two conventions differ from KiCad and are converted on the way in:
//   * Eagle measures in millimetres with **y up**; the board/schematic models are
//     y down, so board and sheet coordinates are negated. Symbol and package
//     bodies are stored in library space, which is y up in both, so those are
//     kept as-is and the placement matrix does the flip.
//   * Layers are numbers, not names. The `<layers>` block carries the name and a
//     palette index, both of which are preserved so the panel reads like Eagle.

import { bbAdd, bbNew, bbOk, rot, type BB } from './kicadSexpr';
import { textBB, textPoints } from './kicadText';
import {
    angDir, newSymbolIndex, symAdd, type KiSymbol, type SymField, type SymItem,
    type SymPin, type SymbolIndex,
} from './kicadSym';
import type {
    Footprint, LayerBucket, Pad, PcbDoc, PcbText, Track, Via, Zone,
} from './kicadPcb';
import { symXform, XP, type SchComp, type SchDoc, type SchSeg } from './kicadSch';
import { ExpansionBudget } from '../../Common/parseLimits';
import { findBreadthFirst as findDeep, parseXml, xAttr, xKid, xKids, xNum, type XmlNode } from './xmlLite';

/** EAGLE's 16-colour default palette, in layer-colour index order. */
const PALETTE = [
    '#000000', '#0000b4', '#00b400', '#00b4b4', '#b40000', '#b400b4', '#b4b400', '#b4b4b4',
    '#4c4c4c', '#4c4cff', '#4cff4c', '#4cffff', '#ff4c4c', '#ff4cff', '#ffff4c', '#ffffff',
];

/** Layer pairs swapped when an element is mirrored onto the other side. */
const MIRROR_LAYER: Record<number, number> = {
    1: 16, 16: 1, 21: 22, 22: 21, 23: 24, 24: 23, 25: 26, 26: 25, 27: 28, 28: 27,
    29: 30, 30: 29, 31: 32, 32: 31, 33: 34, 34: 33, 35: 36, 36: 35, 37: 38, 38: 37,
    39: 40, 40: 39, 41: 42, 42: 41, 51: 52, 52: 51,
};

// Painting order, lowest first. Back-side artwork, then copper bottom→top, then
// front-side artwork, then documentation and the board outline on top.
const LAYER_RANK: Record<number, number> = {
    22: 0, 26: 1, 28: 2, 52: 3, 24: 4, 40: 5, 42: 6,
    16: 20,
    1: 51,
    41: 55, 43: 56, 39: 57,
    51: 60, 23: 61, 27: 62, 25: 63, 21: 64, 29: 65, 30: 6, 31: 66, 32: 7,
    48: 85, 49: 86, 47: 88, 46: 92, 44: 93, 45: 93, 20: 95,
};

const LAYER_DEFAULT_NAME: Record<number, string> = {
    1: 'Top', 16: 'Bottom', 17: 'Pads', 18: 'Vias', 19: 'Unrouted', 20: 'Dimension',
    21: 'tPlace', 22: 'bPlace', 23: 'tOrigins', 24: 'bOrigins', 25: 'tNames', 26: 'bNames',
    27: 'tValues', 28: 'bValues', 29: 'tStop', 30: 'bStop', 31: 'tCream', 32: 'bCream',
    39: 'tKeepout', 40: 'bKeepout', 41: 'tRestrict', 42: 'bRestrict', 43: 'vRestrict',
    44: 'Drills', 45: 'Holes', 46: 'Milling', 47: 'Measures', 48: 'Document', 49: 'Reference',
    51: 'tDocu', 52: 'bDocu',
    91: 'Nets', 92: 'Busses', 93: 'Pins', 94: 'Symbols', 95: 'Names', 96: 'Values', 97: 'Info', 98: 'Guide',
};

const layerRank = (num: number): number => {
    if (LAYER_RANK[num] !== undefined) return LAYER_RANK[num];
    if (num >= 2 && num <= 15) return 20 + (16 - num);   // inner copper, bottom → top
    return 80;
};

const isCopperLayer = (num: number) => num >= 1 && num <= 16;

export interface EagleLayer { number: number; name: string; color: string; visible: boolean }

function readLayers(root: XmlNode): Map<number, EagleLayer> {
    const out = new Map<number, EagleLayer>();
    const block = findDeep(root, 'layers');
    for (const l of xKids(block, 'layer')) {
        const number = xNum(l, 'number', -1);
        if (number < 0) continue;
        out.set(number, {
            number,
            name: xAttr(l, 'name', LAYER_DEFAULT_NAME[number] || `Layer${number}`),
            color: PALETTE[xNum(l, 'color', 7) & 15],
            visible: xAttr(l, 'visible', 'yes') !== 'no',
        });
    }
    return out;
}

interface RotSpec { deg: number; mirror: boolean }

/** `R90`, `MR180`, `SR0`, `SMR270` — S (spin) only affects text readability. */
export function rotSpec(s: string | undefined): RotSpec {
    const m = /^s?(m?)r(-?[\d.]+)$/i.exec((s || 'R0').trim());
    if (!m) return { deg: 0, mirror: false };
    const deg = parseFloat(m[2]);
    return { deg: Number.isFinite(deg) ? deg : 0, mirror: m[1].toLowerCase() === 'm' };
}

/**
 * Midpoint of an EAGLE `curve` arc, in EAGLE's own y-up space.
 * `deg` is the included angle, positive counter-clockwise.
 */
export function curveMid(x1: number, y1: number, x2: number, y2: number, deg: number): [number, number] | null {
    if (!deg || Math.abs(deg) < 1e-9 || Math.abs(deg) >= 359.999) return null;
    const dx = x2 - x1, dy = y2 - y1;
    const d = Math.hypot(dx, dy);
    if (d < 1e-12) return null;
    const a = deg * Math.PI / 180;
    const R = (d / 2) / Math.sin(a / 2);
    const h = (d / 2) / Math.tan(a / 2);
    // Left normal of the chord; a positive (CCW) angle bulges left.
    const nx = -dy / d, ny = dx / d;
    return [(x1 + x2) / 2 + nx * (R - h), (y1 + y2) / 2 + ny * (R - h)];
}

/** Flatten a curved segment into a polyline, in whatever space it is given. */
function curvePoints(x1: number, y1: number, x2: number, y2: number, deg: number, steps = 24): number[] {
    const mid = curveMid(x1, y1, x2, y2, deg);
    if (!mid) return [x1, y1, x2, y2];
    const cx0 = x1, cy0 = y1;
    const out: number[] = [];
    // Quadratic through the three points is close enough at viewer scale and
    // avoids another circle solve here.
    for (let i = 0; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        const bx = 2 * mid[0] - (cx0 + x2) / 2;
        const by = 2 * mid[1] - (cy0 + y2) / 2;
        out.push(u * u * cx0 + 2 * u * t * bx + t * t * x2, u * u * cy0 + 2 * u * t * by + t * t * y2);
    }
    return out;
}

/**
 * EAGLE y-up → model y-down. Written as a helper rather than a bare `-` so a
 * coordinate of zero stays `0` instead of becoming `-0`, which compares unequal
 * to `0` and shows up in serialised output.
 */
const flipY = (v: number): number => (v === 0 ? 0 : -v);

type Align = { hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B' };

function alignOf(s: string): Align {
    const v = (s || 'bottom-left').toLowerCase();
    const hj: Align['hj'] = v.endsWith('-right') ? 'R' : v.endsWith('-center') || v === 'center' ? 'C' : 'L';
    const vj: Align['vj'] = v.startsWith('top') ? 'T' : v.startsWith('center') ? 'C' : 'B';
    return { hj, vj };
}

/** `>NAME` / `>VALUE` placeholders EAGLE substitutes at draw time. */
const PLACEHOLDER = /^>(NAME|VALUE|PART|GATE)$/i;

/* ------------------------------------------------------------------ pcb builder */

interface PcbBuilder {
    P: PcbDoc;
    lay: (name: string) => LayerBucket;
    line: (num: number, x1: number, y1: number, x2: number, y2: number, w: number) => void;
    mark: (x: number, y: number, isText?: boolean) => void;
    layerName: (num: number) => string;
}

function newPcbBuilder(name: string, layers: Map<number, EagleLayer>): PcbBuilder {
    const P: PcbDoc = {
        name, version: 0, host: 'EAGLE', page: '', thickness: 1.6,
        layers: [], cu: [], byLayer: new Map(), order: [],
        tracks: [], vias: [], pads: [], holes: [], fps: [], fpNodes: new Map(), zones: [],
        nets: new Map(), netUse: new Map(), title: {}, bbox: bbNew(), gbox: bbNew(), edge: bbNew(),
        ordOf: new Map(), colorOf: new Map(),
    };
    const layerName = (num: number) => layers.get(num)?.name || LAYER_DEFAULT_NAME[num] || `Layer${num}`;

    const lay = (nm: string): LayerBucket => {
        let L = P.byLayer.get(nm);
        if (!L) {
            L = { name: nm, lines: new Map(), arcs: [], circs: [], polys: [], texts: [], pads: [], vias: [], zones: [], n: 0 };
            P.byLayer.set(nm, L);
        }
        return L;
    };
    const mark = (x: number, y: number, isText = false) => {
        bbAdd(P.bbox, x, y);
        if (!isText) bbAdd(P.gbox, x, y);
    };
    const line = (num: number, x1: number, y1: number, x2: number, y2: number, w: number) => {
        const L = lay(layerName(num));
        let a = L.lines.get(w);
        if (!a) { a = []; L.lines.set(w, a); }
        a.push(x1, y1, x2, y2);
        L.n++;
        mark(x1, y1); mark(x2, y2);
        if (num === 20 || num === 46) { bbAdd(P.edge, x1, y1); bbAdd(P.edge, x2, y2); }
    };
    return { P, lay, line, mark, layerName };
}

function finishPcb(b: PcbBuilder, layers: Map<number, EagleLayer>): PcbDoc {
    const { P } = b;
    const used = new Map<string, number>();
    for (const [num, l] of layers) if (P.byLayer.has(l.name)) used.set(l.name, num);
    // Layers the file never declared (rare, but Eagle allows it).
    for (const nm of P.byLayer.keys()) if (!used.has(nm)) used.set(nm, 80);

    for (const [nm, num] of used) {
        P.ordOf.set(nm, num);
        P.colorOf.set(nm, layers.get(num)?.color || '#9aa4b0');
        P.layers.push({
            ord: num, name: nm, type: isCopperLayer(num) ? 'signal' : 'user', user: '',
            // Solder-stop and paste layers are normally switched off in EAGLE; the
            // file records that choice, so start from it rather than showing everything.
            hide: layers.get(num)?.visible === false,
        });
        if (isCopperLayer(num)) P.cu.push(nm);
    }
    P.cu.sort((a, b2) => (used.get(a) ?? 0) - (used.get(b2) ?? 0));
    P.order = [...P.byLayer.keys()].sort((a, b2) => layerRank(used.get(a) ?? 80) - layerRank(used.get(b2) ?? 80));
    if (!bbOk(P.bbox)) P.bbox = [0, 0, 100, 100];
    return P;
}

/* ------------------------------------------------------ package → board content */

interface Placement {
    /** Origin in board space (already y-down). */
    x: number;
    y: number;
    deg: number;
    mirror: boolean;
    ref: string;
    value: string;
    /** Absolute attribute overrides from a smashed element. */
    attrs: Map<string, XmlNode>;
}

/** Local package point (EAGLE y-up) → board point (y-down). */
function place(p: Placement, x: number, y: number): [number, number] {
    const lx = p.mirror ? flipY(x) : x;
    const q = rot(lx, flipY(y), p.deg);
    return [p.x + q[0], p.y + q[1]];
}

const placeLayer = (p: Placement, num: number) => (p.mirror ? (MIRROR_LAYER[num] ?? num) : num);

function addPackage(b: PcbBuilder, pkg: XmlNode, p: Placement, fp: Footprint | null): void {
    const bb = fp ? fp.bb : null;
    const mark = (x: number, y: number, isText = false) => {
        b.mark(x, y, isText);
        if (bb && !isText) bbAdd(bb, x, y);
    };

    for (const c of pkg.children) {
        const num = placeLayer(p, xNum(c, 'layer', 21));
        switch (c.tag) {
            case 'wire': {
                const w = xNum(c, 'width', 0.15) || 0.05;
                const curve = xNum(c, 'curve', 0);
                const pts = curve
                    ? curvePoints(xNum(c, 'x1', 0), xNum(c, 'y1', 0), xNum(c, 'x2', 0), xNum(c, 'y2', 0), curve)
                    : [xNum(c, 'x1', 0), xNum(c, 'y1', 0), xNum(c, 'x2', 0), xNum(c, 'y2', 0)];
                for (let i = 0; i + 3 < pts.length; i += 2) {
                    const a = place(p, pts[i], pts[i + 1]);
                    const q = place(p, pts[i + 2], pts[i + 3]);
                    mark(a[0], a[1]); mark(q[0], q[1]);
                    b.line(num, a[0], a[1], q[0], q[1], w);
                }
                break;
            }
            case 'rectangle': {
                const x1 = xNum(c, 'x1', 0), y1 = xNum(c, 'y1', 0), x2 = xNum(c, 'x2', 0), y2 = xNum(c, 'y2', 0);
                const own = rotSpec(xAttr(c, 'rot', 'R0')).deg;
                const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
                const hw = Math.abs(x2 - x1) / 2, hh = Math.abs(y2 - y1) / 2;
                const corners: Array<[number, number]> = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
                const pts: number[] = [];
                for (const [ox, oy] of corners) {
                    const r = own ? rot(ox, -oy, own) : [ox, -oy];
                    // `rot` works in y-down space; undo the flip before `place` reapplies it.
                    const q = place(p, cx + r[0], cy - r[1]);
                    pts.push(q[0], q[1]);
                    mark(q[0], q[1]);
                }
                const L = b.lay(b.layerName(num));
                L.polys.push({ pts, w: 0, fill: true });
                L.n++;
                break;
            }
            case 'circle': {
                const r = xNum(c, 'radius', 0);
                const w = xNum(c, 'width', 0.15);
                const q = place(p, xNum(c, 'x', 0), xNum(c, 'y', 0));
                mark(q[0] - r, q[1] - r); mark(q[0] + r, q[1] + r);
                const L = b.lay(b.layerName(num));
                // EAGLE fills a circle whose stroke width is zero.
                L.circs.push({ x: q[0], y: q[1], r, w: w || 0.05, fill: w === 0 });
                L.n++;
                break;
            }
            case 'polygon': {
                const pts = polygonPoints(c, (x, y) => place(p, x, y));
                if (pts.length < 6) break;
                for (let i = 0; i < pts.length; i += 2) mark(pts[i], pts[i + 1]);
                const L = b.lay(b.layerName(num));
                L.polys.push({ pts, w: xNum(c, 'width', 0), fill: true });
                L.n++;
                break;
            }
            case 'text': {
                const raw = c.text.trim();
                const key = PLACEHOLDER.exec(raw)?.[1]?.toUpperCase();
                if (key === 'NAME' && p.attrs.has('NAME')) break;   // smashed: drawn from the element
                if (key === 'VALUE' && p.attrs.has('VALUE')) break;
                const body = key === 'NAME' || key === 'PART' ? p.ref : key === 'VALUE' ? p.value : raw;
                if (!body) break;
                addPcbText(b, p, c, body, num, mark);
                break;
            }
            case 'smd': {
                const q = place(p, xNum(c, 'x', 0), xNum(c, 'y', 0));
                const own = rotSpec(xAttr(c, 'rot', 'R0')).deg;
                const roundness = xNum(c, 'roundness', 0);
                addPad(b, {
                    num: xAttr(c, 'name', ''), type: 'smd',
                    shape: roundness > 0 ? 'roundrect' : 'rect',
                    x: q[0], y: q[1], rot: p.deg + (p.mirror ? -own : own),
                    w: xNum(c, 'dx', 1), h: xNum(c, 'dy', 1),
                    drill: null, off: [0, 0], rr: roundness / 200,
                    layers: [b.layerName(num), b.layerName(num === 16 ? 32 : 31), b.layerName(num === 16 ? 30 : 29)],
                    net: 0, netName: '', fp: p.ref, fpName: fp?.name ?? '',
                    pinfn: '', pintype: '', i: 0, bb: [0, 0, 0, 0],
                }, fp, mark);
                break;
            }
            case 'pad': {
                const q = place(p, xNum(c, 'x', 0), xNum(c, 'y', 0));
                const own = rotSpec(xAttr(c, 'rot', 'R0')).deg;
                const drill = xNum(c, 'drill', 0.6);
                // EAGLE computes the annulus when `diameter` is absent.
                const dia = xNum(c, 'diameter', 0) || Math.max(drill + 0.5, drill * 1.6);
                const shape = xAttr(c, 'shape', 'round').toLowerCase();
                addPad(b, {
                    num: xAttr(c, 'name', ''), type: 'thru_hole',
                    shape: shape === 'square' ? 'rect' : shape === 'long' || shape === 'offset' ? 'oval' : 'circle',
                    x: q[0], y: q[1], rot: p.deg + (p.mirror ? -own : own),
                    w: shape === 'long' ? dia * 2 : dia, h: dia,
                    drill: { w: drill, h: drill, oval: false, off: [0, 0] },
                    off: [0, 0], rr: 0.25,
                    layers: [...allCopper(b), b.layerName(29), b.layerName(30)],
                    net: 0, netName: '', fp: p.ref, fpName: fp?.name ?? '',
                    pinfn: '', pintype: '', i: 0, bb: [0, 0, 0, 0],
                }, fp, mark);
                break;
            }
            case 'hole': {
                const q = place(p, xNum(c, 'x', 0), xNum(c, 'y', 0));
                const drill = xNum(c, 'drill', 1);
                b.P.holes.push({ x: q[0], y: q[1], w: drill, h: drill, oval: false, rot: 0, plated: false });
                mark(q[0] - drill / 2, q[1] - drill / 2);
                mark(q[0] + drill / 2, q[1] + drill / 2);
                break;
            }
            default:
                break;
        }
    }
}

const allCopper = (b: PcbBuilder): string[] => {
    const out: string[] = [];
    for (const [nm, num] of b.P.ordOf) if (isCopperLayer(num)) out.push(nm);
    return out.length ? out : [b.layerName(1), b.layerName(16)];
};

function addPad(b: PcbBuilder, pad: Pad, fp: Footprint | null, mark: (x: number, y: number) => void): void {
    pad.i = b.P.pads.length;
    const rad = Math.hypot(pad.w, pad.h) / 2;
    pad.bb = [pad.x - rad, pad.y - rad, pad.x + rad, pad.y + rad];
    mark(pad.bb[0], pad.bb[1]); mark(pad.bb[2], pad.bb[3]);
    b.P.pads.push(pad);
    for (const l of pad.layers) { const L = b.lay(l); L.pads.push(pad); L.n++; }
    if (pad.drill) {
        b.P.holes.push({
            x: pad.x, y: pad.y, w: pad.drill.w, h: pad.drill.h, oval: pad.drill.oval,
            rot: pad.rot, plated: true, pad,
        });
    }
    if (fp) fp.pads++;
}

function addPcbText(
    b: PcbBuilder, p: Placement, node: XmlNode, body: string, num: number,
    mark: (x: number, y: number, isText?: boolean) => void
): void {
    const q = place(p, xNum(node, 'x', 0), xNum(node, 'y', 0));
    const size = xNum(node, 'size', 1.27);
    const own = rotSpec(xAttr(node, 'rot', 'R0'));
    const al = alignOf(xAttr(node, 'align', 'bottom-left'));
    const T: PcbText = {
        t: body, x: q[0], y: q[1], h: size, w: size,
        rot: p.mirror ? p.deg - own.deg : p.deg + own.deg,
        mirror: p.mirror !== own.mirror,
        hj: al.hj, vj: al.vj, bold: false, italic: false, kind: 'user', ref: p.ref,
    };
    const t = textBB(body, q[0], q[1], size, size, T);
    mark(t[0], t[1], true); mark(t[2], t[3], true);
    const L = b.lay(b.layerName(num));
    L.texts.push(T);
    L.n++;
}

function polygonPoints(poly: XmlNode, xf: (x: number, y: number) => [number, number]): number[] {
    const verts = xKids(poly, 'vertex');
    const out: number[] = [];
    for (let i = 0; i < verts.length; i++) {
        const v = verts[i];
        const nx = verts[(i + 1) % verts.length];
        const curve = xNum(v, 'curve', 0);
        const x1 = xNum(v, 'x', 0), y1 = xNum(v, 'y', 0);
        if (!curve) {
            const q = xf(x1, y1);
            out.push(q[0], q[1]);
            continue;
        }
        const pts = curvePoints(x1, y1, xNum(nx, 'x', 0), xNum(nx, 'y', 0), curve, 16);
        // Drop the last point: the next vertex contributes it.
        for (let k = 0; k + 3 < pts.length; k += 2) {
            const q = xf(pts[k], pts[k + 1]);
            out.push(q[0], q[1]);
        }
    }
    return out;
}

/* --------------------------------------------------------------------- board */

const IDENTITY: Placement = { x: 0, y: 0, deg: 0, mirror: false, ref: '', value: '', attrs: new Map() };

/** libraryName → packageName → `<package>` */
function packageTable(scope: XmlNode | null): Map<string, Map<string, XmlNode>> {
    const out = new Map<string, Map<string, XmlNode>>();
    for (const lib of xKids(xKid(scope, 'libraries'), 'library')) {
        const byName = new Map<string, XmlNode>();
        for (const pkg of xKids(xKid(lib, 'packages'), 'package')) byName.set(xAttr(pkg, 'name'), pkg);
        out.set(xAttr(lib, 'name'), byName);
    }
    return out;
}

/**
 * Points the packages of one board may add up to, counted per placed element.
 * One shape is one point, a polygon is its vertices, and a curved edge is the
 * points it flattens to (SE-70).
 */
export const MAX_PACKAGE_SHAPES = 400_000;

/** Points a curved vertex of a polygon, and a curved wire, flatten to. */
const POLYGON_CURVE_POINTS = 16;
const WIRE_CURVE_POINTS = 25;

const packageWeights = new WeakMap<XmlNode, number>();

/**
 * What one placed element of `pkg` adds to the board: 1 for the part, then
 * the points of each child (a text by its length, too). Added up once per package, not once per element.
 */
function packageWeight(pkg: XmlNode): number {
    let w = packageWeights.get(pkg);
    if (w !== undefined) return w;
    w = 1;
    for (const c of pkg.children) {
        if (c.tag === 'polygon') {
            for (const v of xKids(c, 'vertex')) w += xNum(v, 'curve', 0) ? POLYGON_CURVE_POINTS : 1;
        } else if (c.tag === 'wire') {
            w += xNum(c, 'curve', 0) ? WIRE_CURVE_POINTS : 1;
        } else if (c.tag === 'text') {
            // Measured once per placement when the board is read, so its length counts (SE-70).
            w += 1 + textPoints(c.text);
        } else {
            w += 1;
        }
    }
    packageWeights.set(pkg, w);
    return w;
}

export function eagleBoard(root: XmlNode, name: string): PcbDoc {
    const layers = readLayers(root);
    const board = findDeep(root, 'board');
    const b = newPcbBuilder(name, layers);
    if (!board) return finishPcb(b, layers);

    const packages = packageTable(board);
    const plain = xKid(board, 'plain');
    if (plain) addPackage(b, plain, IDENTITY, null);

    // An element places every shape of its package, so the shapes of a board
    // are (elements x package shapes). They are charged here, per element, and
    // once the budget is spent the rest of the parts are listed without their
    // shapes (SD-37).
    const budget = new ExpansionBudget(MAX_PACKAGE_SHAPES);
    for (const el of xKids(xKid(board, 'elements'), 'element')) {
        const pkgName = xAttr(el, 'package');
        const pkg = packages.get(xAttr(el, 'library'))?.get(pkgName);
        const spec = rotSpec(xAttr(el, 'rot', 'R0'));
        const ref = xAttr(el, 'name');
        const value = xAttr(el, 'value');
        const attrs = new Map<string, XmlNode>();
        for (const a of xKids(el, 'attribute')) attrs.set(xAttr(a, 'name').toUpperCase(), a);

        const fp: Footprint = {
            name: pkgName, layer: spec.mirror ? b.layerName(16) : b.layerName(1),
            x: xNum(el, 'x', 0), y: flipY(xNum(el, 'y', 0)), rot: spec.deg,
            ref, value, descr: xAttr(el, 'library'), tags: '', attr: spec.mirror ? 'mirrored' : '',
            pads: 0, bb: bbNew(), path: '', i: b.P.fps.length, models: [],
        };
        bbAdd(fp.bb, fp.x, fp.y);

        const p: Placement = { x: fp.x, y: fp.y, deg: spec.deg, mirror: spec.mirror, ref, value, attrs };
        if (pkg && budget.take(packageWeight(pkg))) addPackage(b, pkg, p, fp);

        // A smashed element positions NAME / VALUE itself, in board coordinates.
        for (const [key, node] of attrs) {
            if (key !== 'NAME' && key !== 'VALUE') continue;
            const body = key === 'NAME' ? ref : value;
            if (!body || xAttr(node, 'display', 'value') === 'off') continue;
            const num = xNum(node, 'layer', key === 'NAME' ? 25 : 27);
            addPcbText(b, { ...IDENTITY, ref }, node, body, num, (x, y, isText) => {
                b.mark(x, y, isText);
                if (!isText) bbAdd(fp.bb, x, y);
            });
        }
        b.P.fps.push(fp);
    }

    if (budget.exhausted) b.P.clipped = true;

    const copperNames = () => {
        const out: Array<[string, number]> = [];
        for (const [nm, num] of b.P.ordOf) if (isCopperLayer(num)) out.push([nm, num]);
        return out;
    };

    let code = 0;
    for (const sig of xKids(xKid(board, 'signals'), 'signal')) {
        const netName = xAttr(sig, 'name');
        code += 1;
        b.P.nets.set(code, netName);
        const bump = () => b.P.netUse.set(code, (b.P.netUse.get(code) || 0) + 1);

        for (const c of sig.children) {
            if (c.tag === 'wire') {
                const num = xNum(c, 'layer', 1);
                const w = xNum(c, 'width', 0.2) || 0.05;
                const curve = xNum(c, 'curve', 0);
                const raw = curve
                    ? curvePoints(xNum(c, 'x1', 0), xNum(c, 'y1', 0), xNum(c, 'x2', 0), xNum(c, 'y2', 0), curve)
                    : [xNum(c, 'x1', 0), xNum(c, 'y1', 0), xNum(c, 'x2', 0), xNum(c, 'y2', 0)];
                for (let i = 0; i + 3 < raw.length; i += 2) {
                    const t: Track = {
                        x1: raw[i], y1: flipY(raw[i + 1]), x2: raw[i + 2], y2: flipY(raw[i + 3]),
                        w, layer: b.layerName(num), net: code, arc: !!curve,
                    };
                    b.P.tracks.push(t);
                    b.line(num, t.x1, t.y1, t.x2, t.y2, w);
                }
                bump();
            } else if (c.tag === 'via') {
                const drill = xNum(c, 'drill', 0.4);
                const size = xNum(c, 'diameter', 0) || Math.max(drill + 0.4, drill * 1.6);
                const extent = xAttr(c, 'extent', '1-16').split('-').map(v => parseInt(v, 10));
                const from = Number.isFinite(extent[0]) ? extent[0] : 1;
                const to = Number.isFinite(extent[1]) ? extent[1] : 16;
                const lo = Math.min(from, to), hi = Math.max(from, to);
                const names = copperNames().filter(([, n]) => n >= lo && n <= hi).map(([nm]) => nm);
                const via: Via = {
                    x: xNum(c, 'x', 0), y: flipY(xNum(c, 'y', 0)), size, drill,
                    layers: names.length ? names : [b.layerName(from), b.layerName(to)],
                    net: code, type: lo === 1 && hi === 16 ? 'through' : 'blind', i: b.P.vias.length,
                };
                b.P.vias.push(via);
                b.mark(via.x - size / 2, via.y - size / 2);
                b.mark(via.x + size / 2, via.y + size / 2);
                for (const nm of via.layers) { const L = b.lay(nm); L.vias.push(via); L.n++; }
                bump();
            } else if (c.tag === 'polygon') {
                const num = xNum(c, 'layer', 1);
                const pts = polygonPoints(c, (x, y) => [x, flipY(y)]);
                if (pts.length < 6) continue;
                for (let i = 0; i < pts.length; i += 2) b.mark(pts[i], pts[i + 1]);
                const z: Zone = {
                    net: code, netName, layers: [b.layerName(num)], keepout: false,
                    // EAGLE stores only the pour outline; the fill is a CAM-time
                    // result, so it is drawn as an outline rather than invented here.
                    outline: pts, fills: [], name: '', i: b.P.zones.length,
                };
                b.P.zones.push(z);
                const L = b.lay(b.layerName(num));
                L.zones.push(z);
                L.n++;
                bump();
            }
        }
    }

    return finishPcb(b, layers);
}

/* ------------------------------------------------------------------- symbols */

interface TextAnchor { x: number; y: number; size: number; rot: number; hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B' }
interface SymbolAnchors { name?: TextAnchor; value?: TextAnchor }

const PIN_LENGTH: Record<string, number> = { point: 0, short: 2.54, middle: 5.08, long: 7.62 };

/** One EAGLE `<symbol>` → a KiCad-shaped symbol (library space, y up). */
function eagleSymbol(node: XmlNode, name: string, prefix: string, padOf: Map<string, string> | null): {
    sym: KiSymbol;
    anchors: SymbolAnchors;
} {
    const items: SymItem[] = [];
    const pins: SymPin[] = [];
    const anchors: SymbolAnchors = {};

    for (const c of node.children) {
        switch (c.tag) {
            case 'wire': {
                const w = xNum(c, 'width', 0.15) || 0.1;
                const x1 = xNum(c, 'x1', 0), y1 = xNum(c, 'y1', 0);
                const x2 = xNum(c, 'x2', 0), y2 = xNum(c, 'y2', 0);
                const curve = xNum(c, 'curve', 0);
                const mid = curve ? curveMid(x1, y1, x2, y2, curve) : null;
                if (mid) items.push({ k: 'arc', sx: x1, sy: y1, mx: mid[0], my: mid[1], ex: x2, ey: y2, w, fill: 'N', unit: 0, conv: 0 });
                else items.push({ k: 'poly', pts: [x1, y1, x2, y2], w, fill: 'N', unit: 0, conv: 0 });
                break;
            }
            case 'rectangle':
                items.push({
                    k: 'rect', x1: xNum(c, 'x1', 0), y1: xNum(c, 'y1', 0),
                    x2: xNum(c, 'x2', 0), y2: xNum(c, 'y2', 0),
                    w: 0, fill: 'F', unit: 0, conv: 0,
                });
                break;
            case 'circle': {
                const w = xNum(c, 'width', 0.15);
                items.push({
                    k: 'circle', x: xNum(c, 'x', 0), y: xNum(c, 'y', 0), r: xNum(c, 'radius', 0.5),
                    // EAGLE fills a circle whose stroke width is zero.
                    w: w || 0.1, fill: w === 0 ? 'F' : 'N', unit: 0, conv: 0,
                });
                break;
            }
            case 'polygon': {
                const pts = polygonPoints(c, (x, y) => [x, y]);
                if (pts.length >= 6) items.push({ k: 'poly', pts, w: xNum(c, 'width', 0), fill: 'F', unit: 0, conv: 0 });
                break;
            }
            case 'text': {
                const raw = c.text.trim();
                const key = PLACEHOLDER.exec(raw)?.[1]?.toUpperCase();
                const al = alignOf(xAttr(c, 'align', 'bottom-left'));
                const anchor: TextAnchor = {
                    x: xNum(c, 'x', 0), y: xNum(c, 'y', 0), size: xNum(c, 'size', 1.778),
                    rot: rotSpec(xAttr(c, 'rot', 'R0')).deg, hj: al.hj, vj: al.vj,
                };
                if (key === 'NAME' || key === 'PART') { anchors.name = anchor; break; }
                if (key === 'VALUE') { anchors.value = anchor; break; }
                if (!raw) break;
                items.push({
                    k: 'text', t: raw, x: anchor.x, y: anchor.y, h: anchor.size, rot: anchor.rot,
                    italic: false, bold: false, hj: anchor.hj, vj: anchor.vj, unit: 0, conv: 0, w: 0,
                });
                break;
            }
            case 'pin': {
                const pinName = xAttr(c, 'name');
                const visible = xAttr(c, 'visible', 'both').toLowerCase();
                const fn = xAttr(c, 'function', 'none').toLowerCase();
                pins.push({
                    name: visible === 'pin' || visible === 'both' ? pinName : '',
                    num: (visible === 'pad' || visible === 'both') ? (padOf?.get(pinName) ?? '') : '',
                    x: xNum(c, 'x', 0), y: xNum(c, 'y', 0),
                    len: PIN_LENGTH[xAttr(c, 'length', 'long').toLowerCase()] ?? 7.62,
                    dir: angDir(rotSpec(xAttr(c, 'rot', 'R0')).deg),
                    numSize: 1.27, nameSize: 1.778,
                    unit: 0, conv: 0, etype: xAttr(c, 'direction', 'io'),
                    shape: fn === 'dot' ? 'inverted' : fn === 'clk' ? 'clock' : fn === 'dotclk' ? 'inverted clock' : 'line',
                    hidden: false,
                });
                break;
            }
            default:
                break;
        }
    }

    const fields: SymField[] = [];
    if (anchors.name) {
        fields.push({
            n: 0, name: 'Reference', t: prefix || 'U', x: anchors.name.x, y: anchors.name.y,
            h: anchors.name.size, rot: anchors.name.rot, vis: true,
            hj: anchors.name.hj, vj: anchors.name.vj, italic: false, bold: false,
        });
    }
    if (anchors.value) {
        fields.push({
            n: 1, name: 'Value', t: name, x: anchors.value.x, y: anchors.value.y,
            h: anchors.value.size, rot: anchors.value.rot, vis: true,
            hj: anchors.value.hj, vj: anchors.value.vj, italic: false, bold: false,
        });
    }

    const sym: KiSymbol = {
        name, ref: prefix || 'U',
        // EAGLE prints pin names inside the body; a non-zero offset is what puts
        // them there in the shared renderer.
        textOff: 0.762,
        drawNum: pins.some(p => p.num !== ''), drawName: true, units: 1, power: false,
        fields, items, pins, aliases: [], src: '',
    };
    return { sym, anchors };
}

/* ---------------------------------------------------------------- schematic */

interface PartInfo { library: string; deviceset: string; device: string; value: string }

interface ResolvedSymbol { key: string; anchors: SymbolAnchors }

/** Points the symbols of one schematic may add up to, charged per symbol built (SE-9). */
export const MAX_SCH_SYMBOL_POINTS = 400_000;
/** Characters of a symbol's name and variant that cost one point of that budget (SE-9). */
const NAME_CHARS_PER_POINT = 16;

/**
 * What a symbol is built from, counted before it is built: one per graphic,
 * the vertices of a polygon, and a curved vertex as the 16 points it becomes
 * (polygonPoints). The symbol itself costs at least 1, so even an empty one
 * counts against the number of symbols kept.
 */
function symbolWeight(sym: XmlNode): number {
    let w = 1;
    for (const c of sym.children) {
        if (c.tag === 'text') { w += 1 + textPoints(c.text); continue; }
        if (c.tag !== 'polygon') { w += 1; continue; }
        for (const v of xKids(c, 'vertex')) w += xNum(v, 'curve', 0) ? 16 : 1;
    }
    return w;
}

/** The first node of each name, as `.find` on the list would pick it. */
function firstByName(nodes: XmlNode[]): Map<string, XmlNode> {
    const out = new Map<string, XmlNode>();
    for (const n of nodes) {
        const name = xAttr(n, 'name');
        if (!out.has(name)) out.set(name, n);
    }
    return out;
}

interface LibraryInfo { symbols: Map<string, XmlNode>; devicesets: Map<string, XmlNode> }

interface DeviceSetInfo {
    prefix: string;
    gates: XmlNode[];
    gateByName: Map<string, XmlNode>;
    devices: Map<string, XmlNode>;
}

/**
 * Symbols are registered per device variant, not per symbol: the pad numbers a
 * pin shows come from the chosen device's `<connects>`, so two devices sharing
 * one symbol need two entries.
 *
 * Every lookup goes through a Map made once per library, deviceset or device
 * (a scan of the siblings, once per key, was keys x names), and a symbol is
 * charged to a budget by its points before it is built, so the file cannot
 * make the load build more than MAX_SCH_SYMBOL_POINTS of them (SE-9). Once
 * the budget is spent a part whose symbol is not built yet resolves to null
 * and is drawn as missing.
 */
function symbolResolver(scope: XmlNode | null, index: SymbolIndex, src: string) {
    const libs = new Map<string, XmlNode>();
    for (const lib of xKids(xKid(scope, 'libraries'), 'library')) libs.set(xAttr(lib, 'name'), lib);
    const libInfo = new Map<XmlNode, LibraryInfo>();
    const setInfo = new Map<XmlNode, DeviceSetInfo>();
    const padTables = new Map<XmlNode, Map<string, Map<string, string>>>();
    const weights = new Map<XmlNode, number>();
    const noPads = new Map<string, string>();
    const budget = new ExpansionBudget(MAX_SCH_SYMBOL_POINTS);
    // By part object, then by the gate name the instance wrote: the strings of
    // a long part never become a key again for each of its instances.
    const byPart = new Map<PartInfo, Map<string, ResolvedSymbol | null>>();
    // The symbols the budget refused to build, by their device variant. A
    // refused symbol stays null in the caches above, so this is what tells a
    // part left out by the budget from one whose symbol the file never had.
    const refusedVariants = new Set<string>();
    // By the device variant and the gate found: two parts that name the same
    // variant share one symbol.
    const byVariant = new Map<string, ResolvedSymbol>();

    const libraryOf = (lib: XmlNode): LibraryInfo => {
        let info = libInfo.get(lib);
        if (!info) {
            info = {
                symbols: firstByName(xKids(xKid(lib, 'symbols'), 'symbol')),
                devicesets: firstByName(xKids(xKid(lib, 'devicesets'), 'deviceset')),
            };
            libInfo.set(lib, info);
        }
        return info;
    };
    const deviceSetOf = (ds: XmlNode): DeviceSetInfo => {
        let info = setInfo.get(ds);
        if (!info) {
            const gates = xKids(xKid(ds, 'gates'), 'gate');
            info = {
                prefix: xAttr(ds, 'prefix', 'U'), gates, gateByName: firstByName(gates),
                devices: firstByName(xKids(xKid(ds, 'devices'), 'device')),
            };
            setInfo.set(ds, info);
        }
        return info;
    };
    /** gate → pin → pad, from the `<connects>` of one device, made once. */
    const padsOf = (device: XmlNode | undefined, gate: string): Map<string, string> => {
        if (!device) return noPads;
        let table = padTables.get(device);
        if (!table) {
            table = new Map();
            for (const cn of xKids(xKid(device, 'connects'), 'connect')) {
                const g = xAttr(cn, 'gate');
                let pads = table.get(g);
                if (!pads) { pads = new Map(); table.set(g, pads); }
                pads.set(xAttr(cn, 'pin'), xAttr(cn, 'pad'));
            }
            padTables.set(device, table);
        }
        return table.get(gate) ?? noPads;
    };

    const find = (part: PartInfo, gate: string, cached: Map<string, ResolvedSymbol | null>): ResolvedSymbol | null => {
        const lib = libs.get(part.library);
        const info = lib ? libraryOf(lib) : undefined;
        const ds = info?.devicesets.get(part.deviceset);
        const set = ds ? deviceSetOf(ds) : undefined;
        const gates = set?.gates ?? [];
        const gateNode = set?.gateByName.get(gate) ?? gates[0];
        // A gate name the device does not have falls back to its first gate.
        // The symbol is cached under the gate that was found, not the name the
        // file wrote: a name per part would build the same symbol once per
        // part (SD-37).
        const foundGate = xAttr(gateNode, 'name');
        const sameGate = foundGate === gate ? undefined : cached.get(foundGate);
        if (sameGate !== undefined) return sameGate;
        const done = (out: ResolvedSymbol | null) => { cached.set(foundGate, out); return out; };
        const symNode = info?.symbols.get(xAttr(gateNode, 'symbol'));
        if (!symNode) return done(null);

        const variant = `${part.library} ${part.deviceset} ${part.device} ${foundGate}`;
        const shared = byVariant.get(variant);
        if (shared) return done(shared);

        let weight = weights.get(symNode);
        if (weight === undefined) { weight = symbolWeight(symNode); weights.set(symNode, weight); }
        const base = `${part.library}:${part.deviceset}${part.device}`;
        const key = gates.length > 1 ? `${base}:${foundGate}` : base;
        // The variant and the key are new strings for each gate, and the index
        // keeps the key under several spellings; a long name on a device with
        // many gates is kept once per gate, so its length is charged too.
        if (!budget.take(weight + Math.ceil((variant.length + key.length) / NAME_CHARS_PER_POINT))) {
            refusedVariants.add(variant);
            return done(null);
        }
        const built = eagleSymbol(symNode, key, set?.prefix ?? 'U', padsOf(set?.devices.get(part.device), foundGate));
        built.sym.src = src;
        if (!index.syms.has(key)) symAdd(index, key, built.sym);
        const out: ResolvedSymbol = { key, anchors: built.anchors };
        byVariant.set(variant, out);
        return done(out);
    };

    /** The part's symbol was refused by the budget (call after resolve returned null). */
    const refused = (part: PartInfo, gate: string): boolean => {
        if (refusedVariants.size === 0) return false;
        const lib = libs.get(part.library);
        const ds = lib ? libraryOf(lib).devicesets.get(part.deviceset) : undefined;
        const gates = ds ? deviceSetOf(ds).gates : [];
        const found = xAttr((ds ? deviceSetOf(ds).gateByName.get(gate) : undefined) ?? gates[0], 'name');
        return refusedVariants.has(`${part.library} ${part.deviceset} ${part.device} ${found}`);
    };

    const resolve = (part: PartInfo, gate: string): ResolvedSymbol | null => {
        let cached = byPart.get(part);
        if (!cached) { cached = new Map(); byPart.set(part, cached); }
        const hit = cached.get(gate);
        if (hit !== undefined) return hit;
        const out = find(part, gate, cached);
        cached.set(gate, out);
        return out;
    };
    return { resolve, refused };
}

/** Wires of one `<segment>`, flattened and flipped into sheet space. */
function segmentWires(wires: XmlNode[], into: SchSeg[], bbox: BB): void {
    for (const w of wires) {
        const curve = xNum(w, 'curve', 0);
        const raw = curve
            ? curvePoints(xNum(w, 'x1', 0), xNum(w, 'y1', 0), xNum(w, 'x2', 0), xNum(w, 'y2', 0), curve)
            : [xNum(w, 'x1', 0), xNum(w, 'y1', 0), xNum(w, 'x2', 0), xNum(w, 'y2', 0)];
        for (let i = 0; i + 3 < raw.length; i += 2) {
            const o: SchSeg = { x1: raw[i], y1: flipY(raw[i + 1]), x2: raw[i + 2], y2: flipY(raw[i + 3]) };
            into.push(o);
            bbAdd(bbox, o.x1, o.y1);
            bbAdd(bbox, o.x2, o.y2);
        }
    }
}

function addPlain(D: SchDoc, plain: XmlNode): void {
    for (const c of plain.children) {
        if (c.tag === 'wire') {
            segmentWires([c], D.notes, D.bbox);
        } else if (c.tag === 'text') {
            const body = c.text.trim();
            if (!body) continue;
            const al = alignOf(xAttr(c, 'align', 'bottom-left'));
            const x = xNum(c, 'x', 0), y = flipY(xNum(c, 'y', 0));
            D.texts.push({
                t: body, x, y, rot: rotSpec(xAttr(c, 'rot', 'R0')).deg,
                h: xNum(c, 'size', 1.778), hj: al.hj, vj: al.vj,
            });
            bbAdd(D.bbox, x, y);
        } else if (c.tag === 'frame') {
            const x1 = xNum(c, 'x1', 0), y1 = flipY(xNum(c, 'y1', 0));
            const x2 = xNum(c, 'x2', 0), y2 = flipY(xNum(c, 'y2', 0));
            D.frame = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
            bbAdd(D.bbox, D.frame[0], D.frame[1]);
            bbAdd(D.bbox, D.frame[2], D.frame[3]);
        } else if (c.tag === 'rectangle') {
            const x1 = xNum(c, 'x1', 0), y1 = flipY(xNum(c, 'y1', 0));
            const x2 = xNum(c, 'x2', 0), y2 = flipY(xNum(c, 'y2', 0));
            const corners: Array<[number, number]> = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
            for (let i = 0; i < 4; i++) {
                const a = corners[i], z = corners[(i + 1) % 4];
                D.notes.push({ x1: a[0], y1: a[1], x2: z[0], y2: z[1] });
                bbAdd(D.bbox, a[0], a[1]);
            }
        } else if (c.tag === 'circle') {
            const cx = xNum(c, 'x', 0), cy = flipY(xNum(c, 'y', 0)), r = xNum(c, 'radius', 1);
            let prev: [number, number] = [cx + r, cy];
            for (let i = 1; i <= 24; i++) {
                const a = i / 24 * Math.PI * 2;
                const q: [number, number] = [cx + r * Math.cos(a), cy + r * Math.sin(a)];
                D.notes.push({ x1: prev[0], y1: prev[1], x2: q[0], y2: q[1] });
                prev = q;
            }
            bbAdd(D.bbox, cx - r, cy - r);
            bbAdd(D.bbox, cx + r, cy + r);
        }
    }
}

export function eagleSchematic(root: XmlNode, filename: string, index: SymbolIndex): SchDoc[] {
    const schematic = findDeep(root, 'schematic');
    if (!schematic) return [];
    const { resolve, refused } = symbolResolver(schematic, index, filename);

    const parts = new Map<string, PartInfo>();
    for (const p of xKids(xKid(schematic, 'parts'), 'part')) {
        parts.set(xAttr(p, 'name'), {
            library: xAttr(p, 'library'), deviceset: xAttr(p, 'deviceset'),
            device: xAttr(p, 'device'), value: xAttr(p, 'value'),
        });
    }

    const sheets = xKids(xKid(schematic, 'sheets'), 'sheet');
    return sheets.map((sheet, si) => {
        const D: SchDoc = {
            name: sheets.length > 1 ? `${filename} [${si + 1}/${sheets.length}]` : filename,
            fmt: 'sexpr', version: 0,
            paper: { w: 0, h: 0, name: 'EAGLE' }, title: {},
            wires: [], buses: [], notes: [], junctions: [], noconns: [], entries: [],
            labels: [], texts: [], comps: [], sheets: [], bbox: bbNew(), missing: new Set(),
            paperless: true,
        };
        const desc = xKid(sheet, 'description');
        if (desc && desc.text.trim()) D.title.title = desc.text.trim();

        const plain = xKid(sheet, 'plain');
        if (plain) addPlain(D, plain);

        for (const inst of xKids(xKid(sheet, 'instances'), 'instance')) {
            const partName = xAttr(inst, 'part');
            let part = parts.get(partName);
            if (!part) {
                // Kept, so the instances that name the same missing part share one.
                part = { library: '', deviceset: partName, device: '', value: '' };
                parts.set(partName, part);
            }
            const gateName = xAttr(inst, 'gate');
            const resolved = resolve(part, gateName);
            if (!resolved && refused(part, gateName)) D.loadClipped = true;
            const spec = rotSpec(xAttr(inst, 'rot', 'R0'));
            const c: SchComp = {
                lib: resolved?.key ?? `${part.library}:${part.deviceset}`,
                ref: partName, val: part.value, unit: 1, conv: 1,
                x: xNum(inst, 'x', 0), y: flipY(xNum(inst, 'y', 0)),
                m: symXform(spec.deg, spec.mirror ? 'y' : ''),
                fields: [], dnp: false, i: D.comps.length,
                mirror: spec.mirror ? 'y' : '',
            };

            const attrs = new Map<string, XmlNode>();
            for (const a of xKids(inst, 'attribute')) attrs.set(xAttr(a, 'name').toUpperCase(), a);
            const ang = Math.round(Math.atan2(-c.m[2], c.m[0]) * 180 / Math.PI);

            const pushField = (n: number, body: string, anchor?: TextAnchor, override?: XmlNode) => {
                if (!body) return;
                const label = n === 0 ? 'Reference' : 'Value';
                if (override) {
                    if (xAttr(override, 'display', 'value') === 'off') return;
                    const al = alignOf(xAttr(override, 'align', 'bottom-left'));
                    c.fields.push({
                        n, name: label, t: body,
                        x: xNum(override, 'x', 0), y: flipY(xNum(override, 'y', 0)),
                        rot: rotSpec(xAttr(override, 'rot', 'R0')).deg, h: xNum(override, 'size', 1.778),
                        vis: true, hj: al.hj, vj: al.vj, italic: false, bold: false,
                    });
                    return;
                }
                if (!anchor) return;
                // Symbol-space anchor → absolute sheet position through the placement matrix.
                const q = XP(c, anchor.x, anchor.y);
                c.fields.push({
                    n, name: label, t: body,
                    x: q[0], y: q[1], rot: ang + anchor.rot, h: anchor.size,
                    vis: true, hj: anchor.hj, vj: anchor.vj, italic: false, bold: false,
                });
            };
            pushField(0, partName, resolved?.anchors.name, attrs.get('NAME'));
            pushField(1, part.value, resolved?.anchors.value, attrs.get('VALUE'));

            D.comps.push(c);
            bbAdd(D.bbox, c.x, c.y);
        }

        for (const net of xKids(xKid(sheet, 'nets'), 'net')) {
            const netName = xAttr(net, 'name');
            for (const seg of xKids(net, 'segment')) {
                segmentWires(xKids(seg, 'wire'), D.wires, D.bbox);
                for (const j of xKids(seg, 'junction')) {
                    D.junctions.push({ x: xNum(j, 'x', 0), y: flipY(xNum(j, 'y', 0)), d: 1.016 });
                }
                for (const l of xKids(seg, 'label')) {
                    D.labels.push({
                        k: 'local', t: netName, x: xNum(l, 'x', 0), y: flipY(xNum(l, 'y', 0)),
                        rot: rotSpec(xAttr(l, 'rot', 'R0')).deg, h: xNum(l, 'size', 1.778),
                    });
                }
            }
        }

        for (const bus of xKids(xKid(sheet, 'busses'), 'bus')) {
            const busName = xAttr(bus, 'name');
            for (const seg of xKids(bus, 'segment')) {
                segmentWires(xKids(seg, 'wire'), D.buses, D.bbox);
                for (const l of xKids(seg, 'label')) {
                    D.labels.push({
                        k: 'global', t: busName, x: xNum(l, 'x', 0), y: flipY(xNum(l, 'y', 0)),
                        rot: rotSpec(xAttr(l, 'rot', 'R0')).deg, h: xNum(l, 'size', 1.778),
                    });
                }
            }
        }

        return D;
    });
}

/* ------------------------------------------------------------------- library */

export interface EaglePackage { name: string; pcb: PcbDoc }

export function eagleLibrary(root: XmlNode, filename: string, index: SymbolIndex): {
    symbols: KiSymbol[];
    packages: EaglePackage[];
} {
    const layers = readLayers(root);
    const lib = findDeep(root, 'library');
    const symbols: KiSymbol[] = [];
    const packages: EaglePackage[] = [];
    if (!lib) return { symbols, packages };

    // Reference prefixes live on the devicesets, not the symbols.
    const prefixOf = new Map<string, string>();
    for (const ds of xKids(xKid(lib, 'devicesets'), 'deviceset')) {
        for (const g of xKids(xKid(ds, 'gates'), 'gate')) prefixOf.set(xAttr(g, 'symbol'), xAttr(ds, 'prefix', 'U'));
    }

    for (const s of xKids(xKid(lib, 'symbols'), 'symbol')) {
        const name = xAttr(s, 'name');
        const built = eagleSymbol(s, name, prefixOf.get(name) || 'U', null);
        built.sym.src = filename;
        symAdd(index, name, built.sym);
        symbols.push(built.sym);
    }

    for (const pkg of xKids(xKid(lib, 'packages'), 'package')) {
        const name = xAttr(pkg, 'name');
        const b = newPcbBuilder(name, layers);
        const fp: Footprint = {
            name, layer: 'Top', x: 0, y: 0, rot: 0, ref: name, value: '',
            descr: (xKid(pkg, 'description')?.text ?? '').trim(), tags: '', attr: '',
            pads: 0, bb: bbNew(), path: '', i: 0, models: [],
        };
        addPackage(b, pkg, { ...IDENTITY, ref: name }, fp);
        b.P.fps.push(fp);
        b.P.isFp = true;
        packages.push({ name, pcb: finishPcb(b, layers) });
    }

    return { symbols, packages };
}

/* --------------------------------------------------------------------- entry */

export type EagleKind = 'schematic' | 'board' | 'library';

export interface EagleDoc {
    kind: EagleKind;
    version: string;
    index: SymbolIndex;
    pcb?: PcbDoc;
    sheets?: SchDoc[];
    symbols?: KiSymbol[];
    packages?: EaglePackage[];
}

export function parseEagle(src: string, filename: string): EagleDoc {
    return parseEagleTree(parseXml(src), filename);
}

/**
 * The converter proper, taken from an already-built node tree.
 *
 * `eagleBin.ts` decodes the pre-v6 binary format into the same tree, so both
 * file formats share every line below this point.
 */
export function parseEagleTree(root: XmlNode, filename: string): EagleDoc {
    if (root.tag !== 'eagle') throw new Error('not an EAGLE drawing');
    const version = xAttr(root, 'version', '?');
    const index = newSymbolIndex();

    if (findDeep(root, 'board')) {
        return { kind: 'board', version, index, pcb: eagleBoard(root, filename) };
    }
    if (findDeep(root, 'schematic')) {
        return { kind: 'schematic', version, index, sheets: eagleSchematic(root, filename, index) };
    }
    const { symbols, packages } = eagleLibrary(root, filename, index);
    return { kind: 'library', version, index, symbols, packages };
}

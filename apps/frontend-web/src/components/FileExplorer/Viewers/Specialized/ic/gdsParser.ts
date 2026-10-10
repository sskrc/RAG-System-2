// GDSII stream parser + hierarchy flattener (browser only, no backend work).

import { ExpansionBudget } from '../../Common/parseLimits';

export interface GdsElementBase { layer: number; dt: number; xy: number[] }
export interface GdsPoly extends GdsElementBase { type: 'poly' }
export interface GdsPath extends GdsElementBase { type: 'path'; width: number; pathtype: number }
export interface GdsText extends GdsElementBase { type: 'text'; text: string; mag: number; angle: number; mirror: boolean }
interface GdsRefBase { sname: string; xy: number[]; mag: number; angle: number; mirror: boolean; cols: number; rows: number }
export interface GdsSref extends GdsRefBase { type: 'sref' }
export interface GdsAref extends GdsRefBase { type: 'aref' }
export type GdsRef = GdsSref | GdsAref;
export type GdsElement = GdsPoly | GdsPath | GdsText | GdsRef;

/** Loose record used while a single element is being assembled from GDS records. */
interface ElementBuilder {
    type: string; layer?: number; dt?: number; xy?: number[]; width?: number; pathtype?: number;
    sname?: string; text?: string; mag?: number; angle?: number; mirror?: boolean; cols?: number; rows?: number;
}

export interface GdsCell { name: string; elements: GdsElement[] }
export interface GdsLibrary {
    name: string;
    uu: number;   // user units per DB unit
    dbu: number;  // DB unit in meters
    cells: Map<string, GdsCell>;
    order: string[];
}

const RT = {
    HEADER: 0, BGNLIB: 1, LIBNAME: 2, UNITS: 3, ENDLIB: 4, BGNSTR: 5, STRNAME: 6, ENDSTR: 7,
    BOUNDARY: 8, PATH: 9, SREF: 0x0a, AREF: 0x0b, TEXT: 0x0c, LAYER: 0x0d, DATATYPE: 0x0e, WIDTH: 0x0f,
    XY: 0x10, ENDEL: 0x11, SNAME: 0x12, COLROW: 0x13, NODE: 0x15, TEXTTYPE: 0x16, PRESENTATION: 0x17,
    STRING: 0x19, STRANS: 0x1a, MAG: 0x1b, ANGLE: 0x1c, PATHTYPE: 0x21, BOX: 0x2d, BOXTYPE: 0x2e,
} as const;

function real8(dv: DataView, off: number) {
    const b0 = dv.getUint8(off);
    const sign = (b0 & 0x80) ? -1 : 1;
    const exp = (b0 & 0x7f) - 64;
    let m = 0;
    for (let i = 1; i < 8; i++) m = m * 256 + dv.getUint8(off + i);
    return sign * m * Math.pow(2, 4 * exp - 56);
}

export function parseGDS(buf: ArrayBuffer): GdsLibrary {
    const dv = new DataView(buf);
    const lib: GdsLibrary = { name: '(unnamed)', uu: 1e-3, dbu: 1e-9, cells: new Map(), order: [] };
    let p = 0;
    let cell: GdsCell | null = null;
    let el: ElementBuilder | null = null;
    let sawHeader = false;
    while (p + 4 <= dv.byteLength) {
        const len = dv.getUint16(p);
        if (len < 4) break;
        const rt = dv.getUint8(p + 2);
        const s = p + 4;
        const n = len - 4;
        if (s + n > dv.byteLength) break;
        const str = () => {
            let t = '';
            for (let i = 0; i < n; i++) { const c = dv.getUint8(s + i); if (c) t += String.fromCharCode(c); }
            return t.trim();
        };
        const i2 = (k: number) => dv.getInt16(s + k * 2);
        const i4 = (k: number) => dv.getInt32(s + k * 4);
        switch (rt) {
            case RT.HEADER: sawHeader = true; break;
            case RT.LIBNAME: lib.name = str(); break;
            case RT.UNITS: if (n >= 16) { lib.uu = real8(dv, s); lib.dbu = real8(dv, s + 8); } break;
            case RT.BGNSTR: cell = { name: '', elements: [] }; break;
            case RT.STRNAME: if (cell) { cell.name = str(); lib.cells.set(cell.name, cell); lib.order.push(cell.name); } break;
            case RT.ENDSTR: cell = null; break;
            case RT.BOUNDARY:
            case RT.BOX: el = { type: 'poly', layer: 0, dt: 0, xy: [] }; break;
            case RT.PATH: el = { type: 'path', layer: 0, dt: 0, xy: [], width: 0, pathtype: 0 }; break;
            case RT.SREF: el = { type: 'sref', sname: '', xy: [], mag: 1, angle: 0, mirror: false, cols: 1, rows: 1 }; break;
            case RT.AREF: el = { type: 'aref', sname: '', xy: [], mag: 1, angle: 0, mirror: false, cols: 1, rows: 1 }; break;
            case RT.TEXT: el = { type: 'text', layer: 0, dt: 0, xy: [], text: '', mag: 1, angle: 0, mirror: false }; break;
            case RT.NODE: el = { type: 'skip' }; break;
            case RT.LAYER: if (el && n >= 2) el.layer = i2(0); break;
            case RT.DATATYPE: case RT.TEXTTYPE: case RT.BOXTYPE: if (el && n >= 2) el.dt = i2(0); break;
            case RT.WIDTH: if (el && n >= 4) el.width = i4(0); break;
            case RT.PATHTYPE: if (el && n >= 2) el.pathtype = i2(0); break;
            case RT.COLROW: if (el && n >= 4) { el.cols = i2(0); el.rows = i2(1); } break;
            case RT.SNAME: if (el) el.sname = str(); break;
            case RT.STRING: if (el) el.text = str(); break;
            case RT.STRANS: if (el && n >= 2) el.mirror = !!(i2(0) & 0x8000); break;
            case RT.MAG: if (el && n >= 8) el.mag = real8(dv, s); break;
            case RT.ANGLE: if (el && n >= 8) el.angle = real8(dv, s); break;
            case RT.XY: if (el) { const a: number[] = []; for (let k = 0; k < Math.floor(n / 4); k++) a.push(i4(k)); el.xy = a; } break;
            case RT.ENDEL:
                if (cell && el && el.type !== 'skip') cell.elements.push(el as unknown as GdsElement);
                el = null;
                break;
            case RT.ENDLIB: p = dv.byteLength; continue;
            default: break;
        }
        p += len;
    }
    if (!sawHeader && lib.cells.size === 0) throw new Error('Not a GDSII stream file');
    return lib;
}

/* affine [a,b,c,d,e,f]: x'=ax+cy+e, y'=bx+dy+f */
type Affine = [number, number, number, number, number, number];
const IDT: Affine = [1, 0, 0, 1, 0, 0];
function mul(T: Affine, M: Affine): Affine {
    return [
        T[0] * M[0] + T[2] * M[1], T[1] * M[0] + T[3] * M[1],
        T[0] * M[2] + T[2] * M[3], T[1] * M[2] + T[3] * M[3],
        T[0] * M[4] + T[2] * M[5] + T[4], T[1] * M[4] + T[3] * M[5] + T[5],
    ];
}
function refMat(x: number, y: number, angleDeg: number, mag: number, mirror: boolean): Affine {
    const th = angleDeg * Math.PI / 180;
    const c = Math.cos(th), s = Math.sin(th), my = mirror ? -1 : 1;
    return [mag * c, mag * s, -mag * my * s, mag * my * c, x, y];
}
const ap = (T: Affine, x: number, y: number): [number, number] => [T[0] * x + T[2] * y + T[4], T[1] * x + T[3] * y + T[5]];

export interface FlatShapeBase { layer: number; dt: number; x0: number; y0: number; x1: number; y1: number }
export interface FlatPoly extends FlatShapeBase { type: 'poly'; pts: number[] }
export interface FlatPath extends FlatShapeBase { type: 'path'; pts: number[]; width: number; pathtype: number }
export interface FlatText extends FlatShapeBase { type: 'text'; x: number; y: number; text: string }
export type FlatShape = FlatPoly | FlatPath | FlatText;

export const MAX_FLAT_SHAPES = 400000;
/**
 * Work allowed for one flatten: every cell instance entered and every element
 * looked at inside it. The shape ceiling above only counts output, so an AREF
 * of 32767 x 32767 onto an empty (or missing) cell produced nothing and was
 * never stopped - 232 bytes held the tab for good (PA-225).
 */
export const MAX_FLAT_WORK = 5_000_000;
/**
 * Points allowed in the flattened output, over all shapes. 5 million points
 * are 10 million numbers (about 80 MB); an ordinary large layout is well
 * under it, and it is what stops a big polygon placed thousands of times.
 */
export const MAX_FLAT_VERTICES = 5_000_000;
const MAX_FLAT_DEPTH = 25;

export interface FlatResult {
    shapes: FlatShape[];
    /** A limit (shapes, work or depth) cut the hierarchy short. */
    truncated: boolean;
}

/**
 * Cells that draw something, directly or through the cells they place. A
 * reference to anything else is skipped before it is expanded: it cannot add a
 * shape, however many times an array repeats it. Memoised per cell; a cell
 * still being decided when a cycle comes back to it counts as empty on that
 * path, which is what the walk does with a cycle anyway.
 */
function drawingCells(lib: GdsLibrary): (name: string) => boolean {
    const memo = new Map<string, boolean>();
    // The decision walks the chain of references on an explicit stack: a file
    // can chain thousands of distinct cells, and a recursive walk ran the JS
    // stack out before MAX_FLAT_DEPTH ever applied (SD-87).
    interface Frame { name: string; elements: GdsElement[]; next: number }
    const draws = (name: string): boolean => {
        const known = memo.get(name);
        if (known !== undefined) return known;
        const top = lib.cells.get(name);
        if (!top) return false;
        const busy = new Set<string>([name]);
        const stack: Frame[] = [{ name, elements: top.elements, next: 0 }];
        // The answer of the frame that was just closed, for its parent.
        let answer = false;
        let returning = false;
        while (stack.length > 0) {
            const f = stack[stack.length - 1];
            if (returning) {
                returning = false;
                if (!answer) f.next++;
            }
            let decided: boolean | null = null;
            let pushed = false;
            while (decided === null && !pushed && f.next < f.elements.length) {
                const e = f.elements[f.next];
                if (e.type === 'sref' || e.type === 'aref') {
                    if (e.xy.length < 2) { f.next++; continue; }
                    const k = memo.get(e.sname);
                    if (k === true) { decided = true; break; }
                    const c = lib.cells.get(e.sname);
                    // Known to draw nothing, missing, or still being decided
                    // further up (a cycle): empty on this path.
                    if (k === false || !c || busy.has(e.sname)) { f.next++; continue; }
                    busy.add(e.sname);
                    stack.push({ name: e.sname, elements: c.elements, next: 0 });
                    pushed = true;
                } else if (e.xy.length >= 2) {
                    decided = true;
                } else {
                    f.next++;
                }
            }
            if (pushed) continue;
            if (decided === null) decided = false;
            busy.delete(f.name);
            memo.set(f.name, decided);
            stack.pop();
            answer = decided;
            returning = true;
        }
        return answer;
    };
    return draws;
}

export function flattenGDS(lib: GdsLibrary, top: string): FlatResult {
    const out: FlatShape[] = [];
    const draws = drawingCells(lib);
    // The ancestor stack of the budget is what the old `stack` set was: it
    // stops a cell that places itself, not a cell placed twice.
    const budget = new ExpansionBudget(MAX_FLAT_WORK, MAX_FLAT_DEPTH);
    let full = false;
    let vertices = 0;
    const stop = () => full || budget.exhausted;
    function visit(name: string, T: Affine) {
        if (stop() || !draws(name)) return;
        budget.enter(name, () => walk(name, T));
    }
    function walk(name: string, T: Affine) {
        const c = lib.cells.get(name);
        if (!c) return;
        for (const e of c.elements) {
            // Every element looked at is charged, so a cell full of
            // references that are skipped still spends the budget.
            if (stop() || !budget.take()) return;
            if (e.type === 'sref' || e.type === 'aref') {
                if (e.xy.length < 2 || !draws(e.sname)) continue;
                if (e.type === 'sref') {
                    visit(e.sname, mul(T, refMat(e.xy[0], e.xy[1], e.angle, e.mag, e.mirror)));
                } else if (e.xy.length >= 6) {
                    const nc = Math.max(1, e.cols), nr = Math.max(1, e.rows);
                    // The whole array against what is left of the budget, before
                    // the loop: columns x rows is the file's number (up to
                    // 32767 x 32767), and each placement is also charged below.
                    if (!budget.fits(nc * nr)) return;
                    const x0 = e.xy[0], y0 = e.xy[1];
                    const cx = (e.xy[2] - x0) / nc, cy = (e.xy[3] - y0) / nc;
                    const rx = (e.xy[4] - x0) / nr, ry = (e.xy[5] - y0) / nr;
                    for (let i = 0; i < nc && !stop(); i++) {
                        for (let j = 0; j < nr && !stop(); j++) {
                            visit(e.sname, mul(T, refMat(x0 + i * cx + j * rx, y0 + i * cy + j * ry, e.angle, e.mag, e.mirror)));
                        }
                    }
                }
            } else {
                // The output's vertices are counted too: one XY record holds
                // 8191 points, so the shape ceiling alone let a few tens of
                // thousands of placements of one big polygon fill the heap (SD-34).
                if (vertices + e.xy.length / 2 > MAX_FLAT_VERTICES) { full = true; return; }
                const pts: number[] = [];
                let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
                for (let i = 0; i + 1 < e.xy.length; i += 2) {
                    const q = ap(T, e.xy[i], e.xy[i + 1]);
                    pts.push(q[0], q[1]);
                    if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
                    if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1];
                }
                if (pts.length < 2) continue;
                vertices += pts.length / 2;
                const sc = Math.hypot(T[0], T[1]) || 1;
                if (e.type === 'text') {
                    out.push({ type: 'text', layer: e.layer, dt: e.dt, x: pts[0], y: pts[1], text: e.text, x0: pts[0], y0: pts[1], x1: pts[0], y1: pts[1] });
                } else if (e.type === 'path') {
                    const h = e.width * sc / 2;
                    out.push({ type: 'path', layer: e.layer, dt: e.dt, pts, width: e.width * sc, pathtype: e.pathtype, x0: x0 - h, y0: y0 - h, x1: x1 + h, y1: y1 + h });
                } else {
                    out.push({ type: 'poly', layer: e.layer, dt: e.dt, pts, x0, y0, x1, y1 });
                }
                if (out.length >= MAX_FLAT_SHAPES) full = true;
            }
        }
    }
    visit(top, IDT);
    return { shapes: out, truncated: full || budget.truncated };
}

export const GDS_PALETTE = ['#4fc3f7', '#ff7043', '#9ccc65', '#ba68c8', '#ffd54f', '#4db6ac', '#f06292', '#7986cb',
    '#a1887f', '#90a4ae', '#e57373', '#81c784', '#64b5f6', '#ffb74d', '#4dd0e1', '#dce775'];

export interface GdsLayerInfo { key: string; layer: number; dt: number; n: number; color: string; on: boolean }

export const layerKey = (s: { layer: number; dt: number }) => `${s.layer}/${s.dt}`;

export function buildLayers(flat: FlatShape[], previous?: Map<string, GdsLayerInfo>): Map<string, GdsLayerInfo> {
    const m = new Map<string, GdsLayerInfo>();
    for (const s of flat) {
        const k = layerKey(s);
        let o = m.get(k);
        if (!o) {
            o = { key: k, layer: s.layer, dt: s.dt, n: 0, color: GDS_PALETTE[m.size % GDS_PALETTE.length], on: true };
            m.set(k, o);
        }
        o.n++;
    }
    if (previous) {
        for (const [k, o] of m) {
            const prev = previous.get(k);
            if (prev) { o.on = prev.on; o.color = prev.color; }
        }
    }
    return new Map([...m].sort((a, b) => a[1].layer - b[1].layer || a[1].dt - b[1].dt));
}

export function bucketShapes(flat: FlatShape[]): Map<string, FlatShape[]> {
    const buckets = new Map<string, FlatShape[]>();
    for (const sh of flat) {
        const k = layerKey(sh);
        let b = buckets.get(k);
        if (!b) { b = []; buckets.set(k, b); }
        b.push(sh);
    }
    return buckets;
}

export function bboxGDS(flat: FlatShape[]): [number, number, number, number] {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of flat) {
        if (s.type === 'text') {
            x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
            continue;
        }
        const w = s.type === 'path' ? (s.width || 0) / 2 : 0;
        for (let i = 0; i < s.pts.length; i += 2) {
            x0 = Math.min(x0, s.pts[i] - w); x1 = Math.max(x1, s.pts[i] + w);
            y0 = Math.min(y0, s.pts[i + 1] - w); y1 = Math.max(y1, s.pts[i + 1] + w);
        }
    }
    if (!Number.isFinite(x0)) return [0, 0, 100, 100];
    return [x0, y0, x1, y1];
}

/** Cells that are never referenced by another cell (candidate tops). */
export function topCells(lib: GdsLibrary): string[] {
    const ref = new Set<string>();
    for (const [, c] of lib.cells) for (const e of c.elements) if ((e.type === 'sref' || e.type === 'aref') && e.sname) ref.add(e.sname);
    return lib.order.filter(n => !ref.has(n) && !n.startsWith('$$$'));
}

export function pickDefaultTop(lib: GdsLibrary): string | null {
    const tops = topCells(lib);
    let best: string | null = tops[0] || lib.order[0] || null;
    let bn = -1;
    for (const t of tops) {
        const n = lib.cells.get(t)?.elements.length ?? 0;
        if (n > bn) { bn = n; best = t; }
    }
    return best;
}

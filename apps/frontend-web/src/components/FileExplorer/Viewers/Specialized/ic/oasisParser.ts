// OASIS (SEMI P39) layout stream reader, producing the same library the GDSII reader does so the layout viewer
// draws it unchanged. Geometry is rectangles, polygons, paths, trapezoids, circles and texts, placed cells and
// their repetitions; compressed blocks (CBLOCK) are inflated. Properties and extension records are skipped.
// Trapezoids and the compact trapezoids of types 16 to 23 are drawn from their bounding shape, not their exact slants.

import { inflateSync } from 'fflate';
import type { GdsCell, GdsElement, GdsLibrary } from './gdsParser';

const MAGIC = '%SEMI-OASIS\r\n';
/** Shapes one file may expand to, repetitions included. */
const MAX_SHAPES = 1_500_000;
const MAX_NESTING = 8;
const CIRCLE_POINTS = 24;

export function looksLikeOasis(bytes: Uint8Array): boolean {
    if (bytes.length < MAGIC.length) return false;
    for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) return false;
    return true;
}

class Reader {
    p = 0;
    readonly view: DataView;
    constructor(readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    get done() { return this.p >= this.bytes.length; }
    byte(): number {
        if (this.p >= this.bytes.length) throw new RangeError('end of data');
        return this.bytes[this.p++];
    }
    uint(): number {
        let v = 0;
        let scale = 1;
        for (let i = 0; i < 10; i++) {
            const b = this.byte();
            v += (b & 0x7f) * scale;
            if (!(b & 0x80)) return v;
            scale *= 128;
        }
        throw new RangeError('integer too long');
    }
    sint(): number {
        const first = this.byte();
        let v = (first >> 1) & 0x3f;
        let scale = 64;
        let b = first;
        while (b & 0x80) {
            b = this.byte();
            v += (b & 0x7f) * scale;
            scale *= 128;
        }
        return first & 1 ? -v : v;
    }
    real(): number {
        const type = this.uint();
        switch (type) {
            case 0: return this.uint();
            case 1: return -this.uint();
            case 2: return 1 / this.uint();
            case 3: return -1 / this.uint();
            case 4: { const n = this.uint(); return n / this.uint(); }
            case 5: { const n = this.uint(); return -n / this.uint(); }
            case 6: { this.need(4); const v = this.view.getFloat32(this.p, true); this.p += 4; return v; }
            case 7: { this.need(8); const v = this.view.getFloat64(this.p, true); this.p += 8; return v; }
            default: throw new RangeError('real type');
        }
    }
    need(n: number) { if (this.p + n > this.bytes.length) throw new RangeError('end of data'); }
    string(): string {
        const n = this.uint();
        this.need(n);
        const s = new TextDecoder('latin1').decode(this.bytes.subarray(this.p, this.p + n));
        this.p += n;
        return s;
    }
    skipString() { const n = this.uint(); this.need(n); this.p += n; }
    /** A g-delta: [dx, dy]. */
    gdelta(): [number, number] {
        const v = this.uint();
        if (v % 2 === 0) return direction(Math.floor(v / 2) % 8, Math.floor(v / 16));
        const dx = Math.floor(v / 4);
        return [Math.floor(v / 2) % 2 ? -dx : dx, this.sint()];
    }
}

const DIRECTIONS: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];
const direction = (dir: number, magnitude: number): [number, number] => [DIRECTIONS[dir][0] * magnitude, DIRECTIONS[dir][1] * magnitude];

/** A point list as the vertices after the first, relative to it: [x1, y1, x2, y2, …] starting from (0, 0). */
function pointList(r: Reader): number[] {
    const type = r.uint();
    const count = r.uint();
    if (count > 4_000_000) throw new RangeError('point list');
    const pts: number[] = [0, 0];
    let x = 0;
    let y = 0;
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < count; i++) {
        switch (type) {
            case 0: case 1: {
                const v = r.sint();
                if ((i % 2 === 0) === (type === 0)) x += v; else y += v;
                break;
            }
            case 2: { const v = r.uint(); [dx, dy] = direction(v % 4, Math.floor(v / 4)); x += dx; y += dy; break; }
            case 3: { const v = r.uint(); [dx, dy] = direction(v % 8, Math.floor(v / 8)); x += dx; y += dy; break; }
            case 4: { [dx, dy] = r.gdelta(); x += dx; y += dy; break; }
            case 5: { const [ax, ay] = r.gdelta(); dx += ax; dy += ay; x += dx; y += dy; break; }
            default: throw new RangeError('point list type');
        }
        pts.push(x, y);
    }
    return pts;
}

interface Repetition { offsets: [number, number][] }

function repetition(r: Reader, previous: Repetition | null): Repetition | null {
    const type = r.uint();
    const offsets: [number, number][] = [[0, 0]];
    const total = (a: number, b: number) => {
        if (a * b > MAX_SHAPES) throw new RangeError('repetition');
    };
    switch (type) {
        case 0: return previous;
        case 1: {
            const nx = r.uint() + 2; const ny = r.uint() + 2; const sx = r.uint(); const sy = r.uint();
            total(nx, ny);
            offsets.length = 0;
            for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) offsets.push([i * sx, j * sy]);
            break;
        }
        case 2: { const n = r.uint() + 2; const s = r.uint(); total(n, 1); offsets.length = 0; for (let i = 0; i < n; i++) offsets.push([i * s, 0]); break; }
        case 3: { const n = r.uint() + 2; const s = r.uint(); total(n, 1); offsets.length = 0; for (let i = 0; i < n; i++) offsets.push([0, i * s]); break; }
        case 4: case 5: case 6: case 7: {
            const n = r.uint() + 2;
            total(n, 1);
            const grid = type === 5 || type === 7 ? r.uint() : 1;
            let at = 0;
            offsets.length = 0;
            offsets.push([0, 0]);
            for (let i = 1; i < n; i++) {
                at += r.uint() * grid;
                offsets.push(type <= 5 ? [at, 0] : [0, at]);
            }
            break;
        }
        case 8: {
            const n = r.uint() + 2; const m = r.uint() + 2;
            total(n, m);
            const [ax, ay] = r.gdelta(); const [bx, by] = r.gdelta();
            offsets.length = 0;
            for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) offsets.push([i * ax + j * bx, i * ay + j * by]);
            break;
        }
        case 9: {
            const n = r.uint() + 2;
            total(n, 1);
            const [ax, ay] = r.gdelta();
            offsets.length = 0;
            for (let i = 0; i < n; i++) offsets.push([i * ax, i * ay]);
            break;
        }
        case 10: case 11: {
            const n = r.uint() + 2;
            total(n, 1);
            const grid = type === 11 ? r.uint() : 1;
            let x = 0;
            let y = 0;
            offsets.length = 0;
            offsets.push([0, 0]);
            for (let i = 1; i < n; i++) {
                const [dx, dy] = r.gdelta();
                x += dx * grid; y += dy * grid;
                offsets.push([x, y]);
            }
            break;
        }
        default: throw new RangeError('repetition type');
    }
    return { offsets };
}

/** The outline of a compact trapezoid of the types whose shape is a fixed polygon of width w and height h; null for the rest. */
function ctrapezoid(type: number, w: number, h: number): number[] | null {
    switch (type) {
        case 0: return [0, 0, w, 0, w - h, h, 0, h];
        case 1: return [0, 0, w - h, 0, w, h, 0, h];
        case 2: return [0, 0, w, 0, w, h, h, h];
        case 3: return [h, 0, w, 0, w, h, 0, h];
        case 4: return [0, 0, w - h, 0, w, h, h, h];
        case 5: return [h, 0, w, 0, w - h, h, 0, h];
        case 6: return [h, 0, w - h, 0, w, h, 0, h];
        case 7: return [0, 0, w, 0, w - h, h, h, h];
        case 8: return [0, 0, w, 0, 0, w];
        case 9: return [0, 0, w, 0, w, w];
        case 10: return [0, 0, w, w, 0, w];
        case 11: return [w, 0, w, w, 0, w];
        case 12: return [0, 0, w, 0, 0, h];
        case 13: return [0, 0, w, 0, w, h];
        case 14: return [0, 0, w, h, 0, h];
        case 15: return [w, 0, w, h, 0, h];
        case 25: return [0, 0, w, 0, w, w, 0, w];
        default: return [0, 0, w, 0, w, h, 0, h];
    }
}

interface PendingCell { name: string | null; ref: number | null; elements: GdsElement[] }

export function parseOasis(buf: ArrayBuffer): GdsLibrary {
    const bytes = new Uint8Array(buf);
    if (!looksLikeOasis(bytes)) throw new Error('Not an OASIS stream file');
    const root = new Reader(bytes);
    root.p = MAGIC.length;

    let unit = 1000;
    const cells: PendingCell[] = [];
    const cellNames = new Map<number, string>();
    const textStrings = new Map<number, string>();
    let cellNameCounter = 0;
    let textCounter = 0;
    let cell: PendingCell | null = null;
    let shapes = 0;

    // modal variables
    let layer = 0; let datatype = 0; let textLayer = 0; let textType = 0;
    let px = 0; let py = 0; let gx = 0; let gy = 0; let tx = 0; let ty = 0;
    let absolute = true;
    let rep: Repetition | null = null;
    let polygonPoints: number[] = [0, 0];
    let halfwidth = 0; let startExt = 0; let endExt = 0;
    let gw = 0; let gh = 0; let radius = 0; let textString = ''; let placementCell: string | number = '';

    const resetModal = () => {
        px = py = gx = gy = tx = ty = 0;
        rep = null;
    };
    const coord = (current: number, present: boolean, r: Reader): number => {
        if (!present) return current;
        const v = r.sint();
        return absolute ? v : current + v;
    };
    const emit = (build: (ox: number, oy: number) => GdsElement) => {
        const offsets = rep ? rep.offsets : [[0, 0] as [number, number]];
        for (const [ox, oy] of offsets) {
            if (shapes >= MAX_SHAPES || !cell) return;
            cell.elements.push(build(ox, oy));
            shapes++;
        }
    };
    const polygonAt = (pts: number[], x: number, y: number, l = layer, d = datatype) => emit((ox, oy) => {
        const xy: number[] = [];
        for (let i = 0; i < pts.length; i += 2) xy.push(pts[i] + x + ox, pts[i + 1] + y + oy);
        return { type: 'poly', layer: l, dt: d, xy };
    });

    const run = (r: Reader, nesting: number): boolean => {
        while (!r.done) {
            const id = r.uint();
            switch (id) {
                case 0: break;
                case 1: {
                    r.string();
                    const u = r.real();
                    if (u > 0) unit = u;
                    if (r.uint() === 0) for (let i = 0; i < 12; i++) r.uint();
                    break;
                }
                case 2: return true;
                case 3: { const n = r.string(); cellNames.set(cellNameCounter++, n); break; }
                case 4: { const n = r.string(); cellNames.set(r.uint(), n); break; }
                case 5: { const s = r.string(); textStrings.set(textCounter++, s); break; }
                case 6: { const s = r.string(); textStrings.set(r.uint(), s); break; }
                case 7: case 9: r.skipString(); break;
                case 8: case 10: r.skipString(); r.uint(); break;
                case 11: case 12: {
                    r.skipString();
                    for (let k = 0; k < 2; k++) {
                        const t = r.uint();
                        const count = t === 0 ? 0 : t === 4 ? 2 : 1;
                        for (let i = 0; i < count; i++) r.uint();
                    }
                    break;
                }
                case 13: case 14: {
                    cell = { name: null, ref: null, elements: [] };
                    if (id === 13) cell.ref = r.uint(); else cell.name = r.string();
                    cells.push(cell);
                    resetModal();
                    break;
                }
                case 15: absolute = true; break;
                case 16: absolute = false; break;
                case 17: case 18: {
                    const info = r.byte();
                    if (info & 0x80) { placementCell = info & 0x40 ? r.uint() : r.string(); }
                    let mag = 1;
                    let angle = 0;
                    if (id === 18) {
                        if (info & 0x04) mag = r.real();
                        if (info & 0x02) angle = r.real();
                    } else angle = ((info >> 1) & 3) * 90;
                    px = coord(px, !!(info & 0x20), r);
                    py = coord(py, !!(info & 0x10), r);
                    rep = info & 0x08 ? repetition(r, rep) : null;
                    const sname = typeof placementCell === 'number' ? `\u0000${placementCell}` : placementCell;
                    emit((ox, oy) => ({ type: 'sref', sname, xy: [px + ox, py + oy], mag, angle, mirror: !!(info & 1), cols: 1, rows: 1 }));
                    break;
                }
                case 19: {
                    const info = r.byte();
                    if (info & 0x40) textString = info & 0x20 ? `\u0000t${r.uint()}` : r.string();
                    if (info & 0x01) textLayer = r.uint();
                    if (info & 0x02) textType = r.uint();
                    tx = coord(tx, !!(info & 0x10), r);
                    ty = coord(ty, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    const text = textString;
                    emit((ox, oy) => ({ type: 'text', layer: textLayer, dt: textType, xy: [tx + ox, ty + oy], text, mag: 1, angle: 0, mirror: false }));
                    break;
                }
                case 20: {
                    const info = r.byte();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x40) gw = r.uint();
                    if (info & 0x80) gh = gw; else if (info & 0x20) gh = r.uint();
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    polygonAt([0, 0, gw, 0, gw, gh, 0, gh], gx, gy);
                    break;
                }
                case 21: {
                    const info = r.byte();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x20) polygonPoints = pointList(r);
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    polygonAt(polygonPoints, gx, gy);
                    break;
                }
                case 22: {
                    const info = r.byte();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x40) halfwidth = r.uint();
                    if (info & 0x80) {
                        const scheme = r.uint();
                        const part = (code: number, previous: number) => (code === 0 ? previous : code === 1 ? 0 : code === 2 ? halfwidth : r.sint());
                        startExt = part((scheme >> 2) & 3, startExt);
                        endExt = part(scheme & 3, endExt);
                    }
                    const pts = info & 0x20 ? pointList(r) : [0, 0];
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    const l = layer; const d = datatype; const w = halfwidth * 2;
                    emit((ox, oy) => {
                        const xy: number[] = [];
                        for (let i = 0; i < pts.length; i += 2) xy.push(pts[i] + gx + ox, pts[i + 1] + gy + oy);
                        return { type: 'path', layer: l, dt: d, xy, width: w, pathtype: startExt === halfwidth && endExt === halfwidth ? 2 : 0 };
                    });
                    break;
                }
                case 23: case 24: case 25: {
                    const info = r.byte();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x40) gw = r.uint();
                    if (info & 0x20) gh = r.uint();
                    const a = id === 25 ? 0 : r.sint();
                    const b = id === 23 || id === 25 ? r.sint() : 0;
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    const pts = info & 0x80
                        // vertical: the left and right sides are vertical, the offsets shift the bottom and top edges
                        ? [0, Math.max(0, -a), gw, Math.max(0, -b), gw, gh - Math.max(0, b), 0, gh - Math.max(0, a)]
                        // horizontal: the offsets shift the left and right sides
                        : [Math.max(0, -a), 0, gw - Math.max(0, b), 0, gw - Math.max(0, -b), gh, Math.max(0, a), gh];
                    polygonAt(pts, gx, gy);
                    break;
                }
                case 26: {
                    const info = r.byte();
                    let type = 0;
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x80) type = r.uint();
                    if (info & 0x40) gw = r.uint();
                    if (info & 0x20) gh = r.uint();
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    const pts = ctrapezoid(type, gw, gh);
                    if (pts) polygonAt(pts, gx, gy);
                    break;
                }
                case 27: {
                    const info = r.byte();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    if (info & 0x20) radius = r.uint();
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    const ring: number[] = [];
                    for (let i = 0; i < CIRCLE_POINTS && radius > 0; i++) {
                        const a = (Math.PI * 2 * i) / CIRCLE_POINTS;
                        ring.push(radius * Math.cos(a), radius * Math.sin(a));
                    }
                    if (ring.length > 0) polygonAt(ring, gx, gy);
                    break;
                }
                case 28: case 29: {
                    if (id === 28) {
                        const info = r.byte();
                        if (info & 0x04) { if (info & 0x02) r.uint(); else r.skipString(); }
                        if (!(info & 0x08)) {
                            let n = info >> 4;
                            if (n === 15) n = r.uint();
                            for (let i = 0; i < n; i++) {
                                const t = r.uint();
                                if (t <= 7) skipPropertyReal(r, t);
                                else if (t === 8) r.uint();
                                else if (t === 9) r.sint();
                                else if (t <= 12) r.skipString();
                                else r.uint();
                            }
                        }
                    }
                    break;
                }
                case 30: r.uint(); r.skipString(); break;
                case 31: r.uint(); r.skipString(); r.uint(); break;
                case 32: r.uint(); r.skipString(); break;
                case 33: {
                    const info = r.byte();
                    r.uint();
                    if (info & 0x01) layer = r.uint();
                    if (info & 0x02) datatype = r.uint();
                    r.skipString();
                    gx = coord(gx, !!(info & 0x10), r);
                    gy = coord(gy, !!(info & 0x08), r);
                    rep = info & 0x04 ? repetition(r, rep) : null;
                    break;
                }
                case 34: {
                    if (nesting >= MAX_NESTING) throw new RangeError('nesting');
                    const method = r.uint();
                    const size = r.uint();
                    const packed = r.uint();
                    r.need(packed);
                    const data = r.bytes.subarray(r.p, r.p + packed);
                    r.p += packed;
                    if (method !== 0) throw new RangeError('compression');
                    const inflated = inflateSync(data, { out: new Uint8Array(size) });
                    if (run(new Reader(inflated), nesting + 1)) return true;
                    break;
                }
                default: throw new RangeError(`record ${id}`);
            }
        }
        return false;
    };

    try {
        run(root, 0);
    } catch (e) {
        // keep what was read before a record that could not be read
        if (cells.length === 0) throw new Error(e instanceof Error ? e.message : String(e));
    }

    const lib: GdsLibrary = { name: 'OASIS', uu: 1 / unit, dbu: 1e-6 / unit, cells: new Map(), order: [] };
    const nameOf = (c: PendingCell) => c.name ?? cellNames.get(c.ref ?? -1) ?? `cell${c.ref}`;
    const resolve = (name: string): string => (name.startsWith('\u0000') ? cellNames.get(Number(name.slice(1))) ?? `cell${name.slice(1)}` : name);
    for (const c of cells) {
        const out: GdsCell = { name: nameOf(c), elements: c.elements };
        for (const e of out.elements) {
            if (e.type === 'sref' || e.type === 'aref') e.sname = resolve(e.sname);
            else if (e.type === 'text' && e.text.startsWith('\u0000t')) e.text = textStrings.get(Number(e.text.slice(2))) ?? '';
        }
        if (!lib.cells.has(out.name)) lib.order.push(out.name);
        lib.cells.set(out.name, out);
    }
    return lib;
}

function skipPropertyReal(r: Reader, type: number): void {
    switch (type) {
        case 0: case 1: r.uint(); break;
        case 2: case 3: r.uint(); break;
        case 4: case 5: r.uint(); r.uint(); break;
        case 6: r.need(4); r.p += 4; break;
        default: r.need(8); r.p += 8;
    }
}

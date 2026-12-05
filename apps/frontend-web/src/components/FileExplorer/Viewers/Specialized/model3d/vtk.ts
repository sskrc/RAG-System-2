import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, plainMesh, standardMaterial, type Model3dResult } from './build';
import { MODEL_COLOR } from './palette';
import { createScalarSet, type ColorTarget } from './scalars';
import { arraysOf, parseVtkXml, readDataArray, type VtkArray, type VtkDocument } from './vtkXml';

// VTK XML: .vtp (poly data), .vtu (unstructured grid), .vti (image data, the
// middle slice), .vtr / .vts (rectilinear / structured grids, their outside
// surface), and the multi-file .vtm / .pvd that name pieces next to them.

export interface VtkContext {
    /** Another file next to this one (a path as written in the file). */
    readSibling(path: string): Promise<ArrayBuffer>;
}

const MAX_FILES = 64;

interface Piece {
    points: Float32Array;
    /** Original id of each point when the piece keeps only some of the grid's points. */
    source: number[] | null;
    tris: number[];
    triCell: number[];
    lines: number[];
    lineCell: number[];
    verts: number[];
    vertCell: number[];
    pointArrays: VtkArray[];
    cellArrays: VtkArray[];
    flat: boolean;
    activePoint: string;
    activeCell: string;
}

const emptyPiece = (points: Float32Array, flat: boolean): Piece => ({
    points, source: null, tris: [], triCell: [], lines: [], lineCell: [], verts: [], vertCell: [],
    pointArrays: [], cellArrays: [], flat, activePoint: '', activeCell: '',
});

const child = (el: Element, name: string): Element | null =>
    Array.from(el.children).find((c) => c.localName === name) ?? null;

const children = (el: Element, name: string): Element[] => Array.from(el.children).filter((c) => c.localName === name);

function dataArrayNamed(doc: VtkDocument, container: Element | null, name: string): VtkArray | null {
    if (!container) return null;
    for (const c of Array.from(container.children)) {
        if (c.localName === 'DataArray' && c.getAttribute('Name') === name) return readDataArray(doc, c);
    }
    return null;
}

function attach(piece: Piece, doc: VtkDocument, el: Element): void {
    const pd = child(el, 'PointData');
    const cd = child(el, 'CellData');
    piece.pointArrays = arraysOf(doc, pd);
    piece.cellArrays = arraysOf(doc, cd);
    piece.activePoint = pd?.getAttribute('Scalars') ?? pd?.getAttribute('Vectors') ?? '';
    piece.activeCell = cd?.getAttribute('Scalars') ?? cd?.getAttribute('Vectors') ?? '';
}

function points(doc: VtkDocument, el: Element): Float32Array {
    const holder = child(el, 'Points');
    const arrays = arraysOf(doc, holder);
    const a = arrays[0];
    if (!a) return new Float32Array(0);
    const comps = a.components;
    const n = Math.floor(a.values.length / comps);
    if (n > MAX_POINTS) throw new Error('Too many points');
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        out[i * 3] = a.values[i * comps];
        out[i * 3 + 1] = comps > 1 ? a.values[i * comps + 1] : 0;
        out[i * 3 + 2] = comps > 2 ? a.values[i * comps + 2] : 0;
    }
    return out;
}

/** Cells of one category from a connectivity + offsets pair. */
function cellList(doc: VtkDocument, holder: Element | null): { ids: number[][] } {
    const conn = dataArrayNamed(doc, holder, 'connectivity');
    const offs = dataArrayNamed(doc, holder, 'offsets');
    const ids: number[][] = [];
    if (!conn || !offs) return { ids };
    let start = 0;
    for (let i = 0; i < offs.values.length; i++) {
        const end = offs.values[i];
        if (end < start || end > conn.values.length) break;
        ids.push(Array.from(conn.values.subarray(start, end)));
        start = end;
    }
    return { ids };
}

function addPolygon(piece: Piece, ids: number[], cell: number): void {
    for (let i = 1; i + 1 < ids.length; i++) {
        piece.tris.push(ids[0], ids[i], ids[i + 1]);
        piece.triCell.push(cell);
    }
}

function polyDataPiece(doc: VtkDocument, el: Element): Piece {
    const piece = emptyPiece(points(doc, el), false);
    attach(piece, doc, el);
    const count = piece.points.length / 3;
    let cell = 0;
    const ok = (ids: number[]) => ids.every((k) => k >= 0 && k < count);
    for (const c of cellList(doc, child(el, 'Verts')).ids) {
        if (ok(c)) for (const k of c) { piece.verts.push(k); piece.vertCell.push(cell); }
        cell++;
    }
    for (const c of cellList(doc, child(el, 'Lines')).ids) {
        if (ok(c)) for (let i = 0; i + 1 < c.length; i++) { piece.lines.push(c[i], c[i + 1]); piece.lineCell.push(cell); }
        cell++;
    }
    for (const c of cellList(doc, child(el, 'Strips')).ids) {
        if (ok(c)) for (let i = 0; i + 2 < c.length; i++) {
            piece.tris.push(...(i % 2 === 0 ? [c[i], c[i + 1], c[i + 2]] : [c[i + 1], c[i], c[i + 2]]));
            piece.triCell.push(cell);
        }
        cell++;
    }
    for (const c of cellList(doc, child(el, 'Polys')).ids) {
        if (ok(c)) addPolygon(piece, c, cell);
        cell++;
    }
    return piece;
}

const SOLID: Record<number, number[][]> = {
    10: [[0, 1, 2], [0, 1, 3], [1, 2, 3], [0, 2, 3]],
    12: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
    13: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]],
    14: [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4]],
};
const SOLID_ALIAS: Record<number, { as: number; keep: number; reorder?: number[] }> = {
    11: { as: 12, keep: 8, reorder: [0, 1, 3, 2, 4, 5, 7, 6] },
    24: { as: 10, keep: 4 }, 25: { as: 12, keep: 8 }, 26: { as: 13, keep: 6 }, 27: { as: 14, keep: 5 },
    29: { as: 12, keep: 8 }, 32: { as: 13, keep: 6 }, 33: { as: 14, keep: 5 },
};

function unstructuredPiece(doc: VtkDocument, el: Element): Piece {
    const piece = emptyPiece(points(doc, el), true);
    attach(piece, doc, el);
    const count = piece.points.length / 3;
    const cellsEl = child(el, 'Cells');
    const cells = cellList(doc, cellsEl).ids;
    const types = dataArrayNamed(doc, cellsEl, 'types');
    if (!types) return piece;
    const faces = new Map<string, { ids: number[]; cell: number; around: number[]; n: number }>();
    for (let c = 0; c < cells.length && c < types.values.length; c++) {
        let ids = cells[c];
        let type = types.values[c];
        if (!ids.every((k) => k >= 0 && k < count)) continue;
        const alias = SOLID_ALIAS[type];
        if (alias) {
            ids = (alias.reorder ?? ids.slice(0, alias.keep).map((_, i) => i)).map((i) => ids[i]);
            type = alias.as;
        }
        switch (type) {
            case 1: case 2: for (const k of ids) { piece.verts.push(k); piece.vertCell.push(c); } break;
            case 3: case 4: case 21:
                for (let i = 0; i + 1 < ids.length; i++) { piece.lines.push(ids[i], ids[i + 1]); piece.lineCell.push(c); }
                break;
            case 5: case 7: case 9: case 22: case 23: case 28:
                addPolygon(piece, type === 22 ? ids.slice(0, 3) : type === 23 || type === 28 ? ids.slice(0, 4) : ids, c);
                break;
            case 6:
                for (let i = 0; i + 2 < ids.length; i++) {
                    piece.tris.push(...(i % 2 === 0 ? [ids[i], ids[i + 1], ids[i + 2]] : [ids[i + 1], ids[i], ids[i + 2]]));
                    piece.triCell.push(c);
                }
                break;
            case 8: addPolygon(piece, [ids[0], ids[1], ids[3], ids[2]], c); break;
            default: {
                const table = SOLID[type];
                if (!table) break;
                for (const f of table) {
                    const key = f.map((i) => ids[i]).sort((a, b) => a - b).join(',');
                    const seen = faces.get(key);
                    if (seen) seen.n++;
                    else faces.set(key, { ids: f.map((i) => ids[i]), cell: c, around: ids, n: 1 });
                    if (faces.size > MAX_TRIANGLES) throw new Error('Mesh too large');
                }
            }
        }
    }
    const centre = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), fc = new THREE.Vector3();
    const get = (v: THREE.Vector3, k: number) => v.set(piece.points[k * 3], piece.points[k * 3 + 1], piece.points[k * 3 + 2]);
    for (const f of faces.values()) {
        if (f.n !== 1) continue;
        centre.set(0, 0, 0);
        for (const k of f.around) centre.add(get(a, k));
        centre.divideScalar(f.around.length);
        get(a, f.ids[0]); get(b, f.ids[1]); get(d, f.ids[2]);
        fc.copy(a).add(b).add(d).divideScalar(3);
        const flip = b.clone().sub(a).cross(d.clone().sub(a)).dot(fc.sub(centre)) < 0;
        addPolygon(piece, flip ? [...f.ids].reverse() : f.ids, f.cell);
    }
    return piece;
}

type Dims = [number, number, number];

function extentDims(el: Element, attr: string): { dims: Dims; lo: Dims } {
    const e = (el.getAttribute(attr) ?? '0 0 0 0 0 0').trim().split(/\s+/).map(Number);
    return {
        dims: [Math.max(1, e[1] - e[0] + 1), Math.max(1, e[3] - e[2] + 1), Math.max(1, e[5] - e[4] + 1)],
        lo: [e[0] || 0, e[2] || 0, e[4] || 0],
    };
}

/** The outside surface of a structured block (or its middle slice), as quads over the grid. */
function structuredPiece(dims: Dims, position: (i: number, j: number, k: number) => [number, number, number], slice: boolean): Piece {
    const [nx, ny, nz] = dims;
    if (nx * ny * nz > MAX_POINTS * 4) throw new Error('Grid too large');
    const remap = new Map<number, number>();
    const source: number[] = [];
    const out: number[] = [];
    const idOf = (i: number, j: number, k: number): number => {
        const id = i + nx * (j + ny * k);
        let r = remap.get(id);
        if (r === undefined) {
            r = source.length;
            remap.set(id, r);
            source.push(id);
            out.push(...position(i, j, k));
        }
        return r;
    };
    const piece = emptyPiece(new Float32Array(0), true);
    const cx = Math.max(nx - 1, 1), cy = Math.max(ny - 1, 1), cz = Math.max(nz - 1, 1);
    const n = [nx, ny, nz];
    const cellIndex = (i: number, j: number, k: number) => i + cx * (j + cy * k);
    for (let axis = 0; axis < 3; axis++) {
        const u = (axis + 1) % 3, v = (axis + 2) % 3;
        if (n[u] < 2 || n[v] < 2) continue;
        const sides = slice ? [Math.floor((n[axis] - 1) / 2)] : n[axis] === 1 ? [0] : [0, n[axis] - 1];
        if (slice && axis !== 2 && n[2] > 1) continue;
        for (const c of sides) {
            for (let cv = 0; cv < n[v] - 1; cv++) {
                for (let cu = 0; cu < n[u] - 1; cu++) {
                    const at = (pu: number, pv: number): [number, number, number] => {
                        const p = [0, 0, 0];
                        p[axis] = c; p[u] = pu; p[v] = pv;
                        return p as [number, number, number];
                    };
                    const ids = [at(cu, cv), at(cu + 1, cv), at(cu + 1, cv + 1), at(cu, cv + 1)].map((p) => idOf(p[0], p[1], p[2]));
                    const cell = [0, 0, 0];
                    cell[axis] = Math.min(c, n[axis] > 1 ? n[axis] - 2 : 0);
                    cell[u] = cu; cell[v] = cv;
                    const ci = cellIndex(Math.min(cell[0], cx - 1), Math.min(cell[1], cy - 1), Math.min(cell[2], cz - 1));
                    piece.tris.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
                    piece.triCell.push(ci, ci);
                    if (piece.tris.length / 3 > MAX_TRIANGLES) throw new Error('Grid too large');
                }
            }
        }
    }
    if (piece.tris.length === 0) {
        // a single line of points
        const axis = n.findIndex((v) => v > 1);
        for (let t = 0; t < (axis < 0 ? 1 : n[axis]); t++) {
            const p = [0, 0, 0];
            if (axis >= 0) p[axis] = t;
            const id = idOf(p[0], p[1], p[2]);
            piece.verts.push(id);
            piece.vertCell.push(0);
            if (t > 0) { piece.lines.push(id - 1, id); piece.lineCell.push(0); }
        }
    }
    piece.points = Float32Array.from(out);
    piece.source = source;
    return piece;
}

function imageOrGridPiece(doc: VtkDocument, root: Element, piece: Element): Piece {
    const kind = root.localName;
    const { dims } = extentDims(piece, 'Extent');
    let position: (i: number, j: number, k: number) => [number, number, number];
    if (kind === 'ImageData') {
        const origin = (root.getAttribute('Origin') ?? '0 0 0').trim().split(/\s+/).map(Number);
        const spacing = (root.getAttribute('Spacing') ?? '1 1 1').trim().split(/\s+/).map(Number);
        const lo = extentDims(piece, 'Extent').lo;
        position = (i, j, k) => [
            (origin[0] || 0) + (lo[0] + i) * (spacing[0] ?? 1),
            (origin[1] || 0) + (lo[1] + j) * (spacing[1] ?? 1),
            (origin[2] || 0) + (lo[2] + k) * (spacing[2] ?? 1),
        ];
    } else if (kind === 'RectilinearGrid') {
        const coords = arraysOf(doc, child(piece, 'Coordinates'));
        const [cx, cy, cz] = [0, 1, 2].map((a) => coords[a]?.values ?? new Float64Array([0]));
        position = (i, j, k) => [cx[i] ?? 0, cy[j] ?? 0, cz[k] ?? 0];
    } else {
        const pts = points(doc, piece);
        position = (i, j, k) => {
            const id = (i + dims[0] * (j + dims[1] * k)) * 3;
            return [pts[id] ?? 0, pts[id + 1] ?? 0, pts[id + 2] ?? 0];
        };
    }
    const out = structuredPiece(dims, position, kind === 'ImageData' && dims[0] > 1 && dims[1] > 1 && dims[2] > 1);
    attach(out, doc, piece);
    return out;
}

function piecesOf(doc: VtkDocument): Piece[] {
    const root = child(doc.root, doc.type);
    if (!root) throw new Error(`No ${doc.type} element`);
    const pieces = children(root, 'Piece');
    const list = pieces.length > 0 ? pieces : [root];
    const out: Piece[] = [];
    for (const piece of list) {
        if (doc.type === 'PolyData') out.push(polyDataPiece(doc, piece));
        else if (doc.type === 'UnstructuredGrid') out.push(unstructuredPiece(doc, piece));
        else if (doc.type === 'ImageData' || doc.type === 'RectilinearGrid' || doc.type === 'StructuredGrid') out.push(imageOrGridPiece(doc, root, piece));
        else throw new Error(`Unsupported VTK type ${doc.type}`);
    }
    return out;
}

/** One number per point of the output, from a point array or by averaging a cell array over the cells at each point. */
function perPoint(piece: Piece, array: VtkArray, cell: boolean): Float32Array {
    const n = piece.points.length / 3;
    const comps = array.components;
    const value = (i: number): number => {
        if (comps === 1) return array.values[i];
        let s = 0;
        for (let c = 0; c < comps; c++) s += array.values[i * comps + c] ** 2;
        return Math.sqrt(s);
    };
    const out = new Float32Array(n);
    if (!cell) {
        for (let k = 0; k < n; k++) out[k] = value(piece.source ? piece.source[k] : k);
        return out;
    }
    const sum = new Float64Array(n);
    const hits = new Uint32Array(n);
    const add = (ids: number[], owners: number[], per: number) => {
        for (let i = 0; i < ids.length; i++) {
            const cellId = owners[Math.floor(i / per)];
            if (cellId * comps >= array.values.length) continue;
            sum[ids[i]] += value(cellId);
            hits[ids[i]]++;
        }
    };
    add(piece.tris, piece.triCell, 3);
    add(piece.lines, piece.lineCell, 2);
    add(piece.verts, piece.vertCell, 1);
    for (let k = 0; k < n; k++) out[k] = hits[k] > 0 ? sum[k] / hits[k] : NaN;
    return out;
}

function build(pieces: Piece[], into: THREE.Group, targets: ColorTarget[]): string {
    let initial = '';
    for (const piece of pieces) {
        const values = new Map<string, Float32Array>();
        for (const a of piece.pointArrays) values.set(a.name, perPoint(piece, a, false));
        for (const a of piece.cellArrays) values.set(values.has(a.name) ? `${a.name} (cell)` : a.name, perPoint(piece, a, true));
        if (!initial) initial = piece.activePoint || piece.activeCell || '';
        const objects: ColorTarget['object'][] = [];
        if (piece.tris.length > 0) {
            const mesh = plainMesh(piece.points, piece.tris, standardMaterial(MODEL_COLOR, { flatShading: piece.flat }));
            objects.push(mesh);
        }
        if (piece.lines.length > 0) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(piece.points, 3));
            geometry.setIndex(piece.lines);
            objects.push(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: MODEL_COLOR })));
        }
        if (piece.verts.length > 0) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(piece.points, 3));
            geometry.setIndex(piece.verts);
            objects.push(new THREE.Points(geometry, new THREE.PointsMaterial({ color: MODEL_COLOR, size: 0.02 })));
        }
        for (const object of objects) {
            into.add(object);
            targets.push({ object, values });
        }
    }
    return initial;
}

interface Reference { file: string; order: number }

/** The files a .vtm names (in order, through nested blocks) or a .pvd (the first time step). */
function references(doc: VtkDocument): string[] {
    const files: Reference[] = [];
    const walk = (el: Element) => {
        for (const c of Array.from(el.children)) {
            if (c.localName === 'DataSet') {
                const file = c.getAttribute('file');
                if (file) files.push({ file, order: Number(c.getAttribute('timestep') ?? 0) || 0 });
            }
            walk(c);
        }
    };
    walk(doc.root);
    if (doc.type === 'Collection') {
        const first = Math.min(...files.map((f) => f.order));
        return files.filter((f) => f.order === first).map((f) => f.file);
    }
    return files.map((f) => f.file);
}

export async function parseVtk(buffer: ArrayBuffer, ctx: VtkContext): Promise<Model3dResult> {
    const group = new THREE.Group();
    const targets: ColorTarget[] = [];
    let initial = '';
    let files = 0;
    let firstError: unknown;
    const load = async (bytes: Uint8Array, depth: number): Promise<void> => {
        const doc = parseVtkXml(bytes);
        if (doc.type === 'vtkMultiBlockDataSet' || doc.type === 'Collection') {
            if (depth > 3) return;
            for (const ref of references(doc)) {
                if (++files > MAX_FILES) return;
                try {
                    await load(new Uint8Array(await ctx.readSibling(ref)), depth + 1);
                } catch (error) {
                    firstError ??= error;
                }
            }
            return;
        }
        const first = build(piecesOf(doc), group, targets);
        if (!initial) initial = first;
    };
    await load(new Uint8Array(buffer), 0);
    if (group.children.length === 0) throw firstError ?? new Error('No drawable cells in the file');
    const scalars = createScalarSet(targets, initial);
    return { object: group, scalars: scalars ?? undefined };
}

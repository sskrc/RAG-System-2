import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, groupedMesh, latin1, standardMaterial, type Model3dResult } from './build';
import { CAE_EDGE_COLOR } from './caePalette';
import { TAG_COLORS } from './palette';

// Finite-element meshes: Fluent `.cas` (ASCII), Universal `.unv`, Abaqus / CalculiX `.inp` and Nastran `.bdf`.
// Only the geometry is read (nodes and elements, grouped by zone, set, property or type); loads, boundary
// conditions and results are not. Solid elements are drawn by the faces that belong to one element only,
// with their edges over them; higher-order elements by their corner nodes.

type Kind = 'line' | 'tri' | 'quad' | 'tet' | 'pyramid' | 'prism' | 'hex' | 'poly';
interface Element { kind: Kind; nodes: number[]; group: number }
interface Raw { coords: Map<number, [number, number, number]>; elements: Element[] }

const SOLID_FACES: Record<'tet' | 'pyramid' | 'prism' | 'hex', number[][]> = {
    tet: [[0, 1, 2], [0, 1, 3], [1, 2, 3], [0, 2, 3]],
    hex: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
    prism: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]],
    pyramid: [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4]],
};
const CORNERS: Record<Exclude<Kind, 'poly'>, number> = { line: 2, tri: 3, quad: 4, tet: 4, pyramid: 5, prism: 6, hex: 8 };

const MAX_ELEMENTS = 3_000_000;

const lines = (text: string): string[] => text.split(/\r?\n/);

/** A group name seen the first time gets the next number. */
class Groups {
    private readonly ids = new Map<string, number>();
    of(name: string): number {
        let id = this.ids.get(name);
        if (id === undefined) { id = this.ids.size; this.ids.set(name, id); }
        return id;
    }
}

// ───────────────────────────── Abaqus / CalculiX .inp ─────────────────────────────

const ABAQUS_KINDS: [RegExp, Kind][] = [
    [/^(C3D4|C3D10|DC3D4|DC3D10|DCC3D4|COH3D4|F3D4)/, 'tet'],
    [/^(C3D8|C3D20|C3D27|DC3D8|DC3D20|DCC3D8|SC8|COH3D8|F3D8)/, 'hex'],
    [/^(C3D6|C3D15|DC3D6|DC3D15|SC6|COH3D6|F3D6)/, 'prism'],
    [/^C3D5/, 'pyramid'],
    [/^(S3|STRI|M3D3|R3D3|CPS3|CPE3|CPEG3|CAX3|DC2D3|DS3|AC2D3|CPS6|CPE6|CAX6|STRI65)/, 'tri'],
    [/^(S4|S8|S9|SAX|M3D4|M3D8|M3D9|R3D4|CPS4|CPS8|CPE4|CPE8|CAX4|CAX8|DC2D4|DC2D8|DS4|DS8|CPEG4|CPEG8|AC2D4|AC2D8)/, 'quad'],
    [/^(T3D|B31|B32|B21|B22|TRUSS|BEAM|CONN3D2|CONN2D2|SPRING2|DASHPOT2|SPRINGA|DASHPOTA|R2D2|RB2D2|RB3D2)/, 'line'],
];

function parseAbaqus(text: string): Raw {
    const coords = new Map<number, [number, number, number]>();
    const elements: Element[] = [];
    const groups = new Groups();
    let mode: 'node' | 'element' | null = null;
    let kind: Kind | null = null;
    let group = 0;
    // `*Part` blocks restart the numbering: the nodes of each are kept apart by an offset in the id.
    let scope = 0;
    const key = (id: number) => scope * 2 ** 28 + id;
    let carry: number[] = [];
    for (const raw of lines(text)) {
        const line = raw.trim();
        if (!line || line.startsWith('**')) continue;
        if (line[0] === '*') {
            carry = [];
            const parts = line.slice(1).split(',').map((s) => s.trim());
            const word = parts[0].toLowerCase().replace(/\s+/g, ' ');
            mode = null;
            if (word === 'part') scope++;
            else if (word === 'node') mode = 'node';
            else if (word === 'element') {
                mode = 'element';
                const type = parts.find((p) => /^type\s*=/i.test(p))?.split('=')[1]?.trim().toUpperCase() ?? '';
                kind = ABAQUS_KINDS.find(([re]) => re.test(type))?.[1] ?? null;
                const set = parts.find((p) => /^elset\s*=/i.test(p))?.split('=')[1]?.trim();
                group = groups.of(set ?? type);
            }
            continue;
        }
        if (mode === 'node') {
            const f = line.split(',').map(Number);
            if (f.length >= 3 && Number.isFinite(f[0]) && coords.size < MAX_POINTS) coords.set(key(f[0]), [f[1] || 0, f[2] || 0, f[3] || 0]);
        } else if (mode === 'element' && kind) {
            const trailing = line.endsWith(',');
            const f = line.split(',').filter((s) => s.trim() !== '').map(Number);
            carry.push(...f);
            if (trailing) continue;
            const [, ...nodes] = carry;
            carry = [];
            if (nodes.length >= CORNERS[kind as Exclude<Kind, 'poly'>] && elements.length < MAX_ELEMENTS) {
                elements.push({ kind, nodes: nodes.slice(0, CORNERS[kind as Exclude<Kind, 'poly'>]).map(key), group });
            }
        }
    }
    return { coords, elements };
}

// ───────────────────────────── Nastran .bdf ─────────────────────────────

const NASTRAN_CARDS: Record<string, { kind: Kind; first: number; corners: number }> = {
    CQUAD4: { kind: 'quad', first: 2, corners: 4 }, CQUADR: { kind: 'quad', first: 2, corners: 4 }, CQUAD8: { kind: 'quad', first: 2, corners: 4 },
    CQUAD: { kind: 'quad', first: 2, corners: 4 }, CSHEAR: { kind: 'quad', first: 2, corners: 4 },
    CTRIA3: { kind: 'tri', first: 2, corners: 3 }, CTRIAR: { kind: 'tri', first: 2, corners: 3 }, CTRIA6: { kind: 'tri', first: 2, corners: 3 },
    CTETRA: { kind: 'tet', first: 2, corners: 4 }, CHEXA: { kind: 'hex', first: 2, corners: 8 },
    CPENTA: { kind: 'prism', first: 2, corners: 6 }, CPYRAM: { kind: 'pyramid', first: 2, corners: 5 },
    CBAR: { kind: 'line', first: 2, corners: 2 }, CBEAM: { kind: 'line', first: 2, corners: 2 }, CROD: { kind: 'line', first: 2, corners: 2 },
    CBUSH: { kind: 'line', first: 2, corners: 2 }, CONROD: { kind: 'line', first: 1, corners: 2 }, CTUBE: { kind: 'line', first: 2, corners: 2 },
};

/** A Nastran number: reals may drop the E (`2.9+7`, `1.-3`). */
const nastranNumber = (s: string): number => {
    const t = s.trim();
    if (!t) return NaN;
    return Number(t.replace(/^([+-]?\d*\.?\d*)([+-]\d+)$/, '$1e$2'));
};

function parseNastran(text: string): Raw {
    const coords = new Map<number, [number, number, number]>();
    const elements: Element[] = [];
    const all = lines(text);
    let start = all.findIndex((l) => /^\s*BEGIN\s+BULK/i.test(l));
    start = start < 0 ? 0 : start + 1;
    let card: { name: string; fields: string[] } | null = null;
    const finish = () => {
        if (!card) return;
        const { name, fields } = card;
        card = null;
        if (name === 'GRID') {
            const id = nastranNumber(fields[0]);
            if (Number.isFinite(id) && coords.size < MAX_POINTS) coords.set(id, [nastranNumber(fields[2]) || 0, nastranNumber(fields[3]) || 0, nastranNumber(fields[4]) || 0]);
            return;
        }
        const spec = NASTRAN_CARDS[name];
        if (!spec || elements.length >= MAX_ELEMENTS) return;
        const nodes = fields.slice(spec.first, spec.first + spec.corners).map(nastranNumber);
        if (nodes.length === spec.corners && nodes.every((n) => Number.isFinite(n) && n > 0)) {
            elements.push({ kind: spec.kind, nodes, group: spec.first === 2 ? nastranNumber(fields[1]) || 0 : 0 });
        }
    };
    for (let i = start; i < all.length; i++) {
        const line = all[i];
        if (!line || line[0] === '$') continue;
        if (/^ENDDATA/i.test(line)) break;
        const free = line.includes(',');
        const fieldsOf = (l: string, skip: number, large: boolean): string[] => {
            if (free) return l.split(',').slice(skip === 0 ? 1 : 1).map((s) => s.trim());
            const out: string[] = [];
            const width = large ? 16 : 8;
            const count = large ? 4 : 8;
            for (let k = 0; k < count; k++) out.push(l.slice(8 + k * width, 8 + (k + 1) * width).trim());
            return out;
        };
        if (/^[A-Za-z]/.test(line)) {
            finish();
            const name = (free ? line.split(',')[0] : line.slice(0, 8)).trim().toUpperCase();
            const large = name.endsWith('*');
            card = { name: name.replace('*', ''), fields: fieldsOf(line, 0, large) };
        } else if (card) {
            const large = line[0] === '*';
            card.fields.push(...fieldsOf(line, 1, large));
        }
    }
    finish();
    return { coords, elements };
}

// ───────────────────────────── Universal .unv ─────────────────────────────

const UNV_KINDS: Record<number, Kind> = {
    11: 'line', 21: 'line', 22: 'line', 23: 'line', 24: 'line',
    41: 'tri', 42: 'tri', 91: 'tri', 92: 'tri', 44: 'quad', 45: 'quad', 94: 'quad', 95: 'quad',
    111: 'tet', 118: 'tet', 112: 'prism', 113: 'prism', 115: 'hex', 116: 'hex',
};
const UNV_BEAMS = new Set([11, 21, 22, 23, 24]);

function parseUnv(text: string): Raw {
    const coords = new Map<number, [number, number, number]>();
    const elements: Element[] = [];
    const all = lines(text);
    const num = (s: string) => Number(s.replace(/[dD]/, 'e'));
    let i = 0;
    while (i < all.length) {
        if (all[i].trim() !== '-1') { i++; continue; }
        const set = Number(all[i + 1]?.trim());
        i += 2;
        if (set === 2411 || set === 781) {
            while (i < all.length && all[i].trim() !== '-1') {
                const head = all[i].trim().split(/\s+/).map(Number);
                const xyz = (all[i + 1] ?? '').trim().split(/\s+/).map(num);
                if (xyz.length >= 3 && coords.size < MAX_POINTS) coords.set(head[0], [xyz[0], xyz[1], xyz[2]]);
                i += 2;
            }
        } else if (set === 2412) {
            while (i < all.length && all[i].trim() !== '-1') {
                const head = all[i].trim().split(/\s+/).map(Number);
                const fe = head[1];
                const total = head[5];
                i++;
                if (UNV_BEAMS.has(fe)) i++;
                const nodes: number[] = [];
                while (nodes.length < total && i < all.length && all[i].trim() !== '-1') {
                    nodes.push(...all[i].trim().split(/\s+/).map(Number));
                    i++;
                }
                const kind = UNV_KINDS[fe];
                if (kind && elements.length < MAX_ELEMENTS) elements.push({ kind, nodes: nodes.slice(0, CORNERS[kind as Exclude<Kind, 'poly'>]), group: head[2] || 0 });
            }
        } else {
            while (i < all.length && all[i].trim() !== '-1') i++;
        }
        i++;
    }
    return { coords, elements };
}

// ───────────────────────────── Fluent .cas (ASCII) ─────────────────────────────

function parseFluent(text: string): Raw {
    if (/^\(\s*(2010|3010|2013|3013|2012|3012)\s/m.test(text)) throw new Error('BINARY_FLUENT');
    const coords = new Map<number, [number, number, number]>();
    const faces: { nodes: number[]; boundary: boolean; zone: number }[] = [];
    const all = lines(text);
    let dimension = 3;
    const hexOf = (s: string) => parseInt(s, 16);
    for (let i = 0; i < all.length; i++) {
        const line = all[i];
        const dim = /^\(2\s+(\d)\)/.exec(line);
        if (dim) { dimension = Number(dim[1]); continue; }
        const head = /^\((10|13)\s+\(([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)(?:\s+([0-9a-fA-F]+))?\)\s*\(?\s*$/.exec(line);
        if (!head) continue;
        const section = head[1];
        const zone = hexOf(head[2]);
        const first = hexOf(head[3]);
        const last = hexOf(head[4]);
        if (zone === 0) continue;
        const sub = hexOf(head[6] ?? '0');
        let n = first;
        for (i++; i < all.length; i++) {
            const row = all[i].trim();
            if (row.startsWith(')')) break;
            if (!row) continue;
            if (section === '10') {
                const v = row.replace(/[()]/g, '').split(/\s+/).map(Number);
                if (n <= last && coords.size < MAX_POINTS && v.length >= 2) coords.set(n, [v[0], v[1], dimension === 3 ? v[2] || 0 : 0]);
                n++;
            } else {
                const v = row.replace(/[()]/g, '').split(/\s+/).map(hexOf);
                const count = sub === 0 ? v[0] : sub;
                const at = sub === 0 ? 1 : 0;
                const nodes = v.slice(at, at + count);
                const c0 = v[at + count];
                const c1 = v[at + count + 1];
                if (nodes.length === count && faces.length < MAX_ELEMENTS) faces.push({ nodes, boundary: c0 === 0 || c1 === 0, zone });
                n++;
            }
        }
    }
    const boundary = faces.filter((f) => f.boundary);
    const drawn = dimension === 3 && boundary.length > 0 ? boundary : faces;
    const elements: Element[] = drawn.map((f) => ({
        kind: f.nodes.length === 2 ? 'line' : f.nodes.length === 3 ? 'tri' : f.nodes.length === 4 ? 'quad' : 'poly',
        nodes: f.nodes,
        group: f.zone,
    }));
    return { coords, elements };
}

// ───────────────────────────── the scene ─────────────────────────────

function build(raw: Raw): THREE.Object3D {
    const index = new Map<number, number>();
    const positions: number[] = [];
    const point = (id: number): number => {
        let k = index.get(id);
        if (k === undefined) {
            const c = raw.coords.get(id);
            if (!c) return -1;
            k = positions.length / 3;
            positions.push(c[0], c[1], c[2]);
            index.set(id, k);
        }
        return k;
    };
    const tris: number[] = [];
    const triGroup: number[] = [];
    const edges: number[] = [];
    const edgeSeen = new Set<number>();
    const edge = (a: number, b: number) => {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const k = lo * 4_294_967_296 + hi;
        if (edgeSeen.has(k)) return;
        edgeSeen.add(k);
        edges.push(lo, hi);
    };
    const polygon = (ids: number[], group: number) => {
        for (let k = 1; k + 1 < ids.length; k++) { tris.push(ids[0], ids[k], ids[k + 1]); triGroup.push(group); }
        for (let k = 0; k < ids.length; k++) edge(ids[k], ids[(k + 1) % ids.length]);
    };
    const faceCount = new Map<string, { ids: number[]; group: number; n: number }>();
    let missing = 0;
    for (const el of raw.elements) {
        const ids = el.nodes.map(point);
        if (ids.some((c) => c < 0)) { missing++; continue; }
        if (el.kind === 'line') edge(ids[0], ids[1]);
        else if (el.kind === 'tri' || el.kind === 'quad' || el.kind === 'poly') polygon(ids, el.group);
        else {
            for (const f of SOLID_FACES[el.kind]) {
                const face = f.map((k) => ids[k]);
                const key = [...face].sort((a, b) => a - b).join(',');
                const seen = faceCount.get(key);
                if (seen) seen.n++;
                else faceCount.set(key, { ids: face, group: el.group, n: 1 });
                if (faceCount.size > MAX_TRIANGLES) throw new Error('Mesh too large');
            }
        }
    }
    for (const f of faceCount.values()) if (f.n === 1) polygon(f.ids, f.group);
    if (positions.length === 0 || (tris.length === 0 && edges.length === 0)) throw new Error(missing > 0 ? 'No element refers to a node that is defined' : 'No elements read');

    const group = new THREE.Group();
    if (tris.length > 0) {
        const distinct = [...new Set(triGroup)].sort((x, y) => x - y);
        const at = new Map(distinct.map((g, i) => [g, i]));
        const materials = distinct.length > 1
            ? distinct.map((_, i) => standardMaterial(TAG_COLORS[i % TAG_COLORS.length], { flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
            : [standardMaterial(undefined, { flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })];
        group.add(groupedMesh(positions, tris, triGroup.map((g) => at.get(g) ?? 0), materials));
    }
    if (edges.length > 0) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
        geometry.setIndex(edges);
        group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: CAE_EDGE_COLOR, transparent: true, opacity: tris.length > 0 ? 0.45 : 1 })));
    }
    return group;
}

/** The mesh of a `.cas`, `.unv`, `.inp` or `.bdf` as a scene object. */
export function loadCaeMesh(ext: string, buffer: ArrayBuffer): Model3dResult {
    const text = latin1(new Uint8Array(buffer));
    switch (ext) {
        case 'cas': return { object: build(parseFluent(text)) };
        case 'unv': return { object: build(parseUnv(text)) };
        case 'inp': return { object: build(parseAbaqus(text)) };
        case 'bdf': return { object: build(parseNastran(text)) };
        default: throw new Error(`Unsupported format: .${ext}`);
    }
}

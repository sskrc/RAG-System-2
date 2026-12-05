import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, groupedMesh, standardMaterial, latin1 } from './build';
import { TAG_COLORS } from './palette';

// Gmsh .msh: format 2.x and 4.x, ASCII and binary. The surface elements are
// drawn; for volume meshes, the outside faces of the volumes (the faces that
// belong to one element only).

/** Corner count and kind of the element types read (higher-order ones by their corners). */
const TYPES: Record<number, { nodes: number; kind: 'line' | 'tri' | 'quad' | 'tet' | 'hex' | 'prism' | 'pyramid' | 'point'; corners: number }> = {
    1: { nodes: 2, kind: 'line', corners: 2 }, 2: { nodes: 3, kind: 'tri', corners: 3 }, 3: { nodes: 4, kind: 'quad', corners: 4 },
    4: { nodes: 4, kind: 'tet', corners: 4 }, 5: { nodes: 8, kind: 'hex', corners: 8 }, 6: { nodes: 6, kind: 'prism', corners: 6 },
    7: { nodes: 5, kind: 'pyramid', corners: 5 }, 8: { nodes: 3, kind: 'line', corners: 2 }, 9: { nodes: 6, kind: 'tri', corners: 3 },
    10: { nodes: 9, kind: 'quad', corners: 4 }, 11: { nodes: 10, kind: 'tet', corners: 4 }, 12: { nodes: 27, kind: 'hex', corners: 8 },
    13: { nodes: 18, kind: 'prism', corners: 6 }, 14: { nodes: 14, kind: 'pyramid', corners: 5 }, 15: { nodes: 1, kind: 'point', corners: 1 },
    16: { nodes: 8, kind: 'quad', corners: 4 }, 17: { nodes: 20, kind: 'hex', corners: 8 }, 18: { nodes: 15, kind: 'prism', corners: 6 },
    19: { nodes: 13, kind: 'pyramid', corners: 5 }, 21: { nodes: 10, kind: 'tri', corners: 3 }, 26: { nodes: 4, kind: 'line', corners: 2 },
    36: { nodes: 16, kind: 'quad', corners: 4 }, 29: { nodes: 20, kind: 'tet', corners: 4 }, 92: { nodes: 64, kind: 'hex', corners: 8 },
};

const SOLID_FACES: Record<string, number[][]> = {
    tet: [[0, 1, 2], [0, 1, 3], [1, 2, 3], [0, 2, 3]],
    hex: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
    prism: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]],
    pyramid: [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4]],
};

interface Element { type: number; tag: number; nodes: number[] }

class Cursor {
    pos: number;
    view: DataView;
    constructor(readonly bytes: Uint8Array, start: number, readonly little: boolean) {
        this.pos = start;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    i32() { const v = this.view.getInt32(this.pos, this.little); this.pos += 4; return v; }
    u64() { const v = Number(this.view.getBigUint64(this.pos, this.little)); this.pos += 8; return v; }
    f64() { const v = this.view.getFloat64(this.pos, this.little); this.pos += 8; return v; }
    need(n: number) { if (this.pos + n > this.bytes.length) throw new Error('Truncated Gmsh file'); }
}

interface Parsed { coords: Map<number, [number, number, number]>; elements: Element[] }

function findSection(bytes: Uint8Array, name: string, from: number): number {
    const needle = new TextEncoder().encode(name);
    outer: for (let i = from; i + needle.length <= bytes.length; i++) {
        if (bytes[i] !== 36) continue; // $
        for (let k = 1; k < needle.length; k++) if (bytes[i + k] !== needle[k]) continue outer;
        return i;
    }
    return -1;
}

function lineEnd(bytes: Uint8Array, at: number): number {
    while (at < bytes.length && bytes[at] !== 10) at++;
    return at;
}

function parseFile(bytes: Uint8Array): Parsed {
    const headEnd = findSection(bytes, '$EndMeshFormat', 0);
    if (findSection(bytes, '$MeshFormat', 0) < 0 || headEnd < 0) throw new Error('Not a Gmsh mesh');
    const headLine = latin1(bytes.subarray(0, headEnd)).split(/\r?\n/).filter((l) => l && !l.startsWith('$'))[0] ?? '';
    const [versionText, fileType] = headLine.trim().split(/\s+/);
    const version = parseFloat(versionText);
    const binary = fileType === '1';
    let little = true;
    if (binary) {
        const probe = new DataView(bytes.buffer, bytes.byteOffset + lineEnd(bytes, lineEnd(bytes, findSection(bytes, '$MeshFormat', 0)) + 1) + 1, 4);
        little = probe.getInt32(0, true) === 1;
    }
    const nodesAt = findSection(bytes, '$Nodes', 0);
    const elementsAt = findSection(bytes, '$Elements', 0);
    if (nodesAt < 0 || elementsAt < 0) throw new Error('No nodes or elements');
    const coords = new Map<number, [number, number, number]>();
    const elements: Element[] = [];

    if (!binary) {
        const text = latin1(bytes);
        const section = (name: string) => {
            const s = text.indexOf(`$${name}`);
            const e = text.indexOf(`$End${name}`, s);
            return text.slice(text.indexOf('\n', s) + 1, e).split(/\r?\n/);
        };
        const nodeLines = section('Nodes');
        const elementLines = section('Elements');
        if (version < 4) {
            const n = Number(nodeLines[0]);
            for (let i = 1; i <= n && i < nodeLines.length && coords.size < MAX_POINTS; i++) {
                const w = nodeLines[i].trim().split(/\s+/).map(Number);
                coords.set(w[0], [w[1], w[2], w[3]]);
            }
            const m = Number(elementLines[0]);
            for (let i = 1; i <= m && i < elementLines.length; i++) {
                const w = elementLines[i].trim().split(/\s+/).map(Number);
                const spec = TYPES[w[1]];
                if (!spec) continue;
                const nTags = w[2];
                elements.push({ type: w[1], tag: nTags > 0 ? w[3] : 0, nodes: w.slice(3 + nTags, 3 + nTags + spec.nodes) });
            }
        } else {
            const head = nodeLines[0].trim().split(/\s+/).map(Number);
            let i = 1;
            for (let b = 0; b < head[0] && i < nodeLines.length; b++) {
                const bh = nodeLines[i++].trim().split(/\s+/).map(Number);
                const v40 = version < 4.05;
                const count = bh[3];
                if (v40) {
                    for (let k = 0; k < count; k++) {
                        const w = nodeLines[i++].trim().split(/\s+/).map(Number);
                        coords.set(w[0], [w[1], w[2], w[3]]);
                    }
                } else {
                    const tags: number[] = [];
                    for (let k = 0; k < count; k++) tags.push(Number(nodeLines[i++]));
                    for (let k = 0; k < count; k++) {
                        const w = nodeLines[i++].trim().split(/\s+/).map(Number);
                        coords.set(tags[k], [w[0], w[1], w[2]]);
                    }
                }
                if (coords.size > MAX_POINTS) throw new Error('Mesh too large');
            }
            const eh = elementLines[0].trim().split(/\s+/).map(Number);
            i = 1;
            for (let b = 0; b < eh[0] && i < elementLines.length; b++) {
                const bh = elementLines[i++].trim().split(/\s+/).map(Number);
                const v40 = version < 4.05;
                const entityTag = v40 ? bh[0] : bh[1];
                const type = bh[2];
                const spec = TYPES[type];
                for (let k = 0; k < bh[3]; k++) {
                    const w = elementLines[i++].trim().split(/\s+/).map(Number);
                    if (spec) elements.push({ type, tag: entityTag, nodes: w.slice(1, 1 + spec.nodes) });
                }
            }
        }
        return { coords, elements };
    }

    // binary
    const countOf = (at: number): { n: number; data: number } => {
        const start = lineEnd(bytes, at) + 1;
        const end = lineEnd(bytes, start);
        return { n: Number(latin1(bytes.subarray(start, end)).trim()), data: end + 1 };
    };
    if (version < 4) {
        const { n, data } = countOf(nodesAt);
        if (!(n >= 0 && n <= MAX_POINTS)) throw new Error('Bad node count');
        const cur = new Cursor(bytes, data, little);
        cur.need(n * 28);
        for (let i = 0; i < n; i++) {
            const id = cur.i32();
            coords.set(id, [cur.f64(), cur.f64(), cur.f64()]);
        }
        const elementsHead = countOf(elementsAt);
        const ec = new Cursor(bytes, elementsHead.data, little);
        let read = 0;
        while (read < elementsHead.n) {
            ec.need(12);
            const type = ec.i32();
            const count = ec.i32();
            const nTags = ec.i32();
            const spec = TYPES[type];
            if (!spec || count < 0) throw new Error(`Unsupported element type ${type}`);
            ec.need(count * (4 + nTags * 4 + spec.nodes * 4));
            for (let k = 0; k < count; k++) {
                ec.i32();
                const tags: number[] = [];
                for (let t = 0; t < nTags; t++) tags.push(ec.i32());
                const nodes: number[] = [];
                for (let t = 0; t < spec.nodes; t++) nodes.push(ec.i32());
                elements.push({ type, tag: tags[0] ?? 0, nodes });
            }
            read += count;
        }
        return { coords, elements };
    }
    const cur = new Cursor(bytes, lineEnd(bytes, nodesAt) + 1, little);
    const v40 = version < 4.05;
    const blocks = cur.u64();
    cur.u64();
    if (!v40) { cur.u64(); cur.u64(); }
    for (let b = 0; b < blocks; b++) {
        cur.need(20);
        cur.i32(); cur.i32();
        const param = cur.i32();
        const n = cur.u64();
        if (param) throw new Error('Parametric nodes are not read');
        if (coords.size + n > MAX_POINTS) throw new Error('Mesh too large');
        cur.need(n * 32);
        if (v40) {
            for (let k = 0; k < n; k++) { const id = cur.u64(); coords.set(id, [cur.f64(), cur.f64(), cur.f64()]); }
        } else {
            const tags: number[] = [];
            for (let k = 0; k < n; k++) tags.push(cur.u64());
            for (let k = 0; k < n; k++) coords.set(tags[k], [cur.f64(), cur.f64(), cur.f64()]);
        }
    }
    const ec = new Cursor(bytes, lineEnd(bytes, elementsAt) + 1, little);
    const eb = ec.u64();
    ec.u64();
    if (!v40) { ec.u64(); ec.u64(); }
    for (let b = 0; b < eb; b++) {
        ec.need(20);
        const first = ec.i32();
        const second = ec.i32();
        const type = ec.i32();
        const n = ec.u64();
        const entityTag = v40 ? first : second;
        const spec = TYPES[type];
        if (!spec) throw new Error(`Unsupported element type ${type}`);
        ec.need(n * (1 + spec.nodes) * 8);
        for (let k = 0; k < n; k++) {
            ec.u64();
            const nodes: number[] = [];
            for (let t = 0; t < spec.nodes; t++) nodes.push(ec.u64());
            elements.push({ type, tag: entityTag, nodes });
        }
    }
    return { coords, elements };
}

export function parseGmsh(buffer: ArrayBuffer): THREE.Object3D {
    const { coords, elements } = parseFile(new Uint8Array(buffer));
    const ids = new Map<number, number>();
    const positions: number[] = [];
    const point = (id: number): number => {
        let k = ids.get(id);
        if (k === undefined) {
            const c = coords.get(id);
            if (!c) return -1;
            k = positions.length / 3;
            positions.push(c[0], c[1], c[2]);
            ids.set(id, k);
        }
        return k;
    };
    const surface: { tri: number[]; tag: number }[] = [];
    const lines: number[] = [];
    let solidCount = 0;
    const faceCount = new Map<string, { nodes: number[]; tag: number; cell: number[]; n: number }>();
    for (const el of elements) {
        const spec = TYPES[el.type];
        const corner = el.nodes.slice(0, spec.corners).map(point);
        if (corner.some((c) => c < 0)) continue;
        if (spec.kind === 'tri') surface.push({ tri: corner, tag: el.tag });
        else if (spec.kind === 'quad') {
            surface.push({ tri: [corner[0], corner[1], corner[2]], tag: el.tag });
            surface.push({ tri: [corner[0], corner[2], corner[3]], tag: el.tag });
        } else if (spec.kind === 'line') lines.push(corner[0], corner[1]);
        else if (spec.kind !== 'point') {
            solidCount++;
            for (const face of SOLID_FACES[spec.kind]) {
                const f = face.map((k) => corner[k]);
                const key = [...f].sort((a, b) => a - b).join(',');
                const seen = faceCount.get(key);
                if (seen) seen.n++;
                else faceCount.set(key, { nodes: f, tag: el.tag, cell: corner, n: 1 });
                if (faceCount.size > MAX_TRIANGLES) throw new Error('Mesh too large');
            }
        }
    }
    if (positions.length === 0) throw new Error('No elements read');

    const tris: number[] = [];
    const tags: number[] = [];
    const push = (a: number, b: number, c: number, tag: number) => { tris.push(a, b, c); tags.push(tag); };
    if (solidCount > 0) {
        const centre = new THREE.Vector3();
        const pa = new THREE.Vector3(), pb = new THREE.Vector3(), pc = new THREE.Vector3(), fc = new THREE.Vector3();
        const get = (v: THREE.Vector3, k: number) => v.set(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);
        for (const f of faceCount.values()) {
            if (f.n !== 1) continue;
            centre.set(0, 0, 0);
            for (const k of f.cell) centre.add(get(pa, k));
            centre.divideScalar(f.cell.length);
            const [a, b, c, d] = f.nodes;
            get(pa, a); get(pb, b); get(pc, c);
            fc.copy(pa).add(pb).add(pc).divideScalar(3);
            const normal = pb.clone().sub(pa).cross(pc.clone().sub(pa));
            const flip = normal.dot(fc.sub(centre)) < 0;
            const emit = (x: number, y: number, z: number) => (flip ? push(x, z, y, f.tag) : push(x, y, z, f.tag));
            emit(a, b, c);
            if (d !== undefined) emit(a, c, d);
        }
    } else {
        for (const s of surface) push(s.tri[0], s.tri[1], s.tri[2], s.tag);
    }
    const group = new THREE.Group();
    if (tris.length > 0) {
        const distinct = [...new Set(tags)].sort((x, y) => x - y);
        const index = new Map(distinct.map((t, i) => [t, i]));
        const materials = distinct.length > 1
            ? distinct.map((_, i) => standardMaterial(TAG_COLORS[i % TAG_COLORS.length], { flatShading: solidCount > 0 }))
            : [standardMaterial(undefined, { flatShading: solidCount > 0 })];
        group.add(groupedMesh(positions, tris, tags.map((t) => index.get(t) ?? 0), materials));
    }
    if (lines.length > 0) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
        geometry.setIndex(lines);
        group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: TAG_COLORS[0] })));
    }
    if (group.children.length === 0) throw new Error('No surface or volume elements');
    return group;
}

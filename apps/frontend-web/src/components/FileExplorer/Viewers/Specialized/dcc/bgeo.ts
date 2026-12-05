import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, fanTriangulate, plainMesh } from '../model3d/build';
import { MODEL_COLOR } from '../model3d/palette';
import { decodeHoudiniJson, decodeHoudiniJsonHead, isBinaryHoudiniJson, pairs, type JsonValue } from './houdiniJson';
import { DccError, emptyDoc, type DccDoc, type TreeNode } from './types';

// Houdini `.bgeo` (JSON or binary JSON): the counts and info of the header,
// the attribute list, and the shape: the points (with `Cd` when it is stored
// plainly) and, for polygon primitives, the faces. `.bgeo.sc` (blosc) is not
// read.

/** A file bigger than this is read for its head only. */
export const BGEO_WHOLE_LIMIT = 96 * 1024 * 1024;

const text = (v: JsonValue | undefined): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

const asNumbers = (v: JsonValue | undefined): ArrayLike<number> | null => {
    if (!v) return null;
    if (ArrayBuffer.isView(v)) return v as unknown as ArrayLike<number>;
    if (Array.isArray(v)) {
        if (v.every((x) => typeof x === 'number')) return v as number[];
        // tuples: [[x, y, z], ...]
        if (v.every((x) => Array.isArray(x) || ArrayBuffer.isView(x))) {
            const out: number[] = [];
            for (const tuple of v) {
                const t = tuple as ArrayLike<number>;
                for (let i = 0; i < t.length; i++) out.push(t[i]);
            }
            return out;
        }
    }
    return null;
};

interface Attribute { name: string; size: number; data: ArrayLike<number> | null; storage: string }

function readAttributes(list: JsonValue | undefined): Attribute[] {
    const out: Attribute[] = [];
    if (!Array.isArray(list)) return out;
    for (const entry of list) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const head = pairs(entry[0]);
        const body = pairs(entry[1]);
        const values = pairs(body.values);
        const size = typeof body.size === 'number' ? body.size : 1;
        // plain pages only: a page flagged constant is stored once and is not expanded here
        const data = values.constantpageflags ? null : asNumbers(values.rawpagedata ?? values.tuples);
        out.push({ name: text(head.name), size, data, storage: text(body.storage) });
    }
    return out;
}

function polygonFaces(primitives: JsonValue | undefined, pointRef: ArrayLike<number>, triangles: number[]): { polygons: number; other: number } {
    let polygons = 0;
    let other = 0;
    if (!Array.isArray(primitives)) return { polygons, other };
    for (const entry of primitives) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const head = pairs(entry[0]);
        const type = text(head.type);
        const body = pairs(entry[1]);
        if (/^poly(gon)?_run$/i.test(type) || type === 'p_r') {
            const start = Number(body.startvertex ?? body.s_v ?? 0);
            const rle = asNumbers(body.nvertices_rle ?? body.r_v);
            const count = Number(body.nprimitives ?? body.n_p ?? 0);
            if (!rle) { other += count; continue; }
            let at = start;
            for (let i = 0; i + 1 < rle.length && triangles.length < MAX_TRIANGLES * 3; i += 2) {
                const verts = rle[i];
                const reps = rle[i + 1];
                for (let k = 0; k < reps && triangles.length < MAX_TRIANGLES * 3; k++) {
                    if (at + verts > pointRef.length) return { polygons, other };
                    const ring: number[] = [];
                    for (let v = 0; v < verts; v++) ring.push(pointRef[at + v]);
                    fanTriangulate(ring, triangles);
                    at += verts;
                    polygons++;
                }
            }
        } else if (/^poly(gon)?$/i.test(type)) {
            const ring = asNumbers(body.vertex);
            if (ring && ring.length >= 3) {
                fanTriangulate(Array.from(ring, (v) => pointRef[v] ?? 0), triangles);
                polygons++;
            }
        } else {
            other += Number(body.nprimitives ?? body.n_p ?? 1);
        }
    }
    return { polygons, other };
}

export function parseBgeo(bytes: Uint8Array, whole: boolean): DccDoc {
    if (bytes[0] === 0x28 && bytes[1] === 0xb5) throw new DccError('Blosc-compressed .bgeo.sc is not supported');
    let top: Record<string, JsonValue>;
    if (!whole) {
        top = decodeHoudiniJsonHead(bytes);
    } else {
        const value = decodeHoudiniJson(bytes);
        if (!Array.isArray(value)) throw new DccError('Not a Houdini geometry file');
        top = pairs(value);
    }
    if (!isBinaryHoudiniJson(bytes) && !('pointcount' in top) && !('fileversion' in top)) throw new DccError('Not a Houdini geometry file');
    const doc = emptyDoc('Houdini geometry');
    const info = (top.info && typeof top.info === 'object' && !Array.isArray(top.info) && !ArrayBuffer.isView(top.info) ? top.info : {}) as Record<string, JsonValue>;
    doc.fields.push({ key: 'version', value: text(top.fileversion) });
    if (info.software) doc.fields.push({ key: 'application', value: text(info.software) });
    if (info.artist) doc.fields.push({ key: 'author', value: text(info.artist) });
    if (info.date) doc.fields.push({ key: 'date', value: text(info.date) });
    for (const [key, name] of [['pointcount', 'points'], ['vertexcount', 'vertices'], ['primitivecount', 'primitives']] as const) {
        if (typeof top[key] === 'number') doc.fields.push({ key: name, value: Number(top[key]).toLocaleString() });
    }
    if (info.primcount_summary) doc.fields.push({ key: 'primKinds', value: text(info.primcount_summary).trim() });
    const bounds = info.bounds;
    if (bounds && ArrayBuffer.isView(bounds) && (bounds as unknown as ArrayLike<number>).length >= 6) {
        const b = Array.from(bounds as unknown as ArrayLike<number>, (n) => n.toFixed(3));
        doc.fields.push({ key: 'bounds', value: `(${b[0]}, ${b[2]}, ${b[4]}) - (${b[1]}, ${b[3]}, ${b[5]})` });
    }
    const summary: TreeNode[] = [];
    for (const key of ['attribute_summary', 'group_summary', 'primcount_summary']) {
        if (typeof info[key] === 'string') summary.push({ label: key.replace('_summary', ''), detail: text(info[key]).trim().replace(/\s+/g, ' ') });
    }

    if (!whole) {
        doc.notes.push({ key: 'headOnly' });
        if (summary.length > 0) doc.tree = { title: 'summary', nodes: summary };
        return doc;
    }

    const attributes = readAttributes(Array.isArray(top.attributes) ? pairs(top.attributes).pointattributes : undefined);
    const nodes: TreeNode[] = attributes.map((a) => ({ label: a.name, detail: `${a.storage} x${a.size}` }));
    doc.tree = { title: 'pointAttributes', nodes: [...summary, ...nodes] };

    const P = attributes.find((a) => a.name === 'P');
    const count = typeof top.pointcount === 'number' ? top.pointcount : 0;
    if (!P || !P.data || count <= 0 || count > MAX_POINTS || P.size < 3 || P.data.length < count * P.size) {
        doc.notes.push({ key: 'noShape' });
        return doc;
    }
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
        positions[i * 3] = P.data[i * P.size];
        positions[i * 3 + 1] = P.data[i * P.size + 1];
        positions[i * 3 + 2] = P.data[i * P.size + 2];
    }
    const topology = pairs(pairs(top.topology).pointref);
    const pointRef = asNumbers(topology.indices);
    const triangles: number[] = [];
    const found = pointRef ? polygonFaces(top.primitives, pointRef, triangles) : { polygons: 0, other: 0 };
    const group = new THREE.Group();
    if (triangles.length > 0) {
        group.add(plainMesh(positions, triangles));
        if (found.other > 0) doc.notes.push({ key: 'primsSkipped', count: found.other });
    } else {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const Cd = attributes.find((a) => a.name === 'Cd');
        if (Cd?.data && Cd.size >= 3 && Cd.data.length >= count * Cd.size) {
            const colors = new Float32Array(count * 3);
            for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) colors[i * 3 + c] = Cd.data[i * Cd.size + c];
            geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        }
        geometry.computeBoundingSphere();
        const radius = geometry.boundingSphere?.radius ?? 1;
        group.add(new THREE.Points(geometry, new THREE.PointsMaterial({
            size: Math.max(radius / 400, 1e-6),
            sizeAttenuation: true,
            vertexColors: geometry.hasAttribute('color'),
            color: geometry.hasAttribute('color') ? 0xffffff : MODEL_COLOR,
        })));
        doc.notes.push({ key: 'pointsOnly' });
    }
    doc.scene = group;
    return doc;
}

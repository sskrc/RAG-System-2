import * as THREE from 'three';
import { MAX_POINTS, cString, plainMesh, requireRoom, standardMaterial, zUpToYUp } from './build';
import { TAG_COLORS } from './palette';

// Inter-Quake Model (.iqm, version 2): the stored positions are the bind pose.

const MAGIC = 'INTERQUAKEMODEL';

function readComponent(view: DataView, format: number, at: number): number {
    switch (format) {
        case 0: return view.getInt8(at);
        case 1: return view.getUint8(at);
        case 2: return view.getInt16(at, true);
        case 3: return view.getUint16(at, true);
        case 4: return view.getInt32(at, true);
        case 5: return view.getUint32(at, true);
        case 7: return view.getFloat32(at, true);
        case 8: return view.getFloat64(at, true);
        default: return 0;
    }
}
const SIZE: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 2, 7: 4, 8: 8 };

export function parseIqm(buffer: ArrayBuffer): THREE.Group {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    if (bytes.length < 124 || cString(bytes, 0, 16) !== MAGIC) throw new Error('Not an IQM file');
    const u = (i: number) => view.getUint32(16 + i * 4, true);
    const version = u(0);
    if (version !== 2) throw new Error(`Unsupported IQM version ${version}`);
    const ofsText = u(4);
    const numMeshes = u(5), ofsMeshes = u(6);
    const numArrays = u(7), numVertexes = u(8), ofsArrays = u(9);
    const numTriangles = u(10), ofsTriangles = u(11);
    if (numVertexes > MAX_POINTS) throw new Error('IQM too large');
    requireRoom('IQM meshes', numMeshes, 24, ofsMeshes, bytes.length);
    requireRoom('IQM vertex arrays', numArrays, 20, ofsArrays, bytes.length);
    requireRoom('IQM triangles', numTriangles, 12, ofsTriangles, bytes.length);

    let positions: Float32Array | null = null;
    for (let a = 0; a < numArrays; a++) {
        const o = ofsArrays + a * 20;
        const type = view.getUint32(o, true);
        if (type !== 0) continue;
        const format = view.getUint32(o + 8, true);
        const size = view.getUint32(o + 12, true);
        const offset = view.getUint32(o + 16, true);
        const w = SIZE[format];
        if (!w || size < 3) throw new Error('Unsupported IQM position array');
        requireRoom('IQM positions', numVertexes, size * w, offset, bytes.length);
        positions = new Float32Array(numVertexes * 3);
        for (let v = 0; v < numVertexes; v++) {
            for (let c = 0; c < 3; c++) positions[v * 3 + c] = readComponent(view, format, offset + (v * size + c) * w);
        }
    }
    if (!positions) throw new Error('No positions');

    const group = new THREE.Group();
    for (let m = 0; m < numMeshes; m++) {
        const o = ofsMeshes + m * 24;
        const nameOff = view.getUint32(o, true);
        const firstTri = view.getUint32(o + 16, true);
        const nTri = view.getUint32(o + 20, true);
        if (firstTri + nTri > numTriangles) continue;
        const tris: number[] = [];
        for (let t = 0; t < nTri; t++) {
            const at = ofsTriangles + (firstTri + t) * 12;
            const a = view.getUint32(at, true), b = view.getUint32(at + 4, true), c = view.getUint32(at + 8, true);
            if (a < numVertexes && b < numVertexes && c < numVertexes) tris.push(a, b, c);
        }
        const mesh = plainMesh(positions, tris, standardMaterial(TAG_COLORS[m % TAG_COLORS.length]));
        mesh.name = ofsText + nameOff < bytes.length ? cString(bytes, ofsText + nameOff, 128) : `mesh${m}`;
        group.add(mesh);
    }
    if (group.children.length === 0) throw new Error('No meshes in the file');
    zUpToYUp(group);
    return group;
}

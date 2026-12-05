import * as THREE from 'three';
import { cString, colorFromUnit, groupedMesh, requireRoom, standardMaterial } from './build';

// MilkShape 3D .ms3d (version 3 / 4): vertices, triangles, groups, materials.

export function parseMs3d(buffer: ArrayBuffer): THREE.Object3D {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    if (bytes.length < 14 || cString(bytes, 0, 10) !== 'MS3D000000') throw new Error('Not a MilkShape file');
    let at = 14;
    const nVerts = view.getUint16(at, true); at += 2;
    requireRoom('MS3D vertices', nVerts, 15, at, bytes.length);
    const positions = new Float32Array(nVerts * 3);
    for (let v = 0; v < nVerts; v++) {
        positions[v * 3] = view.getFloat32(at + 1, true);
        positions[v * 3 + 1] = view.getFloat32(at + 5, true);
        positions[v * 3 + 2] = view.getFloat32(at + 9, true);
        at += 15;
    }
    const nTris = view.getUint16(at, true); at += 2;
    requireRoom('MS3D triangles', nTris, 70, at, bytes.length);
    const tris: number[] = [];
    for (let t = 0; t < nTris; t++) {
        const a = view.getUint16(at + 2, true), b = view.getUint16(at + 4, true), c = view.getUint16(at + 6, true);
        if (a < nVerts && b < nVerts && c < nVerts) tris.push(a, b, c);
        else tris.push(0, 0, 0);
        at += 70;
    }
    const triMaterial = new Array<number>(nTris).fill(0);
    const nGroups = view.getUint16(at, true); at += 2;
    for (let g = 0; g < nGroups; g++) {
        const count = view.getUint16(at + 33, true);
        requireRoom('MS3D group', count, 2, at + 35, bytes.length);
        const material = view.getInt8(at + 35 + count * 2);
        for (let k = 0; k < count; k++) {
            const t = view.getUint16(at + 35 + k * 2, true);
            if (t < nTris) triMaterial[t] = Math.max(0, material);
        }
        at += 36 + count * 2;
    }
    const materials: THREE.Material[] = [];
    if (at + 2 <= bytes.length) {
        const nMat = view.getUint16(at, true); at += 2;
        for (let m = 0; m < nMat && at + 361 <= bytes.length; m++) {
            const d = [0, 1, 2, 3].map((i) => view.getFloat32(at + 32 + 16 + i * 4, true));
            materials.push(standardMaterial(colorFromUnit(d[0], d[1], d[2]), d[3] < 1 ? { transparent: true, opacity: d[3] } : {}));
            at += 361;
        }
    }
    const mesh = groupedMesh(positions, tris, triMaterial, materials.length > 0 ? materials : [standardMaterial()]);
    return mesh;
}

import * as THREE from 'three';
import { cString, groupedMesh, requireRoom, standardMaterial, zUpToYUp, reverseWinding, MAX_POINTS } from './build';

// Quake III .md3: surfaces of vertex-animated meshes. Frame 0 is drawn.

export function parseMd3(buffer: ArrayBuffer): THREE.Group {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    if (bytes.length < 108 || cString(bytes, 0, 4) !== 'IDP3') throw new Error('Not an MD3 file');
    const numSurfaces = view.getInt32(84, true);
    const offSurfaces = view.getInt32(100, true);
    requireRoom('MD3 surfaces', numSurfaces, 108, offSurfaces, bytes.length);
    const group = new THREE.Group();
    let at = offSurfaces;
    let points = 0;
    for (let s = 0; s < numSurfaces && s < 4096; s++) {
        const name = cString(bytes, at + 4, 64);
        const numVerts = view.getInt32(at + 80, true);
        const numTris = view.getInt32(at + 84, true);
        const offTris = view.getInt32(at + 88, true);
        const offXyz = view.getInt32(at + 100, true);
        const offEnd = view.getInt32(at + 104, true);
        points += numVerts;
        if (points > MAX_POINTS) break;
        requireRoom('MD3 vertices', numVerts, 8, at + offXyz, bytes.length);
        requireRoom('MD3 triangles', numTris, 12, at + offTris, bytes.length);
        const positions: number[] = [];
        for (let v = 0; v < numVerts; v++) {
            const o = at + offXyz + v * 8;
            positions.push(view.getInt16(o, true) / 64, view.getInt16(o + 2, true) / 64, view.getInt16(o + 4, true) / 64);
        }
        const tris: number[] = [];
        for (let t = 0; t < numTris; t++) {
            const o = at + offTris + t * 12;
            const a = view.getInt32(o, true), b = view.getInt32(o + 4, true), c = view.getInt32(o + 8, true);
            if (a >= 0 && b >= 0 && c >= 0 && a < numVerts && b < numVerts && c < numVerts) tris.push(a, b, c);
        }
        reverseWinding(tris);
        const mesh = groupedMesh(positions, tris, null, [standardMaterial()]);
        mesh.name = name;
        group.add(mesh);
        if (offEnd <= 0) break;
        at += offEnd;
        if (at + 108 > bytes.length) break;
    }
    if (group.children.length === 0) throw new Error('No surfaces in the file');
    zUpToYUp(group);
    return group;
}

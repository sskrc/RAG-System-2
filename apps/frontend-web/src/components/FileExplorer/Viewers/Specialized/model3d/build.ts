import * as THREE from 'three';
import { MODEL_COLOR } from './palette';

/** The parsed model, with the clips and the arrays to colour by when the format has them. */
export interface Model3dResult {
    object: THREE.Object3D;
    animations?: THREE.AnimationClip[];
    scalars?: import('./scalars').ScalarSet;
}

/** Ceiling on what a file may ask a reader to hold: points, and triangles built from them. */
export const MAX_POINTS = 6_000_000;
export const MAX_TRIANGLES = 6_000_000;

export function standardMaterial(color: number = MODEL_COLOR, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
        color,
        metalness: 0.2,
        roughness: 0.6,
        side: THREE.DoubleSide,
        ...extra,
    });
}

/**
 * One mesh from shared points and a triangle list in which every triangle
 * names a material: the triangles are sorted into one draw group per material.
 */
export function groupedMesh(
    positions: ArrayLike<number>,
    triangles: ArrayLike<number>,
    triangleMaterial: ArrayLike<number> | null,
    materials: THREE.Material[],
): THREE.Mesh {
    const count = Math.floor(triangles.length / 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(positions), 3));
    const used = Math.max(1, materials.length);
    const order = new Uint32Array(triangles.length);
    const starts = new Uint32Array(used + 1);
    if (triangleMaterial && used > 1) {
        const counts = new Uint32Array(used);
        for (let t = 0; t < count; t++) counts[Math.min(used - 1, Math.max(0, triangleMaterial[t]))]++;
        for (let m = 0; m < used; m++) starts[m + 1] = starts[m] + counts[m];
        const next = starts.slice(0, used);
        for (let t = 0; t < count; t++) {
            const m = Math.min(used - 1, Math.max(0, triangleMaterial[t]));
            const at = next[m]++ * 3;
            order[at] = triangles[t * 3];
            order[at + 1] = triangles[t * 3 + 1];
            order[at + 2] = triangles[t * 3 + 2];
        }
        for (let m = 0; m < used; m++) {
            if (starts[m + 1] > starts[m]) geometry.addGroup(starts[m] * 3, (starts[m + 1] - starts[m]) * 3, m);
        }
    } else {
        order.set(Array.from(triangles as ArrayLike<number>).slice(0, count * 3));
    }
    geometry.setIndex(new THREE.BufferAttribute(order.subarray(0, count * 3), 1));
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, used > 1 ? materials : (materials[0] ?? standardMaterial()));
}

/** A mesh in the stand-in colour (or in a material of its own). */
export function plainMesh(positions: ArrayLike<number>, triangles: ArrayLike<number>, material?: THREE.Material): THREE.Mesh {
    return groupedMesh(positions, triangles, null, [material ?? standardMaterial()]);
}

/** Left-handed formats (DirectX, Metasequoia, Blitz3D): triangles wound clockwise, Z toward the viewer. */
export function mirrorLeftHanded(object: THREE.Object3D): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.scale.z = -1;
    wrapper.add(object);
    return wrapper;
}

/** Quake-family and other Z-up formats stand upright in a Y-up scene. */
export function zUpToYUp(object: THREE.Object3D): void {
    object.rotation.x = -Math.PI / 2;
}

/** Swap two corners of every triangle (clockwise to counter-clockwise). */
export function reverseWinding(triangles: number[]): void {
    for (let i = 0; i + 2 < triangles.length; i += 3) {
        const t = triangles[i + 1];
        triangles[i + 1] = triangles[i + 2];
        triangles[i + 2] = t;
    }
}

/** A convex-ish polygon of indices as a fan of triangles appended to `out`. */
export function fanTriangulate(polygon: ArrayLike<number>, out: number[]): number {
    let made = 0;
    for (let i = 1; i + 1 < polygon.length; i++) {
        out.push(polygon[0], polygon[i], polygon[i + 1]);
        made++;
    }
    return made;
}

export function colorFromUnit(r: number, g: number, b: number): number {
    const c = (v: number) => Math.max(0, Math.min(255, Math.round((Number.isFinite(v) ? v : 0) * 255)));
    return (c(r) << 16) | (c(g) << 8) | c(b);
}

/** Text of a buffer, trying Shift_JIS-free paths first: names in these formats are only labels. */
export function latin1(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return s;
}

/** A NUL-terminated string at `offset` (at most `max` bytes). */
export function cString(bytes: Uint8Array, offset: number, max: number): string {
    let end = offset;
    const limit = Math.min(bytes.length, offset + max);
    while (end < limit && bytes[end] !== 0) end++;
    return latin1(bytes.subarray(offset, end));
}

/** Throws when a count read from the file cannot fit in the bytes left. */
export function requireRoom(what: string, count: number, size: number, offset: number, total: number): void {
    if (!Number.isFinite(count) || count < 0 || offset < 0 || offset + count * size > total) {
        throw new Error(`Corrupt ${what}`);
    }
}

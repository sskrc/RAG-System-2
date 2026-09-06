import * as THREE from 'three';
import type { FlatPath, FlatShape, GdsLayerInfo } from './gdsParser';

// Extrude GDS layer polygons into prisms for the 3D tab. Thickness defaults
// are rough guesses derived from a 1um-class process and are editable in the UI.

export interface StackEntry { z: number; t: number; on: boolean }

export const STACK_DEFAULT: Record<string, [number, number]> = {
    '3/1': [0, 0.30], '3/2': [0, 0.30], '8/1': [0.35, 0.30], '11/0': [0.30, 0.75], '13/0': [1.05, 0.55],
};
const NO3D = new Set(['20/0', '48/0', '140/0', '235/0']);
export const MAX_VERTS = 3000000;

export function defaultStack(layers: Map<string, GdsLayerInfo>, prev?: Map<string, StackEntry>): Map<string, StackEntry> {
    const out = new Map<string, StackEntry>();
    let autoZ = 0;
    for (const [key] of layers) {
        const p = prev?.get(key);
        if (p) { out.set(key, { ...p }); continue; }
        const d = STACK_DEFAULT[key];
        out.set(key, { z: d ? d[0] : autoZ, t: d ? d[1] : 0.3, on: !NO3D.has(key) });
        if (!d) autoZ += 0.5;
    }
    return out;
}

function pathQuads(sh: FlatPath, u: number): number[][] {
    const out: number[][] = [];
    const w = (sh.width || 0) / 2 * u;
    if (w <= 0) return out;
    const ext = (sh.pathtype === 1 || sh.pathtype === 2) ? w : 0;
    for (let i = 0; i + 3 < sh.pts.length; i += 2) {
        let x1 = sh.pts[i] * u, y1 = sh.pts[i + 1] * u, x2 = sh.pts[i + 2] * u, y2 = sh.pts[i + 3] * u;
        const dx = x2 - x1, dy = y2 - y1, l = Math.hypot(dx, dy);
        if (!l) continue;
        const ux = dx / l, uy = dy / l, nx = -uy * w, ny = ux * w;
        x1 -= ux * ext; y1 -= uy * ext; x2 += ux * ext; y2 += uy * ext;
        out.push([x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny]);
    }
    return out;
}

function area2(p: number[]) {
    let a = 0;
    for (let i = 0, n = p.length / 2; i < n; i++) { const j = (i + 1) % n; a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
    return a;
}

function addPrism(P: number[], N: number[], pts: number[], z0: number, z1: number) {
    let p = pts;
    const n0 = p.length / 2;
    if (n0 > 3 && p[0] === p[n0 * 2 - 2] && p[1] === p[n0 * 2 - 1]) p = p.slice(0, -2);
    if (p.length < 6) return;
    if (area2(p) < 0) {
        const q: number[] = [];
        for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]);
        p = q;
    }
    const n = p.length / 2;
    const v: THREE.Vector2[] = new Array(n);
    for (let i = 0; i < n; i++) v[i] = new THREE.Vector2(p[i * 2], p[i * 2 + 1]);
    let faces: number[][] = [];
    try { faces = THREE.ShapeUtils.triangulateShape(v, []); } catch { faces = []; }
    if (!faces.length) for (let i = 1; i + 1 < n; i++) faces.push([0, i, i + 1]);
    for (const f of faces) {
        const a = f[0] * 2, b = f[1] * 2, c = f[2] * 2;
        P.push(p[a], p[a + 1], z1, p[b], p[b + 1], z1, p[c], p[c + 1], z1);
        N.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
        P.push(p[c], p[c + 1], z0, p[b], p[b + 1], z0, p[a], p[a + 1], z0);
        N.push(0, 0, -1, 0, 0, -1, 0, 0, -1);
    }
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = p[i * 2], ay = p[i * 2 + 1], bx = p[j * 2], by = p[j * 2 + 1];
        const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
        if (!l) continue;
        const nx = dy / l, ny = -dx / l;
        P.push(ax, ay, z0, bx, by, z0, bx, by, z1); N.push(nx, ny, 0, nx, ny, 0, nx, ny, 0);
        P.push(ax, ay, z0, bx, by, z1, ax, ay, z1); N.push(nx, ny, 0, nx, ny, 0, nx, ny, 0);
    }
}

export interface BuiltMeshes {
    meshes: THREE.Mesh[];
    triangles: number;
    clipped: boolean;
    bbox: [number, number, number, number] | null; // µm
    zMax: number;
}

export function buildLayerMeshes(
    layers: Map<string, GdsLayerInfo>,
    buckets: Map<string, FlatShape[]>,
    stack: Map<string, StackEntry>,
    dbuMicrons: number,
    exaggeration: number,
): BuiltMeshes {
    const u = dbuMicrons, e = exaggeration;
    const meshes: THREE.Mesh[] = [];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity, verts = 0, clipped = false, zMax = 0;
    for (const [key, L] of layers) {
        const st = stack.get(key);
        if (!st || !st.on) continue;
        const bucket = buckets.get(key);
        if (!bucket) continue;
        const P: number[] = [], N: number[] = [];
        const z0 = st.z * e, z1 = (st.z + st.t) * e;
        zMax = Math.max(zMax, z1);
        for (const sh of bucket) {
            if (verts + P.length > MAX_VERTS) { clipped = true; break; }
            if (sh.type === 'poly') {
                const q: number[] = [];
                for (let i = 0; i < sh.pts.length; i += 2) q.push(sh.pts[i] * u, sh.pts[i + 1] * u);
                addPrism(P, N, q, z0, z1);
            } else if (sh.type === 'path') {
                for (const q of pathQuads(sh, u)) addPrism(P, N, q, z0, z1);
            } else continue;
            if (sh.x0 < bx0) bx0 = sh.x0; if (sh.x1 > bx1) bx1 = sh.x1;
            if (sh.y0 < by0) by0 = sh.y0; if (sh.y1 > by1) by1 = sh.y1;
        }
        if (!P.length) continue;
        verts += P.length;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
        g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
        const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: new THREE.Color(L.color), metalness: 0.45, roughness: 0.38 }));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = key;
        meshes.push(mesh);
    }
    return {
        meshes,
        triangles: verts / 9,
        clipped,
        bbox: Number.isFinite(bx0) ? [bx0 * u, by0 * u, bx1 * u, by1 * u] : null,
        zMax,
    };
}

export function disposeMeshes(meshes: THREE.Mesh[]) {
    for (const m of meshes) {
        m.geometry.dispose();
        const mat = m.material;
        if (Array.isArray(mat)) mat.forEach(x => x.dispose()); else mat.dispose();
    }
}

/**
 * Molecule → three.js objects. One InstancedMesh for every atom sphere and
 * one for every bond half, so a 100k-atom structure is two draw calls; the
 * wireframe style is a single LineSegments.
 */
import * as THREE from 'three';
import type { Atom, Bond, CellBox } from './model';
import { residueClass, vdwRadius, isWater } from './elements';
import { CELL_AXES, RESIDUE_COLORS, chainColor, chargeColor, elementColor, hexToRgb, ramp, type RGB } from './palette';

export type DrawStyle = 'ballstick' | 'spacefill' | 'sticks' | 'lines';
export type ColorScheme = 'element' | 'chain' | 'residue' | 'bfactor' | 'charge';

/** Above this many atoms the default style is the wireframe. */
export const LARGE_STRUCTURE = 20_000;

export interface ColorContext {
    chainIndex: Map<string, number>;
    bRange: [number, number] | null;
    chargeRange: [number, number] | null;
}

export function atomColors(atoms: readonly Atom[], scheme: ColorScheme, ctx: ColorContext): Float32Array {
    const out = new Float32Array(atoms.length * 3);
    const cache = new Map<string, RGB>();
    const hex = (h: string) => {
        let c = cache.get(h);
        if (!c) { c = hexToRgb(h); cache.set(h, c); }
        return c;
    };
    const [b0, b1] = ctx.bRange ?? [0, 1];
    const qMax = ctx.chargeRange ? Math.max(Math.abs(ctx.chargeRange[0]), Math.abs(ctx.chargeRange[1])) : 1;
    for (let i = 0; i < atoms.length; i++) {
        const a = atoms[i];
        let c: RGB;
        switch (scheme) {
            case 'chain': c = hex(chainColor(ctx.chainIndex.get(a.chain) ?? 0)); break;
            case 'residue': c = hex(RESIDUE_COLORS[residueClass(a.resName)]); break;
            case 'bfactor': c = ramp(b1 > b0 ? (a.b - b0) / (b1 - b0) : 0.5); break;
            case 'charge': c = chargeColor(a.charge, qMax); break;
            default: c = hex(elementColor(a.el));
        }
        out[i * 3] = c[0]; out[i * 3 + 1] = c[1]; out[i * 3 + 2] = c[2];
    }
    return out;
}

export interface Visibility {
    hideWater: boolean;
    hideHydrogens: boolean;
    hiddenChains: ReadonlySet<string>;
}

export function visibleMask(atoms: readonly Atom[], v: Visibility): Uint8Array {
    const m = new Uint8Array(atoms.length);
    for (let i = 0; i < atoms.length; i++) {
        const a = atoms[i];
        m[i] = (v.hideHydrogens && (a.el === 'H' || a.el === 'D'))
            || (v.hideWater && isWater(a.resName))
            || v.hiddenChains.has(a.chain) ? 0 : 1;
    }
    return m;
}

/** The radius an atom is drawn with in a style (Å). */
export function displayRadius(el: string, style: DrawStyle): number {
    switch (style) {
        case 'spacefill': return vdwRadius(el);
        case 'sticks': return STICK_RADIUS;
        case 'lines': return 0.25;
        default: return Math.max(0.2, vdwRadius(el) * 0.25);
    }
}

const STICK_RADIUS = 0.16;
const BALLSTICK_BOND = 0.11;

export interface BuiltMolecule {
    group: THREE.Group;
    /** Indices of the atoms that were drawn. */
    shown: Int32Array;
    /** Their drawn radius, parallel to `shown`. */
    radii: Float32Array;
    dispose(): void;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Pick a sphere tessellation the GPU can afford for this many instances. */
function sphereDetail(n: number): [number, number] {
    if (n <= 2_000) return [28, 18];
    if (n <= 20_000) return [16, 12];
    if (n <= 100_000) return [10, 7];
    return [7, 5];
}

export function buildMolecule(
    atoms: readonly Atom[], bonds: readonly Bond[], colors: Float32Array, mask: Uint8Array, style: DrawStyle,
): BuiltMolecule {
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];
    const shownList: number[] = [];
    for (let i = 0; i < atoms.length; i++) if (mask[i]) shownList.push(i);
    const shown = Int32Array.from(shownList);
    const radii = new Float32Array(shown.length);
    for (let k = 0; k < shown.length; k++) radii[k] = displayRadius(atoms[shown[k]].el, style);

    const visBonds: Bond[] = [];
    for (const b of bonds) if (mask[b.a] && mask[b.b]) visBonds.push(b);

    if (style === 'lines') {
        const bonded = new Uint8Array(atoms.length);
        for (const b of visBonds) { bonded[b.a] = 1; bonded[b.b] = 1; }
        let lone = 0;
        for (const i of shown) if (!bonded[i]) lone++;
        const segs = visBonds.length * 2 + lone * 3;
        const pos = new Float32Array(segs * 6);
        const col = new Float32Array(segs * 6);
        let o = 0;
        const put = (x: number, y: number, z: number, ci: number) => {
            pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
            col[o] = colors[ci * 3]; col[o + 1] = colors[ci * 3 + 1]; col[o + 2] = colors[ci * 3 + 2];
            o += 3;
        };
        for (const b of visBonds) {
            const p = atoms[b.a], q = atoms[b.b];
            const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, mz = (p.z + q.z) / 2;
            put(p.x, p.y, p.z, b.a); put(mx, my, mz, b.a);
            put(mx, my, mz, b.b); put(q.x, q.y, q.z, b.b);
        }
        // An atom with no bond (an ion, a water oxygen) would vanish in a
        // wireframe; give it a small cross.
        const s = 0.25;
        for (const i of shown) {
            if (bonded[i]) continue;
            const a = atoms[i];
            put(a.x - s, a.y, a.z, i); put(a.x + s, a.y, a.z, i);
            put(a.x, a.y - s, a.z, i); put(a.x, a.y + s, a.z, i);
            put(a.x, a.y, a.z - s, i); put(a.x, a.y, a.z + s, i);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        const mat = new THREE.LineBasicMaterial({ vertexColors: true });
        group.add(new THREE.LineSegments(geo, mat));
        disposables.push(geo, mat);
        return { group, shown, radii, dispose: () => disposables.forEach(d => d.dispose()) };
    }

    const material = new THREE.MeshPhongMaterial({ color: 0xffffff, shininess: 50, specular: 0x2a2a2a });
    disposables.push(material);
    const m4 = new THREE.Matrix4();
    const color = new THREE.Color();

    if (shown.length > 0) {
        const [ws, hs] = sphereDetail(shown.length);
        const sphere = new THREE.SphereGeometry(1, ws, hs);
        disposables.push(sphere);
        const mesh = new THREE.InstancedMesh(sphere, material, shown.length);
        for (let k = 0; k < shown.length; k++) {
            const a = atoms[shown[k]];
            const r = radii[k];
            m4.makeScale(r, r, r);
            m4.setPosition(a.x, a.y, a.z);
            mesh.setMatrixAt(k, m4);
            const ci = shown[k] * 3;
            mesh.setColorAt(k, color.setRGB(colors[ci], colors[ci + 1], colors[ci + 2]));
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
        disposables.push({ dispose: () => mesh.dispose() });
    }

    if (style === 'spacefill' || visBonds.length === 0) {
        return { group, shown, radii, dispose: () => disposables.forEach(d => d.dispose()) };
    }

    const bondR = style === 'sticks' ? STICK_RADIUS : BALLSTICK_BOND;
    // Double / triple / aromatic bonds as parallel cylinders only where they
    // can be read (a small molecule); in a protein they would be noise.
    const multi = shown.length <= 3_000;
    let neighbours: number[][] | null = null;
    if (multi) {
        neighbours = atoms.map(() => []);
        for (const b of visBonds) { neighbours[b.a].push(b.b); neighbours[b.b].push(b.a); }
    }
    type Stick = { a: number; b: number; off: THREE.Vector3 | null; r: number };
    const sticks: Stick[] = [];
    const pa = new THREE.Vector3(), pb = new THREE.Vector3(), dir = new THREE.Vector3(), tmp = new THREE.Vector3();
    for (const b of visBonds) {
        if (!multi || b.order === 1) { sticks.push({ a: b.a, b: b.b, off: null, r: bondR }); continue; }
        const A = atoms[b.a], B = atoms[b.b];
        pa.set(A.x, A.y, A.z); pb.set(B.x, B.y, B.z);
        dir.subVectors(pb, pa).normalize();
        // Offset in the plane of a neighbouring atom, toward it (inside a ring).
        const nb = neighbours![b.a].find(j => j !== b.b) ?? neighbours![b.b].find(j => j !== b.a);
        let off: THREE.Vector3;
        if (nb !== undefined) {
            const N = atoms[nb];
            tmp.set(N.x, N.y, N.z).sub(pa);
            off = tmp.clone().sub(dir.clone().multiplyScalar(tmp.dot(dir)));
        } else {
            off = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0));
        }
        if (off.lengthSq() < 1e-8) off = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
        off.normalize();
        const gap = style === 'sticks' ? 0.2 : 0.16;
        const thin = bondR * 0.55;
        if (b.order === 2) {
            sticks.push({ a: b.a, b: b.b, off: off.clone().multiplyScalar(-gap / 2), r: thin });
            sticks.push({ a: b.a, b: b.b, off: off.clone().multiplyScalar(gap / 2), r: thin });
        } else if (b.order === 3) {
            sticks.push({ a: b.a, b: b.b, off: null, r: thin });
            sticks.push({ a: b.a, b: b.b, off: off.clone().multiplyScalar(-gap), r: thin });
            sticks.push({ a: b.a, b: b.b, off: off.clone().multiplyScalar(gap), r: thin });
        } else {
            sticks.push({ a: b.a, b: b.b, off: null, r: bondR });
            sticks.push({ a: b.a, b: b.b, off: off.clone().multiplyScalar(gap * 1.1), r: thin * 0.8 });
        }
    }

    const seg = visBonds.length <= 5_000 ? 12 : visBonds.length <= 50_000 ? 8 : 6;
    const cyl = new THREE.CylinderGeometry(1, 1, 1, seg, 1, true);
    disposables.push(cyl);
    const bmesh = new THREE.InstancedMesh(cyl, material, sticks.length * 2);
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const mid = new THREE.Vector3();
    let k = 0;
    const half = (from: THREE.Vector3, to: THREE.Vector3, r: number, ci: number) => {
        dir.subVectors(to, from);
        const len = dir.length();
        if (len < 1e-6) return;
        q.setFromUnitVectors(UP, dir.divideScalar(len));
        mid.addVectors(from, to).multiplyScalar(0.5);
        sc.set(r, len, r);
        m4.compose(mid, q, sc);
        bmesh.setMatrixAt(k, m4);
        bmesh.setColorAt(k, color.setRGB(colors[ci * 3], colors[ci * 3 + 1], colors[ci * 3 + 2]));
        k++;
    };
    const m1 = new THREE.Vector3();
    for (const s of sticks) {
        const A = atoms[s.a], B = atoms[s.b];
        pa.set(A.x, A.y, A.z); pb.set(B.x, B.y, B.z);
        if (s.off) { pa.add(s.off); pb.add(s.off); }
        m1.addVectors(pa, pb).multiplyScalar(0.5);
        const p0 = pa.clone(), p1 = pb.clone(), c = m1.clone();
        half(p0, c, s.r, s.a);
        half(c, p1, s.r, s.b);
    }
    bmesh.count = k;
    bmesh.instanceMatrix.needsUpdate = true;
    if (bmesh.instanceColor) bmesh.instanceColor.needsUpdate = true;
    bmesh.computeBoundingSphere();
    group.add(bmesh);
    disposables.push({ dispose: () => bmesh.dispose() });
    return { group, shown, radii, dispose: () => disposables.forEach(d => d.dispose()) };
}

/** The 12 edges of a cell / box, a b c drawn in the axis colours. */
export function buildCell(cell: CellBox): { object: THREE.LineSegments; dispose(): void } {
    const o = new THREE.Vector3(...cell.origin);
    const a = new THREE.Vector3(...cell.a), b = new THREE.Vector3(...cell.b), c = new THREE.Vector3(...cell.c);
    const P = (i: number, j: number, k: number) => o.clone().addScaledVector(a, i).addScaledVector(b, j).addScaledVector(c, k);
    const edges: [THREE.Vector3, THREE.Vector3, string][] = [
        [P(0, 0, 0), P(1, 0, 0), CELL_AXES.a], [P(0, 0, 0), P(0, 1, 0), CELL_AXES.b], [P(0, 0, 0), P(0, 0, 1), CELL_AXES.c],
        [P(1, 0, 0), P(1, 1, 0), CELL_AXES.edge], [P(1, 0, 0), P(1, 0, 1), CELL_AXES.edge],
        [P(0, 1, 0), P(1, 1, 0), CELL_AXES.edge], [P(0, 1, 0), P(0, 1, 1), CELL_AXES.edge],
        [P(0, 0, 1), P(1, 0, 1), CELL_AXES.edge], [P(0, 0, 1), P(0, 1, 1), CELL_AXES.edge],
        [P(1, 1, 0), P(1, 1, 1), CELL_AXES.edge], [P(1, 0, 1), P(1, 1, 1), CELL_AXES.edge], [P(0, 1, 1), P(1, 1, 1), CELL_AXES.edge],
    ];
    const pos = new Float32Array(edges.length * 6);
    const col = new Float32Array(edges.length * 6);
    edges.forEach(([p, q2, h], i) => {
        const rgb = hexToRgb(h);
        pos.set([p.x, p.y, p.z, q2.x, q2.y, q2.z], i * 6);
        col.set([...rgb, ...rgb], i * 6);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true });
    return { object: new THREE.LineSegments(geo, mat), dispose: () => { geo.dispose(); mat.dispose(); } };
}

/** Bounding sphere of every atom (the whole entry, not only what is shown). */
export function boundsOf(atoms: readonly Atom[], cell?: CellBox): { center: THREE.Vector3; radius: number } {
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const a of atoms) box.expandByPoint(v.set(a.x, a.y, a.z));
    if (cell) {
        const o = new THREE.Vector3(...cell.origin);
        for (let i = 0; i < 8; i++) {
            v.copy(o);
            if (i & 1) v.add(new THREE.Vector3(...cell.a));
            if (i & 2) v.add(new THREE.Vector3(...cell.b));
            if (i & 4) v.add(new THREE.Vector3(...cell.c));
            box.expandByPoint(v);
        }
    }
    if (box.isEmpty()) return { center: new THREE.Vector3(), radius: 5 };
    const center = box.getCenter(new THREE.Vector3());
    let r2 = 0;
    for (const a of atoms) r2 = Math.max(r2, (a.x - center.x) ** 2 + (a.y - center.y) ** 2 + (a.z - center.z) ** 2);
    const radius = Math.max(Math.sqrt(r2), cell ? box.getSize(v).length() / 2 : 0, 2);
    return { center, radius: radius + 2 };
}

/**
 * The atom under a screen point: every drawn atom is projected and the
 * front-most one whose disc contains the point wins. Screen-space rather than
 * a ray so that the wireframe style (which has no spheres) picks the same way.
 */
export function pickAtom(
    atoms: readonly Atom[], built: BuiltMolecule, camera: THREE.PerspectiveCamera,
    px: number, py: number, width: number, height: number,
): number {
    camera.updateMatrixWorld();
    const view = camera.matrixWorldInverse;
    const proj = camera.projectionMatrix;
    const e = view.elements;
    const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
    const p = proj.elements;
    let best = -1;
    let bestDepth = Infinity;
    const hitMin = 6;
    for (let k = 0; k < built.shown.length; k++) {
        const a = atoms[built.shown[k]];
        const vx = e[0] * a.x + e[4] * a.y + e[8] * a.z + e[12];
        const vy = e[1] * a.x + e[5] * a.y + e[9] * a.z + e[13];
        const vz = e[2] * a.x + e[6] * a.y + e[10] * a.z + e[14];
        const depth = -vz;
        if (depth <= camera.near) continue;
        const ndcX = (p[0] * vx + p[8] * vz) / depth;
        const ndcY = (p[5] * vy + p[9] * vz) / depth;
        const sx = (ndcX + 1) * 0.5 * width;
        const sy = (1 - ndcY) * 0.5 * height;
        const rpx = Math.max(hitMin, (built.radii[k] * f * height * 0.5) / depth);
        const dx = sx - px, dy = sy - py;
        if (dx * dx + dy * dy > rpx * rpx) continue;
        // Front surface depth, so a big atom in front beats a small one behind.
        const front = depth - built.radii[k];
        if (front < bestDepth) { bestDepth = front; best = built.shown[k]; }
    }
    return best;
}

// 3MF assembly: resolve build items and <component> references into one
// Three.js tree.
//
// An object may be used by several components with different transforms (the
// spec's way of repeating a part), so what has to be refused is an object
// that contains itself, not an object seen before. The resolver used to keep
// one `visited` set for the whole build, which silently dropped every repeat
// after the first (PA-236). Swapping it for an ancestor stack alone would open
// the opposite hole - two references per level over thirty levels is 2^30
// copies without any cycle - so the walk also runs on an expansion budget, and
// each object is built once and cloned for every further use (the clones share
// its geometry and materials).

import * as THREE from 'three';
import { ExpansionBudget } from '../Common/parseLimits';

export interface Mf3Reference { objectid: string; transform?: string }
export interface Mf3ObjectLike {
    id: string;
    components: Mf3Reference[];
    /** How many triangles the object's own mesh has (charged before the mesh is built). */
    triangles?: number;
}

/** Scene nodes (groups and meshes, counting every copy) for one model. */
export const MAX_3MF_NODES = 50_000;
/**
 * Triangles the assembly draws, counting every copy: a clone shares its
 * geometry but is drawn again on each frame, so 50,000 copies of a part of a
 * million triangles are 5e10 triangles from a few hundred bytes of references.
 */
export const MAX_3MF_TRIANGLES = 4_000_000;
/** Nesting of components; real assemblies are a few levels deep. */
export const MAX_3MF_DEPTH = 32;

/** Parse a 3MF 4×3 row-major transform string, with the Y/Z swap for Three.js. */
export const parse3mfTransform = (s: string): THREE.Matrix4 => {
    const v = s.trim().split(/\s+/).map(Number);
    if (v.length !== 12) return new THREE.Matrix4();
    // 3MF row-major: [m00 m01 m02 | m10 m11 m12 | m20 v21 m22 | tx ty tz]
    // Three.js column-major with Y↔Z swap:
    const m = new THREE.Matrix4();
    m.set(
        v[0], v[6], v[3], v[9],   // X row
        v[2], v[8], v[5], v[11],  // Y row (was Z)
        v[1], v[7], v[4], v[10],  // Z row (was Y)
        0, 0, 0, 1
    );
    return m;
};

export interface Mf3Assembly {
    root: THREE.Group;
    /** A limit left parts out (not counting a reference to an ancestor). */
    truncated: boolean;
}

/**
 * Place every item of `items` (the build, or each object when the build lists
 * none) under one root. `buildMesh` makes the mesh an object carries, and is
 * called once per object however often it is used.
 */
export function assemble3mf<O extends Mf3ObjectLike>(
    objects: ReadonlyMap<string, O>,
    items: readonly Mf3Reference[],
    buildMesh: (obj: O) => THREE.Object3D | null,
    budget: ExpansionBudget = new ExpansionBudget(MAX_3MF_NODES, MAX_3MF_DEPTH),
    triangleBudget: ExpansionBudget = new ExpansionBudget(MAX_3MF_TRIANGLES),
): Mf3Assembly {
    interface Built { proto: THREE.Object3D | null; nodes: number; triangles: number; placed: boolean }
    const memo = new Map<string, Built>();

    const countNodes = (o: THREE.Object3D) => {
        let n = 0;
        o.traverse(() => { n++; });
        return n;
    };

    const countTriangles = (o: THREE.Object3D) => {
        let n = 0;
        o.traverse(node => {
            const geometry = (node as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
            if (!geometry) return;
            n += (geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0) / 3;
        });
        return n;
    };

    const stopped = () => budget.exhausted || triangleBudget.exhausted;

    /** The object's own tree, built once. `undefined` when a limit refused it on this path. */
    const build = (id: string): Built | undefined => {
        const known = memo.get(id);
        if (known) return known;
        const obj = objects.get(id);
        if (!obj) {
            const none = { proto: null, nodes: 0, triangles: 0, placed: false };
            memo.set(id, none);
            return none;
        }
        const made = budget.enter(id, () => {
            const g = new THREE.Group();
            // The object's own triangles are charged before the mesh is made,
            // so a mesh the budget refuses is never allocated.
            const own = obj.triangles;
            const mesh = own === undefined || triangleBudget.take(own) ? buildMesh(obj) : null;
            if (mesh) {
                if (own === undefined) triangleBudget.take(countTriangles(mesh));
                g.add(mesh);
            }
            for (const comp of obj.components) {
                if (stopped()) break;
                const child = place(comp);
                if (child) g.add(child);
            }
            return g.children.length > 0 ? g : null;
        });
        // A refusal (cycle, depth, budget) is about this path only, so it is
        // not remembered; what was built is.
        if (made === undefined) return undefined;
        const built = {
            proto: made,
            nodes: made ? countNodes(made) : 0,
            triangles: made ? countTriangles(made) : 0,
            placed: false,
        };
        memo.set(id, built);
        return built;
    };

    /**
     * The referenced object, placed by the reference's transform. The first
     * use takes the built tree itself (already paid for while building it);
     * every further use is a clone, charged by its size. The transform goes
     * on a holder so the built tree keeps its identity matrix for the clones.
     */
    const place = (ref: Mf3Reference): THREE.Object3D | null => {
        const built = build(ref.objectid);
        if (!built?.proto) return null;
        let node: THREE.Object3D;
        if (!built.placed) {
            built.placed = true;
            node = built.proto;
        } else {
            if (!budget.take(built.nodes) || !triangleBudget.take(built.triangles)) return null;
            node = built.proto.clone();
        }
        const holder = new THREE.Group();
        holder.add(node);
        if (ref.transform) holder.applyMatrix4(parse3mfTransform(ref.transform));
        return holder;
    };

    const root = new THREE.Group();
    for (const item of items) {
        if (stopped()) break;
        const node = place(item);
        if (node) root.add(node);
    }
    return { root, truncated: budget.truncated || triangleBudget.exhausted };
}

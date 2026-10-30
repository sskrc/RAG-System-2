import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ExpansionBudget } from '../Common/parseLimits';
import { MAX_3MF_NODES, assemble3mf, type Mf3ObjectLike } from '../Specialized/threeMfAssembly';

interface Obj extends Mf3ObjectLike { mesh?: boolean }

const objects = (...list: Obj[]) => new Map(list.map(o => [o.id, o]));
const meshOf = (o: Obj) => (o.mesh ? new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()) : null);
const meshes = (root: THREE.Object3D) => {
    const out: THREE.Mesh[] = [];
    root.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh); });
    return out;
};
const at = (x: number) => `1 0 0 0 1 0 0 0 1 ${x} 0 0`;

describe('assemble3mf (PA-236)', () => {
    it('draws a part used twice by one assembly, in both places', () => {
        // The finding: the shared `visited` set returned null for the second use.
        const { root, truncated } = assemble3mf(objects(
            { id: 'bolt', components: [], mesh: true },
            { id: 'pair', components: [{ objectid: 'bolt', transform: at(0) }, { objectid: 'bolt', transform: at(10) }] },
        ), [{ objectid: 'pair' }], meshOf);
        const found = meshes(root);
        expect(found).toHaveLength(2);
        root.updateMatrixWorld(true);
        const xs = found.map(m => new THREE.Vector3().setFromMatrixPosition(m.matrixWorld).x).sort((a, b) => a - b);
        expect(xs).toEqual([0, 10]);
        // Built once, cloned: both copies draw the same geometry.
        expect(found[0].geometry).toBe(found[1].geometry);
        expect(truncated).toBe(false);
    });

    it('builds each object once, however often it is used', () => {
        let built = 0;
        assemble3mf(objects(
            { id: 'bolt', components: [], mesh: true },
            { id: 'pair', components: [{ objectid: 'bolt' }, { objectid: 'bolt' }, { objectid: 'bolt' }] },
        ), [{ objectid: 'pair' }, { objectid: 'pair' }], o => { built++; return meshOf(o); });
        expect(built).toBe(2);
    });

    it('stops two references per level over thirty levels on the budget, fast', () => {
        const list: Obj[] = [];
        for (let i = 0; i < 30; i++) list.push({ id: `L${i}`, components: [{ objectid: `L${i + 1}` }, { objectid: `L${i + 1}` }] });
        list.push({ id: 'L30', components: [], mesh: true });
        const started = Date.now();
        const { root, truncated } = assemble3mf(objects(...list), [{ objectid: 'L0' }], meshOf);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(truncated).toBe(true);
        let nodes = 0;
        root.traverse(() => { nodes++; });
        // Clones are charged; first uses are the built trees, a few nodes per object.
        expect(nodes).toBeLessThanOrEqual(MAX_3MF_NODES + 200);
        expect(meshes(root).length).toBeGreaterThan(1000);
    });

    it('refuses an object that contains itself, and still draws the rest', () => {
        const budget = new ExpansionBudget(MAX_3MF_NODES, 32);
        const { root } = assemble3mf(objects(
            { id: 'a', components: [{ objectid: 'b' }], mesh: true },
            { id: 'b', components: [{ objectid: 'a' }], mesh: true },
        ), [{ objectid: 'a' }], meshOf, budget);
        expect(meshes(root)).toHaveLength(2);
        expect(budget.cyclic).toBe(true);
    });

    it('skips references to objects that do not exist', () => {
        const { root } = assemble3mf(objects(
            { id: 'a', components: [{ objectid: 'missing' }], mesh: true },
        ), [{ objectid: 'a' }, { objectid: 'nope' }], meshOf);
        expect(meshes(root)).toHaveLength(1);
    });
});

describe('assemble3mf: triangles count (42c)', () => {
    const triangles = (count: number) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 9), 3));
        return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    };

    it('stops copies of a heavy part on the triangle budget, not only on the node count', () => {
        // 2,000 copies of a 10,000-triangle part: 2,000 nodes (far under the
        // node limit), 20 million triangles to draw on every frame.
        const refs = Array.from({ length: 2_000 }, () => ({ objectid: 'heavy' }));
        const { root, truncated } = assemble3mf(
            objects({ id: 'heavy', components: [], triangles: 10_000 } as Obj, { id: 'all', components: refs }),
            [{ objectid: 'all' }],
            () => triangles(10_000),
        );
        let drawn = 0;
        root.traverse(o => { const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined; if (g) drawn += g.getAttribute('position').count / 3; });
        expect(truncated).toBe(true);
        expect(drawn).toBeLessThanOrEqual(4_000_000);
    });

    it('does not build a mesh the budget has refused', () => {
        let built = 0;
        const { truncated } = assemble3mf(
            objects({ id: 'huge', components: [], triangles: 50_000_000 }),
            [{ objectid: 'huge' }],
            () => { built++; return triangles(1); },
            new ExpansionBudget(MAX_3MF_NODES, 32),
        );
        expect(built).toBe(0);
        expect(truncated).toBe(true);
    });
});

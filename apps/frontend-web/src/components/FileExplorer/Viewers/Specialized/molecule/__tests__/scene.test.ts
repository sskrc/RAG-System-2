import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { newAtom } from '../model';
import { atomColors, buildMolecule, pickAtom, visibleMask } from '../scene';

const atoms = [
    newAtom({ el: 'C', x: 0, y: 0, z: 0, chain: 'A' }),
    newAtom({ el: 'O', x: 1.2, y: 0, z: 0, chain: 'A' }),
    newAtom({ el: 'O', x: 0, y: 0, z: -3, resName: 'HOH', chain: 'B' }),
    newAtom({ el: 'H', x: -1, y: 0, z: 0, chain: 'A' }),
];
const bonds = [{ a: 0, b: 1, order: 2 as const }, { a: 0, b: 3, order: 1 as const }];
const ctx = { chainIndex: new Map([['A', 0], ['B', 1]]), bRange: null, chargeRange: null };

describe('scene', () => {
    it('instances one sphere per shown atom and two halves per bond line', () => {
        const colors = atomColors(atoms, 'element', ctx);
        const mask = visibleMask(atoms, { hideWater: true, hideHydrogens: false, hiddenChains: new Set() });
        expect([...mask]).toEqual([1, 1, 0, 1]);
        const built = buildMolecule(atoms, bonds, colors, mask, 'ballstick');
        const [spheres, sticks] = built.group.children as THREE.InstancedMesh[];
        expect(spheres.count).toBe(3);
        // The double bond is two parallel cylinders, each in two halves.
        expect(sticks.count).toBe(6);
        built.dispose();
        const lines = buildMolecule(atoms, bonds, colors, visibleMask(atoms, { hideWater: false, hideHydrogens: true, hiddenChains: new Set() }), 'lines');
        const geo = (lines.group.children[0] as THREE.LineSegments).geometry;
        // One bond (C=O) in two halves, plus a 3-segment cross for the lone water O.
        expect(geo.getAttribute('position').count).toBe((2 + 3) * 2);
        lines.dispose();
    });

    it('picks the front-most atom under the pointer', () => {
        const colors = atomColors(atoms, 'element', ctx);
        const mask = visibleMask(atoms, { hideWater: false, hideHydrogens: false, hiddenChains: new Set() });
        const built = buildMolecule(atoms, bonds, colors, mask, 'ballstick');
        const cam = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
        cam.position.set(0, 0, 20);
        cam.lookAt(0, 0, 0);
        cam.updateProjectionMatrix();
        // Centre: the carbon at z=0 is in front of the water at z=-3.
        expect(pickAtom(atoms, built, cam, 200, 200, 400, 400)).toBe(0);
        // Right of centre: the oxygen at x=1.2.
        const f = 1 / Math.tan((20 * Math.PI) / 180);
        const sx = 200 + (1.2 * f / 20) * 200;
        expect(pickAtom(atoms, built, cam, sx, 200, 400, 400)).toBe(1);
        expect(pickAtom(atoms, built, cam, 5, 5, 400, 400)).toBe(-1);
    });
});

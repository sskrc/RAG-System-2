import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { disposeObject3D, disposeThreeScene } from '../disposeThreeScene';

/** Count `dispose` events, which every three resource fires once per dispose(). */
const watch = (...resources: THREE.EventDispatcher<{ dispose: object }>[]) => {
    const counts = resources.map(() => 0);
    resources.forEach((r, i) => r.addEventListener('dispose', () => { counts[i]++; }));
    return counts;
};

describe('disposeThreeScene (PA-274)', () => {
    it('frees geometry, materials and their textures once each, and gives the context back', () => {
        const scene = new THREE.Scene();
        const map = new THREE.Texture();
        const shared = new THREE.BoxGeometry();
        const material = new THREE.MeshStandardMaterial({ map });
        scene.add(new THREE.Mesh(shared, material), new THREE.Mesh(shared, material));
        const uniformTexture = new THREE.Texture();
        const shader = new THREE.ShaderMaterial({ uniforms: { tex: { value: uniformTexture } } });
        scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), [shader, new THREE.MeshBasicMaterial()]));
        const background = new THREE.Texture();
        scene.background = background;
        const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 4);
        scene.add(instanced, new THREE.GridHelper(10, 10));

        const counts = watch(shared, material, map, shader, uniformTexture, background, instanced as unknown as THREE.EventDispatcher<{ dispose: object }>);
        const canvas = { remove: vi.fn() };
        const renderer = { dispose: vi.fn(), forceContextLoss: vi.fn(), domElement: canvas } as unknown as THREE.WebGLRenderer;
        const controls = { dispose: vi.fn() };

        disposeThreeScene(scene, renderer, controls);

        expect(counts).toEqual([1, 1, 1, 1, 1, 1, 1]);
        expect(renderer.dispose).toHaveBeenCalledTimes(1);
        // dispose() alone leaves the context to GC; this is what hands it back.
        expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
        expect(canvas.remove).toHaveBeenCalledTimes(1);
        expect(controls.dispose).toHaveBeenCalledTimes(1);
    });

    it('frees a skinned mesh\'s skeleton', () => {
        const bone = new THREE.Bone();
        const skeleton = new THREE.Skeleton([bone]);
        const dispose = vi.spyOn(skeleton, 'dispose');
        const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
        mesh.add(bone);
        mesh.bind(skeleton);
        disposeObject3D(mesh);
        expect(dispose).toHaveBeenCalled();
    });

    it('tolerates what is not there yet', () => {
        expect(() => disposeThreeScene(null, null, null)).not.toThrow();
        expect(() => disposeObject3D(undefined)).not.toThrow();
    });
});

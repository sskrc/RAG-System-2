// Tear-down for the three.js viewers.
//
// Each viewer used to free a different subset of what it made: one disposed
// geometry and materials but never their textures, one left the WebGL context
// for the garbage collector, one disposed the renderer but none of the
// per-vector geometry and materials or the OrbitControls (PA-274, PA-232,
// PA-272). A browser keeps only a handful of WebGL contexts, and a context and
// its textures are GPU memory that a closed preview should give back at once,
// not when GC gets round to it. This is the one place that knows the list.
//
// Only types are imported from three, so a viewer that loads three lazily
// does not pull it in through this module.

import type { Material, Object3D, Texture, WebGLRenderer } from 'three';

interface Disposable { dispose(): void }

const isTexture = (value: unknown): value is Texture =>
    !!value && typeof value === 'object' && (value as Texture).isTexture === true;

/** Every texture a material holds: its map slots, and the uniforms of a shader material. */
function collectTextures(material: Material, into: Set<Texture>): void {
    for (const value of Object.values(material)) {
        if (isTexture(value)) into.add(value);
    }
    const uniforms = (material as Material & { uniforms?: Record<string, { value?: unknown } | undefined> }).uniforms;
    if (!uniforms) return;
    for (const uniform of Object.values(uniforms)) {
        const value = uniform?.value;
        if (isTexture(value)) into.add(value);
        else if (Array.isArray(value)) for (const v of value) if (isTexture(v)) into.add(v);
    }
}

/**
 * Free everything under `root`: geometries, materials and the textures they
 * reference, skeleton bone textures, and the instance buffers of instanced
 * and batched meshes. Shared resources are freed once. The objects stay in
 * the tree; detach `root` first if it is being replaced.
 */
export function disposeObject3D(root: Object3D | null | undefined): void {
    if (!root) return;
    const geometries = new Set<Disposable>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    root.traverse((object) => {
        const node = object as Object3D & {
            geometry?: Disposable;
            material?: Material | Material[];
            skeleton?: Disposable;
            isInstancedMesh?: boolean;
            isBatchedMesh?: boolean;
            dispose?: () => void;
        };
        if (node.geometry) geometries.add(node.geometry);
        if (Array.isArray(node.material)) node.material.forEach((m) => materials.add(m));
        else if (node.material) materials.add(node.material);
        node.skeleton?.dispose();
        if (node.isInstancedMesh || node.isBatchedMesh) node.dispose?.();
    });
    for (const material of materials) {
        collectTextures(material, textures);
        material.dispose();
    }
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
}

/**
 * Free a viewer's whole scene and give its WebGL context back: the controls'
 * listeners, everything in the scene (and a background or environment
 * texture), the renderer's caches, the context itself (`forceContextLoss`,
 * which `dispose()` does not do), and the canvas element.
 */
export function disposeThreeScene(
    scene: Object3D | null | undefined,
    renderer: WebGLRenderer | null | undefined,
    controls?: Disposable | null,
): void {
    controls?.dispose();
    if (scene) {
        disposeObject3D(scene);
        const { background, environment } = scene as Object3D & { background?: unknown; environment?: unknown };
        if (isTexture(background)) background.dispose();
        if (isTexture(environment)) environment.dispose();
    }
    if (renderer) {
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
    }
}

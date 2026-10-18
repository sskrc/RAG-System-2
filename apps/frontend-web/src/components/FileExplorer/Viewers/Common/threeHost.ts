import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { disposeThreeScene } from './disposeThreeScene';

/** The device pixel ratio a viewer renders at: sharp on a phone, never more than 2× the work. */
export const VIEWER_MAX_PIXEL_RATIO = 2;

export interface ThreeHostOptions<C extends THREE.Camera> {
    camera: C;
    /** Orbit controls on the canvas (the default), or none for a viewer that drives the camera itself. */
    controls?: boolean;
    renderer?: THREE.WebGLRendererParameters;
    /**
     * Draw only when the camera moved or `invalidate()` was called: a large
     * scene redrawn at 60 fps while the reader looks at a side panel wastes
     * the battery.
     */
    renderOnDemand?: boolean;
}

export interface ThreeHost<C extends THREE.Camera> {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: C;
    controls: OrbitControls | null;
    /** Runs before every frame is drawn (an animation, a mixer); returns the undo. */
    onFrame: (callback: (deltaSeconds: number) => void) => () => void;
    /** Runs after the canvas changes size, with its new size. */
    onResize: (callback: (width: number, height: number) => void) => () => void;
    /**
     * Draws through another camera from now on (a viewer that switches between
     * perspective and orthographic); it is fitted to the canvas at once.
     */
    setCamera: (camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) => void;
    /** Asks for the next frame to be drawn (with `renderOnDemand`). */
    invalidate: () => void;
    /** Everything given back: the loop, the observer, the scene, the controls and the WebGL context. */
    dispose: () => void;
}

/**
 * The parts every three.js viewer needs, made once (architecture-review-stage-hooks-2026-10-18.md):
 * the renderer at a capped pixel ratio, its canvas in `container`, the
 * camera's aspect and the drawing size following the container (a
 * ResizeObserver: a panel opening resizes the viewer without a window
 * resize), orbit controls, the render loop, recovery from a lost WebGL
 * context, and the one way of giving it all back (`disposeThreeScene`).
 * Eight viewers each wrote these, with window or element resize, capped or
 * uncapped pixel ratios, and their own clean-up.
 */
export function createThreeHost<C extends THREE.PerspectiveCamera | THREE.OrthographicCamera>(
    container: HTMLElement,
    options: ThreeHostOptions<C>,
): ThreeHost<C> {
    const renderer = new THREE.WebGLRenderer({ antialias: true, ...options.renderer });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, VIEWER_MAX_PIXEL_RATIO));
    container.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const { camera } = options;
    const controls = options.controls === false ? null : new OrbitControls(camera, renderer.domElement);

    const frameCallbacks = new Set<(delta: number) => void>();
    const resizeCallbacks = new Set<(width: number, height: number) => void>();

    let active: THREE.PerspectiveCamera | THREE.OrthographicCamera = camera;
    let dirty = true;
    const resize = () => {
        const width = container.clientWidth;
        const height = container.clientHeight;
        if (width <= 0 || height <= 0) return;
        renderer.setSize(width, height);
        if (active instanceof THREE.PerspectiveCamera) {
            active.aspect = width / height;
        } else {
            const aspect = width / height;
            const halfHeight = (active.top - active.bottom) / 2;
            active.left = -halfHeight * aspect;
            active.right = halfHeight * aspect;
        }
        active.updateProjectionMatrix();
        dirty = true;
        resizeCallbacks.forEach((callback) => callback(width, height));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    // A lost context (the GPU reset, too many contexts open) is waited out
    // rather than left black: preventDefault asks the browser to restore it,
    // and three rebuilds its GPU resources on the next frame.
    let contextLost = false;
    const onLost = (event: Event) => {
        event.preventDefault();
        contextLost = true;
    };
    const onRestored = () => {
        contextLost = false;
        dirty = true;
    };
    renderer.domElement.addEventListener('webglcontextlost', onLost);
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);

    const clock = new THREE.Clock();
    let frame = 0;
    const loop = () => {
        frame = requestAnimationFrame(loop);
        const delta = clock.getDelta();
        if (contextLost) return;
        frameCallbacks.forEach((callback) => callback(delta));
        const moved = controls?.update() ?? false;
        if (options.renderOnDemand && !moved && !dirty) return;
        dirty = false;
        renderer.render(scene, active);
    };
    frame = requestAnimationFrame(loop);

    return {
        renderer,
        scene,
        camera,
        controls,
        onFrame: (callback) => {
            frameCallbacks.add(callback);
            return () => frameCallbacks.delete(callback);
        },
        setCamera: (next) => {
            active = next;
            resize();
        },
        invalidate: () => {
            dirty = true;
        },
        onResize: (callback) => {
            resizeCallbacks.add(callback);
            return () => resizeCallbacks.delete(callback);
        },
        dispose: () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            renderer.domElement.removeEventListener('webglcontextlost', onLost);
            renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
            frameCallbacks.clear();
            resizeCallbacks.clear();
            disposeThreeScene(scene, renderer, controls);
        },
    };
}

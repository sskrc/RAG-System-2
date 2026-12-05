// The streamlines as one three.js line set, coloured by the local direction
// (the absolute x, y, z of the unit tangent as red, green, blue: the usual
// fibre-orientation colouring). The colours are computed from the data.

import * as THREE from 'three';
import type { Tractogram } from './streamlines';

/** Vertices drawn at most (segments x 2): beyond this a share of the streamlines is left out. */
export const DRAW_VERTEX_BUDGET = 3_000_000;

export interface Bounds { center: THREE.Vector3; radius: number }

export interface BuiltLines {
    object: THREE.LineSegments;
    drawn: number;
    dispose: () => void;
}

/** Every `step`-th streamline up to the fraction; `fraction` 1 draws all. */
export function buildLines(t: Tractogram, fraction: number): BuiltLines {
    const lines = t.starts.length - 1;
    const want = Math.max(1, Math.round(lines * fraction));
    const step = lines / want;
    const picked: number[] = [];
    for (let k = 0; k < want; k++) picked.push(Math.min(lines - 1, Math.floor(k * step)));
    let segments = 0;
    for (const i of picked) segments += t.starts[i + 1] - t.starts[i] - 1;

    const pos = new Float32Array(segments * 6);
    const col = new Float32Array(segments * 6);
    const p = t.points;
    let o = 0;
    const tangentColour = (a: number, d: number, at: number) => {
        // The direction from point a to point d, as absolute components of a unit vector.
        const x = p[3 * d] - p[3 * a], y = p[3 * d + 1] - p[3 * a + 1], z = p[3 * d + 2] - p[3 * a + 2];
        const len = Math.hypot(x, y, z) || 1;
        col[at] = Math.abs(x) / len; col[at + 1] = Math.abs(y) / len; col[at + 2] = Math.abs(z) / len;
    };
    for (const i of picked) {
        const s = t.starts[i], e = t.starts[i + 1];
        for (let j = s; j < e - 1; j++) {
            const before = Math.max(s, j - 1), after = Math.min(e - 1, j + 2);
            for (let side = 0; side < 2; side++) {
                const idx = j + side;
                pos[o] = p[3 * idx]; pos[o + 1] = p[3 * idx + 1]; pos[o + 2] = p[3 * idx + 2];
                // Each vertex is coloured by the tangent around its own point.
                const lo = side === 0 ? before : j;
                const hi = side === 0 ? j + 1 : after;
                tangentColour(lo, hi, o);
                o += 3;
            }
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const material = new THREE.LineBasicMaterial({ vertexColors: true });
    const object = new THREE.LineSegments(geometry, material);
    object.frustumCulled = false;
    return { object, drawn: picked.length, dispose: () => { geometry.dispose(); material.dispose(); } };
}

export function boundsOf(t: Tractogram): Bounds {
    const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    const p = t.points;
    for (let i = 0; i < p.length; i += 3) {
        min.x = Math.min(min.x, p[i]); max.x = Math.max(max.x, p[i]);
        min.y = Math.min(min.y, p[i + 1]); max.y = Math.max(max.y, p[i + 1]);
        min.z = Math.min(min.z, p[i + 2]); max.z = Math.max(max.z, p[i + 2]);
    }
    if (!Number.isFinite(min.x)) return { center: new THREE.Vector3(), radius: 1 };
    return { center: min.clone().add(max).multiplyScalar(0.5), radius: Math.max(max.clone().sub(min).length() / 2, 1e-6) };
}

/** Total length (mm) and point count summed over streamlines. */
export function lengthStats(t: Tractogram): { meanLength: number; maxLength: number } {
    const p = t.points;
    const lines = t.starts.length - 1;
    let sum = 0, max = 0;
    for (let i = 0; i < lines; i++) {
        let len = 0;
        for (let j = t.starts[i]; j < t.starts[i + 1] - 1; j++) {
            len += Math.hypot(p[3 * j + 3] - p[3 * j], p[3 * j + 4] - p[3 * j + 1], p[3 * j + 5] - p[3 * j + 2]);
        }
        sum += len;
        if (len > max) max = len;
    }
    return { meanLength: lines ? sum / lines : 0, maxLength: max };
}

import * as THREE from 'three';
import { SCALAR_RAMP } from './palette';

/** An object whose points can be coloured by a per-point value. */
export interface ColorTarget {
    object: THREE.Mesh | THREE.LineSegments | THREE.Points;
    /** Value per point of the object's geometry, by array name. */
    values: Map<string, Float32Array>;
}

/** What the viewer needs to offer a choice of arrays to colour by. */
export interface ScalarSet {
    names: string[];
    /** The array coloured at first ('' for none). */
    initial: string;
    /** Range of each array over the whole model. */
    ranges: Record<string, [number, number]>;
    apply(name: string): void;
}

const rampColor = (t: number, out: THREE.Color) => {
    const stops = SCALAR_RAMP.length - 1;
    const x = Math.min(1, Math.max(0, t)) * stops;
    const i = Math.min(stops - 1, Math.floor(x));
    out.setHex(SCALAR_RAMP[i]).lerp(new THREE.Color(SCALAR_RAMP[i + 1]), x - i);
};

/** `linear-gradient(...)` of the ramp, for the legend. */
export const scalarRampCss = (): string =>
    `linear-gradient(to right, ${SCALAR_RAMP.map((c) => `#${c.toString(16).padStart(6, '0')}`).join(', ')})`;

/** The material's own colour, kept while a scalar paints over it. */
const restoreColor = (m: THREE.Material) => {
    const base = m.userData.baseColor as number | undefined;
    if (base !== undefined) (m as THREE.MeshStandardMaterial).color?.setHex(base);
};

const materialsOf = (object: ColorTarget['object']): THREE.Material[] =>
    Array.isArray(object.material) ? object.material : [object.material];

export function createScalarSet(targets: ColorTarget[], initial = ''): ScalarSet | null {
    const names: string[] = [];
    // The names are the file's: no prototype, so `constructor` is a name like any other.
    const ranges = Object.create(null) as Record<string, [number, number]>;
    for (const target of targets) {
        for (const [name, values] of target.values) {
            let range = ranges[name];
            if (!range) {
                range = [Infinity, -Infinity];
                ranges[name] = range;
                names.push(name);
            }
            for (let i = 0; i < values.length; i++) {
                const v = values[i];
                if (!Number.isFinite(v)) continue;
                if (v < range[0]) range[0] = v;
                if (v > range[1]) range[1] = v;
            }
        }
    }
    if (names.length === 0) return null;
    for (const name of names) {
        if (ranges[name][0] > ranges[name][1]) ranges[name] = [0, 0];
    }

    const apply = (name: string) => {
        const color = new THREE.Color();
        for (const target of targets) {
            const geometry = target.object.geometry as THREE.BufferGeometry;
            const count = geometry.getAttribute('position').count;
            const values = target.values.get(name);
            if (!name || !values) {
                geometry.deleteAttribute('color');
                for (const m of materialsOf(target.object)) {
                    (m as THREE.MeshStandardMaterial).vertexColors = false;
                    restoreColor(m);
                    m.needsUpdate = true;
                }
                continue;
            }
            const [lo, hi] = ranges[name];
            const span = hi - lo || 1;
            const out = new Float32Array(count * 3);
            for (let i = 0; i < count; i++) {
                rampColor(Number.isFinite(values[i]) ? (values[i] - lo) / span : 0, color);
                out[i * 3] = color.r;
                out[i * 3 + 1] = color.g;
                out[i * 3 + 2] = color.b;
            }
            geometry.setAttribute('color', new THREE.BufferAttribute(out, 3));
            for (const m of materialsOf(target.object)) {
                if (m.userData.baseColor === undefined) m.userData.baseColor = (m as THREE.MeshStandardMaterial).color?.getHex();
                (m as THREE.MeshStandardMaterial).vertexColors = true;
                (m as THREE.MeshStandardMaterial).color?.setHex(0xffffff);
                m.needsUpdate = true;
            }
        }
    };
    const start = names.includes(initial) ? initial : '';
    apply(start);
    return { names, initial: start, ranges, apply };
}

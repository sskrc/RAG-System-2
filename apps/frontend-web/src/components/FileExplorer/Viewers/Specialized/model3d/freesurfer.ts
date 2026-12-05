import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, plainMesh, standardMaterial, type Model3dResult } from './build';
import { createScalarSet, type ColorTarget, type ScalarSet } from './scalars';

// FreeSurfer's brain surfaces and what hangs on them, all big-endian:
//  - a triangle surface (`lh.pial`, `lh.inflated`, `lh.smoothwm`, `lh.sphere`):
//    `FF FF FE`, a creator line ended by a blank line, the vertex and face
//    counts, the points (x right, y anterior, z superior, in mm), the faces.
//  - a curvature file (`lh.curv`, also thickness and sulc under other names,
//    stored as curv): one value per vertex.
//  - an annotation (`lh.aparc.annot`): a label per vertex and the colour table
//    that names the labels.
// A curv or annot has no shape of its own: it is drawn on the surface file
// next to it (same folder, or the `surf` folder beside `label`).

export const SURFACE_EXTENSIONS = ['pial', 'inflated', 'smoothwm', 'sphere'] as const;

const SURFACE_MAGIC = 0xfffffe;
const CURV_MAGIC = 0xffffff;

const view = (b: ArrayBuffer) => new DataView(b);
const magic3 = (dv: DataView) => (dv.byteLength >= 3 ? (dv.getUint8(0) << 16) | (dv.getUint8(1) << 8) | dv.getUint8(2) : -1);

interface Surface { positions: Float32Array; faces: number[]; vertices: number }

function parseSurface(buffer: ArrayBuffer): Surface {
    const dv = view(buffer);
    const magic = magic3(dv);
    if (magic !== SURFACE_MAGIC) {
        throw new Error(magic === 0xffffff || magic === 0xfffffd
            ? 'This FreeSurfer surface is a quadrangle surface (an older form); only triangle surfaces are read'
            : 'Not a FreeSurfer surface (the file does not start with FF FF FE)');
    }
    let at = 3;
    // the creator text ends at a blank line
    while (at + 1 < Math.min(dv.byteLength, 4096) && !(dv.getUint8(at) === 10 && dv.getUint8(at + 1) === 10)) at++;
    at += 2;
    const nv = dv.getInt32(at), nf = dv.getInt32(at + 4);
    at += 8;
    if (!(nv > 0 && nv <= MAX_POINTS) || !(nf >= 0 && nf <= MAX_TRIANGLES)) throw new Error('This FreeSurfer surface is larger than the viewer reads');
    if (at + nv * 12 + nf * 12 > dv.byteLength) throw new Error('This FreeSurfer surface is cut short');
    // x right, y anterior, z superior  ->  the scene's x (patient's right to the left of the screen), y up, z toward the viewer
    const positions = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) {
        positions[i * 3] = -dv.getFloat32(at + i * 12);
        positions[i * 3 + 1] = dv.getFloat32(at + i * 12 + 8);
        positions[i * 3 + 2] = dv.getFloat32(at + i * 12 + 4);
    }
    at += nv * 12;
    const faces: number[] = [];
    for (let i = 0; i < nf; i++) {
        const a = dv.getInt32(at + i * 12), b = dv.getInt32(at + i * 12 + 4), c = dv.getInt32(at + i * 12 + 8);
        if (a >= 0 && b >= 0 && c >= 0 && a < nv && b < nv && c < nv) faces.push(a, b, c);
    }
    return { positions, faces, vertices: nv };
}

/** One value per vertex, from the new curvature form (`FF FF FF`) or the old one (3 byte count, hundredths in 16 bits). */
function parseCurv(buffer: ArrayBuffer): Float32Array {
    const dv = view(buffer);
    if (magic3(dv) === CURV_MAGIC) {
        const n = dv.getInt32(3);
        const per = dv.getInt32(11);
        if (!(n > 0 && n <= MAX_POINTS) || per !== 1 || 15 + n * 4 > dv.byteLength) throw new Error('This FreeSurfer curvature file is damaged');
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = dv.getFloat32(15 + i * 4);
        return out;
    }
    const n = magic3(dv);
    if (!(n > 0 && n <= MAX_POINTS) || 6 + n * 2 > dv.byteLength) throw new Error('Not a FreeSurfer curvature file');
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = dv.getInt16(6 + i * 2) / 100;
    return out;
}

interface Annotation { vertices: number; /** per vertex, an index into `labels`, or -1 */ index: Int32Array; labels: { name: string; color: number }[] }

function parseAnnot(buffer: ArrayBuffer): Annotation {
    const dv = view(buffer);
    const n = dv.getInt32(0);
    if (!(n > 0 && n <= MAX_POINTS) || 4 + n * 8 > dv.byteLength) throw new Error('Not a FreeSurfer annotation file');
    const packed = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
        const v = dv.getInt32(4 + i * 8);
        if (v >= 0 && v < n) packed[v] = dv.getInt32(8 + i * 8);
    }
    let at = 4 + n * 8;
    const text = (len: number) => {
        const s = new TextDecoder('latin1').decode(new Uint8Array(buffer, at, len)).replace(/\0+$/, '');
        at += len;
        return s;
    };
    const labels: { name: string; color: number; key: number }[] = [];
    // tag 1 (the old colour table), then the table: a version (or the count), the file it came from, the entries
    if (at + 8 <= dv.byteLength && dv.getInt32(at) === 1) {
        at += 4;
        const version = dv.getInt32(at);
        at += 4;
        let entries: number;
        if (version > 0) {
            entries = version;
            at += 4 + dv.getInt32(at);
        } else {
            at += 4; // the largest structure number
            at += 4 + dv.getInt32(at);
            entries = dv.getInt32(at);
            at += 4;
        }
        for (let i = 0; i < entries && at + 8 <= dv.byteLength; i++) {
            if (version <= 0) at += 4; // the structure number
            const len = dv.getInt32(at);
            at += 4;
            if (len < 0 || at + len + 16 > dv.byteLength) break;
            const name = text(len);
            const r = dv.getInt32(at), g = dv.getInt32(at + 4), b = dv.getInt32(at + 8);
            at += 16;
            labels.push({ name, color: ((r & 255) << 16) | ((g & 255) << 8) | (b & 255), key: (r & 255) | ((g & 255) << 8) | ((b & 255) << 16) });
        }
    }
    const byKey = new Map(labels.map((l, i) => [l.key, i]));
    const index = new Int32Array(n);
    for (let v = 0; v < n; v++) index[v] = packed[v] < 0 ? -1 : byKey.get(packed[v]) ?? -1;
    return { vertices: n, index, labels: labels.map(({ name, color }) => ({ name, color })) };
}

const stemOf = (filename: string) => filename.slice(filename.lastIndexOf('/') + 1).split('.')[0];

async function tryRead(readSibling: (path: string) => Promise<ArrayBuffer>, paths: string[]): Promise<{ path: string; buffer: ArrayBuffer } | null> {
    for (const path of paths) {
        try {
            return { path, buffer: await readSibling(path) };
        } catch {
            // not there: the next place
        }
    }
    return null;
}


/** Paints a label colour on every vertex (the label's own colour; grey where there is none). */
function annotationColors(a: Annotation, n: number, unlabelled: THREE.Color): Float32Array {
    const out = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let v = 0; v < n; v++) {
        const label = v < a.vertices ? a.index[v] : -1;
        if (label >= 0) c.setHex(a.labels[label].color);
        else c.copy(unlabelled);
        out[v * 3] = c.r;
        out[v * 3 + 1] = c.g;
        out[v * 3 + 2] = c.b;
    }
    return out;
}

const UNLABELLED = 0x8a8a8a;

export async function loadFreesurfer(
    ext: string,
    buffer: ArrayBuffer,
    filename: string,
    readSibling: (path: string) => Promise<ArrayBuffer>,
): Promise<Model3dResult> {
    const stem = stemOf(filename);
    const isSurface = (SURFACE_EXTENSIONS as readonly string[]).includes(ext);
    let surface: Surface;
    let curvs = new Map<string, Float32Array>();
    const annots = new Map<string, Annotation>();

    if (isSurface) {
        surface = parseSurface(buffer);
        // what the folder has for this hemisphere: curvature, thickness, sulci, and the cortical parcellation
        for (const name of ['curv', 'thickness', 'sulc']) {
            const hit = await tryRead(readSibling, [`${stem}.${name}`]);
            if (!hit) continue;
            try {
                const values = parseCurv(hit.buffer);
                if (values.length === surface.vertices) curvs.set(name, values);
            } catch {
                // a file of that name that is not one: left out
            }
        }
        const hit = await tryRead(readSibling, [`../label/${stem}.aparc.annot`, `${stem}.aparc.annot`]);
        if (hit) {
            try {
                const a = parseAnnot(hit.buffer);
                if (a.vertices === surface.vertices && a.labels.length > 0) annots.set('aparc', a);
            } catch {
                // left out
            }
        }
    } else {
        // curv or annot: the surface it belongs to
        const candidates = [...SURFACE_EXTENSIONS.flatMap((s) => [`${stem}.${s}`, `../surf/${stem}.${s}`]), `${stem}.white`, `../surf/${stem}.white`];
        const found = await tryRead(readSibling, candidates);
        const own = ext === 'curv' ? { kind: 'curv' as const, values: parseCurv(buffer) } : { kind: 'annot' as const, annotation: parseAnnot(buffer) };
        if (!found) {
            const what = own.kind === 'curv' ? `${own.values.length.toLocaleString()} values` : `${own.annotation.labels.length} labels over ${own.annotation.vertices.toLocaleString()} vertices`;
            throw new Error(`This FreeSurfer ${ext} file holds ${what} but no shape: put the surface of the same hemisphere (${stem}.pial, ${stem}.white or ${stem}.inflated) next to it to see it drawn`);
        }
        surface = parseSurface(found.buffer);
        const count = own.kind === 'curv' ? own.values.length : own.annotation.vertices;
        if (count !== surface.vertices) {
            throw new Error(`This ${ext} file has ${count.toLocaleString()} vertices but ${found.path} has ${surface.vertices.toLocaleString()}: they are not of the same subject`);
        }
        if (own.kind === 'curv') curvs = new Map([[filename.split('.').slice(1, -1).join('.') || 'curv', own.values]]);
        else annots.set(filename.split('.').slice(1, -1).join('.') || 'annotation', own.annotation);
    }

    const mesh = plainMesh(surface.positions, surface.faces, standardMaterial(undefined, { flatShading: false }));
    const targets: ColorTarget[] = [{ object: mesh, values: curvs }];
    const numeric = curvs.size > 0 ? createScalarSet(targets, '') : null;
    const colors = new Map<string, Float32Array>();
    const unlabelled = new THREE.Color(UNLABELLED);
    for (const [name, a] of annots) colors.set(`${name} (${a.labels.length})`, annotationColors(a, surface.vertices, unlabelled));
    const names = [...(numeric?.names ?? []), ...colors.keys()];
    if (names.length === 0) return { object: mesh };

    const geometry = mesh.geometry as THREE.BufferGeometry;
    const material = mesh.material as THREE.MeshStandardMaterial;
    const set: ScalarSet = {
        names,
        initial: '',
        ranges: numeric?.ranges ?? {},
        apply(name) {
            const paint = colors.get(name);
            if (paint) {
                numeric?.apply('');
                geometry.setAttribute('color', new THREE.BufferAttribute(paint, 3));
                if (material.userData.baseColor === undefined) material.userData.baseColor = material.color.getHex();
                material.vertexColors = true;
                material.color.setHex(0xffffff);
                material.needsUpdate = true;
            } else if (numeric) {
                numeric.apply(name);
            }
        },
    };
    const first = ext === 'curv' ? curvs.keys().next().value : ext === 'annot' ? colors.keys().next().value : curvs.has('curv') ? 'curv' : colors.keys().next().value;
    set.initial = first ?? '';
    set.apply(set.initial);
    return { object: mesh, scalars: set };
}

/**
 * Reads a Rhino 3DM file with rhino3dm (openNURBS in WASM), off the page.
 *
 * rhino3dm's embind glue builds its invokers with `new Function`, which the
 * app's CSP does not allow. Like the STEP importer (stepImport.worker.ts) it
 * runs in a worker, and the worker's own response carries `'unsafe-eval'`:
 * Caddy serves `/assets/rhino3dm.worker-*` with it (setup/container/80-caddy.sh),
 * so the eval stays in a context with no DOM and no cookies. The file name is
 * what that rule matches.
 *
 * Meshes come from the file's own meshes, from each Brep face's render mesh
 * (when the file stored one) and from a SubD's control net. Curves are
 * sampled into polylines. Nothing is meshed from a Brep that has no render mesh.
 */
import type { RhinoModule } from 'rhino3dm';
import type { Cad3dGroup, Cad3dLine, Cad3dMesh, Cad3dModel } from './types';
import { MAX_TRIANGLES } from './types';

export interface RhinoRequest { id: number; buffer: ArrayBuffer }
export type RhinoResponse = { id: number; model: Cad3dModel } | { id: number; error: string };

// A variable, so the bundler leaves the import to the browser (the file is in public/libs/).
const RHINO_URL = '/libs/rhino3dm/rhino3dm.module.min.js';

let rhino: Promise<RhinoModule> | null = null;
const loadRhino = () => {
    if (!rhino) {
        rhino = import(/* @vite-ignore */ RHINO_URL).then((m: { default: () => Promise<RhinoModule> }) => m.default());
        rhino.catch(() => { rhino = null; });
    }
    return rhino;
};

interface Rgba { r: number; g: number; b: number }
const hex = (c: Rgba | undefined): number | null => {
    if (!c) return null;
    const v = (c.r << 16) | (c.g << 8) | c.b;
    return v === 0 ? null : v; // black is "not set": it would vanish on the dark ground
};

/** rhino3dm objects live in the WASM heap; the typings leave `delete` out. */
const free = (o: unknown) => (o as { delete?: () => void }).delete?.();

interface Buffers { position: Float32Array; normal?: Float32Array; index: Uint32Array }

const SAMPLES = 48;

function read(r: RhinoModule, buffer: ArrayBuffer): { model: Cad3dModel; transfer: ArrayBuffer[] } {
    const doc = r.File3dm.fromByteArray(new Uint8Array(buffer));
    const transfer: ArrayBuffer[] = [];
    const layersTable = doc.layers();
    const ids = new Map<string, number>();
    const rawLayers: { name: string; visible: boolean; color: number | null; id: string; parent: string }[] = [];
    for (let i = 0; i < layersTable.count; i++) {
        const l = layersTable.get(i);
        rawLayers.push({ name: l.name, visible: l.visible, color: hex(l.color as Rgba), id: l.id, parent: l.parentLayerId });
        ids.set(l.id, i);
    }
    const counts = new Array<number>(rawLayers.length).fill(0);
    const meshes: Cad3dMesh[] = [];
    const lines: Cad3dLine[] = [];
    const objects = doc.objects();
    let triangles = 0;
    let capped = false;
    let withoutMesh = 0;
    const addMesh = (m: { toThreejsBuffers(up: boolean): object; delete(): void }, name: string, group: number, color: number | null) => {
        const b = m.toThreejsBuffers(false) as Buffers;
        m.delete();
        if (triangles + b.index.length / 3 > MAX_TRIANGLES) { capped = true; return; }
        triangles += b.index.length / 3;
        meshes.push({ name, group, color, colors: null, translucent: false, position: b.position, normal: b.normal ?? null, index: b.index });
        transfer.push(b.position.buffer as ArrayBuffer, b.index.buffer as ArrayBuffer);
        if (b.normal) transfer.push(b.normal.buffer as ArrayBuffer);
    };
    for (let i = 0; i < objects.count && !capped; i++) {
        const obj = objects.get(i);
        const geo = obj.geometry();
        const attr = obj.attributes();
        const group = Math.max(0, attr.layerIndex);
        const color = attr.colorSource === r.ObjectColorSource.ColorFromObject ? hex(attr.objectColor as Rgba) : rawLayers[group]?.color ?? null;
        const name = attr.name || '';
        counts[group] = (counts[group] ?? 0) + 1;
        const type = geo.constructor.name;
        if (type === 'Mesh') {
            addMesh(geo as unknown as Parameters<typeof addMesh>[0], name, group, color);
            continue;
        }
        if (type === 'Brep' || type === 'Extrusion') {
            const brep = type === 'Brep' ? geo as unknown as InstanceType<typeof r.Brep> : (geo as unknown as InstanceType<typeof r.Extrusion>).toBrep(true);
            const faces = brep.faces();
            let got = false;
            for (let f = 0; f < faces.count; f++) {
                const face = faces.get(f);
                const m = face.getMesh(r.MeshType.Any);
                if (m) { addMesh(m as unknown as Parameters<typeof addMesh>[0], name, group, color); got = true; }
                free(face);
            }
            free(faces);
            if (!got) withoutMesh += 1;
            continue;
        }
        if (type === 'SubD') {
            // the typings declare no argument; the call takes the SubD
            const m = (r.Mesh.createFromSubDControlNet as (subd: unknown) => ReturnType<typeof r.Mesh.createFromSubDControlNet>).call(r.Mesh, geo);
            if (m) addMesh(m as unknown as Parameters<typeof addMesh>[0], name, group, color);
            continue;
        }
        if (type === 'NurbsCurve' || type === 'PolylineCurve' || type === 'LineCurve' || type === 'ArcCurve' || type === 'PolyCurve') {
            const curve = geo as unknown as InstanceType<typeof r.Curve>;
            const [t0, t1] = curve.domain as number[];
            const pts = new Float32Array((SAMPLES + 1) * 3);
            for (let s = 0; s <= SAMPLES; s++) {
                const p = curve.pointAt(t0 + ((t1 - t0) * s) / SAMPLES) as number[];
                pts[s * 3] = p[0]; pts[s * 3 + 1] = p[1]; pts[s * 3 + 2] = p[2];
            }
            lines.push({ name, group, color, positions: pts });
            transfer.push(pts.buffer);
        }
    }
    const groups: Cad3dGroup[] = rawLayers.map((l, id) => ({
        id, name: l.name, kind: 'Layer', parent: ids.get(l.parent) ?? null, count: counts[id] ?? 0, visible: l.visible,
    }));
    const notes: string[] = [];
    if (capped) notes.push('truncated');
    if (withoutMesh > 0) notes.push('noRenderMesh');
    const info: [string, string][] = [
        ['Objects', String(objects.count)],
        ['Layers', String(rawLayers.length)],
        ['Triangles', Math.round(triangles).toLocaleString()],
        ['Curves', String(lines.length)],
    ];
    if (withoutMesh > 0) info.push(['Breps without a render mesh', String(withoutMesh)]);
    return { model: { format: '3DM', meshes, lines, groups, info, notes }, transfer };
}

self.onmessage = async (event: MessageEvent<RhinoRequest>) => {
    const { id, buffer } = event.data;
    try {
        const r = await loadRhino();
        const { model, transfer } = read(r, buffer);
        (self as unknown as Worker).postMessage({ id, model } satisfies RhinoResponse, { transfer });
    } catch (error) {
        (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) } satisfies RhinoResponse);
    }
};

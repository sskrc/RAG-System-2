import { unzipSync } from 'fflate';
import { MAX_FILE_BYTES, MAX_TRIANGLES, type Cad3dGroup, type Cad3dMesh, type Cad3dModel } from './types';

// IFC (STEP text): web-ifc (WASM, from /libs/web-ifc/, single thread so no
// cross-origin isolation is needed) meshes the elements; the spatial
// structure (project, site, building, storey, space) gives the groups. All
// elements of one container are merged into one mesh (vertex colours), so a
// building is a few hundred draw calls at most.

const SPATIAL = /^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|SPACE|FACILITY|FACILITYPART|BRIDGE|BRIDGEPART|ROAD|ROADPART|RAILWAY|RAILWAYPART|MARINEFACILITY|MARINEPART|EXTERNALSPATIALELEMENT|SPATIALZONE)$/i;

/** A node of web-ifc's spatial structure (its helper type is not exported). */
interface Node { expressID: number; type: string; children?: Node[] }

interface Acc { pos: number[]; nor: number[]; col: number[]; idx: number[] }
const newAcc = (): Acc => ({ pos: [], nor: [], col: [], idx: [] });

/** `.ifczip` is a zip around one `.ifc`; only that entry is inflated, and only if it stays under the file limit. */
function ifcFromZip(bytes: Uint8Array): Uint8Array {
    let found: Uint8Array | undefined;
    let taken = false;
    let tooLarge = false;
    try {
        const files = unzipSync(bytes, {
            filter: (file) => {
                if (!/\.ifc$/i.test(file.name) || taken) return false;
                if (file.originalSize > MAX_FILE_BYTES) { tooLarge = true; return false; }
                taken = true;
                return true;
            },
        });
        found = Object.values(files)[0];
    } catch {
        throw new Error('not an IFC zip');
    }
    if (!found) throw new Error(tooLarge ? 'IFC in the zip is too large' : 'no .ifc in the zip');
    return found;
}

export async function readIfc(input: Uint8Array): Promise<Cad3dModel> {
    const bytes = input[0] === 0x50 && input[1] === 0x4b ? ifcFromZip(input) : input;
    const { IfcAPI } = await import('web-ifc');
    const api = new IfcAPI();
    api.SetWasmPath('/libs/web-ifc/', true);
    await api.Init(undefined, true);
    const model = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: true });
    try {
        const groups: Cad3dGroup[] = [];
        const elementGroup = new Map<number, number>();
        const nameOf = (id: number): string => {
            try {
                const line = api.GetLine(model, id);
                return String(line?.Name?.value ?? line?.LongName?.value ?? '');
            } catch { return ''; }
        };
        const walk = (node: Node, parent: number | null) => {
            if (SPATIAL.test(node.type) && groups.length < 5000) {
                const id = groups.length;
                let kind = node.type;
                try { kind = api.GetNameFromTypeCode(api.GetLine(model, node.expressID).type); } catch { /* the raw name stays */ }
                groups.push({ id, name: nameOf(node.expressID), kind, parent, count: 0, visible: true });
                for (const child of node.children ?? []) walk(child, id);
                return;
            }
            // an element: it belongs to the nearest container above it, and so do the parts under it
            const owner = parent ?? -1;
            const stack = [node];
            while (stack.length) {
                const n = stack.pop() as Node;
                elementGroup.set(n.expressID, owner);
                if (owner >= 0) groups[owner].count += 1;
                for (const c of n.children ?? []) stack.push(c);
            }
        };
        const root = await api.properties.getSpatialStructure(model);
        walk(root, null);

        const opaque = new Map<number, Acc>();
        const glass = new Map<number, Acc>();
        let triangles = 0;
        let capped = false;
        api.StreamAllMeshes(model, (flat) => {
            if (capped) { flat.delete?.(); return; }
            const owner = elementGroup.get(flat.expressID) ?? -1;
            for (let i = 0; i < flat.geometries.size(); i++) {
                const placed = flat.geometries.get(i);
                const geometry = api.GetGeometry(model, placed.geometryExpressID);
                const vertices = api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize());
                const index = api.GetIndexArray(geometry.GetIndexData(), geometry.GetIndexDataSize());
                if (triangles + index.length / 3 > MAX_TRIANGLES) { capped = true; geometry.delete(); break; }
                triangles += index.length / 3;
                const m = placed.flatTransformation;
                const translucent = placed.color.w < 0.99;
                const target = translucent ? glass : opaque;
                let acc = target.get(owner);
                if (!acc) { acc = newAcc(); target.set(owner, acc); }
                const base = acc.pos.length / 3;
                for (let v = 0; v < vertices.length; v += 6) {
                    const x = vertices[v], y = vertices[v + 1], z = vertices[v + 2];
                    const nx = vertices[v + 3], ny = vertices[v + 4], nz = vertices[v + 5];
                    acc.pos.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
                    acc.nor.push(m[0] * nx + m[4] * ny + m[8] * nz, m[1] * nx + m[5] * ny + m[9] * nz, m[2] * nx + m[6] * ny + m[10] * nz);
                    acc.col.push(placed.color.x, placed.color.y, placed.color.z);
                }
                for (let k = 0; k < index.length; k++) acc.idx.push(base + index[k]);
                geometry.delete();
            }
            flat.delete?.();
        });

        const meshes: Cad3dMesh[] = [];
        const emit = (map: Map<number, Acc>, translucent: boolean) => {
            for (const [owner, acc] of map) {
                meshes.push({
                    name: owner >= 0 ? groups[owner].name : '',
                    group: owner,
                    color: null,
                    colors: Float32Array.from(acc.col),
                    translucent,
                    position: Float32Array.from(acc.pos),
                    normal: Float32Array.from(acc.nor),
                    index: Uint32Array.from(acc.idx),
                });
            }
        };
        emit(opaque, false);
        emit(glass, true);
        // Elements the structure does not place go in a container of their own.
        if (meshes.some((m) => m.group === -1)) {
            const id = groups.length;
            groups.push({ id, name: '', kind: 'Unassigned', parent: null, count: 0, visible: true });
            for (const m of meshes) if (m.group === -1) m.group = id;
        }
        const project = groups.find((g) => g.parent === null);
        return {
            format: 'IFC',
            meshes,
            lines: [],
            groups,
            info: [
                ['Schema', api.GetModelSchema(model)],
                ['Project', project?.name ?? ''],
                ['Elements', elementGroup.size.toLocaleString()],
                ['Triangles', Math.round(triangles).toLocaleString()],
            ],
            notes: capped ? ['truncated'] : [],
        };
    } finally {
        api.CloseModel(model);
        api.Dispose();
    }
}

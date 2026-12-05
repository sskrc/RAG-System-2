// A schematic as one instanced mesh of boxes: air is skipped, and so is every
// block that is enclosed on all six sides (nobody sees it).

import * as THREE from 'three';
import { isAir, type Voxels } from './nbt';
import { blockColor } from './palette';

const MAX_INSTANCES = 250_000;

export interface VoxelMesh { mesh: THREE.InstancedMesh; count: number; capped: boolean; size: THREE.Vector3 }

export function buildVoxelMesh(v: Voxels): VoxelMesh {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshLambertMaterial();
    // Count first, so the mesh is allocated once.
    type Item = { x: number; y: number; z: number; color: THREE.Color };
    const items: Item[] = [];
    let capped = false;
    let x1 = 0, y1 = 0, z1 = 0;
    const colors = new Map<string, THREE.Color>();
    for (const r of v.regions) {
        const air = r.palette.map(isAir);
        const solid = (x: number, y: number, z: number): boolean =>
            x >= 0 && y >= 0 && z >= 0 && x < r.sx && y < r.sy && z < r.sz && !air[r.cells[(y * r.sz + z) * r.sx + x]];
        for (let y = 0; y < r.sy && !capped; y++) {
            for (let z = 0; z < r.sz && !capped; z++) {
                for (let x = 0; x < r.sx; x++) {
                    const i = r.cells[(y * r.sz + z) * r.sx + x];
                    if (air[i]) continue;
                    if (solid(x - 1, y, z) && solid(x + 1, y, z) && solid(x, y - 1, z) && solid(x, y + 1, z) && solid(x, y, z - 1) && solid(x, y, z + 1)) continue;
                    if (items.length >= MAX_INSTANCES) { capped = true; break; }
                    const name = r.palette[i];
                    let c = colors.get(name);
                    if (!c) { c = new THREE.Color(blockColor(name)); colors.set(name, c); }
                    items.push({ x: r.x + x, y: r.y + y, z: r.z + z, color: c });
                    x1 = Math.max(x1, r.x + x + 1); y1 = Math.max(y1, r.y + y + 1); z1 = Math.max(z1, r.z + z + 1);
                }
            }
        }
    }
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, items.length));
    const m = new THREE.Matrix4();
    items.forEach((it, i) => {
        m.makeTranslation(it.x + 0.5, it.y + 0.5, it.z + 0.5);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, it.color);
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return { mesh, count: items.length, capped, size: new THREE.Vector3(x1, y1, z1) };
}

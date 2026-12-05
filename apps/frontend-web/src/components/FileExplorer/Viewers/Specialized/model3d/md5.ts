import * as THREE from 'three';
import { MAX_POINTS, plainMesh, reverseWinding, standardMaterial, zUpToYUp } from './build';
import { TAG_COLORS } from './palette';

// id Tech 4 .md5mesh: joints in a bind pose, vertices weighted to them. The
// bind pose is drawn; .md5anim is not read.

export function parseMd5Mesh(text: string): THREE.Group {
    if (!/^MD5Version\s+10/m.test(text)) throw new Error('Not an MD5 mesh');
    const jointBlock = /joints\s*\{([\s\S]*?)\n\s*\}/.exec(text);
    if (!jointBlock) throw new Error('No joints block');
    const joints: { p: THREE.Vector3; q: THREE.Quaternion }[] = [];
    const jointRe = /"[^"]*"\s+-?\d+\s+\(\s*(\S+)\s+(\S+)\s+(\S+)\s*\)\s+\(\s*(\S+)\s+(\S+)\s+(\S+)\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = jointRe.exec(jointBlock[1]))) {
        const [x, y, z, qx, qy, qz] = m.slice(1, 7).map(Number);
        const t = 1 - qx * qx - qy * qy - qz * qz;
        joints.push({ p: new THREE.Vector3(x, y, z), q: new THREE.Quaternion(qx, qy, qz, t < 0 ? 0 : -Math.sqrt(t)) });
    }
    const group = new THREE.Group();
    const meshRe = /\bmesh\s*\{([\s\S]*?)\n\s*\}/g;
    let total = 0;
    let index = 0;
    while ((m = meshRe.exec(text))) {
        const body = m[1];
        const verts: { start: number; count: number }[] = [];
        for (const v of body.matchAll(/^\s*vert\s+(\d+)\s+\(\s*\S+\s+\S+\s*\)\s+(\d+)\s+(\d+)/gm)) {
            verts[Number(v[1])] = { start: Number(v[2]), count: Number(v[3]) };
        }
        const weights: { joint: number; bias: number; p: THREE.Vector3 }[] = [];
        for (const w of body.matchAll(/^\s*weight\s+(\d+)\s+(\d+)\s+(\S+)\s+\(\s*(\S+)\s+(\S+)\s+(\S+)\s*\)/gm)) {
            weights[Number(w[1])] = { joint: Number(w[2]), bias: Number(w[3]), p: new THREE.Vector3(Number(w[4]), Number(w[5]), Number(w[6])) };
        }
        const positions: number[] = [];
        const tmp = new THREE.Vector3();
        total += verts.length;
        if (total > MAX_POINTS) break;
        for (let i = 0; i < verts.length; i++) {
            const v = verts[i];
            const out = new THREE.Vector3();
            if (v) {
                for (let k = 0; k < v.count; k++) {
                    const w = weights[v.start + k];
                    const j = w && joints[w.joint];
                    if (!w || !j) continue;
                    tmp.copy(w.p).applyQuaternion(j.q).add(j.p).multiplyScalar(w.bias);
                    out.add(tmp);
                }
            }
            positions.push(out.x, out.y, out.z);
        }
        const tris: number[] = [];
        for (const t of body.matchAll(/^\s*tri\s+\d+\s+(\d+)\s+(\d+)\s+(\d+)/gm)) {
            const a = Number(t[1]), b = Number(t[2]), c = Number(t[3]);
            if (a < verts.length && b < verts.length && c < verts.length) tris.push(a, b, c);
        }
        reverseWinding(tris);
        const shader = /shader\s+"([^"]*)"/.exec(body);
        const mesh = plainMesh(positions, tris, standardMaterial(TAG_COLORS[index % TAG_COLORS.length]));
        mesh.name = shader ? shader[1] : `mesh${index}`;
        group.add(mesh);
        index++;
    }
    if (group.children.length === 0) throw new Error('No meshes in the file');
    zUpToYUp(group);
    return group;
}

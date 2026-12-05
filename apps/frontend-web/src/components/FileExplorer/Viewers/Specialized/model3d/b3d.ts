import * as THREE from 'three';
import { MAX_POINTS, cString, groupedMesh, mirrorLeftHanded, reverseWinding, standardMaterial, colorFromUnit } from './build';

// Blitz3D .b3d: nested NODE chunks, each with a transform and optionally a MESH.

interface Chunk { tag: string; start: number; end: number }

class B3d {
    view: DataView;
    bytes: Uint8Array;
    brushes: THREE.Material[] = [];
    points = 0;
    constructor(buffer: ArrayBuffer) {
        this.view = new DataView(buffer);
        this.bytes = new Uint8Array(buffer);
    }
    chunk(at: number, limit: number): Chunk | null {
        if (at + 8 > limit) return null;
        const size = this.view.getInt32(at + 4, true);
        if (size < 0 || at + 8 + size > limit) return null;
        return { tag: cString(this.bytes, at, 4), start: at + 8, end: at + 8 + size };
    }
    cstr(at: number, limit: number): { text: string; next: number } {
        let e = at;
        while (e < limit && this.bytes[e] !== 0) e++;
        return { text: cString(this.bytes, at, e - at), next: e + 1 };
    }
    f(at: number) { return this.view.getFloat32(at, true); }
    i(at: number) { return this.view.getInt32(at, true); }

    readBrushes(c: Chunk): void {
        const nTex = this.i(c.start);
        let at = c.start + 4;
        while (at < c.end) {
            const { next } = this.cstr(at, c.end);
            at = next;
            if (at + 20 + nTex * 4 > c.end) break;
            const col = colorFromUnit(this.f(at), this.f(at + 4), this.f(at + 8));
            const alpha = this.f(at + 12);
            this.brushes.push(standardMaterial(col, alpha < 1 ? { transparent: true, opacity: alpha } : {}));
            at += 20 + nTex * 4;
        }
    }

    readNode(c: Chunk, depth: number): THREE.Group {
        const group = new THREE.Group();
        const { text, next } = this.cstr(c.start, c.end);
        group.name = text;
        let at = next;
        group.position.set(this.f(at), this.f(at + 4), this.f(at + 8));
        group.scale.set(this.f(at + 12), this.f(at + 16), this.f(at + 20));
        group.quaternion.set(this.f(at + 28), this.f(at + 32), this.f(at + 36), this.f(at + 24));
        at += 40;
        while (at < c.end) {
            const sub = this.chunk(at, c.end);
            if (!sub) break;
            if (sub.tag === 'MESH') {
                const mesh = this.readMesh(sub);
                if (mesh) group.add(mesh);
            } else if (sub.tag === 'NODE' && depth < 64) {
                group.add(this.readNode(sub, depth + 1));
            }
            at = sub.end;
        }
        return group;
    }

    readMesh(c: Chunk): THREE.Mesh | null {
        const meshBrush = this.i(c.start);
        let at = c.start + 4;
        const positions: number[] = [];
        const tris: number[] = [];
        const triMat: number[] = [];
        while (at < c.end) {
            const sub = this.chunk(at, c.end);
            if (!sub) break;
            if (sub.tag === 'VRTS') {
                const flags = this.i(sub.start);
                const sets = this.i(sub.start + 4);
                const size = this.i(sub.start + 8);
                const stride = 12 + (flags & 1 ? 12 : 0) + (flags & 2 ? 16 : 0) + Math.max(0, sets) * Math.max(0, size) * 4;
                for (let o = sub.start + 12; o + stride <= sub.end; o += stride) {
                    positions.push(this.f(o), this.f(o + 4), this.f(o + 8));
                    if (positions.length / 3 > MAX_POINTS) break;
                }
            } else if (sub.tag === 'TRIS') {
                const brush = this.i(sub.start);
                for (let o = sub.start + 4; o + 12 <= sub.end; o += 12) {
                    const a = this.i(o), b = this.i(o + 4), cc = this.i(o + 8);
                    const n = positions.length / 3;
                    if (a >= 0 && b >= 0 && cc >= 0 && a < n && b < n && cc < n) {
                        tris.push(a, b, cc);
                        triMat.push(brush >= 0 ? brush : meshBrush);
                    }
                }
            }
            at = sub.end;
        }
        if (positions.length === 0 || tris.length === 0) return null;
        reverseWinding(tris);
        const mats = this.brushes.length > 0 ? this.brushes : [standardMaterial()];
        return groupedMesh(positions, tris, triMat.map((m) => Math.max(0, m)), mats);
    }
}

export function parseB3d(buffer: ArrayBuffer): THREE.Group {
    const r = new B3d(buffer);
    const root = r.chunk(0, buffer.byteLength);
    if (!root || root.tag !== 'BB3D') throw new Error('Not a Blitz3D file');
    const out = new THREE.Group();
    let at = root.start + 4; // version
    while (at < root.end) {
        const c = r.chunk(at, root.end);
        if (!c) break;
        if (c.tag === 'BRUS') r.readBrushes(c);
        else if (c.tag === 'NODE') out.add(r.readNode(c, 0));
        at = c.end;
    }
    let meshes = 0;
    out.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes++; });
    if (meshes === 0) throw new Error('No meshes in the file');
    return mirrorLeftHanded(out);
}

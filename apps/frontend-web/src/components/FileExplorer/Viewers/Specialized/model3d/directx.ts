import * as THREE from 'three';
import { binaryDirectXTokens } from './directxBinary';
import { MAX_POINTS, groupedMesh, mirrorLeftHanded, reverseWinding, standardMaterial, colorFromUnit, latin1 } from './build';

// DirectX .x, text ("xof 0303txt 0032") and binary ("bin ") forms. Frame / Mesh /
// MeshMaterialList; the compressed forms (tzip, bzip) are not read.

type Token = string;

const tokenize = (text: string): Token[] => {
    const out: Token[] = [];
    const re = /"[^"]*"|[{}]|[^\s{};,"]+/g;
    const clean = text.replace(/\/\/[^\n]*|#[^\n]*/g, ' ');
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean))) out.push(m[0]);
    return out;
};

interface MeshData { positions: number[]; triangles: number[]; triMaterial: number[]; materials: THREE.Material[] }

class Reader {
    pos = 0;
    constructor(readonly t: Token[]) {}
    num(): number { const v = Number(this.t[this.pos++]); return Number.isFinite(v) ? v : 0; }
    /** Skip to just past the "}" matching the "{" already read. */
    skipBlock(): void {
        let depth = 1;
        while (this.pos < this.t.length && depth > 0) {
            const x = this.t[this.pos++];
            if (x === '{') depth++;
            else if (x === '}') depth--;
        }
    }
}

function readMaterial(r: Reader): THREE.Material {
    // Material [name] { r g b a power sr sg sb er eg eb }
    while (r.t[r.pos] !== '{' && r.pos < r.t.length) r.pos++;
    r.pos++;
    const v: number[] = [];
    for (let i = 0; i < 11; i++) v.push(r.num());
    // children (TextureFilename ...) and the closing brace
    r.skipBlock();
    return standardMaterial(colorFromUnit(v[0], v[1], v[2]), v[3] < 1 ? { transparent: true, opacity: v[3] } : {});
}

function readMesh(r: Reader, materialsByName: Map<string, THREE.Material>): MeshData {
    const positions: number[] = [];
    const nv = Math.min(r.num(), MAX_POINTS);
    for (let i = 0; i < nv; i++) positions.push(r.num(), r.num(), r.num());
    const nf = Math.min(r.num(), MAX_POINTS);
    const triangles: number[] = [];
    const faceOfTri: number[] = [];
    for (let f = 0; f < nf && r.pos < r.t.length; f++) {
        const n = r.num();
        const ids: number[] = [];
        for (let k = 0; k < n; k++) ids.push(r.num());
        if (ids.some((x) => x < 0 || x >= nv)) continue;
        for (let q = 1; q + 1 < ids.length; q++) {
            triangles.push(ids[0], ids[q], ids[q + 1]);
            faceOfTri.push(f);
        }
    }
    const faceMaterial: number[] = [];
    const materials: THREE.Material[] = [];
    // sub-blocks
    let depth = 1;
    while (r.pos < r.t.length && depth > 0) {
        const x = r.t[r.pos++];
        if (x === '}') { depth--; continue; }
        if (x === '{') { depth++; continue; }
        if (x === 'MeshMaterialList' && depth === 1) {
            while (r.t[r.pos] !== '{' && r.pos < r.t.length) r.pos++;
            r.pos++;
            const nm = r.num();
            const nIdx = Math.min(r.num(), MAX_POINTS);
            for (let i = 0; i < nIdx; i++) faceMaterial.push(r.num());
            let d = 1;
            while (r.pos < r.t.length && d > 0 && materials.length < nm) {
                const y = r.t[r.pos++];
                if (y === 'Material') materials.push(readMaterial(r));
                else if (y === '{') {
                    // {Name} reference
                    const name = r.t[r.pos++];
                    r.pos++; // }
                    materials.push(materialsByName.get(name) ?? standardMaterial());
                } else if (y === '}') d--;
            }
            // closing brace of the list
            while (r.pos < r.t.length && d > 0) {
                const y = r.t[r.pos++];
                if (y === '{') d++;
                else if (y === '}') d--;
            }
        }
    }
    const triMaterial = faceOfTri.map((f) => (faceMaterial.length === 1 ? faceMaterial[0] : faceMaterial[f] ?? 0));
    return { positions, triangles, triMaterial, materials };
}

function readFrame(r: Reader, materialsByName: Map<string, THREE.Material>, group: THREE.Group, depth: number): void {
    // after "{"
    let level = 1;
    while (r.pos < r.t.length && level > 0) {
        const x = r.t[r.pos++];
        if (x === '}') { level--; continue; }
        if (x === 'FrameTransformMatrix') {
            while (r.t[r.pos] !== '{' && r.pos < r.t.length) r.pos++;
            r.pos++;
            const a: number[] = [];
            for (let i = 0; i < 16; i++) a.push(r.num());
            group.matrix.fromArray(a);
            group.matrixAutoUpdate = false;
            r.skipBlock();
        } else if (x === 'Frame' && depth < 64) {
            const child = new THREE.Group();
            while (r.t[r.pos] !== '{' && r.pos < r.t.length) { child.name = r.t[r.pos++]; }
            r.pos++;
            readFrame(r, materialsByName, child, depth + 1);
            group.add(child);
        } else if (x === 'Mesh') {
            const name = r.t[r.pos] !== '{' ? r.t[r.pos++] : '';
            r.pos++; // {
            const data = readMesh(r, materialsByName);
            if (data.positions.length > 0 && data.triangles.length > 0) {
                reverseWinding(data.triangles);
                const mats = data.materials.length > 0 ? data.materials : [standardMaterial()];
                const mesh = groupedMesh(data.positions, data.triangles, data.triMaterial, mats);
                mesh.name = name;
                group.add(mesh);
            }
        } else if (x === '{') {
            level++;
        }
    }
}

export function parseDirectX(buffer: ArrayBuffer): THREE.Group {
    const bytes = new Uint8Array(buffer);
    const head = latin1(bytes.subarray(0, 16));
    if (!head.startsWith('xof ')) throw new Error('Not a DirectX .x file');
    const format = head.slice(8, 12);
    if (format !== 'txt ' && format !== 'bin ') throw new Error('Only the text and binary forms of .x are read (this one is compressed)');
    const tokens = format === 'bin '
        ? binaryDirectXTokens(bytes, Number(head.slice(12, 16)) || 32, MAX_POINTS * 4)
        : tokenize(latin1(bytes.subarray(16)));
    const r = new Reader(tokens);
    const materialsByName = new Map<string, THREE.Material>();
    const root = new THREE.Group();
    while (r.pos < r.t.length) {
        const x = r.t[r.pos++];
        if (x === 'template') {
            while (r.pos < r.t.length && r.t[r.pos] !== '{') r.pos++;
            r.pos++;
            r.skipBlock();
        } else if (x === 'Material') {
            const name = r.t[r.pos] !== '{' ? r.t[r.pos] : '';
            materialsByName.set(name, readMaterial(r));
        } else if (x === 'Frame') {
            const frame = new THREE.Group();
            while (r.t[r.pos] !== '{' && r.pos < r.t.length) frame.name = r.t[r.pos++];
            r.pos++;
            readFrame(r, materialsByName, frame, 0);
            root.add(frame);
        } else if (x === 'Mesh') {
            // a Mesh outside any Frame
            const holder = new THREE.Group();
            const name = r.t[r.pos] !== '{' ? r.t[r.pos++] : '';
            r.pos++;
            const data = readMesh(r, materialsByName);
            if (data.positions.length > 0 && data.triangles.length > 0) {
                reverseWinding(data.triangles);
                const mats = data.materials.length > 0 ? data.materials : [standardMaterial()];
                const mesh = groupedMesh(data.positions, data.triangles, data.triMaterial, mats);
                mesh.name = name;
                holder.add(mesh);
                root.add(holder);
            }
        } else if (x === '{') {
            r.skipBlock();
        }
    }
    let meshes = 0;
    root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes++; });
    if (meshes === 0) throw new Error('No Mesh in the file');
    return mirrorLeftHanded(root);
}

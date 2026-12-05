import * as THREE from 'three';
import { MAX_POINTS, MAX_TRIANGLES, fanTriangulate, plainMesh, standardMaterial } from './build';

// Geomview .off (also COFF / NOFF / CNOFF) and the Stanford .smf.

const dataLines = (text: string): string[] =>
    text.split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter((l) => l.length > 0);

const unit = (values: number[]): [number, number, number] => {
    const scale = values.some((v) => v > 1) ? 255 : 1;
    return [values[0] / scale, values[1] / scale, values[2] / scale];
};

export function parseOff(text: string): THREE.Object3D {
    const lines = dataLines(text);
    const header = /^(ST)?(C)?(N)?(4)?(n)?OFF\b\s*(.*)$/.exec(lines[0] ?? '');
    if (!header) throw new Error('Not an OFF file');
    const [, , hasColor, hasNormal, four, nd] = header;
    let counts = header[6].trim();
    let at = 1;
    let dim = 3;
    if (nd) {
        dim = Number(counts.split(/\s+/)[0]) || Number(lines[at++]);
        counts = counts.includes(' ') ? counts.split(/\s+/).slice(1).join(' ') : lines[at++];
    } else if (counts === '') {
        counts = lines[at++] ?? '';
    }
    const [nv, nf] = counts.split(/\s+/).map(Number);
    if (!Number.isFinite(nv) || !Number.isFinite(nf) || nv < 0 || nf < 0) throw new Error('Bad OFF counts');
    const vCount = Math.min(nv, MAX_POINTS, lines.length - at);
    const hCoord = dim + (four ? 1 : 0);
    const positions = new Float32Array(vCount * 3);
    const colors = hasColor ? new Float32Array(vCount * 3) : null;
    for (let v = 0; v < vCount; v++) {
        const row = lines[at++].split(/\s+/).map(Number);
        positions[v * 3] = row[0] || 0;
        positions[v * 3 + 1] = row[1] || 0;
        positions[v * 3 + 2] = dim > 2 ? row[2] || 0 : 0;
        if (colors) {
            const c = unit(row.slice(hCoord + (hasNormal ? dim : 0), hCoord + (hasNormal ? dim : 0) + 3));
            colors.set(c.map((x) => (Number.isFinite(x) ? x : 0.7)), v * 3);
        }
    }
    const fCount = Math.min(nf, MAX_TRIANGLES, lines.length - at);
    const triangles: number[] = [];
    const faceColors: number[] = [];
    let anyFaceColor = false;
    for (let f = 0; f < fCount; f++) {
        const row = lines[at++].split(/\s+/).map(Number);
        const n = row[0];
        if (!Number.isFinite(n) || n < 3 || n + 1 > row.length) continue;
        const ids = row.slice(1, 1 + n);
        if (ids.some((x) => !(x >= 0 && x < vCount))) continue;
        const made = fanTriangulate(ids, triangles);
        const rest = row.slice(1 + n);
        const fc = rest.length >= 3 ? unit(rest) : null;
        if (fc) anyFaceColor = true;
        for (let k = 0; k < made; k++) faceColors.push(...(fc ?? [0.7, 0.7, 0.7]));
    }
    if (triangles.length === 0 && vCount === 0) throw new Error('No geometry in the file');
    if (triangles.length === 0) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        if (colors) geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        return new THREE.Points(geometry, new THREE.PointsMaterial({ size: 0.02, vertexColors: !!colors }));
    }
    if (anyFaceColor) {
        // colour on faces: unshare the corners so every triangle can have its own
        const flat = new Float32Array(triangles.length * 3);
        const flatColor = new Float32Array(triangles.length * 3);
        for (let i = 0; i < triangles.length; i++) {
            flat.set(positions.subarray(triangles[i] * 3, triangles[i] * 3 + 3), i * 3);
            flatColor.set(faceColors.slice(Math.floor(i / 3) * 3, Math.floor(i / 3) * 3 + 3), i * 3);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(flat, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(flatColor, 3));
        geometry.computeVertexNormals();
        return new THREE.Mesh(geometry, standardMaterial(0xffffff, { vertexColors: true }));
    }
    const mesh = plainMesh(positions, triangles, standardMaterial(colors ? 0xffffff : undefined, { vertexColors: !!colors }));
    if (colors) mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return mesh;
}

export function parseSmf(text: string): THREE.Mesh {
    const positions: number[] = [];
    const triangles: number[] = [];
    for (const line of dataLines(text)) {
        const w = line.split(/\s+/);
        if (w[0] === 'v' && w.length >= 4) {
            if (positions.length / 3 >= MAX_POINTS) break;
            positions.push(Number(w[1]) || 0, Number(w[2]) || 0, Number(w[3]) || 0);
        } else if (w[0] === 'f' && w.length >= 4) {
            const n = positions.length / 3;
            const ids = w.slice(1).map((x) => {
                const k = parseInt(x.split('/')[0], 10);
                return k < 0 ? n + k : k - 1;
            });
            if (ids.every((k) => k >= 0 && k < n) && triangles.length / 3 < MAX_TRIANGLES) fanTriangulate(ids, triangles);
        }
    }
    if (positions.length === 0) throw new Error('No vertices in the file');
    return plainMesh(positions, triangles);
}

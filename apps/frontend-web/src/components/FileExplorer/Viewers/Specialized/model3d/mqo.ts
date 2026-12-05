import * as THREE from 'three';
import { MAX_POINTS, groupedMesh, mirrorLeftHanded, reverseWinding, standardMaterial, colorFromUnit } from './build';
import { unzipSync } from 'fflate';

// Metasequoia (.mqo, and .mqoz: a zip holding one). Text; names are Shift_JIS.

const decode = (bytes: Uint8Array): string => {
    try {
        return new TextDecoder('shift_jis').decode(bytes);
    } catch {
        return new TextDecoder('utf-8').decode(bytes);
    }
};

const numbers = (s: string): number[] => s.trim().split(/\s+/).map(Number);

export function parseMqo(buffer: ArrayBuffer, zipped: boolean): THREE.Group {
    let bytes = new Uint8Array(buffer);
    if (zipped || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        const files = unzipSync(bytes, { filter: (f) => f.name.toLowerCase().endsWith('.mqo') && f.originalSize < 256 * 1024 * 1024 });
        const first = Object.keys(files)[0];
        if (!first) throw new Error('No .mqo in the archive');
        bytes = files[first];
    }
    const lines = decode(bytes).split(/\r?\n/);
    if (!/^Metasequoia Document/i.test(lines[0] ?? '')) throw new Error('Not a Metasequoia document');

    const materials: THREE.MeshStandardMaterial[] = [];
    const group = new THREE.Group();
    let i = 1;
    let totalPoints = 0;

    const block = (from: number): { end: number } => {
        // the line at `from` opens a "{" block; its end is the matching "}"
        let depth = 0;
        for (let j = from; j < lines.length; j++) {
            if (lines[j].includes('{')) depth++;
            if (lines[j].includes('}')) {
                depth--;
                if (depth <= 0) return { end: j };
            }
        }
        return { end: lines.length - 1 };
    };

    while (i < lines.length) {
        const line = lines[i].trim();
        if (/^Material\s+\d+\s*\{/.test(line)) {
            const { end } = block(i);
            for (let j = i + 1; j < end; j++) {
                const col = /col\(\s*([^)]*)\)/.exec(lines[j]);
                const dif = /dif\(\s*([^)]*)\)/.exec(lines[j]);
                const c = col ? numbers(col[1]) : [0.8, 0.8, 0.8, 1];
                const d = dif ? Number(dif[1]) : 0.8;
                const k = Number.isFinite(d) ? Math.min(1, Math.max(0, d)) : 0.8;
                const alpha = c[3] ?? 1;
                materials.push(standardMaterial(colorFromUnit(c[0] * k, c[1] * k, c[2] * k), alpha < 1 ? { transparent: true, opacity: alpha } : {}));
            }
            i = end + 1;
            continue;
        }
        const object = /^Object\s+"([^"]*)"\s*\{/.exec(line);
        if (object) {
            const { end } = block(i);
            const positions: number[] = [];
            const triangles: number[] = [];
            const triMaterial: number[] = [];
            let hidden = false;
            for (let j = i + 1; j < end; j++) {
                const row = lines[j].trim();
                if (/^visible\s+0\b/.test(row)) hidden = true;
                const vertex = /^vertex\s+(\d+)\s*\{/.exec(row);
                if (vertex) {
                    const n = Math.min(Number(vertex[1]), MAX_POINTS - totalPoints);
                    let k = j + 1;
                    for (let v = 0; v < n && k < end; v++, k++) {
                        const p = numbers(lines[k]);
                        positions.push(p[0] || 0, p[1] || 0, p[2] || 0);
                    }
                    totalPoints += positions.length / 3;
                    j = k;
                    continue;
                }
                const face = /^face\s+(\d+)\s*\{/.exec(row);
                if (face) {
                    const n = Number(face[1]);
                    let k = j + 1;
                    for (let f = 0; f < n && k < end; f++, k++) {
                        const text = lines[k];
                        const v = /V\(\s*([^)]*)\)/.exec(text);
                        if (!v) continue;
                        const ids = numbers(v[1]).filter((x) => x >= 0 && x < positions.length / 3);
                        const m = /M\(\s*(\d+)\s*\)/.exec(text);
                        const mat = m ? Number(m[1]) : 0;
                        for (let q = 1; q + 1 < ids.length; q++) {
                            triangles.push(ids[0], ids[q], ids[q + 1]);
                            triMaterial.push(mat);
                        }
                    }
                    j = k;
                }
            }
            if (!hidden && positions.length > 0 && triangles.length > 0) {
                reverseWinding(triangles);
                const mats = materials.length > 0 ? materials : [standardMaterial()];
                const mesh = groupedMesh(positions, triangles, triMaterial, mats);
                mesh.name = object[1];
                group.add(mesh);
            }
            i = end + 1;
            continue;
        }
        i++;
    }
    if (group.children.length === 0) throw new Error('No geometry in the document');
    return mirrorLeftHanded(group);
}

// An OpenFOAM case, read for what draws it: `constant/polyMesh/points`, `faces` and `boundary`, the
// `system/controlDict` settings and the time directories. Files are ASCII or binary
// (`FoamFile { format ascii|binary; arch "LSB;label=32;scalar=64"; }`); a compressed one (`.gz`) is not read.
// Only the faces of the boundary patches are drawn, as their edges: the inside of a mesh of millions of
// cells is not a picture anyone can read.

export class FoamError extends Error {}

export interface FoamHeader {
    binary: boolean;
    labelBytes: 4 | 8;
    scalarBytes: 4 | 8;
    littleEndian: boolean;
    className: string;
    /** Offset of the first byte after the `FoamFile { ... }` block. */
    bodyStart: number;
}

export interface FoamPatch {
    name: string;
    type: string;
    nFaces: number;
    startFace: number;
}

export interface FoamMesh {
    positions: Float32Array;
    /** Edges per patch: pairs of point indices into `positions` / 3. */
    patchEdges: Uint32Array[];
    patches: FoamPatch[];
    pointCount: number;
    faceCount: number;
    /** Faces of a patch left out to keep the drawing light. */
    thinned: boolean;
}

const POINTS_MAX = 8_000_000;
const FACES_DRAWN_MAX = 400_000;

const latin1 = (b: Uint8Array, from: number, to: number) => {
    let s = '';
    for (let i = from; i < Math.min(to, b.length); i++) s += String.fromCharCode(b[i]);
    return s;
};

function parseFoamHeader(bytes: Uint8Array): FoamHeader {
    const head = latin1(bytes, 0, 4096);
    const start = head.indexOf('FoamFile');
    if (start < 0) throw new FoamError('notFoam');
    const open = head.indexOf('{', start);
    const close = head.indexOf('}', open);
    if (open < 0 || close < 0) throw new FoamError('notFoam');
    const block = head.slice(open + 1, close);
    const value = (key: string) => new RegExp(`${key}\\s+([^;]+);`).exec(block)?.[1].trim().replace(/^"|"$/g, '') ?? '';
    const arch = value('arch');
    const label = /label=(\d+)/.exec(arch)?.[1];
    const scalar = /scalar=(\d+)/.exec(arch)?.[1];
    return {
        binary: value('format') === 'binary',
        labelBytes: label === '64' ? 8 : 4,
        scalarBytes: scalar === '32' ? 4 : 8,
        littleEndian: !/MSB/.test(arch),
        className: value('class'),
        bodyStart: close + 1,
    };
}

/** The list's length and the offset of the first byte after its `(`: skips comments and blanks first. */
function listStart(bytes: Uint8Array, from: number): { count: number; at: number } {
    let i = from;
    for (;;) {
        while (i < bytes.length && bytes[i] <= 0x20) i++;
        if (bytes[i] === 0x2f && bytes[i + 1] === 0x2f) {
            while (i < bytes.length && bytes[i] !== 0x0a) i++;
        } else if (bytes[i] === 0x2f && bytes[i + 1] === 0x2a) {
            while (i + 1 < bytes.length && !(bytes[i] === 0x2a && bytes[i + 1] === 0x2f)) i++;
            i += 2;
        } else break;
    }
    let digits = '';
    while (i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39) digits += String.fromCharCode(bytes[i++]);
    while (i < bytes.length && bytes[i] <= 0x20) i++;
    if (!digits || bytes[i] !== 0x28) throw new FoamError('badList');
    return { count: Number(digits), at: i + 1 };
}

/** The point positions: `N ( (x y z) ... )`, or N * 3 raw scalars in binary. */
export function parsePoints(bytes: Uint8Array): Float32Array {
    const header = parseFoamHeader(bytes);
    const { count, at } = listStart(bytes, header.bodyStart);
    if (count > POINTS_MAX) throw new FoamError('tooLarge');
    const out = new Float32Array(count * 3);
    if (header.binary) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (at + count * 3 * header.scalarBytes > bytes.length) throw new FoamError('badList');
        for (let i = 0; i < count * 3; i++) {
            const o = at + i * header.scalarBytes;
            out[i] = header.scalarBytes === 8 ? view.getFloat64(o, header.littleEndian) : view.getFloat32(o, header.littleEndian);
        }
        return out;
    }
    const text = latin1(bytes, at, bytes.length);
    const re = /\(\s*([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s*\)/g;
    let n = 0;
    for (let m = re.exec(text); m && n < count; m = re.exec(text)) {
        out[n * 3] = Number(m[1]);
        out[n * 3 + 1] = Number(m[2]);
        out[n * 3 + 2] = Number(m[3]);
        n++;
    }
    if (n < count) throw new FoamError('badList');
    return out;
}

/** A face of the faces file as the point indices around it; only the faces `[first, first + count)` are made. */
export interface FaceReader {
    total: number;
    face(index: number): number[];
}

export function openFaces(bytes: Uint8Array): FaceReader {
    const header = parseFoamHeader(bytes);
    if (header.binary) {
        // faceCompactList: the offsets list (n + 1 labels), then the point labels.
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const size = header.labelBytes;
        const readLabel = (o: number) => (size === 8 ? Number(view.getBigInt64(o, header.littleEndian)) : view.getInt32(o, header.littleEndian));
        const offsets = listStart(bytes, header.bodyStart);
        const labelsFrom = offsets.at + offsets.count * size;
        const labels = listStart(bytes, labelsFrom + 1);
        if (labels.at + labels.count * size > bytes.length) throw new FoamError('badList');
        return {
            total: Math.max(0, offsets.count - 1),
            face: (index) => {
                const a = readLabel(offsets.at + index * size);
                const b = readLabel(offsets.at + (index + 1) * size);
                const out: number[] = [];
                for (let k = a; k < b && out.length < 64; k++) out.push(readLabel(labels.at + k * size));
                return out;
            },
        };
    }
    const { count, at } = listStart(bytes, header.bodyStart);
    const text = latin1(bytes, at, bytes.length);
    // The start of every face is found as it is asked for: the text is scanned once, front to back.
    const re = /(\d+)\s*\(([^)]*)\)/g;
    const faces: number[][] = [];
    for (let m = re.exec(text); m && faces.length < count; m = re.exec(text)) faces.push(m[2].trim().split(/\s+/).map(Number));
    return { total: faces.length, face: (index) => faces[index] ?? [] };
}

/** The patches of `boundary`: `name { type wall; nFaces 12; startFace 340; }` entries. */
export function parseBoundary(bytes: Uint8Array): FoamPatch[] {
    const header = parseFoamHeader(bytes);
    const text = latin1(bytes, header.bodyStart, bytes.length);
    const patches: FoamPatch[] = [];
    for (const m of text.matchAll(/([^\s{}()]+)\s*\{([^{}]*)\}/g)) {
        const nFaces = Number(/nFaces\s+(\d+)/.exec(m[2])?.[1]);
        const startFace = Number(/startFace\s+(\d+)/.exec(m[2])?.[1]);
        if (!Number.isFinite(nFaces) || !Number.isFinite(startFace)) continue;
        patches.push({ name: m[1], type: /type\s+([^;\s]+)/.exec(m[2])?.[1] ?? '', nFaces, startFace });
    }
    return patches;
}

export function buildMesh(points: Float32Array, faces: FaceReader, patches: FoamPatch[]): FoamMesh {
    const pointCount = points.length / 3;
    const drawn = patches.reduce((sum, p) => sum + p.nFaces, 0);
    const stride = Math.max(1, Math.ceil(drawn / FACES_DRAWN_MAX));
    const patchEdges = patches.map((patch) => {
        const seen = new Set<number>();
        const edges: number[] = [];
        for (let f = patch.startFace; f < patch.startFace + patch.nFaces && f < faces.total; f += stride) {
            const ring = faces.face(f);
            for (let k = 0; k < ring.length; k++) {
                const a = ring[k];
                const b = ring[(k + 1) % ring.length];
                if (a >= pointCount || b >= pointCount || a === b) continue;
                const lo = Math.min(a, b);
                const hi = Math.max(a, b);
                const id = lo * pointCount + hi;
                if (seen.has(id)) continue;
                seen.add(id);
                edges.push(lo, hi);
            }
        }
        return Uint32Array.from(edges);
    });
    return { positions: points, patchEdges, patches, pointCount, faceCount: faces.total, thinned: stride > 1 };
}

/** `key value;` entries at the top of a dictionary file (`controlDict`), in file order. */
export function parseSettings(text: string): [string, string][] {
    const body = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const start = body.indexOf('}', body.indexOf('FoamFile')) + 1;
    const rows: [string, string][] = [];
    let depth = 0;
    let current = '';
    for (const ch of body.slice(Math.max(0, start))) {
        if (ch === '{' || ch === '(') depth++;
        if (ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ';' && depth === 0) {
            const m = /^\s*(\S+)\s+([\s\S]*?)\s*$/.exec(current);
            if (m && !m[2].includes('{')) rows.push([m[1], m[2].replace(/\s+/g, ' ')]);
            current = '';
        } else if (depth === 0 && ch === '}') current = '';
        else current += ch;
    }
    return rows.filter(([key]) => !key.startsWith('#')).slice(0, 80);
}

export const isTimeName = (name: string): boolean => /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(name);

// id Tech / Source assets: Valve textures (.vtf) and materials (.vmt), BSP
// maps (Quake 1, Half-Life, Source, Quake 3), and Quake MDL models.
// https://developer.valvesoftware.com/wiki/VTF_(Valve_Texture_Format)
// https://developer.valvesoftware.com/wiki/BSP_(Source)

import { cstr, fail, hasMagic, view, type Io } from './binary';
import { looksLikeQuakeMdl, looksLikeVtf } from './sniff';
import type { Picture } from './wad';

// ───────────────────────── VTF ─────────────────────────

const VTF_FORMATS = ['RGBA8888', 'ABGR8888', 'RGB888', 'BGR888', 'RGB565', 'I8', 'IA88', 'P8', 'A8', 'RGB888_BLUESCREEN', 'BGR888_BLUESCREEN', 'ARGB8888', 'BGRA8888', 'DXT1', 'DXT3', 'DXT5', 'BGRX8888', 'BGR565', 'BGRX5551', 'BGRA4444', 'DXT1_ONEBITALPHA', 'BGRA5551', 'UV88', 'UVWQ8888', 'RGBA16161616F', 'RGBA16161616', 'UVLX8888'];
const BYTES_PER_PIXEL: Record<number, number> = { 0: 4, 1: 4, 2: 3, 3: 3, 4: 2, 5: 1, 6: 2, 7: 1, 8: 1, 9: 3, 10: 3, 11: 4, 12: 4, 16: 4, 17: 2, 18: 2, 19: 2, 21: 2, 22: 2, 23: 4, 24: 8, 25: 8, 26: 4 };

const mipBytes = (format: number, w: number, h: number): number => {
    if (format === 13 || format === 20) return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 8;
    if (format === 14 || format === 15) return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * 16;
    return w * h * (BYTES_PER_PIXEL[format] ?? 0);
};

const MAX_TEXTURE_SIDE = 16384;

export interface VtfInfo { version: string; width: number; height: number; frames: number; mipmaps: number; format: string; flags: number; faces: number }

/** Colour of an RGB565 word. */
const c565 = (c: number): [number, number, number] => [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31];

function decodeDxt(data: Uint8Array, w: number, h: number, kind: 1 | 3 | 5): Uint8ClampedArray<ArrayBuffer> {
    const out = new Uint8ClampedArray(w * h * 4);
    const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
    const step = kind === 1 ? 8 : 16;
    const dv = view(data);
    for (let by = 0; by < bh; by++) {
        for (let bx = 0; bx < bw; bx++) {
            const o = (by * bw + bx) * step;
            if (o + step > data.length) return out;
            const cOff = kind === 1 ? o : o + 8;
            const c0 = dv.getUint16(cOff, true), c1 = dv.getUint16(cOff + 2, true);
            const a = c565(c0), b = c565(c1);
            const pal: number[][] = [[...a, 255], [...b, 255], [], []];
            if (c0 > c1 || kind !== 1) {
                pal[2] = [(2 * a[0] + b[0]) / 3, (2 * a[1] + b[1]) / 3, (2 * a[2] + b[2]) / 3, 255];
                pal[3] = [(a[0] + 2 * b[0]) / 3, (a[1] + 2 * b[1]) / 3, (a[2] + 2 * b[2]) / 3, 255];
            } else {
                pal[2] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, 255];
                pal[3] = [0, 0, 0, 0];
            }
            const bits = dv.getUint32(cOff + 4, true);
            const alpha = new Uint8Array(16);
            if (kind === 3) for (let i = 0; i < 16; i++) alpha[i] = ((data[o + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
            else if (kind === 5) {
                const a0 = data[o], a1 = data[o + 1];
                const table = [a0, a1];
                if (a0 > a1) for (let i = 1; i <= 6; i++) table.push(((7 - i) * a0 + i * a1) / 7);
                else { for (let i = 1; i <= 4; i++) table.push(((5 - i) * a0 + i * a1) / 5); table.push(0, 255); }
                let lo = 0n;
                for (let i = 0; i < 6; i++) lo |= BigInt(data[o + 2 + i]) << BigInt(8 * i);
                for (let i = 0; i < 16; i++) alpha[i] = table[Number((lo >> BigInt(3 * i)) & 7n)];
            }
            for (let py = 0; py < 4; py++) {
                for (let px = 0; px < 4; px++) {
                    const x = bx * 4 + px, y = by * 4 + py;
                    if (x >= w || y >= h) continue;
                    const i = py * 4 + px;
                    const c = pal[(bits >>> (2 * i)) & 3];
                    const q = (y * w + x) * 4;
                    out[q] = c[0]; out[q + 1] = c[1]; out[q + 2] = c[2];
                    out[q + 3] = kind === 1 ? c[3] : alpha[i];
                }
            }
        }
    }
    return out;
}

function toRgba(data: Uint8Array, w: number, h: number, format: number): Uint8ClampedArray<ArrayBuffer> | null {
    if (format === 13 || format === 20) return decodeDxt(data, w, h, 1);
    if (format === 14) return decodeDxt(data, w, h, 3);
    if (format === 15) return decodeDxt(data, w, h, 5);
    const bpp = BYTES_PER_PIXEL[format];
    if (!bpp || format === 7 || format === 24 || format === 25) return null;
    const out = new Uint8ClampedArray(w * h * 4);
    const dv = view(data);
    for (let i = 0; i < w * h; i++) {
        const o = i * bpp;
        if (o + bpp > data.length) break;
        let r = 0, g = 0, b = 0, a = 255;
        switch (format) {
            case 0: r = data[o]; g = data[o + 1]; b = data[o + 2]; a = data[o + 3]; break;
            case 1: a = data[o]; b = data[o + 1]; g = data[o + 2]; r = data[o + 3]; break;
            case 2: case 9: r = data[o]; g = data[o + 1]; b = data[o + 2]; break;
            case 3: case 10: b = data[o]; g = data[o + 1]; r = data[o + 2]; break;
            case 4: [r, g, b] = c565(dv.getUint16(o, true)); break;
            case 17: { const c = c565(dv.getUint16(o, true)); r = c[2]; g = c[1]; b = c[0]; break; }
            case 5: r = g = b = data[o]; break;
            case 6: r = g = b = data[o]; a = data[o + 1]; break;
            case 8: r = g = b = 255; a = data[o]; break;
            case 11: a = data[o]; r = data[o + 1]; g = data[o + 2]; b = data[o + 3]; break;
            case 12: b = data[o]; g = data[o + 1]; r = data[o + 2]; a = data[o + 3]; break;
            case 16: b = data[o]; g = data[o + 1]; r = data[o + 2]; break;
            case 18: { const w16 = dv.getUint16(o, true); b = (w16 & 31) * 255 / 31; g = ((w16 >> 5) & 31) * 255 / 31; r = ((w16 >> 10) & 31) * 255 / 31; break; }
            case 21: { const w16 = dv.getUint16(o, true); b = (w16 & 31) * 255 / 31; g = ((w16 >> 5) & 31) * 255 / 31; r = ((w16 >> 10) & 31) * 255 / 31; a = w16 & 0x8000 ? 255 : 0; break; }
            case 19: { const w16 = dv.getUint16(o, true); b = (w16 & 15) * 17; g = ((w16 >> 4) & 15) * 17; r = ((w16 >> 8) & 15) * 17; a = ((w16 >> 12) & 15) * 17; break; }
            case 22: r = data[o] + 128 & 255; g = data[o + 1] + 128 & 255; b = 128; break;
            default: r = data[o]; g = data[o + 1]; b = data[o + 2];
        }
        out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
    }
    return out;
}

/** The top mipmap of frame 0 (face 0) of a VTF. */
export async function parseVtf(io: Io): Promise<{ info: VtfInfo; picture: Picture | null }> {
    const head = await io.read(0, 80);
    if (!looksLikeVtf(head)) fail('not a VTF (no "VTF" signature)');
    const v = view(head);
    const major = v.getUint32(4, true), minor = v.getUint32(8, true), headerSize = v.getUint32(12, true);
    const width = v.getUint16(16, true), height = v.getUint16(18, true), flags = v.getUint32(20, true);
    const frames = Math.max(1, v.getUint16(24, true));
    const format = v.getInt32(52, true);
    const mipmaps = Math.max(1, head[56]);
    const lowFormat = v.getInt32(57, true), lowW = head[61], lowH = head[62];
    const faces = flags & 0x4000 ? (minor >= 5 ? 7 : 6) : 1;
    if (width < 1 || height < 1 || width > MAX_TEXTURE_SIDE || height > MAX_TEXTURE_SIDE) fail('bad texture size');
    const info: VtfInfo = { version: `${major}.${minor}`, width, height, frames, mipmaps, format: VTF_FORMATS[format] ?? String(format), flags, faces };
    let at = headerSize;
    if (lowFormat >= 0 && lowW && lowH) at += mipBytes(lowFormat, lowW, lowH);
    for (let m = mipmaps - 1; m >= 1; m--) at += mipBytes(format, Math.max(1, width >> m), Math.max(1, height >> m)) * frames * faces;
    const size = mipBytes(format, width, height);
    if (!size || size > 256 * 1024 * 1024) return { info, picture: null };
    const data = await io.read(at, at + size);
    const rgba = data.length === size ? toRgba(data, width, height, format) : null;
    return { info, picture: rgba ? { width, height, rgba } : null };
}

// ───────────────────────── VMT (Valve KeyValues) ─────────────────────────

/** KeyValues text as an indented, aligned listing. */
export function formatVmt(text: string): string {
    const tokens: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|([{}])|\/\/[^\n]*|([^\s"{}]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        if (m[1] !== undefined) tokens.push(`"${m[1]}"`);
        else if (m[2]) tokens.push(m[2]);
        else if (m[3]) tokens.push(`"${m[3]}"`);
    }
    if (!tokens.length || tokens[0] === '{') fail('not a VMT (no shader name)');
    const lines: string[] = [];
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const pad = '    '.repeat(depth);
        if (t === '{') { lines.push(`${pad}{`); depth++; }
        else if (t === '}') { depth = Math.max(0, depth - 1); lines.push(`${'    '.repeat(depth)}}`); }
        else if (tokens[i + 1] === '{') lines.push(`${pad}${t}`);
        else if (tokens[i + 1] !== undefined && tokens[i + 1] !== '}') { lines.push(`${pad}${t.padEnd(28)} ${tokens[i + 1]}`); i++; }
        else lines.push(`${pad}${t}`);
    }
    return lines.join('\n');
}

// ───────────────────────── BSP ─────────────────────────

export interface BspMap {
    format: string;
    version: number;
    /** Wireframe: x, y, z of both ends, per edge. */
    lines: Float32Array;
    /** Q3: vertex points only. */
    points: Float32Array | null;
    entities: Record<string, string>[];
    counts: [string, number][];
}

/** Entities of a BSP `entities` lump: `{ "key" "value" ... }` blocks. */
function parseEntities(text: string): Record<string, string>[] {
    const out: Record<string, string>[] = [];
    let cur: Record<string, string> | null = null;
    for (const line of text.split('\n')) {
        const l = line.trim();
        if (l === '{') cur = {};
        else if (l === '}') { if (cur) out.push(cur); cur = null; }
        else if (cur) {
            const m = /^"([^"]*)"\s+"([^"]*)"/.exec(l);
            if (m) cur[m[1]] = m[2];
        }
        if (out.length >= 20000) break;
    }
    return out;
}

const MAX_BSP_EDGES = 600_000;

function edgesToLines(vertices: Uint8Array, edges: Uint8Array): Float32Array {
    const vv = view(vertices), ev = view(edges);
    const nv = Math.floor(vertices.length / 12);
    const ne = Math.min(Math.floor(edges.length / 4), MAX_BSP_EDGES);
    const out = new Float32Array(ne * 6);
    let k = 0;
    for (let i = 1; i < ne; i++) {
        const a = ev.getUint16(i * 4, true), b = ev.getUint16(i * 4 + 2, true);
        if (a >= nv || b >= nv) continue;
        for (let j = 0; j < 3; j++) { out[k++] = vv.getFloat32(a * 12 + j * 4, true); }
        for (let j = 0; j < 3; j++) { out[k++] = vv.getFloat32(b * 12 + j * 4, true); }
    }
    return out.subarray(0, k);
}

export async function parseBsp(io: Io): Promise<BspMap> {
    const head = await io.read(0, 8 + 64 * 16 + 4);
    const v = view(head);
    const lump = async (off: number, len: number): Promise<Uint8Array> => (off + len <= io.size && len < 512 * 1024 * 1024 ? io.read(off, off + len) : fail('lump lies beyond the file'));
    if (hasMagic(head, 'IBSP')) {
        const version = v.getUint32(4, true);
        const L = (i: number) => [v.getUint32(8 + i * 8, true), v.getUint32(12 + i * 8, true)] as const;
        const ents = parseEntities(new TextDecoder().decode((await lump(...L(0))).filter((c) => c !== 0)));
        const verts = await lump(...L(10));
        const nv = Math.min(Math.floor(verts.length / 44), 400_000);
        const pts = new Float32Array(nv * 3);
        const vv = view(verts);
        for (let i = 0; i < nv; i++) for (let j = 0; j < 3; j++) pts[i * 3 + j] = vv.getFloat32(i * 44 + j * 4, true);
        return { format: 'Quake 3 (IBSP)', version, lines: new Float32Array(0), points: pts, entities: ents, counts: [['vertices', nv], ['entities', ents.length]] };
    }
    if (hasMagic(head, 'VBSP')) {
        const version = v.getUint32(4, true);
        const L = (i: number) => [v.getUint32(8 + i * 16, true), v.getUint32(12 + i * 16, true)] as const;
        let ents: Record<string, string>[] = [];
        try { ents = parseEntities(new TextDecoder().decode((await lump(...L(0))).filter((c) => c !== 0))); } catch { /* an LZMA-packed lump */ }
        const verts = await lump(...L(3)), edges = await lump(...L(12));
        const lines = edgesToLines(verts, edges);
        return { format: 'Source (VBSP)', version, lines, points: null, entities: ents, counts: [['vertices', Math.floor(verts.length / 12)], ['edges', Math.floor(edges.length / 4)], ['entities', ents.length]] };
    }
    if (hasMagic(head, 'BSP2') || hasMagic(head, '2PSB')) fail('Quake BSP2 maps are not supported');
    const version = v.getUint32(0, true);
    if (version !== 29 && version !== 30) fail('not a BSP map');
    const L = (i: number) => [v.getUint32(4 + i * 8, true), v.getUint32(8 + i * 8, true)] as const;
    const ents = parseEntities(new TextDecoder().decode((await lump(...L(0))).filter((c) => c !== 0)));
    const verts = await lump(...L(3)), edges = await lump(...L(12));
    const lines = edgesToLines(verts, edges);
    return { format: version === 29 ? 'Quake (BSP 29)' : 'Half-Life (BSP 30)', version, lines, points: null, entities: ents, counts: [['vertices', Math.floor(verts.length / 12)], ['edges', Math.floor(edges.length / 4)], ['entities', ents.length]] };
}

// ───────────────────────── Quake MDL ─────────────────────────

export interface QuakeModel { lines: Float32Array; info: [string, string][] }

/** First frame of a Quake 1 `.mdl` as the edges of its triangles. */
export function parseQuakeMdl(b: Uint8Array): QuakeModel {
    if (!looksLikeQuakeMdl(b) || b.length < 84) fail('not a Quake MDL (no IDPO)');
    const v = view(b);
    const f = (o: number) => v.getFloat32(o, true);
    const i = (o: number) => v.getInt32(o, true);
    const scale = [f(8), f(12), f(16)], translate = [f(20), f(24), f(28)];
    const numSkins = i(48), skinW = i(52), skinH = i(56), numVerts = i(60), numTris = i(64), numFrames = i(68);
    if (numVerts < 1 || numVerts > 65536 || numTris < 1 || numTris > 200000 || numFrames < 1 || skinW < 1 || skinH < 1 || numSkins < 0 || numSkins > 1000) fail('bad MDL header');
    let p = 84;
    for (let s = 0; s < numSkins; s++) {
        if (p + 4 > b.length) fail('truncated MDL');
        if (i(p) === 0) p += 4 + skinW * skinH;
        else { const n = i(p + 4); if (n < 0 || n > 1000) fail('bad skin group'); p += 8 + 4 * n + n * skinW * skinH; }
    }
    p += numVerts * 12; // texture coordinates
    const triAt = p;
    p += numTris * 16;
    if (p + 4 > b.length) fail('truncated MDL');
    // A simple frame is a type word, bbox (8), name (16), vertices; a group adds a count, a bbox and times first.
    let frameAt = p + 4;
    if (i(p) !== 0) { const n = i(p + 4); if (n < 1 || n > 1000) fail('bad frame group'); frameAt = p + 20 + 4 * n; }
    const vertAt = frameAt + 24;
    if (vertAt + numVerts * 4 > b.length) fail('truncated MDL');
    const pos = new Float32Array(numVerts * 3);
    for (let k = 0; k < numVerts; k++) for (let j = 0; j < 3; j++) pos[k * 3 + j] = b[vertAt + k * 4 + j] * scale[j] + translate[j];
    const lines = new Float32Array(numTris * 18);
    let q = 0;
    for (let t = 0; t < numTris; t++) {
        const ix = [i(triAt + t * 16 + 4), i(triAt + t * 16 + 8), i(triAt + t * 16 + 12)];
        if (ix.some((x) => x < 0 || x >= numVerts)) continue;
        for (const [a, c] of [[0, 1], [1, 2], [2, 0]]) {
            for (let j = 0; j < 3; j++) lines[q++] = pos[ix[a] * 3 + j];
            for (let j = 0; j < 3; j++) lines[q++] = pos[ix[c] * 3 + j];
        }
    }
    return { lines: lines.subarray(0, q), info: [['vertices', String(numVerts)], ['triangles', String(numTris)], ['frames', String(numFrames)], ['skins', `${numSkins} (${skinW}x${skinH})`], ['frame 0', cstr(b, frameAt + 8, 16)]] };
}

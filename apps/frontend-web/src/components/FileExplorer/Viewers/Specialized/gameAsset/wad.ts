// Doom WAD (IWAD / PWAD): the lump directory, map outlines (VERTEXES +
// LINEDEFS), the palette and picture lumps. Quake / Half-Life WAD2 / WAD3
// texture archives are listed only.
// https://doomwiki.org/wiki/WAD

import { cstr, fail, view, type Io } from './binary';
import { looksLikeWad } from './sniff';

export interface Lump {
    name: string;
    offset: number;
    size: number;
    /** What the lump is, from its name and place: map, palette, graphic, flat, sound, music, ... */
    kind: string;
    /** For map lumps: the name of the map it belongs to. */
    map?: string;
}

export interface Wad { magic: string; lumps: Lump[]; maps: string[] }

const MAX_LUMPS = 200_000;
const MAP_PARTS = new Set(['THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SEGS', 'SSECTORS', 'NODES', 'SECTORS', 'REJECT', 'BLOCKMAP', 'BEHAVIOR', 'SCRIPTS', 'LEAFS', 'LIGHTS', 'MACROS', 'GL_VERT', 'GL_SEGS', 'GL_SSECT', 'GL_NODES', 'GL_PVS', 'TEXTMAP', 'ZNODES', 'ENDMAP']);
const MAP_NAME = /^(E\dM\d{1,2}|MAP\d\d)$/;

export async function parseWad(io: Io): Promise<Wad> {
    const head = await io.read(0, 12);
    if (!looksLikeWad(head)) fail('not a WAD (no IWAD / PWAD / WAD2 / WAD3)');
    const magic = cstr(head, 0, 4);
    const hv = view(head);
    const count = hv.getUint32(4, true);
    const dirAt = hv.getUint32(8, true);
    const quake = magic === 'WAD2' || magic === 'WAD3';
    const stride = quake ? 32 : 16;
    if (count > MAX_LUMPS) fail(`too many lumps (${count})`);
    if (dirAt + count * stride > io.size) fail('the directory lies beyond the end of the file');
    const dir = await io.read(dirAt, dirAt + count * stride);
    const dv = view(dir);
    const lumps: Lump[] = [];
    const maps: string[] = [];
    let ns = '';
    let map: string | undefined;
    for (let i = 0; i < count; i++) {
        const o = i * stride;
        const offset = dv.getUint32(o, true);
        const size = dv.getUint32(o + (quake ? 4 : 4), true);
        const name = quake ? cstr(dir, o + 16, 16) : cstr(dir, o + 8, 8);
        const lump: Lump = { name, offset, size, kind: 'data' };
        if (quake) {
            lump.kind = ({ 0x40: 'palette', 0x42: 'graphic', 0x43: 'texture', 0x44: 'flat' } as Record<number, string>)[dir[o + 12]] ?? 'data';
            lumps.push(lump);
            continue;
        }
        const up = name.toUpperCase();
        if (MAP_NAME.test(up)) { map = up; maps.push(up); lump.kind = 'map'; lump.map = up; }
        else if (map && MAP_PARTS.has(up)) { lump.kind = 'map-part'; lump.map = map; }
        else {
            map = undefined;
            const start = /^(S|SS|P|PP|F|FF)_START$/.exec(up);
            const end = /^(S|SS|P|PP|F|FF)_END$/.exec(up);
            if (start) { ns = start[1][0]; lump.kind = 'marker'; }
            else if (end) { ns = ''; lump.kind = 'marker'; }
            else if (/^[PF][123]_(START|END)$/.test(up)) { ns = up.endsWith('START') ? up[0] : ''; lump.kind = 'marker'; }
            else if (up === 'PLAYPAL') lump.kind = 'palette';
            else if (up === 'COLORMAP') lump.kind = 'colormap';
            else if (up === 'PNAMES' || /^TEXTURE\d$/.test(up)) lump.kind = 'texture';
            else if (up === 'ENDOOM') lump.kind = 'text';
            else if (/^DEMO\d$/.test(up)) lump.kind = 'demo';
            else if (/^D_/.test(up)) lump.kind = 'music';
            else if (/^(DS|DP)/.test(up)) lump.kind = 'sound';
            else if (ns === 'F' && size === 4096) lump.kind = 'flat';
            else if (ns === 'S' || ns === 'P') lump.kind = 'graphic';
            else if (size === 0) lump.kind = 'marker';
            else if (/^(TITLEPIC|CREDIT|HELP\d?|INTERPIC|PFUB\d|VICTORY\d|BOSSBACK|STBAR|STARMS|M_[A-Z]+|WI[A-Z]+\d*|ST[A-Z]+\d*|CWILV\d\d|WILV\d\d|BRDR_.*)$/.test(up)) lump.kind = 'graphic';
        }
        lumps.push(lump);
    }
    return { magic, lumps, maps };
}

export interface MapOutline {
    /** Line segments x1,y1,x2,y2 in map units. */
    lines: Int16Array;
    /** One flag per line: 1 when two-sided. */
    twoSided: Uint8Array;
    things: number;
    sectors: number;
    hexen: boolean;
}

const MAX_LINES = 120_000;

/** VERTEXES and LINEDEFS of one map, as drawable segments. */
export async function readMapOutline(io: Io, wad: Wad, mapName: string): Promise<MapOutline> {
    const parts = wad.lumps.filter((l) => l.map === mapName && l.kind === 'map-part');
    const find = (n: string) => parts.find((l) => l.name.toUpperCase() === n);
    const vx = find('VERTEXES'), ld = find('LINEDEFS');
    if (!vx || !ld) return fail('this map has no VERTEXES / LINEDEFS (UDMF maps are not drawn)');
    const hexen = !!find('BEHAVIOR');
    const stride = hexen ? 16 : 14;
    const vb = await io.read(vx.offset, vx.offset + Math.min(vx.size, 4 * 65536));
    const lb = await io.read(ld.offset, ld.offset + Math.min(ld.size, stride * MAX_LINES));
    const vv = view(vb), lv = view(lb);
    const nv = vb.length >> 2;
    const nl = Math.floor(lb.length / stride);
    const lines = new Int16Array(nl * 4);
    const twoSided = new Uint8Array(nl);
    let k = 0;
    for (let i = 0; i < nl; i++) {
        const a = lv.getUint16(i * stride, true), b = lv.getUint16(i * stride + 2, true);
        if (a >= nv || b >= nv) continue;
        lines[k * 4] = vv.getInt16(a * 4, true);
        lines[k * 4 + 1] = vv.getInt16(a * 4 + 2, true);
        lines[k * 4 + 2] = vv.getInt16(b * 4, true);
        lines[k * 4 + 3] = vv.getInt16(b * 4 + 2, true);
        twoSided[k] = lv.getUint16(i * stride + stride - 2, true) !== 0xffff ? 1 : 0;
        k++;
    }
    const sizeOf = (n: string, each: number) => Math.floor((find(n)?.size ?? 0) / each);
    return { lines: lines.subarray(0, k * 4), twoSided: twoSided.subarray(0, k), things: sizeOf('THINGS', hexen ? 20 : 10), sectors: sizeOf('SECTORS', 26), hexen };
}

/** PLAYPAL's first palette: 256 RGB triples. */
export async function readPalette(io: Io, wad: Wad): Promise<Uint8Array | null> {
    const l = wad.lumps.find((x) => x.name.toUpperCase() === 'PLAYPAL');
    if (!l || l.size < 768) return null;
    return io.read(l.offset, l.offset + 768);
}

export interface Picture { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }

/** A Doom patch (column posts) in `pal`, transparent where nothing is drawn; null when the lump is not a patch. */
export function decodePatch(b: Uint8Array, pal: Uint8Array): Picture | null {
    if (b.length < 12) return null;
    const v = view(b);
    const w = v.getUint16(0, true), h = v.getUint16(2, true);
    if (w < 1 || h < 1 || w > 2048 || h > 2048 || 8 + w * 4 > b.length) return null;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let x = 0; x < w; x++) {
        let p = v.getUint32(8 + x * 4, true);
        if (p >= b.length) return null;
        for (let guard = 0; guard < 512 && p < b.length; guard++) {
            const top = b[p];
            if (top === 0xff) break;
            const len = b[p + 1];
            if (p + 3 + len >= b.length + 1) return null;
            for (let j = 0; j < len; j++) {
                const y = top + j;
                if (y >= h) continue;
                const c = b[p + 3 + j] * 3;
                const o = (y * w + x) * 4;
                rgba[o] = pal[c]; rgba[o + 1] = pal[c + 1]; rgba[o + 2] = pal[c + 2]; rgba[o + 3] = 255;
            }
            p += len + 4;
        }
    }
    return { width: w, height: h, rgba };
}

/** A 64x64 flat. */
export function decodeFlat(b: Uint8Array, pal: Uint8Array): Picture | null {
    if (b.length !== 4096) return null;
    const rgba = new Uint8ClampedArray(4096 * 4);
    for (let i = 0; i < 4096; i++) {
        const c = b[i] * 3;
        rgba[i * 4] = pal[c]; rgba[i * 4 + 1] = pal[c + 1]; rgba[i * 4 + 2] = pal[c + 2]; rgba[i * 4 + 3] = 255;
    }
    return { width: 64, height: 64, rgba };
}

/** The 256 colours as a 16x16 grid of 12-pixel cells. */
export function paletteGrid(pal: Uint8Array): Picture {
    const cell = 12, w = 16 * cell;
    const rgba = new Uint8ClampedArray(w * w * 4);
    for (let y = 0; y < w; y++) {
        for (let x = 0; x < w; x++) {
            const c = ((y / cell | 0) * 16 + (x / cell | 0)) * 3;
            const o = (y * w + x) * 4;
            rgba[o] = pal[c]; rgba[o + 1] = pal[c + 1]; rgba[o + 2] = pal[c + 2]; rgba[o + 3] = 255;
        }
    }
    return { width: w, height: w, rgba };
}

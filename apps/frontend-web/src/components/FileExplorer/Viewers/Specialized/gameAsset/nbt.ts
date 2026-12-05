// Minecraft NBT (Java edition, big endian): the tag tree, the schematic
// formats built on it (.schem Sponge, .schematic MCEdit, .litematic) and the
// region file (.mca).
// https://minecraft.wiki/w/NBT_format

import { fail, inflateCapped, maybeInflate, view, type Io } from './binary';
import type { TreeNode } from './report';

export const MAX_NBT_BYTES = 192 * 1024 * 1024;

export type Tag =
    | { t: 1 | 2 | 3 | 4 | 5 | 6; v: number | string }
    | { t: 7; v: Int8Array }
    | { t: 8; v: string }
    | { t: 9; v: { t: number; items: unknown[] } }
    | { t: 10; v: Map<string, Tag> }
    | { t: 11; v: Int32Array }
    /** Long array as hi, lo pairs of u32 (no BigInt). */
    | { t: 12; v: Uint32Array };

const TYPE_NAMES = ['end', 'byte', 'short', 'int', 'long', 'float', 'double', 'byte[]', 'string', 'list', 'compound', 'int[]', 'long[]'];
const tagTypeName = (t: number): string => TYPE_NAMES[t] ?? `?${t}`;

class Reader {
    p = 0;
    readonly v: DataView;
    constructor(readonly b: Uint8Array, private depth = 0) { this.v = view(b); }
    need(n: number) { if (this.p + n > this.b.length) fail('truncated NBT'); }
    str(): string {
        this.need(2);
        const n = this.v.getUint16(this.p, false);
        this.p += 2;
        this.need(n);
        const s = new TextDecoder('utf-8').decode(this.b.subarray(this.p, this.p + n));
        this.p += n;
        return s;
    }
    long(): number | string {
        this.need(8);
        const hi = this.v.getInt32(this.p, false), lo = this.v.getUint32(this.p + 4, false);
        this.p += 8;
        return Math.abs(hi) < 0x200000 ? hi * 4294967296 + lo : `${hi < 0 ? '-' : ''}0x${Math.abs(hi).toString(16)}${lo.toString(16).padStart(8, '0')}`;
    }
    payload(t: number): unknown {
        if (this.depth > 64) fail('NBT nested too deeply');
        const v = this.v;
        switch (t) {
            case 1: this.need(1); return v.getInt8(this.p++);
            case 2: this.need(2); { const x = v.getInt16(this.p, false); this.p += 2; return x; }
            case 3: this.need(4); { const x = v.getInt32(this.p, false); this.p += 4; return x; }
            case 4: return this.long();
            case 5: this.need(4); { const x = v.getFloat32(this.p, false); this.p += 4; return x; }
            case 6: this.need(8); { const x = v.getFloat64(this.p, false); this.p += 8; return x; }
            case 7: {
                this.need(4); const n = v.getInt32(this.p, false); this.p += 4;
                if (n < 0) fail('negative array length');
                this.need(n);
                const out = new Int8Array(this.b.buffer.slice(this.b.byteOffset + this.p, this.b.byteOffset + this.p + n));
                this.p += n; return out;
            }
            case 8: return this.str();
            case 9: {
                this.need(5); const et = v.getUint8(this.p); const n = v.getInt32(this.p + 1, false); this.p += 5;
                if (n < 0 || (n > 0 && et === 0)) fail('bad list');
                if (n > this.b.length) fail('list longer than the data');
                const items: unknown[] = [];
                this.depth++;
                for (let i = 0; i < n; i++) items.push(this.payload(et));
                this.depth--;
                return { t: et, items };
            }
            case 10: {
                const m = new Map<string, Tag>();
                this.depth++;
                for (;;) {
                    this.need(1);
                    const ct = v.getUint8(this.p++);
                    if (ct === 0) break;
                    const name = this.str();
                    m.set(name, { t: ct, v: this.payload(ct) } as Tag);
                }
                this.depth--;
                return m;
            }
            case 11: {
                this.need(4); const n = v.getInt32(this.p, false); this.p += 4;
                if (n < 0) fail('negative array length');
                this.need(n * 4);
                const out = new Int32Array(n);
                for (let i = 0; i < n; i++) out[i] = v.getInt32(this.p + i * 4, false);
                this.p += n * 4; return out;
            }
            case 12: {
                this.need(4); const n = v.getInt32(this.p, false); this.p += 4;
                if (n < 0) fail('negative array length');
                this.need(n * 8);
                const out = new Uint32Array(n * 2);
                for (let i = 0; i < n * 2; i++) out[i] = v.getUint32(this.p + i * 4, false);
                this.p += n * 8; return out;
            }
            default: return fail(`unknown tag type ${t}`);
        }
    }
}

/** The root of an NBT document (gzip / zlib unwrapped when present): its name and compound. */
export function parseNbt(bytes: Uint8Array): { name: string; root: Tag } {
    const b = maybeInflate(bytes, MAX_NBT_BYTES);
    if (b.length < 3 || b[0] === 0) fail('not NBT');
    const r = new Reader(b);
    const t = b[0];
    if (t !== 10 && t !== 9) fail('NBT root is not a compound');
    r.p = 1;
    const name = r.str();
    return { name, root: { t, v: r.payload(t) } as Tag };
}

// ───────────────────────── tree for display ─────────────────────────

const CHILD_LIMIT = 300;
const ARRAY_PREVIEW = 24;

function nodeOf(label: string, t: number, v: unknown): TreeNode {
    const type = tagTypeName(t);
    switch (t) {
        case 9: {
            const l = v as { t: number; items: unknown[] };
            return {
                label, tag: `list<${tagTypeName(l.t)}>`, total: l.items.length,
                children: l.items.slice(0, CHILD_LIMIT).map((x, i) => nodeOf(`[${i}]`, l.t, x)),
            };
        }
        case 10: {
            const m = v as Map<string, Tag>;
            const children: TreeNode[] = [];
            for (const [k, tag] of m) { if (children.length >= CHILD_LIMIT) break; children.push(nodeOf(k, tag.t, tag.v)); }
            return { label, tag: type, total: m.size, children };
        }
        case 7: case 11: {
            const a = v as ArrayLike<number>;
            return { label, tag: type, total: a.length, value: `[${Array.from({ length: Math.min(a.length, ARRAY_PREVIEW) }, (_, i) => a[i]).join(', ')}${a.length > ARRAY_PREVIEW ? ', ...' : ''}]` };
        }
        case 12: {
            const a = v as Uint32Array;
            return { label, tag: type, total: a.length / 2, value: `[${Array.from({ length: Math.min(a.length / 2, 6) }, (_, i) => `0x${a[i * 2].toString(16)}${a[i * 2 + 1].toString(16).padStart(8, '0')}`).join(', ')}${a.length / 2 > 6 ? ', ...' : ''}]` };
        }
        default: return { label, tag: type, value: String(v) };
    }
}

export const nbtTree = (name: string, root: Tag): TreeNode => nodeOf(name || '(root)', root.t, root.v);

// ───────────────────────── schematics ─────────────────────────

export interface VoxelRegion {
    name: string;
    /** Offset of the region's corner in the schematic. */
    x: number; y: number; z: number;
    sx: number; sy: number; sz: number;
    /** Palette index per cell, x fastest then z then y. */
    cells: Uint16Array;
    palette: string[];
}

export interface Voxels { kind: string; regions: VoxelRegion[]; info: [string, string][] }

const MAX_CELLS = 24_000_000;

const get = (m: Map<string, Tag> | undefined, k: string): Tag | undefined => m?.get(k);
const asMap = (t: Tag | undefined): Map<string, Tag> | undefined => (t?.t === 10 ? t.v : undefined);
const asNum = (t: Tag | undefined, d = 0): number => (t && (t.t >= 1 && t.t <= 6) && typeof t.v === 'number' ? t.v : d);
const asStr = (t: Tag | undefined): string => (t?.t === 8 ? t.v : '');

function stateName(entry: Map<string, Tag>): string {
    const name = asStr(entry.get('Name'));
    const props = asMap(entry.get('Properties'));
    if (!props || !props.size) return name;
    return `${name}[${[...props].map(([k, v]) => `${k}=${asStr(v)}`).join(',')}]`;
}

/** Sponge schematic v2 / v3: a palette of states and varint-packed block data. */
function fromSponge(root: Map<string, Tag>): Voxels {
    const top = asMap(get(root, 'Schematic')) ?? root;
    const sx = asNum(get(top, 'Width')), sy = asNum(get(top, 'Height')), sz = asNum(get(top, 'Length'));
    const blocks = asMap(get(top, 'Blocks'));
    const paletteTag = asMap(get(blocks ?? top, 'Palette'));
    const dataTag = get(blocks ?? top, blocks ? 'Data' : 'BlockData');
    if (!paletteTag || dataTag?.t !== 7) fail('this schematic has no block palette / data');
    if (sx * sy * sz > MAX_CELLS || sx * sy * sz <= 0) fail(`schematic size ${sx}x${sy}x${sz} is not supported`);
    const palette: string[] = [];
    for (const [name, idx] of paletteTag!) palette[asNum(idx)] = name;
    const data = new Uint8Array((dataTag as { v: Int8Array }).v.buffer);
    const cells = new Uint16Array(sx * sy * sz);
    let p = 0;
    for (let i = 0; i < cells.length && p < data.length; i++) {
        let value = 0, shift = 0;
        for (;;) {
            const byte = data[p++];
            value |= (byte & 0x7f) << shift;
            if (!(byte & 0x80) || p >= data.length) break;
            shift += 7;
        }
        cells[i] = value;
    }
    return {
        kind: 'Sponge schematic',
        regions: [{ name: '', x: 0, y: 0, z: 0, sx, sy, sz, cells, palette: palette.map((n) => n ?? '') }],
        info: [['version', String(asNum(get(top, 'Version')))], ['data version', String(asNum(get(top, 'DataVersion')))]],
    };
}

/** MCEdit `.schematic`: block ids (with the high nibble in AddBlocks) and data values; shown by id. */
function fromLegacy(root: Map<string, Tag>): Voxels {
    const sx = asNum(get(root, 'Width')), sy = asNum(get(root, 'Height')), sz = asNum(get(root, 'Length'));
    const blocks = get(root, 'Blocks'), dataTag = get(root, 'Data'), add = get(root, 'AddBlocks');
    if (blocks?.t !== 7) fail('this schematic has no Blocks');
    if (sx * sy * sz > MAX_CELLS || sx * sy * sz <= 0) fail(`schematic size ${sx}x${sy}x${sz} is not supported`);
    const ids = new Uint8Array((blocks as { v: Int8Array }).v.buffer);
    const meta = dataTag?.t === 7 ? new Uint8Array(dataTag.v.buffer) : null;
    const hi = add?.t === 7 ? new Uint8Array(add.v.buffer) : null;
    const palette: string[] = [];
    const index = new Map<number, number>();
    const cells = new Uint16Array(sx * sy * sz);
    for (let i = 0; i < cells.length && i < ids.length; i++) {
        const id = ids[i] | (hi ? ((i & 1 ? hi[i >> 1] >> 4 : hi[i >> 1] & 15) << 8) : 0);
        const key = id * 16 + (meta ? meta[i] & 15 : 0);
        let k = index.get(key);
        if (k === undefined) { k = palette.length; index.set(key, k); palette.push(id === 0 ? 'minecraft:air' : legacyName(id, meta ? meta[i] & 15 : 0)); }
        cells[i] = k;
    }
    return { kind: 'MCEdit schematic', regions: [{ name: '', x: 0, y: 0, z: 0, sx, sy, sz, cells, palette }], info: [['materials', asStr(get(root, 'Materials'))]] };
}

const LEGACY: Record<number, string> = {
    1: 'stone', 2: 'grass_block', 3: 'dirt', 4: 'cobblestone', 5: 'oak_planks', 7: 'bedrock', 8: 'water', 9: 'water', 10: 'lava', 11: 'lava',
    12: 'sand', 13: 'gravel', 14: 'gold_ore', 15: 'iron_ore', 16: 'coal_ore', 17: 'oak_log', 18: 'oak_leaves', 20: 'glass', 24: 'sandstone',
    35: 'white_wool', 41: 'gold_block', 42: 'iron_block', 43: 'stone_slab', 45: 'bricks', 46: 'tnt', 47: 'bookshelf', 48: 'mossy_cobblestone',
    49: 'obsidian', 50: 'torch', 53: 'oak_stairs', 54: 'chest', 56: 'diamond_ore', 57: 'diamond_block', 58: 'crafting_table', 61: 'furnace',
    78: 'snow', 79: 'ice', 80: 'snow_block', 82: 'clay', 86: 'pumpkin', 87: 'netherrack', 88: 'soul_sand', 89: 'glowstone', 98: 'stone_bricks',
    159: 'white_terracotta', 162: 'acacia_log', 172: 'terracotta',
};
const legacyName = (id: number, meta: number): string => `minecraft:${LEGACY[id] ?? `block_${id}`}${meta ? `#${meta}` : ''}`;

/** Litematica: regions with a palette and states packed tightly across 64-bit words. */
function fromLitematic(root: Map<string, Tag>): Voxels {
    const meta = asMap(get(root, 'Metadata'));
    const regionsTag = asMap(get(root, 'Regions'));
    if (!regionsTag) fail('this litematic has no Regions');
    const regions: VoxelRegion[] = [];
    let total = 0;
    for (const [name, rt] of regionsTag!) {
        const r = asMap(rt);
        const size = asMap(get(r, 'Size')), pos = asMap(get(r, 'Position'));
        const sizeX = asNum(get(size, 'x')), sizeY = asNum(get(size, 'y')), sizeZ = asNum(get(size, 'z'));
        const sx = Math.abs(sizeX), sy = Math.abs(sizeY), sz = Math.abs(sizeZ);
        const paletteTag = get(r, 'BlockStatePalette');
        const states = get(r, 'BlockStates');
        if (paletteTag?.t !== 9 || states?.t !== 12) continue;
        if (sx * sy * sz <= 0 || (total += sx * sy * sz) > MAX_CELLS) fail('litematic too large');
        const palette = (paletteTag.v.items as Map<string, Tag>[]).map(stateName);
        const bits = Math.max(2, Math.ceil(Math.log2(Math.max(2, palette.length))));
        // The long array is one bit stream, least significant bit first; 32-bit units in stream order are lo, hi of each long.
        const units = new Uint32Array(states.v.length);
        for (let w = 0; w + 1 < states.v.length; w += 2) { units[w] = states.v[w + 1]; units[w + 1] = states.v[w]; }
        const cells = new Uint16Array(sx * sy * sz);
        const mask = (1 << bits) - 1;
        for (let i = 0; i < cells.length; i++) {
            const bit = i * bits;
            const u = bit >>> 5, off = bit & 31;
            if (u >= units.length) break;
            let value = units[u] >>> off;
            if (off + bits > 32 && u + 1 < units.length) value |= units[u + 1] << (32 - off);
            value &= mask;
            cells[i] = value < palette.length ? value : 0;
        }
        regions.push({ name, x: asNum(get(pos, 'x')) + Math.min(0, sizeX + 1), y: asNum(get(pos, 'y')) + Math.min(0, sizeY + 1), z: asNum(get(pos, 'z')) + Math.min(0, sizeZ + 1), sx, sy, sz, cells, palette });
    }
    if (!regions.length) fail('no readable region in this litematic');
    return {
        kind: 'Litematica',
        regions,
        info: [['name', asStr(get(meta, 'Name'))], ['author', asStr(get(meta, 'Author'))], ['description', asStr(get(meta, 'Description'))], ['total blocks', String(asNum(get(meta, 'TotalBlocks')))], ['version', String(asNum(get(root, 'Version')))]],
    };
}

/** Whichever schematic format the root is. */
export function voxelsFromNbt(root: Tag): Voxels {
    if (root.t !== 10) return fail('not a schematic');
    const m = root.v;
    if (m.has('Regions')) return fromLitematic(m);
    if (m.has('Blocks') && m.has('Width') && !asMap(m.get('Blocks'))) return fromLegacy(m);
    return fromSponge(m);
}

export function blockCounts(v: Voxels): [string, number][] {
    const counts = new Map<string, number>();
    for (const r of v.regions) {
        const per = new Float64Array(r.palette.length);
        for (let i = 0; i < r.cells.length; i++) per[r.cells[i]]++;
        r.palette.forEach((n, i) => { if (per[i]) counts.set(n, (counts.get(n) ?? 0) + per[i]); });
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
}

export const isAir = (name: string): boolean => /^(minecraft:)?(air|cave_air|void_air|structure_void)(\[|$)/.test(name);

// ───────────────────────── region files (.mca) ─────────────────────────

export interface Chunk { index: number; x: number; z: number; sectors: number; offset: number; timestamp: number }

/** The chunk table at the head of a region file (1024 entries, 4 KiB sectors). */
export async function parseRegion(io: Io): Promise<Chunk[]> {
    const head = await io.read(0, 8192);
    if (head.length < 8192) fail('a region file starts with an 8 KiB table');
    const v = view(head);
    const chunks: Chunk[] = [];
    for (let i = 0; i < 1024; i++) {
        const e = v.getUint32(i * 4, false);
        if (!e) continue;
        chunks.push({ index: i, x: i % 32, z: Math.floor(i / 32), sectors: e & 0xff, offset: (e >>> 8) * 4096, timestamp: v.getUint32(4096 + i * 4, false) });
    }
    return chunks;
}

/** The NBT of one chunk, inflated (gzip, zlib or uncompressed; LZ4 is not supported). */
export async function readChunk(io: Io, c: Chunk): Promise<{ name: string; root: Tag }> {
    const head = await io.read(c.offset, c.offset + 5);
    if (head.length < 5) fail('chunk lies beyond the file');
    const len = view(head).getUint32(0, false);
    const kind = head[4];
    if (len < 1 || len > 16 * 1024 * 1024) fail('bad chunk length');
    const data = await io.read(c.offset + 5, c.offset + 4 + len);
    const body = kind === 1 ? inflateCapped(data, 'gzip', MAX_NBT_BYTES) : kind === 2 ? inflateCapped(data, 'zlib', MAX_NBT_BYTES) : kind === 3 ? data : fail(`chunk compression ${kind} is not supported`);
    return parseNbt(body);
}

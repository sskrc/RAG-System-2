import * as THREE from 'three';
import { gunzipSync } from 'fflate';
import { decompress as zstdDecompress } from 'fzstd';
import { MAX_POINTS, fanTriangulate, plainMesh } from '../model3d/build';
import { DccError, emptyDoc, type DccDoc, type DccImage, type TreeNode } from './types';

// Blender `.blend`: the header, the thumbnail block (TEST), the SDNA that
// says how every struct is laid out, and from it the name of every datablock
// (objects, meshes, materials ...). A mesh is rebuilt when its vertices are
// in the file the way Blender 2.8 to 3.5 wrote them (MVert / MPoly / MLoop) or
// as the attribute layers of 3.6 and later.

interface Header { size: number; ptr: number; little: boolean; version: string; large: boolean }
interface Block { code: string; sdna: number; old: number; size: number; count: number; data: number }
interface Field { offset: number; type: string; isPtr: boolean; size: number }
interface Sdna {
    types: string[];
    sizes: number[];
    structs: { type: number; fields: { type: number; name: string }[] }[];
    byName: Map<string, number>;
    layouts: Map<number, Map<string, Field>>;
}

const MAX_BLOCKS = 3_000_000;
/** The longest side of a thumbnail block that is believed. */
const MAX_THUMBNAIL_SIDE = 4096;
const MAX_TRIANGLES_SHOWN = 1_500_000;

const OBJECT_TYPES: Record<number, string> = {
    0: 'Empty', 1: 'Mesh', 2: 'Curve', 3: 'Surface', 4: 'Text', 5: 'Metaball', 10: 'Light', 11: 'Camera', 12: 'Speaker',
    13: 'Light probe', 22: 'Lattice', 25: 'Armature', 26: 'Grease pencil', 27: 'Hair curves', 28: 'Point cloud', 29: 'Volume',
    30: 'Grease pencil',
};

const ascii = (b: Uint8Array, from: number, to: number): string => {
    let s = '';
    for (let i = from; i < to && i < b.length; i++) s += String.fromCharCode(b[i]);
    return s;
};

const cstring = (b: Uint8Array, offset: number, max: number): string => {
    let end = offset;
    const limit = Math.min(b.length, offset + max);
    while (end < limit && b[end] !== 0) end++;
    return new TextDecoder('utf-8').decode(b.subarray(offset, end));
};

function inflate(bytes: Uint8Array): { bytes: Uint8Array; packed: string } {
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) return { bytes: gunzipSync(bytes), packed: 'gzip' };
    if (bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
        return { bytes: zstdDecompress(bytes), packed: 'zstd' };
    }
    return { bytes, packed: '' };
}

function parseHeader(b: Uint8Array): Header {
    if (ascii(b, 0, 7) !== 'BLENDER') throw new DccError('Not a Blender file');
    if (b[7] >= 0x30 && b[7] <= 0x39) {
        // 5.0 and later: BLENDER17-01v0500 (header size, file format version, endian, version)
        const size = Number.parseInt(ascii(b, 7, 9), 10);
        const digits = Number.parseInt(ascii(b, 13, 17), 10);
        return { size, ptr: 8, little: b[12] === 0x76, version: (digits / 100).toFixed(1), large: true };
    }
    const digits = ascii(b, 9, 12);
    return {
        size: 12,
        ptr: b[7] === 0x2d ? 8 : 4,
        little: b[8] === 0x76,
        version: `${digits[0]}.${Number.parseInt(digits.slice(1), 10)}`,
        large: false,
    };
}

function readSdna(b: Uint8Array, dv: DataView, at: number, little: boolean): Sdna | null {
    let p = at;
    if (ascii(b, p, p + 4) !== 'SDNA' || ascii(b, p + 4, p + 8) !== 'NAME') return null;
    p += 8;
    const names: string[] = [];
    let n = dv.getUint32(p, little);
    p += 4;
    for (let i = 0; i < n; i++) {
        const s = cstring(b, p, 256);
        names.push(s);
        p += s.length + 1;
    }
    p = (p + 3) & ~3;
    if (ascii(b, p, p + 4) !== 'TYPE') return null;
    p += 4;
    n = dv.getUint32(p, little);
    p += 4;
    const types: string[] = [];
    for (let i = 0; i < n; i++) {
        const s = cstring(b, p, 256);
        types.push(s);
        p += s.length + 1;
    }
    p = (p + 3) & ~3;
    if (ascii(b, p, p + 4) !== 'TLEN') return null;
    p += 4;
    const sizes: number[] = [];
    for (let i = 0; i < n; i++, p += 2) sizes.push(dv.getUint16(p, little));
    p = (p + 3) & ~3;
    if (ascii(b, p, p + 4) !== 'STRC') return null;
    p += 4;
    const count = dv.getUint32(p, little);
    p += 4;
    const structs: Sdna['structs'] = [];
    const byName = new Map<string, number>();
    for (let i = 0; i < count && p + 4 <= b.length; i++) {
        const type = dv.getUint16(p, little);
        const nf = dv.getUint16(p + 2, little);
        p += 4;
        const fields: { type: number; name: string }[] = [];
        for (let f = 0; f < nf; f++, p += 4) {
            fields.push({ type: dv.getUint16(p, little), name: names[dv.getUint16(p + 2, little)] ?? '' });
        }
        structs.push({ type, fields });
        byName.set(types[type] ?? '', i);
    }
    return { types, sizes, structs, byName, layouts: new Map() };
}

/** Name, offset and size of every field of a struct (pointers and array dimensions from the decorated name). */
function layoutOf(sdna: Sdna, struct: number, ptr: number): Map<string, Field> {
    const cached = sdna.layouts.get(struct);
    if (cached) return cached;
    const out = new Map<string, Field>();
    let offset = 0;
    for (const field of sdna.structs[struct]?.fields ?? []) {
        const isPtr = field.name.startsWith('*') || field.name.includes('(*');
        let elements = 1;
        for (const m of field.name.matchAll(/\[(\d+)\]/g)) elements *= Number(m[1]);
        const single = isPtr ? ptr : (sdna.sizes[field.type] ?? 0);
        const base = field.name.replace(/^\*+/, '').replace(/\[.*$/, '').replace(/^\(\*/, '').replace(/\).*$/, '');
        out.set(base, { offset, type: sdna.types[field.type] ?? '', isPtr, size: single * elements });
        offset += single * elements;
    }
    sdna.layouts.set(struct, out);
    return out;
}

const OFFSETS_NAMES = ['face_offset_indices', 'poly_offset_indices'];
const VERTS_NAMES = ['verts_num', 'totvert'];
const FACES_NAMES = ['faces_num', 'totpoly'];
const CORNERS_NAMES = ['corners_num', 'totloop'];

class BlendReader {
    readonly dv: DataView;
    readonly byOld = new Map<number, Block>();
    constructor(readonly b: Uint8Array, readonly header: Header, readonly sdna: Sdna) {
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }

    u32(at: number): number { return this.dv.getUint32(at, this.header.little); }
    i32(at: number): number { return this.dv.getInt32(at, this.header.little); }
    f32(at: number): number { return this.dv.getFloat32(at, this.header.little); }

    pointer(at: number): number {
        if (this.header.ptr === 4) return this.u32(at);
        const lo = this.dv.getUint32(at + (this.header.little ? 0 : 4), this.header.little);
        const hi = this.dv.getUint32(at + (this.header.little ? 4 : 0), this.header.little);
        return lo + hi * 4294967296;
    }

    field(struct: string, name: string | string[]): Field | undefined {
        const index = this.sdna.byName.get(struct);
        if (index === undefined) return undefined;
        const layout = layoutOf(this.sdna, index, this.header.ptr);
        for (const n of Array.isArray(name) ? name : [name]) {
            const f = layout.get(n);
            if (f) return f;
        }
        return undefined;
    }

    structSize(name: string): number {
        const index = this.sdna.byName.get(name);
        return index === undefined ? 0 : (this.sdna.sizes[this.sdna.structs[index].type] ?? 0);
    }

    /** The data block a pointer names, when it is inside the file. */
    target(ptr: number): Block | undefined {
        return ptr ? this.byOld.get(ptr) : undefined;
    }

    idName(block: Block): string {
        const id = this.field('ID', 'name');
        return id ? cstring(this.b, block.data + id.offset, 258).slice(2) : '';
    }

    num(block: Block, struct: string, names: string[]): number {
        const f = this.field(struct, names);
        return f ? this.i32(block.data + f.offset) : -1;
    }
}

interface RawMesh { positions: Float32Array; triangles: number[] }

function readMesh(r: BlendReader, block: Block): RawMesh | null {
    const mvertField = r.field('Mesh', 'mvert');
    let positions: Float32Array | null = null;
    const triangles: number[] = [];
    const nv = r.num(block, 'Mesh', VERTS_NAMES);
    const nf = r.num(block, 'Mesh', FACES_NAMES);
    const nl = r.num(block, 'Mesh', CORNERS_NAMES);
    if (nv <= 0 || nv > MAX_POINTS || nf < 0 || nl < 0) return null;
    const base = block.data;
    if (mvertField) {
        // 2.8 to 3.5
        const verts = r.target(r.pointer(base + mvertField.offset));
        const polyF = r.field('Mesh', 'mpoly');
        const loopF = r.field('Mesh', 'mloop');
        const polys = polyF ? r.target(r.pointer(base + polyF.offset)) : undefined;
        const loops = loopF ? r.target(r.pointer(base + loopF.offset)) : undefined;
        const vs = r.structSize('MVert');
        const ps = r.structSize('MPoly');
        const ls = r.structSize('MLoop');
        if (!verts || !polys || !loops || vs < 12 || ps < 8 || ls < 4) return null;
        if (verts.size < nv * vs || polys.size < nf * ps || loops.size < nl * ls) return null;
        positions = new Float32Array(nv * 3);
        for (let i = 0; i < nv; i++) {
            const o = verts.data + i * vs;
            positions[i * 3] = r.f32(o);
            positions[i * 3 + 1] = r.f32(o + 4);
            positions[i * 3 + 2] = r.f32(o + 8);
        }
        for (let f = 0; f < nf && triangles.length < MAX_TRIANGLES_SHOWN * 3; f++) {
            const o = polys.data + f * ps;
            const start = r.i32(o);
            const total = r.i32(o + 4);
            if (start < 0 || total < 3 || start + total > nl) continue;
            const ring: number[] = [];
            for (let k = 0; k < total; k++) ring.push(r.i32(loops.data + (start + k) * ls));
            fanTriangulate(ring, triangles);
        }
    } else {
        // 3.6 and later: attributes as custom data layers
        const vdata = r.field('Mesh', ['vert_data', 'vdata']);
        const cdata = r.field('Mesh', ['corner_data', 'ldata']);
        const offF = r.field('Mesh', OFFSETS_NAMES);
        const layersF = r.field('CustomData', 'layers');
        const totF = r.field('CustomData', 'totlayer');
        const layerSize = r.structSize('CustomDataLayer');
        const layerName = r.field('CustomDataLayer', 'name');
        const layerData = r.field('CustomDataLayer', 'data');
        if (!vdata || !cdata || !offF || !layersF || !totF || !layerName || !layerData || !layerSize) return null;
        const findLayer = (dataField: Field, name: string): Block | undefined => {
            const total = r.i32(base + dataField.offset + totF.offset);
            const array = r.target(r.pointer(base + dataField.offset + layersF.offset));
            if (!array || total <= 0 || array.size < total * layerSize) return undefined;
            for (let i = 0; i < total; i++) {
                const o = array.data + i * layerSize;
                if (cstring(r.b, o + layerName.offset, 68) === name) return r.target(r.pointer(o + layerData.offset));
            }
            return undefined;
        };
        const pos = findLayer(vdata, 'position');
        const corner = findLayer(cdata, '.corner_vert');
        const offsets = r.target(r.pointer(base + offF.offset));
        if (!pos || !corner || !offsets || pos.size < nv * 12 || corner.size < nl * 4 || offsets.size < (nf + 1) * 4) return null;
        positions = new Float32Array(nv * 3);
        for (let i = 0; i < nv * 3; i++) positions[i] = r.f32(pos.data + i * 4);
        for (let f = 0; f < nf && triangles.length < MAX_TRIANGLES_SHOWN * 3; f++) {
            const start = r.i32(offsets.data + f * 4);
            const end = r.i32(offsets.data + f * 4 + 4);
            if (start < 0 || end - start < 3 || end > nl) continue;
            const ring: number[] = [];
            for (let k = start; k < end; k++) ring.push(r.i32(corner.data + k * 4));
            fanTriangulate(ring, triangles);
        }
    }
    for (const index of triangles) if (index < 0 || index >= nv) return null;
    return { positions, triangles };
}

function thumbnailOf(r: BlendReader, block: Block): DccImage | undefined {
    if (block.size < 8) return undefined;
    const width = r.i32(block.data);
    const height = r.i32(block.data + 4);
    if (width <= 0 || height <= 0 || width > MAX_THUMBNAIL_SIDE || height > MAX_THUMBNAIL_SIDE || block.size < 8 + width * height * 4) return undefined;
    const rgba = new Uint8ClampedArray(width * height * 4);
    // Blender stores the rows bottom first
    for (let y = 0; y < height; y++) {
        const from = block.data + 8 + (height - 1 - y) * width * 4;
        rgba.set(r.b.subarray(from, from + width * 4), y * width * 4);
    }
    return { width, height, rgba };
}

export function parseBlend(input: Uint8Array): DccDoc {
    const { bytes, packed } = inflate(input);
    const header = parseHeader(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const blocks: Block[] = [];
    const dataBlocks = new Map<number, Block>();
    let truncated = false;
    let p = header.size;
    const headSize = header.large ? 32 : 12 + header.ptr + 4;
    while (p + headSize <= bytes.length) {
        const code = ascii(bytes, p, p + 4).replace(/\0+$/, '');
        if (code === 'ENDB') break;
        let sdna: number;
        let old: number;
        let size: number;
        let count: number;
        if (header.large) {
            sdna = dv.getInt32(p + 4, header.little);
            old = dv.getUint32(p + 8, header.little) + dv.getUint32(p + 12, header.little) * 4294967296;
            size = Number(dv.getBigInt64(p + 16, header.little));
            count = Number(dv.getBigInt64(p + 24, header.little));
        } else {
            size = dv.getUint32(p + 4, header.little);
            if (header.ptr === 8) {
                const lo = dv.getUint32(p + 8 + (header.little ? 0 : 4), header.little);
                const hi = dv.getUint32(p + 8 + (header.little ? 4 : 0), header.little);
                old = lo + hi * 4294967296;
            } else {
                old = dv.getUint32(p + 8, header.little);
            }
            sdna = dv.getInt32(p + 8 + header.ptr, header.little);
            count = dv.getInt32(p + 12 + header.ptr, header.little);
        }
        const block: Block = { code, sdna, old, size, count, data: p + headSize };
        if (size < 0 || block.data + size > bytes.length) { truncated = true; break; }
        if (code === 'DATA') dataBlocks.set(old, block);
        else blocks.push(block);
        if (blocks.length + dataBlocks.size > MAX_BLOCKS) { truncated = true; break; }
        p = block.data + size;
    }
    const dnaBlock = blocks.find((blk) => blk.code === 'DNA1');
    const sdna = dnaBlock ? readSdna(bytes, dv, dnaBlock.data, header.little) : null;
    if (!sdna) throw new DccError('The file has no structure table (DNA1)');
    const r = new BlendReader(bytes, header, sdna);
    for (const [old, block] of dataBlocks) r.byOld.set(old, block);
    for (const block of blocks) if (block.old) r.byOld.set(block.old, block);

    const doc = emptyDoc('Blender');
    doc.fields.push({ key: 'version', value: header.version });
    doc.fields.push({ key: 'encoding', value: `${header.ptr * 8}-bit, ${header.little ? 'little' : 'big'} endian${packed ? `, ${packed}` : ''}` });
    doc.fields.push({ key: 'blocks', value: String(blocks.length + dataBlocks.size) });
    if (truncated) doc.notes.push({ key: 'cutShort' });

    const test = blocks.find((blk) => blk.code === 'TEST');
    if (test) doc.thumbnail = thumbnailOf(r, test);

    // every datablock that starts with an ID: grouped by its struct
    const groups = new Map<string, TreeNode[]>();
    const objectBlocks: Block[] = [];
    const idStruct = sdna.byName.get('ID');
    const typeField = r.field('Object', 'type');
    for (const block of blocks) {
        const st = sdna.structs[block.sdna];
        if (!st) continue;
        const first = st.fields[0];
        const isId = idStruct !== undefined && (st.type === sdna.structs[idStruct].type || sdna.types[first?.type ?? -1] === 'ID');
        if (!isId) continue;
        const struct = sdna.types[st.type] ?? '?';
        const name = r.idName(block);
        let detail: string | undefined;
        if (struct === 'Object') {
            objectBlocks.push(block);
            if (typeField) detail = OBJECT_TYPES[r.dv.getInt16(block.data + typeField.offset, header.little)];
        }
        const list = groups.get(struct) ?? [];
        list.push({ label: name || '-', detail });
        groups.set(struct, list);
    }
    const nodes: TreeNode[] = [];
    const first = ['Object', 'Mesh', 'Material', 'Scene', 'Collection'];
    const rank = (name: string): number => { const i = first.indexOf(name); return i < 0 ? first.length : i; };
    for (const [struct, children] of [...groups].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1].length - a[1].length)) {
        nodes.push({ label: struct, detail: String(children.length), children });
    }
    doc.tree = { title: 'blendIds', nodes };
    for (const key of ['Object', 'Mesh', 'Material', 'Scene', 'Collection', 'Image']) {
        const n = groups.get(key)?.length;
        if (n) doc.fields.push({ key: key.toLowerCase(), value: String(n) });
    }

    // shapes
    const root = new THREE.Group();
    const cache = new Map<number, RawMesh | null>();
    let shown = 0;
    let dropped = 0;
    const place = (mesh: RawMesh, holder: Block | null) => {
        if (shown + mesh.triangles.length / 3 > MAX_TRIANGLES_SHOWN) { dropped++; return; }
        shown += mesh.triangles.length / 3;
        const object = plainMesh(mesh.positions, mesh.triangles);
        if (holder) {
            const loc = r.field('Object', 'loc');
            const scl = r.field('Object', ['scale', 'size']);
            const rot = r.field('Object', 'rot');
            const mode = r.field('Object', 'rotmode');
            if (loc) object.position.set(r.f32(holder.data + loc.offset), r.f32(holder.data + loc.offset + 4), r.f32(holder.data + loc.offset + 8));
            if (scl) object.scale.set(r.f32(holder.data + scl.offset), r.f32(holder.data + scl.offset + 4), r.f32(holder.data + scl.offset + 8));
            if (rot && mode && r.dv.getInt16(holder.data + mode.offset, header.little) === 1) {
                object.rotation.set(r.f32(holder.data + rot.offset), r.f32(holder.data + rot.offset + 4), r.f32(holder.data + rot.offset + 8), 'XYZ');
            }
        }
        root.add(object);
    };
    const meshOf = (block: Block): RawMesh | null => {
        if (!cache.has(block.old)) cache.set(block.old, readMesh(r, block));
        return cache.get(block.old) ?? null;
    };
    const dataField = r.field('Object', 'data');
    const used = new Set<number>();
    if (typeField && dataField) {
        for (const holder of objectBlocks) {
            if (r.dv.getInt16(holder.data + typeField.offset, header.little) !== 1) continue;
            const target = r.target(r.pointer(holder.data + dataField.offset));
            const mesh = target && target.code === 'ME' ? meshOf(target) : null;
            if (target && mesh) { used.add(target.old); place(mesh, holder); }
        }
    }
    for (const block of blocks) {
        if (block.code !== 'ME' || used.has(block.old)) continue;
        const mesh = meshOf(block);
        if (mesh) place(mesh, null);
    }
    if (root.children.length > 0) {
        root.rotation.x = -Math.PI / 2;
        doc.scene = root;
        doc.notes.push({ key: 'blendTransforms' });
        if (dropped > 0) doc.notes.push({ key: 'meshesSkipped', count: dropped });
    } else if (groups.has('Mesh')) {
        doc.notes.push({ key: 'noShape' });
    }
    return doc;
}

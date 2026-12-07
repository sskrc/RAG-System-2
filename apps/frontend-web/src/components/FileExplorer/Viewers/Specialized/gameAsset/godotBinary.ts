// Godot's binary resource format (.scn, and any .res / .tres saved as binary):
// "RSRC" and a header (versions, the resource's class, flags, UID), a string
// table, the external resources (type, path, UID), the internal resources
// (path, offset) and then each internal resource as `class, properties`, a
// property being `name index, variant`. A .scn is a PackedScene whose `_bundled`
// property is the scene: names, variants and flat integer arrays for nodes and
// connections. Godot 4 stores a .scn wrapped as "RSCC": a table of block sizes
// and blocks compressed one by one (FastLZ, zlib, zstd or gzip); the stream
// inside is the file without its "RSRC" magic.
// Format notes: docs.godotengine.org "Binary resource format", and the layout
// the files themselves show (read from real Godot 4 files).

import { Gunzip, unzlibSync } from 'fflate';
import { decompress as zstdDecompress } from 'fzstd';
import { fail, hasMagic, hex } from './binary';
import { kv, table, type Report, type Section, type TreeNode } from './report';

const MAX_UNPACKED = 512 * 1024 * 1024;
const MAX_RESOURCES = 100_000;
const MAX_DEPTH = 64;
const MAX_ITEMS = 5_000_000;

// ------------------------------------------------------------------ RSCC

function fastlz1(src: Uint8Array, out: Uint8Array): number {
    let ip = 0;
    let op = 0;
    let ctrl = src[ip++] & 31;
    for (;;) {
        if (ctrl >= 32) {
            let len = (ctrl >> 5) - 1;
            let ofs = (ctrl & 31) << 8;
            if (len === 6) len += src[ip++];
            ofs += src[ip++];
            len += 3;
            let ref = op - ofs - 1;
            if (ref < 0 || op + len > out.length) fail('corrupt FastLZ block');
            while (len--) out[op++] = out[ref++];
        } else {
            const n = ctrl + 1;
            if (ip + n > src.length || op + n > out.length) fail('corrupt FastLZ block');
            out.set(src.subarray(ip, ip + n), op);
            ip += n;
            op += n;
        }
        if (ip >= src.length) break;
        ctrl = src[ip++];
    }
    return op;
}

function gunzipAll(src: Uint8Array): Uint8Array {
    const parts: Uint8Array[] = [];
    const g = new Gunzip((c) => parts.push(c));
    g.push(src, true);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** The file inside an RSCC wrapper. */
function unwrapRscc(b: Uint8Array): Uint8Array {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 16) fail('truncated RSCC header');
    const mode = v.getUint32(4, true);
    const blockSize = v.getUint32(8, true);
    const total = v.getUint32(12, true);
    if (total > MAX_UNPACKED) fail('compressed resource is too large');
    if (blockSize === 0) fail('corrupt RSCC header');
    const count = Math.floor(total / blockSize) + 1;
    if (16 + count * 4 > b.length) fail('truncated RSCC block table');
    let at = 16 + count * 4;
    const out = new Uint8Array(total);
    for (let i = 0; i < count; i++) {
        const csize = v.getUint32(16 + i * 4, true);
        const want = Math.min(blockSize, total - i * blockSize);
        if (want <= 0) break;
        if (at + csize > b.length) fail('truncated RSCC block');
        const block = b.subarray(at, at + csize);
        at += csize;
        let data: Uint8Array;
        switch (mode) {
            case 0: {
                data = new Uint8Array(want);
                fastlz1(block, data);
                break;
            }
            case 1: data = unzlibSync(block); break;
            case 2: data = zstdDecompress(block); break;
            case 3: data = gunzipAll(block); break;
            default: return fail(`unknown RSCC compression ${mode}`);
        }
        out.set(data.subarray(0, want), i * blockSize);
    }
    return out;
}

// ------------------------------------------------------------------ values

type GV =
    | null | boolean | number | string
    | { k: 'vec'; name: string; c: number[] }
    | { k: 'ref'; kind: 'ext' | 'sub' | 'path'; text: string }
    | { k: 'arr'; items: GV[] }
    | { k: 'dict'; entries: [GV, GV][] }
    | { k: 'packed'; name: string; n: number; head: number[]; ints?: Int32Array; items?: GV[] }
    | { k: 'np'; text: string }
    | { k: 'sn'; text: string };

interface ExtRes { type: string; path: string; uid: string }
interface IntRes { path: string; offset: number; type: string; props: [string, GV][]; error?: string }

/** Godot's `uid://` text: base 34, the letters a to y, then the digits. */
function uidText(id: bigint): string {
    if (id < 0n) return '';
    let n = id;
    let s = '';
    while (n > 0n) {
        const c = Number(n % 34n);
        s = (c < 25 ? String.fromCharCode(97 + c) : String.fromCharCode(48 + c - 25)) + s;
        n /= 34n;
    }
    return `uid://${s || 'a'}`;
}

class Cursor {
    p = 0;
    private readonly v: DataView;
    constructor(readonly b: Uint8Array, readonly le: boolean, readonly real64: boolean) {
        this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    private need(n: number): void {
        if (n < 0 || this.p + n > this.b.length) fail('resource ends inside a value');
    }
    u16(): number { this.need(2); const x = this.v.getUint16(this.p, this.le); this.p += 2; return x; }
    u32(): number { this.need(4); const x = this.v.getUint32(this.p, this.le); this.p += 4; return x; }
    i32(): number { this.need(4); const x = this.v.getInt32(this.p, this.le); this.p += 4; return x; }
    u64(): number { this.need(8); const x = Number(this.v.getBigUint64(this.p, this.le)); this.p += 8; return x; }
    big(): bigint { this.need(8); const x = this.v.getBigUint64(this.p, this.le); this.p += 8; return x; }
    i64(): number { this.need(8); const x = Number(this.v.getBigInt64(this.p, this.le)); this.p += 8; return x; }
    f32(): number { this.need(4); const x = this.v.getFloat32(this.p, this.le); this.p += 4; return x; }
    f64(): number { this.need(8); const x = this.v.getFloat64(this.p, this.le); this.p += 8; return x; }
    real(): number { return this.real64 ? this.f64() : this.f32(); }
    skip(n: number): void { this.need(n); this.p += n; }
    bytes(n: number): Uint8Array { this.need(n); const x = this.b.subarray(this.p, this.p + n); this.p += n; return x; }
    /** A length (counting the closing NUL) and the UTF-8 text. */
    str(): string {
        const n = this.u32();
        if (n > 16 * 1024 * 1024) fail('corrupt string length');
        const raw = this.bytes(n);
        return new TextDecoder().decode(n > 0 && raw[n - 1] === 0 ? raw.subarray(0, n - 1) : raw);
    }
}

const VEC_FLOATS: Record<number, [string, number]> = {
    10: ['Vector2', 2], 11: ['Rect2', 4], 12: ['Vector3', 3], 13: ['Plane', 4], 14: ['Quaternion', 4], 15: ['AABB', 6],
    16: ['Basis', 9], 17: ['Transform3D', 12], 18: ['Transform2D', 6], 50: ['Vector4', 4], 52: ['Projection', 16],
};
const VEC_INTS: Record<number, [string, number]> = { 45: ['Vector2i', 2], 46: ['Rect2i', 4], 47: ['Vector3i', 3], 51: ['Vector4i', 4] };

class Loader {
    budget = MAX_ITEMS;
    strings: string[] = [];
    ext: ExtRes[] = [];
    int: IntRes[] = [];
    constructor(readonly c: Cursor, readonly major: number, readonly format: number) {}

    private take(n: number): void {
        this.budget -= n;
        if (this.budget < 0) fail('resource holds too many values');
    }

    /** A string-table index, or (high bit set) an inline string of that length. */
    private tableString(): string {
        const id = this.c.u32();
        if (id & 0x80000000) return new TextDecoder().decode(this.c.bytes(id & 0x7fffffff)).replace(/\0$/, '');
        return this.strings[id] ?? `#${id}`;
    }

    variant(depth = 0): GV {
        if (depth > MAX_DEPTH) fail('values nest too deeply');
        const c = this.c;
        const type = c.u32();
        this.take(1);
        const vf = VEC_FLOATS[type];
        if (vf) return { k: 'vec', name: vf[0], c: Array.from({ length: vf[1] }, () => c.real()) };
        const vi = VEC_INTS[type];
        if (vi) return { k: 'vec', name: vi[0], c: Array.from({ length: vi[1] }, () => c.i32()) };
        switch (type) {
            case 1: return null;
            case 2: return c.u32() !== 0;
            case 3: return c.i32();
            case 4: return this.major >= 4 ? c.f32() : c.real();
            case 5: return c.str();
            case 20: return { k: 'vec', name: 'Color', c: [c.f32(), c.f32(), c.f32(), c.f32()] };
            case 22: {
                const nameCount = c.u16();
                let sub = c.u16();
                const absolute = (sub & 0x8000) !== 0;
                sub &= 0x7fff;
                let count = nameCount;
                if (this.format < 3) { count += sub; sub = 0; }
                const parts: string[] = [];
                for (let i = 0; i < count; i++) parts.push(this.tableString());
                const subs: string[] = [];
                for (let i = 0; i < sub; i++) subs.push(this.tableString());
                return { k: 'np', text: `${absolute ? '/' : ''}${parts.join('/')}${subs.length ? `:${subs.join(':')}` : ''}` };
            }
            case 23: return c.u32();
            case 24: return this.object();
            case 26: {
                const n = c.u32() & 0x7fffffff;
                this.take(n * 2);
                const entries: [GV, GV][] = [];
                for (let i = 0; i < n; i++) { const key = this.variant(depth + 1); entries.push([key, this.variant(depth + 1)]); }
                return { k: 'dict', entries };
            }
            case 30: {
                const n = c.u32() & 0x7fffffff;
                this.take(n);
                const items: GV[] = [];
                for (let i = 0; i < n; i++) items.push(this.variant(depth + 1));
                return { k: 'arr', items };
            }
            case 31: {
                const n = c.u32();
                const raw = c.bytes(n);
                if (n % 4) c.skip(4 - (n % 4));
                return { k: 'packed', name: 'PackedByteArray', n, head: Array.from(raw.subarray(0, 12)) };
            }
            case 32: {
                const n = c.u32();
                this.take(n);
                const ints = new Int32Array(n);
                for (let i = 0; i < n; i++) ints[i] = c.i32();
                return { k: 'packed', name: 'PackedInt32Array', n, head: Array.from(ints.subarray(0, 12)), ints };
            }
            case 33: { const n = c.u32(); c.skip(n * 4); return { k: 'packed', name: 'PackedFloat32Array', n, head: [] }; }
            case 34: {
                const n = c.u32();
                this.take(n);
                const items: GV[] = [];
                for (let i = 0; i < n; i++) items.push(c.str());
                return { k: 'packed', name: 'PackedStringArray', n, head: [], items };
            }
            case 35: { const n = c.u32(); c.skip(n * (this.c.real64 ? 24 : 12)); return { k: 'packed', name: 'PackedVector3Array', n, head: [] }; }
            case 36: { const n = c.u32(); c.skip(n * 16); return { k: 'packed', name: 'PackedColorArray', n, head: [] }; }
            case 37: { const n = c.u32(); c.skip(n * (this.c.real64 ? 16 : 8)); return { k: 'packed', name: 'PackedVector2Array', n, head: [] }; }
            case 40: return c.i64();
            case 41: return c.f64();
            case 42: case 43: return { k: 'sn', text: type === 42 ? 'Callable' : 'Signal' };
            case 44: return { k: 'sn', text: c.str() };
            case 48: { const n = c.u32(); c.skip(n * 8); return { k: 'packed', name: 'PackedInt64Array', n, head: [] }; }
            case 49: { const n = c.u32(); c.skip(n * 8); return { k: 'packed', name: 'PackedFloat64Array', n, head: [] }; }
            case 53: { const n = c.u32(); c.skip(n * (this.c.real64 ? 32 : 16)); return { k: 'packed', name: 'PackedVector4Array', n, head: [] }; }
            default: return fail(`unsupported value type ${type}`);
        }
    }

    private object(): GV {
        const c = this.c;
        const kind = c.u32();
        switch (kind) {
            case 0: return null;
            case 1: { const type = c.str(); const path = c.str(); return { k: 'ref', kind: 'path', text: `${type} ${path}` }; }
            case 2: {
                const i = c.u32();
                const r = this.int[i];
                return { k: 'ref', kind: 'sub', text: r ? r.path.replace(/^local:\/\//, '') : `#${i}` };
            }
            case 3: {
                const i = c.u32();
                const e = this.ext[i];
                return { k: 'ref', kind: 'ext', text: e ? e.path : `#${i}` };
            }
            default: return fail(`unsupported object kind ${kind}`);
        }
    }
}

// ------------------------------------------------------------------ display

const num = (x: number): string => (Number.isInteger(x) ? String(x) : String(Number(x.toPrecision(6))));

function show(v: GV, depth = 0): string {
    if (v === null) return 'null';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') return num(v);
    if (typeof v === 'string') return JSON.stringify(v.length > 300 ? `${v.slice(0, 299)}…` : v);
    switch (v.k) {
        case 'vec': return `${v.name}(${v.c.map(num).join(', ')})`;
        case 'ref': return v.kind === 'sub' ? `SubResource("${v.text}")` : v.kind === 'ext' ? `ExtResource("${v.text}")` : `Resource(${v.text})`;
        case 'arr': {
            if (depth > 3) return `[… ${v.items.length}]`;
            const shown = v.items.slice(0, 8).map((x) => show(x, depth + 1)).join(', ');
            return `[${shown}${v.items.length > 8 ? `, … (${v.items.length})` : ''}]`;
        }
        case 'dict': {
            if (depth > 3) return `{… ${v.entries.length}}`;
            const shown = v.entries.slice(0, 6).map(([a, b]) => `${show(a, depth + 1)}: ${show(b, depth + 1)}`).join(', ');
            return `{${shown}${v.entries.length > 6 ? `, … (${v.entries.length})` : ''}}`;
        }
        case 'packed': {
            const items = v.items;
            if (items) return `${v.name}[${v.n}] ${items.slice(0, 4).map((x) => show(x, depth + 1)).join(', ')}${v.n > 4 ? ', …' : ''}`;
            return `${v.name}[${v.n}]${v.head.length ? ` ${v.head.slice(0, 6).map(num).join(', ')}${v.n > 6 ? ', …' : ''}` : ''}`;
        }
        case 'np': return `NodePath("${v.text}")`;
        case 'sn': return `&"${v.text}"`;
    }
}

const dictGet = (d: GV | undefined, key: string): GV | undefined => {
    if (!d || typeof d !== 'object' || d.k !== 'dict') return undefined;
    return d.entries.find(([k]) => k === key)?.[1];
};
const ints = (v: GV | undefined): Int32Array => (v && typeof v === 'object' && v.k === 'packed' && v.ints ? v.ints : new Int32Array(0));
const strs = (v: GV | undefined): string[] => {
    const items = v && typeof v === 'object' && v.k === 'packed' ? v.items : undefined;
    return items ? items.map((x) => (typeof x === 'string' ? x : '')) : [];
};
const list = (v: GV | undefined): GV[] => (v && typeof v === 'object' && v.k === 'arr' ? v.items : []);

interface SceneNode { name: string; type: string; parent: number; props: [string, GV][]; groups: string[]; children: number[] }
interface Connection { from: number; to: number; signal: string; method: string; flags: number }

/** The nodes and connections of a PackedScene's `_bundled` dictionary. */
function sceneOf(bundled: GV | undefined): { nodes: SceneNode[]; conns: Connection[]; editable: string[] } | null {
    if (!bundled) return null;
    const names = strs(dictGet(bundled, 'names'));
    const variants = list(dictGet(bundled, 'variants'));
    const flat = ints(dictGet(bundled, 'nodes'));
    const count = Number(dictGet(bundled, 'node_count') ?? 0);
    const nodes: SceneNode[] = [];
    let i = 0;
    const MASK = 0xffffff;
    for (let n = 0; n < count && i + 6 <= flat.length; n++) {
        const parent = flat[i++];
        i++; // owner
        const type = flat[i++];
        const nameIndex = flat[i++] & 0x3ffff;
        const instance = flat[i++];
        const pc = flat[i++];
        const props: [string, GV][] = [];
        for (let k = 0; k < pc && i + 2 <= flat.length; k++) {
            const pn = flat[i++];
            const pv = flat[i++];
            props.push([names[pn & 0x7fffffff] ?? `#${pn}`, variants[pv] ?? null]);
        }
        const gc = i < flat.length ? flat[i++] : 0;
        const groups: string[] = [];
        for (let k = 0; k < gc && i < flat.length; k++) groups.push(names[flat[i++]] ?? '');
        let typeName = type === 0x7fffffff || type < 0 ? '' : names[type] ?? '';
        if (instance >= 0) {
            const inst = variants[instance & MASK];
            typeName = `instance ${typeof inst === 'object' && inst !== null && 'k' in inst && inst.k === 'ref' ? inst.text : ''}`.trim();
        }
        nodes.push({ name: names[nameIndex] ?? `#${nameIndex}`, type: typeName, parent, props, groups, children: [] });
    }
    nodes.forEach((nd, idx) => {
        if (nd.parent >= 0 && nd.parent < nodes.length && nd.parent !== idx) nodes[nd.parent].children.push(idx);
    });
    // connections: `from, to, signal, method, flags, [unbinds,] bind count, binds...`
    const conns: Connection[] = [];
    const cflat = ints(dictGet(bundled, 'conns'));
    const cc = Number(dictGet(bundled, 'conn_count') ?? 0);
    for (const withUnbinds of [true, false]) {
        conns.length = 0;
        let j = 0;
        let ok = true;
        for (let n = 0; n < cc; n++) {
            if (j + (withUnbinds ? 7 : 6) > cflat.length) { ok = false; break; }
            const from = cflat[j++], to = cflat[j++], signal = cflat[j++], method = cflat[j++], flags = cflat[j++];
            if (withUnbinds) j++;
            const binds = cflat[j++];
            j += Math.max(0, binds);
            conns.push({ from, to, signal: names[signal] ?? '', method: names[method] ?? '', flags });
            if (from < 0 || from >= nodes.length || to < 0 || to >= nodes.length) ok = false;
        }
        if (ok && j === cflat.length) break;
        if (!withUnbinds) { /* keep the last reading */ }
    }
    const editable = list(dictGet(bundled, 'editable_instances')).map((x) => show(x));
    return { nodes, conns, editable };
}

const CHILD_CAP = 5000;

function nodeTree(nodes: SceneNode[], idx: number, left: { n: number }, depth = 0): TreeNode {
    const nd = nodes[idx];
    const kids: TreeNode[] = nd.props.slice(0, 30).map(([k, v]) => ({ label: k, value: show(v) }));
    if (nd.groups.length) kids.push({ label: 'groups', value: nd.groups.join(', ') });
    if (depth < MAX_DEPTH) {
        for (const c of nd.children) { if (left.n-- <= 0) break; kids.push(nodeTree(nodes, c, left, depth + 1)); }
    }
    return { label: nd.name, tag: nd.type, children: kids.length ? kids : undefined };
}

// ------------------------------------------------------------------ the file

const nodePathOf = (nodes: SceneNode[], i: number): string => {
    const parts: string[] = [];
    let at = i;
    for (let guard = 0; guard < MAX_DEPTH && at >= 0 && at < nodes.length; guard++) {
        if (nodes[at].parent < 0 || nodes[at].parent >= nodes.length) break; // the root is "."
        parts.unshift(nodes[at].name);
        at = nodes[at].parent;
    }
    return parts.length ? parts.join('/') : '.';
};

/** A Godot binary resource or scene, plain or RSCC-compressed, as a report. */
export function parseGodotBinary(input: Uint8Array): Report {
    let b = input;
    let compression = '';
    // offsets in a wrapped file count from the stream inside, which has no magic
    let bias = 0;
    if (hasMagic(b, 'RSCC')) {
        compression = ['FastLZ', 'zlib', 'Zstandard', 'gzip'][new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(4, true)] ?? 'unknown';
        const inner = unwrapRscc(b);
        // the wrapped stream carries the header without its own "RSRC"
        if (hasMagic(inner, 'RSRC')) b = inner;
        else {
            b = new Uint8Array(inner.length + 4);
            b.set([0x52, 0x53, 0x52, 0x43]);
            b.set(inner, 4);
            bias = 4;
        }
    }
    if (!hasMagic(b, 'RSRC')) fail('not a Godot binary resource (no RSRC / RSCC)');
    if (b.length < 36) fail('truncated header');
    const hv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const big = hv.getUint32(4, true) !== 0;
    const real64 = hv.getUint32(8, true) !== 0;
    const le = !big;
    const major = hv.getUint32(12, true);
    const minor = hv.getUint32(16, true);
    const format = hv.getUint32(20, true);
    if (major < 3 || major > 9) fail(`Godot ${major}.${minor} resources (format ${format}) are not read`);
    const cur = new Cursor(b, le, real64);
    cur.p = 24;
    const type = cur.str();
    cur.skip(8); // importmd offset
    let flags = 0;
    let uid = -1n;
    let scriptClass = '';
    if (major >= 4) {
        flags = cur.u32();
        uid = cur.big();
        if (flags & 8) scriptClass = cur.str();
        cur.skip(44);
    } else cur.skip(56);
    const loader = new Loader(cur, major, format);
    const nStrings = cur.u32();
    if (nStrings > 10_000_000) fail('corrupt string table');
    for (let i = 0; i < nStrings; i++) loader.strings.push(cur.str());
    const nExt = cur.u32();
    if (nExt > MAX_RESOURCES) fail('too many external resources');
    for (let i = 0; i < nExt; i++) {
        const t = cur.str();
        const path = cur.str();
        const euid = major >= 4 && (flags & 2) ? uidText(cur.big()) : '';
        loader.ext.push({ type: t, path, uid: euid });
    }
    const nInt = cur.u32();
    if (nInt > MAX_RESOURCES) fail('too many internal resources');
    for (let i = 0; i < nInt; i++) {
        const path = cur.str();
        loader.int.push({ path, offset: cur.u64(), type: '', props: [] });
    }
    for (const r of loader.int) {
        try {
            cur.p = r.offset + bias;
            r.type = cur.str();
            const pc = cur.u32();
            if (pc > 1_000_000) fail('corrupt property count');
            for (let k = 0; k < pc; k++) {
                const name = loader.strings[cur.u32()] ?? '?';
                r.props.push([name, loader.variant()]);
            }
        } catch (e) {
            r.error = e instanceof Error ? e.message : String(e);
        }
    }

    const main = loader.int[loader.int.length - 1];
    const sections: Section[] = [];
    const scene = type === 'PackedScene' && main ? sceneOf(main.props.find(([k]) => k === '_bundled')?.[1]) : null;
    sections.push(kv(undefined, [
        ['class', type],
        ['Godot', `${major}.${minor}`],
        ['format', format],
        ['uid', uid >= 0n ? uidText(uid) : undefined],
        ['script class', scriptClass || undefined],
        ['compression', compression || undefined],
        ['nodes', scene ? scene.nodes.length : undefined],
        ['connections', scene ? scene.conns.length : undefined],
        ['external resources', nExt],
        ['internal resources', nInt],
        ['64-bit reals', real64 ? 'yes' : undefined],
        ['big endian', big ? 'yes' : undefined],
    ]));
    if (scene && scene.nodes.length) {
        const roots = scene.nodes.map((_, i) => i).filter((i) => scene.nodes[i].parent < 0 || scene.nodes[i].parent >= scene.nodes.length);
        const left = { n: CHILD_CAP };
        sections.push({
            kind: 'tree', title: 'nodes',
            root: roots.length === 1 ? nodeTree(scene.nodes, roots[0], left) : { label: '(scene)', children: roots.map((r) => nodeTree(scene.nodes, r, left)) },
        });
    }
    if (loader.ext.length) {
        sections.push(table('ext_resource', ['index', 'type', 'path', 'uid'], loader.ext.map((e, i) => [String(i), e.type, e.path, e.uid])));
    }
    const subs = loader.int.slice(0, -1);
    if (subs.length) {
        sections.push(table('sub_resource', ['id', 'type', 'properties'], subs.map((r) => [
            r.path.replace(/^local:\/\//, ''), r.type,
            r.error ? `(${r.error})` : r.props.map(([k, v]) => `${k} = ${show(v)}`).join('\n'),
        ])));
    }
    if (main && !scene) {
        sections.push(table('[resource]', ['property', 'value'], main.error ? [['(error)', main.error]] : main.props.map(([k, v]) => [k, show(v)])));
    }
    if (scene && scene.conns.length) {
        sections.push(table('connection', ['signal', 'from', 'to', 'method', 'flags'],
            scene.conns.map((c) => [c.signal, nodePathOf(scene.nodes, c.from), nodePathOf(scene.nodes, c.to), c.method, hex(c.flags)])));
    }
    if (scene && scene.editable.length) sections.push(kv('editable_instances', scene.editable.map((p, i) => [String(i), p] as [string, string])));
    const summary = scene
        ? `${scene.nodes.length} nodes / ${nExt} ext / ${subs.length} sub${compression ? ` (${compression})` : ''}`
        : `${type} / ${nExt} ext / ${subs.length} sub${compression ? ` (${compression})` : ''}`;
    return { summary, sections };
}

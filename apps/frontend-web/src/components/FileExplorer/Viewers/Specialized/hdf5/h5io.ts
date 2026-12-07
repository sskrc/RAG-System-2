/**
 * HDF5 through h5wasm (HDF5 compiled to WebAssembly): opening, listing, attributes and bounded reads.
 *
 * The whole file is copied into the module's in-memory file system, so the caller refuses big files first
 * (`MAX_H5_BYTES`). Nothing here reads a dataset whole: every read is a window (a stride over a long
 * axis, one plane of a cube, the first rows of a table).
 *
 * h5wasm has HDF5's own filters (deflate, shuffle, Fletcher32, SZIP, N-bit, scale-offset) and no plugins.
 * A dataset stored with another filter (LZF in AnnData, Blosc, VBZ in Oxford Nanopore files) does not
 * throw when read: it prints an HDF5 error and hands back whatever was in the buffer, and a string read
 * of such a dataset runs the heap out of bounds. So `h5filters.ts` decodes those chunks before the file
 * is opened, and `unsupportedFilter` (asked before any read) is left for what it could not decode.
 */
import type { Attribute, Dataset, Entity, File as H5File, Group, Metadata } from 'h5wasm';
import { decodeExtraFilters } from './h5filters';

type H5Namespace = typeof import('h5wasm');

/** The file is copied into the wasm heap beside the downloaded bytes: about twice this in memory. */
export const MAX_H5_BYTES = 128 * 1024 * 1024;

/** The filters HDF5 itself carries (deflate, shuffle, fletcher32, szip, nbit, scaleoffset). */
const BUILT_IN_FILTERS = new Set([1, 2, 3, 4, 5, 6]);

export class H5Error extends Error {
    constructor(readonly code: 'filter' | 'read' | 'open', message: string) {
        super(message);
        this.name = 'H5Error';
    }
}

export interface H5Source {
    h5: H5Namespace;
    file: H5File;
    /** Filters the viewer decoded itself (`lzf`, `blosc`, ...). */
    decodedFilters: string[];
    close(): void;
}

let counter = 0;

/** Opens the bytes as an HDF5 file (a user block before the signature, as MAT v7.3 has, is the library's business). */
export async function openH5(bytes: Uint8Array): Promise<H5Source> {
    const h5 = await import('h5wasm');
    await h5.ready;
    const fs = h5.FS;
    if (!fs) throw new H5Error('open', 'h5wasm is not ready');
    const path = `/preview-${++counter}.h5`;
    const patch = decodeExtraFilters(bytes);
    fs.writeFile(path, patch.bytes);
    let file: H5File;
    try {
        file = new h5.File(path, 'r');
    } catch (e) {
        fs.unlink(path);
        throw new H5Error('open', e instanceof Error ? e.message : String(e));
    }
    return {
        h5,
        file,
        decodedFilters: patch.decoded,
        close() {
            try { file.close(); } catch { /* already closed */ }
            try { fs.unlink(path); } catch { /* already gone */ }
        },
    };
}

export type NodeKind = 'group' | 'dataset' | 'datatype' | 'link';

export interface NodeEntry {
    name: string;
    path: string;
    kind: NodeKind;
    shape?: number[];
    type?: string;
    /** What the file says the node is (an NWB `neurodata_type`, a CGNS `label`, a MATLAB class). */
    label?: string;
}

const joinPath = (parent: string, name: string) => (parent === '/' ? `/${name}` : `${parent}/${name}`);

export const entityAt = (src: H5Source, path: string): Entity | null => (path === '/' ? src.file : src.file.get(path));

const isGroup = (e: unknown): e is Group => (e as { type?: string } | null)?.type === 'Group';
const isDataset = (e: unknown): e is Dataset => (e as { type?: string } | null)?.type === 'Dataset';

const LABEL_ATTRS = ['neurodata_type', 'encoding-type', 'label', 'MATLAB_class', 'NX_class', 'CLASS'];

const attrText = (a: Attribute | undefined): string | undefined => {
    if (!a) return undefined;
    try {
        const v = a.value;
        return typeof v === 'string' && v !== '' ? v.slice(0, 60) : undefined;
    } catch { return undefined; }
}

export function typeLabel(m: Metadata): string {
    switch (m.type) {
        case 0: return `${m.signed ? 'int' : 'uint'}${m.size * 8}`;
        case 1: return `float${m.size * 8}`;
        case 3: return m.vlen ? 'string' : `string[${m.size}]`;
        case 4: return 'bitfield';
        case 5: return 'opaque';
        case 6: return `compound{${(m.compound_type?.members ?? []).map((x) => `${x.name}:${typeLabel(x)}`).join(', ')}}`;
        case 7: return 'reference';
        case 8: return 'enum';
        case 9: return 'vlen';
        case 10: return `array<${m.array_type ? typeLabel(m.array_type) : '?'}>`;
        default: return `type ${m.type}`;
    }
}

const safeAttrs = (e: Group | Dataset): Record<string, Attribute> => {
    try { return e.attrs; } catch { return {}; }
};

export interface Children {
    entries: NodeEntry[];
    /** Children beyond the cap that are not listed. */
    more: number;
}

const CHILD_CAP = 300;

export function childrenOf(src: H5Source, path: string, cap = CHILD_CAP): Children {
    const group = entityAt(src, path);
    if (!isGroup(group)) return { entries: [], more: 0 };
    let names: string[] = [];
    try { names = group.keys(); } catch { /* an unreadable group lists nothing */ }
    const entries: NodeEntry[] = [];
    for (const name of names.slice(0, cap)) {
        const p = joinPath(path, name);
        let child: Entity | null = null;
        try { child = group.get(name); } catch { /* broken link */ }
        if (isGroup(child)) {
            const attrs = safeAttrs(child);
            const label = LABEL_ATTRS.map((k) => attrText(attrs[k])).find(Boolean);
            entries.push({ name, path: p, kind: 'group', label });
        } else if (isDataset(child)) {
            let shape: number[] | undefined;
            let type: string | undefined;
            try { shape = child.shape ?? undefined; type = typeLabel(child.metadata); } catch { /* shown without */ }
            const attrs = safeAttrs(child);
            const label = LABEL_ATTRS.map((k) => attrText(attrs[k])).find(Boolean);
            entries.push({ name, path: p, kind: 'dataset', shape, type, label });
        } else {
            const t = (child as { type?: string } | null)?.type;
            entries.push({ name, path: p, kind: t === 'Datatype' ? 'datatype' : 'link' });
        }
    }
    return { entries, more: Math.max(0, names.length - cap) };
}

export interface AttrRow {
    name: string;
    type: string;
    shape: string;
    value: string;
}

const VALUE_CHARS = 240;

/** One value of an attribute or dataset as short text. */
export function showValue(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v.length > VALUE_CHARS ? `${v.slice(0, VALUE_CHARS)}…` : v;
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(7)));
    if (typeof v === 'boolean') return String(v);
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
        const arr = Array.from(v as unknown as ArrayLike<number | bigint>);
        const shown = arr.slice(0, 8).map(showValue).join(', ');
        return arr.length > 8 ? `[${shown}, … ${arr.length}]` : `[${shown}]`;
    }
    if (Array.isArray(v)) {
        const shown = v.slice(0, 8).map(showValue).join(', ');
        return v.length > 8 ? `[${shown}, … ${v.length}]` : `[${shown}]`;
    }
    return Object.prototype.toString.call(v);
}

export function attrRows(src: H5Source, path: string): AttrRow[] {
    const e = entityAt(src, path);
    if (!e || !('attrs' in e)) return [];
    const rows: AttrRow[] = [];
    for (const [name, a] of Object.entries(safeAttrs(e as Group | Dataset)).slice(0, 200)) {
        let value = '';
        try { value = showValue(a.value); } catch { value = '…'; }
        let type = '';
        try { type = typeLabel(a.metadata); } catch { /* blank */ }
        rows.push({ name, type, shape: a.shape && a.shape.length ? a.shape.join(' × ') : 'scalar', value });
    }
    return rows;
}

/** An attribute read as text or a number, for the facts a format's own fields give. */
export function attrValue(src: H5Source, path: string, name: string): unknown {
    try {
        const e = entityAt(src, path);
        if (!e || !('attrs' in e)) return undefined;
        const a = safeAttrs(e as Group | Dataset)[name];
        return a ? a.value : undefined;
    } catch { return undefined; }
}

export type DatasetKind = 'numeric' | 'text' | 'compound' | 'other';

export interface DatasetInfo {
    shape: number[];
    type: string;
    kind: DatasetKind;
    chunks: number[] | null;
    filters: string[];
    /** The first filter the library cannot run, if the dataset has one. */
    unsupportedFilter: string | null;
    members: string[];
    count: number;
}

export function datasetOf(src: H5Source, path: string): Dataset | null {
    const e = entityAt(src, path);
    return isDataset(e) ? e : null;
}

export function describeDataset(ds: Dataset): DatasetInfo {
    const m = ds.metadata;
    const shape = ds.shape ?? [];
    let filters: Array<{ id: number; name: string }> = [];
    try { filters = ds.filters; } catch { /* none */ }
    const bad = filters.find((f) => !BUILT_IN_FILTERS.has(f.id));
    const kind: DatasetKind = m.type === 0 || m.type === 1 ? 'numeric' : m.type === 3 ? 'text' : m.type === 6 ? 'compound' : 'other';
    return {
        shape,
        type: typeLabel(m),
        kind,
        chunks: m.chunks,
        filters: filters.map((f) => f.name || `#${f.id}`),
        unsupportedFilter: bad ? `${bad.name || 'filter'} (${bad.id})` : null,
        members: m.compound_type?.members.map((x) => x.name) ?? [],
        count: shape.reduce((a, b) => a * b, 1),
    };
}

/** Throws `H5Error('filter')` for a dataset the library cannot decode, before anything is read. */
export function assertReadable(info: DatasetInfo): void {
    if (info.unsupportedFilter) throw new H5Error('filter', info.unsupportedFilter);
}

/** A read that turns the library's exceptions into `H5Error('read')`. */
export function guarded<T>(fn: () => T): T {
    try {
        return fn();
    } catch (e) {
        if (e instanceof H5Error) throw e;
        throw new H5Error('read', e instanceof Error ? e.message : String(e));
    }
}

export const toNumbers = (v: unknown): Float64Array => {
    if (v instanceof Float64Array) return v;
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return Float64Array.from(v as unknown as ArrayLike<number | bigint>, Number);
    if (Array.isArray(v)) return Float64Array.from(v, (x) => Number(x));
    if (typeof v === 'number' || typeof v === 'bigint') return Float64Array.of(Number(v));
    return new Float64Array(0);
};

/** A small dataset read whole (a string, a number): for the few fields a format's facts name. */
export function readSmall(src: H5Source, path: string): unknown {
    const ds = datasetOf(src, path);
    if (!ds) return undefined;
    try {
        const info = describeDataset(ds);
        if (info.unsupportedFilter || info.count > 4096) return undefined;
        return ds.value;
    } catch { return undefined; }
}

/** A dataset of strings or numbers, the first `n` as an array of display strings. */
export function readFirst(ds: Dataset, info: DatasetInfo, n: number): string[] {
    assertReadable(info);
    if (info.shape.length === 0) return [showValue(guarded(() => ds.value))];
    if (info.shape.length !== 1) throw new H5Error('read', 'not one-dimensional');
    const v = guarded(() => ds.slice([[0, Math.min(n, info.shape[0])]]));
    if (Array.isArray(v)) return v.map((x) => showValue(x));
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return Array.from(v as unknown as ArrayLike<number | bigint>, (x) => showValue(x));
    return [showValue(v)];
}

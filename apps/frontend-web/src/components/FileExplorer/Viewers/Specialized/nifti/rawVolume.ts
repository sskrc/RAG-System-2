// What NRRD and MetaImage readers share: the sample types, turning the stored
// samples into the NiftiVolume the slice viewer already draws (so the slices,
// window / level and orientation code stay the NIfTI ones), and the byte
// fetching and inflating they both need.
//
// Pure apart from `fetchBytes`. The orientation of these formats is given as
// per-axis direction vectors; they become the sform of a synthetic NiftiHeader.

import { Unzlib } from 'fflate';
import { apiFetch, apiFetchOptional } from '../../../../../lib/api';
import { InflateTooLargeError } from './gzip';
import { NiftiError, type NiftiHeader, type NiftiVolume, type VoxelArray } from './niftiParser';

export interface ScalarType {
    name: string;
    bytes: 1 | 2 | 4 | 8;
    kind: 'i' | 'u' | 'f';
    /** The NIfTI datatype code with the same layout (the header the viewer reads). */
    code: number;
}

export const SCALAR_TYPES = {
    int8: { name: 'INT8', bytes: 1, kind: 'i', code: 256 },
    uint8: { name: 'UINT8', bytes: 1, kind: 'u', code: 2 },
    int16: { name: 'INT16', bytes: 2, kind: 'i', code: 4 },
    uint16: { name: 'UINT16', bytes: 2, kind: 'u', code: 512 },
    int32: { name: 'INT32', bytes: 4, kind: 'i', code: 8 },
    uint32: { name: 'UINT32', bytes: 4, kind: 'u', code: 768 },
    int64: { name: 'INT64', bytes: 8, kind: 'i', code: 1024 },
    uint64: { name: 'UINT64', bytes: 8, kind: 'u', code: 1280 },
    float32: { name: 'FLOAT32', bytes: 4, kind: 'f', code: 16 },
    float64: { name: 'FLOAT64', bytes: 8, kind: 'f', code: 64 },
} as const satisfies Record<string, ScalarType>;

/** The stored volume, as a header describes it. */
export interface RawSpec {
    type: ScalarType;
    littleEndian: boolean;
    /** Every axis, fastest first. */
    sizes: number[];
    /** Per axis: part of the 3-D (or 2-D) space, not a component / list axis. */
    spatial: boolean[];
    /** Per spatial axis, the step in the file's space (a vector, 3 long); null when only spacings are known. */
    directions: (number[] | null)[];
    /** Per axis, the step length when no direction vector is given. */
    spacing: number[];
    origin: number[];
    /** The file's x and y point left and posterior (LPS): flipped to the RAS the viewer uses. */
    signs: [number, number, number];
    /** An orientation is stated (a space, a transform matrix): otherwise only spacings. */
    oriented: boolean;
    /** xyzt_units spatial code: 1 m, 2 mm, 3 µm. */
    unit: number;
}

const HOST_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Voxel data above this many bytes is refused, as for NIfTI. */
const MAX_BYTES = 1024 * 1024 * 1024;

const swapInPlace = (bytes: Uint8Array, size: number) => {
    for (let i = 0; i + size <= bytes.length; i += size) {
        for (let a = i, b = i + size - 1; a < b; a++, b--) {
            const x = bytes[a]; bytes[a] = bytes[b]; bytes[b] = x;
        }
    }
};

/** How many bytes the stored samples take; throws for sizes the viewer cannot or will not hold. */
export function sampleBytes(spec: RawSpec): number {
    let n = 1;
    for (const s of spec.sizes) {
        if (!Number.isInteger(s) || s < 1) throw new NiftiError('BAD_DIMS', spec.sizes.join(' '));
        n *= s;
        if (n * spec.type.bytes > MAX_BYTES) throw new NiftiError('TOO_LARGE', String(n * spec.type.bytes));
    }
    return n * spec.type.bytes;
}

/** Stored bytes into a typed array of native order; 64-bit integers become doubles. */
export function decodeSamples(type: ScalarType, littleEndian: boolean, bytes: Uint8Array): { data: VoxelArray; converted: boolean } {
    const n = Math.floor(bytes.length / type.bytes);
    const len = n * type.bytes;
    const swap = type.bytes > 1 && littleEndian !== HOST_LE;
    const aligned = (bytes.byteOffset % type.bytes) === 0;
    const raw = !swap && aligned ? bytes.subarray(0, len) : bytes.slice(0, len);
    if (swap) swapInPlace(raw, type.bytes);
    const buf = raw.buffer as ArrayBuffer;
    const off = raw.byteOffset;
    switch (type.name) {
        case 'UINT8': return { data: new Uint8Array(buf, off, n), converted: false };
        case 'INT8': return { data: new Int8Array(buf, off, n), converted: false };
        case 'INT16': return { data: new Int16Array(buf, off, n), converted: false };
        case 'UINT16': return { data: new Uint16Array(buf, off, n), converted: false };
        case 'INT32': return { data: new Int32Array(buf, off, n), converted: false };
        case 'UINT32': return { data: new Uint32Array(buf, off, n), converted: false };
        case 'FLOAT32': return { data: new Float32Array(buf, off, n), converted: false };
        case 'FLOAT64': return { data: new Float64Array(buf, off, n), converted: false };
        default: {
            const words = new Uint32Array(buf, off, n * 2);
            const out = new Float64Array(n);
            const lo = HOST_LE ? 0 : 1, hi = 1 - lo;
            const signed = type.kind === 'i';
            for (let i = 0; i < n; i++) {
                const h = words[2 * i + hi];
                out[i] = (signed ? h | 0 : h) * 4294967296 + words[2 * i + lo];
            }
            return { data: out, converted: true };
        }
    }
}

/** Samples written as text (NRRD ascii): numbers split by white space or commas. */
export function parseAsciiSamples(text: string, expected: number): VoxelArray {
    const out = new Float64Array(expected);
    let n = 0;
    for (const tok of text.split(/[\s,]+/)) {
        if (!tok) continue;
        if (n >= expected) break;
        out[n++] = Number(tok);
    }
    if (n < expected) throw new NiftiError('TRUNCATED', `${n} < ${expected} values`);
    return out;
}

const cross = (a: number[], b: number[]): number[] => [
    a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
const norm = (v: number[]) => Math.hypot(v[0], v[1], v[2]);

/** Moves the spatial axes first (x, y, z), then the rest in file order, so a vector or a list axis becomes the time slider. */
function permuteToSpatialFirst(data: VoxelArray, sizes: number[], order: number[]): VoxelArray {
    if (order.every((a, i) => a === i)) return data;
    const strides: number[] = [];
    let s = 1;
    for (const size of sizes) { strides.push(s); s *= size; }
    const outSizes = order.map(a => sizes[a]);
    const outStrides = order.map(a => strides[a]);
    const Ctor = data.constructor as new (n: number) => VoxelArray;
    const out = new Ctor(data.length);
    const idx = new Array<number>(order.length).fill(0);
    let src = 0;
    for (let o = 0; o < data.length; o++) {
        out[o] = data[src];
        for (let d = 0; d < idx.length; d++) {
            idx[d]++;
            src += outStrides[d];
            if (idx[d] < outSizes[d]) break;
            src -= outStrides[d] * outSizes[d];
            idx[d] = 0;
        }
    }
    return out;
}

/** The viewer's volume for the stored samples; `data` is in file order (fastest axis first). */
export function rawToVolume(spec: RawSpec, data: VoxelArray, converted: boolean): NiftiVolume {
    const n = spec.sizes.length;
    const spatialIdx = spec.sizes.map((_, i) => i).filter(i => spec.spatial[i]).slice(0, 3);
    const rest = spec.sizes.map((_, i) => i).filter(i => !spatialIdx.includes(i));
    const voxels = spec.sizes.reduce((a, b) => a * b, 1);
    if (data.length < voxels) throw new NiftiError('TRUNCATED', `${data.length} < ${voxels}`);
    const order = [...spatialIdx, ...rest];
    const sizeOf = (k: number) => (k < spatialIdx.length ? spec.sizes[spatialIdx[k]] : 1);
    const nx = sizeOf(0), ny = sizeOf(1), nz = sizeOf(2);
    const nvol = rest.reduce((a, i) => a * spec.sizes[i], 1);
    const voxelData = permuteToSpatialFirst(data.length === voxels ? data : data.subarray(0, voxels) as VoxelArray, spec.sizes, order);

    // Axis vectors in the file's space; a missing one is the normal of the other two, else the unit axis.
    const dirs: number[][] = [0, 1, 2].map(k => {
        const a = spatialIdx[k];
        const d = a === undefined ? null : spec.directions[a];
        if (d) return [d[0], d[1], d[2]];
        const step = a === undefined ? 1 : spec.spacing[a] || 1;
        const e = [0, 0, 0];
        e[k] = step;
        return e;
    });
    if (spatialIdx.length < 3 && spatialIdx.length >= 2 && spec.directions[spatialIdx[0]] && spec.directions[spatialIdx[1]]) {
        const c = cross(dirs[0], dirs[1]);
        const len = norm(c) || 1;
        dirs[2] = c.map(v => v / len);
    }
    const [sx, sy, sz] = spec.signs;
    const flip = (v: number[]) => [v[0] * sx, v[1] * sy, v[2] * sz];
    const fd = dirs.map(flip);
    const fo = flip(spec.origin);
    const srow = [0, 1, 2].map(r => [fd[0][r], fd[1][r], fd[2][r], fo[r]]) as [number[], number[], number[]];

    const step = (k: number) => norm(dirs[k]);
    const dim = [Math.min(n, 7), nx, ny, nz, nvol, 1, 1, 1];
    const header: NiftiHeader = {
        version: 1,
        littleEndian: spec.littleEndian,
        dim,
        pixdim: [1, step(0), step(1), step(2), 1, 0, 0, 0],
        datatype: spec.type.code,
        datatypeName: spec.type.name,
        bitpix: spec.type.bytes * 8,
        voxOffset: 0,
        sclSlope: 1, sclInter: 0, calMin: 0, calMax: 0,
        qformCode: 0,
        sformCode: spec.oriented ? 2 : 0,
        quatern: [0, 0, 0],
        qoffset: [0, 0, 0],
        srow,
        xyztUnits: spec.unit,
        intentCode: 0, intentName: '', intentP: [0, 0, 0],
        descrip: '', auxFile: '', sliceDuration: 0, toffset: 0, magic: '',
    };
    return { header, nx, ny, nz, nvol, components: 1, data: voxelData, slope: 1, inter: 0, converted };
}

// ───────────────────────── bytes in ─────────────────────────

/** What a reader needs to find its file and the files next to it. */
export interface MedContext {
    filename: string;
    contentUrl: string;
    /** A file in the same folder, by relative path. */
    siblingUrl: (relativePath: string) => string;
    /** Aborted when the viewer closes or shows another file. */
    signal: AbortSignal;
}

/** The whole body; refused up front when it announces more than `limit` bytes. */
export async function fetchBytes(url: string, { signal, limit = MAX_BYTES + (1 << 20), optional = false }: { signal: AbortSignal; limit?: number; optional?: boolean }): Promise<Uint8Array | null> {
    const res = optional ? await apiFetchOptional(url, { signal }) : await apiFetch(url, { signal });
    if (!res) return null;
    const announced = Number(res.headers.get('content-length'));
    if (announced > limit) throw new InflateTooLargeError(limit);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > limit) throw new InflateTooLargeError(limit);
    return bytes;
}

/** A zlib stream (MetaImage CompressedData) inflated, stopping once more than `limit` bytes come out. */
export function unzlibCapped(input: Uint8Array, limit: number): Uint8Array {
    const parts: Uint8Array[] = [];
    let len = 0;
    let tooLarge = false;
    const z = new Unzlib((chunk) => {
        if (tooLarge) return;
        len += chunk.length;
        if (len > limit) { tooLarge = true; return; }
        parts.push(chunk.slice());
    });
    const step = 1 << 18;
    for (let off = 0; off < input.length && !tooLarge; off += step) {
        z.push(input.subarray(off, Math.min(input.length, off + step)), off + step >= input.length);
    }
    if (tooLarge) throw new InflateTooLargeError(limit);
    const out = new Uint8Array(len);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** `a\b/c.raw` as a path relative to the header's folder; a path that climbs out is refused. */
export function siblingPath(ref: string, ownFilename: string): string {
    const clean = ref.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) {
        throw new NiftiError('BAD_HEADER', `data file ${ref}`);
    }
    const own = ownFilename.replace(/\\/g, '/');
    const dir = own.includes('/') ? own.slice(0, own.lastIndexOf('/') + 1) : '';
    return dir + clean;
}

/** Header text: UTF-8, else Latin-1 for old writers. */
export function headerText(bytes: Uint8Array): string {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('latin1').decode(bytes);
    }
}

/** The result a reader hands the viewer: the volume and what to say about its file. */
export interface MedVolume {
    vol: NiftiVolume;
    /** `NRRD`, `MetaImage`. */
    format: string;
    /** Header fields worth showing, as the format names them. */
    info: [string, string][];
}

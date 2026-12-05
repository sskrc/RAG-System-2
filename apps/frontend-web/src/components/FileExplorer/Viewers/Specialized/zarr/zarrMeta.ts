import { gunzipSync, unzlibSync } from 'fflate';

/**
 * What a Zarr store says about itself, and the first chunk of an array read
 * from it. A store is a folder: v2 keeps `.zgroup`, `.zarray` and `.zattrs`
 * in each folder, v3 a `zarr.json`. Only the codecs the browser can undo here
 * (none, gzip, zlib) are read; any other is named, not guessed at.
 */

export type ZarrJson = Record<string, unknown>;

/** The most elements of one chunk that are decoded for the preview. */
const CHUNK_ELEMENTS_MAX = 4 * 1024 * 1024;
/** The most bytes of one chunk that are read, compressed. */
export const CHUNK_BYTES_MAX = 64 * 1024 * 1024;

export class ZarrUnsupported extends Error {
    constructor(readonly what: string) {
        super(what);
        this.name = 'ZarrUnsupported';
    }
}

export interface ZarrDtype {
    /** As the store spells it (`<f4`, `float32`). */
    label: string;
    kind: 'bool' | 'int' | 'uint' | 'float';
    size: 1 | 2 | 4 | 8;
    /** The store's byte order when it says (v2); v3 says it in its `bytes` codec. */
    little?: boolean;
}

export interface ZarrArrayInfo {
    shape: number[];
    chunks: number[];
    dtype: ZarrDtype | null;
    /** The dtype's own spelling, whether or not it is read. */
    dtypeLabel: string;
    /** Every filter and compressor, by name, in the order they were applied. */
    codecs: string[];
    /** What undoes the chunk: how, or why it cannot be. */
    chunkCodec: { compression: 'none' | 'zlib' | 'gzip'; little: boolean } | { unsupported: string };
    fillValue: unknown;
    order: 'C' | 'F';
    /** The first chunk's key, below the array's folder. */
    firstChunkKey: string;
    dimensionNames?: string[];
}

export interface ZarrNodeMeta {
    kind: 'group' | 'array';
    version: 2 | 3;
    attrs: ZarrJson;
    array?: ZarrArrayInfo;
}

const isRecord = (value: unknown): value is ZarrJson => typeof value === 'object' && value !== null && !Array.isArray(value);
const numbers = (value: unknown): number[] | null => (
    Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item)) ? (value as number[]) : null
);
const nameOf = (codec: unknown): string => (
    isRecord(codec) ? String(codec.id ?? codec.name ?? '?') : String(codec)
);

const V3_TYPES: Record<string, Omit<ZarrDtype, 'label'>> = {
    bool: { kind: 'bool', size: 1 },
    int8: { kind: 'int', size: 1 },
    int16: { kind: 'int', size: 2 },
    int32: { kind: 'int', size: 4 },
    int64: { kind: 'int', size: 8 },
    uint8: { kind: 'uint', size: 1 },
    uint16: { kind: 'uint', size: 2 },
    uint32: { kind: 'uint', size: 4 },
    uint64: { kind: 'uint', size: 8 },
    float16: { kind: 'float', size: 2 },
    float32: { kind: 'float', size: 4 },
    float64: { kind: 'float', size: 8 },
};

/** A numpy type string (`<f4`, `|u1`, `>i8`, `|b1`) of a v2 array. */
const parseV2Dtype = (text: string): ZarrDtype | null => {
    const found = /^([<>|=])([biuf])(\d+)$/.exec(text);
    if (!found) return null;
    const size = Number(found[3]);
    if (size !== 1 && size !== 2 && size !== 4 && size !== 8) return null;
    const kind = found[2] === 'b' ? 'bool' : found[2] === 'i' ? 'int' : found[2] === 'u' ? 'uint' : 'float';
    if (kind === 'bool' && size !== 1) return null;
    if (kind === 'float' && size === 1) return null;
    return { label: text, kind, size, little: found[1] === '>' ? false : true };
};

const keyOf = (indices: number[], separator: string, prefix: string): string => {
    const zeros = indices.map(() => '0');
    return [...(prefix ? [prefix] : []), ...zeros].join(separator) || '0';
};

const parseV2Array = (meta: ZarrJson): ZarrArrayInfo | null => {
    const shape = numbers(meta.shape);
    const chunks = numbers(meta.chunks);
    if (!shape || !chunks || shape.length !== chunks.length) return null;
    const dtypeLabel = typeof meta.dtype === 'string' ? meta.dtype : JSON.stringify(meta.dtype ?? '?');
    const dtype = typeof meta.dtype === 'string' ? parseV2Dtype(meta.dtype) : null;
    const filters = Array.isArray(meta.filters) ? meta.filters : [];
    const compressor = isRecord(meta.compressor) ? meta.compressor : null;
    const codecs = [...filters.map(nameOf), ...(compressor ? [nameOf(compressor)] : [])];
    let chunkCodec: ZarrArrayInfo['chunkCodec'];
    if (meta.order === 'F' && shape.length > 1) chunkCodec = { unsupported: 'order F' };
    else if (filters.length > 0) chunkCodec = { unsupported: nameOf(filters[0]) };
    else if (!dtype) chunkCodec = { unsupported: dtypeLabel };
    else if (!compressor) chunkCodec = { compression: 'none', little: dtype.little ?? true };
    else if (compressor.id === 'zlib') chunkCodec = { compression: 'zlib', little: dtype.little ?? true };
    else if (compressor.id === 'gzip') chunkCodec = { compression: 'gzip', little: dtype.little ?? true };
    else chunkCodec = { unsupported: nameOf(compressor) };
    const separator = meta.dimension_separator === '/' ? '/' : '.';
    return {
        shape,
        chunks,
        dtype,
        dtypeLabel,
        codecs,
        chunkCodec,
        fillValue: meta.fill_value,
        order: meta.order === 'F' ? 'F' : 'C',
        firstChunkKey: keyOf(shape, separator, ''),
    };
};

const parseV3Array = (meta: ZarrJson): ZarrArrayInfo | null => {
    const shape = numbers(meta.shape);
    if (!shape) return null;
    const grid = isRecord(meta.chunk_grid) ? meta.chunk_grid : {};
    const gridConfig = isRecord(grid.configuration) ? grid.configuration : {};
    // A grid that is not regular has no one chunk shape: the array is still described.
    const chunks = numbers(gridConfig.chunk_shape) ?? shape;
    const dtypeLabel = typeof meta.data_type === 'string' ? meta.data_type : JSON.stringify(meta.data_type ?? '?');
    const base = typeof meta.data_type === 'string' ? V3_TYPES[meta.data_type] : undefined;
    const dtype: ZarrDtype | null = base ? { ...base, label: dtypeLabel } : null;
    const codecList = Array.isArray(meta.codecs) ? meta.codecs : [];
    const codecs = codecList.map(nameOf);
    let little = true;
    let compression: 'none' | 'zlib' | 'gzip' = 'none';
    let unsupported: string | null = null;
    if (grid.name !== 'regular') unsupported = `chunk_grid:${String(grid.name ?? '?')}`;
    if (!dtype) unsupported ??= dtypeLabel;
    for (const codec of codecList) {
        const name = nameOf(codec);
        const config = isRecord(codec) && isRecord(codec.configuration) ? codec.configuration : {};
        if (name === 'bytes') little = config.endian !== 'big';
        else if (name === 'gzip') compression = 'gzip';
        else if (name === 'zlib') compression = 'zlib';
        else unsupported ??= name;
    }
    const encoding = isRecord(meta.chunk_key_encoding) ? meta.chunk_key_encoding : {};
    const encodingConfig = isRecord(encoding.configuration) ? encoding.configuration : {};
    const v2Keys = encoding.name === 'v2';
    const separator = encodingConfig.separator === '.' ? '.' : encodingConfig.separator === '/' ? '/' : (v2Keys ? '.' : '/');
    return {
        shape,
        chunks,
        dtype,
        dtypeLabel,
        codecs,
        chunkCodec: unsupported ? { unsupported } : { compression, little },
        fillValue: meta.fill_value,
        order: 'C',
        firstChunkKey: keyOf(shape, separator, v2Keys ? '' : 'c'),
        dimensionNames: Array.isArray(meta.dimension_names) ? meta.dimension_names.map((name) => String(name ?? '')) : undefined,
    };
};

/** What a folder is, from the metadata files it holds (each already parsed, or `null` when absent). */
export const parseNode = (files: { zarrJson?: unknown; zarray?: unknown; zgroup?: unknown; zattrs?: unknown }): ZarrNodeMeta | null => {
    if (isRecord(files.zarrJson)) {
        const attrs = isRecord(files.zarrJson.attributes) ? files.zarrJson.attributes : {};
        if (files.zarrJson.node_type === 'group') return { kind: 'group', version: 3, attrs };
        if (files.zarrJson.node_type === 'array') {
            const array = parseV3Array(files.zarrJson);
            return array ? { kind: 'array', version: 3, attrs, array } : null;
        }
        return null;
    }
    const attrs = isRecord(files.zattrs) ? files.zattrs : {};
    if (isRecord(files.zarray)) {
        const array = parseV2Array(files.zarray);
        return array ? { kind: 'array', version: 2, attrs, array } : null;
    }
    if (isRecord(files.zgroup)) return { kind: 'group', version: 2, attrs };
    return null;
};

const halfToNumber = (bits: number): number => {
    const sign = bits & 0x8000 ? -1 : 1;
    const exponent = (bits >> 10) & 0x1f;
    const fraction = bits & 0x3ff;
    if (exponent === 0) return sign * fraction * 2 ** -24;
    if (exponent === 31) return fraction ? Number.NaN : sign * Number.POSITIVE_INFINITY;
    return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
};

/** `count` elements of `dtype` from `bytes`. */
const readElements = (bytes: Uint8Array, dtype: ZarrDtype, little: boolean, count: number): Float64Array => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float64Array(count);
    const { kind, size } = dtype;
    for (let index = 0; index < count; index += 1) {
        const at = index * size;
        let value: number;
        if (kind === 'float') {
            value = size === 8 ? view.getFloat64(at, little) : size === 4 ? view.getFloat32(at, little) : halfToNumber(view.getUint16(at, little));
        } else if (kind === 'int') {
            value = size === 1 ? view.getInt8(at) : size === 2 ? view.getInt16(at, little) : size === 4 ? view.getInt32(at, little) : Number(view.getBigInt64(at, little));
        } else {
            value = size === 1 ? view.getUint8(at) : size === 2 ? view.getUint16(at, little) : size === 4 ? view.getUint32(at, little) : Number(view.getBigUint64(at, little));
        }
        out[index] = value;
    }
    return out;
};

/** The elements of a chunk that has the first indices of every dimension: the array's first chunk, as stored. */
export const decodeChunk = (stored: Uint8Array, info: ZarrArrayInfo): Float64Array => {
    if ('unsupported' in info.chunkCodec) throw new ZarrUnsupported(info.chunkCodec.unsupported);
    if (!info.dtype) throw new ZarrUnsupported(info.dtypeLabel);
    const elements = info.chunks.reduce((total, side) => total * side, 1);
    if (elements > CHUNK_ELEMENTS_MAX) throw new ZarrUnsupported('too-large');
    const expected = elements * info.dtype.size;
    // The buffer is the size the metadata promises: a chunk that inflates past it is refused, not grown into.
    let raw: Uint8Array;
    if (info.chunkCodec.compression === 'zlib') raw = unzlibSync(stored, { out: new Uint8Array(expected) });
    else if (info.chunkCodec.compression === 'gzip') raw = gunzipSync(stored, { out: new Uint8Array(expected) });
    else raw = stored;
    if (raw.byteLength < expected) throw new ZarrUnsupported('short-chunk');
    return readElements(raw, info.dtype, info.chunkCodec.little, elements);
};

export interface ChunkSummary {
    min: number;
    max: number;
    mean: number;
    /** Elements that are numbers (not NaN or infinite). */
    finite: number;
    total: number;
}

export const summarize = (values: Float64Array): ChunkSummary => {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let sum = 0;
    let finite = 0;
    for (const value of values) {
        if (!Number.isFinite(value)) continue;
        if (value < min) min = value;
        if (value > max) max = value;
        sum += value;
        finite += 1;
    }
    return { min: finite ? min : Number.NaN, max: finite ? max : Number.NaN, mean: finite ? sum / finite : Number.NaN, finite, total: values.length };
};

/** A colour ramp, dark blue to yellow, for `fraction` in 0..1. */
const rampColor = (fraction: number): [number, number, number] => {
    const stops: [number, number, number][] = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
    const scaled = Math.min(1, Math.max(0, fraction)) * (stops.length - 1);
    const low = Math.min(stops.length - 2, Math.floor(scaled));
    const mix = scaled - low;
    const [a, b] = [stops[low], stops[low + 1]];
    return [0, 1, 2].map((channel) => Math.round(a[channel] + (b[channel] - a[channel]) * mix)) as [number, number, number];
};

/** The first plane of a chunk (its last two dimensions) as RGBA pixels, reduced to at most `maxSide` on each side. */
export const planePixels = (values: Float64Array, chunks: number[], summary: ChunkSummary, maxSide: number): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } | null => {
    if (chunks.length < 2) return null;
    const rows = chunks[chunks.length - 2];
    const columns = chunks[chunks.length - 1];
    if (rows < 1 || columns < 1 || rows * columns > values.length) return null;
    const height = Math.min(rows, maxSide);
    const width = Math.min(columns, maxSide);
    const rgba = new Uint8ClampedArray(width * height * 4);
    const span = summary.max - summary.min || 1;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const value = values[Math.floor((y * rows) / height) * columns + Math.floor((x * columns) / width)];
            const at = (y * width + x) * 4;
            if (!Number.isFinite(value)) {
                rgba.set([128, 128, 128, 90], at);
                continue;
            }
            rgba.set([...rampColor((value - summary.min) / span), 255], at);
        }
    }
    return { width, height, rgba };
};

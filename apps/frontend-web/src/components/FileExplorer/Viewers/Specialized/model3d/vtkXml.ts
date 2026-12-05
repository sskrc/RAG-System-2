import { unzlibSync } from 'fflate';

// The XML flavour of VTK: DataArray elements in ascii, base64 ("binary", with
// or without zlib) and "appended" (raw bytes, or base64, after the "_" of an
// AppendedData element).

export interface VtkDocument {
    root: Element;
    type: string;
    version: string;
    little: boolean;
    headerBytes: 4 | 8;
    compressed: boolean;
    /** The appended section, when the file has one. */
    appended: { raw: boolean; bytes: Uint8Array; text: string } | null;
}

const ascii = (bytes: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return s;
};

const find = (bytes: Uint8Array, needle: string, from = 0): number => {
    const n = new TextEncoder().encode(needle);
    outer: for (let i = from; i + n.length <= bytes.length; i++) {
        for (let k = 0; k < n.length; k++) if (bytes[i + k] !== n[k]) continue outer;
        return i;
    }
    return -1;
};

const findLast = (bytes: Uint8Array, needle: string): number => {
    const n = new TextEncoder().encode(needle);
    outer: for (let i = bytes.length - n.length; i >= 0; i--) {
        for (let k = 0; k < n.length; k++) if (bytes[i + k] !== n[k]) continue outer;
        return i;
    }
    return -1;
};

export function parseVtkXml(bytes: Uint8Array): VtkDocument {
    let xml: string;
    let appended: VtkDocument['appended'] = null;
    const at = find(bytes, '<AppendedData');
    if (at < 0) {
        xml = new TextDecoder('utf-8').decode(bytes);
    } else {
        const tagEnd = find(bytes, '>', at);
        const tag = ascii(bytes.subarray(at, tagEnd + 1));
        const raw = /encoding\s*=\s*["']raw["']/.test(tag);
        let start = tagEnd + 1;
        while (start < bytes.length && bytes[start] !== 0x5f) start++; // "_"
        start++;
        const close = findLast(bytes, '</AppendedData>');
        const end = close >= start ? close : bytes.length;
        const body = bytes.subarray(start, end);
        appended = raw ? { raw, bytes: body, text: '' } : { raw, bytes: body, text: ascii(body).replace(/\s+/g, '') };
        const closeEnd = close >= 0 ? close + '</AppendedData>'.length : bytes.length;
        xml = new TextDecoder('utf-8').decode(bytes.subarray(0, at)) + '<AppendedData/>' + new TextDecoder('utf-8').decode(bytes.subarray(closeEnd));
    }
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length > 0 || root.localName !== 'VTKFile') {
        throw new Error('Not a VTK XML file');
    }
    return {
        root,
        type: root.getAttribute('type') ?? '',
        version: root.getAttribute('version') ?? '',
        little: (root.getAttribute('byte_order') ?? 'LittleEndian') !== 'BigEndian',
        headerBytes: root.getAttribute('header_type') === 'UInt64' ? 8 : 4,
        compressed: !!root.getAttribute('compressor'),
        appended,
    };
}

const b64 = (text: string): Uint8Array => {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};

const b64Chars = (bytes: number): number => Math.ceil(bytes / 3) * 4;

function readUint(bytes: Uint8Array, at: number, size: 4 | 8, little: boolean): number {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return size === 4 ? v.getUint32(at, little) : Number(v.getBigUint64(at, little));
}

const MAX_BLOCK_BYTES = 1024 * 1024 * 1024;

/** Where the bytes of one array come from. */
type Source = { kind: 'base64'; text: string; at: number } | { kind: 'raw'; bytes: Uint8Array; at: number };

function readBlob(doc: VtkDocument, source: Source): Uint8Array {
    const hs = doc.headerBytes;
    const raw = source.kind === 'raw';
    const bytesAt = (from: number, n: number): Uint8Array => {
        if (source.kind === 'raw') {
            if (from + n > source.bytes.length) throw new Error('VTK data is shorter than its header says');
            return source.bytes.subarray(from, from + n);
        }
        const text = source.text.slice(from, from + b64Chars(n));
        if (text.length < b64Chars(n)) throw new Error('VTK data is shorter than its header says');
        return b64(text).subarray(0, n);
    };
    const at = source.at;
    // the header is encoded as a stream of its own when it ends in "=" padding
    const dataFrom = (headerLen: number): { at: number; skip: number } => {
        if (raw) return { at: at + headerLen, skip: 0 };
        const chars = b64Chars(headerLen);
        const text = (source as { text: string }).text;
        if (headerLen % 3 === 0 || text[at + chars - 1] === '=') return { at: at + chars, skip: 0 };
        return { at, skip: headerLen };
    };
    const dataBytes = (headerLen: number, n: number): Uint8Array => {
        const d = dataFrom(headerLen);
        return d.skip > 0 ? bytesAt(d.at, d.skip + n).subarray(d.skip) : bytesAt(d.at, n);
    };
    if (!doc.compressed) {
        const n = readUint(bytesAt(at, hs), 0, hs, doc.little);
        if (n > MAX_BLOCK_BYTES) throw new Error('VTK array too large');
        return dataBytes(hs, n);
    }
    const first = bytesAt(at, 3 * hs);
    const blocks = readUint(first, 0, hs, doc.little);
    if (blocks > 1_000_000) throw new Error('Bad VTK block count');
    const blockSize = readUint(first, hs, hs, doc.little);
    const lastSize = readUint(first, 2 * hs, hs, doc.little);
    const headerLen = (3 + blocks) * hs;
    const header = bytesAt(at, headerLen);
    const sizes: number[] = [];
    for (let i = 0; i < blocks; i++) sizes.push(readUint(header, (3 + i) * hs, hs, doc.little));
    const compressedTotal = sizes.reduce((x, y) => x + y, 0);
    if (compressedTotal > MAX_BLOCK_BYTES) throw new Error('VTK array too large');
    const all = dataBytes(headerLen, compressedTotal);
    const parts: Uint8Array[] = [];
    let total = 0;
    let o = 0;
    for (let i = 0; i < blocks; i++) {
        const expected = i === blocks - 1 && lastSize > 0 ? lastSize : blockSize;
        const part = unzlibSync(all.subarray(o, o + sizes[i]), { out: new Uint8Array(expected) });
        o += sizes[i];
        parts.push(part);
        total += part.length;
    }
    const out = new Uint8Array(total);
    let w = 0;
    for (const p of parts) { out.set(p, w); w += p.length; }
    return out;
}

const TYPE_SIZE: Record<string, number> = {
    Int8: 1, UInt8: 1, Int16: 2, UInt16: 2, Int32: 4, UInt32: 4, Int64: 8, UInt64: 8, Float32: 4, Float64: 8,
};

function typed(type: string, bytes: Uint8Array, little: boolean): Float64Array {
    const size = TYPE_SIZE[type];
    if (!size) throw new Error(`Unsupported VTK type ${type}`);
    const n = Math.floor(bytes.length / size);
    const out = new Float64Array(n);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    switch (type) {
        case 'Int8': for (let i = 0; i < n; i++) out[i] = v.getInt8(i); break;
        case 'UInt8': for (let i = 0; i < n; i++) out[i] = bytes[i]; break;
        case 'Int16': for (let i = 0; i < n; i++) out[i] = v.getInt16(i * 2, little); break;
        case 'UInt16': for (let i = 0; i < n; i++) out[i] = v.getUint16(i * 2, little); break;
        case 'Int32': for (let i = 0; i < n; i++) out[i] = v.getInt32(i * 4, little); break;
        case 'UInt32': for (let i = 0; i < n; i++) out[i] = v.getUint32(i * 4, little); break;
        case 'Int64': for (let i = 0; i < n; i++) out[i] = Number(v.getBigInt64(i * 8, little)); break;
        case 'UInt64': for (let i = 0; i < n; i++) out[i] = Number(v.getBigUint64(i * 8, little)); break;
        case 'Float32': for (let i = 0; i < n; i++) out[i] = v.getFloat32(i * 4, little); break;
        default: for (let i = 0; i < n; i++) out[i] = v.getFloat64(i * 8, little);
    }
    return out;
}

export interface VtkArray {
    name: string;
    components: number;
    values: Float64Array;
}

/** The numbers of a DataArray element (always as doubles; the file's own type decides the reading). */
export function readDataArray(doc: VtkDocument, el: Element): VtkArray {
    const type = el.getAttribute('type') ?? 'Float32';
    const format = el.getAttribute('format') ?? 'ascii';
    const name = el.getAttribute('Name') ?? '';
    const components = Math.max(1, Number(el.getAttribute('NumberOfComponents') ?? '1') || 1);
    let values: Float64Array;
    if (format === 'ascii') {
        const text = el.textContent ?? '';
        const parts = text.trim().length === 0 ? [] : text.trim().split(/\s+/);
        values = new Float64Array(parts.length);
        for (let i = 0; i < parts.length; i++) values[i] = Number(parts[i]);
    } else if (format === 'binary') {
        const text = (el.textContent ?? '').replace(/\s+/g, '');
        values = typed(type, readBlob(doc, { kind: 'base64', text, at: 0 }), doc.little);
    } else if (format === 'appended') {
        if (!doc.appended) throw new Error('The file has no AppendedData');
        const offset = Number(el.getAttribute('offset') ?? '0');
        const source: Source = doc.appended.raw
            ? { kind: 'raw', bytes: doc.appended.bytes, at: offset }
            : { kind: 'base64', text: doc.appended.text, at: offset };
        values = typed(type, readBlob(doc, source), doc.little);
    } else {
        throw new Error(`Unsupported DataArray format ${format}`);
    }
    return { name, components, values };
}

/** The DataArray children of a container such as PointData, by name. */
export function arraysOf(doc: VtkDocument, container: Element | null): VtkArray[] {
    if (!container) return [];
    const out: VtkArray[] = [];
    for (const child of Array.from(container.children)) {
        if (child.localName === 'DataArray') out.push(readDataArray(doc, child));
    }
    return out;
}


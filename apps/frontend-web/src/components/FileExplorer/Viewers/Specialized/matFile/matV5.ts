/**
 * A reader for MATLAB Level 5 MAT-files (`.mat`, `.set` of EEGLAB, `.nirs` of
 * Homer): the 128-byte text header, then data elements, each either stored
 * plainly (miMATRIX) or deflated (miCOMPRESSED, a zlib stream holding one
 * miMATRIX). Numeric arrays, char arrays, cells, structs and objects are read;
 * sparse arrays, function handles and MCOS objects (tables, strings) come back
 * as `opaque` with their class name. HDF5-based v7.3 files are not read: they
 * start with "MATLAB 7.3 MAT-file" and `isMatV5` says no.
 *
 * Values are column-major as MATLAB stores them: element (r, c) of an R-row
 * array is at index `c * R + r`.
 */

import { Unzlib } from 'fflate';

export type MatNumArray =
    | Float64Array | Float32Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array;

export interface MatNumeric {
    kind: 'numeric';
    /** `double`, `single`, `int8` ... `uint64`, `logical` */
    cls: string;
    dims: number[];
    re: MatNumArray;
    /** Imaginary part of a complex array. */
    im?: MatNumArray;
}
export interface MatChar {
    kind: 'char';
    dims: number[];
    /** One string per row. */
    rows: string[];
}
export interface MatCell {
    kind: 'cell';
    dims: number[];
    cells: MatValue[];
}
export interface MatStruct {
    kind: 'struct';
    dims: number[];
    /** The class name of an object, '' for a plain struct. */
    className: string;
    fields: string[];
    /** `elements[i][f]` is field f of struct element i. */
    elements: MatValue[][];
}
export interface MatOpaque {
    kind: 'opaque';
    cls: string;
    dims: number[];
}
export type MatValue = MatNumeric | MatChar | MatCell | MatStruct | MatOpaque;

export interface MatVariable {
    name: string;
    value: MatValue;
}

export interface MatFile {
    /** The 116-byte description text of the header. */
    description: string;
    variables: MatVariable[];
    /** Variables that could not be read (cut short, too large, malformed). */
    skipped: string[];
}

const MAX_INFLATED = 768 * 1024 * 1024;
const MAX_DEPTH = 24;
const MAX_ELEMENTS = 2_000_000;

const MI_INT8 = 1, MI_UINT8 = 2, MI_INT16 = 3, MI_UINT16 = 4, MI_INT32 = 5, MI_UINT32 = 6, MI_SINGLE = 7;
const MI_DOUBLE = 9, MI_INT64 = 12, MI_UINT64 = 13, MI_MATRIX = 14, MI_COMPRESSED = 15, MI_UTF8 = 16, MI_UTF16 = 17;

const CLASS_NAMES: Record<number, string> = {
    1: 'cell', 2: 'struct', 3: 'object', 4: 'char', 5: 'sparse', 6: 'double', 7: 'single',
    8: 'int8', 9: 'uint8', 10: 'int16', 11: 'uint16', 12: 'int32', 13: 'uint32', 14: 'int64', 15: 'uint64',
    16: 'function_handle', 17: 'opaque', 18: 'object',
};

const ascii = new TextDecoder('latin1');

/** The head of a Level 5 MAT-file (not HDF5-based v7.3). */
export function isMatV5(head: Uint8Array): boolean {
    if (head.length < 128) return false;
    const text = ascii.decode(head.subarray(0, 19));
    return text === 'MATLAB 5.0 MAT-file';
}

class Cut extends Error {}

interface Tag { type: number; size: number; start: number; next: number }

class Reader {
    readonly view: DataView;
    constructor(readonly buf: Uint8Array, readonly le: boolean) {
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    tag(p: number, end: number): Tag {
        if (p + 8 > end) throw new Cut('tag');
        const w = this.view.getUint32(p, this.le);
        if (w >>> 16) { // small data element: size in the high half, type in the low
            const size = w >>> 16;
            if (size > 4) throw new Error('bad small element');
            return { type: w & 0xffff, size, start: p + 4, next: p + 8 };
        }
        const size = this.view.getUint32(p + 4, this.le);
        const start = p + 8;
        if (start + size > end) throw new Cut('element');
        const padded = w === MI_MATRIX || w === MI_COMPRESSED ? size : (size + 7) & ~7;
        return { type: w, size, start, next: Math.min(end, start + padded) };
    }

    numbers(t: Tag): MatNumArray {
        const { type, size, start } = t;
        const sizes: Record<number, number> = {
            [MI_INT8]: 1, [MI_UINT8]: 1, [MI_UTF8]: 1, [MI_INT16]: 2, [MI_UINT16]: 2, [MI_UTF16]: 2,
            [MI_INT32]: 4, [MI_UINT32]: 4, [MI_SINGLE]: 4, [MI_DOUBLE]: 8, [MI_INT64]: 8, [MI_UINT64]: 8,
        };
        const w = sizes[type];
        if (!w) throw new Error(`data type ${type}`);
        const n = Math.floor(size / w);
        const v = this.view;
        const copy = (len: number) => this.buf.slice(start, start + len).buffer;
        const native = this.le === littleEndianHost;
        if (w === 1) {
            const b = this.buf.slice(start, start + n);
            return type === MI_INT8 ? new Int8Array(b.buffer) : b;
        }
        if (native && type !== MI_INT64 && type !== MI_UINT64) {
            const b = copy(n * w);
            switch (type) {
                case MI_INT16: return new Int16Array(b);
                case MI_UINT16: case MI_UTF16: return new Uint16Array(b);
                case MI_INT32: return new Int32Array(b);
                case MI_UINT32: return new Uint32Array(b);
                case MI_SINGLE: return new Float32Array(b);
                default: return new Float64Array(b);
            }
        }
        // Byte-swapped file, or 64-bit integers: go through the DataView.
        const out = type === MI_SINGLE ? new Float32Array(n) : new Float64Array(n);
        const o = out as Float64Array;
        for (let i = 0; i < n; i++) {
            const p = start + i * w;
            switch (type) {
                case MI_INT16: o[i] = v.getInt16(p, this.le); break;
                case MI_UINT16: case MI_UTF16: o[i] = v.getUint16(p, this.le); break;
                case MI_INT32: o[i] = v.getInt32(p, this.le); break;
                case MI_UINT32: o[i] = v.getUint32(p, this.le); break;
                case MI_SINGLE: o[i] = v.getFloat32(p, this.le); break;
                case MI_DOUBLE: o[i] = v.getFloat64(p, this.le); break;
                case MI_INT64: o[i] = Number(v.getBigInt64(p, this.le)); break;
                default: o[i] = Number(v.getBigUint64(p, this.le)); break;
            }
        }
        return out;
    }

    ints(t: Tag): number[] {
        return Array.from(this.numbers(t), Number);
    }

    text(t: Tag): string {
        return ascii.decode(this.buf.subarray(t.start, t.start + t.size));
    }
}

const littleEndianHost = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

const utf8 = new TextDecoder('utf-8');

function charRows(r: Reader, t: Tag, dims: number[]): string[] {
    const rows = dims[0] ?? 0;
    const cols = dims.slice(1).reduce((a, b) => a * b, 1);
    let codes: ArrayLike<number>;
    if (t.type === MI_UTF8) {
        const s = utf8.decode(r.buf.subarray(t.start, t.start + t.size));
        return rows <= 1 ? [s] : s.match(new RegExp(`.{1,${Math.ceil(s.length / rows)}}`, 'gs')) ?? [s];
    }
    if (t.type === MI_UINT8 || t.type === MI_INT8) {
        const b = r.buf.subarray(t.start, t.start + t.size);
        codes = b;
    } else {
        codes = r.numbers(t);
    }
    const out: string[] = [];
    for (let i = 0; i < rows; i++) {
        let s = '';
        for (let j = 0; j < cols; j++) {
            const c = codes[j * rows + i];
            if (c === undefined) break;
            s += String.fromCharCode(c);
        }
        out.push(s.replace(/\0+$/, ''));
    }
    return out;
}

const countOf = (dims: number[]): number => dims.reduce((a, b) => a * b, 1);

function readMatrix(r: Reader, start: number, end: number, depth: number): { name: string; value: MatValue } {
    if (depth > MAX_DEPTH) throw new Error('nested too deep');
    // A field left empty is written as a matrix element of zero bytes.
    if (end - start < 8) return { name: '', value: { kind: 'numeric', cls: 'double', dims: [0, 0], re: new Float64Array(0) } };
    const flagsTag = r.tag(start, end);
    const flags = r.view.getUint32(flagsTag.start, r.le);
    const classId = flags & 0xff;
    const complex = (flags & 0x0800) !== 0;
    const logical = (flags & 0x0200) !== 0;
    const cls = CLASS_NAMES[classId] ?? `class${classId}`;
    const dimTag = r.tag(flagsTag.next, end);
    const dims = r.ints(dimTag);
    const nameTag = r.tag(dimTag.next, end);
    const name = r.text(nameTag);
    let p = nameTag.next;
    const count = countOf(dims);
    if (!Number.isFinite(count) || count < 0 || count > 4e9) throw new Error('dimensions');

    if (classId >= 6 && classId <= 15) {
        const re = r.tag(p, end);
        const reArr = r.numbers(re);
        let im: MatNumArray | undefined;
        if (complex) im = r.numbers(r.tag(re.next, end));
        return { name, value: { kind: 'numeric', cls: logical ? 'logical' : cls, dims, re: reArr, im } };
    }
    if (classId === 4) {
        const data = r.tag(p, end);
        return { name, value: { kind: 'char', dims, rows: charRows(r, data, dims) } };
    }
    if (classId === 1) {
        if (count > MAX_ELEMENTS) throw new Error('too many cells');
        const cells: MatValue[] = [];
        for (let i = 0; i < count; i++) {
            const t = r.tag(p, end);
            cells.push(readMatrix(r, t.start, t.start + t.size, depth + 1).value);
            p = t.next;
        }
        return { name, value: { kind: 'cell', dims, cells } };
    }
    if (classId === 2 || classId === 3) {
        let className = '';
        if (classId === 3) {
            const c = r.tag(p, end);
            className = r.text(c);
            p = c.next;
        }
        const lenTag = r.tag(p, end);
        const fieldLen = r.ints(lenTag)[0] ?? 0;
        const namesTag = r.tag(lenTag.next, end);
        p = namesTag.next;
        const fields: string[] = [];
        if (fieldLen > 0) {
            for (let i = 0; i + fieldLen <= namesTag.size; i += fieldLen) {
                fields.push(ascii.decode(r.buf.subarray(namesTag.start + i, namesTag.start + i + fieldLen)).replace(/\0.*$/s, ''));
            }
        }
        if (count * fields.length > MAX_ELEMENTS) throw new Error('too many fields');
        const elements: MatValue[][] = [];
        for (let i = 0; i < count; i++) {
            const row: MatValue[] = [];
            for (let f = 0; f < fields.length; f++) {
                const t = r.tag(p, end);
                row.push(readMatrix(r, t.start, t.start + t.size, depth + 1).value);
                p = t.next;
            }
            elements.push(row);
        }
        return { name, value: { kind: 'struct', dims, className, fields, elements } };
    }
    return { name, value: { kind: 'opaque', cls, dims } };
}

function inflate(data: Uint8Array): Uint8Array {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const z = new Unzlib((chunk) => {
        total += chunk.length;
        if (total > MAX_INFLATED) throw new Error('too large');
        chunks.push(chunk);
    });
    z.push(data, true);
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}

/** Read every top-level variable; one that fails is listed in `skipped` and the rest still come back. */
export function readMatV5(bytes: Uint8Array): MatFile {
    if (!isMatV5(bytes)) throw new Error('not a Level 5 MAT-file');
    const le = !(bytes[126] === 0x4d && bytes[127] === 0x49);
    const description = ascii.decode(bytes.subarray(0, 116)).replace(/[\0\s]+$/, '');
    const r = new Reader(bytes, le);
    const variables: MatVariable[] = [];
    const skipped: string[] = [];
    let p = 128;
    while (p + 8 <= bytes.length) {
        let t: Tag;
        try {
            t = r.tag(p, bytes.length);
        } catch {
            skipped.push('(cut short)');
            break;
        }
        try {
            if (t.type === MI_COMPRESSED) {
                const inner = new Reader(inflate(bytes.subarray(t.start, t.start + t.size)), le);
                const it = inner.tag(0, inner.buf.length);
                if (it.type !== MI_MATRIX) throw new Error('not a matrix');
                variables.push(readMatrix(inner, it.start, it.start + it.size, 0));
            } else if (t.type === MI_MATRIX) {
                variables.push(readMatrix(r, t.start, t.start + t.size, 0));
            }
        } catch (e) {
            skipped.push(e instanceof Cut ? '(cut short)' : e instanceof Error ? e.message : String(e));
        }
        p = t.next;
    }
    return { description, variables, skipped };
}

// ───────────────────────── access helpers ─────────────────────────

/** Field `name` of the first element of a struct, or undefined. */
export function structField(v: MatValue | undefined, name: string, element = 0): MatValue | undefined {
    if (!v || v.kind !== 'struct') return undefined;
    const f = v.fields.indexOf(name);
    return f < 0 ? undefined : v.elements[element]?.[f];
}

/** A number out of a numeric value (the first element). */
export function matNumber(v: MatValue | undefined): number | undefined {
    if (!v || v.kind !== 'numeric' || v.re.length === 0) return undefined;
    return v.re[0];
}

/** A string out of a char value (the rows joined with a space). */
export function matText(v: MatValue | undefined): string | undefined {
    if (!v || v.kind !== 'char') return undefined;
    return v.rows.join(' ').trim();
}

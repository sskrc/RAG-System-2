// Apache ORC (.orc): stripes of column streams, a footer and a postscript at the
// end of the file. Read: the top-level columns of the root struct when they are
// boolean, integer, float, string, binary, date, timestamp or decimal, with the
// run-length encodings v1 and v2 and the codecs none, zlib, snappy, lz4 and zstd.
// Nested columns (list, map, struct, union) are listed but not decoded; integers
// beyond 2^53 lose their low bits. Timestamps are shown in UTC.

import { inflateSync } from 'fflate';
import { decompress as zstdDecompress } from 'fzstd';
import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, decodeText, emptyTable, viewOf } from './model';
import { snappyDecompress } from './snappy';

// ───────────────────────── protobuf ─────────────────────────

type Msg = Map<number, Array<number | Uint8Array>>;

function proto(buf: Uint8Array): Msg {
    const out: Msg = new Map();
    let p = 0;
    const varint = (): number => {
        let v = 0, mul = 1;
        for (let i = 0; i < 10; i++) {
            if (p >= buf.length) throw new DataFormatError('truncated');
            const b = buf[p++];
            v += (b & 0x7f) * mul;
            if (!(b & 0x80)) return v;
            mul *= 128;
        }
        throw new DataFormatError('badVarint');
    };
    while (p < buf.length) {
        const key = varint();
        const n = Math.floor(key / 8), wire = key % 8;
        let val: number | Uint8Array;
        if (wire === 0) val = varint();
        else if (wire === 2) { const len = varint(); if (p + len > buf.length) throw new DataFormatError('truncated'); val = buf.subarray(p, p + len); p += len; }
        else if (wire === 1) { val = buf.subarray(p, p + 8); p += 8; }
        else if (wire === 5) { val = buf.subarray(p, p + 4); p += 4; }
        else throw new DataFormatError('badVarint');
        const list = out.get(n);
        if (list) list.push(val); else out.set(n, [val]);
    }
    return out;
}

const num = (m: Msg, n: number, dflt = 0): number => { const v = m.get(n)?.[0]; return typeof v === 'number' ? v : dflt; };
const subs = (m: Msg, n: number): Msg[] => (m.get(n) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array).map(proto);
const strs = (m: Msg, n: number): string[] => (m.get(n) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array).map(v => decodeText(v));
/** A repeated varint field, packed or not. */
function ints(m: Msg, n: number): number[] {
    const out: number[] = [];
    for (const v of m.get(n) ?? []) {
        if (typeof v === 'number') out.push(v);
        else { const sub = new Uint8Array(v); let cur = 0, mul = 1; for (const b of sub) { cur += (b & 0x7f) * mul; if (b & 0x80) mul *= 128; else { out.push(cur); cur = 0; mul = 1; } } }
    }
    return out;
}

// ───────────────────────── compression ─────────────────────────

const CODECS = ['none', 'zlib', 'snappy', 'lzo', 'lz4', 'zstd'];

function lz4Block(src: Uint8Array, size: number): Uint8Array {
    const out = new Uint8Array(size);
    let i = 0, o = 0;
    while (i < src.length) {
        const token = src[i++];
        let lit = token >> 4;
        if (lit === 15) { let b; do { b = src[i++]; lit += b; } while (b === 255); }
        if (o + lit > size || i + lit > src.length) throw new DataFormatError('badLz4');
        out.set(src.subarray(i, i + lit), o); i += lit; o += lit;
        if (i >= src.length) break;
        const off = src[i] | (src[i + 1] << 8); i += 2;
        let len = token & 15;
        if (len === 15) { let b; do { b = src[i++]; len += b; } while (b === 255); }
        len += 4;
        if (off === 0 || off > o || o + len > size) throw new DataFormatError('badLz4');
        for (let k = 0; k < len; k++, o++) out[o] = out[o - off];
    }
    return out.subarray(0, o);
}

/** A stream cut in compression blocks: a 3-byte header (length << 1 | stored), then the block. */
function decompress(codec: number, block: number, data: Uint8Array): Uint8Array {
    if (codec === 0) return data;
    if (codec === 3) throw new DataFormatError('codecLzo');
    const parts: Uint8Array[] = [];
    let p = 0, total = 0;
    while (p + 3 <= data.length) {
        const h = data[p] | (data[p + 1] << 8) | (data[p + 2] << 16);
        const len = h >> 1;
        p += 3;
        if (p + len > data.length) throw new DataFormatError('truncated');
        const chunk = data.subarray(p, p + len);
        p += len;
        let plain: Uint8Array;
        if (h & 1) plain = chunk;
        else if (codec === 1) plain = inflateSync(chunk);
        else if (codec === 2) plain = snappyDecompress(chunk);
        else if (codec === 4) plain = lz4Block(chunk, block);
        else plain = zstdDecompress(chunk);
        parts.push(plain);
        total += plain.length;
        if (total > 1 << 30) throw new DataFormatError('tooBig');
    }
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(total);
    let o = 0;
    for (const part of parts) { out.set(part, o); o += part.length; }
    return out;
}

// ───────────────────────── run-length decoding ─────────────────────────

class Bytes {
    pos = 0;
    constructor(readonly b: Uint8Array) {}
    get done() { return this.pos >= this.b.length; }
    u8(): number { if (this.pos >= this.b.length) throw new DataFormatError('truncated'); return this.b[this.pos++]; }
    varint(): number { let v = 0, mul = 1; for (;;) { const b = this.u8(); v += (b & 0x7f) * mul; if (!(b & 0x80)) return v; mul *= 128; if (mul > 2 ** 70) throw new DataFormatError('badVarint'); } }
    be(n: number): number { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + this.u8(); return v; }
}

const zigzag = (v: number): number => (v % 2 === 0 ? v / 2 : -(v + 1) / 2);

function byteRle(r: Bytes, count: number): Uint8Array {
    const out = new Uint8Array(count);
    let o = 0;
    while (o < count) {
        const h = r.u8();
        if (h < 128) { const v = r.u8(); for (let i = 0, n = Math.min(h + 3, count - o); i < n; i++) out[o++] = v; }
        else for (let i = 0, n = 256 - h; i < n; i++) { const v = r.u8(); if (o < count) out[o++] = v; }
    }
    return out;
}

function boolRle(r: Bytes, count: number): Uint8Array {
    const bytes = byteRle(r, Math.ceil(count / 8));
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
    return out;
}

function intRleV1(r: Bytes, count: number, signed: boolean): number[] {
    const out: number[] = [];
    const one = (): number => (signed ? zigzag(r.varint()) : r.varint());
    while (out.length < count) {
        const h = r.u8();
        if (h < 128) {
            const delta = (r.u8() << 24) >> 24;
            const base = one();
            for (let i = 0, n = h + 3; i < n && out.length < count; i++) out.push(base + i * delta);
        } else for (let i = 0, n = 256 - h; i < n && out.length < count; i++) out.push(one());
    }
    return out;
}

const WIDTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 40, 48, 56, 64];
const closest = (n: number): number => WIDTHS.find(w => w >= Math.max(n, 1)) ?? 64;

/** `n` values of `width` bits, most significant bit first. */
function unpack(r: Bytes, n: number, width: number): number[] {
    const out: number[] = new Array(n);
    let acc = 0, bits = 0;
    for (let i = 0; i < n; i++) {
        let v = 0;
        let need = width;
        while (need > 0) {
            if (bits === 0) { acc = r.u8(); bits = 8; }
            const take = Math.min(bits, need);
            v = v * 2 ** take + ((acc >> (bits - take)) & ((1 << take) - 1));
            bits -= take;
            need -= take;
        }
        out[i] = v;
    }
    return out;
}

function intRleV2(r: Bytes, count: number, signed: boolean): number[] {
    const out: number[] = [];
    const sign = (v: number): number => (signed ? zigzag(v) : v);
    while (out.length < count) {
        const b = r.u8();
        const kind = b >> 6;
        if (kind === 0) {
            const width = ((b >> 3) & 7) + 1, n = (b & 7) + 3;
            const v = sign(r.be(width));
            for (let i = 0; i < n; i++) out.push(v);
        } else if (kind === 1) {
            const width = WIDTHS[(b >> 1) & 31], n = (((b & 1) << 8) | r.u8()) + 1;
            for (const v of unpack(r, n, width)) out.push(sign(v));
        } else if (kind === 2) {
            const width = WIDTHS[(b >> 1) & 31], n = (((b & 1) << 8) | r.u8()) + 1;
            const b2 = r.u8(), b3 = r.u8();
            const baseBytes = (b2 >> 5) + 1, patchWidth = WIDTHS[b2 & 31], gapWidth = (b3 >> 5) + 1, patches = b3 & 31;
            let base = r.be(baseBytes);
            const msb = 2 ** (baseBytes * 8 - 1);
            if (base >= msb) base = -(base - msb);
            const vals = unpack(r, n, width);
            const entries = unpack(r, patches, closest(gapWidth + patchWidth));
            let at = 0;
            for (const e of entries) {
                const gap = Math.floor(e / 2 ** patchWidth), patch = e % 2 ** patchWidth;
                at += gap;
                if (patch !== 0 && at < n) vals[at] += patch * 2 ** width;
            }
            for (const v of vals) out.push(base + v);
        } else {
            const code = (b >> 1) & 31, n = (((b & 1) << 8) | r.u8()) + 1;
            let first = r.varint();
            first = sign(first);
            const delta = zigzag(r.varint());
            out.push(first);
            if (code === 0) { for (let i = 1; i < n; i++) out.push(first + i * delta); continue; }
            let prev = first + delta;
            out.push(prev);
            for (const d of unpack(r, n - 2, WIDTHS[code])) { prev += delta < 0 ? -d : d; out.push(prev); }
        }
    }
    return out.slice(0, count);
}

// ───────────────────────── file ─────────────────────────

const K = { BOOLEAN: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6, STRING: 7, BINARY: 8, TIMESTAMP: 9, STRUCT: 12, DECIMAL: 14, DATE: 15, VARCHAR: 16, CHAR: 17, INSTANT: 18 };
const KIND_NAMES = ['boolean', 'tinyint', 'smallint', 'int', 'bigint', 'float', 'double', 'string', 'binary', 'timestamp', 'array', 'map', 'struct', 'uniontype', 'decimal', 'date', 'varchar', 'char', 'timestamp with local time zone'];
const READABLE = new Set([K.BOOLEAN, K.BYTE, K.SHORT, K.INT, K.LONG, K.FLOAT, K.DOUBLE, K.STRING, K.BINARY, K.TIMESTAMP, K.DECIMAL, K.DATE, K.VARCHAR, K.CHAR, K.INSTANT]);
const ORC_EPOCH_S = 1420070400; // 2015-01-01
const MAX_STREAM_BYTES = 256 * 1024 * 1024;

interface TypeInfo { kind: number; subtypes: number[]; names: string[]; precision: number; scale: number; max: number }

interface StripeStreams { present: Uint8Array | null; data: Uint8Array | null; length: Uint8Array | null; dict: Uint8Array | null; secondary: Uint8Array | null; encoding: number; dictSize: number }

function decodeColumn(t: TypeInfo, s: StripeStreams, rows: number): DataCell[] {
    const v2 = s.encoding === 2 || s.encoding === 3;
    const rle = (b: Uint8Array | null, n: number, signed: boolean): number[] => (b ? (v2 ? intRleV2 : intRleV1)(new Bytes(b), n, signed) : []);
    const present = s.present ? boolRle(new Bytes(s.present), rows) : null;
    let n = rows;
    if (present) { n = 0; for (const p of present) n += p; }
    let values: DataCell[] = [];
    switch (t.kind) {
        case K.BOOLEAN: values = s.data ? Array.from(boolRle(new Bytes(s.data), n), v => v === 1) : []; break;
        case K.BYTE: values = s.data ? Array.from(byteRle(new Bytes(s.data), n), v => (v << 24) >> 24) : []; break;
        case K.SHORT: case K.INT: case K.LONG: values = rle(s.data, n, true); break;
        case K.FLOAT: case K.DOUBLE: {
            if (!s.data) break;
            const w = t.kind === K.FLOAT ? 4 : 8, dv = viewOf(s.data);
            for (let i = 0; i < n && (i + 1) * w <= s.data.length; i++) values.push(w === 4 ? dv.getFloat32(i * w, true) : dv.getFloat64(i * w, true));
            break;
        }
        case K.STRING: case K.VARCHAR: case K.CHAR: case K.BINARY: {
            const text = t.kind !== K.BINARY;
            const cut = (blob: Uint8Array, lens: number[]): DataCell[] => {
                const out: DataCell[] = [];
                let p = 0;
                for (const l of lens) { const part = blob.subarray(p, p + l); out.push(text ? decodeText(part) : part.slice()); p += l; }
                return out;
            };
            if (s.encoding === 1 || s.encoding === 3) {
                const dict = s.dict && s.length ? cut(s.dict, rle(s.length, s.dictSize, false)) : [];
                values = rle(s.data, n, false).map(i => dict[i] ?? null);
            } else values = s.data ? cut(s.data, rle(s.length, n, false)) : [];
            break;
        }
        case K.DATE: values = rle(s.data, n, true).map(d => new Date(d * 86400000)); break;
        case K.TIMESTAMP: case K.INSTANT: {
            const secs = rle(s.data, n, true), nanos = rle(s.secondary, n, false);
            values = secs.map((sec, i) => {
                let ns = nanos[i] ?? 0;
                const z = ns % 8;
                ns = Math.floor(ns / 8);
                if (z !== 0) ns *= 10 ** (z + 1);
                const whole = sec + ORC_EPOCH_S;
                // ORC rounds toward zero for pre-1970 times with a fraction.
                return new Date(whole * 1000 + (whole < 0 && ns > 999999 ? -1000 : 0) + Math.floor(ns / 1e6));
            });
            break;
        }
        case K.DECIMAL: {
            if (!s.data) break;
            const r = new Bytes(s.data);
            const scales = rle(s.secondary, n, true);
            for (let i = 0; i < n && !r.done; i++) {
                let big = 0n, shift = 0n;
                for (;;) { const b = r.u8(); big |= BigInt(b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7n; }
                const unscaled = big & 1n ? -((big + 1n) >> 1n) : big >> 1n;
                const scale = scales[i] ?? t.scale;
                const digits = (unscaled < 0n ? -unscaled : unscaled).toString().padStart(scale + 1, '0');
                values.push(`${unscaled < 0n ? '-' : ''}${scale > 0 ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits}`);
            }
            break;
        }
        default: break;
    }
    if (!present) return values;
    const out: DataCell[] = new Array(rows);
    let k = 0;
    for (let i = 0; i < rows; i++) out[i] = present[i] ? values[k++] ?? null : null;
    return out;
}

export function parseOrc(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (bytes.length < 16 || decodeText(bytes.subarray(0, 3)) !== 'ORC') throw new DataFormatError('notOrc');
    const psLen = bytes[bytes.length - 1];
    if (psLen + 1 > bytes.length) throw new DataFormatError('truncated');
    const ps = proto(bytes.subarray(bytes.length - 1 - psLen, bytes.length - 1));
    const codec = num(ps, 2), block = num(ps, 3, 262144);
    if (codec > 5) throw new DataFormatError('unsupportedCodec');
    const footerLen = num(ps, 1);
    const footerEnd = bytes.length - 1 - psLen;
    if (footerLen > footerEnd) throw new DataFormatError('truncated');
    const footer = proto(decompress(codec, block, bytes.subarray(footerEnd - footerLen, footerEnd)));
    const types: TypeInfo[] = subs(footer, 4).map(m => ({ kind: num(m, 1), subtypes: ints(m, 2), names: strs(m, 3), precision: num(m, 5), scale: num(m, 6), max: num(m, 4) }));
    const root = types[0];
    if (!root || root.kind !== K.STRUCT) throw new DataFormatError('notStruct');
    const total = num(footer, 6);

    const columns: DataColumn[] = [];
    const ids: number[] = [];
    root.subtypes.slice(0, MAX_COLUMNS).forEach((id, i) => {
        const t = types[id];
        if (!t) return;
        const nameOf = KIND_NAMES[t.kind] ?? `kind ${t.kind}`;
        const type = t.kind === K.DECIMAL ? `decimal(${t.precision},${t.scale})` : t.max && (t.kind === K.VARCHAR || t.kind === K.CHAR) ? `${nameOf}(${t.max})` : nameOf;
        columns.push({ name: root.names[i] ?? `col${i}`, type, kind: t.kind === K.DATE ? 'date' : t.kind === K.TIMESTAMP || t.kind === K.INSTANT ? 'datetime' : undefined });
        ids.push(id);
    });

    const table = emptyTable('orc');
    table.columns = columns;
    table.totalRows = total;
    table.meta.push(['compression', CODECS[codec] ?? String(codec)], ['stripes', String(subs(footer, 3).length)]);
    if (columns.some((_, i) => !READABLE.has(types[ids[i]].kind))) table.warnings.push('nestedColumns');

    for (const st of subs(footer, 3)) {
        if (table.rows.length >= opts.maxRows) { table.truncated = true; break; }
        const offset = num(st, 1), indexLen = num(st, 2), dataLen = num(st, 3), footLen = num(st, 4), rows = num(st, 5);
        if (offset + indexLen + dataLen + footLen > bytes.length) { table.warnings.push('truncated'); break; }
        if (dataLen > MAX_STREAM_BYTES) { table.warnings.push('tooBig'); break; }
        const sf = proto(decompress(codec, block, bytes.subarray(offset + indexLen + dataLen, offset + indexLen + dataLen + footLen)));
        const encodings = subs(sf, 2).map(m => ({ kind: num(m, 1), dict: num(m, 2) }));
        const per = new Map<number, StripeStreams>();
        let at = offset;
        for (const sm of subs(sf, 1)) {
            const kind = num(sm, 1), col = num(sm, 2), len = num(sm, 3);
            const start = at;
            at += len;
            if (kind > 5) continue;
            let s = per.get(col);
            if (!s) { s = { present: null, data: null, length: null, dict: null, secondary: null, encoding: encodings[col]?.kind ?? 0, dictSize: encodings[col]?.dict ?? 0 }; per.set(col, s); }
            const plain = decompress(codec, block, bytes.subarray(start, start + len));
            if (kind === 0) s.present = plain; else if (kind === 1) s.data = plain; else if (kind === 2) s.length = plain;
            else if (kind === 3) s.dict = plain; else if (kind === 5) s.secondary = plain;
        }
        const take = Math.min(rows, opts.maxRows - table.rows.length);
        const cols = ids.map(id => {
            const t = types[id], s = per.get(id);
            if (!READABLE.has(t.kind) || !s) return new Array<DataCell>(rows).fill(undefined);
            return decodeColumn(t, s, rows);
        });
        for (let r = 0; r < take; r++) table.rows.push(cols.map((c, ci) => (READABLE.has(types[ids[ci]].kind) ? c[r] ?? null : '…')));
        if (take < rows) table.truncated = true;
    }
    return table;
}

// BSON (.bson): one document, or the concatenated documents of a mongodump file.

import { BinaryJsonError, ByteReader, Special, newRecord } from './common';
import { hex } from '../dataTable/model';

function readBsonDocument(r: ByteReader, depth: number, asArray = false): unknown {
    r.node(depth);
    const start = r.pos;
    const size = r.i32(true);
    if (size < 5 || start + size > r.buf.length) throw new BinaryJsonError('truncated');
    const end = start + size;
    const out: Record<string, unknown> = newRecord();
    const list: unknown[] = [];
    while (r.pos < end - 1) {
        const type = r.u8();
        const nameStart = r.pos;
        let nameEnd = nameStart;
        while (nameEnd < end && r.buf[nameEnd] !== 0) nameEnd++;
        if (nameEnd >= end) throw new BinaryJsonError('truncated');
        const name = new TextDecoder('utf-8').decode(r.buf.subarray(nameStart, nameEnd));
        r.pos = nameEnd + 1;
        const value = readValue(r, type, depth);
        if (asArray) list.push(value); else out[name] = value;
    }
    if (r.u8() !== 0) throw new BinaryJsonError('badByte');
    return asArray ? list : out;
}

const cstring = (r: ByteReader): string => {
    let end = r.pos;
    while (end < r.buf.length && r.buf[end] !== 0) end++;
    if (end >= r.buf.length) throw new BinaryJsonError('truncated');
    const s = new TextDecoder('utf-8').decode(r.buf.subarray(r.pos, end));
    r.pos = end + 1;
    return s;
};

const string = (r: ByteReader): string => {
    const n = r.i32(true);
    if (n < 1) throw new BinaryJsonError('badCount');
    const s = r.text(n - 1);
    r.u8();
    return s;
};

function readValue(r: ByteReader, type: number, depth: number): unknown {
    switch (type) {
        case 0x01: return r.f64(true);
        case 0x02: return string(r);
        case 0x03: return readBsonDocument(r, depth + 1);
        case 0x04: return readBsonDocument(r, depth + 1, true);
        case 0x05: {
            const n = r.i32(true);
            const sub = r.u8();
            const data = r.bytes(r.count(n));
            return sub === 0 ? data : new Special(`binary(${sub})`, hex(data, 64));
        }
        case 0x06: return undefined;
        case 0x07: return new Special('ObjectId', hex(r.bytes(12)));
        case 0x08: return r.u8() !== 0;
        case 0x09: {
            const ms = r.i64(true);
            const d = new Date(Number(ms));
            return Number.isNaN(d.getTime()) ? new Special('date', String(ms)) : d;
        }
        case 0x0a: return null;
        case 0x0b: { const pattern = cstring(r); return new Special('regex', `/${pattern}/${cstring(r)}`); }
        case 0x0c: { const ns = string(r); return new Special('DBPointer', `${ns} ${hex(r.bytes(12))}`); }
        case 0x0d: return new Special('javascript', string(r));
        case 0x0e: return new Special('symbol', string(r));
        case 0x0f: {
            r.i32(true);
            const code = string(r);
            return { code, scope: readBsonDocument(r, depth + 1) };
        }
        case 0x10: return r.i32(true);
        case 0x11: { const inc = r.u32(true); const sec = r.u32(true); return new Special('timestamp', `${sec}:${inc}`); }
        case 0x12: return r.i64(true);
        case 0x13: return new Special('Decimal128', hex(r.bytes(16)));
        case 0xff: return new Special('MinKey', '');
        case 0x7f: return new Special('MaxKey', '');
        default: throw new BinaryJsonError('badByte');
    }
}

export function readBson(bytes: Uint8Array): unknown {
    const r = new ByteReader(bytes);
    const docs: unknown[] = [];
    while (!r.done && docs.length < 100_000) docs.push(readBsonDocument(r, 0));
    return docs.length === 1 ? docs[0] : docs;
}

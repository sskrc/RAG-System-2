// Universal Binary JSON (.ubjson): typed markers, optimized containers ($ type, # count), big-endian numbers.

import { BinaryJsonError, ByteReader, newRecord } from './common';

function readLength(r: ByteReader): number {
    const v = readValue(r, r.u8(), 0);
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new BinaryJsonError('badCount');
    return v;
}

function readValue(r: ByteReader, marker: number, depth: number): unknown {
    r.node(depth);
    switch (String.fromCharCode(marker)) {
        case 'Z': return null;
        case 'N': return undefined; // no-op
        case 'T': return true;
        case 'F': return false;
        case 'i': return r.i8();
        case 'U': return r.u8();
        case 'I': return r.i16();
        case 'l': return r.i32();
        case 'L': return r.i64();
        case 'd': return r.f32();
        case 'D': return r.f64();
        case 'C': return String.fromCharCode(r.u8());
        case 'S': return r.text(readLength(r));
        case 'H': return r.text(readLength(r)); // high-precision number, as written
        case '[': return container(r, depth, false);
        case '{': return container(r, depth, true);
        default: throw new BinaryJsonError('badByte');
    }
}

function container(r: ByteReader, depth: number, isObject: boolean): unknown {
    let type = -1;
    let count = -1;
    if (r.buf[r.pos] === 0x24) { // '$'
        r.pos++;
        type = r.u8();
        if (r.buf[r.pos] !== 0x23) throw new BinaryJsonError('badByte');
    }
    if (r.buf[r.pos] === 0x23) { // '#'
        r.pos++;
        count = readLength(r);
        r.count(count, type === 0x5a || type === 0x54 || type === 0x46 ? 0 : 1);
    }
    const list: unknown[] = [];
    const obj = newRecord();
    for (let i = 0; count < 0 || i < count; i++) {
        let key = '';
        if (count < 0) {
            const next = r.buf[r.pos];
            if (next === undefined) throw new BinaryJsonError('truncated');
            if (next === (isObject ? 0x7d : 0x5d)) { r.pos++; break; }
        }
        if (isObject) key = r.text(readLength(r));
        const marker = type >= 0 ? type : r.u8();
        if (!isObject && count < 0 && marker === 0x4e) continue;
        const value = readValue(r, marker, depth + 1);
        if (isObject) obj[key] = value; else list.push(value);
    }
    return isObject ? obj : list;
}

export function readUbjson(bytes: Uint8Array): unknown {
    const r = new ByteReader(bytes);
    let v: unknown = undefined;
    while (!r.done) {
        const marker = r.u8();
        if (marker === 0x4e) continue;
        v = readValue(r, marker, 0);
        break;
    }
    return v;
}

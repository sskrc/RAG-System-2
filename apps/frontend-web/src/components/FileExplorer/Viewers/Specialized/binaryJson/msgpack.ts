// MessagePack (.msgpack). A file may hold several top-level values; the caller loops.

import { BinaryJsonError, ByteReader, Tagged, newRecord } from './common';

function timestamp(ext: Uint8Array): Date | null {
    const v = new DataView(ext.buffer, ext.byteOffset, ext.byteLength);
    if (ext.length === 4) return new Date(v.getUint32(0) * 1000);
    if (ext.length === 8) {
        const hi = v.getUint32(0);
        const lo = v.getUint32(4);
        const nsec = hi >>> 2;
        const sec = (hi & 3) * 2 ** 32 + lo;
        return new Date(sec * 1000 + Math.floor(nsec / 1e6));
    }
    if (ext.length === 12) {
        const nsec = v.getUint32(0);
        const sec = Number(v.getBigInt64(4));
        return new Date(sec * 1000 + Math.floor(nsec / 1e6));
    }
    return null;
}

export function readMsgpack(r: ByteReader, depth = 0): unknown {
    r.node(depth);
    const b = r.u8();
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 256;
    if (b >= 0xa0 && b <= 0xbf) return r.text(b & 0x1f);
    if (b >= 0x90 && b <= 0x9f) return array(r, b & 0x0f, depth);
    if (b >= 0x80 && b <= 0x8f) return map(r, b & 0x0f, depth);
    switch (b) {
        case 0xc0: return null;
        case 0xc2: return false;
        case 0xc3: return true;
        case 0xc4: return r.bytes(r.u8());
        case 0xc5: return r.bytes(r.u16());
        case 0xc6: return r.bytes(r.u32());
        case 0xc7: return ext(r, r.u8());
        case 0xc8: return ext(r, r.u16());
        case 0xc9: return ext(r, r.u32());
        case 0xca: return r.f32();
        case 0xcb: return r.f64();
        case 0xcc: return r.u8();
        case 0xcd: return r.u16();
        case 0xce: return r.u32();
        case 0xcf: return r.u64();
        case 0xd0: return r.i8();
        case 0xd1: return r.i16();
        case 0xd2: return r.i32();
        case 0xd3: return r.i64();
        case 0xd4: return ext(r, 1);
        case 0xd5: return ext(r, 2);
        case 0xd6: return ext(r, 4);
        case 0xd7: return ext(r, 8);
        case 0xd8: return ext(r, 16);
        case 0xd9: return r.text(r.u8());
        case 0xda: return r.text(r.u16());
        case 0xdb: return r.text(r.u32());
        case 0xdc: return array(r, r.u16(), depth);
        case 0xdd: return array(r, r.u32(), depth);
        case 0xde: return map(r, r.u16(), depth);
        case 0xdf: return map(r, r.u32(), depth);
        default: throw new BinaryJsonError('badByte');
    }
}

function ext(r: ByteReader, size: number): unknown {
    const type = r.i8();
    const data = r.bytes(size);
    if (type === -1) {
        const d = timestamp(data);
        if (d) return d;
    }
    return new Tagged(type, data);
}

function array(r: ByteReader, n: number, depth: number): unknown[] {
    r.count(n);
    const out: unknown[] = [];
    for (let i = 0; i < n; i++) out.push(readMsgpack(r, depth + 1));
    return out;
}

function map(r: ByteReader, n: number, depth: number): Record<string, unknown> {
    r.count(n, 2);
    const out = newRecord();
    for (let i = 0; i < n; i++) {
        const k = readMsgpack(r, depth + 1);
        out[typeof k === 'string' ? k : keyText(k)] = readMsgpack(r, depth + 1);
    }
    return out;
}

export const keyText = (k: unknown): string => {
    if (typeof k === 'string') return k;
    if (typeof k === 'bigint') return k.toString();
    if (k instanceof Uint8Array) return `<${k.length} bytes>`;
    if (k && typeof k === 'object') { try { return JSON.stringify(k, (_, v) => (typeof v === 'bigint' ? v.toString() : v)); } catch { return '[object]'; } }
    return String(k);
};


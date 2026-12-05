// CBOR (.cbor): definite and indefinite lengths, half floats, bignums, dates, other tags kept as Tagged.

import { BinaryJsonError, ByteReader, Tagged, fit, newRecord } from './common';
import { keyText } from './msgpack';

const BREAK = Symbol('break');

function half(h: number): number {
    const s = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 0x1f;
    const f = h & 0x3ff;
    if (e === 0) return s * f * 2 ** -24;
    if (e === 31) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * 2 ** (e - 15);
}

/** The argument of an initial byte: a number, a bigint for 64-bit values past 2^53, or null for "indefinite". */
function argument(r: ByteReader, info: number): number | bigint | null {
    if (info < 24) return info;
    switch (info) {
        case 24: return r.u8();
        case 25: return r.u16();
        case 26: return r.u32();
        case 27: return r.u64();
        case 31: return null;
        default: throw new BinaryJsonError('badByte');
    }
}

const asCount = (n: number | bigint): number => {
    if (typeof n === 'bigint') throw new BinaryJsonError('badCount');
    return n;
};

export function readCbor(r: ByteReader, depth = 0): unknown {
    const v = readItem(r, depth);
    if (v === BREAK) throw new BinaryJsonError('badByte');
    return v;
}

function readItem(r: ByteReader, depth: number): unknown {
    r.node(depth);
    const initial = r.u8();
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (major === 7) {
        switch (info) {
            case 20: return false;
            case 21: return true;
            case 22: return null;
            case 23: return undefined;
            case 25: return half(r.u16());
            case 26: return r.f32();
            case 27: return r.f64();
            case 31: return BREAK;
            default:
                if (info < 20) return new Tagged('simple', info);
                if (info === 24) return new Tagged('simple', r.u8());
                throw new BinaryJsonError('badByte');
        }
    }
    const arg = argument(r, info);
    switch (major) {
        case 0: return arg === null ? fail() : arg;
        case 1: {
            if (arg === null) return fail();
            return typeof arg === 'bigint' ? fit(-1n - arg) : -1 - arg;
        }
        case 2:
        case 3: {
            const chunks: Uint8Array[] = [];
            if (arg === null) {
                for (;;) {
                    const next = r.buf[r.pos];
                    if (next === 0xff) { r.pos++; break; }
                    const ib = r.u8();
                    if (ib >> 5 !== major) throw new BinaryJsonError('badByte');
                    const len = argument(r, ib & 0x1f);
                    if (len === null) throw new BinaryJsonError('badByte');
                    chunks.push(r.bytes(asCount(len)));
                }
            } else {
                chunks.push(r.bytes(asCount(arg)));
            }
            const total = chunks.reduce((a, c) => a + c.length, 0);
            const all = new Uint8Array(total);
            let o = 0;
            for (const c of chunks) { all.set(c, o); o += c.length; }
            return major === 2 ? all : new TextDecoder('utf-8').decode(all);
        }
        case 4: {
            const out: unknown[] = [];
            if (arg === null) {
                for (;;) {
                    const item = readItem(r, depth + 1);
                    if (item === BREAK) break;
                    out.push(item);
                }
            } else {
                const n = r.count(asCount(arg));
                for (let i = 0; i < n; i++) out.push(readCbor(r, depth + 1));
            }
            return out;
        }
        case 5: {
            const out = newRecord();
            if (arg === null) {
                for (;;) {
                    const k = readItem(r, depth + 1);
                    if (k === BREAK) break;
                    out[keyText(k)] = readCbor(r, depth + 1);
                }
            } else {
                const n = r.count(asCount(arg), 2);
                for (let i = 0; i < n; i++) {
                    const k = readCbor(r, depth + 1);
                    out[keyText(k)] = readCbor(r, depth + 1);
                }
            }
            return out;
        }
        default: {
            if (arg === null) return fail();
            const tag = typeof arg === 'bigint' ? Number(arg) : arg;
            const value = readCbor(r, depth + 1);
            if (tag === 0 && typeof value === 'string') {
                const d = new Date(value);
                if (!Number.isNaN(d.getTime())) return d;
            }
            if (tag === 1 && typeof value === 'number') {
                const d = new Date(value * 1000);
                if (!Number.isNaN(d.getTime())) return d;
            }
            if ((tag === 2 || tag === 3) && value instanceof Uint8Array) {
                let n = 0n;
                for (const b of value) n = (n << 8n) | BigInt(b);
                return fit(tag === 2 ? n : -1n - n);
            }
            if (tag === 55799) return value; // self-describe
            return new Tagged(tag, value);
        }
    }
}

function fail(): never {
    throw new BinaryJsonError('badByte');
}

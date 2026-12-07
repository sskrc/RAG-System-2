// FlexBuffers (.flexbuffers): the schema-less sibling of FlatBuffers. The buffer ends with the root
// value, its packed type byte and the root's byte width; everything else is reached by offsets that
// point backwards. Each reference is (position, parent width, packed type): a scalar is stored inline
// with the parent's width, any other type is an offset to its data.

import { BinaryJsonError, fit, newRecord } from './common';

const MAX_DEPTH = 128;
const MAX_NODES = 2_000_000;

const T = {
    NULL: 0, INT: 1, UINT: 2, FLOAT: 3, KEY: 4, STRING: 5, INDIRECT_INT: 6, INDIRECT_UINT: 7, INDIRECT_FLOAT: 8,
    MAP: 9, VECTOR: 10, VECTOR_INT: 11, VECTOR_UINT: 12, VECTOR_FLOAT: 13, VECTOR_KEY: 14, VECTOR_STRING: 15,
    VECTOR_INT2: 16, VECTOR_FLOAT4: 24, BLOB: 25, BOOL: 26, VECTOR_BOOL: 27,
} as const;

class Flex {
    nodes = 0;
    readonly dv: DataView;
    constructor(readonly buf: Uint8Array) {
        this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }

    private need(p: number, n: number): void {
        if (!Number.isInteger(p) || p < 0 || n < 0 || p + n > this.buf.length) throw new BinaryJsonError('truncated');
    }

    uint(p: number, w: number): number | bigint {
        this.need(p, w);
        switch (w) {
            case 1: return this.dv.getUint8(p);
            case 2: return this.dv.getUint16(p, true);
            case 4: return this.dv.getUint32(p, true);
            case 8: return fit(this.dv.getBigUint64(p, true));
            default: throw new BinaryJsonError('badByte');
        }
    }

    int(p: number, w: number): number | bigint {
        this.need(p, w);
        switch (w) {
            case 1: return this.dv.getInt8(p);
            case 2: return this.dv.getInt16(p, true);
            case 4: return this.dv.getInt32(p, true);
            case 8: return fit(this.dv.getBigInt64(p, true));
            default: throw new BinaryJsonError('badByte');
        }
    }

    float(p: number, w: number): number {
        this.need(p, w);
        if (w === 4) return this.dv.getFloat32(p, true);
        if (w === 8) return this.dv.getFloat64(p, true);
        throw new BinaryJsonError('badByte');
    }

    /** A size or an offset; one beyond what a number holds is a lie. */
    index(p: number, w: number): number {
        const v = this.uint(p, w);
        if (typeof v !== 'number') throw new BinaryJsonError('badCount');
        return v;
    }

    indirect(p: number, pw: number): number {
        return p - this.index(p, pw);
    }

    cstring(p: number): string {
        this.need(p, 1);
        let e = p;
        while (e < this.buf.length && this.buf[e] !== 0) e++;
        return new TextDecoder('utf-8').decode(this.buf.subarray(p, e));
    }

    read(p: number, pw: number, packed: number, depth: number): unknown {
        if (depth > MAX_DEPTH) throw new BinaryJsonError('tooDeep');
        if (++this.nodes > MAX_NODES) throw new BinaryJsonError('tooLarge');
        const type = packed >> 2;
        const bw = 1 << (packed & 3);
        switch (type) {
            case T.NULL: return null;
            case T.INT: return this.int(p, pw);
            case T.UINT: return this.uint(p, pw);
            case T.FLOAT: return this.float(p, pw);
            case T.BOOL: return this.uint(p, pw) !== 0;
            case T.INDIRECT_INT: return this.int(this.indirect(p, pw), bw);
            case T.INDIRECT_UINT: return this.uint(this.indirect(p, pw), bw);
            case T.INDIRECT_FLOAT: return this.float(this.indirect(p, pw), bw);
            case T.KEY: return this.cstring(this.indirect(p, pw));
            case T.STRING: {
                const at = this.indirect(p, pw);
                const n = this.index(at - bw, bw);
                this.need(at, n);
                return new TextDecoder('utf-8').decode(this.buf.subarray(at, at + n));
            }
            case T.BLOB: {
                const at = this.indirect(p, pw);
                const n = this.index(at - bw, bw);
                this.need(at, n);
                return this.buf.slice(at, at + n);
            }
            case T.VECTOR: case T.MAP: return this.vector(this.indirect(p, pw), bw, type === T.MAP, depth);
            default: break;
        }
        if (type >= T.VECTOR_INT && type <= T.VECTOR_STRING) {
            const at = this.indirect(p, pw);
            const n = this.count(at, bw);
            const elem = type === T.VECTOR_INT ? T.INT : type === T.VECTOR_UINT ? T.UINT : type === T.VECTOR_FLOAT ? T.FLOAT : type === T.VECTOR_KEY ? T.KEY : T.STRING;
            const out: unknown[] = [];
            for (let i = 0; i < n; i++) out.push(this.read(at + i * bw, bw, (elem << 2) | (packed & 3), depth + 1));
            return out;
        }
        if (type >= T.VECTOR_INT2 && type <= T.VECTOR_FLOAT4) {
            const at = this.indirect(p, pw);
            const n = Math.floor((type - T.VECTOR_INT2) / 3) + 2;
            const elem = [T.INT, T.UINT, T.FLOAT][(type - T.VECTOR_INT2) % 3];
            const out: unknown[] = [];
            for (let i = 0; i < n; i++) out.push(this.read(at + i * bw, bw, (elem << 2) | (packed & 3), depth + 1));
            return out;
        }
        if (type === T.VECTOR_BOOL) {
            const at = this.indirect(p, pw);
            const n = this.count(at, bw);
            const out: unknown[] = [];
            for (let i = 0; i < n; i++) out.push(this.read(at + i * bw, bw, (T.BOOL << 2) | (packed & 3), depth + 1));
            return out;
        }
        throw new BinaryJsonError('badByte');
    }

    /** The element count stored just before a vector, which must fit in what is left of the buffer. */
    private count(at: number, bw: number): number {
        const n = this.index(at - bw, bw);
        if (n * bw > this.buf.length) throw new BinaryJsonError('badCount');
        return n;
    }

    private vector(at: number, bw: number, isMap: boolean, depth: number): unknown {
        const n = this.count(at, bw);
        this.need(at, n * bw + n);
        const values: unknown[] = [];
        for (let i = 0; i < n; i++) values.push(this.read(at + i * bw, bw, this.buf[at + n * bw + i], depth + 1));
        if (!isMap) return values;
        const keysAt = at - 3 * bw;
        const keyTable = this.indirect(keysAt, bw);
        const kbw = Number(this.uint(at - 2 * bw, bw));
        const kn = this.count(keyTable, kbw);
        const out = newRecord();
        for (let i = 0; i < Math.min(n, kn); i++) {
            const key = this.cstring(this.indirect(keyTable + i * kbw, kbw));
            out[key] = values[i];
        }
        return out;
    }
}

export function readFlexbuffers(bytes: Uint8Array): unknown {
    if (bytes.length < 3) throw new BinaryJsonError('truncated');
    const rootWidth = bytes[bytes.length - 1];
    const packed = bytes[bytes.length - 2];
    if (rootWidth !== 1 && rootWidth !== 2 && rootWidth !== 4 && rootWidth !== 8) throw new BinaryJsonError('badByte');
    const at = bytes.length - 2 - rootWidth;
    if (at < 0) throw new BinaryJsonError('truncated');
    return new Flex(bytes).read(at, rootWidth, packed, 0);
}

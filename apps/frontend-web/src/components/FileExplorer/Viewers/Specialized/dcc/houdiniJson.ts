import { DccError } from './types';

// The JSON of Houdini's `.bgeo`: text, or the binary form (`7f 'NSJb'`) that
// UT_JSONWriter writes. Both give plain values; a uniform array of numbers
// comes back as a typed array.

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue } | Float32Array | Float64Array | Int32Array | Uint8Array | Int16Array | Uint16Array | Int8Array;

const MAGIC = [0x7f, 0x4e, 0x53, 0x4a, 0x62];

export const isBinaryHoudiniJson = (b: Uint8Array): boolean => MAGIC.every((v, i) => b[i] === v);

/** The value of a Houdini "array of alternating keys and values". */
export function pairs(list: JsonValue | undefined): Record<string, JsonValue> {
    const out: Record<string, JsonValue> = {};
    if (!Array.isArray(list)) return out;
    for (let i = 0; i + 1 < list.length; i += 2) {
        const key = list[i];
        if (typeof key === 'string') out[key] = list[i + 1];
    }
    return out;
}

const MAX_DEPTH = 64;

class Reader {
    p = 5;
    readonly dv: DataView;
    readonly tokens: string[] = [];
    constructor(readonly b: Uint8Array) {
        this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }

    private need(n: number): void {
        if (this.p + n > this.b.length) throw new DccError('The binary JSON ends early');
    }

    byte(): number {
        return this.u8();
    }

    private u8(): number {
        this.need(1);
        return this.b[this.p++];
    }

    private length(): number {
        const first = this.u8();
        if (first < 0xf1 || first > 0xf8) return first;
        const bytes = first - 0xf0;
        this.need(bytes);
        let n = 0;
        for (let i = 0; i < bytes; i++) n += this.b[this.p + i] * 2 ** (8 * i);
        this.p += bytes;
        return n;
    }

    private text(n: number): string {
        this.need(n);
        const s = new TextDecoder('utf-8').decode(this.b.subarray(this.p, this.p + n));
        this.p += n;
        return s;
    }

    private scalar(tag: number): number {
        const little = true;
        switch (tag) {
            case 0x11: this.need(1); return this.dv.getInt8(this.p++);
            case 0x12: { this.need(2); const v = this.dv.getInt16(this.p, little); this.p += 2; return v; }
            case 0x13: { this.need(4); const v = this.dv.getInt32(this.p, little); this.p += 4; return v; }
            case 0x14: { this.need(8); const v = Number(this.dv.getBigInt64(this.p, little)); this.p += 8; return v; }
            case 0x21: return this.u8();
            case 0x22: { this.need(2); const v = this.dv.getUint16(this.p, little); this.p += 2; return v; }
            case 0x18: { this.need(2); const v = halfToFloat(this.dv.getUint16(this.p, little)); this.p += 2; return v; }
            case 0x19: { this.need(4); const v = this.dv.getFloat32(this.p, little); this.p += 4; return v; }
            case 0x1a: { this.need(8); const v = this.dv.getFloat64(this.p, little); this.p += 8; return v; }
            default: throw new DccError(`Unknown binary JSON tag 0x${tag.toString(16)} at ${this.p - 1}`);
        }
    }

    private uniform(): JsonValue {
        const type = this.u8();
        const count = this.length();
        if (type === 0x10) {
            // booleans are packed eight to a byte
            const packed = Math.ceil(count / 8);
            this.need(packed);
            const bits = new Uint8Array(count);
            for (let i = 0; i < count; i++) bits[i] = (this.b[this.p + (i >> 3)] >> (i & 7)) & 1;
            this.p += packed;
            return bits;
        }
        const size = ({ 0x11: 1, 0x21: 1, 0x12: 2, 0x22: 2, 0x13: 4, 0x14: 8, 0x18: 2, 0x19: 4, 0x1a: 8 } as Record<number, number>)[type];
        if (!size) throw new DccError('Unsupported uniform array');
        this.need(count * size);
        const start = this.b.byteOffset + this.p;
        // copied: the source offset need not be aligned for a typed view
        const copy = this.b.buffer.slice(start, start + count * size);
        this.p += count * size;
        switch (type) {
            case 0x19: return new Float32Array(copy);
            case 0x1a: return new Float64Array(copy);
            case 0x13: return new Int32Array(copy);
            case 0x12: return new Int16Array(copy);
            case 0x22: return new Uint16Array(copy);
            case 0x11: return new Int8Array(copy);
            case 0x21: return new Uint8Array(copy);
            default: {
                const out: number[] = [];
                const view = new DataView(copy);
                for (let i = 0; i < count; i++) out.push(type === 0x14 ? Number(view.getBigInt64(i * 8, true)) : halfToFloat(view.getUint16(i * 2, true)));
                return out;
            }
        }
    }

    value(depth: number): JsonValue {
        if (depth > MAX_DEPTH) throw new DccError('The binary JSON is nested too deeply');
        const tag = this.u8();
        switch (tag) {
            case 0x00: return null;
            case 0x30: return false;
            case 0x31: return true;
            case 0x10: return this.u8() !== 0;
            case 0x27: return this.text(this.length());
            case 0x2b: {
                const index = this.u8();
                const s = this.text(this.length());
                // a definition emits nothing: the reference that follows is the value
                this.tokens[index] = s;
                return this.value(depth);
            }
            case 0x26: return this.tokens[this.u8()] ?? '';
            case 0x2d: this.u8(); return this.value(depth);
            case 0x4b: this.length(); return this.value(depth);
            case 0x40: return this.uniform();
            case 0x5b: {
                const out: JsonValue[] = [];
                while (this.p < this.b.length && this.b[this.p] !== 0x5d) out.push(this.value(depth + 1));
                this.u8();
                return out;
            }
            case 0x7b: {
                const out: { [key: string]: JsonValue } = {};
                while (this.p < this.b.length && this.b[this.p] !== 0x7d) {
                    const key = this.value(depth + 1);
                    out[String(key)] = this.value(depth + 1);
                }
                this.u8();
                return out;
            }
            default: return this.scalar(tag);
        }
    }
}

function halfToFloat(h: number): number {
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const frac = h & 0x3ff;
    if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
    if (exp === 31) return frac ? Number.NaN : sign * Infinity;
    return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

/**
 * The values at the top of a binary file that is too big to read whole: the
 * pairs that end inside `bytes` (the counts, the info, the bounds), up to the
 * first value that is cut.
 */
export function decodeHoudiniJsonHead(bytes: Uint8Array): Record<string, JsonValue> {
    const out: Record<string, JsonValue> = {};
    if (!isBinaryHoudiniJson(bytes)) return out;
    const reader = new Reader(bytes);
    try {
        if (reader.byte() !== 0x5b) return out;
        for (;;) {
            const key = reader.value(0);
            if (typeof key !== 'string') break;
            out[key] = reader.value(0);
        }
    } catch {
        // the head ends in the middle of a value: what was read stays
    }
    return out;
}

export function decodeHoudiniJson(bytes: Uint8Array): JsonValue {
    if (isBinaryHoudiniJson(bytes)) return new Reader(bytes).value(0);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes)) as JsonValue;
}

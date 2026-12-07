// Smile (.smile): Jackson's binary JSON. A header (`:)\n` and a flags byte), then value tokens. Keys and
// short strings may be sent once and later named by their index in a back-reference table (flags bit 0
// for keys, bit 1 for values); the table holds 1024 entries and starts over when it is full.

import { BinaryJsonError, ByteReader, newRecord } from './common';

const END_STRING = 0xfc;
const TABLE_MAX = 1024;
const SHORT_STRING_MAX = 64;

class SmileReader {
    readonly names: string[] = [];
    readonly values: string[] = [];
    constructor(readonly r: ByteReader, readonly sharedNames: boolean, readonly sharedValues: boolean) { }

    private remember(table: string[], s: string): void {
        if (table.length >= TABLE_MAX) table.length = 0;
        table.push(s);
    }

    /** A zigzag VInt: 7 bits per byte, the last byte flagged by its top bit and holding 6. */
    private vint(): bigint {
        let v = 0n;
        for (let i = 0; i < 11; i++) {
            const b = this.r.u8();
            if (b & 0x80) return (v << 6n) | BigInt(b & 0x3f);
            v = (v << 7n) | BigInt(b);
        }
        throw new BinaryJsonError('badByte');
    }

    private unzigzag(v: bigint): number | bigint {
        const n = (v >> 1n) ^ -(v & 1n);
        return n >= -9007199254740991n && n <= 9007199254740991n ? Number(n) : n;
    }

    /** `n` raw bytes sent as groups of 7 bits (8 bytes carry 7). */
    private sevenBit(n: number): Uint8Array {
        this.r.count(n);
        const out = new Uint8Array(n);
        let o = 0;
        while (o < n) {
            const left = n - o;
            const group = Math.min(7, left);
            const encoded = group === 7 ? 8 : group + 1;
            let acc = 0n;
            let bits = 0;
            for (let i = 0; i < encoded; i++) {
                const last = i === encoded - 1 && group < 7;
                const take = last ? group : 7;
                acc = (acc << BigInt(take)) | BigInt(this.r.u8() & ((1 << take) - 1));
                bits += take;
            }
            for (let i = 0; i < group; i++) out[o++] = Number((acc >> BigInt(bits - 8 * (i + 1))) & 0xffn);
        }
        return out;
    }

    private bitsOf(encoded: number): bigint {
        let acc = 0n;
        for (let i = 0; i < encoded; i++) acc = (acc << 7n) | BigInt(this.r.u8() & 0x7f);
        return acc;
    }

    private bigInt(bytes: Uint8Array): bigint {
        let v = 0n;
        for (const b of bytes) v = (v << 8n) | BigInt(b);
        if (bytes.length && bytes[0] & 0x80) v -= 1n << BigInt(bytes.length * 8);
        return v;
    }

    private terminated(): string {
        const start = this.r.pos;
        let e = start;
        while (e < this.r.buf.length && this.r.buf[e] !== END_STRING) e++;
        if (e >= this.r.buf.length) throw new BinaryJsonError('truncated');
        const s = this.r.text(e - start);
        this.r.pos++;
        return s;
    }

    private shortString(n: number): string {
        const s = this.r.text(n);
        if (this.sharedValues && n <= SHORT_STRING_MAX) this.remember(this.values, s);
        return s;
    }

    key(): string {
        const b = this.r.u8();
        if (b === 0x20) return '';
        if (b >= 0x30 && b <= 0x33) return this.ref(this.names, ((b & 3) << 8) | this.r.u8());
        if (b === 0x34) return this.terminated();
        if (b >= 0x40 && b <= 0x7f) return this.ref(this.names, b - 0x40);
        let name: string;
        if (b >= 0x80 && b <= 0xbf) name = this.r.text((b & 0x3f) + 1);
        else if (b >= 0xc0 && b <= 0xf7) name = this.r.text(b - 0xc0 + 2);
        else throw new BinaryJsonError('badByte');
        if (this.sharedNames) this.remember(this.names, name);
        return name;
    }

    private ref(table: string[], i: number): string {
        if (i >= table.length) throw new BinaryJsonError('badCount');
        return table[i];
    }

    /** The next value, or `END` for the 0xFF end-of-content marker. */
    value(depth: number): unknown {
        this.r.node(depth);
        const b = this.r.u8();
        if (b >= 0x01 && b <= 0x1f) return this.ref(this.values, b - 1);
        if (b >= 0x40 && b <= 0x7f) return this.shortString((b & 0x3f) + 1);
        if (b >= 0x80 && b <= 0xbf) return this.shortString((b & 0x3f) + 2);
        if (b >= 0xc0 && b <= 0xdf) return this.unzigzag(BigInt(b & 0x1f));
        switch (b) {
            case 0x20: return '';
            case 0x21: return null;
            case 0x22: return false;
            case 0x23: return true;
            case 0x24: case 0x25: return this.unzigzag(this.vint());
            case 0x26: return this.bigInt(this.sevenBit(Number(this.vint())));
            case 0x28: { const v = new DataView(new ArrayBuffer(4)); v.setUint32(0, Number(this.bitsOf(5) & 0xffffffffn)); return v.getFloat32(0); }
            case 0x29: { const v = new DataView(new ArrayBuffer(8)); v.setBigUint64(0, this.bitsOf(10) & 0xffffffffffffffffn); return v.getFloat64(0); }
            case 0x2a: {
                const scale = this.unzigzag(this.vint());
                const unscaled = this.bigInt(this.sevenBit(Number(this.vint())));
                return `${unscaled}e${-Number(scale)}`;
            }
            case 0xe0: case 0xe4: return this.terminated();
            case 0xe8: return this.sevenBit(Number(this.vint()));
            case 0xfd: { const n = Number(this.vint()); this.r.count(n); return this.r.bytes(n); }
            case 0xec: case 0xed: case 0xee: case 0xef: return this.ref(this.values, ((b & 3) << 8) | this.r.u8());
            case 0xf8: {
                const out: unknown[] = [];
                while (this.r.buf[this.r.pos] !== 0xf9) {
                    if (this.r.done) throw new BinaryJsonError('truncated');
                    out.push(this.value(depth + 1));
                }
                this.r.pos++;
                return out;
            }
            case 0xfa: {
                const out = newRecord();
                while (this.r.buf[this.r.pos] !== 0xfb) {
                    if (this.r.done) throw new BinaryJsonError('truncated');
                    const k = this.key();
                    out[k] = this.value(depth + 1);
                }
                this.r.pos++;
                return out;
            }
            default: throw new BinaryJsonError('badByte');
        }
    }
}

export function readSmile(bytes: Uint8Array): { value: unknown; count: number; damaged: boolean } {
    if (bytes.length < 4 || bytes[0] !== 0x3a || bytes[1] !== 0x29 || bytes[2] !== 0x0a) throw new BinaryJsonError('badByte');
    const flags = bytes[3];
    const r = new ByteReader(bytes);
    r.pos = 4;
    const sm = new SmileReader(r, (flags & 1) !== 0, (flags & 2) !== 0);
    const items: unknown[] = [];
    let damaged = false;
    while (!r.done && items.length < 100_000) {
        if (bytes[r.pos] === 0xff) { r.pos++; continue; }
        try {
            items.push(sm.value(0));
        } catch (e) {
            if (items.length === 0) throw e;
            damaged = true;
            break;
        }
        r.nodes = 0;
    }
    return { value: items.length === 1 ? items[0] : items, count: items.length, damaged };
}

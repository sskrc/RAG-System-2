import { openRangeBuffer } from '../../../../../lib/rangeBuffer';

/** A file read by ranges: its size and any slice of it. */
export interface ByteSource {
    size: number;
    read(start: number, end: number): Promise<Uint8Array>;
}

export async function openByteSource(url: string, signal?: AbortSignal): Promise<ByteSource> {
    const buffer = await openRangeBuffer(url, { signal });
    return {
        size: buffer.byteLength,
        read: async (start, end) => new Uint8Array(await buffer.slice(start, end)),
    };
}

/** A little-endian reader over bytes; reads past the end throw (the callers turn that into a "cut short" note). */
export class Cursor {
    pos = 0;
    private readonly view: DataView;
    constructor(readonly bytes: Uint8Array, start = 0) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.pos = start;
    }
    get left(): number { return this.bytes.length - this.pos; }
    private need(n: number): void {
        if (n < 0 || this.pos + n > this.bytes.length) throw new RangeError('cut short');
    }
    u8(): number { this.need(1); return this.view.getUint8(this.pos++); }
    u16(): number { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
    u32(): number { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
    u64(): bigint { this.need(8); const v = this.view.getBigUint64(this.pos, true); this.pos += 8; return v; }
    /** A 64-bit length as a number (a length beyond 2^53 is not a length of this file). */
    len64(): number {
        const v = this.u64();
        if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('length out of range');
        return Number(v);
    }
    take(n: number): Uint8Array { this.need(n); const b = this.bytes.subarray(this.pos, this.pos + n); this.pos += n; return b; }
    /** A string with a u32 length prefix. */
    str(): string { return new TextDecoder().decode(this.take(this.u32())); }
}

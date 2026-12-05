// What the binary JSON decoders share: a bounded byte reader, the values they
// produce that JSON has no word for, and the limits a hostile file runs into.

/** A value with a tag the decoder does not interpret (CBOR tag, MessagePack extension type). */
export class Tagged {
    constructor(readonly tag: number | string, readonly value: unknown) { }
}

/** A BSON ObjectId, Decimal128, regular expression, timestamp and the like, kept as their text. */
export class Special {
    constructor(readonly kind: string, readonly text: string) { }
}

export class BinaryJsonError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = 'BinaryJsonError';
    }
}

const MAX_DEPTH = 128;
/** Values decoded in one document; a file of nested one-byte arrays could otherwise make millions. */
const MAX_NODES = 2_000_000;

export class ByteReader {
    pos = 0;
    nodes = 0;
    readonly view: DataView;
    constructor(readonly buf: Uint8Array) {
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    get remaining() { return this.buf.length - this.pos; }
    get done() { return this.pos >= this.buf.length; }
    need(n: number): void {
        if (n < 0 || this.pos + n > this.buf.length) throw new BinaryJsonError('truncated');
    }
    u8(): number { this.need(1); return this.buf[this.pos++]; }
    bytes(n: number): Uint8Array { this.need(n); const out = this.buf.slice(this.pos, this.pos + n); this.pos += n; return out; }
    text(n: number): string {
        this.need(n);
        const s = new TextDecoder('utf-8').decode(this.buf.subarray(this.pos, this.pos + n));
        this.pos += n;
        return s;
    }
    /** An element count the file states; every element takes at least `minBytes`, so a count beyond what is left is a lie. */
    count(n: number, minBytes = 1): number {
        if (!Number.isFinite(n) || n < 0 || n * minBytes > this.remaining) throw new BinaryJsonError('badCount');
        return n;
    }
    node(depth: number): void {
        if (depth > MAX_DEPTH) throw new BinaryJsonError('tooDeep');
        if (++this.nodes > MAX_NODES) throw new BinaryJsonError('tooLarge');
    }
    u16(le = false) { this.need(2); const v = this.view.getUint16(this.pos, le); this.pos += 2; return v; }
    u32(le = false) { this.need(4); const v = this.view.getUint32(this.pos, le); this.pos += 4; return v; }
    i8() { this.need(1); return this.view.getInt8(this.pos++); }
    i16(le = false) { this.need(2); const v = this.view.getInt16(this.pos, le); this.pos += 2; return v; }
    i32(le = false) { this.need(4); const v = this.view.getInt32(this.pos, le); this.pos += 4; return v; }
    f32(le = false) { this.need(4); const v = this.view.getFloat32(this.pos, le); this.pos += 4; return v; }
    f64(le = false) { this.need(8); const v = this.view.getFloat64(this.pos, le); this.pos += 8; return v; }
    u64(le = false): number | bigint { this.need(8); const v = this.view.getBigUint64(this.pos, le); this.pos += 8; return fit(v); }
    i64(le = false): number | bigint { this.need(8); const v = this.view.getBigInt64(this.pos, le); this.pos += 8; return fit(v); }
}

/** A bigint as a number when that loses nothing. */
export const fit = (v: bigint): number | bigint =>
    v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v;

/** An object whose keys cannot be `__proto__` surprises: a null-prototype record. */
export const newRecord = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>;

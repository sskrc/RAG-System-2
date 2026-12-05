/** Small byte readers shared by the audioExtra parsers. */

export class FormatError extends Error {}

/** A cursor-less reader over a byte range, with a fixed byte order. */
export class Rd {
    readonly dv: DataView;
    constructor(readonly bytes: Uint8Array, readonly le: boolean) {
        this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    get length() { return this.bytes.length; }
    private need(at: number, n: number) {
        if (at < 0 || at + n > this.bytes.length) throw new FormatError('truncated');
    }
    u8(at: number) { this.need(at, 1); return this.bytes[at]; }
    u16(at: number) { this.need(at, 2); return this.dv.getUint16(at, this.le); }
    s16(at: number) { this.need(at, 2); return this.dv.getInt16(at, this.le); }
    u32(at: number) { this.need(at, 4); return this.dv.getUint32(at, this.le); }
    s32(at: number) { this.need(at, 4); return this.dv.getInt32(at, this.le); }
    f32(at: number) { this.need(at, 4); return this.dv.getFloat32(at, this.le); }
    /** The four ASCII characters at `at`. */
    tag(at: number) { this.need(at, 4); return ascii(this.bytes, at, 4); }
}

export function ascii(bytes: Uint8Array, at: number, n: number): string {
    let s = '';
    const end = Math.min(bytes.length, at + n);
    for (let i = at; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s;
}

/** A NUL-padded fixed-width ASCII/Latin-1 field. */
export function cstring(bytes: Uint8Array, at: number, n: number): string {
    const s = ascii(bytes, at, n);
    const z = s.indexOf('\0');
    return (z < 0 ? s : s.slice(0, z)).trim();
}

export function startsWithTag(bytes: Uint8Array, tag: string, at = 0): boolean {
    if (bytes.length < at + tag.length) return false;
    for (let i = 0; i < tag.length; i++) if (bytes[at + i] !== tag.charCodeAt(i)) return false;
    return true;
}

export const MAX_ITEMS = 5000;

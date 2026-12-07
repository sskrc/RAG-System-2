// Small readers shared by the binary parsers of the Q13 family. A 64-bit field
// is read as a double: exact up to 2^53, which holds every size and offset a
// preview can reach (a larger value only ever means a corrupt file).

export class Bin {
    readonly v: DataView;
    constructor(readonly b: Uint8Array, readonly le = true) {
        this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    get length(): number { return this.b.length; }
    u8(o: number): number { return this.b[o]; }
    u16(o: number): number { return this.v.getUint16(o, this.le); }
    u32(o: number): number { return this.v.getUint32(o, this.le); }
    i32(o: number): number { return this.v.getInt32(o, this.le); }
    u64(o: number): number {
        const lo = this.v.getUint32(o + (this.le ? 0 : 4), this.le);
        const hi = this.v.getUint32(o + (this.le ? 4 : 0), this.le);
        return hi * 4294967296 + lo;
    }
    /** Whether `n` bytes at `o` are inside the data. */
    has(o: number, n: number): boolean { return o >= 0 && n >= 0 && o + n <= this.b.length; }
    latin1(o: number, n: number): string {
        let s = '';
        const e = Math.min(this.b.length, o + n);
        for (let i = o; i < e; i++) s += String.fromCharCode(this.b[i]);
        return s;
    }
    /** A NUL-terminated Latin-1/UTF-8 string, at most `max` bytes. */
    cstr(o: number, max = 4096): string {
        let e = o;
        const lim = Math.min(this.b.length, o + max);
        while (e < lim && this.b[e] !== 0) e++;
        return new TextDecoder('utf-8').decode(this.b.subarray(o, e));
    }
    utf16(o: number, bytes: number): string {
        return new TextDecoder('utf-16le').decode(this.b.subarray(o, Math.min(this.b.length, o + bytes)));
    }
    /** UTF-16LE up to the first NUL, within `bytes`. */
    utf16z(o: number, bytes: number): string {
        const s = this.utf16(o, bytes);
        const z = s.indexOf('\0');
        return z < 0 ? s : s.slice(0, z);
    }
    hex(o: number, n: number): string {
        let s = '';
        for (let i = o; i < Math.min(this.b.length, o + n); i++) s += this.b[i].toString(16).padStart(2, '0');
        return s;
    }
    /** A GUID in its usual spelling (the first three groups are little-endian). */
    guid(o: number): string {
        const h = (a: number, n: number) => this.hex(a, n);
        const rev = (a: number, n: number) => { let s = ''; for (let i = n - 1; i >= 0; i--) s += this.b[a + i].toString(16).padStart(2, '0'); return s; };
        return `${rev(o, 4)}-${rev(o + 4, 2)}-${rev(o + 6, 2)}-${h(o + 8, 2)}-${h(o + 10, 6)}`;
    }
}

export const hex = (n: number, width = 0): string => n.toString(16).padStart(width, '0');

/** A Windows FILETIME (100 ns since 1601) as `YYYY-MM-DD HH:MM:SS`, or '' when it is zero or out of range. */
export function filetime(ft: number): string {
    if (!ft) return '';
    const ms = ft / 10000 - 11644473600000;
    return unixMs(ms);
}

/** Milliseconds since 1970 as `YYYY-MM-DD HH:MM:SS` (UTC), or '' out of range. */
export function unixMs(ms: number): string {
    if (!Number.isFinite(ms) || ms < -62135596800000 || ms > 253402300799000) return '';
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

export const fileSize = (n: number): string => {
    if (n < 1024) return `${n} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
};

/** Printable ASCII only: a short string from a binary file may hold anything. */
export const printable = (s: string): string => s.replace(/[^\x20-\x7e\u00a0-\uffff]/g, '.');

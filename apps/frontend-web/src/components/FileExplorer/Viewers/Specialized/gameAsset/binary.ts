// Reading helpers shared by the game-asset parsers: a random-access view of a
// file (so a WAD's directory at the end or a zip's central directory is read
// without the whole file), bounded inflate, and small byte utilities.

import { Gunzip, Inflate, Unzlib } from 'fflate';

/** Random access to a file's bytes: a range read for the real file, a slice for a buffer in hand. */
export interface Io {
    size: number;
    /** Bytes [start, end), clamped to the file. */
    read(start: number, end: number): Promise<Uint8Array>;
}

/** A parse failure that is the file's fault, not the code's. */
export class GameAssetError extends Error {}

export const fail = (message: string): never => {
    throw new GameAssetError(message);
};

/** The whole file, refused above `limit` bytes. */
export async function readAll(io: Io, limit: number): Promise<Uint8Array> {
    if (io.size > limit) fail(`file larger than ${limit} bytes`);
    return io.read(0, io.size);
}

export const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** ASCII / Latin-1 text of `b[start, start+len)`, cut at the first NUL. */
export function cstr(b: Uint8Array, start = 0, len = b.length - start): string {
    let out = '';
    const end = Math.min(b.length, start + len);
    for (let i = start; i < end && b[i] !== 0; i++) out += String.fromCharCode(b[i]);
    return out;
}

export const hex = (n: number, width = 0): string => n.toString(16).toUpperCase().padStart(width, '0');

export const utf8 = (b: Uint8Array): string => new TextDecoder('utf-8').decode(b);

export const hasMagic = (b: Uint8Array, magic: string, at = 0): boolean => {
    if (b.length < at + magic.length) return false;
    for (let i = 0; i < magic.length; i++) if (b[at + i] !== magic.charCodeAt(i)) return false;
    return true;
};

/** `1.5 MiB` style size for a table. */
export function sizeText(n: number): string {
    if (n < 1024) return `${n} B`;
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}

let crcTable: Uint32Array | null = null;
export function crc32(b: Uint8Array, end = b.length): number {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < end; i++) crc = crcTable[(crc ^ b[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** The inflate wrapper a buffer starts with: gzip (1f 8b), zlib (78 xx), or none. */
export type Wrapper = 'gzip' | 'zlib' | 'raw';
export function wrapperOf(b: Uint8Array): Wrapper {
    if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) return 'gzip';
    if (b.length > 2 && (b[0] & 0x0f) === 8 && ((b[0] << 8) | b[1]) % 31 === 0) return 'zlib';
    return 'raw';
}

/**
 * Inflate `b` (gzip, zlib or raw deflate as `kind` says), giving up past
 * `limit` output bytes: the input is pushed in pieces, so a bomb stops at
 * the limit instead of filling memory first.
 */
export function inflateCapped(b: Uint8Array, kind: Wrapper | 'deflate', limit: number): Uint8Array {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onData = (chunk: Uint8Array) => {
        total += chunk.length;
        if (total > limit) fail(`inflates past ${limit} bytes`);
        chunks.push(chunk);
    };
    const stream = kind === 'gzip' ? new Gunzip(onData) : kind === 'zlib' ? new Unzlib(onData) : new Inflate(onData);
    const piece = 1 << 16;
    for (let i = 0; i < b.length; i += piece) stream.push(b.subarray(i, Math.min(b.length, i + piece)), i + piece >= b.length);
    if (b.length === 0) stream.push(b, true);
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
}

/** gzip or zlib when the bytes start like one; the same bytes otherwise. */
export function maybeInflate(b: Uint8Array, limit: number): Uint8Array {
    const w = wrapperOf(b);
    return w === 'raw' ? b : inflateCapped(b, w, limit);
}

import { at, checkSize, decodeWithBrowser, fail, newRgba, put, u16be, u32be, unpackBits, type Decoded } from './types';

const s16 = (b: Uint8Array, o: number): number => (u16be(b, o) << 16) >> 16;

/** Fixed-size opcodes (version 2): the bytes of operand after the 2-byte code. */
const FIXED: Record<number, number> = {
    0x00: 0, 0x02: 8, 0x03: 2, 0x04: 2, 0x05: 2, 0x06: 4, 0x07: 4, 0x08: 2, 0x09: 8, 0x0a: 8, 0x0b: 4, 0x0c: 4, 0x0d: 2,
    0x0e: 4, 0x0f: 4, 0x10: 8, 0x11: 2, 0x15: 2, 0x16: 2, 0x1a: 6, 0x1b: 6, 0x1c: 0, 0x1d: 6, 0x1e: 0, 0x1f: 6,
    0x20: 8, 0x21: 4, 0x22: 6, 0x23: 2, 0x2e: 8, 0x2d: 10,
    0x30: 8, 0x31: 8, 0x32: 8, 0x33: 8, 0x34: 8, 0x38: 0, 0x39: 0, 0x3a: 0, 0x3b: 0, 0x3c: 0,
    0x40: 8, 0x41: 8, 0x42: 8, 0x43: 8, 0x44: 8, 0x48: 0, 0x49: 0, 0x4a: 0, 0x4b: 0, 0x4c: 0,
    0x50: 8, 0x51: 8, 0x52: 8, 0x53: 8, 0x54: 8, 0x58: 0, 0x59: 0, 0x5a: 0, 0x5b: 0, 0x5c: 0,
    0x60: 12, 0x61: 12, 0x62: 12, 0x63: 12, 0x64: 12, 0x68: 4, 0x69: 4, 0x6a: 4, 0x6b: 4, 0x6c: 4,
    0x78: 0, 0x79: 0, 0x7a: 0, 0x7b: 0, 0x7c: 0, 0x88: 0, 0x89: 0, 0x8a: 0, 0x8b: 0, 0x8c: 0,
    0xa0: 2, 0xff: 0,
};

interface PixMap {
    rowBytes: number;
    top: number; left: number; bottom: number; right: number;
    packType: number;
    pixelSize: number;
    cmpCount: number;
}

/** The size of a region (a u16 size that counts itself). */
const regionSize = (b: Uint8Array, p: number): number => Math.max(10, u16be(b, p));

const readPixels = (b: Uint8Array, pos: number, pm: PixMap, indexed: Uint8Array | null, direct: boolean): { decoded: Decoded; end: number } => {
    const width = pm.right - pm.left;
    const height = pm.bottom - pm.top;
    checkSize(width, height);
    const rgba = newRgba(width, height);
    const rowBytes = pm.rowBytes;
    const packed = rowBytes >= 8 && pm.packType !== 1;
    const rowBuf = new Uint8Array(Math.max(rowBytes, width * 4));
    let p = pos;
    for (let y = 0; y < height; y++) {
        if (!packed) {
            rowBuf.fill(0);
            rowBuf.set(b.subarray(p, p + rowBytes));
            p += rowBytes;
        } else {
            const count = rowBytes > 250 ? u16be(b, p) : at(b, p);
            p += rowBytes > 250 ? 2 : 1;
            const rowEnd = p + count;
            if (direct && pm.pixelSize === 16) {
                // PackBits over 16-bit units
                const units = new Uint8Array(rowBytes);
                let o = 0;
                while (o < width && p < rowEnd) {
                    const n = (b[p++] << 24) >> 24;
                    if (n >= 0) {
                        for (let i = 0; i <= n && o < width; i++, o++, p += 2) { units[o * 2] = at(b, p); units[o * 2 + 1] = at(b, p + 1); }
                    } else if (n !== -128) {
                        const hi = at(b, p); const lo = at(b, p + 1); p += 2;
                        for (let i = 0; i < 1 - n && o < width; i++, o++) { units[o * 2] = hi; units[o * 2 + 1] = lo; }
                    }
                }
                rowBuf.set(units);
            } else {
                rowBuf.fill(0);
                unpackBits(b.subarray(0, rowEnd), p, rowBuf, 0, direct && pm.pixelSize === 32 ? pm.cmpCount * width : rowBytes);
            }
            p = rowEnd;
        }
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (!direct) {
                const bits = pm.pixelSize;
                const bit = x * bits;
                const v = (rowBuf[bit >> 3] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
                put(rgba, i, indexed![v * 3] ?? 0, indexed![v * 3 + 1] ?? 0, indexed![v * 3 + 2] ?? 0);
            } else if (pm.pixelSize === 16) {
                const v = (rowBuf[x * 2] << 8) | rowBuf[x * 2 + 1];
                put(rgba, i, ((v >> 10) & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, (v & 31) * 255 / 31);
            } else if (packed) {
                // planar: R row, G row, B row (and a leading pad plane when only 3 components are stored)
                const base = pm.cmpCount === 4 ? width : 0;
                put(rgba, i, rowBuf[base + x], rowBuf[base + width + x], rowBuf[base + width * 2 + x]);
            } else {
                put(rgba, i, rowBuf[x * 4 + 1], rowBuf[x * 4 + 2], rowBuf[x * 4 + 3]);
            }
        }
    }
    const bits = direct ? `RGB ${pm.pixelSize === 16 ? 15 : 24}-bit` : undefined;
    return {
        decoded: { width, height, rgba, format: 'PICT', ...(bits ? { bits } : { colors: indexed ? indexed.length / 3 : 2 }) },
        end: p,
    };
};

/** An embedded QuickTime-compressed picture: a JPEG found inside the opcode's body. */
const embeddedJpeg = async (body: Uint8Array): Promise<Decoded | null> => {
    let desc = -1;
    for (let i = 0; i + 4 < body.length; i++) if (body[i] === 0x6a && body[i + 1] === 0x70 && body[i + 2] === 0x65 && body[i + 3] === 0x67) { desc = i; break; }
    if (desc < 0) return null;
    for (let i = desc; i + 3 < body.length; i++) {
        if (body[i] === 0xff && body[i + 1] === 0xd8 && body[i + 2] === 0xff) {
            const image = await decodeWithBrowser(body.subarray(i), 'image/jpeg');
            return { ...image, format: 'PICT (JPEG)', bits: 'RGB 24-bit' };
        }
    }
    return null;
};

/**
 * Macintosh PICT (.pict .pct): the QuickDraw opcodes are walked and the first
 * picture they carry is drawn: PackBitsRect and DirectBitsRect bitmaps, or an
 * embedded JPEG. Lines, text and shapes are skipped (it is the photo that
 * a PICT is opened to see). Version 1 pictures have none of these.
 */
export const decodePict = async (file: Uint8Array): Promise<Decoded> => {
    // an optional 512-byte empty header
    let start = 0;
    const isVersion2 = (o: number): boolean => u16be(file, o + 10) === 0x0011 && u16be(file, o + 12) === 0x02ff;
    if (file.length > 522 && isVersion2(512) && !isVersion2(0)) start = 512;
    if (file.length < start + 40 || !isVersion2(start)) return fail('not a PICT version 2 file');
    const b = file;
    let pos = start + 10 + 4; // size, frame, then 0011 02FF
    const align = (p: number): number => (((p - start) & 1) ? p + 1 : p);
    while (pos + 2 <= b.length) {
        const op = u16be(b, pos);
        pos += 2;
        let next: number;
        if (op === 0x0c00) {
            next = pos + 24;
        } else if (op === 0xff) {
            break;
        } else if (op === 0x01 || op === 0x70 || op === 0x71 || op === 0x72 || op === 0x73 || op === 0x74 || op === 0x80 || op === 0x81 || op === 0x82 || op === 0x83 || op === 0x84) {
            next = pos + regionSize(b, pos);
        } else if (op === 0x90 || op === 0x91 || op === 0x98 || op === 0x99 || op === 0x9a || op === 0x9b) {
            const direct = op === 0x9a || op === 0x9b;
            const region = op === 0x91 || op === 0x99 || op === 0x9b;
            let p = pos;
            if (direct) p += 4; // baseAddr
            const rawRowBytes = u16be(b, p);
            const isPixMap = (rawRowBytes & 0x8000) !== 0;
            const pm: PixMap = {
                rowBytes: rawRowBytes & 0x3fff,
                top: s16(b, p + 2), left: s16(b, p + 4), bottom: s16(b, p + 6), right: s16(b, p + 8),
                packType: 0, pixelSize: 1, cmpCount: 1,
            };
            p += 10;
            let table: Uint8Array | null = null;
            if (isPixMap) {
                pm.packType = u16be(b, p + 2);
                // pmVersion(2) packType(2) packSize(4) hRes(4) vRes(4) pixelType(2) pixelSize(2) cmpCount(2) cmpSize(2) planeBytes(4) pmTable(4) pmReserved(4)
                pm.pixelSize = u16be(b, p + 18);
                pm.cmpCount = u16be(b, p + 20);
                p += 36;
                if (!direct) {
                    const flags = u16be(b, p + 4);
                    const n = u16be(b, p + 6) + 1;
                    if (n > 256) return fail('bad PICT colour table');
                    table = new Uint8Array(256 * 3);
                    for (let i = 0; i < n; i++) {
                        const e = p + 8 + i * 8;
                        const idx = flags & 0x8000 ? i : u16be(b, e) & 0xff;
                        table[idx * 3] = b[e + 2]; table[idx * 3 + 1] = b[e + 4]; table[idx * 3 + 2] = b[e + 6];
                    }
                    p += 8 + n * 8;
                }
            } else {
                table = new Uint8Array([255, 255, 255, 0, 0, 0]);
            }
            p += 16 + 2; // srcRect, dstRect, mode
            if (region) p += regionSize(b, p);
            if (![1, 2, 4, 8, 16, 32].includes(pm.pixelSize)) return fail('unsupported PICT depth');
            return readPixels(b, p, pm, table, direct).decoded;
        } else if (op === 0x8200 || op === 0x8201) {
            const size = u32be(b, pos);
            const body = b.subarray(pos + 4, pos + 4 + size);
            if (op === 0x8200) {
                const jpeg = await embeddedJpeg(body);
                if (jpeg) return jpeg;
            }
            next = pos + 4 + size;
        } else if (op === 0x28) {
            next = pos + 5 + at(b, pos + 4);
        } else if (op === 0x29 || op === 0x2a) {
            next = pos + 2 + at(b, pos + 1);
        } else if (op === 0x2b) {
            next = pos + 3 + at(b, pos + 2);
        } else if (op === 0x2c) {
            next = pos + 2 + u16be(b, pos);
        } else if (op === 0xa1) {
            next = pos + 4 + u16be(b, pos + 2);
        } else if (op in FIXED) {
            next = pos + FIXED[op];
        } else if (op >= 0xa2 && op <= 0xaf) {
            next = pos + 2 + u16be(b, pos);
        } else if (op >= 0xb0 && op <= 0xcf) {
            next = pos;
        } else if ((op >= 0xd0 && op <= 0xfe) || op >= 0x8100) {
            next = pos + 4 + u32be(b, pos);
        } else if (op >= 0x100 && op <= 0x7fff) {
            next = pos + (op >> 8) * 2;
        } else if (op >= 0x8000 && op <= 0x80ff) {
            next = pos;
        } else {
            return fail(`unsupported PICT opcode 0x${op.toString(16)}`);
        }
        pos = align(next);
    }
    return fail('PICT carries no bitmap');
};

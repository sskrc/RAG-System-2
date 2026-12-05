// Finding a picture inside bytes that are not an image format themselves, and
// making what is found something an <img> can show: a PNG or JPEG is used as
// it is, a bare DIB (what Windows stores in a property set, a DWG header, a
// RIFF DISP chunk) gets the 14 byte BMP file header it lacks.

export interface FoundImage {
    bytes: Uint8Array;
    mime: string;
    width: number | null;
    height: number | null;
}

/** Largest picture side a DIB header may claim. */
const MAX_SIDE = 16384;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b: Uint8Array, o: number) => u32(b, o) | 0;
const be32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const hasAt = (b: Uint8Array, o: number, sig: readonly number[]) => {
    if (o < 0 || o + sig.length > b.length) return false;
    for (let i = 0; i < sig.length; i++) if (b[o + i] !== sig[i]) return false;
    return true;
};

/** Where the bytes of `needle` first occur in `hay` at or after `from`; -1 when they do not. */
export function indexOfBytes(hay: Uint8Array, needle: readonly number[], from = 0): number {
    let i = hay.indexOf(needle[0], from);
    while (i >= 0 && i + needle.length <= hay.length) {
        if (hasAt(hay, i, needle)) return i;
        i = hay.indexOf(needle[0], i + 1);
    }
    return -1;
}

/** The end of the PNG that starts at `start` (walking its chunks to IEND), or -1 when it is not a whole PNG. */
function pngEnd(b: Uint8Array, start: number): number {
    let o = start + 8;
    if (o + 12 > b.length || be32(b, o) !== 13 || b[o + 4] !== 0x49 || b[o + 5] !== 0x48) return -1;
    for (let guard = 0; guard < 4096 && o + 12 <= b.length; guard++) {
        const len = be32(b, o);
        const isEnd = b[o + 4] === 0x49 && b[o + 5] === 0x45 && b[o + 6] === 0x4e && b[o + 7] === 0x44;
        const next = o + 12 + len;
        if (next > b.length) return -1;
        if (isEnd) return next;
        o = next;
    }
    return -1;
}

/** Every whole PNG in the bytes, in file order (at most `max`). */
export function findPngs(b: Uint8Array, max = 8, from = 0, to = b.length): FoundImage[] {
    const out: FoundImage[] = [];
    const view = to < b.length ? b.subarray(0, to) : b;
    let i = indexOfBytes(view, PNG_SIGNATURE, from);
    while (i >= 0 && out.length < max) {
        const end = pngEnd(view, i);
        if (end > 0) {
            out.push({ bytes: view.subarray(i, end), mime: 'image/png', width: be32(view, i + 16), height: be32(view, i + 20) });
            i = indexOfBytes(view, PNG_SIGNATURE, end);
        } else {
            i = indexOfBytes(view, PNG_SIGNATURE, i + 8);
        }
    }
    return out;
}

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
    let o = 2;
    while (o + 9 < b.length) {
        if (b[o] !== 0xff) { o++; continue; }
        const marker = b[o + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) { o += marker === 0xff ? 1 : 2; continue; }
        const len = (b[o + 2] << 8) | b[o + 3];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { height: (b[o + 5] << 8) | b[o + 6], width: (b[o + 7] << 8) | b[o + 8] };
        }
        if (len < 2) return null;
        o += 2 + len;
    }
    return null;
}

/** A PNG, a JPEG or a BMP file at the start of `b` (trailing bytes allowed), or null. */
export function imageAtStart(b: Uint8Array): FoundImage | null {
    if (hasAt(b, 0, PNG_SIGNATURE)) {
        const end = pngEnd(b, 0);
        return end > 0 ? { bytes: b.subarray(0, end), mime: 'image/png', width: be32(b, 16), height: be32(b, 20) } : null;
    }
    if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
        const size = jpegSize(b);
        return { bytes: b, mime: 'image/jpeg', width: size?.width ?? null, height: size?.height ?? null };
    }
    if (b.length > 30 && b[0] === 0x42 && b[1] === 0x4d) {
        const size = u32(b, 2);
        const header = u32(b, 14);
        if (header !== 12 && header !== 40 && header !== 108 && header !== 124) return null;
        const bytes = size > 30 && size <= b.length ? b.subarray(0, size) : b;
        return header === 12
            ? { bytes, mime: 'image/bmp', width: u16(b, 18), height: u16(b, 20) }
            : { bytes, mime: 'image/bmp', width: i32(b, 18), height: Math.abs(i32(b, 22)) };
    }
    return null;
}

/**
 * A device independent bitmap at `offset` (BITMAPINFOHEADER and later, no file
 * header) as a BMP file, or null when the header does not hold together.
 */
export function dibAt(b: Uint8Array, offset: number): FoundImage | null {
    if (offset < 0 || offset + 40 > b.length) return null;
    const header = u32(b, offset);
    if (header !== 40 && header !== 108 && header !== 124) return null;
    const width = i32(b, offset + 4);
    const rawHeight = i32(b, offset + 8);
    const height = Math.abs(rawHeight);
    const planes = u16(b, offset + 12);
    const bits = u16(b, offset + 14);
    const compression = u32(b, offset + 16);
    if (planes !== 1 || width <= 0 || width > MAX_SIDE || height === 0 || height > MAX_SIDE) return null;
    if (![1, 4, 8, 16, 24, 32].includes(bits)) return null;
    if (compression > 3) return null;
    const used = u32(b, offset + 32);
    const palette = bits <= 8 ? (used > 0 && used <= 256 ? used : 1 << bits) : used > 0 && used <= 256 ? used : 0;
    const masks = header === 40 && compression === 3 ? 12 : 0;
    const dataOffset = 14 + header + masks + palette * 4;
    const pixels = b.subarray(offset);
    if (pixels.length < header + masks + palette * 4) return null;
    const file = new Uint8Array(14 + pixels.length);
    file[0] = 0x42;
    file[1] = 0x4d;
    new DataView(file.buffer).setUint32(2, file.length, true);
    new DataView(file.buffer).setUint32(10, dataOffset, true);
    file.set(pixels, 14);
    return { bytes: file, mime: 'image/bmp', width, height };
}

/** The first of a PNG, JPEG, BMP or DIB that `b` is, looking at offsets `at` in turn. */
export function anyImage(b: Uint8Array, at: readonly number[] = [0]): FoundImage | null {
    for (const o of at) {
        const view = o === 0 ? b : b.subarray(o);
        const found = imageAtStart(view) ?? dibAt(b, o);
        if (found) return found;
    }
    return null;
}

/**
 * The bitmap inside a Windows metafile that is only a frame for one: Office
 * and 3ds Max thumbnails are a WMF whose single record (StretchDIBits and kin)
 * carries the DIB. Anything drawn with vector records is not read.
 */
export function wmfBitmap(b: Uint8Array): FoundImage | null {
    // The clipboard form puts an 8 byte METAFILEPICT in front, a placeable one a 22 byte header.
    let o = -1;
    for (let i = 0; i < Math.min(40, b.length - 18); i++) {
        if (u32(b, i) === 0x9ac6cdd7) { o = i + 22; break; }
        if ((b[i] === 1 || b[i] === 2) && b[i + 1] === 0 && b[i + 2] === 9 && b[i + 3] === 0) { o = i; break; }
    }
    if (o < 0) return null;
    o += u16(b, o + 2) * 2;
    // Offset of the DIB in each record that can hold one.
    const dibOffset: Record<number, number> = { 0x0f43: 28, 0x0b41: 26, 0x0d33: 24, 0x0940: 22 };
    for (let n = 0; n < 4096 && o + 8 <= b.length; n++) {
        const words = u32(b, o);
        const func = u16(b, o + 4);
        if (words < 3 || o + words * 2 > b.length) return null;
        const at = dibOffset[func];
        if (at !== undefined) {
            const found = dibAt(b.subarray(o, o + words * 2), at);
            if (found) return found;
        }
        if (func === 0) return null;
        o += words * 2;
    }
    return null;
}

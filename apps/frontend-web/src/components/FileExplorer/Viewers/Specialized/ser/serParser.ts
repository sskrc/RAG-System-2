// SER (Lucam-Recorder / FireCapture / SharpCap): the planetary-imaging video container.
//   178-byte header, then FrameCount frames of Width x Height x planes samples, then (optional)
//   FrameCount 64-bit UTC timestamps. Everything is little endian except the pixel data, whose
//   order is the header's LittleEndian field (0 = big endian, 1 = little endian).

export const SER_HEADER_BYTES = 178;
const SIGNATURE = 'LUCAM-RECORDER';
/** Larger than any sensor; a header that says more is damaged. */
const MAX_DIMENSION = 32768;

export type SerBayer = 'RGGB' | 'GRBG' | 'GBRG' | 'BGGR';

export interface SerHeader {
    colorId: number;
    /** Name of the colour layout as the format calls it. */
    colorName: string;
    /** The Bayer tile when the frames are a mosaic that can be expanded. */
    bayer: SerBayer | null;
    /** Samples per pixel in the file: 3 for RGB / BGR, 1 otherwise. */
    planes: 1 | 3;
    bgr: boolean;
    littleEndian: boolean;
    width: number;
    height: number;
    depth: number;
    frameCount: number;
    observer: string;
    instrument: string;
    telescope: string;
    startLocal: Date | null;
    startUtc: Date | null;
    bytesPerSample: 1 | 2;
    frameBytes: number;
}

export class SerError extends Error {
    constructor(public code: 'NOT_SER' | 'BAD_HEADER' | 'TOO_SMALL') {
        super(code);
    }
}

const COLOR_NAMES = new Map<number, [string, SerBayer | null]>([
    [0, ['MONO', null]], [8, ['BAYER_RGGB', 'RGGB']], [9, ['BAYER_GRBG', 'GRBG']], [10, ['BAYER_GBRG', 'GBRG']],
    [11, ['BAYER_BGGR', 'BGGR']], [16, ['BAYER_CYYM', null]], [17, ['BAYER_YCMY', null]], [18, ['BAYER_YMCY', null]],
    [19, ['BAYER_MYYC', null]], [100, ['RGB', null]], [101, ['BGR', null]],
]);

/** .NET ticks (100 ns since 0001-01-01) as ms since the Unix epoch; null for 0 ("not set") or nonsense. */
const ticksToMs = (hi: number, lo: number): number | null => {
    if (hi === 0 && lo === 0) return null;
    const ms = (hi * 4294967296 + lo) / 10000 - 62135596800000;
    return Number.isFinite(ms) && ms > 0 && ms < 7258118400000 ? ms : null;
};

const ticksToDate = (hi: number, lo: number): Date | null => {
    const ms = ticksToMs(hi, lo);
    return ms === null ? null : new Date(ms);
};

const text = (bytes: Uint8Array, from: number, length: number): string => {
    let end = from;
    while (end < from + length && bytes[end] !== 0) end++;
    let s = '';
    for (let i = from; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s.trim();
};

export function looksLikeSer(head: Uint8Array): boolean {
    if (head.length < SIGNATURE.length) return false;
    for (let i = 0; i < SIGNATURE.length; i++) if (head[i] !== SIGNATURE.charCodeAt(i)) return false;
    return true;
}

export function parseSerHeader(bytes: Uint8Array): SerHeader {
    if (!looksLikeSer(bytes)) throw new SerError('NOT_SER');
    if (bytes.length < SER_HEADER_BYTES) throw new SerError('TOO_SMALL');
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const colorId = v.getInt32(18, true);
    const littleEndian = v.getInt32(22, true) !== 0;
    const width = v.getInt32(26, true);
    const height = v.getInt32(30, true);
    const depth = v.getInt32(34, true);
    const frameCount = v.getInt32(38, true);
    const [colorName, bayer] = COLOR_NAMES.get(colorId) ?? [`ID ${colorId}`, null];
    if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION || depth < 1 || depth > 16 || frameCount < 0) {
        throw new SerError('BAD_HEADER');
    }
    const planes = colorId === 100 || colorId === 101 ? 3 : 1;
    const bytesPerSample = depth > 8 ? 2 : 1;
    return {
        colorId, colorName, bayer, planes, bgr: colorId === 101, littleEndian, width, height, depth, frameCount,
        observer: text(bytes, 42, 40), instrument: text(bytes, 82, 40), telescope: text(bytes, 122, 40),
        startLocal: ticksToDate(v.getUint32(166, true), v.getUint32(162, true)),
        startUtc: ticksToDate(v.getUint32(174, true), v.getUint32(170, true)),
        bytesPerSample, frameBytes: width * height * planes * bytesPerSample,
    };
}

/** Where frame `index` starts in the file. */
export const frameOffset = (h: SerHeader, index: number): number => SER_HEADER_BYTES + index * h.frameBytes;

/** Where the timestamp table starts, and whether a file of `size` bytes holds all of it. */
export function trailerRange(h: SerHeader, size: number): [number, number] | null {
    const start = frameOffset(h, h.frameCount);
    const end = start + h.frameCount * 8;
    return h.frameCount > 0 && size >= end ? [start, end] : null;
}

/** Frame timestamps in ms since the Unix epoch (UTC); null where the table has a 0. */
export function parseTrailer(bytes: Uint8Array, frameCount: number): Array<number | null> {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out: Array<number | null> = [];
    for (let i = 0; i < frameCount && i * 8 + 8 <= bytes.length; i++) {
        out.push(ticksToMs(v.getUint32(i * 8 + 4, true), v.getUint32(i * 8, true)));
    }
    return out;
}

/** The samples of one frame, in file order (interleaved when `planes` is 3), as 16-bit values. */
export function readSamples(h: SerHeader, bytes: Uint8Array, offset: number): Uint16Array {
    const count = h.width * h.height * h.planes;
    const out = new Uint16Array(count);
    if (h.bytesPerSample === 1) {
        for (let i = 0; i < count; i++) out[i] = bytes[offset + i];
        return out;
    }
    const lo = h.littleEndian ? 0 : 1;
    for (let i = 0, p = offset; i < count; i++, p += 2) out[i] = bytes[p + lo] | (bytes[p + 1 - lo] << 8);
    return out;
}

/** Bilinear demosaic of a Bayer mosaic into interleaved RGB. */
export function debayer(mono: Uint16Array, width: number, height: number, pattern: SerBayer): Uint16Array {
    const out = new Uint16Array(width * height * 3);
    // Tile positions (x & 1, y & 1) of the red and blue sites.
    const [rx, ry] = pattern === 'RGGB' ? [0, 0] : pattern === 'GRBG' ? [1, 0] : pattern === 'GBRG' ? [0, 1] : [1, 1];
    const [bx, by] = [1 - rx, 1 - ry];
    const at = (x: number, y: number) => mono[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const sx = x & 1, sy = y & 1;
            const o = (y * width + x) * 3;
            const here = mono[y * width + x];
            const cross = (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1) + 2) >> 2;
            const diagonal = (at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1) + 2) >> 2;
            const horizontal = (at(x - 1, y) + at(x + 1, y) + 1) >> 1;
            const vertical = (at(x, y - 1) + at(x, y + 1) + 1) >> 1;
            if (sx === rx && sy === ry) {
                out[o] = here; out[o + 1] = cross; out[o + 2] = diagonal;
            } else if (sx === bx && sy === by) {
                out[o] = diagonal; out[o + 1] = cross; out[o + 2] = here;
            } else {
                // A green site: the red neighbours lie along its row when it shares the red row.
                const redRow = sy === ry;
                out[o] = redRow ? horizontal : vertical;
                out[o + 1] = here;
                out[o + 2] = redRow ? vertical : horizontal;
            }
        }
    }
    return out;
}

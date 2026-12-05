// What every decoder of the retro-image family hands back: 8-bit RGBA pixels
// (and, for the HDR formats, the float samples they came from).

/** A file the decoder cannot read (a bad header, a cut stream, a variant it does not draw). */
class RetroImageError extends Error {}

/** The pixel ceiling: 32 Mpx is 128 MB of RGBA, the most a tab is asked to hold at once. */
const MAX_PIXELS = 32 * 1024 * 1024;

/** The most frames an animated file (Aseprite, Piskel) is decoded to. */
export const MAX_FRAMES = 200;

/** Float samples a log or linear format keeps, tone-mapped for the screen by the viewer. */
export interface HdrSamples {
    /** RGB triples, `width * height * 3` floats, top row first. */
    data: Float32Array;
    /** True when the values are scene-linear light (they are tone-mapped and gamma-encoded); false when they are already display values in 0..1. */
    linear: boolean;
}

export interface Decoded {
    width: number;
    height: number;
    /** RGBA, `width * height * 4`, top row first (the first frame of an animation). */
    rgba: Uint8ClampedArray;
    /** The format's name with its variant ("PCX", "IFF ILBM HAM6"). */
    format: string;
    /** The palette size when the picture is indexed. */
    colors?: number;
    /** The sample layout when it is not indexed ("RGB 24-bit", "RGBA 32-bit"). */
    bits?: string;
    /** Every frame of an animation (the first is `rgba`), and each one's duration. */
    frames?: Uint8ClampedArray[];
    durationsMs?: number[];
    hdr?: HdrSamples;
}

export type DecodeResult = Decoded | Promise<Decoded>;
export type Decoder = (bytes: Uint8Array) => DecodeResult;

export const fail = (message: string): never => {
    throw new RetroImageError(message);
};

/** The size a header states, checked before an allocation is made from it. */
export const checkSize = (width: number, height: number): void => {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) fail('bad size');
    if (width * height > MAX_PIXELS) fail('image too large');
};

export const newRgba = (width: number, height: number): Uint8ClampedArray => {
    checkSize(width, height);
    return new Uint8ClampedArray(width * height * 4);
};

export const u16be = (b: Uint8Array, o: number): number => (b[o] << 8) | b[o + 1];
export const u32be = (b: Uint8Array, o: number): number => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
export const u16le = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
export const u32le = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export const ascii = (b: Uint8Array, o: number, n: number): string => {
    let s = '';
    for (let i = o; i < o + n && i < b.length; i++) s += String.fromCharCode(b[i]);
    return s;
};

/** A byte read that is 0 past the end, so a cut file ends in black rather than throwing in a loop. */
export const at = (b: Uint8Array, o: number): number => (o >= 0 && o < b.length ? b[o] : 0);

/** Sets pixel `i` (an index in pixels) of an RGBA buffer. */
export const put = (out: Uint8ClampedArray, i: number, r: number, g: number, b: number, a = 255): void => {
    const o = i * 4;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = a;
};

/** A palette (RGB bytes) as an RGBA lookup. */
export type Palette = Uint8Array;

/** The browser's decoder for an embedded PNG or JPEG, as RGBA at its own size. */
export const decodeWithBrowser = async (
    bytes: Uint8Array,
    mime: string,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> => {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
    } catch {
        return fail('embedded image does not decode');
    }
    try {
        checkSize(bitmap.width, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return fail('canvas unavailable');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        return { width: bitmap.width, height: bitmap.height, rgba: data };
    } finally {
        bitmap.close();
    }
};

/** PackBits (Mac, TIFF, IFF ByteRun1) from `src` at `pos` until `outLen` bytes are made; returns the new position. */
export const unpackBits = (src: Uint8Array, pos: number, out: Uint8Array, outOffset: number, outLen: number): number => {
    let o = 0;
    while (o < outLen && pos < src.length) {
        const n = (src[pos++] << 24) >> 24;
        if (n >= 0) {
            const count = n + 1;
            for (let i = 0; i < count && o < outLen; i++) out[outOffset + o++] = at(src, pos++);
        } else if (n !== -128) {
            const count = 1 - n;
            const v = at(src, pos++);
            for (let i = 0; i < count && o < outLen; i++) out[outOffset + o++] = v;
        }
    }
    return pos;
};

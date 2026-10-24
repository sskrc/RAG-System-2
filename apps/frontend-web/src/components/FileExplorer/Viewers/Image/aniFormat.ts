/**
 * Animated cursors (`.ani`, a RIFF `ACON`): the frames and the steps that
 * show them (chat-features-2026-10-22.md Y). The server's thumbnail reads the
 * same format with the same limits (`common/ani_cursor.rs`).
 *
 * Every length is checked before it is used. The format's history is a list
 * of readers that trusted it: CVE-2007-0038 read a second `anih` into a
 * fixed buffer without looking at its length, and MS05-002 stopped on a
 * frame count or a rate of 0. Here every chunk stays inside its parent,
 * `anih` comes once and is 36 bytes, the counts are bounded, `rate` and
 * `seq ` are exactly one word per step, and `seq ` names frames that exist.
 */

export const ANI_LIMITS = {
    /** Real cursors are a few hundred KB at most. */
    maxFileBytes: 16 * 1024 * 1024,
    maxFrames: 512,
    /** Chunks in the whole file, at every level. */
    maxChunks: 4096,
    /** `RIFF` holds `LIST`, which holds the frames; nothing goes deeper. */
    maxDepth: 2,
    /** Images in one frame's icon directory. */
    maxIconEntries: 64,
    /** The ICO directory cannot describe a larger image. */
    maxFrameSide: 256,
} as const;

/** A step's display time when the file gives 0 or none: 10 jiffies (1/6 s). */
export const DEFAULT_JIFFIES = 10;
const JIFFY_MS = 1000 / 60;
/** `anih` flag: the frames are icons, not raw bitmaps. */
const AF_ICON = 1;

export class AniFormatError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'AniFormatError';
    }
}

export interface AniStep {
    /** Index into `frames`. */
    frame: number;
    durationMs: number;
}

export interface ParsedAni {
    /** Each frame as an ICO (a CUR frame is rewritten as one: `frameAsIco`). */
    frames: Uint8Array[];
    steps: AniStep[];
}

interface Found {
    header?: { frames: number; steps: number; jifRate: number; flags: number };
    frames: Uint8Array[];
    rate?: Uint8Array;
    seq?: Uint8Array;
    chunks: number;
}

const tag = (view: DataView, at: number) =>
    String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

const walk = (bytes: Uint8Array, view: DataView, start: number, end: number, depth: number, inFrames: boolean, found: Found) => {
    let at = start;
    while (end - at >= 8) {
        found.chunks += 1;
        if (found.chunks > ANI_LIMITS.maxChunks) throw new AniFormatError('too many chunks');
        const id = tag(view, at);
        const length = view.getUint32(at + 4, true);
        const dataStart = at + 8;
        if (length > end - dataStart) throw new AniFormatError('a chunk is longer than its parent');
        const data = bytes.subarray(dataStart, dataStart + length);
        if (inFrames) {
            if (id === 'icon') {
                if (found.frames.length >= ANI_LIMITS.maxFrames) throw new AniFormatError('too many frames');
                found.frames.push(data);
            }
        } else if (id === 'anih') {
            if (found.header) throw new AniFormatError('a second anih');
            const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
            if (length !== 36 || header.getUint32(0, true) !== 36) throw new AniFormatError('anih is not 36 bytes');
            found.header = {
                frames: header.getUint32(4, true),
                steps: header.getUint32(8, true),
                jifRate: header.getUint32(28, true),
                flags: header.getUint32(32, true),
            };
        } else if (id === 'rate') {
            if (found.rate) throw new AniFormatError('a second rate');
            found.rate = data;
        } else if (id === 'seq ') {
            if (found.seq) throw new AniFormatError('a second seq');
            found.seq = data;
        } else if (id === 'LIST') {
            if (length < 4) throw new AniFormatError('a LIST without its type');
            if (depth >= ANI_LIMITS.maxDepth) throw new AniFormatError('nested too deep');
            walk(bytes, view, dataStart + 4, dataStart + length, depth + 1, tag(view, dataStart) === 'fram', found);
        }
        // Odd lengths are padded to even; the last pad may be missing.
        at = Math.min(dataStart + length + (length & 1), end);
    }
};

/** One word per step. */
const words = (data: Uint8Array, steps: number, what: string): number[] => {
    if (data.byteLength !== steps * 4) throw new AniFormatError(what);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return Array.from({ length: steps }, (_, i) => view.getUint32(i * 4, true));
};

export const parseAni = (bytes: Uint8Array): ParsedAni => {
    if (bytes.byteLength > ANI_LIMITS.maxFileBytes) throw new AniFormatError('too large');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 12 || tag(view, 0) !== 'RIFF' || tag(view, 8) !== 'ACON') {
        throw new AniFormatError('not an ANI');
    }
    const riffLength = view.getUint32(4, true);
    if (riffLength < 4 || riffLength > bytes.byteLength - 8) throw new AniFormatError('the RIFF length runs past the file');
    const found: Found = { frames: [], chunks: 0 };
    walk(bytes, view, 12, 8 + riffLength, 1, false, found);

    const header = found.header;
    if (!header) throw new AniFormatError('no anih');
    const inRange = (n: number) => n >= 1 && n <= ANI_LIMITS.maxFrames;
    if (!inRange(header.frames) || !inRange(header.steps)) throw new AniFormatError('frame or step count out of range');
    if ((header.flags & AF_ICON) === 0) throw new AniFormatError('raw-bitmap frames are not read');
    if (found.frames.length !== header.frames) throw new AniFormatError('the frame count does not match the icons');
    const rates = found.rate ? words(found.rate, header.steps, 'rate is not one word per step') : null;
    const sequence = found.seq ? words(found.seq, header.steps, 'seq is not one word per step') : null;
    if (sequence?.some((frame) => frame >= header.frames)) throw new AniFormatError('seq names a frame that does not exist');

    const fallback = header.jifRate || DEFAULT_JIFFIES;
    const steps = Array.from({ length: header.steps }, (_, i): AniStep => ({
        // Without `seq `, the steps show the frames in order.
        frame: sequence ? sequence[i] : i % header.frames,
        durationMs: (rates?.[i] || fallback) * JIFFY_MS,
    }));
    return { frames: found.frames.map(frameAsIco), steps };
};

/**
 * A frame's icon directory checked and made an ICO. A CUR differs only in its
 * type (2) and in hotspots where an ICO has planes and bit depth, which a
 * decoder would read as a depth.
 */
export const frameAsIco = (frame: Uint8Array): Uint8Array => {
    if (frame.byteLength < 6) throw new AniFormatError('truncated icon');
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const kind = view.getUint16(2, true);
    const count = view.getUint16(4, true);
    if (view.getUint16(0, true) !== 0 || (kind !== 1 && kind !== 2)) throw new AniFormatError('not an icon');
    if (count === 0 || count > ANI_LIMITS.maxIconEntries) throw new AniFormatError('icon entry count out of range');
    const directoryEnd = 6 + count * 16;
    if (frame.byteLength < directoryEnd) throw new AniFormatError('truncated icon directory');
    const ico = frame.slice();
    const out = new DataView(ico.buffer);
    for (let entry = 0; entry < count; entry += 1) {
        const at = 6 + entry * 16;
        const size = view.getUint32(at + 8, true);
        const offset = view.getUint32(at + 12, true);
        if (size === 0 || offset < directoryEnd || offset + size > frame.byteLength) {
            throw new AniFormatError('an icon image lies outside the frame');
        }
        // The directory's byte for a side says 256 at the most; the image's
        // own header can say more, and a decoder believes it.
        assertWithinCursorSize(frame.subarray(offset, offset + size));
        if (kind === 2) {
            out.setUint16(at + 4, 1, true);
            out.setUint16(at + 6, 0, true);
        }
    }
    out.setUint16(2, 1, true);
    return ico;
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * An icon image's own sides, read from its header before the browser is
 * asked to decode it: a PNG's IHDR, or a bitmap's header (whose height
 * counts the mask too, so twice).
 */
const assertWithinCursorSize = (image: Uint8Array) => {
    const side = ANI_LIMITS.maxFrameSide;
    const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
    const tooBig = () => new AniFormatError('an icon image is larger than a cursor');
    if (image.byteLength >= 8 && PNG_SIGNATURE.every((byte, i) => image[i] === byte)) {
        if (image.byteLength < 24) throw new AniFormatError('a truncated PNG frame');
        const width = view.getUint32(16, false);
        const height = view.getUint32(20, false);
        if (width === 0 || height === 0 || width > side || height > side) throw tooBig();
        return;
    }
    if (image.byteLength < 12 || view.getUint32(0, true) < 12) throw new AniFormatError('a bitmap frame without its header');
    const width = view.getInt32(4, true);
    const height = view.getInt32(8, true);
    if (width <= 0 || width > side || height === 0 || Math.abs(height) > 2 * side) throw tooBig();
};

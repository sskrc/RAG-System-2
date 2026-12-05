/**
 * Blu-ray PGS subtitles (`.sup`): pictures, not text. A stream of segments, each `PG`, a 90 kHz
 * PTS and DTS (4 bytes each), a type and a 2-byte size. 0x16 is a presentation composition
 * (the objects on screen and where), 0x14 a palette (Y Cr Cb A entries), 0x15 an object (a
 * run-length coded bitmap, possibly in several segments), 0x80 the end of a display set.
 * A display set with no objects clears the screen. The bitmaps are kept packed and decoded
 * when one is shown.
 */

export interface PgsObject {
    x: number;
    y: number;
    width: number;
    height: number;
    /** The run-length coded rows. */
    rle: Uint8Array;
    /** 256 RGBA entries. */
    palette: Uint8ClampedArray;
}

export interface PgsSet {
    start: number;
    end: number;
    width: number;
    height: number;
    objects: PgsObject[];
}

class PgsError extends Error {}

const MAX_SETS = 20_000;
const MAX_BITMAP_PIXELS = 8_000_000;

export function isPgs(head: Uint8Array): boolean {
    return head.length >= 13 && head[0] === 0x50 && head[1] === 0x47;
}

function yuvPalette(entries: Map<number, [number, number, number, number]>): Uint8ClampedArray {
    const out = new Uint8ClampedArray(256 * 4);
    for (const [id, [y, cr, cb, a]] of entries) {
        // BT.709, limited range.
        const yy = 1.164 * (y - 16);
        out[id * 4] = yy + 1.793 * (cr - 128);
        out[id * 4 + 1] = yy - 0.213 * (cb - 128) - 0.533 * (cr - 128);
        out[id * 4 + 2] = yy + 2.112 * (cb - 128);
        out[id * 4 + 3] = a;
    }
    return out;
}

export function parsePgs(b: Uint8Array): PgsSet[] {
    if (!isPgs(b)) throw new PgsError('not a PGS stream');
    const sets: PgsSet[] = [];
    const palettes = new Map<number, Map<number, [number, number, number, number]>>();
    const pieces = new Map<number, { width: number; height: number; chunks: Uint8Array[] }>();
    let current: { pts: number; width: number; height: number; palette: number; objects: { id: number; x: number; y: number }[] } | null = null;
    let pos = 0;
    while (pos + 13 <= b.length && sets.length < MAX_SETS) {
        if (b[pos] !== 0x50 || b[pos + 1] !== 0x47) break;
        const pts = ((b[pos + 2] << 24) | (b[pos + 3] << 16) | (b[pos + 4] << 8) | b[pos + 5]) >>> 0;
        const type = b[pos + 10];
        const size = (b[pos + 11] << 8) | b[pos + 12];
        const body = b.subarray(pos + 13, Math.min(b.length, pos + 13 + size));
        pos += 13 + size;
        if (type === 0x16 && body.length >= 11) {
            const count = body[10];
            const objects: { id: number; x: number; y: number }[] = [];
            let o = 11;
            for (let i = 0; i < count && o + 8 <= body.length; i++) {
                objects.push({ id: (body[o] << 8) | body[o + 1], x: (body[o + 4] << 8) | body[o + 5], y: (body[o + 6] << 8) | body[o + 7] });
                o += body[o + 3] & 0x40 ? 16 : 8;
            }
            current = { pts, width: (body[0] << 8) | body[1], height: (body[2] << 8) | body[3], palette: body[9], objects };
            // A palette-only update draws nothing new: it is not a display set of its own.
            if (body[8] === 0x80 && count === 0) current = null;
        } else if (type === 0x14 && body.length >= 2) {
            const entries = palettes.get(body[0]) ?? new Map();
            for (let o = 2; o + 5 <= body.length; o += 5) entries.set(body[o], [body[o + 1], body[o + 2], body[o + 3], body[o + 4]]);
            palettes.set(body[0], entries);
        } else if (type === 0x15 && body.length >= 4) {
            const id = (body[0] << 8) | body[1];
            const flag = body[3];
            if (flag & 0x80) {
                if (body.length < 11) continue;
                pieces.set(id, { width: (body[7] << 8) | body[8], height: (body[9] << 8) | body[10], chunks: [body.subarray(11)] });
            } else pieces.get(id)?.chunks.push(body.subarray(4));
        } else if (type === 0x80 && current) {
            const palette = yuvPalette(palettes.get(current.palette) ?? new Map());
            const objects: PgsObject[] = [];
            for (const o of current.objects) {
                const piece = pieces.get(o.id);
                if (!piece) continue;
                let len = 0;
                for (const c of piece.chunks) len += c.length;
                const rle = new Uint8Array(len);
                let at = 0;
                for (const c of piece.chunks) { rle.set(c, at); at += c.length; }
                objects.push({ x: o.x, y: o.y, width: piece.width, height: piece.height, rle, palette });
            }
            sets.push({ start: current.pts / 90000, end: -1, width: current.width, height: current.height, objects });
            current = null;
        }
    }
    // A set lasts until the next one (a clearing set included).
    sets.forEach((s, i) => { s.end = i + 1 < sets.length ? sets[i + 1].start : s.start + 3; });
    const shown = sets.filter(s => s.objects.length > 0);
    if (shown.length === 0) throw new PgsError('no pictures');
    return shown;
}

/** Decode one object's bitmap to RGBA. */
export function pgsPixels(o: PgsObject): ImageData | null {
    const { width, height, rle, palette } = o;
    if (width <= 0 || height <= 0 || width * height > MAX_BITMAP_PIXELS) return null;
    const out = new ImageData(width, height);
    let x = 0;
    let y = 0;
    const put = (color: number, run: number) => {
        for (let i = 0; i < run && y < height; i++) {
            if (x < width) {
                const at = (y * width + x) * 4;
                out.data[at] = palette[color * 4];
                out.data[at + 1] = palette[color * 4 + 1];
                out.data[at + 2] = palette[color * 4 + 2];
                out.data[at + 3] = palette[color * 4 + 3];
            }
            x++;
        }
    };
    for (let i = 0; i < rle.length && y < height;) {
        const c = rle[i++];
        if (c !== 0) { put(c, 1); continue; }
        const f = rle[i++];
        if (f === undefined) break;
        if (f === 0) { x = 0; y++; continue; }
        if (f < 0x40) put(0, f);
        else if (f < 0x80) put(0, ((f & 0x3f) << 8) | rle[i++]);
        else if (f < 0xc0) put(rle[i++], f & 0x3f);
        else { const run = ((f & 0x3f) << 8) | rle[i++]; put(rle[i++], run); }
    }
    return out;
}

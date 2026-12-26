import { BLUE_TINT, GREEN_TINT, RED_TINT } from '../microscopy/palette';
import { MicroscopyError, type InfoRows, type MicroPlane, type MicroSeries } from '../microscopy/types';

// What the two slide-scanner readers (MIRAX and Hamamatsu VMS) share: reading
// their `.ini` text, a JPEG's size from its header, a picture decoded by the
// browser at a size that fits, and a picture offered to the microscopy viewer
// as a series of three colour planes.

export type Ini = Record<string, Record<string, string>>;

/** A holder without a prototype: the file names its keys, and `__proto__` or `constructor` in a plain object is the page's own. */
const holder = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/** `[Section]` and `key = value` lines. A key outside a section goes to `''` (the VMS file has a header section like any other). */
export function parseIni(text: string): Ini {
    const ini: Ini = holder();
    let current = '';
    for (const raw of (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith(';')) continue;
        const head = /^\[(.*)\]$/.exec(line);
        if (head) { current = head[1]; ini[current] ??= holder(); continue; }
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        (ini[current] ??= holder())[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return ini;
}

/** The size of a JPEG from its first frame header, or null when `head` holds none (it needs the bytes up to that marker). */
export function jpegSize(head: Uint8Array): { width: number; height: number } | null {
    if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return null;
    let p = 2;
    while (p + 9 < head.length) {
        if (head[p] !== 0xff) { p += 1; continue; }
        const marker = head[p + 1];
        if (marker === 0xff) { p += 1; continue; }
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { p += 2; continue; }
        const length = (head[p + 2] << 8) | head[p + 3];
        // Frame headers: SOF0-SOF15 except DHT (c4), JPG (c8) and DAC (cc).
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { height: (head[p + 5] << 8) | head[p + 6], width: (head[p + 7] << 8) | head[p + 8] };
        }
        p += 2 + length;
    }
    return null;
}

export interface Decoded { width: number; height: number; rgba: Uint8ClampedArray }

/**
 * A JPEG or PNG decoded at `maxSide` pixels or smaller on its long side (the
 * browser decodes straight to the smaller size, so a 12-megabyte map does not
 * become hundreds of megabytes of pixels).
 */
export async function decodeFitting(bytes: Uint8Array, maxSide: number, size?: { width: number; height: number }): Promise<Decoded> {
    const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
    const blob = new Blob([bytes as BlobPart], { type });
    let bitmap: ImageBitmap;
    try {
        const k = size ? Math.min(1, maxSide / Math.max(size.width, size.height)) : 1;
        bitmap = k < 1 && size
            ? await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(size.width * k)), resizeHeight: Math.max(1, Math.round(size.height * k)), resizeQuality: 'high' })
            : await createImageBitmap(blob);
    } catch {
        throw new MicroscopyError('UNSUPPORTED', 'a picture the browser cannot decode');
    }
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new MicroscopyError('UNSUPPORTED', 'no 2D canvas');
        ctx.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, rgba: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
    } finally {
        bitmap.close();
    }
}

/** A picture, decoded when the first plane is asked for, as the three colour planes of one series (drawn as they are, not window by window). */
export function pictureSeries(name: string, width: number, height: number, info: InfoRows, decode: () => Promise<Decoded>): MicroSeries {
    let decoded: Promise<Decoded> | null = null;
    return {
        name, width, height, sizeC: 3, sizeZ: 1, sizeT: 1, bits: 8, rgb: true, zLabel: 'z', info,
        channels: [{ name: 'R', color: RED_TINT }, { name: 'G', color: GREEN_TINT }, { name: 'B', color: BLUE_TINT }],
        async plane(c): Promise<MicroPlane> {
            decoded ??= decode();
            const pic = await decoded;
            const px = pic.width * pic.height;
            const out = new Uint8Array(px);
            for (let i = 0; i < px; i += 1) out[i] = pic.rgba[i * 4 + c];
            return { width: pic.width, height: pic.height, data: out };
        },
    };
}

export const num = (v: string | undefined): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
};

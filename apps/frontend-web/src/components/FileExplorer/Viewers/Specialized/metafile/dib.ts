// Device-independent bitmaps (BITMAPINFO + bits) as WMF and EMF carry them.

export interface Dib {
    width: number;
    height: number;
    /** The bitmap was stored bottom-up (the rows are already turned top-down in `rgba`). */
    bottomUp: boolean;
    rgba: Uint8ClampedArray<ArrayBuffer>;
}

const MAX_PIXELS = 40_000_000;

const maskShift = (mask: number): { shift: number; bits: number } => {
    if (!mask) return { shift: 0, bits: 0 };
    let shift = 0;
    while (((mask >>> shift) & 1) === 0) shift++;
    let bits = 0;
    while (((mask >>> (shift + bits)) & 1) === 1) bits++;
    return { shift, bits };
};

/** The bitmap at `bmi` (the header) with its bits at `bitsOff` (default: right after the header and palette), or null when it cannot be read. */
export const decodeDib = (buf: Uint8Array, bmi: number, bitsOff?: number): Dib | null => {
    if (bmi < 0 || bmi + 12 > buf.length) return null;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const hs = dv.getUint32(bmi, true);
    let width: number, height: number, bpp: number, comp = 0, clrUsed = 0, entry = 4;
    if (hs === 12) {
        width = dv.getUint16(bmi + 4, true);
        height = dv.getInt16(bmi + 6, true);
        bpp = dv.getUint16(bmi + 10, true);
        entry = 3;
    } else if (hs >= 40 && bmi + 40 <= buf.length) {
        width = dv.getInt32(bmi + 4, true);
        height = dv.getInt32(bmi + 8, true);
        bpp = dv.getUint16(bmi + 14, true);
        comp = dv.getUint32(bmi + 16, true);
        clrUsed = dv.getUint32(bmi + 32, true);
    } else return null;
    const bottomUp = height > 0;
    height = Math.abs(height);
    if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) return null;
    if (![1, 4, 8, 16, 24, 32].includes(bpp) || (comp !== 0 && comp !== 3)) return null;
    let masks = [0x7c00, 0x03e0, 0x001f, 0];
    let extra = 0;
    if (comp === 3) {
        if (hs >= 52 && bmi + 52 <= buf.length) {
            masks = [dv.getUint32(bmi + 40, true), dv.getUint32(bmi + 44, true), dv.getUint32(bmi + 48, true), hs >= 56 ? dv.getUint32(bmi + 52, true) : 0];
        } else if (hs === 40 && bmi + 52 <= buf.length) {
            masks = [dv.getUint32(bmi + 40, true), dv.getUint32(bmi + 44, true), dv.getUint32(bmi + 48, true), 0];
            extra = 12;
        }
    } else if (bpp === 32) masks = [0xff0000, 0xff00, 0xff, 0];
    const palCount = bpp <= 8 ? Math.min(256, clrUsed || 1 << bpp) : 0;
    const palOff = bmi + hs + extra;
    const start = bitsOff ?? palOff + palCount * entry;
    const stride = ((width * bpp + 31) >> 5) * 4;
    if (start < 0 || start + stride * height > buf.length) return null;
    const pal = new Uint8Array(palCount * 4);
    for (let i = 0; i < palCount; i++) {
        const o = palOff + i * entry;
        if (o + 3 > buf.length) break;
        pal[i * 4] = buf[o + 2];
        pal[i * 4 + 1] = buf[o + 1];
        pal[i * 4 + 2] = buf[o];
    }
    const chan = masks.slice(0, 3).map(maskShift);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const row = start + (bottomUp ? height - 1 - y : y) * stride;
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            if (bpp <= 8) {
                const bit = x * bpp;
                const v = (buf[row + (bit >> 3)] >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
                rgba[o] = pal[v * 4]; rgba[o + 1] = pal[v * 4 + 1]; rgba[o + 2] = pal[v * 4 + 2];
            } else if (bpp === 24) {
                const p = row + x * 3;
                rgba[o] = buf[p + 2]; rgba[o + 1] = buf[p + 1]; rgba[o + 2] = buf[p];
            } else {
                const p = row + x * (bpp >> 3);
                const v = bpp === 16 ? buf[p] | (buf[p + 1] << 8) : (buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24)) >>> 0;
                for (let c = 0; c < 3; c++) {
                    const { shift, bits } = chan[c];
                    const raw = bits ? (v >>> shift) & ((1 << bits) - 1) : 0;
                    rgba[o + c] = bits ? Math.round((raw * 255) / ((1 << bits) - 1)) : 0;
                }
            }
            rgba[o + 3] = 255;
        }
    }
    return { width, height, bottomUp, rgba };
};

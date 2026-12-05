import { fail, newRgba, u32be, ascii, type Decoded } from './types';

/** QOI, the "Quite OK Image" format (phoboslab.org/qoi): 14-byte header, 64-entry running index, 8-byte end marker. */
export const decodeQoi = (b: Uint8Array): Decoded => {
    if (b.length < 22 || ascii(b, 0, 4) !== 'qoif') return fail('not a QOI file');
    const width = u32be(b, 4);
    const height = u32be(b, 8);
    const channels = b[12];
    const rgba = newRgba(width, height);
    const index = new Uint8Array(64 * 4);
    let r = 0;
    let g = 0;
    let bl = 0;
    let a = 255;
    let run = 0;
    let pos = 14;
    const end = b.length - 8;
    const total = width * height;
    for (let i = 0; i < total; i++) {
        if (run > 0) {
            run--;
        } else if (pos < end) {
            const b1 = b[pos++];
            if (b1 === 0xfe) {
                r = b[pos++]; g = b[pos++]; bl = b[pos++];
            } else if (b1 === 0xff) {
                r = b[pos++]; g = b[pos++]; bl = b[pos++]; a = b[pos++];
            } else {
                switch (b1 & 0xc0) {
                    case 0x00: {
                        const k = b1 * 4;
                        r = index[k]; g = index[k + 1]; bl = index[k + 2]; a = index[k + 3];
                        break;
                    }
                    case 0x40:
                        r = (r + ((b1 >> 4) & 3) - 2) & 255;
                        g = (g + ((b1 >> 2) & 3) - 2) & 255;
                        bl = (bl + (b1 & 3) - 2) & 255;
                        break;
                    case 0x80: {
                        const b2 = b[pos++];
                        const dg = (b1 & 0x3f) - 32;
                        r = (r + dg - 8 + ((b2 >> 4) & 0x0f)) & 255;
                        g = (g + dg) & 255;
                        bl = (bl + dg - 8 + (b2 & 0x0f)) & 255;
                        break;
                    }
                    default:
                        run = b1 & 0x3f;
                }
            }
            const k = ((r * 3 + g * 5 + bl * 7 + a * 11) % 64) * 4;
            index[k] = r; index[k + 1] = g; index[k + 2] = bl; index[k + 3] = a;
        }
        const o = i * 4;
        rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = bl; rgba[o + 3] = a;
    }
    return { width, height, rgba, format: 'QOI', bits: channels === 3 ? 'RGB 24-bit' : 'RGBA 32-bit' };
};

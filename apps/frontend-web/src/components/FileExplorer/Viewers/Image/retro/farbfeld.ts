import { ascii, fail, newRgba, u16be, u32be, type Decoded } from './types';

/** farbfeld (suckless.org): "farbfeld", width and height as u32 big-endian, then RGBA as 16-bit big-endian samples. */
export const decodeFarbfeld = (b: Uint8Array): Decoded => {
    if (b.length < 16 || ascii(b, 0, 8) !== 'farbfeld') return fail('not a farbfeld file');
    const width = u32be(b, 8);
    const height = u32be(b, 12);
    const rgba = newRgba(width, height);
    if (b.length < 16 + width * height * 8) return fail('farbfeld data is cut');
    for (let i = 0, o = 16; i < width * height * 4; i++, o += 2) rgba[i] = u16be(b, o) >> 8;
    return { width, height, rgba, format: 'farbfeld', bits: 'RGBA 64-bit' };
};

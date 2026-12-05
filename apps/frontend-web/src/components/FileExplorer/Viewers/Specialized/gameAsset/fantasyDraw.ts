// Fantasy-console pictures: a sprite sheet and a tile map as RGBA.

import type { Cart, Sheet } from './fantasy';
import { PICO8_COLORS, TIC80_COLORS } from './palette';
import type { Picture } from './wad';

const rgbOf = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** The cartridge's own palette, or its system's default. */
export const paletteOf = (cart: Cart): readonly string[] => cart.palette ?? (cart.system === 'PICO-8' ? PICO8_COLORS : TIC80_COLORS);

/** A sheet's palette indexes as pixels; index 0 is transparent when `transparentZero`. */
export function sheetPicture(sheet: Sheet, colors: readonly string[], transparentZero: boolean): Picture {
    const rgb = colors.map(rgbOf);
    const rgba = new Uint8ClampedArray(sheet.width * sheet.height * 4);
    for (let i = 0; i < sheet.pixels.length; i++) {
        const c = rgb[sheet.pixels[i] & 15] ?? [0, 0, 0];
        rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2];
        rgba[i * 4 + 3] = transparentZero && sheet.pixels[i] === 0 ? 0 : 255;
    }
    return { width: sheet.width, height: sheet.height, rgba };
}

/** The map: each tile index is the 8x8 cell of the sheet it names. */
export function mapPicture(cart: Cart, sheet: Sheet, colors: readonly string[]): Picture | null {
    const map = cart.map;
    if (!map) return null;
    const rgb = colors.map(rgbOf);
    const w = map.width * 8, h = map.height * 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const skipZero = cart.system === 'PICO-8';
    for (let ty = 0; ty < map.height; ty++) {
        for (let tx = 0; tx < map.width; tx++) {
            const tile = map.tiles[ty * map.width + tx];
            if (skipZero && tile === 0) continue;
            const sx = (tile % 16) * 8, sy = Math.floor(tile / 16) * 8;
            for (let y = 0; y < 8; y++) {
                for (let x = 0; x < 8; x++) {
                    const c = rgb[sheet.pixels[(sy + y) * sheet.width + sx + x] & 15] ?? [0, 0, 0];
                    const o = ((ty * 8 + y) * w + tx * 8 + x) * 4;
                    rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
                }
            }
        }
    }
    return { width: w, height: h, rgba };
}

import { NES_MASTER, type PaletteRgb } from './nesPalette';

// NES tiles (.chr), nametables (.nam) and the system palette (.pal).

const TILE_BYTES = 16;
const MAX_TILES = 4096;
const TILES_PER_ROW = 16;

/** Pixel (0-3) of the tile at `tile`, row y, column x: plane 0 in the first 8 bytes, plane 1 in the next 8. */
const pixel = (chr: Uint8Array, tile: number, x: number, y: number): number => {
    const o = tile * TILE_BYTES + y;
    return ((chr[o] >> (7 - x)) & 1) | (((chr[o + 8] >> (7 - x)) & 1) << 1);
};

export const tileCount = (chr: Uint8Array): number => Math.min(MAX_TILES, Math.floor(chr.length / TILE_BYTES));

/** The system palette a `.pal` holds (192 bytes: 64 colours; 1536: eight emphasis variants, the first is used), or the built-in one. */
export const systemPaletteOf = (pal: Uint8Array | null): readonly PaletteRgb[] => {
    if (!pal || (pal.length !== 192 && pal.length !== 1536)) return NES_MASTER;
    return Array.from({ length: 64 }, (_, i): PaletteRgb => [pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2]]);
};

export const isNesSystemPalette = (b: Uint8Array): boolean => b.length === 192 || b.length === 1536;

export const emphasisVariants = (pal: Uint8Array): PaletteRgb[][] =>
    Array.from({ length: Math.floor(pal.length / 192) }, (_, v) =>
        Array.from({ length: 64 }, (_, i): PaletteRgb => [pal[v * 192 + i * 3], pal[v * 192 + i * 3 + 1], pal[v * 192 + i * 3 + 2]]));

const put = (data: Uint8ClampedArray, o: number, c: PaletteRgb) => { data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255; };

/** A sheet of tiles, TILES_PER_ROW across, drawn with the four colours; `gap` leaves a transparent pixel between tiles. */
export const drawTileSheet = (chr: Uint8Array, colors: readonly PaletteRgb[], gap: boolean): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } => {
    const n = tileCount(chr);
    const cell = gap ? 9 : 8;
    const rows = Math.max(1, Math.ceil(n / TILES_PER_ROW));
    const width = TILES_PER_ROW * cell, height = rows * cell;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let t = 0; t < n; t++) {
        const ox = (t % TILES_PER_ROW) * cell, oy = Math.floor(t / TILES_PER_ROW) * cell;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) put(rgba, ((oy + y) * width + ox + x) * 4, colors[pixel(chr, t, x, y)]);
    }
    return { width, height, rgba };
};

const NAMETABLE_COLUMNS = 32;
const NAMETABLE_ROWS = 30;

/** A nametable (960 tile indices, then 64 attribute bytes) drawn with the CHR bank at `bank` (0 or 1: 256 tiles each) and four sub-palettes. */
export const drawNametable = (
    nam: Uint8Array, chr: Uint8Array, bank: number, sets: readonly (readonly PaletteRgb[])[],
): { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> } => {
    const width = NAMETABLE_COLUMNS * 8, height = NAMETABLE_ROWS * 8;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const tiles = tileCount(chr);
    for (let ty = 0; ty < NAMETABLE_ROWS; ty++) {
        for (let tx = 0; tx < NAMETABLE_COLUMNS; tx++) {
            const index = nam[ty * NAMETABLE_COLUMNS + tx] ?? 0;
            const tile = bank * 256 + index;
            const attr = nam[960 + (ty >> 2) * 8 + (tx >> 2)] ?? 0;
            const colors = sets[(attr >> (((ty & 2) << 1) | (tx & 2))) & 3];
            if (tile >= tiles) continue;
            for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) put(rgba, ((ty * 8 + y) * width + tx * 8 + x) * 4, colors[pixel(chr, tile, x, y)]);
        }
    }
    return { width, height, rgba };
};

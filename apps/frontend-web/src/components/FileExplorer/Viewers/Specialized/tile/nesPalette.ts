// The NES master palette (the 2C02 as the common emulator tables have it) as r, g, b
// bytes, and the sub-palette presets a tile sheet is shown with. The picture is the
// file's; these are only the default inks to read it by, so they are plain numbers.

export type PaletteRgb = readonly [number, number, number];

export const NES_MASTER: readonly PaletteRgb[] = [
    [84, 84, 84], [0, 30, 116], [8, 16, 144], [48, 0, 136], [68, 0, 100], [92, 0, 48], [84, 4, 0], [60, 24, 0],
    [32, 42, 0], [8, 58, 0], [0, 64, 0], [0, 60, 0], [0, 50, 60], [0, 0, 0], [0, 0, 0], [0, 0, 0],
    [152, 150, 152], [8, 76, 196], [48, 50, 236], [92, 30, 228], [136, 20, 176], [160, 20, 100], [152, 34, 32], [120, 60, 0],
    [84, 90, 0], [40, 114, 0], [8, 124, 0], [0, 118, 40], [0, 102, 120], [0, 0, 0], [0, 0, 0], [0, 0, 0],
    [236, 238, 236], [76, 154, 236], [120, 124, 236], [176, 98, 236], [228, 84, 236], [236, 88, 180], [236, 106, 100], [212, 136, 32],
    [160, 170, 0], [116, 196, 0], [76, 208, 32], [56, 204, 108], [56, 180, 204], [60, 60, 60], [0, 0, 0], [0, 0, 0],
    [236, 238, 236], [168, 204, 236], [188, 188, 236], [212, 178, 236], [236, 174, 236], [236, 174, 212], [236, 180, 176], [228, 196, 144],
    [204, 210, 120], [180, 222, 120], [168, 226, 144], [152, 226, 180], [160, 214, 228], [160, 162, 160], [0, 0, 0], [0, 0, 0],
];

/** Four sub-palettes of four master-palette indices: the tile sheet takes one, a nametable all four. */
export interface PalettePreset { key: string; sets: readonly (readonly [number, number, number, number])[] }

export const PRESETS: readonly PalettePreset[] = [
    { key: 'mono', sets: [[15, 0, 16, 48], [15, 0, 16, 48], [15, 0, 16, 48], [15, 0, 16, 48]] },
    { key: 'standard', sets: [[15, 1, 33, 49], [15, 6, 22, 38], [15, 9, 25, 41], [15, 12, 28, 44]] },
    { key: 'warm', sets: [[15, 7, 23, 39], [15, 22, 39, 55], [15, 24, 40, 56], [15, 6, 38, 54]] },
    { key: 'cool', sets: [[15, 2, 18, 34], [15, 1, 33, 49], [15, 11, 27, 43], [15, 12, 44, 60]] },
];

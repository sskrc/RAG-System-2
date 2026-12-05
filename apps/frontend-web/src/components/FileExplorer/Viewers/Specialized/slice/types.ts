// What the slice viewer needs of any resin-printer or binary-G-code file.

/** A picture: an encoded PNG/JPEG as stored, or decoded RGBA pixels. */
export type Picture =
    | { kind: 'encoded'; bytes: Uint8Array; mime: string }
    | { kind: 'raster'; width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };

export interface InfoGroup { title: string; rows: [string, string][] }

export interface Note { key: string; params?: Record<string, string | number> }

export interface SliceModel {
    format: string;
    groups: InfoGroup[];
    layerCount: number;
    /** The picture of layer `i` (0-based), or null when it cannot be had. */
    layer: ((i: number) => Picture | null) | null;
    previews: { name: string; picture: Picture }[];
    notes: Note[];
}

/** An 8-bit gray image as RGBA. */
export const grayToRaster = (gray: Uint8Array, width: number, height: number): Picture => {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = gray[i];
        rgba[o + 3] = 255;
    }
    return { kind: 'raster', width, height, rgba };
};

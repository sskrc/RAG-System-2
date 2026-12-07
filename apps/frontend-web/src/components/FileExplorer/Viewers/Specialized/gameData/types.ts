// What the game-data parsers hand to the viewer: the report shape of the game-asset
// viewers (key/value rows, tables, trees, text), plus pictures and two drawings.

import type { Section } from '../gameAsset/report';

export interface Pixels { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }

/** A picture: decoded pixels (an icon), or the bytes of a PNG/JPEG the browser decodes. */
export interface GamePicture {
    caption: string;
    pixels?: Pixels;
    encoded?: { mime: string; bytes: Uint8Array };
}

/** A drawing the viewer paints: line segments (`x1 y1 x2 y2` flat, `kinds` one per segment) or a grid of tile ids. */
export type Drawing =
    | { type: 'lines'; segments: number[]; kinds: number[] }
    | { type: 'grid'; width: number; height: number; cells: Uint16Array };

export type GameSection =
    | Section
    | { kind: 'pictures'; title?: string; pictures: GamePicture[] }
    | { kind: 'drawing'; title?: string; drawing: Drawing };

/** `note` is the key of a one-line explanation under `preview.gameData.note`. */
export interface GameReport {
    summary: string;
    sections: GameSection[];
    note?: string;
    /** The file's own text, for the second tab. */
    source?: string;
}

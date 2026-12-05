// What the glyph-font parsers hand to the viewer: a few facts, and every glyph
// as an SVG path in the font's own units.

export interface GlyphItem {
    /** The character, or the glyph's name when it has none. */
    label: string;
    /** Path data. Outline fonts are y-up (the viewer flips them); bitmap fonts are y-down from the baseline. */
    d: string;
}

export interface GlyphFont {
    format: string;
    info: [string, string][];
    /** x, y, width, height of one glyph cell, in the paths' units (y-down). */
    cell: [number, number, number, number];
    flip: boolean;
    glyphs: GlyphItem[];
    total: number;
    notes: string[];
    /** A table instead of glyphs (AFM metrics). */
    table?: { columns: string[]; rows: string[][] };
}

export class GlyphFontError extends Error {}

/** Glyphs kept; the count in the file is shown beside them. */
export const MAX_GLYPHS = 4096;

export const num = (v: number): string => String(Math.round(v * 100) / 100);

/** A bitmap as rectangles, one run of set pixels per `h` command. */
export function bitmapPath(w: number, h: number, x0: number, y0: number, on: (x: number, y: number) => boolean): string {
    let d = '';
    for (let y = 0; y < h; y++) {
        let x = 0;
        while (x < w) {
            if (!on(x, y)) {
                x++;
                continue;
            }
            let run = 1;
            while (x + run < w && on(x + run, y)) run++;
            d += `M${x0 + x} ${y0 + y}h${run}v1h${-run}z`;
            x += run;
        }
    }
    return d;
}

export const codeLabel = (code: number): string => (code >= 0x21 && code !== 0x7f && !(code >= 0x80 && code < 0xa0) && code < 0x110000 && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`);

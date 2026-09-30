// XPM (X PixMap) parser: a C array of strings - a "width height ncolors cpp"
// header, `ncolors` colour lines, then `height` rows of `width * cpp` chars.
//
// All four header numbers are the file speaking. They used to be loop bounds
// as written, and a missing line was skipped rather than ending the loop, so
// `ncolors = 999999999999999999` in a file of a few dozen bytes never finished
// (PA-220). Each count is now cut to what the file actually holds.

import { boundedCount } from '../Common/parseLimits';

export interface XpmImage {
    width: number;
    height: number;
    /** `height` rows of `width` CSS colours ('transparent' for None / unknown keys). */
    pixels: string[][];
    colors: Record<string, string>;
}

/** Characters per pixel beyond this are not an XPM anyone writes. */
const MAX_CPP = 16;
/** Past the largest canvas a browser will allocate. */
const MAX_SIDE = 32767;

const unescapeCString = (s: string) =>
    s
        .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');

export const parseXpm = (text: string): XpmImage => {
    // Extract the array body if possible, but tolerate various declaration styles.
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    const target = (start >= 0 && end > start) ? text.slice(start + 1, end) : text;

    // Extract all C string literals in order.
    const stringRegex = /"((?:\\.|[^"\\])*)"/g;
    const lines: string[] = [];
    let m: RegExpExecArray | null = null;
    while ((m = stringRegex.exec(target)) !== null) {
        lines.push(unescapeCString(m[1]));
    }

    if (lines.length === 0) {
        throw new Error('Invalid XPM format: Missing array data');
    }

    // Parse header: width height ncolors cpp
    const header = lines[0].split(/\s+/).filter(s => s.length > 0);
    if (header.length < 4) {
        throw new Error('Invalid XPM format: Invalid header');
    }

    const statedWidth = parseInt(header[0], 10);
    const statedHeight = parseInt(header[1], 10);
    const statedColors = parseInt(header[2], 10);
    const cpp = parseInt(header[3], 10);

    if (isNaN(statedWidth) || isNaN(statedHeight) || isNaN(statedColors) || isNaN(cpp)) {
        throw new Error('Invalid XPM format: Header values are not numbers');
    }
    if (cpp < 1 || cpp > MAX_CPP) {
        throw new Error('Invalid XPM format: Bad characters-per-pixel');
    }

    // Colour lines follow the header, pixel rows follow the colours: neither
    // can outnumber the strings that are really there.
    const ncolors = boundedCount(statedColors, lines.length - 1, lines.length);
    const height = boundedCount(statedHeight, lines.length - 1 - ncolors, MAX_SIDE);
    let widest = 0;
    for (let y = 0; y < height; y++) widest = Math.max(widest, lines[ncolors + 1 + y].length);
    const width = boundedCount(statedWidth, Math.floor(widest / cpp), MAX_SIDE);
    if (width === 0 || height === 0) {
        throw new Error('Invalid XPM format: No pixel data');
    }

    // Parse colors
    const colors: Record<string, string> = {};
    for (let i = 1; i <= ncolors; i++) {
        const line = lines[i];
        if (!line) continue;
        const key = line.substring(0, cpp);
        // Look for "c #RRGGBB" or "c colorname" or "c None"
        const colorMatch = line.substring(cpp).match(/(?:^|\s)c\s+(\S+)/i);
        if (colorMatch) {
            let color = colorMatch[1];
            if (color.toLowerCase() === 'none') {
                color = 'transparent';
            }
            colors[key] = color;
        }
    }

    // Parse pixels. A short (or empty) row keeps its place as transparent
    // pixels, so the image stays `height` rows tall for the renderer.
    const pixels: string[][] = [];
    for (let y = 0; y < height; y++) {
        const line = lines[ncolors + 1 + y];
        const row: string[] = [];
        for (let x = 0; x < width; x++) {
            const key = line.substring(x * cpp, (x + 1) * cpp);
            row.push(colors[key] || 'transparent');
        }
        pixels.push(row);
    }

    return { width, height, pixels, colors };
};

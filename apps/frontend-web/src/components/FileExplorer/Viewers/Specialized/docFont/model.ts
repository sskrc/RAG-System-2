// The one shape the parsers of the document family hand to the viewer: a
// format name, then sections the viewer lays out as key/value lists, tables,
// text, typeset pages and pictures. `title`, kv labels, table columns and
// notes are keys of `preview.docFont` (the viewer translates them); the
// values are the file's own.

export interface DviRun {
    /** One x per character, px at 96 dpi from the page's left edge. */
    xs: number[];
    y: number;
    size: number;
    text: string;
}

export interface DviPage {
    runs: DviRun[];
    rules: { x: number; y: number; w: number; h: number }[];
}

export interface PictureItem {
    mime: string;
    bytes: Uint8Array;
    label: string;
}

export type Section =
    | { kind: 'kv'; title: string; rows: [string, string][] }
    | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
    | { kind: 'text'; title: string; text: string }
    | { kind: 'pages'; title: string; width: number; height: number; pages: DviPage[] }
    | { kind: 'pictures'; title: string; items: PictureItem[] };

export interface DocInfo {
    format: string;
    sections: Section[];
    /** Keys of things the parser had to leave out or guess. */
    notes: string[];
    /** The source text, when the formatted text above is a reading of it. */
    raw?: string;
}

export class DocFormatError extends Error {}

/** Rows kept in a table. */
const MAX_ROWS = 3000;

export const cap = <T,>(rows: T[]): T[] => (rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows);

export const u16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
export const u32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
export const be16 = (b: Uint8Array, o: number): number => (b[o] << 8) | b[o + 1];
export const be32 = (b: Uint8Array, o: number): number => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

export function decodeText(bytes: Uint8Array, encoding = 'utf-8'): string {
    try {
        return new TextDecoder(encoding).decode(bytes);
    } catch {
        return new TextDecoder('latin1').decode(bytes);
    }
}

export function asciiAt(b: Uint8Array, at: number, n: number): string {
    let s = '';
    for (let i = at; i < Math.min(b.length, at + n); i++) s += String.fromCharCode(b[i]);
    return s;
}

/** A NUL-terminated or NUL-padded field. */
export function fieldText(b: Uint8Array, at: number, n: number, encoding = 'latin1'): string {
    const slice = b.subarray(at, Math.min(b.length, at + n));
    const z = slice.indexOf(0);
    return decodeText(z < 0 ? slice : slice.subarray(0, z), encoding).trim();
}

export const sizeLabel = (n: number): string =>
    n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`;

// The one shape the parsers of the audio-project family hand to the viewer: a
// format name, then sections the viewer lays out as key/value lists, tables
// and text. Labels are the formats' own technical names (as the project
// timeline's parsers do); the viewer's chrome is translated.

export type Section =
    | { kind: 'kv'; title: string; rows: [string, string][] }
    | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
    | { kind: 'text'; title: string; text: string };

export interface AudioProjectInfo {
    format: string;
    sections: Section[];
    /** Things the parser had to leave out or guess. */
    notes: string[];
    /** The file is audio the viewer can play (a WAV). */
    audio?: boolean;
}

/** Rows kept in a table; the viewer says how many more there were. */
const MAX_ROWS = 3000;

export class ProjectFormatError extends Error {}

export const hex = (n: number, width = 2): string => n.toString(16).toUpperCase().padStart(width, '0');

export function cap<T>(rows: T[]): T[] {
    return rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows;
}

export function fmtNum(v: number, digits = 4): string {
    if (!Number.isFinite(v)) return String(v);
    return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(digits)));
}

export function decodeText(bytes: Uint8Array, encoding = 'utf-8'): string {
    try {
        return new TextDecoder(encoding).decode(bytes);
    } catch {
        return new TextDecoder('latin1').decode(bytes);
    }
}

/** A NUL-terminated or NUL-padded field as text (Shift_JIS when asked). */
export function fieldText(bytes: Uint8Array, at: number, n: number, encoding = 'latin1'): string {
    const slice = bytes.subarray(at, Math.min(bytes.length, at + n));
    const z = slice.indexOf(0);
    return decodeText(z < 0 ? slice : slice.subarray(0, z), encoding).trim();
}

export const fileSizeLabel = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${n} B`);

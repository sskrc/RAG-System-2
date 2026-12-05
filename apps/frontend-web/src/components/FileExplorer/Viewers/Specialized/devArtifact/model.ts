// The shared shapes of the developer-artifact family (P16): one failure type, one
// table model for the viewers that show "a summary plus a few tables", and the
// small byte helpers every parser uses. Labels are i18n keys under
// `preview.devArtifact`, never display text, so a parser stays free of the UI.

export type Cell = string | number | null;

export interface Column {
    /** i18n key under `preview.devArtifact.col`. */
    key: string;
    num?: boolean;
    mono?: boolean;
}

export interface TableRow {
    cells: Cell[];
    /** Text shown when the row is opened (a source, an XML record, a disassembly). */
    detail?: string;
}

export interface Section {
    /** i18n key under `preview.devArtifact.sec`. */
    id: string;
    columns: Column[];
    rows: TableRow[];
    /** How many rows the file has; `rows` stops at MAX_ROWS. */
    total: number;
}

export interface DocModel {
    /** i18n key under `preview.devArtifact.format`. */
    format: string;
    /** [key under `preview.devArtifact.sum`, value]. */
    summary: Array<[string, string]>;
    sections: Section[];
    /** i18n keys under `preview.devArtifact.note`: what was left out, and why. */
    notes: string[];
    /** The text of a text format, for the "source" tab. */
    raw?: string;
}

/** A file the parser cannot read. `code` is an i18n key under `preview.devArtifact.err`. */
export class FormatError extends Error {
    constructor(readonly code: string, readonly detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'FormatError';
    }
}

/** Rows kept per table; the rest are counted. */
const MAX_ROWS = 2000;
/** Longest detail text kept for one row. */
const MAX_DETAIL = 200_000;

export function section(id: string, columns: Column[], rows: TableRow[]): Section {
    return { id, columns, rows: rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows, total: rows.length };
}

export const clip = (text: string, max = MAX_DETAIL): string =>
    text.length > max ? `${text.slice(0, max)}\n…` : text;

export const decodeUtf8 = (bytes: Uint8Array): string => {
    let start = 0;
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
    return new TextDecoder('utf-8').decode(start ? bytes.subarray(start) : bytes);
};

/** UTF-16LE text for the encodings Windows tools write (a BOM decides). */
export const decodeText = (bytes: Uint8Array): string => {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    return decodeUtf8(bytes);
};

export const isGzip = (bytes: Uint8Array): boolean => bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

export const asRecord = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const str = (value: unknown): string =>
    typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';

export const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export const hex = (n: number, width = 0): string => n.toString(16).padStart(width, '0');

// The shared shapes of the developer / forensic family (Q13): a summary, a few
// tables and notes. Labels are i18n keys under `preview.devForensic`, never
// display text, so the parsers stay free of the UI.

export type Cell = string | number | null;

export interface Column {
    /** i18n key under `preview.devForensic.col`. */
    key: string;
    num?: boolean;
    mono?: boolean;
}

export interface Row {
    cells: Cell[];
    /** Text shown when the row is opened (a record's fields, a disassembly, a key's values). */
    detail?: string;
}

export interface Section {
    /** i18n key under `preview.devForensic.sec`. */
    id: string;
    columns: Column[];
    rows: Row[];
    /** How many rows the file has; `rows` stops at MAX_ROWS. */
    total: number;
}

export interface Doc {
    /** i18n key under `preview.devForensic.format`. */
    format: string;
    /** [key under `preview.devForensic.sum`, value]. */
    summary: Array<[string, string]>;
    sections: Section[];
    /** i18n keys under `preview.devForensic.note`: what was left out, and why. */
    notes: string[];
    /** The text of a text format, for the "source" tab. */
    raw?: string;
}

/** A file the parser cannot read. `code` is an i18n key under `preview.devForensic.err`. */
export class ForensicError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = 'ForensicError';
    }
}

/** Rows kept per table; the rest are counted. */
export const MAX_ROWS = 5000;

export function section(id: string, columns: Column[], rows: Row[], total = rows.length): Section {
    return { id, columns, rows: rows.length > MAX_ROWS ? rows.slice(0, MAX_ROWS) : rows, total };
}

export const col = (key: string, flags: { num?: boolean; mono?: boolean } = {}): Column => ({ key, ...flags });

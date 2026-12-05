/**
 * What every science-data parser (SBML, CellML, SED-ML, OMEX, VOTable, HepMC,
 * LHE, SLHA) produces: a document made of views, each of tables and / or a
 * Graphviz graph, some with a list of items (events, VOTable tables) of
 * which one is shown. The viewer knows nothing about the formats.
 */

export type SciFormat = 'sbml' | 'cellml' | 'sedml' | 'omex' | 'votable' | 'hepmc' | 'lhe' | 'slha';

export interface SciTable {
    /** Shown above the table; "" for none; an `@` key is translated like a column head. */
    title: string;
    /** Column heads; one starting with `@` is an i18n key under `preview.sciData.col_`, the rest are shown as written. */
    head: string[];
    rows: string[][];
    /** Rows the data really has (`rows` may hold only the first ones). */
    total: number;
}

export interface SciContent {
    tables: SciTable[];
    /** A graph in Graphviz DOT, drawn by the same renderer as `.dot` files. */
    dot?: string;
    /** A line of explanation under the content, as an i18n key under `preview.sciData.note_` with its values. */
    note?: { key: string; values?: Record<string, string | number> };
}

export interface SciItem {
    label: string;
    build: () => SciContent;
}

export interface SciView {
    key: string;
    /** i18n key under `preview.sciData.view_`, or the text itself when `literal`. */
    label: string;
    literal?: boolean;
    /** Shown before the label (the file a view comes from inside an OMEX). */
    prefix?: string;
    content?: SciContent;
    items?: SciItem[];
}

export interface SciDoc {
    format: SciFormat;
    title: string;
    /** [i18n key under `preview.sciData.meta_` (or the text itself when the third is true), value, literal]. */
    meta: [string, string, boolean?][];
    views: SciView[];
    /** Only the start of the file was read. */
    truncated: boolean;
}

export const SCI_LIMITS = {
    /** Bytes read of a file. */
    maxBytes: 64 * 1024 * 1024,
    /** Rows a table keeps for display. */
    maxRows: 2000,
    /** Items (events) listed. */
    maxItems: 20000,
} as const;

/** A table from a list of records, cut to `maxRows`. */
export function makeTable(title: string, head: string[], rows: string[][]): SciTable {
    return { title, head, rows: rows.length > SCI_LIMITS.maxRows ? rows.slice(0, SCI_LIMITS.maxRows) : rows, total: rows.length };
}

/** `0.000123456` → `0.0001235`: four significant digits, no trailing noise, exponent form when tiny or huge. */
export function sig(v: number, digits = 5): string {
    if (!Number.isFinite(v)) return String(v);
    if (v === 0) return '0';
    const a = Math.abs(v);
    return a >= 1e6 || a < 1e-3 ? v.toExponential(digits - 1) : String(Number.parseFloat(v.toPrecision(digits)));
}

export class SciError extends Error {}

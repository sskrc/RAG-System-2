// The one table model every tabular format (Avro, dBase, SPSS, SAS, Stata, ARFF,
// delimited text) is parsed into, so a single viewer (DataTablePreview) shows them all.

/** A cell value. Dates are `Date`; bytes are `Uint8Array`; nested values are plain objects/arrays. */
export type DataCell = null | undefined | string | number | bigint | boolean | Date | Uint8Array | DataCell[] | { [key: string]: DataCell };

export interface DataColumn {
    name: string;
    /** The format's own type name (`long`, `C(20)`, `double`, `numeric`, ...). */
    type: string;
    /** Display kind: how `Date` cells are written. */
    kind?: 'date' | 'datetime';
    /** The variable label (SPSS / Stata / SAS). */
    label?: string;
    /** Value labels: numeric value (or trimmed string) to the text shown instead. */
    valueLabels?: Map<number | string, string>;
}

export interface DataTable {
    format: string;
    columns: DataColumn[];
    /** The rows read, at most `ParseOptions.maxRows`. */
    rows: DataCell[][];
    /** The rows the file holds, when known without reading them all. */
    totalRows: number | null;
    /** More rows exist than `rows` holds. */
    truncated: boolean;
    /** Header facts as [key, text]; the viewer translates the key. */
    meta: Array<[string, string]>;
    /** Codes for things left out (`memoMissing`, `rowsDamaged`, ...); the viewer translates them. */
    warnings: string[];
}

export interface ParseOptions {
    maxRows: number;
    /** The memo file of a dBase table, when there is one next to it. */
    memo?: Uint8Array | null;
    /** The file's name, for formats whose parser wants a hint (delimiter, memo kind). */
    filename?: string;
}

/** The file is not (or no longer) in the format it claims, or uses a part we do not decode. */
export class DataFormatError extends Error {
    constructor(readonly code: string, detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'DataFormatError';
    }
}

export const MAX_ROWS = 100_000;
export const MAX_COLUMNS = 5000;

export const emptyTable = (format: string): DataTable => ({
    format, columns: [], rows: [], totalRows: null, truncated: false, meta: [], warnings: [],
});

const decoders = new Map<string, TextDecoder>();

/** Decode bytes in a WHATWG label; an unknown label falls back to latin-1 (windows-1252). */
export function decodeText(bytes: Uint8Array, label = 'utf-8'): string {
    let dec = decoders.get(label);
    if (!dec) {
        try { dec = new TextDecoder(label); } catch { dec = new TextDecoder('windows-1252'); }
        decoders.set(label, dec);
    }
    return dec.decode(bytes);
}

/** Text of fixed-width, NUL- or space-padded field. */
export function decodePadded(bytes: Uint8Array, label = 'utf-8'): string {
    let end = bytes.length;
    while (end > 0 && (bytes[end - 1] === 0 || bytes[end - 1] === 0x20)) end--;
    return decodeText(bytes.subarray(0, end), label);
}

/** NUL-terminated text (what follows the first NUL is dropped), right-trimmed of spaces. */
export function decodeCString(bytes: Uint8Array, label = 'utf-8'): string {
    let end = bytes.indexOf(0);
    if (end < 0) end = bytes.length;
    return decodeText(bytes.subarray(0, end), label).replace(/ +$/, '');
}

export const dateFromMs = (ms: number): Date | null => {
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
};

/** `hh:mm:ss` for a number of seconds (negative and over a day allowed). */
export function formatSeconds(totalSeconds: number): string {
    if (!Number.isFinite(totalSeconds)) return '';
    const sign = totalSeconds < 0 ? '-' : '';
    const s = Math.abs(totalSeconds);
    const whole = Math.floor(s);
    const hh = Math.floor(whole / 3600);
    const mm = Math.floor((whole % 3600) / 60);
    const ss = whole % 60;
    const frac = s - whole > 1e-9 ? (s - whole).toFixed(3).slice(1) : '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${sign}${p(hh)}:${p(mm)}:${p(ss)}${frac}`;
}

/** A DataView over `bytes` that respects its offset. */
export const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export const hex = (bytes: Uint8Array, max = bytes.length): string => {
    let out = '';
    const n = Math.min(bytes.length, max);
    for (let i = 0; i < n; i++) out += bytes[i].toString(16).padStart(2, '0');
    return out;
};

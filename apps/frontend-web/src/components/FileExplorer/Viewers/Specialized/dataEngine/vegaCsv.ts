/**
 * Inline CSV and TSV data of a Vega or Vega-Lite spec, turned into rows before Vega sees them.
 *
 * Vega reads a CSV string with d3-dsv, which builds a row function with `new Function`; the page's policy
 * refuses that. So every data source that holds delimited text (`values: "a,b\n1,2"` with
 * `format: {type: "csv" | "tsv" | "dsv"}`, or a `data:` URL) is parsed here and handed over as JSON rows with
 * `format: {type: "json", parse}`. Vega's own type inference for delimited text (`parse: "auto"`, the default) is
 * reproduced: a column whose every value is a number becomes numbers, `true`/`false` booleans, and ISO-style
 * dates stay text and are listed in `parse` as `date` (Vega then converts them the way it does for any
 * source). An explicit `format.parse` object is kept as it is, `parse: null` leaves everything as text.
 */

const MAX_ROWS = 200_000;

type Row = Record<string, unknown>;

/** RFC 4180: quoted fields (`""` is a quote, a quote may hold the delimiter and newlines), CRLF or LF. */
function splitRecords(text: string, delimiter: string): string[][] {
    const records: string[][] = [];
    let field = '';
    let record: string[] = [];
    let quoted = false;
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    const end = () => {
        record.push(field);
        field = '';
    };
    for (; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
            } else field += c;
        } else if (c === '"' && field === '') quoted = true;
        else if (c === delimiter) end();
        else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            end();
            records.push(record);
            record = [];
            if (records.length > MAX_ROWS) break;
        } else field += c;
    }
    if (field !== '' || record.length > 0) {
        end();
        records.push(record);
    }
    return records.filter((r) => !(r.length === 1 && r[0] === ''));
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const DATE = /^(\d{4}-\d{2}(-\d{2})?([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?|\d{1,2}\/\d{1,2}\/\d{4})$/;

type Guess = 'number' | 'boolean' | 'date' | 'string';

function guessType(values: string[]): Guess {
    let kind: Guess | null = null;
    for (const v of values) {
        if (v === '') continue;
        const k: Guess = v === 'true' || v === 'false' ? 'boolean' : NUMBER.test(v) ? 'number' : DATE.test(v) ? 'date' : 'string';
        if (kind === null) kind = k;
        else if (kind !== k) return 'string';
        if (kind === 'string') return 'string';
    }
    return kind ?? 'string';
}

function dsvToRows(text: string, delimiter: string, header: string[] | null, parse: unknown): { rows: Row[]; parse: Record<string, string> | null } {
    const records = splitRecords(text, delimiter);
    const names = header ?? records.shift() ?? [];
    const auto = parse === undefined || parse === 'auto';
    const explicit = parse !== null && typeof parse === 'object' ? (parse as Record<string, string>) : null;
    const guesses = names.map((_, c) => (auto ? guessType(records.map((r) => r[c] ?? '')) : 'string'));
    const rows = records.map((r) => {
        const row: Row = {};
        names.forEach((name, c) => {
            const v = r[c] ?? '';
            const g = guesses[c];
            row[name] = v === '' ? null : g === 'number' ? Number(v) : g === 'boolean' ? v === 'true' : v;
        });
        return row;
    });
    const dates: Record<string, string> = {};
    names.forEach((name, c) => { if (guesses[c] === 'date') dates[name] = 'date'; });
    return { rows, parse: explicit ?? (Object.keys(dates).length ? dates : null) };
}

const DELIMITERS: Record<string, string> = { csv: ',', tsv: '\t' };

/** The text of a `data:` URL (percent-encoded or base64, UTF-8), or null if the URL is not one. */
function dataUrlText(url: string): string | null {
    const m = /^data:([^,]*?)(;base64)?,([\s\S]*)$/i.exec(url);
    if (!m) return null;
    try {
        if (m[2]) {
            const bin = atob(m[3]);
            return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
        }
        return decodeURIComponent(m[3]);
    } catch {
        return null;
    }
}

const mimeFormat = (url: string): string | undefined => (/^data:[^,;]*(csv|tab-separated)/i.test(url) ? (/tab-separated/i.test(url) ? 'tsv' : 'csv') : undefined);

function convert(source: Record<string, unknown>): void {
    const format = source.format !== null && typeof source.format === 'object' ? (source.format as Record<string, unknown>) : {};
    let text: string | null = null;
    let type = typeof format.type === 'string' ? format.type : undefined;
    if (typeof source.values === 'string') text = source.values;
    else if (typeof source.url === 'string') {
        text = dataUrlText(source.url);
        type ??= mimeFormat(source.url);
    }
    if (text === null || (type !== 'csv' && type !== 'tsv' && type !== 'dsv')) return;
    const delimiter = type === 'dsv' ? (typeof format.delimiter === 'string' && format.delimiter.length === 1 ? format.delimiter : ',') : DELIMITERS[type];
    const header = Array.isArray(format.header) ? format.header.map(String) : null;
    const { rows, parse } = dsvToRows(text, delimiter, header, 'parse' in format ? format.parse : undefined);
    delete source.url;
    source.values = rows;
    source.format = parse ? { type: 'json', parse } : { type: 'json' };
}

/** Rewrites, in place, every inline delimited data source found under a `data` key. */
export function inlineDelimitedData(node: unknown, underData = false, depth = 0): void {
    if (depth > 40 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        for (const item of node) inlineDelimitedData(item, underData, depth + 1);
        return;
    }
    const record = node as Record<string, unknown>;
    if (underData && ('values' in record || 'url' in record)) convert(record);
    for (const [key, value] of Object.entries(record)) {
        if (key === 'values' || key === 'format') continue;
        inlineDelimitedData(value, key === 'data', depth + 1);
    }
}

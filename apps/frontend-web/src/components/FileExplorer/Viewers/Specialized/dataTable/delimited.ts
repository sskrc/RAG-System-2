// Delimited text: tab (.tsv), pipe (.psv), semicolon (.ssv) and fixed-width (.fwf).
// Quotes follow CSV ("" is a quote inside a quoted field). The first record is the
// header unless `header` is off.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, decodeText, emptyTable } from './model';

export type Delimiter = '\t' | '|' | ';' | 'fixed';

export interface DelimitedOptions extends ParseOptions { header?: boolean }

/** UTF-8 when the bytes are valid UTF-8, else Shift_JIS (the common non-UTF-8 text a user of this app has). */
function decodeTextGuess(bytes: Uint8Array): { text: string; encoding: string } {
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return { text: text.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
    } catch {
        return { text: decodeText(bytes, 'shift_jis'), encoding: 'shift_jis' };
    }
}

/** Fixed-width: the columns are the runs of character positions that are not blank in every line. */
function fixedWidthColumns(lines: string[]): Array<[number, number]> {
    const sample = lines.slice(0, 300).filter(l => l.trim() !== '');
    const width = sample.reduce((m, l) => Math.max(m, l.length), 0);
    const spans: Array<[number, number]> = [];
    let start = -1;
    for (let c = 0; c <= width; c++) {
        const used = c < width && sample.some(l => c < l.length && l[c] !== ' ' && l[c] !== '\t');
        if (used && start < 0) start = c;
        if (!used && start >= 0) { spans.push([start, c]); start = -1; }
    }
    return spans;
}

export function parseDelimited(bytes: Uint8Array, delimiter: Delimiter, opts: DelimitedOptions): DataTable {
    const { text, encoding } = decodeTextGuess(bytes);
    const header = opts.header !== false;
    const table = emptyTable(delimiter === 'fixed' ? 'fwf' : 'delimited');
    const records: string[][] = [];
    let total = 0; // records after the header
    const keep = opts.maxRows + (header ? 1 : 0);
    let nCols = 0;

    const push = (rec: string[]) => {
        if (rec.length === 1 && rec[0] === '') return; // blank line
        nCols = Math.max(nCols, rec.length);
        if (records.length < keep) records.push(rec);
        total++;
    };

    if (delimiter === 'fixed') {
        const lines = text.split(/\r\n|\n|\r/);
        const spans = fixedWidthColumns(lines);
        if (spans.length < 2) throw new DataFormatError('noFixedWidth');
        for (const line of lines) {
            if (line.trim() === '') continue;
            push(spans.map(([a, b]) => line.slice(a, b).trim()));
        }
    } else {
        let field = '';
        let rec: string[] = [];
        let inQuotes = false;
        let quotedField = false;
        const n = text.length;
        for (let i = 0; i < n; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
                } else field += ch;
            } else if (ch === '"' && field === '' && !quotedField) {
                inQuotes = true;
                quotedField = true;
            } else if (ch === delimiter) {
                rec.push(field);
                field = '';
                quotedField = false;
            } else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                rec.push(field);
                push(rec);
                rec = [];
                field = '';
                quotedField = false;
            } else field += ch;
        }
        if (field !== '' || rec.length > 0) { rec.push(field); push(rec); }
    }
    if (records.length === 0) throw new DataFormatError('empty');
    if (nCols > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
    const head = header ? records[0] : null;
    table.columns = Array.from({ length: nCols }, (_, i): DataColumn => ({
        name: head?.[i]?.trim() || `V${i + 1}`,
        type: 'text',
    }));
    const body = header ? records.slice(1) : records;
    table.rows = body.map((r): DataCell[] => Array.from({ length: nCols }, (_, i) => r[i] ?? null));
    const rowCount = header ? total - 1 : total;
    table.totalRows = rowCount;
    table.truncated = rowCount > table.rows.length;
    table.meta.push(['encoding', encoding]);
    return table;
}

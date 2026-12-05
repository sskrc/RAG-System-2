// Weka ARFF (.arff): @relation, @attribute lines, then @data rows (dense or
// sparse `{index value, ...}`), `?` for a missing value.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, decodeText, emptyTable } from './model';

/** Split a line on commas outside quotes; the quotes and backslash escapes are removed, and a `?` stays distinguishable (quoted ones are not missing). */
function splitFields(line: string): Array<{ text: string; quoted: boolean }> {
    const out: Array<{ text: string; quoted: boolean }> = [];
    let i = 0;
    const n = line.length;
    while (i <= n) {
        while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
        let text = '';
        let quoted = false;
        if (line[i] === '"' || line[i] === '\'') {
            const q = line[i++];
            quoted = true;
            while (i < n && line[i] !== q) {
                if (line[i] === '\\' && i + 1 < n) i++;
                text += line[i++];
            }
            i++;
            while (i < n && line[i] !== ',') i++;
        } else {
            while (i < n && line[i] !== ',') text += line[i++];
            text = text.trim();
        }
        out.push({ text, quoted });
        i++; // the comma
        if (i > n) break;
    }
    return out;
}

/** The first word of an attribute declaration (a name, possibly quoted) and the rest. */
function takeWord(s: string): [string, string] {
    s = s.trim();
    if (s[0] === '"' || s[0] === '\'') {
        const q = s[0];
        let i = 1;
        let word = '';
        while (i < s.length && s[i] !== q) {
            if (s[i] === '\\' && i + 1 < s.length) i++;
            word += s[i++];
        }
        return [word, s.slice(i + 1).trim()];
    }
    const m = /^(\S+)\s*([\s\S]*)$/.exec(s);
    return m ? [m[1], m[2]] : ['', ''];
}

export function parseArff(bytes: Uint8Array, opts: ParseOptions): DataTable {
    const text = decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r\n|\n|\r/);
    const table = emptyTable('arff');
    const columns: DataColumn[] = [];
    const numeric: boolean[] = [];
    let relation = '';
    let li = 0;
    let sawData = false;
    for (; li < lines.length; li++) {
        const line = lines[li].trim();
        if (!line || line.startsWith('%')) continue;
        const lower = line.toLowerCase();
        if (lower.startsWith('@relation')) {
            relation = takeWord(line.slice(9))[0];
        } else if (lower.startsWith('@attribute')) {
            const [name, rest] = takeWord(line.slice(10));
            if (!name) throw new DataFormatError('notArff');
            const type = rest.replace(/\s*%.*$/, '');
            const kind = type.toLowerCase();
            numeric.push(/^(numeric|real|integer)\b/.test(kind));
            columns.push({
                name,
                type: type.startsWith('{') ? `nominal ${type.length > 60 ? `${type.slice(0, 57)}...}` : type}` : type,
                kind: undefined,
            });
            if (columns.length > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
        } else if (lower.startsWith('@data')) {
            sawData = true;
            li++;
            break;
        }
    }
    if (!sawData || columns.length === 0) throw new DataFormatError('notArff');
    table.columns = columns;
    let total = 0;
    const convert = (f: { text: string; quoted: boolean }, i: number): DataCell => {
        if (!f.quoted && f.text === '?') return null;
        if (numeric[i]) {
            const n = Number(f.text);
            return Number.isNaN(n) ? f.text : n;
        }
        return f.text;
    };
    for (; li < lines.length; li++) {
        const line = lines[li].trim();
        if (!line || line.startsWith('%')) continue;
        total++;
        if (table.rows.length >= opts.maxRows) continue;
        const row: DataCell[] = columns.map((_, i) => (numeric[i] ? 0 : null));
        if (line.startsWith('{')) {
            // Sparse: "{3 x, 5 y}"; columns not named hold their zero / first nominal value.
            const body = line.replace(/^\{/, '').replace(/\}\s*(%.*)?$/, '');
            for (const f of splitFields(body)) {
                if (!f.text) continue;
                const m = /^(\d+)\s+([\s\S]*)$/.exec(f.text);
                if (!m) continue;
                const idx = Number(m[1]);
                if (idx < columns.length) row[idx] = convert({ text: m[2].trim().replace(/^["']|["']$/g, ''), quoted: f.quoted }, idx);
            }
        } else {
            splitFields(line).forEach((f, i) => { if (i < columns.length) row[i] = convert(f, i); });
        }
        table.rows.push(row);
    }
    table.totalRows = total;
    table.truncated = total > table.rows.length;
    if (relation) table.meta.push(['relation', relation]);
    return table;
}

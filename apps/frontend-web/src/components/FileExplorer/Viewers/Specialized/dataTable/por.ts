// SPSS portable file (.por): 80-column text lines, a 200-byte banner, a 256-byte
// character translation table, then "SPSSPORT" and tagged records whose numbers are
// base 30 and end in "/". Variable and value labels are kept.

import { type DataCell, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, emptyTable } from './model';
import { spssColumn, spssNumber, type SpssVariable } from './spssCommon';

// The portable character set from code 126 on, in order (code 131 is the broken bar, read as '|').
const SYMBOLS = ' .<(+|&[]!$*);^-/|,%_>?`:#@\'="';
// Portable files number the date and time formats 82 higher than system files do (DATETIME 104 here, 22 there).
const portableFormatType = (t: number): number => (t >= 100 ? t - 82 : t);
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRST';

export function parsePor(bytes: Uint8Array, opts: ParseOptions): DataTable {
    // The line ends are not part of the data.
    const flat = new Uint8Array(bytes.length);
    let n = 0;
    for (const b of bytes) if (b !== 0x0d && b !== 0x0a) flat[n++] = b;
    if (n < 470) throw new DataFormatError('notPor');
    // table[c] is the byte this file uses for portable character code c.
    const table256 = flat.subarray(200, 456);
    const map = new Map<number, string>();
    const set = (code: number, ch: string) => {
        const b = table256[code];
        if (b !== 0 && !map.has(b)) map.set(b, ch);
    };
    for (let i = 0; i < 10; i++) set(64 + i, String.fromCharCode(0x30 + i));
    for (let i = 0; i < 26; i++) set(74 + i, String.fromCharCode(0x41 + i));
    for (let i = 0; i < 26; i++) set(100 + i, String.fromCharCode(0x61 + i));
    [...SYMBOLS].forEach((ch, i) => set(126 + i, ch));
    const out: string[] = new Array(n - 456);
    for (let i = 456; i < n; i++) out[i - 456] = map.get(flat[i]) ?? '?';
    const s = out.join('');
    if (!s.startsWith('SPSSPORT')) throw new DataFormatError('notPor');

    let pos = 8;
    const truncated = (): never => { throw new DataFormatError('truncated'); };
    const tag = (): string => (pos < s.length ? s[pos++] : truncated());
    const peek = (): string => s[pos] ?? '';
    const num = (): number => {
        if (s[pos] === '*') { pos += 2; return NaN; }
        let neg = false;
        if (s[pos] === '-') { neg = true; pos++; }
        let mant = 0;
        let frac = 0;
        let scale = 1;
        let afterDot = false;
        for (;;) {
            if (pos >= s.length) truncated();
            const c = s[pos++];
            if (c === '/') break;
            if (c === '.') { afterDot = true; continue; }
            if (c === '+' || c === '-') {
                let e = 0;
                for (;;) {
                    if (pos >= s.length) truncated();
                    const ec = s[pos++];
                    if (ec === '/') break;
                    const d = DIGITS.indexOf(ec);
                    if (d < 0) truncated();
                    e = e * 30 + d;
                }
                const value = (mant + frac) * 30 ** (c === '-' ? -e : e);
                return neg ? -value : value;
            }
            const d = DIGITS.indexOf(c);
            if (d < 0) truncated();
            if (afterDot) { scale /= 30; frac += d * scale; } else mant = mant * 30 + d;
        }
        return neg ? -(mant + frac) : mant + frac;
    };
    const str = (): string => {
        const len = num();
        if (!Number.isFinite(len) || len < 0 || pos + len > s.length) truncated();
        const v = s.slice(pos, pos + len);
        pos += len;
        return v;
    };

    tag(); // format version
    const date = str();
    const time = str();
    const meta: Array<[string, string]> = [];
    let product = '';
    let weight = '';
    const vars: SpssVariable[] = [];
    const byName = new Map<string, SpssVariable>();
    let sawData = false;
    while (!sawData) {
        const t = tag();
        switch (t) {
            case '1': product = str(); break;
            case '2': meta.push(['author', str()]); break;
            case '3': meta.push(['subproduct', str()]); break;
            case '4': num(); break;
            case '5': num(); break;
            case '6': weight = str(); break;
            case '7': {
                const width = num();
                const name = str();
                const print = [num(), num(), num()];
                num(); num(); num();
                const variable: SpssVariable = { name, width, fmtType: portableFormatType(print[0]), fmtWidth: print[1], fmtDec: print[2] };
                for (;;) {
                    const c = peek();
                    if (c === '8' || c === '9' || c === 'A') { pos++; if (width === 0) num(); else str(); }
                    else if (c === 'B') { pos++; if (width === 0) { num(); num(); } else { str(); str(); } }
                    else if (c === 'C') { pos++; variable.label = str(); }
                    else break;
                }
                vars.push(variable);
                byName.set(name, variable);
                if (vars.length > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
                break;
            }
            case 'D': {
                const count = num();
                const names: string[] = [];
                for (let i = 0; i < count; i++) names.push(str());
                const nlabels = num();
                const entries: Array<[number | string, string]> = [];
                const numeric = (byName.get(names[0])?.width ?? 0) === 0;
                for (let i = 0; i < nlabels; i++) {
                    const key = numeric ? num() : str().replace(/ +$/, '');
                    entries.push([key, str()]);
                }
                for (const name of names) {
                    const variable = byName.get(name);
                    if (variable) variable.valueLabels = new Map(entries);
                }
                break;
            }
            case 'E': {
                const lines = num();
                for (let i = 0; i < lines; i++) str();
                break;
            }
            case 'F': sawData = true; break;
            default: throw new DataFormatError('badRecord', t);
        }
    }

    const result = emptyTable('por');
    result.columns = vars.map(spssColumn);
    let total = 0;
    try {
        while (pos < s.length && s[pos] !== 'Z' && vars.length > 0) {
            const row: DataCell[] = [];
            for (const variable of vars) {
                if (variable.width === 0) {
                    const v = num();
                    row.push(Number.isNaN(v) ? null : spssNumber(variable, v));
                } else {
                    row.push(str().replace(/ +$/, ''));
                }
            }
            total++;
            if (result.rows.length < opts.maxRows) result.rows.push(row);
        }
        result.totalRows = total;
    } catch {
        result.warnings.push('rowsDamaged');
        result.totalRows = null;
    }
    result.truncated = result.totalRows === null || result.rows.length < result.totalRows;
    if (product) result.meta.push(['product', product]);
    result.meta.push(['created', `${date} ${time}`.trim()], ...meta);
    if (weight) result.meta.push(['weight', weight]);
    return result;
}

// SAS transport file (.xpt): CPORT-less XPORT version 5, and version 8/9 whose
// long names and labels come in LABELV8/LABELV9 records. 80-byte records, IBM
// floating point numbers, the first member (dataset) only.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, decodePadded, emptyTable, viewOf } from './model';
import { sasFormatKind, sasValue } from './sasCommon';

const REC = 80;

const asciiAt = (bytes: Uint8Array, at: number, n: number) => decodePadded(bytes.subarray(at, at + n), 'windows-1252');

/** IBM System/360 floating point (1 + 7 + 56 bits, base 16), `len` bytes stored (2 to 8); null for a SAS missing value. */
function ibmToNumber(bytes: Uint8Array, at: number, len: number): number | null {
    const b0 = bytes[at];
    let rest = true;
    for (let i = 1; i < len; i++) if (bytes[at + i] !== 0) { rest = false; break; }
    if (rest && (b0 === 0x2e || b0 === 0x5f || (b0 >= 0x41 && b0 <= 0x5a))) return null;
    const b = (i: number) => (i < len ? bytes[at + i] : 0);
    const exp = (b0 & 0x7f) - 64;
    const hi = (b(1) << 16) | (b(2) << 8) | b(3);
    const lo = b(4) * 2 ** 24 + ((b(5) << 16) | (b(6) << 8) | b(7));
    if (hi === 0 && lo === 0) return 0;
    const value = (hi / 2 ** 24 + lo / 2 ** 56) * 16 ** exp;
    return b0 & 0x80 ? -value : value;
}

const looksLikeXpt = (head: Uint8Array): boolean =>
    head.length >= 48 && asciiAt(head, 0, 20) === 'HEADER RECORD*******' && /^LIB/.test(asciiAt(head, 20, 8));

export function parseXpt(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (!looksLikeXpt(bytes)) throw new DataFormatError('notXpt');
    const v8 = asciiAt(bytes, 20, 8).startsWith('LIBV8') || asciiAt(bytes, 20, 8).startsWith('LIBV9');
    // Find the NAMESTR header.
    let p = 0;
    let nvars = -1;
    for (; p + REC <= bytes.length; p += REC) {
        if (asciiAt(bytes, p, 48).startsWith('HEADER RECORD*******NAM')) {
            nvars = parseInt(asciiAt(bytes, p + 54, 4), 10);
            p += REC;
            break;
        }
    }
    if (!(nvars > 0) || nvars > MAX_COLUMNS) throw new DataFormatError('notXpt');
    const NS = 140;
    if (p + nvars * NS > bytes.length) throw new DataFormatError('truncated');
    const v = viewOf(bytes);
    interface Var { name: string; label: string; format: string; num: boolean; len: number; pos: number; index: number }
    const vars: Var[] = [];
    for (let i = 0; i < nvars; i++) {
        const o = p + i * NS;
        vars.push({
            num: v.getInt16(o, false) === 1,
            len: v.getInt16(o + 4, false),
            index: v.getInt16(o + 6, false),
            name: asciiAt(bytes, o + 8, 8),
            label: asciiAt(bytes, o + 16, 40),
            format: asciiAt(bytes, o + 56, 8),
            pos: v.getInt32(o + 84, false),
        });
    }
    p += Math.ceil((nvars * NS) / REC) * REC;
    // Long names and labels (version 8 and 9).
    if (v8 && asciiAt(bytes, p, 48).startsWith('HEADER RECORD*******LABELV')) {
        const nine = asciiAt(bytes, p, 48).startsWith('HEADER RECORD*******LABELV9');
        const count = parseInt(asciiAt(bytes, p + 48, 6), 10) || 0;
        p += REC;
        for (let i = 0; i < count && p + 6 <= bytes.length; i++) {
            const idx = v.getInt16(p, false);
            const nameLen = v.getInt16(p + 2, false);
            const labelLen = v.getInt16(p + 4, false);
            let o = p + 6;
            let fmtLen = 0;
            let infLen = 0;
            if (nine) { fmtLen = v.getInt16(o, false); infLen = v.getInt16(o + 2, false); o += 4; }
            const name = asciiAt(bytes, o, nameLen); o += nameLen;
            const label = asciiAt(bytes, o, labelLen); o += labelLen;
            const format = asciiAt(bytes, o, fmtLen); o += fmtLen + infLen;
            const target = vars.find(x => x.index === idx) ?? vars[idx - 1];
            if (target) {
                if (name) target.name = name;
                if (label) target.label = label;
                if (format) target.format = format;
            }
            p = o;
        }
        p = Math.ceil(p / REC) * REC;
    }
    // The OBS header, then the observations.
    while (p + REC <= bytes.length && !asciiAt(bytes, p, 48).startsWith('HEADER RECORD*******OBS')) p += REC;
    p += REC;
    const table = emptyTable('xpt');
    if (p > bytes.length) throw new DataFormatError('truncated');
    const rowLen = vars.reduce((sum, x) => sum + x.len, 0);
    if (rowLen <= 0) throw new DataFormatError('notXpt');
    const avail = bytes.length - p;
    let nobs = Math.floor(avail / rowLen);
    const blank = (row: number) => {
        for (let i = 0; i < rowLen; i++) if (bytes[p + row * rowLen + i] !== 0x20) return false;
        return true;
    };
    while (nobs > 0 && blank(nobs - 1) && Math.ceil(((nobs - 1) * rowLen) / REC) * REC === Math.ceil((nobs * rowLen) / REC) * REC) nobs--;
    // A file cut short pads the last block with blanks only up to 79 bytes; this drops that padding row.
    table.columns = vars.map((x): DataColumn => {
        const kind = x.num ? sasFormatKind(x.format) : null;
        return {
            name: x.name,
            type: `${x.num ? 'num' : `char(${x.len})`}${x.format ? ` ${x.format}` : ''}`,
            kind: kind === 'datetime' ? 'datetime' : kind === 'date' ? 'date' : undefined,
            label: x.label || undefined,
        };
    });
    const kinds = vars.map(x => (x.num ? sasFormatKind(x.format) : null));
    for (let r = 0; r < nobs && table.rows.length < opts.maxRows; r++) {
        const base = p + r * rowLen;
        const row: DataCell[] = [];
        for (let i = 0; i < vars.length; i++) {
            const x = vars[i];
            const at = base + x.pos;
            if (x.num) {
                const n = ibmToNumber(bytes, at, x.len);
                row.push(n === null ? null : sasValue(kinds[i], n));
            } else {
                row.push(decodePadded(bytes.subarray(at, at + x.len), 'windows-1252'));
            }
        }
        table.rows.push(row);
    }
    table.totalRows = nobs;
    table.truncated = table.rows.length < nobs;
    table.meta.push(['version', v8 ? 'XPORT v8/v9' : 'XPORT v5']);
    return table;
}

// Row access for FITS table extensions.
//
// BINTABLE: fixed-width big-endian rows of NAXIS1 bytes, NAXIS2 rows; each
// column is described by TFORMn = rT (repeat count + type letter), with
// optional TTYPEn (name), TUNITn, TSCALn/TZEROn and TNULLn. Variable-length
// arrays (P / Q descriptors) point into the heap that follows the rows.
//
// TABLE (ASCII): each row is NAXIS1 characters; column n starts at TBCOLn
// (1-based) and is formatted by a Fortran-style TFORMn (Aw, Iw, Fw.d, Ew.d, Dw.d).
//
// Only the rows a page asks for are read.

import { hduNumber, hduString, type FitsHdu } from './fitsParser';

export interface FitsColumn {
    name: string;
    unit: string;
    tform: string;
    type: string;
    repeat: number;
    /** Byte offset within a row (BINTABLE) or 0-based character column (TABLE). */
    offset: number;
    /** Bytes (BINTABLE) or characters (TABLE). */
    width: number;
    scale: number;
    zero: number;
    tnull: number | string | null;
    /** For P/Q columns: the element type in the heap. */
    heapType: string;
    supported: boolean;
}

export interface FitsTable {
    ascii: boolean;
    rows: number;
    rowBytes: number;
    columns: FitsColumn[];
    heapStart: number;
}

const BIN_SIZE: Record<string, number> = { L: 1, X: 0, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };
const ELEM_SIZE: Record<string, number> = { L: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16 };

export function parseTable(h: FitsHdu): FitsTable {
    const ascii = h.kind === 'table';
    const n = Math.max(0, Math.min(999, hduNumber(h, 'TFIELDS', 0)));
    const rowBytes = h.naxis[0] ?? 0;
    const rows = h.naxis[1] ?? 0;
    const columns: FitsColumn[] = [];
    let offset = 0;
    for (let i = 1; i <= n; i++) {
        const tform = hduString(h, `TFORM${i}`).toUpperCase();
        const name = hduString(h, `TTYPE${i}`) || `COL${i}`;
        const unit = hduString(h, `TUNIT${i}`);
        const scale = hduNumber(h, `TSCAL${i}`, 1);
        const zero = hduNumber(h, `TZERO${i}`, 0);
        const tn = h.values.get(`TNULL${i}`);
        const tnull = typeof tn === 'number' || typeof tn === 'string' ? tn : null;
        if (ascii) {
            const m = /^([AIFED])(\d+)(?:\.(\d+))?$/.exec(tform);
            const start = Math.max(0, hduNumber(h, `TBCOL${i}`, 1) - 1);
            columns.push({
                name, unit, tform, type: m ? m[1] : '?', repeat: 1, offset: start, width: m ? +m[2] : 0,
                scale, zero, tnull, heapType: '', supported: !!m,
            });
            continue;
        }
        const m = /^(\d*)([LXBIJKAEDCMPQ])(.*)$/.exec(tform);
        if (!m) {
            columns.push({ name, unit, tform, type: '?', repeat: 0, offset, width: 0, scale, zero, tnull, heapType: '', supported: false });
            continue;
        }
        const repeat = m[1] === '' ? 1 : +m[1];
        const type = m[2];
        const width = type === 'X' ? Math.ceil(repeat / 8) : BIN_SIZE[type] * repeat;
        const heapType = type === 'P' || type === 'Q' ? (m[3].trim()[0] ?? '') : '';
        columns.push({
            name, unit, tform, type, repeat, offset, width, scale, zero, tnull, heapType,
            supported: type === 'P' || type === 'Q' ? heapType in ELEM_SIZE : true,
        });
        offset += width;
    }
    const theap = hduNumber(h, 'THEAP', rowBytes * rows);
    return { ascii, rows, rowBytes, columns, heapStart: h.dataStart + theap };
}

/** Maximum elements of an array cell turned into text. */
export const MAX_CELL_ELEMENTS = 16;

const fmtFloat = (v: number, digits: number): string => {
    if (Number.isNaN(v)) return 'NaN';
    if (!Number.isFinite(v)) return v > 0 ? 'Inf' : '-Inf';
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    return String(Number(v.toPrecision(digits)));
};

function readElem(dv: DataView, off: number, type: string, col: FitsColumn): string {
    const scaled = (raw: number) => {
        if (col.tnull !== null && raw === col.tnull) return 'NULL';
        const v = col.zero + col.scale * raw;
        return col.scale === 1 && Number.isInteger(v) ? String(v) : fmtFloat(v, 10);
    };
    switch (type) {
        case 'L': { const b = dv.getUint8(off); return b === 84 ? 'T' : b === 70 ? 'F' : ''; }
        case 'B': return scaled(dv.getUint8(off));
        case 'I': return scaled(dv.getInt16(off, false));
        case 'J': return scaled(dv.getInt32(off, false));
        case 'K': {
            const big = dv.getBigInt64(off, false);
            if (col.tnull !== null && Number(big) === col.tnull) return 'NULL';
            // TZERO = 2^63 is the unsigned-64 convention: exact in BigInt, not in a double.
            if (col.scale === 1 && col.zero === 9223372036854775808) return (big + 9223372036854775808n).toString();
            if (col.scale === 1 && col.zero === 0) return big.toString();
            return scaled(Number(big));
        }
        case 'E': return fmtFloat(col.zero + col.scale * dv.getFloat32(off, false), 7);
        case 'D': return fmtFloat(col.zero + col.scale * dv.getFloat64(off, false), 15);
        case 'C': return `(${fmtFloat(dv.getFloat32(off, false), 7)}, ${fmtFloat(dv.getFloat32(off + 4, false), 7)})`;
        case 'M': return `(${fmtFloat(dv.getFloat64(off, false), 15)}, ${fmtFloat(dv.getFloat64(off + 8, false), 15)})`;
        default: return '';
    }
}

const latin1 = new TextDecoder('latin1');

function readArray(dv: DataView, bytes: Uint8Array, off: number, type: string, count: number, col: FitsColumn): string {
    if (type === 'A') {
        const raw = latin1.decode(bytes.subarray(off, off + count));
        const nul = raw.indexOf('\0');
        return (nul >= 0 ? raw.slice(0, nul) : raw).trimEnd();
    }
    const size = ELEM_SIZE[type];
    const shown = Math.min(count, MAX_CELL_ELEMENTS);
    const parts: string[] = [];
    for (let k = 0; k < shown; k++) parts.push(readElem(dv, off + k * size, type, col));
    if (count === 1) return parts[0] ?? '';
    return `[${parts.join(', ')}${count > shown ? `, … (${count})` : ''}]`;
}

/** Text of each cell of rows [start, end). Rows past the end of the file come back empty. */
export function readRows(buf: ArrayBuffer, h: FitsHdu, table: FitsTable, start: number, end: number): string[][] {
    const out: string[][] = [];
    const dv = new DataView(buf);
    const bytes = new Uint8Array(buf);
    const last = Math.min(end, table.rows);
    for (let r = Math.max(0, start); r < last; r++) {
        const rowOff = h.dataStart + r * table.rowBytes;
        if (rowOff + table.rowBytes > buf.byteLength) break;
        if (table.ascii) {
            const line = latin1.decode(bytes.subarray(rowOff, rowOff + table.rowBytes));
            out.push(table.columns.map(c => readAsciiCell(line, c)));
            continue;
        }
        out.push(table.columns.map(c => {
            if (!c.supported) return '…';
            const off = rowOff + c.offset;
            try {
                if (c.type === 'X') {
                    const bits: string[] = [];
                    for (let b = 0; b < Math.min(c.repeat, 64); b++) bits.push((bytes[off + (b >> 3)] >> (7 - (b & 7))) & 1 ? '1' : '0');
                    return bits.join('') + (c.repeat > 64 ? '…' : '');
                }
                if (c.type === 'P' || c.type === 'Q') {
                    const count = c.type === 'P' ? dv.getUint32(off, false) : Number(dv.getBigUint64(off, false));
                    const hoff = c.type === 'P' ? dv.getUint32(off + 4, false) : Number(dv.getBigUint64(off + 8, false));
                    const at = table.heapStart + hoff;
                    const need = Math.min(count, c.heapType === 'A' ? count : MAX_CELL_ELEMENTS) * (ELEM_SIZE[c.heapType] ?? 1);
                    if (at + need > buf.byteLength || at < h.dataStart) return '?';
                    return readArray(dv, bytes, at, c.heapType, count, c);
                }
                if (c.repeat === 0) return '';
                return readArray(dv, bytes, off, c.type, c.repeat, c);
            } catch {
                return '?';
            }
        }));
    }
    return out;
}

function readAsciiCell(line: string, c: FitsColumn): string {
    if (!c.supported) return '…';
    const raw = line.slice(c.offset, c.offset + c.width);
    const text = raw.trim();
    if (c.type === 'A') return raw.trimEnd();
    if (text === '' || (c.tnull !== null && text === String(c.tnull).trim())) return text === '' ? '' : 'NULL';
    const v = Number(text.replace(/[dD]/, 'E'));
    if (!Number.isFinite(v)) return text;
    if (c.scale === 1 && c.zero === 0) return text;
    return fmtFloat(c.zero + c.scale * v, 10);
}

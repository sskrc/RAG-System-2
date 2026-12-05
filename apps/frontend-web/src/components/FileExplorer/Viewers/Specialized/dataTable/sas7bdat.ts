// SAS data set (.sas7bdat), 32- and 64-bit, either byte order, uncompressed or
// with the RLE ("SASYZCRL") / RDC ("SASYZCR2") row compression. The layout is
// the one pandas' and ReadStat's readers document: a header, then fixed-size
// pages whose subheaders hold the column metadata and (when compressed) the rows.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, dateFromMs, decodePadded, emptyTable, viewOf } from './model';
import { sasFormatKind, sasValue } from './sasCommon';

const looksLikeSas7bdat = (head: Uint8Array): boolean =>
    head.length >= 32 && head[12] === 0xc2 && head[13] === 0xea && head[14] === 0x81 && head[15] === 0x60;

const ENCODINGS: Record<number, string> = {
    20: 'utf-8', 28: 'utf-8', 29: 'iso-8859-1', 30: 'iso-8859-2', 31: 'iso-8859-3', 32: 'iso-8859-4', 33: 'iso-8859-5',
    34: 'iso-8859-6', 35: 'iso-8859-7', 36: 'iso-8859-8', 60: 'windows-1250', 61: 'windows-1251', 62: 'windows-1252',
    63: 'windows-1253', 64: 'windows-1254', 65: 'windows-1255', 66: 'windows-1256', 67: 'windows-1257', 68: 'windows-1258',
    118: 'big5', 119: 'big5', 123: 'big5', 125: 'gbk', 126: 'gbk', 134: 'euc-jp', 138: 'shift_jis', 140: 'euc-kr', 141: 'euc-kr',
};

// Subheader signatures (the low 32 bits of the 4- or 8-byte value).
const SIG = {
    rowSize: 0xf7f7f7f7, columnSize: 0xf6f6f6f6, counts: 0xfffffc00, columnText: 0xfffffffd, columnName: 0xffffffff,
    columnAttrs: 0xfffffffc, formatLabel: 0xfffffbfe, columnList: 0xfffffffe,
} as const;

/** SASYZCRL run-length decompression of one row. */
function rleDecompress(input: Uint8Array, outLen: number): Uint8Array {
    const out = new Uint8Array(outLen);
    let o = 0;
    let i = 0;
    const copy = (n: number) => {
        for (let k = 0; k < n && i < input.length && o < outLen; k++) out[o++] = input[i++];
    };
    const fill = (n: number, b: number) => {
        for (let k = 0; k < n && o < outLen; k++) out[o++] = b;
    };
    while (i < input.length && o < outLen) {
        const control = input[i++];
        const cmd = control >> 4;
        const len = control & 0x0f;
        switch (cmd) {
            case 0: { const n = input[i++] + 64 + len * 256; copy(n); break; }
            case 1: { const n = input[i++] + 64 + len * 256 + 4096; copy(n); break; }
            case 2: copy(len + 96); break;
            case 4: { const n = input[i++] + 18 + len * 256; fill(n, input[i++]); break; }
            case 5: { const n = input[i++] + 17 + len * 256; fill(n, 0x40); break; }
            case 6: { const n = input[i++] + 17 + len * 256; fill(n, 0x20); break; }
            case 7: { const n = input[i++] + 17 + len * 256; fill(n, 0x00); break; }
            case 8: copy(len + 1); break;
            case 9: copy(len + 17); break;
            case 10: copy(len + 33); break;
            case 11: copy(len + 49); break;
            case 12: fill(len + 3, input[i++]); break;
            case 13: fill(len + 2, 0x40); break;
            case 14: fill(len + 2, 0x20); break;
            case 15: fill(len + 2, 0x00); break;
            default: throw new DataFormatError('badRle');
        }
    }
    return out;
}

/** SASYZCR2 ("RDC") decompression of one row. */
function rdcDecompress(input: Uint8Array, outLen: number): Uint8Array {
    const out = new Uint8Array(outLen);
    let o = 0;
    let i = 0;
    let ctrlBits = 0;
    let ctrlMask = 0;
    while (i < input.length && o < outLen) {
        ctrlMask >>= 1;
        if (ctrlMask === 0) {
            if (i + 1 >= input.length) break;
            ctrlBits = (input[i] << 8) | input[i + 1];
            i += 2;
            ctrlMask = 0x8000;
        }
        if ((ctrlBits & ctrlMask) === 0) {
            out[o++] = input[i++];
            continue;
        }
        const cmd = (input[i] >> 4) & 0x0f;
        let cnt = input[i] & 0x0f;
        i++;
        if (cmd === 0) {
            cnt += 3;
            const b = input[i++];
            for (let k = 0; k < cnt && o < outLen; k++) out[o++] = b;
        } else if (cmd === 1) {
            cnt += (input[i++] << 4) + 19;
            const b = input[i++];
            for (let k = 0; k < cnt && o < outLen; k++) out[o++] = b;
        } else if (cmd === 2) {
            let ofs = cnt + 3;
            ofs += input[i++] << 4;
            cnt = input[i++] + 16;
            for (let k = 0; k < cnt && o < outLen; k++, o++) out[o] = out[o - ofs] ?? 0;
        } else {
            let ofs = cnt + 3;
            ofs += input[i++] << 4;
            for (let k = 0; k < cmd && o < outLen; k++, o++) out[o] = out[o - ofs] ?? 0;
        }
    }
    return out;
}

interface Attr { offset: number; length: number; numeric: boolean }

export function parseSas7bdat(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (!looksLikeSas7bdat(bytes) || bytes.length < 300) throw new DataFormatError('notSas');
    const v = viewOf(bytes);
    const u64 = bytes[32] === 0x33;
    const a1 = bytes[35] === 0x33 ? 4 : 0;
    const le = bytes[37] === 1;
    const intLen = u64 ? 8 : 4;
    const bitOffset = u64 ? 32 : 16;
    const ptrLen = u64 ? 24 : 12;
    const u16 = (at: number) => v.getUint16(at, le);
    const i16 = (at: number) => v.getInt16(at, le);
    const u32 = (at: number) => v.getUint32(at, le);
    const int = (at: number) => (u64 ? Number(v.getBigUint64(at, le)) : u32(at));
    const encoding = ENCODINGS[bytes[70]] ?? 'windows-1252';
    const headerLength = u32(196 + a1);
    const pageSize = u32(200 + a1);
    const pageCount = u32(204 + a1);
    if (headerLength < 288 || pageSize < 64 || headerLength > bytes.length) throw new DataFormatError('notSas');
    const created = v.getFloat64(164 + a1, le);
    const modified = v.getFloat64(172 + a1, le);
    const name = decodePadded(bytes.subarray(92, 156), encoding);

    let rowLength = 0;
    let rowCount = 0;
    let mixPageRowCount = 0;
    let columnCount = 0;
    let compression: '' | 'SASYZCRL' | 'SASYZCR2' = '';
    const texts: Uint8Array[] = [];
    const names: Array<[number, number, number]> = [];
    const attrs: Attr[] = [];
    const formats: Array<[number, number, number]> = [];
    const labels: Array<[number, number, number]> = [];
    const rows: DataCell[][] = [];
    let readRows = 0;

    const textOf = (ref: [number, number, number] | undefined): string => {
        if (!ref) return '';
        const block = texts[ref[0]];
        if (!block || ref[2] === 0) return '';
        return decodePadded(block.subarray(ref[1], ref[1] + ref[2]), encoding);
    };

    // Columns are built lazily from the metadata once the first row is needed.
    let columns: DataColumn[] = [];
    let kinds: Array<ReturnType<typeof sasFormatKind>> = [];
    let ready = false;
    const prepare = () => {
        if (ready) return;
        ready = true;
        const n = Math.min(attrs.length, columnCount || attrs.length);
        if (n > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
        columns = [];
        kinds = [];
        for (let i = 0; i < n; i++) {
            const format = textOf(formats[i]);
            const kind = attrs[i].numeric ? sasFormatKind(format) : null;
            kinds.push(kind);
            columns.push({
                name: textOf(names[i]) || `V${i + 1}`,
                type: `${attrs[i].numeric ? 'num' : `char(${attrs[i].length})`}${format ? ` ${format}` : ''}`,
                kind: kind === 'datetime' ? 'datetime' : kind === 'date' ? 'date' : undefined,
                label: textOf(labels[i]) || undefined,
            });
        }
    };

    const decodeRow = (src: Uint8Array, start: number): void => {
        prepare();
        const row: DataCell[] = [];
        const dv = viewOf(src);
        for (let i = 0; i < columns.length; i++) {
            const a = attrs[i];
            const at = start + a.offset;
            if (at + a.length > src.length) { row.push(null); continue; }
            if (a.numeric) {
                let n: number;
                if (a.length === 8) {
                    n = dv.getFloat64(at, le);
                } else {
                    const tmp = new Uint8Array(8);
                    if (le) tmp.set(src.subarray(at, at + a.length), 8 - a.length); else tmp.set(src.subarray(at, at + a.length), 0);
                    n = new DataView(tmp.buffer).getFloat64(0, le);
                }
                row.push(sasValue(kinds[i], n));
            } else {
                row.push(decodePadded(src.subarray(at, at + a.length), encoding));
            }
        }
        rows.push(row);
    };

    const pageTypeData = 256;
    for (let page = 0; page < pageCount; page++) {
        const base = headerLength + page * pageSize;
        if (base + pageSize > bytes.length) break;
        const type = i16(base + bitOffset);
        const blockCount = u16(base + bitOffset + 2);
        const subCount = u16(base + bitOffset + 4);
        const hasSubs = type === 0 || type === 1024 || type === 512 || type === 640 || type === 16384 || type === -28672;
        const dataPointers: Array<[number, number, number, number]> = [];
        if (hasSubs) {
            for (let s = 0; s < subCount; s++) {
                const ptr = base + bitOffset + 8 + s * ptrLen;
                if (ptr + ptrLen > bytes.length) break;
                const offset = int(ptr);
                const length = int(ptr + intLen);
                const comp = bytes[ptr + 2 * intLen];
                const stype = bytes[ptr + 2 * intLen + 1];
                if (length === 0 || comp === 1) continue;
                const at = base + offset;
                if (offset > pageSize || at + length > bytes.length) continue;
                const sig = u32(le || !u64 ? at : at + 4);
                if (sig === SIG.rowSize && length > 30 * intLen) {
                    rowLength = int(at + 5 * intLen);
                    rowCount = int(at + 6 * intLen);
                    columnCount = int(at + 9 * intLen) + int(at + 10 * intLen);
                    mixPageRowCount = int(at + 15 * intLen);
                } else if (sig === SIG.columnSize) {
                    columnCount = int(at + intLen);
                } else if (sig === SIG.columnText) {
                    const size = u16(at + intLen);
                    const block = bytes.subarray(at + intLen, at + intLen + size);
                    texts.push(block);
                    if (texts.length === 1) {
                        const asText = decodePadded(block, 'windows-1252');
                        if (asText.includes('SASYZCRL')) compression = 'SASYZCRL';
                        else if (asText.includes('SASYZCR2')) compression = 'SASYZCR2';
                    }
                } else if (sig === SIG.columnName) {
                    const b = at + intLen;
                    const n = Math.floor((length - 2 * intLen - 12) / 8);
                    for (let i = 0; i < n; i++) {
                        const e = b + 8 * (i + 1);
                        names.push([u16(e), u16(e + 2), u16(e + 4)]);
                    }
                } else if (sig === SIG.columnAttrs) {
                    const n = Math.floor((length - 2 * intLen - 12) / (intLen + 8));
                    for (let i = 0; i < n; i++) {
                        // data offset, 4-byte length, type byte, as pandas reads them
                        const offsetAt = at + intLen + 8 + i * (intLen + 8);
                        const lengthAt = at + 2 * intLen + 8 + i * (intLen + 8);
                        const typeAt = at + 2 * intLen + 14 + i * (intLen + 8);
                        attrs.push({ offset: int(offsetAt), length: u32(lengthAt), numeric: bytes[typeAt] === 1 });
                    }
                } else if (sig === SIG.formatLabel) {
                    const k = 3 * intLen;
                    formats.push([u16(at + 22 + k), u16(at + 24 + k), u16(at + 26 + k)]);
                    labels.push([u16(at + 28 + k), u16(at + 30 + k), u16(at + 32 + k)]);
                } else if (sig === SIG.counts || sig === SIG.columnList) {
                    // not needed
                } else if (compression && (comp === 4 || comp === 0) && stype === 1) {
                    dataPointers.push([offset, length, comp, stype]);
                }
            }
        }
        if (readRows >= rowCount && rowCount > 0) continue;
        if (type === pageTypeData || type === 512 || type === 640) {
            let start: number;
            let n: number;
            if (type === pageTypeData) {
                start = base + bitOffset + 8;
                n = blockCount;
            } else {
                let align = (bitOffset + 8 + subCount * ptrLen) % 8;
                if (align) align = 8 - align;
                start = base + bitOffset + 8 + align + subCount * ptrLen;
                n = Math.min(rowCount - readRows, mixPageRowCount);
            }
            if (rowLength <= 0) continue;
            for (let r = 0; r < n && readRows < rowCount; r++, readRows++) {
                const at = start + r * rowLength;
                if (at + rowLength > bytes.length) break;
                if (rows.length < opts.maxRows) decodeRow(bytes, at);
            }
        } else if (dataPointers.length > 0) {
            for (const [offset, length, comp] of dataPointers) {
                if (readRows >= rowCount) break;
                readRows++;
                if (rows.length >= opts.maxRows) continue;
                const raw = bytes.subarray(base + offset, base + offset + length);
                let row: Uint8Array;
                if (comp === 0 || length === rowLength) row = raw;
                else row = compression === 'SASYZCRL' ? rleDecompress(raw, rowLength) : rdcDecompress(raw, rowLength);
                decodeRow(row, 0);
            }
        }
        if (rows.length >= opts.maxRows && rowCount > 0) break;
    }
    prepare();

    const table = emptyTable('sas7bdat');
    table.columns = columns;
    table.rows = rows;
    table.totalRows = rowCount;
    table.truncated = rows.length < rowCount;
    if (rows.length < rowCount && rows.length < opts.maxRows) table.warnings.push('rowsDamaged');
    table.meta.push(['dataset', name], ['encoding', encoding], ['compression', compression || 'none']);
    const c = dateFromMs((created - 315619200) * 1000);
    if (c) table.meta.push(['created', c.toISOString().replace('T', ' ').slice(0, 19)]);
    const m = dateFromMs((modified - 315619200) * 1000);
    if (m) table.meta.push(['modified', m.toISOString().replace('T', ' ').slice(0, 19)]);
    table.meta.push(['bits', u64 ? '64' : '32']);
    return table;
}

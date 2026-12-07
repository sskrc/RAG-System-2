// A dBase / FoxPro memo file (.fpt, .dbt) on its own: the blocks it holds, one row each.
// FoxPro's .fpt: a header with the next free block and the block size (both big-endian), then blocks of
// type + length (big-endian) + data. dBase IV's .dbt: 512-byte blocks that start FF FF 08 00 + length (little-endian).
// dBase III's .dbt: 512-byte blocks of text that end with 0x1A 0x1A.

import { type DataTable, DataFormatError, MAX_ROWS, decodeText, emptyTable, viewOf } from './model';

const MAX_BLOCKS = MAX_ROWS;
const SNIPPET = 160;
const FPT_TYPES = ['picture', 'text', 'object'];

/** UTF-8 when the bytes are valid UTF-8, else windows-1252: a memo file does not say which code page its table used. */
function decodeMemo(bytes: Uint8Array): string {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return decodeText(bytes, 'windows-1252');
    }
}

const snippet = (bytes: Uint8Array): string => {
    const text = decodeMemo(bytes.subarray(0, SNIPPET * 4)).replace(/[\0\r\n\t]+/g, ' ').trim();
    return text.length > SNIPPET ? `${text.slice(0, SNIPPET)}…` : text;
};

function parseFpt(bytes: Uint8Array): DataTable {
    if (bytes.length < 512) throw new DataFormatError('notMemo');
    const v = viewOf(bytes);
    const nextFree = v.getUint32(0, false);
    const blockSize = v.getUint16(6, false);
    if (blockSize === 0) throw new DataFormatError('notMemo');
    const table = emptyTable('fpt');
    table.columns = [{ name: 'Block', type: 'int' }, { name: 'Type', type: 'text' }, { name: 'Bytes', type: 'int' }, { name: 'Text', type: 'text' }];
    let block = Math.ceil(512 / blockSize);
    while (block * blockSize + 8 <= bytes.length) {
        const at = block * blockSize;
        const type = v.getUint32(at, false);
        const length = v.getUint32(at + 4, false);
        if (type > 2 || at + 8 + length > bytes.length) {
            if (table.rows.length === 0) throw new DataFormatError('notMemo');
            table.warnings.push('rowsDamaged');
            break;
        }
        if (table.rows.length >= MAX_BLOCKS) { table.truncated = true; break; }
        table.rows.push([block, FPT_TYPES[type], length, type === 1 ? snippet(bytes.subarray(at + 8, at + 8 + length)) : '']);
        block += Math.ceil((8 + length) / blockSize);
    }
    table.totalRows = table.truncated ? null : table.rows.length;
    table.meta = [['version', 'FoxPro'], ['blockSize', String(blockSize)], ['nextBlock', String(nextFree)]];
    return table;
}

function parseDbt(bytes: Uint8Array): DataTable {
    if (bytes.length < 512) throw new DataFormatError('notMemo');
    const v = viewOf(bytes);
    const nextFree = v.getUint32(0, true);
    const isFour = bytes[512] === 0xff && bytes[513] === 0xff && bytes[514] === 0x08 && bytes[515] === 0x00;
    const table = emptyTable('dbt');
    table.columns = [{ name: 'Block', type: 'int' }, { name: 'Bytes', type: 'int' }, { name: 'Text', type: 'text' }];
    let block = 1;
    while (block * 512 < bytes.length) {
        const at = block * 512;
        let length: number;
        let from = at;
        let consumed: number;
        if (isFour) {
            if (at + 8 > bytes.length || bytes[at] !== 0xff || bytes[at + 1] !== 0xff || bytes[at + 2] !== 0x08) {
                if (table.rows.length === 0) throw new DataFormatError('notMemo');
                table.warnings.push('rowsDamaged');
                break;
            }
            const whole = v.getUint32(at + 4, true);
            if (whole < 8) { table.warnings.push('rowsDamaged'); break; }
            from = at + 8;
            length = Math.min(whole - 8, bytes.length - from);
            consumed = Math.ceil(whole / 512);
        } else {
            let end = at;
            while (end < bytes.length && bytes[end] !== 0x1a) end++;
            length = end - at;
            consumed = Math.ceil((length + 2) / 512);
        }
        if (table.rows.length >= MAX_BLOCKS) { table.truncated = true; break; }
        table.rows.push([block, length, snippet(bytes.subarray(from, from + length))]);
        block += Math.max(1, consumed);
    }
    table.totalRows = table.truncated ? null : table.rows.length;
    table.meta = [['version', isFour ? 'dBase IV' : 'dBase III'], ['blockSize', '512'], ['nextBlock', String(nextFree)]];
    return table;
}

/** The blocks of a memo file; `filename` says which family (`.fpt` or `.dbt`). */
export function parseMemoFile(bytes: Uint8Array, filename: string): DataTable {
    return /\.fpt$/i.test(filename) ? parseFpt(bytes) : parseDbt(bytes);
}

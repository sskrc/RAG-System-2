// dBase / FoxPro / Visual FoxPro table (.dbf), with its memo file (.fpt / .dbt)
// when there is one next to it. The text encoding comes from the language driver
// id in the header (byte 29); a code page the browser cannot decode (437, 850)
// is read as windows-1252, which only differs on the box-drawing/accent range.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, dateFromMs, decodeText, emptyTable, viewOf } from './model';

const CODE_PAGES: Record<number, string> = {
    0x01: 'windows-1252', 0x02: 'windows-1252', 0x03: 'windows-1252', 0x04: 'macintosh',
    0x08: 'windows-1252', 0x09: 'windows-1252', 0x0a: 'windows-1252', 0x0b: 'windows-1252',
    0x0d: 'windows-1252', 0x0e: 'windows-1252', 0x0f: 'windows-1252', 0x10: 'windows-1252', 0x11: 'windows-1252',
    0x13: 'shift_jis', 0x14: 'windows-1252', 0x15: 'windows-1252', 0x16: 'windows-1252',
    0x1a: 'windows-1252', 0x1b: 'windows-1252', 0x1f: 'windows-1250', 0x22: 'windows-1250', 0x23: 'windows-1252',
    0x24: 'windows-1252', 0x25: 'windows-1252', 0x26: 'ibm866', 0x37: 'windows-1252', 0x40: 'windows-1250',
    0x4d: 'gbk', 0x4e: 'euc-kr', 0x4f: 'big5', 0x50: 'windows-874', 0x57: 'windows-1252', 0x58: 'windows-1252', 0x59: 'windows-1252',
    0x64: 'windows-1250', 0x65: 'ibm866', 0x66: 'windows-1250', 0x67: 'windows-1252', 0x68: 'windows-1252',
    0x6a: 'windows-1253', 0x6b: 'windows-1254', 0x6c: 'windows-1252', 0x6d: 'windows-1252',
    0x78: 'big5', 0x79: 'euc-kr', 0x7a: 'gbk', 0x7b: 'shift_jis', 0x7c: 'windows-874',
    0x7d: 'windows-1255', 0x7e: 'windows-1256',
    0x96: 'macintosh', 0x97: 'macintosh', 0x98: 'macintosh',
    0xc8: 'windows-1250', 0xc9: 'windows-1251', 0xca: 'windows-1254', 0xcb: 'windows-1253',
    0xcc: 'windows-1257',
};

interface Field { name: string; type: string; length: number; decimals: number; offset: number }

const VERSIONS: Record<number, string> = {
    0x02: 'FoxBase', 0x03: 'dBase III', 0x04: 'dBase IV', 0x05: 'dBase 5', 0x30: 'Visual FoxPro', 0x31: 'Visual FoxPro (autoincrement)',
    0x32: 'Visual FoxPro (varchar)', 0x83: 'dBase III + memo', 0x8b: 'dBase IV + memo', 0x8e: 'dBase IV + SQL', 0xf5: 'FoxPro 2 + memo', 0xfb: 'FoxBase',
};

/** Memo text for block number `block`, or null. FoxPro `.fpt` has big-endian block headers; dBase III `.dbt` ends the text with 0x1a; dBase IV `.dbt` carries a length. */
function readMemo(memo: Uint8Array, block: number, encoding: string, kind: 'fpt' | 'dbt3' | 'dbt4'): string | null {
    if (!memo || block <= 0) return null;
    const v = viewOf(memo);
    if (kind === 'fpt') {
        if (memo.length < 8) return null;
        const blockSize = v.getUint16(6, false);
        const at = block * blockSize;
        if (blockSize === 0 || at + 8 > memo.length) return null;
        const type = v.getUint32(at, false);
        const len = v.getUint32(at + 4, false);
        if (type === 0 || at + 8 + len > memo.length) return null; // 0 = picture/binary is not shown
        return decodeText(memo.subarray(at + 8, at + 8 + len), encoding).replace(/\0+$/, '');
    }
    const at = block * 512;
    if (at >= memo.length) return null;
    if (kind === 'dbt4') {
        const len = v.getUint32(at + 4, true);
        if (at + 8 + len > memo.length) return null;
        return decodeText(memo.subarray(at + 8, at + 8 + len), encoding);
    }
    let end = at;
    while (end < memo.length && memo[end] !== 0x1a) end++;
    return decodeText(memo.subarray(at, end), encoding);
}

/** A Julian day number (dBase `T`, VFP DateTime) as a Date. */
const julianToDate = (jd: number, ms: number): Date | null =>
    dateFromMs((jd - 2440588) * 86400000 + ms);

export function parseDbf(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (bytes.length < 33) throw new DataFormatError('notDbf');
    const v = viewOf(bytes);
    const version = bytes[0];
    if (VERSIONS[version] === undefined && (version & 0x07) !== 3) throw new DataFormatError('notDbf');
    const nrec = v.getUint32(4, true);
    const headerLen = v.getUint16(8, true);
    const recLen = v.getUint16(10, true);
    const ldid = bytes[29];
    const encoding = CODE_PAGES[ldid] ?? 'windows-1252';
    if (headerLen < 33 || headerLen > bytes.length || recLen < 1) throw new DataFormatError('notDbf');

    const fields: Field[] = [];
    let offset = 1; // the deletion flag
    for (let p = 32; p + 32 <= headerLen && bytes[p] !== 0x0d; p += 32) {
        let end = p;
        while (end < p + 11 && bytes[end] !== 0) end++;
        const type = String.fromCharCode(bytes[p + 11]);
        const length = bytes[p + 16];
        const decimals = bytes[p + 17];
        fields.push({ name: decodeText(bytes.subarray(p, end), encoding), type, length, decimals, offset });
        offset += length;
        if (fields.length > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
    }
    if (fields.length === 0) throw new DataFormatError('notDbf');

    const isFox = version === 0x30 || version === 0x31 || version === 0x32 || version === 0xf5 || version === 0xfb || version === 0x02;
    const memoKind: 'fpt' | 'dbt3' | 'dbt4' = isFox ? 'fpt' : (version === 0x8b || version === 0x8e || version === 0x04) ? 'dbt4' : 'dbt3';
    const memo = opts.memo ?? null;
    const hasMemoField = fields.some(f => 'MGPB'.includes(f.type));

    const table = emptyTable('dbf');
    table.columns = fields.map((f): DataColumn => ({
        name: f.name,
        type: f.type === 'C' || f.type === 'N' || f.type === 'F' ? `${f.type}(${f.length}${f.decimals ? `,${f.decimals}` : ''})` : f.type,
        kind: f.type === 'T' || f.type === '@' ? 'datetime' : f.type === 'D' ? 'date' : undefined,
    }));

    const cell = (rec: Uint8Array, rv: DataView, f: Field): DataCell => {
        const raw = rec.subarray(f.offset, f.offset + f.length);
        const text = () => decodeText(raw, encoding);
        switch (f.type) {
            case 'C': return text().replace(/[\0 ]+$/, '');
            case 'V': return text().replace(/[\0 ]+$/, '');
            case 'N': case 'F': {
                const s = text().trim();
                if (!s || /^\*+$/.test(s)) return null;
                const n = Number(s);
                return Number.isNaN(n) ? s : n;
            }
            case 'D': {
                const s = text().trim();
                if (!/^\d{8}$/.test(s)) return null;
                return dateFromMs(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
            }
            case 'L': {
                const c = text().trim().toUpperCase();
                return 'YT'.includes(c) && c ? true : 'NF'.includes(c) && c ? false : null;
            }
            case 'I': case '+': return f.length >= 4 ? rv.getInt32(f.offset, true) : null;
            case 'O': return f.length === 8 ? rv.getFloat64(f.offset, true) : null;
            case 'B': return f.length === 8 && isFox ? rv.getFloat64(f.offset, true) : memoCell(rec, f);
            case 'Y': return f.length === 8 ? Number(rv.getBigInt64(f.offset, true)) / 10000 : null;
            case 'T': case '@': {
                if (f.length < 8) return null;
                const jd = rv.getInt32(f.offset, true);
                const ms = rv.getInt32(f.offset + 4, true);
                return jd === 0 ? null : julianToDate(jd, ms);
            }
            case 'M': case 'G': case 'P': return memoCell(rec, f);
            default: return text().trim();
        }
    };
    const memoCell = (rec: Uint8Array, f: Field): DataCell => {
        if (!memo) return null;
        let block: number;
        if (f.length === 4) {
            block = viewOf(rec).getUint32(f.offset, true);
        } else {
            block = Number(decodeText(rec.subarray(f.offset, f.offset + f.length), encoding).trim());
        }
        if (!Number.isFinite(block)) return null;
        return readMemo(memo, block, encoding, memoKind);
    };

    const limit = Math.min(nrec, Math.floor((bytes.length - headerLen) / recLen));
    for (let i = 0; i < limit && table.rows.length < opts.maxRows; i++) {
        const base = headerLen + i * recLen;
        if (bytes[base] === 0x2a) continue; // deleted
        const rec = bytes.subarray(base, base + recLen);
        const rv = viewOf(rec);
        const row: DataCell[] = [];
        for (const f of fields) {
            try { row.push(cell(rec, rv, f)); } catch { row.push(null); }
        }
        table.rows.push(row);
    }
    if (limit < nrec) table.warnings.push('rowsDamaged');
    table.totalRows = nrec;
    table.truncated = table.rows.length < nrec;
    if (hasMemoField && !memo) table.warnings.push('memoMissing');
    table.meta.push(['version', VERSIONS[version] ?? `0x${version.toString(16)}`]);
    table.meta.push(['encoding', encoding]);
    return table;
}

/** The memo file name that goes with a dBase file name, tried in this order. */
export const memoNameCandidates = (filename: string): string[] => {
    const dot = filename.lastIndexOf('.');
    const stem = dot > 0 ? filename.slice(0, dot) : filename;
    const out: string[] = [];
    for (const ext of ['fpt', 'dbt']) out.push(`${stem}.${ext}`, `${stem}.${ext.toUpperCase()}`);
    return out;
};

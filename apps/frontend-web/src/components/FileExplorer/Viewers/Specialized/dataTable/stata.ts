// Stata data file (.dta), formats 113 to 119: the old fixed layout (113-115) and
// the tagged layout (117-119, found through its section map). Variable labels,
// value labels, strL strings and %t date formats are kept.

import { type DataCell, type DataColumn, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, dateFromMs, decodeCString, decodeText, emptyTable, viewOf } from './model';

interface Var { name: string; type: number; label: string; format: string; labelSet: string }

type LabelSets = Map<string, Map<number | string, string>>;

const MS_1960 = Date.UTC(1960, 0, 1);

/** `%td`, `%tc`, `%tm` ... : the kind of date a Stata display format is, or null. */
function dateOf(format: string, value: number): Date | string | null {
    const f = /^%-?t([a-zA-Z])/.exec(format);
    if (!f) return null;
    switch (f[1]) {
        case 'd': return dateFromMs(MS_1960 + value * 86400000);
        case 'c': case 'C': return dateFromMs(MS_1960 + value);
        case 'w': { const y = 1960 + Math.floor(value / 52); return `${y}w${(value % 52) + 1}`; }
        case 'm': { const y = 1960 + Math.floor(value / 12); return `${y}m${(value % 12) + 1}`; }
        case 'q': { const y = 1960 + Math.floor(value / 4); return `${y}q${(value % 4) + 1}`; }
        case 'h': { const y = 1960 + Math.floor(value / 2); return `${y}h${(value % 2) + 1}`; }
        case 'y': return String(value);
        default: return null;
    }
}

export function parseDta(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (bytes.length < 20) throw new DataFormatError('notDta');
    const tagged = bytes[0] === 0x3c; // "<stata_dta>"
    return tagged ? parseTagged(bytes, opts) : parseOld(bytes, opts);
}

function findTag(bytes: Uint8Array, tag: string, from: number, to: number): number {
    const needle = Array.from(tag, c => c.charCodeAt(0));
    const end = Math.min(to, bytes.length) - needle.length;
    for (let i = Math.max(0, from); i <= end; i++) {
        let hit = true;
        for (let k = 0; k < needle.length; k++) if (bytes[i + k] !== needle[k]) { hit = false; break; }
        if (hit) return i;
    }
    throw new DataFormatError('notDta', tag);
}

function missingNumber(type: number, n: number): boolean {
    switch (type) {
        case T_BYTE: return n > 100;
        case T_INT: return n > 32740;
        case T_LONG: return n > 2147483620;
        case T_FLOAT: return n > 1.7014117331926443e38;
        case T_DOUBLE: return n > 8.98846567431157e307;
        default: return false;
    }
}

function columnsOf(vars: Var[], labelSets: LabelSets): DataColumn[] {
    return vars.map((x): DataColumn => {
        const f = /^%-?t([a-zA-Z])/.exec(x.format);
        return {
            name: x.name, type: `${typeName(x.type)} ${x.format}`.trim(),
            kind: f ? (f[1] === 'c' || f[1] === 'C' ? 'datetime' : f[1] === 'd' ? 'date' : undefined) : undefined,
            label: x.label || undefined,
            valueLabels: x.labelSet ? labelSets.get(x.labelSet) : undefined,
        };
    });
}

// Inside the parser a type is `n` (1..2045) for str#, or one of these. The files number them
// differently: 251..255 (byte, int, long, float, double) up to format 115, 65530..65526 and
// 32768 (strL) from 117, and there 251..255 are plain string lengths.
const T_BYTE = -1;
const T_INT = -2;
const T_LONG = -3;
const T_FLOAT = -4;
const T_DOUBLE = -5;
const T_STRL = -6;

const typeFromOld = (t: number): number => (t >= 251 ? -(t - 250) : t);
const typeFromNew = (t: number): number => (t === 32768 ? T_STRL : t >= 65526 ? -(65531 - t) : t);

const typeName = (t: number): string => {
    if (t >= 1) return `str${t}`;
    switch (t) {
        case T_BYTE: return 'byte';
        case T_INT: return 'int';
        case T_LONG: return 'long';
        case T_FLOAT: return 'float';
        case T_DOUBLE: return 'double';
        default: return 'strL';
    }
};

const widthOf = (t: number): number => {
    if (t >= 1) return t;
    switch (t) {
        case T_BYTE: return 1;
        case T_INT: return 2;
        case T_LONG: case T_FLOAT: return 4;
        case T_DOUBLE: case T_STRL: return 8;
        default: throw new DataFormatError('badType', String(t));
    }
};

function readLabelTable(bytes: Uint8Array, v: DataView, at: number, le: boolean, encoding: string): Map<number | string, string> {
    const n = v.getInt32(at, le);
    const txtLen = v.getInt32(at + 4, le);
    const out = new Map<number | string, string>();
    if (n < 0 || txtLen < 0 || at + 8 + n * 8 + txtLen > bytes.length) return out;
    const offs = at + 8;
    const vals = offs + n * 4;
    const txt = vals + n * 4;
    for (let i = 0; i < n; i++) {
        const o = v.getInt32(offs + i * 4, le);
        const key = v.getInt32(vals + i * 4, le);
        if (o < 0 || o >= txtLen) continue;
        out.set(key, decodeCString(bytes.subarray(txt + o, txt + txtLen), encoding));
    }
    return out;
}

function parseOld(bytes: Uint8Array, opts: ParseOptions): DataTable {
    const release = bytes[0];
    if (release < 105 || release > 115) throw new DataFormatError('notDta');
    const le = bytes[1] === 2;
    const v = viewOf(bytes);
    const nvar = v.getInt16(4, le);
    const nobs = v.getInt32(6, le);
    if (nvar <= 0 || nvar > MAX_COLUMNS || nobs < 0) throw new DataFormatError('notDta');
    const encoding = 'windows-1252';
    const label = decodeCString(bytes.subarray(10, 10 + 81), encoding);
    const stamp = decodeCString(bytes.subarray(91, 91 + 18), encoding);
    let p = 109;
    const types = Array.from(bytes.subarray(p, p + nvar), typeFromOld);
    p += nvar;
    const field = (width: number) => {
        const out: string[] = [];
        for (let i = 0; i < nvar; i++) out.push(decodeCString(bytes.subarray(p + i * width, p + (i + 1) * width), encoding));
        p += nvar * width;
        return out;
    };
    const names = field(33);
    p += (nvar + 1) * 2; // sort list
    const formats = field(release >= 114 ? 49 : 12);
    const labelNames = field(33);
    const varLabels = field(81);
    // Expansion fields.
    while (p + 5 <= bytes.length) {
        const dtype = bytes[p];
        const len = v.getInt32(p + 1, le);
        p += 5;
        if (dtype === 0 && len === 0) break;
        p += Math.max(0, len);
    }
    const vars: Var[] = names.map((name, i) => ({ name, type: types[i], label: varLabels[i], format: formats[i], labelSet: labelNames[i] }));
    const widths = types.map(widthOf);
    const rowLen = widths.reduce((a, b) => a + b, 0);
    const dataStart = p;
    const table = emptyTable('dta');
    const limit = Math.min(nobs, rowLen > 0 ? Math.floor((bytes.length - dataStart) / rowLen) : nobs);
    const rowsToRead = Math.min(limit, opts.maxRows);
    // Value labels come after the data.
    const labelSets: LabelSets = new Map();
    let q = dataStart + nobs * rowLen;
    while (q + 40 <= bytes.length) {
        const len = v.getInt32(q, le);
        const lname = decodeCString(bytes.subarray(q + 4, q + 37), encoding);
        if (len < 0 || q + 40 + len > bytes.length) break;
        labelSets.set(lname, readLabelTable(bytes, v, q + 40, le, encoding));
        q += 40 + len;
    }
    table.columns = columnsOf(vars, labelSets);
    for (let r = 0; r < rowsToRead; r++) {
        let o = dataStart + r * rowLen;
        const row: DataCell[] = [];
        for (let i = 0; i < nvar; i++) {
            row.push(readValue(bytes, v, o, types[i], widths[i], le, vars[i].format, encoding, null));
            o += widths[i];
        }
        table.rows.push(row);
    }
    table.totalRows = nobs;
    table.truncated = nobs > table.rows.length;
    if (limit < nobs) table.warnings.push('rowsDamaged');
    table.meta.push(['version', `Stata dta ${release}`]);
    if (label) table.meta.push(['fileLabel', label]);
    if (stamp) table.meta.push(['created', stamp]);
    return table;
}

function readValue(bytes: Uint8Array, v: DataView, o: number, type: number, width: number, le: boolean, format: string, encoding: string, strl: ((ref: Uint8Array) => string) | null): DataCell {
    if (type === T_STRL) return strl ? strl(bytes.subarray(o, o + width)) : null;
    if (type >= 1) return decodeCString(bytes.subarray(o, o + width), encoding);
    let n: number;
    switch (type) {
        case T_BYTE: n = v.getInt8(o); break;
        case T_INT: n = v.getInt16(o, le); break;
        case T_LONG: n = v.getInt32(o, le); break;
        case T_FLOAT: n = v.getFloat32(o, le); break;
        default: n = v.getFloat64(o, le);
    }
    if (Number.isNaN(n) || missingNumber(type, n)) return null;
    return dateOf(format, n) ?? n;
}

function parseTagged(bytes: Uint8Array, opts: ParseOptions): DataTable {
    const head = decodeText(bytes.subarray(0, Math.min(bytes.length, 400)), 'windows-1252');
    if (!head.startsWith('<stata_dta><header><release>')) throw new DataFormatError('notDta');
    const release = parseInt(/<release>(\d+)<\/release>/.exec(head)?.[1] ?? '0', 10);
    if (release < 117 || release > 119) throw new DataFormatError('badRelease', String(release));
    const le = /<byteorder>LSF<\/byteorder>/.test(head);
    const v = viewOf(bytes);
    const tagEnd = (tag: string, from: number): number => {
        const s = `<${tag}>`;
        const probe = decodeText(bytes.subarray(from, Math.min(bytes.length, from + 64)), 'windows-1252');
        const i = probe.indexOf(s);
        if (i < 0) throw new DataFormatError('notDta', tag);
        return from + i + s.length;
    };
    if (!head.includes('<K>')) throw new DataFormatError('notDta');
    let p = head.indexOf('<K>') + 3;
    const nvar = release === 119 ? v.getUint32(p, le) : v.getUint16(p, le);
    p += release === 119 ? 4 : 2;
    p = tagEnd('N', p);
    const nobs = release >= 118 ? Number(v.getBigUint64(p, le)) : v.getUint32(p, le);
    p += release >= 118 ? 8 : 4;
    p = tagEnd('label', p);
    const labelLen = release >= 118 ? v.getUint16(p, le) : bytes[p];
    p += release >= 118 ? 2 : 1;
    const encoding = release >= 118 ? 'utf-8' : 'windows-1252';
    const label = decodeCString(bytes.subarray(p, p + labelLen), encoding);
    p += labelLen;
    p = tagEnd('timestamp', p);
    const stampLen = bytes[p];
    const stamp = decodeCString(bytes.subarray(p + 1, p + 1 + stampLen), encoding);
    p += 1 + stampLen;
    p = tagEnd('map', p);
    if (nvar <= 0 || nvar > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');
    const map: number[] = [];
    for (let i = 0; i < 14; i++) map.push(Number(v.getBigUint64(p + i * 8, le)));
    const [, , tTypes, tNames, , tFormats, tLabelNames, tVarLabelsRaw, tChars, tData, tStrls, tValueLabels] = map;
    // Some writers leave the variable_labels entry of the map zero: the section follows value_label_names then.
    const tVarLabels = tVarLabelsRaw > tLabelNames ? tVarLabelsRaw : findTag(bytes, '<variable_labels>', tLabelNames, tChars);
    for (const off of [tTypes, tNames, tFormats, tLabelNames, tVarLabels, tData, tStrls, tValueLabels]) {
        if (off < 0 || off > bytes.length) throw new DataFormatError('truncated');
    }
    const nameW = release === 117 ? 33 : 129;
    const fmtW = release === 117 ? 49 : 57;
    const lblW = release === 117 ? 81 : 321;
    const open = (off: number, tag: string) => off + tag.length + 2;
    const types: number[] = [];
    for (let i = 0; i < nvar; i++) types.push(typeFromNew(v.getUint16(open(tTypes, 'variable_types') + i * 2, le)));
    const strings = (off: number, tag: string, w: number): string[] => {
        const out: string[] = [];
        const base = open(off, tag);
        for (let i = 0; i < nvar; i++) out.push(decodeCString(bytes.subarray(base + i * w, base + (i + 1) * w), encoding));
        return out;
    };
    const names = strings(tNames, 'varnames', nameW);
    const formats = strings(tFormats, 'formats', fmtW);
    const labelNames = strings(tLabelNames, 'value_label_names', nameW);
    const varLabels = strings(tVarLabels, 'variable_labels', lblW);
    const widths = types.map(widthOf);
    const rowLen = widths.reduce((a, b) => a + b, 0);
    const dataStart = open(tData, 'data');
    const vars: Var[] = names.map((name, i) => ({ name, type: types[i], label: varLabels[i], format: formats[i], labelSet: labelNames[i] }));

    // strL: GSO blocks keyed by (variable, observation).
    const gso = new Map<string, string>();
    if (types.includes(T_STRL)) {
        let q = open(tStrls, 'strls');
        const end = tValueLabels;
        while (q + 12 < end && bytes[q] === 0x47 && bytes[q + 1] === 0x53 && bytes[q + 2] === 0x4f) {
            const vv = v.getUint32(q + 3, le);
            const oo = release === 117 ? v.getUint32(q + 7, le) : Number(v.getBigUint64(q + 7, le));
            const at = q + 7 + (release === 117 ? 4 : 8);
            const t = bytes[at];
            const len = v.getUint32(at + 1, le);
            if (at + 5 + len > bytes.length) break;
            const body = bytes.subarray(at + 5, at + 5 + len);
            gso.set(`${vv}:${oo}`, t === 130 ? decodeCString(body, encoding) : `<${len} bytes>`);
            q = at + 5 + len;
        }
    }
    const strl = (ref: Uint8Array): string => {
        const dv = viewOf(ref);
        let vv: number;
        let oo: number;
        if (release === 117) { vv = dv.getUint32(0, le); oo = dv.getUint32(4, le); }
        else if (release === 118) { vv = dv.getUint16(0, le); oo = Number(dv.getBigUint64(0, le) >> 16n); }
        else { vv = dv.getUint32(0, le) & 0xffffff; oo = Number(dv.getBigUint64(0, le) >> 24n); }
        if (vv === 0 && oo === 0) return '';
        return gso.get(`${vv}:${oo}`) ?? '';
    };

    // Value labels.
    const labelSets: LabelSets = new Map();
    {
        let q = open(tValueLabels, 'value_labels');
        const dec = (b: Uint8Array) => decodeCString(b, encoding);
        while (q + 4 + 3 < bytes.length && bytes[q] === 0x3c && bytes[q + 1] === 0x6c && bytes[q + 2] === 0x62) {
            const at = q + 5; // "<lbl>"
            const len = v.getInt32(at, le);
            const lname = dec(bytes.subarray(at + 4, at + 4 + nameW));
            const tbl = at + 4 + nameW + 3;
            if (len < 0 || tbl + len > bytes.length) break;
            labelSets.set(lname, readLabelTable(bytes, v, tbl, le, encoding));
            q = tbl + len + 6; // "</lbl>"
        }
    }

    const table = emptyTable('dta');
    table.columns = columnsOf(vars, labelSets);
    const limit = rowLen > 0 ? Math.min(nobs, Math.floor((bytes.length - dataStart) / rowLen)) : nobs;
    const rowsToRead = Math.min(limit, opts.maxRows);
    for (let r = 0; r < rowsToRead; r++) {
        let o = dataStart + r * rowLen;
        const row: DataCell[] = [];
        for (let i = 0; i < nvar; i++) {
            row.push(readValue(bytes, v, o, types[i], widths[i], le, formats[i], encoding, strl));
            o += widths[i];
        }
        table.rows.push(row);
    }
    table.totalRows = nobs;
    table.truncated = nobs > table.rows.length;
    if (limit < nobs) table.warnings.push('rowsDamaged');
    table.meta.push(['version', `Stata dta ${release}`]);
    if (label) table.meta.push(['fileLabel', label]);
    if (stamp) table.meta.push(['created', stamp]);
    return table;
}

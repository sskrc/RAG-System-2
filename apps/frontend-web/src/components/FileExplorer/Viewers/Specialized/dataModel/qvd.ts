/**
 * QlikView / Qlik Sense data files (`.qvd`): an XML table header, a symbol
 * table (the distinct values of every field) and a bit-packed row table whose
 * cells are indexes into the symbols. Fields are decoded on demand, so a
 * table of millions of rows costs only what is on the screen.
 */

export interface QvdField {
    name: string;
    bitOffset: number;
    bitWidth: number;
    bias: number;
    /** `DATE`, `TIMESTAMP`, `INTEGER`, `ASCII` ... as the file's number format says. */
    format: string;
    tags: string[];
    symbols: (string | number)[];
}

export interface QvdTable {
    tableName: string;
    creator: string;
    created: string;
    buildNo: string;
    records: number;
    recordSize: number;
    fields: QvdField[];
    cell: (row: number, field: number) => string;
}

const MAX_SYMBOLS = 4_000_000;
const CLOSE = '</QvdTableHeader>';

/** The head of a QVD file: the XML header begins right at byte 0. */
function looksLikeQvd(head: Uint8Array): boolean {
    const text = new TextDecoder('latin1').decode(head.subarray(0, Math.min(head.length, 600)));
    return /^(?:\uFEFF|ï»¿)?<\?xml[^>]*\?>\s*<QvdTableHeader>/.test(text);
}

const tag = (xml: string, name: string): string => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
    return m ? m[1].trim().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') : '';
};

const num = (s: string): number => {
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
};

const pad2 = (n: number) => String(n).padStart(2, '0');

function qlikDate(days: number, withTime: boolean): string {
    const ms = Math.round((days - 25569) * 86400000);
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return String(days);
    const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    return withTime ? `${date} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}` : date;
}

export function readQvd(bytes: Uint8Array): QvdTable {
    const latin1 = new TextDecoder('latin1');
    const probe = latin1.decode(bytes.subarray(0, Math.min(bytes.length, 4 * 1024 * 1024)));
    const end = probe.indexOf(CLOSE);
    if (end < 0 || !looksLikeQvd(bytes)) throw new Error('format');
    // The header is UTF-8 XML; the symbol table starts after the closing tag, "\r\n" and a NUL.
    const headerBytes = bytes.subarray(0, end + CLOSE.length);
    const xml = new TextDecoder('utf-8').decode(headerBytes);
    let start = end + CLOSE.length;
    while (start < bytes.length && (bytes[start] === 0x0d || bytes[start] === 0x0a)) start++;
    if (bytes[start] === 0) start++;

    const fieldsXml = tag(xml, 'Fields');
    const blocks = fieldsXml.split('<QvdFieldHeader>').slice(1);
    const fields: QvdField[] = [];
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const utf8 = new TextDecoder('utf-8');
    for (const b of blocks) {
        const nf = tag(b, 'NumberFormat');
        const f: QvdField = {
            name: tag(b, 'FieldName'),
            bitOffset: num(tag(b, 'BitOffset')),
            bitWidth: num(tag(b, 'BitWidth')),
            bias: num(tag(b, 'Bias')),
            format: tag(nf, 'Type'),
            tags: Array.from(tag(b, 'Tags').matchAll(/<String>([^<]*)<\/String>/g), m => m[1]),
            symbols: [],
        };
        const count = Math.min(num(tag(b, 'NoOfSymbols')), MAX_SYMBOLS);
        const offset = start + num(tag(b, 'Offset'));
        const limit = Math.min(bytes.length, offset + num(tag(b, 'Length')));
        let p = offset;
        const text = (): string => {
            let q = p;
            while (q < limit && bytes[q] !== 0) q++;
            const s = utf8.decode(bytes.subarray(p, q));
            p = q + 1;
            return s;
        };
        const date = f.format === 'DATE' || f.format === 'TIMESTAMP';
        while (f.symbols.length < count && p < limit) {
            const type = bytes[p++];
            if (type === 1 && p + 4 <= limit) { const n = dv.getInt32(p, true); p += 4; f.symbols.push(date ? qlikDate(n, false) : n); }
            else if (type === 2 && p + 8 <= limit) { const n = dv.getFloat64(p, true); p += 8; f.symbols.push(date ? qlikDate(n, f.format === 'TIMESTAMP') : Number(n.toPrecision(12))); }
            else if (type === 4) f.symbols.push(text());
            else if (type === 5 && p + 4 <= limit) { p += 4; f.symbols.push(text()); }
            else if (type === 6 && p + 8 <= limit) { p += 8; f.symbols.push(text()); }
            else break;
        }
        fields.push(f);
    }
    if (fields.length === 0) throw new Error('empty');

    const outer = xml.replace(fieldsXml, '');
    const records = num(tag(outer, 'NoOfRecords'));
    const recordSize = num(tag(outer, 'RecordByteSize'));
    const tableStart = start + num(tag(outer, 'Offset'));
    const available = recordSize > 0 ? Math.floor((bytes.length - tableStart) / recordSize) : 0;
    const rows = Math.max(0, Math.min(records, available));

    const cell = (row: number, fi: number): string => {
        const f = fields[fi];
        const at = tableStart + row * recordSize;
        let idx = f.bias;
        if (f.bitWidth > 0) {
            if (f.bitWidth > 32) return '?';
            const first = at + (f.bitOffset >> 3);
            const shift = f.bitOffset & 7;
            const nb = Math.ceil((shift + f.bitWidth) / 8);
            let value = 0;
            for (let k = nb - 1; k >= 0; k--) value = value * 256 + (bytes[first + k] ?? 0);
            idx = Math.floor(value / 2 ** shift) % 2 ** f.bitWidth + f.bias;
        }
        if (idx < 0) return '';
        const s = f.symbols[idx];
        return s === undefined ? '' : String(s);
    };

    return {
        tableName: tag(xml, 'TableName'),
        creator: tag(xml, 'CreatorDoc'),
        created: tag(xml, 'CreateUtcTime'),
        buildNo: tag(xml, 'QvBuildNo'),
        records: rows,
        recordSize,
        fields,
        cell,
    };
}

/**
 * VOTable (IVOA): RESOURCE / TABLE with FIELD descriptions and the rows in
 * TABLEDATA (XML) or BINARY / BINARY2 (base64 or inline streams). Each TABLE
 * is a view: its rows, then its fields and parameters.
 */
import { makeTable, SCI_LIMITS, SciError, sig, type SciDoc, type SciTable, type SciView } from './model';
import { descendantsNamed, childrenNamed, parseXml } from '../chemDraw/xmlDoc';

interface Field { name: string; datatype: string; arraysize: string; unit: string; ucd: string; description: string }

const attr = (e: Element, name: string) => e.getAttribute(name) ?? '';

const fieldOf = (f: Element): Field => ({
    name: attr(f, 'name') || attr(f, 'ID'), datatype: attr(f, 'datatype'), arraysize: attr(f, 'arraysize'),
    unit: attr(f, 'unit'), ucd: attr(f, 'ucd'),
    description: (childrenNamed(f, 'DESCRIPTION')[0]?.textContent ?? '').trim().replace(/\s+/g, ' '),
});

// ───────────── BINARY / BINARY2 ─────────────

const SIZES: Record<string, number> = Object.assign(Object.create(null) as Record<string, number>, {
    boolean: 1, unsignedByte: 1, short: 2, int: 4, long: 8, char: 1, unicodeChar: 2, float: 4, double: 8,
    floatComplex: 8, doubleComplex: 16,
});

function decodeBase64(s: string): Uint8Array {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function readBinary(bytes: Uint8Array, fields: Field[], binary2: boolean, maxRows: number): { rows: string[][]; total: number } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const rows: string[][] = [];
    let pos = 0;
    const maskLen = binary2 ? Math.ceil(fields.length / 8) : 0;
    let total = 0;
    try {
        while (pos + maskLen < bytes.length) {
            const mask = binary2 ? bytes.subarray(pos, pos + maskLen) : null;
            pos += maskLen;
            const row: string[] = [];
            for (let i = 0; i < fields.length; i++) {
                const f = fields[i];
                const size = SIZES[f.datatype];
                if (size === undefined) throw new SciError(`datatype ${f.datatype}`);
                let count = 1;
                const as = f.arraysize.trim();
                if (as !== '' && as !== '1') {
                    if (as.endsWith('*')) {
                        count = view.getUint32(pos); pos += 4;
                        if (count * size > bytes.length - pos) throw new SciError('array length');
                    } else count = as.split('x').reduce((n, d) => n * (Number.parseInt(d, 10) || 1), 1);
                }
                const isNull = mask !== null && ((mask[i >> 3] >> (7 - (i & 7))) & 1) === 1;
                const vals: string[] = [];
                if (f.datatype === 'char') {
                    // Characters are UTF-8 bytes, as astropy and Topcat write them.
                    if (pos + count > bytes.length) throw new SciError('truncated');
                    vals.push(new TextDecoder('utf-8').decode(bytes.subarray(pos, pos + count)));
                    pos += count;
                    count = 0;
                }
                for (let k = 0; k < count; k++, pos += size) {
                    if (pos + size > bytes.length) throw new SciError('truncated');
                    switch (f.datatype) {
                        case 'boolean': vals.push(/[TtYy1]/.test(String.fromCharCode(bytes[pos])) ? 'true' : /[FfNn0]/.test(String.fromCharCode(bytes[pos])) ? 'false' : ''); break;
                        case 'unsignedByte': vals.push(String(bytes[pos])); break;
                        case 'short': vals.push(String(view.getInt16(pos))); break;
                        case 'int': vals.push(String(view.getInt32(pos))); break;
                        case 'long': vals.push(String(view.getBigInt64(pos))); break;
                        case 'unicodeChar': vals.push(String.fromCharCode(view.getUint16(pos))); break;
                        case 'float': vals.push(sig(view.getFloat32(pos), 7)); break;
                        case 'double': vals.push(sig(view.getFloat64(pos), 12)); break;
                        case 'floatComplex': vals.push(`${sig(view.getFloat32(pos), 7)}${view.getFloat32(pos + 4) < 0 ? '' : '+'}${sig(view.getFloat32(pos + 4), 7)}i`); break;
                        default: vals.push(`${sig(view.getFloat64(pos), 12)}${view.getFloat64(pos + 8) < 0 ? '' : '+'}${sig(view.getFloat64(pos + 8), 12)}i`);
                    }
                }
                const isText = f.datatype === 'char' || f.datatype === 'unicodeChar';
                row.push(isNull ? '' : isText ? vals.join('').replace(/\0+$/, '') : vals.length > 6 ? `${vals.slice(0, 6).join(' ')} …(${vals.length})` : vals.join(' '));
            }
            total++;
            if (rows.length < maxRows) rows.push(row);
            if (fields.length === 0) break;
        }
    } catch (e) {
        if (rows.length === 0) throw e;
    }
    return { rows, total };
}

// ───────────── tables ─────────────

function tableView(t: Element, index: number, byId: ReadonlyMap<string, Element>): SciView {
    // `<TABLE ref="id">` reuses the FIELDs and PARAMs of another table.
    const source = byId.get(attr(t, 'ref')) ?? t;
    const fields = childrenNamed(source, 'FIELD').map(fieldOf);
    const params = childrenNamed(source, 'PARAM');
    const data = childrenNamed(t, 'DATA')[0];
    let rows: string[][] = [];
    let total = 0;
    const td = data ? childrenNamed(data, 'TABLEDATA')[0] : undefined;
    const bin = data ? (childrenNamed(data, 'BINARY')[0] ?? childrenNamed(data, 'BINARY2')[0]) : undefined;
    if (td) {
        const trs = childrenNamed(td, 'TR');
        total = trs.length;
        rows = trs.slice(0, SCI_LIMITS.maxRows).map(tr => childrenNamed(tr, 'TD').map(c => (c.textContent ?? '').trim()));
    } else if (bin) {
        const stream = childrenNamed(bin, 'STREAM')[0];
        if (stream && (attr(stream, 'encoding') === 'base64' || attr(stream, 'encoding') === '')) {
            const r = readBinary(decodeBase64(stream.textContent ?? ''), fields, bin.localName === 'BINARY2', SCI_LIMITS.maxRows);
            rows = r.rows; total = r.total;
        }
    }
    const tables: SciTable[] = [];
    const heads = fields.map(f => (f.unit ? `${f.name} (${f.unit})` : f.name));
    const dataTable = makeTable('', heads.length ? heads : rows[0]?.map((_, i) => `#${i + 1}`) ?? [], rows);
    dataTable.total = total;
    tables.push(dataTable);
    if (fields.length) {
        tables.push(makeTable('@fields', ['@name', '@datatype', '@unit', '@ucd', '@description'],
            fields.map(f => [f.name, f.arraysize ? `${f.datatype}[${f.arraysize}]` : f.datatype, f.unit, f.ucd, f.description])));
    }
    if (params.length) {
        tables.push(makeTable('@params', ['@name', '@value', '@unit', '@description'],
            params.map(p => { const f = fieldOf(p); return [f.name, attr(p, 'value'), f.unit, f.description]; })));
    }
    const name = attr(t, 'name') || attr(t, 'ID') || `Table ${index + 1}`;
    return { key: `t${index}`, label: name, literal: true, content: { tables } };
}

export function parseVotable(text: string): SciDoc {
    const doc = parseXml(text);
    const root = doc.documentElement;
    if (root.localName !== 'VOTABLE') throw new SciError('not a VOTable');
    const tables = descendantsNamed(root, 'TABLE');
    if (tables.length === 0) throw new SciError('no TABLE');
    const byId = new Map(tables.filter(t => t.hasAttribute('ID')).map(t => [attr(t, 'ID'), t]));
    const views = tables.map((t, i) => tableView(t, i, byId));
    const meta: SciDoc['meta'] = [];
    if (attr(root, 'version')) meta.push(['version', attr(root, 'version')]);
    const description = (childrenNamed(root, 'DESCRIPTION')[0]?.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (description) meta.push(['description', description.slice(0, 300)]);
    for (const info of childrenNamed(root, 'INFO').slice(0, 6)) {
        if (attr(info, 'name')) meta.push([attr(info, 'name'), attr(info, 'value') || (info.textContent ?? '').trim(), true]);
    }
    return { format: 'votable', title: '', meta, views, truncated: false };
}

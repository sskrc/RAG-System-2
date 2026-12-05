// Files whose shape this viewer does not draw but whose contents it can list: the header of an ANSYS result
// file, the tables of a Nastran OP2, and the entity types of an ACIS model (with its vertices as a point cloud).

export interface Inspection {
    rows: [string, string][];
    /** What the two-column list is (a `preview.cae2d.list.*` key). */
    listKind: 'strings' | 'tables' | 'entities';
    list: [string, string][];
    /** x, y, z of the vertices an ACIS model holds, when it has any. */
    points: number[] | null;
    /** Only the first bytes of a large file were read. */
    partial: boolean;
}

const MAX_POINTS = 400_000;
const MAX_RECORDS = 6_000_000;

const printable = (c: number) => c >= 0x20 && c < 0x7f;

/** True when the head is an ANSYS binary result/database file: a 100-word header record. */
export function looksLikeAnsysBinary(head: Uint8Array): boolean {
    if (head.length < 8) return false;
    const le = head[0] === 0x64 && head[1] === 0 && head[2] === 0 && head[3] === 0 && head[4] === 0 && head[5] === 0 && head[6] === 0 && head[7] === 0x80;
    const be = head[0] === 0 && head[1] === 0 && head[2] === 0 && head[3] === 0x64 && head[4] === 0x80 && head[5] === 0 && head[6] === 0 && head[7] === 0;
    return le || be;
}

/** ANSYS stores its text in 4-byte words with the letters reversed: runs of such words, read back. */
function headerStrings(head: Uint8Array, le: boolean): string[] {
    const out: string[] = [];
    let run = '';
    const flush = () => {
        for (const part of run.split(/\s{2,}/)) {
            const s = part.trim();
            if (s.length >= 3 && /[A-Za-z0-9]/.test(s)) out.push(s);
        }
        run = '';
    };
    for (let i = 8; i + 4 <= Math.min(head.length, 8 + 400); i += 4) {
        const word = [head[i], head[i + 1], head[i + 2], head[i + 3]];
        // A little-endian file stores each 4-letter word back to front.
        const letters = le ? word.reverse() : word;
        if (letters.every(printable)) run += String.fromCharCode(...letters);
        else flush();
    }
    flush();
    return out;
}

export function inspectAnsysRst(head: Uint8Array, size: number | null): Inspection {
    const le = head[0] === 0x64;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const word = (i: number) => (i * 4 + 4 <= head.length ? view.getInt32(i * 4, le) : 0);
    const strings = headerStrings(head, le);
    const rows: [string, string][] = [
        ['byteOrder', le ? 'little' : 'big'],
        ['headerWords', String(word(0))],
        ['fileNumber', String(word(2))],
    ];
    if (size !== null) rows.push(['size', String(size)]);
    return { rows, listKind: 'strings', list: strings.map((s, i) => [String(i + 1), s]), points: null, partial: false };
}

/** Nastran writes each table name as its own 8-letter record. */
const TABLE_NAME = /^[A-Z][A-Z0-9 ]{7}$/;

export function inspectNastranOp2(bytes: Uint8Array, truncated: boolean): Inspection {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12) throw new Error('NOT_OP2');
    const le = view.getInt32(0, true) === 4;
    if (!le && view.getInt32(0, false) !== 4) throw new Error('NOT_OP2');
    const u32 = (at: number) => view.getUint32(at, le);
    const tables = new Map<string, { first: number; count: number }>();
    let id = '';
    let pos = 0;
    let records = 0;
    while (pos + 8 <= bytes.length && records < MAX_RECORDS) {
        const len = u32(pos);
        if (len > bytes.length - pos - 8) break;
        const end = pos + 4 + len;
        if (u32(end) !== len) break;
        records++;
        if (len === 8 || len === 28) {
            let s = '';
            for (let k = 0; k < len; k++) s += String.fromCharCode(bytes[pos + 4 + k]);
            if (len === 8 && TABLE_NAME.test(s)) {
                const known = tables.get(s.trim());
                if (known) known.count++;
                else tables.set(s.trim(), { first: pos, count: 1 });
            } else if (len === 28 && s.startsWith('NASTRAN')) id = s.trim();
        }
        pos = end + 4;
    }
    const rows: [string, string][] = [
        ['byteOrder', le ? 'little' : 'big'],
        ['records', String(records)],
    ];
    if (id) rows.push(['tapeId', id]);
    const list: [string, string][] = [...tables].map(([name, t]) => [name, `${t.count} @ ${t.first}`]);
    return { rows, listKind: 'tables', list, points: null, partial: truncated || pos + 8 <= bytes.length };
}

const decoder = new TextDecoder('latin1');

function countEntries(entries: Map<string, number>): [string, string][] {
    return [...entries].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, String(n)]);
}

function inspectSat(bytes: Uint8Array): Inspection {
    const text = decoder.decode(bytes);
    const lines = text.split(/\r?\n/, 3);
    const first = lines[0].trim().split(/\s+/);
    const rows: [string, string][] = [['version', first[0] ?? '']];
    // `<length> product <length> version <length> date`: each string follows its own length.
    const second = lines[1] ?? '';
    const strings: string[] = [];
    let p = 0;
    while (p < second.length && strings.length < 3) {
        const m = /^\s*(\d+) /.exec(second.slice(p));
        if (!m) break;
        const len = Number(m[1]);
        const start = p + m[0].length;
        strings.push(second.slice(start, start + len));
        p = start + len;
    }
    if (strings[0]) rows.push(['product', strings[0]]);
    if (strings[1]) rows.push(['kernel', strings[1]]);
    if (strings[2]) rows.push(['date', strings[2]]);
    const units = (lines[2] ?? '').trim().split(/\s+/);
    if (units[0]) rows.push(['unitScale', units[0]]);

    const body = text.slice(lines.join('\n').length);
    const entries = new Map<string, number>();
    const points: number[] = [];
    let total = 0;
    for (const chunk of body.split('#')) {
        const rec = chunk.trim();
        if (!rec) continue;
        const m = /^(?:-\d+\s+)?([A-Za-z][A-Za-z0-9_-]*)/.exec(rec);
        if (!m) continue;
        if (m[1].startsWith('End-of-')) break;
        total++;
        entries.set(m[1], (entries.get(m[1]) ?? 0) + 1);
        if (m[1] === 'point' && points.length < MAX_POINTS * 3) {
            const nums = rec.split(/\s+/).slice(-3).map(Number);
            if (nums.length === 3 && nums.every(Number.isFinite)) points.push(...nums);
        }
    }
    rows.push(['entities', String(total)]);
    return { rows, listKind: 'entities', list: countEntries(entries), points: points.length ? points : null, partial: false };
}

function inspectSab(bytes: Uint8Array): Inspection {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sig = decoder.decode(bytes.subarray(0, 64)).indexOf('BinaryFile');
    if (sig < 0) throw new Error('NOT_SAB');
    let o = sig + 'BinaryFile'.length;
    if (bytes[o] >= 0x30 && bytes[o] <= 0x39) o++;
    if (o + 16 > bytes.length) throw new Error('NOT_SAB');
    const version = view.getInt32(o, true);
    o += 16;
    const text = (n: number) => { let s = ''; for (let i = 0; i < n && o + i < bytes.length; i++) s += String.fromCharCode(bytes[o + i]); return s; };
    interface Token { t: number; s?: string; n?: number[] }
    const next = (): Token | null => {
        if (o >= bytes.length) return null;
        const t = bytes[o++];
        switch (t) {
            case 0x04: case 0x0c: case 0x15: { if (o + 4 > bytes.length) return null; o += 4; return { t }; }
            case 0x06: { if (o + 8 > bytes.length) return null; const v = view.getFloat64(o, true); o += 8; return { t, n: [v] }; }
            case 0x07: case 0x0d: case 0x0e: { if (o + 1 > bytes.length) return null; const n = bytes[o++]; const s = text(n); o += n; return { t, s }; }
            case 0x08: { if (o + 2 > bytes.length) return null; const n = view.getUint16(o, true); o += 2; const s = text(n); o += n; return { t, s }; }
            case 0x09: { if (o + 4 > bytes.length) return null; const n = view.getUint32(o, true); o += 4; const s = text(n); o += n; return { t, s }; }
            case 0x12: { if (o + 4 > bytes.length) return null; const n = view.getUint32(o, true); o += 4 + n; return { t }; }
            case 0x13: case 0x14: { if (o + 24 > bytes.length) return null; const v = [view.getFloat64(o, true), view.getFloat64(o + 8, true), view.getFloat64(o + 16, true)]; o += 24; return { t, n: v }; }
            case 0x02: o += 1; return { t };
            case 0x03: o += 2; return { t };
            case 0x05: o += 4; return { t };
            case 0x0a: case 0x0b: case 0x0f: case 0x10: case 0x11: return { t };
            default: return null;
        }
    };
    const headStrings: string[] = [];
    const headNumbers: number[] = [];
    for (;;) {
        const save = o;
        const tok = next();
        if (!tok) throw new Error('NOT_SAB');
        if (tok.t === 0x0d || tok.t === 0x0e) { o = save; break; }
        if (tok.s !== undefined) headStrings.push(tok.s);
        if (tok.t === 0x06 && tok.n) headNumbers.push(tok.n[0]);
        if (headStrings.length + headNumbers.length > 32) throw new Error('NOT_SAB');
    }
    const rows: [string, string][] = [['version', String(version)]];
    if (headStrings[0]) rows.push(['product', headStrings[0]]);
    if (headStrings[1]) rows.push(['kernel', headStrings[1]]);
    if (headStrings[2]) rows.push(['date', headStrings[2]]);
    if (headNumbers[0] !== undefined) rows.push(['unitScale', String(headNumbers[0])]);

    const entries = new Map<string, number>();
    const points: number[] = [];
    let total = 0;
    let ok = true;
    while (total < MAX_RECORDS && ok) {
        const names: string[] = [];
        let tok = next();
        while (tok && tok.t === 0x0e) { names.push(tok.s ?? ''); tok = next(); }
        if (!tok || tok.t !== 0x0d) break;
        names.push(tok.s ?? '');
        const type = names.join('-');
        if (type.startsWith('End-of-')) break;
        total++;
        entries.set(type, (entries.get(type) ?? 0) + 1);
        let depth = 0;
        for (;;) {
            const x = next();
            if (!x) { ok = false; break; }
            if (x.t === 0x0f) depth++;
            else if (x.t === 0x10) depth = Math.max(0, depth - 1);
            else if (x.t === 0x11 && depth === 0) break;
            else if (x.t === 0x13 && type === 'point' && x.n && points.length < MAX_POINTS * 3) points.push(...x.n);
        }
    }
    rows.push(['entities', String(total)]);
    return { rows, listKind: 'entities', list: countEntries(entries), points: points.length ? points : null, partial: !ok };
}

export function inspectAcis(bytes: Uint8Array, filename: string): Inspection {
    const sab = filename.toLowerCase().endsWith('.sab') || decoder.decode(bytes.subarray(0, 64)).includes('BinaryFile');
    return sab ? inspectSab(bytes) : inspectSat(bytes);
}

import { FormatError, clip, section, type DocModel, type TableRow } from './model';

// The old Windows event log (.evt, NT to Server 2003). A 48-byte header, then
// records that each begin with their length and `LfLe`. The log is a ring, so
// the oldest record can sit after the newest; this finds every record by its
// signature and orders them by record number. As with .evtx, the message text
// is in the provider's DLL, so the strings the event carries are shown.

const MAX_RECORDS = 25_000;
const HEADER = 0x30;
const LFLE = 0x654c664c;
const TYPES: Record<number, string> = { 1: 'Error', 2: 'Warning', 4: 'Information', 8: 'Audit success', 16: 'Audit failure' };

interface Rec { id: number; time: number; eventId: number; type: number; category: number; source: string; computer: string; strings: string[]; data: Uint8Array }

function utf16z(dv: DataView, p: number, end: number): { text: string; next: number } {
    let s = '';
    let q = p;
    while (q + 2 <= end) {
        const c = dv.getUint16(q, true);
        q += 2;
        if (c === 0) break;
        s += String.fromCharCode(c);
    }
    return { text: s, next: q };
}

/** `.evt` is shared with other formats: the old Windows log starts with its header size 0x30 and `LfLe`. */
export function sniffEvt(head: Uint8Array): boolean {
    if (head.length < 8) return false;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    return dv.getUint32(0, true) === HEADER && dv.getUint32(4, true) === LFLE;
}

export function parseEvt(bytes: Uint8Array): DocModel {
    if (bytes.length < HEADER) throw new FormatError('notEvt');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== HEADER || dv.getUint32(4, true) !== LFLE) throw new FormatError('notEvt');
    const major = dv.getUint32(8, true), minor = dv.getUint32(12, true);
    const flags = dv.getUint32(36, true);
    const maxSize = dv.getUint32(32, true);
    const recs: Rec[] = [];
    let cut = false;
    for (let p = HEADER; p + 56 <= bytes.length; p += 4) {
        if (dv.getUint32(p + 4, true) !== LFLE) continue;
        const len = dv.getUint32(p, true);
        if (len < 56 || len > 0x10000 || p + len > bytes.length || dv.getUint32(p + len - 4, true) !== len) continue;
        if (recs.length >= MAX_RECORDS) { cut = true; break; }
        const end = p + len - 4;
        const strings: string[] = [];
        const numStrings = dv.getUint16(p + 26, true);
        const stringsAt = p + dv.getUint32(p + 36, true);
        const dataAt = p + dv.getUint32(p + 48, true), dataLen = dv.getUint32(p + 44, true);
        const src = utf16z(dv, p + 56, end);
        const comp = utf16z(dv, src.next, end);
        if (stringsAt >= p + 56 && stringsAt < end) {
            let q = stringsAt;
            for (let i = 0; i < numStrings && q < end; i++) { const s = utf16z(dv, q, end); strings.push(s.text); q = s.next; }
        }
        recs.push({
            id: dv.getUint32(p + 8, true), time: dv.getUint32(p + 12, true), eventId: dv.getUint32(p + 20, true), type: dv.getUint16(p + 24, true),
            category: dv.getUint16(p + 28, true), source: src.text, computer: comp.text, strings,
            data: dataLen > 0 && dataAt >= p && dataAt + dataLen <= end ? bytes.subarray(dataAt, dataAt + Math.min(dataLen, 256)) : new Uint8Array(0),
        });
        p += len - 4;
    }
    if (recs.length === 0) throw new FormatError('empty');
    recs.sort((a, b) => a.id - b.id);
    const iso = (t: number): string => new Date(t * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
    const rows: TableRow[] = recs.map(r => ({
        cells: [r.id, iso(r.time), TYPES[r.type] ?? String(r.type), r.eventId & 0xffff, r.source, r.strings.join(' | ')],
        detail: clip([
            `Source: ${r.source}`, `Computer: ${r.computer}`, `Event ID: ${r.eventId & 0xffff} (full ${r.eventId})`, `Category: ${r.category}`,
            ...r.strings.map((s, i) => `String ${i + 1}: ${s}`),
            ...(r.data.length ? [`Data: ${[...r.data].map(b => b.toString(16).padStart(2, '0')).join(' ')}`] : []),
        ].join('\n'), 30000),
    }));
    const byId = new Map<string, number>();
    for (const r of recs) { const k = `${r.source}|${r.eventId & 0xffff}`; byId.set(k, (byId.get(k) ?? 0) + 1); }
    const idRows: TableRow[] = [...byId.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => { const [source, id] = k.split('|'); return { cells: [id, source, n] }; });
    const summary: Array<[string, string]> = [
        ['version', `${major}.${minor}`], ['records', String(recs.length)], ['first', iso(recs[0].time)], ['last', iso(recs[recs.length - 1].time)],
    ];
    if (recs[0].computer) summary.push(['computer', recs[0].computer]);
    if (maxSize) summary.push(['maxSize', `${maxSize} B`]);
    if (flags & 1) summary.push(['dirty', 'yes']);
    return {
        format: 'evt',
        summary,
        sections: [
            section('events', [{ key: 'recordId', num: true }, { key: 'time', mono: true }, { key: 'level' }, { key: 'eventId', num: true }, { key: 'provider' }, { key: 'data' }], rows),
            section('eventIds', [{ key: 'eventId', num: true }, { key: 'provider' }, { key: 'count', num: true }], idRows),
        ],
        notes: cut ? ['evtxNoMessage', 'evtxCut'] : ['evtxNoMessage'],
    };
}

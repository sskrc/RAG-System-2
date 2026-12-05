import { FormatError, clip, hex, section, type DocModel, type TableRow } from './model';

// Windows event logs (.evtx). The file is a header, then 64 KiB chunks of
// records; each record is BinXML, a token stream whose values come from
// templates. This reads the records, expands the templates into an element
// tree and shows the System fields and the event data. The message text that
// Windows shows is not in the file (it comes from the provider's own DLL), so
// the table shows the data values instead.

const CHUNK = 0x10000;
const FILE_HEADER = 0x1000;
/** Records read at most. */
const MAX_RECORDS = 25_000;
const MAX_TEMPLATE_DEPTH = 24;

interface XElem { name: string; attrs: Array<[string, string]>; kids: Array<XElem | string> }

const FILETIME_EPOCH_MS = 11644473600000;

const filetimeToIso = (lo: number, hi: number): string => {
    const ticks = hi * 4294967296 + lo; // 100 ns units
    const ms = ticks / 10000 - FILETIME_EPOCH_MS;
    return Number.isFinite(ms) && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : '';
};

class Reader {
    readonly dv: DataView;
    constructor(readonly bytes: Uint8Array) { this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
    u8(p: number): number { return this.dv.getUint8(p); }
    u16(p: number): number { return this.dv.getUint16(p, true); }
    u32(p: number): number { return this.dv.getUint32(p, true); }
    u64(p: number): number { return this.dv.getUint32(p + 4, true) * 4294967296 + this.dv.getUint32(p, true); }
    utf16(p: number, chars: number): string {
        let s = '';
        for (let i = 0; i < chars; i++) s += String.fromCharCode(this.u16(p + i * 2));
        return s;
    }
}

interface Value { type: number; pos: number; size: number }

class BinXml {
    constructor(private readonly r: Reader, private readonly chunk: number, private readonly end: number) {}

    private check(p: number, n: number): void {
        if (p + n > this.end || p < this.chunk) throw new FormatError('badRecord');
    }

    /** The name at chunk-relative `offset`; when it sits at `here` it is inline and `next` moves past it. */
    private name(offset: number, here: number): { text: string; next: number } {
        const abs = this.chunk + offset;
        this.check(abs, 8);
        const chars = this.r.u16(abs + 6);
        this.check(abs, 8 + chars * 2 + 2);
        const text = this.r.utf16(abs + 8, chars);
        return { text, next: abs === here ? abs + 8 + chars * 2 + 2 : here };
    }

    /** Parse one fragment (a record body, a template body or an embedded BinXML value) into its root element. */
    fragment(start: number, values: Value[], depth: number): { root: XElem | null; next: number } {
        const r = this.r;
        let p = start;
        let root: XElem | null = null;
        for (let guard = 0; guard < 100000; guard++) {
            this.check(p, 1);
            const token = r.u8(p);
            const t = token & 0x1f;
            if (token === 0x00) { p += 1; break; }
            if (t === 0x0f) { p += 4; continue; }
            if (token === 0x0c) {
                const res = this.templateInstance(p, depth);
                if (res.elem && !root) root = res.elem;
                p = res.next;
                continue;
            }
            if (t === 0x01) {
                const res = this.element(p, values, depth);
                if (!root) root = res.elem;
                p = res.next;
                continue;
            }
            throw new FormatError('badRecord');
        }
        return { root, next: p };
    }

    private templateInstance(start: number, depth: number): { elem: XElem | null; next: number } {
        if (depth > MAX_TEMPLATE_DEPTH) throw new FormatError('badRecord');
        const r = this.r;
        let p = start + 2; // token + unknown
        this.check(p, 8);
        const defOffset = r.u32(p + 4);
        p += 8;
        let defPos = this.chunk + defOffset;
        if (defPos === p) {
            // Inline definition: next-template offset, GUID, data size, data.
            this.check(p, 24);
            const size = r.u32(p + 20);
            defPos = p + 24;
            p = defPos + size;
        }
        this.check(defPos - 4, 4);
        const dataSize = r.u32(defPos - 4);
        this.check(p, 4);
        const count = r.u32(p);
        if (count > 4096) throw new FormatError('badRecord');
        p += 4;
        const descs: Array<[number, number]> = [];
        this.check(p, count * 4);
        for (let i = 0; i < count; i++) { descs.push([r.u16(p), r.u8(p + 2)]); p += 4; }
        const values: Value[] = [];
        for (const [size, type] of descs) {
            this.check(p, size);
            values.push({ type, pos: p, size });
            p += size;
        }
        void dataSize;
        const { root } = this.fragment(defPos, values, depth + 1);
        return { elem: root, next: p };
    }

    private element(start: number, values: Value[], depth: number): { elem: XElem; next: number } {
        const r = this.r;
        const token = r.u8(start);
        let p = start + 1 + 2 + 4; // token, dependency id, data size
        this.check(p, 4);
        const nm = this.name(r.u32(p), p + 4);
        p = nm.next;
        if (nm.next === p && r.u32(start + 7) + this.chunk !== start + 11) { /* name stored elsewhere */ }
        const elem: XElem = { name: nm.text, attrs: [], kids: [] };
        // The name is read at p + 4 when stored elsewhere: step over the offset itself.
        if (this.chunk + r.u32(start + 7) !== start + 11) p = start + 11;
        if (token & 0x40) {
            this.check(p, 4);
            const attrSize = r.u32(p);
            p += 4;
            const attrEnd = p + attrSize;
            while (p < attrEnd) {
                const at = r.u8(p);
                if ((at & 0x1f) !== 0x06) throw new FormatError('badRecord');
                const an = this.name(r.u32(p + 1), p + 5);
                p = this.chunk + r.u32(p + 1) === p + 5 ? an.next : p + 5;
                const v = this.valueToken(p, values, depth);
                p = v.next;
                elem.attrs.push([an.text, v.text]);
            }
        }
        this.check(p, 1);
        const close = r.u8(p);
        p += 1;
        if (close === 0x03) return { elem, next: p };
        if (close !== 0x02) throw new FormatError('badRecord');
        for (let guard = 0; guard < 100000; guard++) {
            this.check(p, 1);
            const tk = r.u8(p);
            const t = tk & 0x1f;
            if (tk === 0x04) { p += 1; break; }
            if (t === 0x01) {
                const res = this.element(p, values, depth);
                elem.kids.push(res.elem);
                p = res.next;
            } else if (tk === 0x0c) {
                const res = this.templateInstance(p, depth);
                if (res.elem) elem.kids.push(res.elem);
                p = res.next;
            } else if (t === 0x05 || t === 0x0d || t === 0x0e) {
                const vals = this.contentValue(p, values, depth);
                for (const x of vals.items) elem.kids.push(x);
                p = vals.next;
            } else if (t === 0x07) { // CDATA
                const chars = r.u16(p + 1);
                this.check(p, 3 + chars * 2);
                elem.kids.push(r.utf16(p + 3, chars));
                p += 3 + chars * 2;
            } else if (t === 0x08) { elem.kids.push(String.fromCharCode(r.u16(p + 1))); p += 3; }
            else if (t === 0x09) {
                const en = this.name(r.u32(p + 1), p + 5);
                elem.kids.push(`&${en.text};`);
                p = this.chunk + r.u32(p + 1) === p + 5 ? en.next : p + 5;
            } else throw new FormatError('badRecord');
        }
        return { elem, next: p };
    }

    private valueToken(p: number, values: Value[], depth: number): { text: string; next: number } {
        const r = this.r;
        const tk = r.u8(p);
        const t = tk & 0x1f;
        if (t === 0x05) {
            const type = r.u8(p + 1);
            if (type !== 0x01) throw new FormatError('badRecord');
            const chars = r.u16(p + 2);
            this.check(p, 4 + chars * 2);
            return { text: r.utf16(p + 4, chars), next: p + 4 + chars * 2 };
        }
        if (t === 0x0d || t === 0x0e) {
            const idx = r.u16(p + 1);
            const v = values[idx];
            return { text: v ? this.valueText(v, depth) : '', next: p + 4 };
        }
        throw new FormatError('badRecord');
    }

    private contentValue(p: number, values: Value[], depth: number): { items: Array<XElem | string>; next: number } {
        const r = this.r;
        const t = r.u8(p) & 0x1f;
        if (t === 0x05) {
            const v = this.valueToken(p, values, depth);
            return { items: [v.text], next: v.next };
        }
        const idx = r.u16(p + 1);
        const v = values[idx];
        const next = p + 4;
        if (!v) return { items: [], next };
        if (v.type === 0x21) { // embedded BinXML: its elements are content
            const sub = this.fragment(v.pos, values, depth + 1);
            return { items: sub.root ? [sub.root] : [], next };
        }
        return { items: [this.valueText(v, depth)], next };
    }

    private valueText(v: Value, depth: number): string {
        const r = this.r;
        const array = (v.type & 0x80) !== 0;
        const type = v.type & 0x7f;
        if (v.size === 0) return '';
        const one = (pos: number, size: number): string => {
            switch (type) {
                case 0x00: return '';
                case 0x01: return r.utf16(pos, Math.floor(size / 2)).replace(/\0+$/, '');
                case 0x02: { let s = ''; for (let i = 0; i < size; i++) s += String.fromCharCode(r.u8(pos + i)); return s.replace(/\0+$/, ''); }
                case 0x03: return String(r.dv.getInt8(pos));
                case 0x04: return String(r.u8(pos));
                case 0x05: return String(r.dv.getInt16(pos, true));
                case 0x06: return String(r.u16(pos));
                case 0x07: return String(r.dv.getInt32(pos, true));
                case 0x08: return String(r.u32(pos));
                case 0x09: return String(r.dv.getBigInt64(pos, true));
                case 0x0a: return String(r.dv.getBigUint64(pos, true));
                case 0x0b: return String(r.dv.getFloat32(pos, true));
                case 0x0c: return String(r.dv.getFloat64(pos, true));
                case 0x0d: return r.u32(pos) ? 'true' : 'false';
                case 0x0e: { let s = ''; for (let i = 0; i < Math.min(size, 64); i++) s += hex(r.u8(pos + i), 2); return size > 64 ? `${s}…` : s; }
                case 0x0f: {
                    const g = (o: number, n: number) => { let s = ''; for (let i = 0; i < n; i++) s += hex(r.u8(pos + o + i), 2); return s; };
                    const rev = (o: number, n: number) => { let s = ''; for (let i = n - 1; i >= 0; i--) s += hex(r.u8(pos + o + i), 2); return s; };
                    return `{${rev(0, 4)}-${rev(4, 2)}-${rev(6, 2)}-${g(8, 2)}-${g(10, 6)}}`.toUpperCase();
                }
                case 0x10: return size === 8 ? `0x${hex(r.u64(pos))}` : `0x${hex(r.u32(pos))}`;
                case 0x11: return filetimeToIso(r.u32(pos), r.u32(pos + 4));
                case 0x12: {
                    const y = r.u16(pos); const mo = r.u16(pos + 2); const d = r.u16(pos + 6); const h = r.u16(pos + 8); const mi = r.u16(pos + 10); const s = r.u16(pos + 12);
                    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
                }
                case 0x13: return sid(pos, size);
                case 0x14: return `0x${hex(r.u32(pos), 8)}`;
                case 0x15: return `0x${hex(r.u32(pos + 4), 8)}${hex(r.u32(pos), 8)}`;
                case 0x21: {
                    try {
                        const sub = this.fragment(pos, [], depth + 1);
                        return sub.root ? flatText(sub.root) : '';
                    } catch { return ''; }
                }
                default: return '';
            }
        };
        const sid = (pos: number, size: number): string => {
            if (size < 8) return '';
            const rev = r.u8(pos);
            const subs = r.u8(pos + 1);
            let auth = 0;
            for (let i = 0; i < 6; i++) auth = auth * 256 + r.u8(pos + 2 + i);
            let s = `S-${rev}-${auth}`;
            for (let i = 0; i < subs && 8 + i * 4 + 4 <= size; i++) s += `-${r.u32(pos + 8 + i * 4)}`;
            return s;
        };
        if (!array) return one(v.pos, v.size);
        const fixed: Record<number, number> = { 0x03: 1, 0x04: 1, 0x05: 2, 0x06: 2, 0x07: 4, 0x08: 4, 0x09: 8, 0x0a: 8, 0x0b: 4, 0x0c: 8, 0x0d: 4, 0x0f: 16, 0x11: 8, 0x12: 16, 0x14: 4, 0x15: 8 };
        const out: string[] = [];
        if (type === 0x01) {
            // UTF-16 strings separated by a NUL.
            let s = ''; let startAt = v.pos;
            for (let q = v.pos; q + 1 < v.pos + v.size; q += 2) {
                const c = r.u16(q);
                if (c === 0) { out.push(s); s = ''; startAt = q + 2; } else s += String.fromCharCode(c);
            }
            void startAt;
            if (s) out.push(s);
        } else if (fixed[type]) {
            for (let q = v.pos; q + fixed[type] <= v.pos + v.size && out.length < 64; q += fixed[type]) out.push(one(q, fixed[type]));
        } else out.push(one(v.pos, v.size));
        return out.join(', ');
    }
}

function flatText(e: XElem): string {
    return e.kids.map(k => (typeof k === 'string' ? k : flatText(k))).join('');
}

const child = (e: XElem | undefined, name: string): XElem | undefined =>
    e?.kids.find((k): k is XElem => typeof k !== 'string' && k.name === name);
const attr = (e: XElem | undefined, name: string): string => e?.attrs.find(a => a[0] === name)?.[1] ?? '';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string): string => esc(s).replace(/"/g, '&quot;');

/** The tree as indented XML. */
function toXml(root: XElem): string {
    const out: string[] = [];
    const stack: Array<[XElem | string, number, boolean]> = [[root, 0, false]];
    while (stack.length) {
        const [node, depth, closing] = stack.pop()!;
        const pad = '  '.repeat(depth);
        if (typeof node === 'string') { if (node.trim()) out.push(`${pad}${esc(node)}`); continue; }
        if (closing) { out.push(`${pad}</${node.name}>`); continue; }
        const attrs = node.attrs.map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
        const textOnly = node.kids.every(k => typeof k === 'string');
        if (node.kids.length === 0) out.push(`${pad}<${node.name}${attrs}/>`);
        else if (textOnly) out.push(`${pad}<${node.name}${attrs}>${esc(node.kids.join(''))}</${node.name}>`);
        else {
            out.push(`${pad}<${node.name}${attrs}>`);
            stack.push([node, depth, true]);
            for (let i = node.kids.length - 1; i >= 0; i--) stack.push([node.kids[i], depth + 1, false]);
        }
    }
    return out.join('\n');
}

const LEVELS = ['LogAlways', 'Critical', 'Error', 'Warning', 'Information', 'Verbose'];

export interface EvtxEvent {
    recordId: number;
    time: string;
    level: string;
    eventId: string;
    provider: string;
    channel: string;
    computer: string;
    data: string;
    xml: string;
}

function summarize(recordId: number, time: string, root: XElem): EvtxEvent {
    const system = child(root, 'System');
    const level = child(system, 'Level')?.kids.join('') ?? '';
    const lv = Number(level);
    const created = attr(child(system, 'TimeCreated'), 'SystemTime');
    const dataParts: string[] = [];
    const ed = child(root, 'EventData') ?? child(root, 'UserData');
    if (ed) {
        const stack: XElem[] = [ed];
        while (stack.length && dataParts.length < 40) {
            const cur = stack.shift()!;
            for (const k of cur.kids) {
                if (typeof k === 'string') continue;
                if (k.name === 'Data') {
                    const v = flatText(k).trim();
                    const name = attr(k, 'Name');
                    if (v || name) dataParts.push(name ? `${name}=${v}` : v);
                } else if (cur === ed && ed.name === 'UserData') stack.push(k);
                else if (k.name !== 'Binary') {
                    const v = flatText(k).trim();
                    if (v && k.kids.every(x => typeof x === 'string')) dataParts.push(`${k.name}=${v}`);
                    else stack.push(k);
                }
            }
        }
    }
    return {
        recordId,
        time: created || time,
        level: Number.isFinite(lv) && LEVELS[lv] ? LEVELS[lv] : level,
        eventId: flatText(child(system, 'EventID') ?? { name: '', attrs: [], kids: [] }).trim(),
        provider: attr(child(system, 'Provider'), 'Name'),
        channel: flatText(child(system, 'Channel') ?? { name: '', attrs: [], kids: [] }).trim(),
        computer: flatText(child(system, 'Computer') ?? { name: '', attrs: [], kids: [] }).trim(),
        data: dataParts.join('; ').slice(0, 400),
        xml: toXml(root),
    };
}

export function parseEvtx(bytes: Uint8Array): DocModel {
    if (bytes.length < FILE_HEADER) throw new FormatError('notEvtx');
    const r = new Reader(bytes);
    if (r.utf16(0, 0) !== '' || String.fromCharCode(...bytes.subarray(0, 7)) !== 'ElfFile') throw new FormatError('notEvtx');
    const nextRecord = r.u64(24);
    const major = r.u16(38);
    const minor = r.u16(36);
    const flags = r.u32(120);
    const events: EvtxEvent[] = [];
    let skipped = 0;
    let cut = false;
    const chunks = Math.floor((bytes.length - FILE_HEADER) / CHUNK);
    for (let c = 0; c < chunks && !cut; c++) {
        const base = FILE_HEADER + c * CHUNK;
        if (String.fromCharCode(...bytes.subarray(base, base + 7)) !== 'ElfChnk') continue;
        // Records run from 0x200 to the last record's end, stated in the chunk header.
        const lastRecordOffset = r.u32(base + 44);
        const freeSpace = r.u32(base + 48);
        const limit = base + Math.min(CHUNK, Math.max(freeSpace, lastRecordOffset + 4));
        let p = base + 0x200;
        const chunkEnd = base + CHUNK;
        while (p + 24 <= limit && p + 24 <= chunkEnd) {
            if (r.u32(p) !== 0x00002a2a) break;
            const size = r.u32(p);
            const recSize = r.u32(p + 4);
            void size;
            if (recSize < 28 || p + recSize > chunkEnd) break;
            const recordId = r.u64(p + 8);
            const time = filetimeToIso(r.u32(p + 16), r.u32(p + 20));
            if (events.length >= MAX_RECORDS) { cut = true; break; }
            try {
                const bx = new BinXml(r, base, p + recSize - 4);
                const { root } = bx.fragment(p + 24, [], 0);
                if (root) events.push(summarize(recordId, time, root)); else skipped++;
            } catch {
                skipped++;
            }
            p += recSize;
        }
    }
    if (events.length === 0 && skipped === 0) {
        if (chunks === 0) throw new FormatError('notEvtx');
    }
    const rows: TableRow[] = events.map(e => ({
        cells: [e.recordId, e.time.replace('T', ' ').replace(/\.\d+Z$/, 'Z'), e.level, e.eventId, e.provider, e.channel, e.data],
        detail: clip(e.xml, 30000),
    }));
    const byProvider = new Map<string, number>();
    const byId = new Map<string, number>();
    for (const e of events) {
        byProvider.set(e.provider, (byProvider.get(e.provider) ?? 0) + 1);
        const key = `${e.provider}|${e.eventId}`;
        byId.set(key, (byId.get(key) ?? 0) + 1);
    }
    const idRows: TableRow[] = [...byId.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => {
        const [provider, id] = k.split('|');
        return { cells: [id, provider, n] };
    });
    const summary: Array<[string, string]> = [
        ['version', `${major}.${minor}`],
        ['chunks', String(chunks)],
        ['records', String(events.length)],
        ['nextRecordId', String(nextRecord)],
    ];
    if (flags & 1) summary.push(['dirty', 'yes']);
    if (events[0]) summary.push(['first', events[0].time]);
    if (events.length > 1) summary.push(['last', events[events.length - 1].time]);
    if (events[0]?.computer) summary.push(['computer', events[0].computer]);
    const notes: string[] = ['evtxNoMessage'];
    if (cut) notes.push('evtxCut');
    if (skipped) notes.push('evtxSkipped');
    return {
        format: 'evtx',
        summary,
        sections: [
            section('events', [{ key: 'recordId', num: true }, { key: 'time', mono: true }, { key: 'level' }, { key: 'eventId', num: true }, { key: 'provider' }, { key: 'channel' }, { key: 'data' }], rows),
            section('eventIds', [{ key: 'eventId', num: true }, { key: 'provider' }, { key: 'count', num: true }], idRows),
        ],
        notes,
    };
}

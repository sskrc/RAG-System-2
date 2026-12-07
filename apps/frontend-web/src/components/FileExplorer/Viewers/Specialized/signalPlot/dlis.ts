// DLIS (API RP66 version 1), the binary log format of wireline and LWD tools.
//
// A file is a storage unit label (80 bytes of text), then visible records
// (`length, 0xFF 0x01`) that hold logical record segments (`length, attributes,
// type`, body, trailer). Segments join into logical records of two kinds: an
// explicitly formatted one (EFLR: a set of objects whose attributes are
// described by a template: the file header, the origin, channels, frames,
// parameters ...) and an indirectly formatted one (IFLR: one row of a frame,
// whose layout the frame and its channels give). The frame with the most rows is
// shown as a well log; the other frames, the origin and the parameters go to the
// info table, and every set is written out as the text of the source tab.

import { boundedCount } from '../../Common/parseLimits';
import { SignalError, fmt, latin1, type InfoRow, type LasCurve, type LasDoc } from './types';

const MAX_ROWS = 2_000_000;
const MAX_CELLS = 60_000_000;
const MAX_ELEMENTS = 8;
const MAX_TEXT = 400_000;

/** A storage unit label at `offset`: `0001V1.00RECORD 8192<set id>`. */
const SUL = /^[ \d]{4}V1\.\d\d(?:RECORD|STREAM)/;

function looksLikeDlis(head: Uint8Array): boolean {
    if (head.length < 20) return false;
    return SUL.test(latin1(head, 0, 15)) || (head.length >= 32 && SUL.test(latin1(head, 12, 27)));
}

interface Obname { origin: number; copy: number; id: string }
type DVal = number | string | Obname | null;

class Reader {
    pos = 0;
    private readonly v: DataView;
    constructor(readonly b: Uint8Array, readonly end = b.length) {
        this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    private need(n: number): void {
        if (this.pos + n > this.end) throw new SignalError('TRUNCATED', 'record ends inside a value');
    }
    u8(): number { this.need(1); return this.b[this.pos++]; }
    u16(): number { this.need(2); const x = this.v.getUint16(this.pos); this.pos += 2; return x; }
    i16(): number { this.need(2); const x = this.v.getInt16(this.pos); this.pos += 2; return x; }
    u32(): number { this.need(4); const x = this.v.getUint32(this.pos); this.pos += 4; return x; }
    i32(): number { this.need(4); const x = this.v.getInt32(this.pos); this.pos += 4; return x; }
    f32(): number { this.need(4); const x = this.v.getFloat32(this.pos); this.pos += 4; return x; }
    f64(): number { this.need(8); const x = this.v.getFloat64(this.pos); this.pos += 8; return x; }
    skip(n: number): void { this.need(n); this.pos += n; }
    uvari(): number {
        const a = this.u8();
        if (!(a & 0x80)) return a;
        if (!(a & 0x40)) return ((a & 0x3f) << 8) | this.u8();
        const b = this.u8(), c = this.u8(), d = this.u8();
        return (((a & 0x3f) << 24) | (b << 16) | (c << 8) | d) >>> 0;
    }
    text(n: number): string {
        this.need(n);
        const s = new TextDecoder('windows-1252').decode(this.b.subarray(this.pos, this.pos + n));
        this.pos += n;
        return s;
    }
    ident(): string { return this.text(this.u8()); }
    ascii(): string { return this.text(this.uvari()); }
    obname(): Obname { return { origin: this.uvari(), copy: this.u8(), id: this.ident() }; }
    done(): boolean { return this.pos >= this.end; }
}

const obKey = (o: Obname) => `${o.origin}/${o.copy}/${o.id}`;
const isOb = (v: DVal): v is Obname => typeof v === 'object' && v !== null;

/** IBM System/360 single: base 16, excess 64. */
function ibmSingle(w: number): number {
    const frac = w & 0xffffff;
    if (frac === 0) return 0;
    return ((w >>> 31) ? -1 : 1) * (frac / 16777216) * 16 ** (((w >>> 24) & 0x7f) - 64);
}

/** VAX F: the 16-bit words are swapped, the value is 0.1f x 2^(e - 128). */
function vaxSingle(b0: number, b1: number, b2: number, b3: number): number {
    const w0 = (b1 << 8) | b0;
    const w1 = (b3 << 8) | b2;
    const e = (w0 >> 7) & 0xff;
    if (e === 0) return 0;
    const frac = ((w0 & 0x7f) << 16) | w1;
    return ((w0 & 0x8000) ? -1 : 1) * (0.5 + frac / 16777216) * 2 ** (e - 128);
}

const DTIME_TZ = ['LST', 'DST', 'UTC'];

function readRep(r: Reader, code: number): DVal {
    switch (code) {
        case 1: { // FSHORT: 12-bit two's complement mantissa, 4-bit exponent
            const w = r.i16();
            return (w >> 4) * 2 ** -(w & 15);
        }
        case 2: return r.f32();
        case 3: { const v = r.f32(); r.skip(4); return v; }
        case 4: { const v = r.f32(); r.skip(8); return v; }
        case 5: return ibmSingle(r.u32());
        case 6: { const a = r.u8(), b = r.u8(), c = r.u8(), d = r.u8(); return vaxSingle(a, b, c, d); }
        case 7: return r.f64();
        case 8: { const v = r.f64(); r.skip(8); return v; }
        case 9: { const v = r.f64(); r.skip(16); return v; }
        case 10: { const v = r.f32(); r.skip(4); return v; }
        case 11: { const v = r.f64(); r.skip(8); return v; }
        case 12: { const x = r.u8(); return x > 127 ? x - 256 : x; }
        case 13: return r.i16();
        case 14: return r.i32();
        case 15: return r.u8();
        case 16: return r.u16();
        case 17: return r.u32();
        case 18: case 22: return r.uvari();
        case 19: case 27: return r.ident();
        case 20: return r.ascii();
        case 21: {
            const year = 1900 + r.u8();
            const tzMonth = r.u8();
            const day = r.u8(), hour = r.u8(), min = r.u8(), sec = r.u8();
            const ms = r.u16();
            const p = (n: number, w = 2) => String(n).padStart(w, '0');
            return `${year}-${p(tzMonth & 15)}-${p(day)} ${p(hour)}:${p(min)}:${p(sec)}.${p(ms, 3)} ${DTIME_TZ[tzMonth >> 4] ?? ''}`.trim();
        }
        case 23: return r.obname();
        case 24: { const t = r.ident(); const o = r.obname(); return `${t}:${obKey(o)}`; }
        case 25: { const t = r.ident(); const o = r.obname(); const l = r.ident(); return `${t}:${obKey(o)}.${l}`; }
        case 26: return r.u8();
        default: throw new SignalError('UNSUPPORTED', `representation code ${code}`);
    }
}

const isNumericRep = (code: number) => (code >= 1 && code <= 18) || code === 22 || code === 26;

const showVal = (v: DVal): string => (v === null ? '' : typeof v === 'number' ? fmt(v) : typeof v === 'string' ? v.trim() : obKey(v));

// ------------------------------------------------------------------ EFLR sets

interface Attr { label: string; count: number; rep: number; units: string; values: DVal[] }
interface DObject { name: Obname; attrs: Map<string, Attr> }
interface DSet { type: string; name: string; objects: DObject[]; lf: number }

function readSet(body: Uint8Array, lf: number): DSet {
    const r = new Reader(body);
    const first = r.u8();
    if (first >> 5 < 5) throw new SignalError('FORMAT', 'EFLR does not start with a set');
    const type = first & 0x10 ? r.ident() : '';
    const name = first & 0x08 ? r.ident() : '';
    const set: DSet = { type, name, objects: [], lf };
    const template: Attr[] = [];
    let cur: DObject | null = null;
    let idx = 0;
    const readAttr = (desc: number, base: Attr | undefined): Attr => {
        const label = desc & 0x10 ? r.ident() : base?.label ?? '';
        const count = desc & 0x08 ? r.uvari() : base?.count ?? 1;
        const rep = desc & 0x04 ? r.u8() : base?.rep ?? 19;
        const units = desc & 0x02 ? r.ident() : base?.units ?? '';
        let values = base?.values ?? [];
        if (desc & 0x01) {
            if (count > 1_000_000) throw new SignalError('FORMAT', 'attribute count');
            values = [];
            for (let i = 0; i < count; i++) values.push(readRep(r, rep));
        }
        return { label, count, rep, units, values };
    };
    try {
        while (!r.done()) {
            const desc = r.u8();
            const role = desc >> 5;
            if (role === 3) {
                // an attribute the object does not mention keeps the template's value
                cur = { name: desc & 0x10 ? r.obname() : { origin: 0, copy: 0, id: '' }, attrs: new Map(template.filter(a => a.label).map(a => [a.label, a])) };
                set.objects.push(cur);
                idx = 0;
            } else if (role === 1 || role === 2) {
                if (cur) {
                    const a = readAttr(desc, template[idx]);
                    cur.attrs.set(a.label, a);
                    idx++;
                } else template.push(readAttr(desc, undefined));
            } else if (role === 0) {
                if (cur) {
                    cur.attrs.delete(template[idx]?.label ?? '');
                    idx++;
                }
            } else break;
            if (set.objects.length > 200_000) break;
        }
    } catch (e) {
        if (!(e instanceof SignalError) || set.objects.length === 0) throw e;
    }
    return set;
}

const attrOf = (o: DObject, label: string): DVal[] => o.attrs.get(label)?.values ?? [];
const attr1 = (o: DObject, label: string): DVal => attrOf(o, label)[0] ?? null;

// ------------------------------------------------------------------ the file

interface Chan { key: string; name: string; longName: string; unit: string; rep: number; dims: number[]; count: number }
interface Frame {
    key: string;
    lf: number;
    name: string;
    indexType: string;
    channels: Chan[];
    cols: number[][];
    colInfo: { chan: Chan; elem: number }[];
    rows: number;
    skipped: string[];
    broken: boolean;
}

/** The logical records of a DLIS file, segments joined. Stops quietly where the file is cut. */
function* logicalRecords(b: Uint8Array): Generator<{ eflr: boolean; type: number; body: Uint8Array; encrypted: boolean }> {
    let p = looksLikeDlisAt(b, 0) ? 0 : 12;
    p += 80;
    let parts: Uint8Array[] = [];
    let eflr = false;
    let type = 0;
    let encrypted = false;
    while (p + 4 <= b.length) {
        const vrLen = (b[p] << 8) | b[p + 1];
        if (b[p + 2] !== 0xff || b[p + 3] !== 1 || vrLen < 20) return;
        const vrEnd = Math.min(p + vrLen, b.length);
        let s = p + 4;
        while (s + 4 <= vrEnd) {
            const len = (b[s] << 8) | b[s + 1];
            const attrs = b[s + 2];
            if (len < 16 || s + len > vrEnd) {
                if (s + len > vrEnd && s + len <= b.length) break;
                return;
            }
            let end = s + len;
            let bodyEnd = end;
            if (attrs & 0x02) bodyEnd -= 2;
            if (attrs & 0x04) bodyEnd -= 2;
            if (attrs & 0x01 && bodyEnd > s + 4) bodyEnd -= Math.max(1, b[bodyEnd - 1]);
            if (bodyEnd < s + 4) bodyEnd = s + 4;
            if (!(attrs & 0x40)) {
                parts = [];
                eflr = (attrs & 0x80) !== 0;
                type = b[s + 3];
                encrypted = false;
            }
            if (attrs & 0x10) encrypted = true;
            parts.push(b.subarray(s + 4, bodyEnd));
            if (!(attrs & 0x20)) {
                let body: Uint8Array;
                if (parts.length === 1) body = parts[0];
                else {
                    body = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
                    let at = 0;
                    for (const x of parts) { body.set(x, at); at += x.length; }
                }
                yield { eflr, type, body, encrypted };
                parts = [];
            }
            end = s + len;
            s = end;
        }
        p += vrLen;
    }
}

const looksLikeDlisAt = (b: Uint8Array, at: number): boolean => SUL.test(latin1(b, at, at + 15));

/** Tape-image-format files wrap each chunk in 12 bytes of marks; the chunks are joined. */
function untif(b: Uint8Array): Uint8Array {
    if (looksLikeDlisAt(b, 0) || !looksLikeDlisAt(b, 12)) return b;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const parts: Uint8Array[] = [];
    let p = 0;
    let guard = 0;
    while (p + 12 <= b.length && guard++ < 10_000_000) {
        const kind = dv.getUint32(p, true);
        const next = dv.getUint32(p + 8, true);
        if (kind === 1 || next <= p + 12 || next > b.length) {
            if (kind === 0 && next > p + 12 && next <= b.length) parts.push(b.subarray(p + 12, next));
            else if (kind === 0 && p + 12 < b.length) parts.push(b.subarray(p + 12));
            break;
        }
        parts.push(b.subarray(p + 12, next - 0));
        p = next;
    }
    const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
    let at = 0;
    for (const x of parts) { out.set(x, at); at += x.length; }
    return out;
}

function planFrame(frame: Frame): void {
    frame.cols = [];
    frame.colInfo = [];
    for (const ch of frame.channels) {
        if (!isNumericRep(ch.rep)) { frame.skipped.push(ch.name); continue; }
        if (ch.count > MAX_ELEMENTS) { frame.skipped.push(`${ch.name} [${ch.dims.join('x')}]`); continue; }
        for (let e = 0; e < ch.count; e++) {
            frame.colInfo.push({ chan: ch, elem: e });
            frame.cols.push([]);
        }
    }
}

function readRow(frame: Frame, r: Reader): void {
    let col = 0;
    for (const ch of frame.channels) {
        const keep = isNumericRep(ch.rep) && ch.count <= MAX_ELEMENTS;
        for (let e = 0; e < ch.count; e++) {
            const v = readRep(r, ch.rep);
            if (keep) frame.cols[col++].push(typeof v === 'number' ? v : NaN);
        }
    }
    frame.rows++;
}

const dumpValue = (a: Attr): string => {
    const shown = a.values.slice(0, 40).map(showVal).join(', ');
    return `${shown}${a.values.length > 40 ? `, … (${a.values.length})` : ''}${a.units ? ` ${a.units}` : ''}`;
};

export function parseDlis(input: Uint8Array, filename: string): LasDoc {
    if (!looksLikeDlis(input)) throw new SignalError('FORMAT', 'no storage unit label');
    const b = untif(input);
    const sul = latin1(b, 0, 80);
    const notes: string[] = [];
    const sets: DSet[] = [];
    const channels = new Map<string, Chan>();
    const frames = new Map<string, Frame>();
    let lf = 0;
    let cells = 0;
    let dump = '';
    let truncated = false;
    let setErrors = 0;
    try {
        for (const rec of logicalRecords(b)) {
            if (rec.encrypted) continue;
            if (rec.eflr) {
                let set: DSet;
                try { set = readSet(rec.body, lf); } catch { setErrors++; continue; }
                if (set.type === 'FILE-HEADER') set.lf = ++lf;
                const thisLf = set.type === 'FILE-HEADER' ? lf : lf;
                set.lf = thisLf;
                sets.push(set);
                if (dump.length < MAX_TEXT) {
                    dump += `${set.type}${set.name ? ` "${set.name}"` : ''}\n`;
                    for (const o of set.objects.slice(0, 400)) {
                        dump += `  ${o.name.id}${o.name.copy ? ` (copy ${o.name.copy})` : ''}\n`;
                        for (const a of o.attrs.values()) dump += `    ${a.label} = ${dumpValue(a)}\n`;
                    }
                    dump += '\n';
                }
                if (set.type === 'CHANNEL') {
                    for (const o of set.objects) {
                        const dims = attrOf(o, 'DIMENSION').map(Number).filter(n => n > 0);
                        const rep = Number(attr1(o, 'REPRESENTATION-CODE') ?? 2);
                        const count = dims.reduce((n, x) => n * x, 1);
                        const ch: Chan = {
                            key: `${thisLf}|${obKey(o.name)}`, name: o.name.id, longName: showVal(attr1(o, 'LONG-NAME')),
                            unit: showVal(attr1(o, 'UNITS') ?? ''), rep, dims: dims.length ? dims : [1], count: Math.max(1, count),
                        };
                        if (!ch.unit) ch.unit = o.attrs.get('PROPERTIES')?.units ?? '';
                        channels.set(ch.key, ch);
                    }
                } else if (set.type === 'FRAME') {
                    for (const o of set.objects) {
                        const list = attrOf(o, 'CHANNELS').filter(isOb).map(ob => channels.get(`${thisLf}|${obKey(ob)}`)).filter((c): c is Chan => !!c);
                        const frame: Frame = {
                            key: `${thisLf}|${obKey(o.name)}`, lf: thisLf, name: o.name.id, indexType: showVal(attr1(o, 'INDEX-TYPE')),
                            channels: list, cols: [], colInfo: [], rows: 0, skipped: [], broken: false,
                        };
                        planFrame(frame);
                        frames.set(frame.key, frame);
                    }
                }
            } else if (rec.type === 0) {
                const r = new Reader(rec.body);
                let frame: Frame | undefined;
                try {
                    const ob = r.obname();
                    r.uvari(); // frame number
                    frame = frames.get(`${lf}|${obKey(ob)}`) ?? [...frames.values()].find(f => f.key.endsWith(`|${obKey(ob)}`));
                    if (!frame || frame.broken) continue;
                    if (frame.rows >= MAX_ROWS || cells > MAX_CELLS) { truncated = true; continue; }
                    readRow(frame, r);
                    cells += frame.colInfo.length;
                } catch {
                    if (frame) frame.broken = true;
                    setErrors++;
                }
            }
        }
    } catch (e) {
        if (e instanceof SignalError && e.code === 'TRUNCATED') truncated = true;
        else throw e;
    }
    if (setErrors) notes.push(`${setErrors} records could not be read`);
    if (truncated) notes.push('The file ends early or holds more than was read.');

    const withData = [...frames.values()].filter(f => f.rows > 0 && f.colInfo.length > 0);
    if (withData.length === 0) {
        if (sets.length === 0) throw new SignalError('FORMAT', 'no logical records');
        throw new SignalError('EMPTY', 'no frame data');
    }
    withData.sort((x, y) => y.rows * y.colInfo.length - x.rows * x.colInfo.length);
    const main = withData[0];
    const rows = boundedCount(main.rows, Infinity, MAX_ROWS);
    const curves: LasCurve[] = main.colInfo.map(({ chan, elem }, i) => {
        const data = new Float64Array(rows);
        const src = main.cols[i];
        for (let k = 0; k < rows; k++) {
            const v = src[k];
            data[k] = v === -999.25 ? NaN : v;
        }
        return { name: chan.count > 1 ? `${chan.name}[${elem}]` : chan.name, unit: chan.unit, description: chan.longName, data };
    });
    // A depth log reads down the page: the index should rise or fall steadily; a descending one is flipped.
    const idx = curves[0].data;
    if (rows > 1 && idx[rows - 1] < idx[0]) for (const c of curves) c.data.reverse();

    const info: InfoRow[] = [];
    info.push(['Format', `DLIS ${sul.slice(4, 9).trim()}`], ['Storage set', sul.slice(20).trim() || '-']);
    const origin = sets.find(s => s.type === 'ORIGIN' && s.lf === main.lf) ?? sets.find(s => s.type === 'ORIGIN');
    const o0 = origin?.objects[0];
    if (o0) {
        for (const [label, key] of [['Well', 'WELL-NAME'], ['Field', 'FIELD-NAME'], ['Company', 'COMPANY'], ['Producer', 'PRODUCER-NAME'], ['Product', 'PRODUCT'], ['Run', 'RUN-NUMBER'], ['Created', 'CREATION-TIME'], ['File', 'FILE-ID'], ['File type', 'FILE-TYPE'], ['Programs', 'PROGRAMS']] as const) {
            const v = showVal(attr1(o0, key));
            if (v) info.push([label, v]);
        }
    }
    if (lf > 1) info.push(['Logical files', String(lf)]);
    info.push(['Frame', `${main.name} (${main.indexType || 'index'})`], ['Rows', String(rows)], ['Curves', String(curves.length)]);
    for (const f of withData.slice(1, 12)) info.push([`Other frame ${f.name}`, `${f.rows} rows, ${f.colInfo.length} columns`]);
    if (main.skipped.length) info.push(['Not drawn', main.skipped.slice(0, 20).join(', ')]);
    const params = sets.filter(s => s.type === 'PARAMETER' && s.lf === main.lf).flatMap(s => s.objects);
    for (const p of params.slice(0, 60)) {
        const vals = attrOf(p, 'VALUES').map(showVal).join(', ');
        if (vals) info.push([p.name.id, vals.length > 120 ? `${vals.slice(0, 119)}…` : vals]);
    }
    const title = o0 ? showVal(attr1(o0, 'WELL-NAME')) : '';
    return { kind: 'las', format: 'DLIS', title: title || filename, curves, info, rawText: dump, notes };
}

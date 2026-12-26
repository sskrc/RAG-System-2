/**
 * PX4 ULog: the flight log of a PX4 autopilot. A definition section gives the
 * message formats; then come subscriptions (a topic's id), data messages,
 * logged text and parameters. The file stays one buffer: a data message is
 * indexed by its offset and its fields are decoded only when plotted.
 * https://docs.px4.io/main/en/dev_log/ulog_file_format.html
 */

import { EmbeddedError } from './error';

export interface UlogLeaf {
    path: string;
    type: string;
    /** Byte offset inside the message data (after the 2-byte message id). */
    offset: number;
}

export interface UlogTopic {
    name: string;
    multiId: number;
    count: number;
    /** Absolute offsets of this topic's messages' data. */
    offsets: number[];
    leaves: UlogLeaf[];
}

export interface UlogLog {
    t: number;
    level: string;
    text: string;
}

export interface UlogDoc {
    version: number;
    durationS: number;
    info: [string, string][];
    params: [string, string][];
    logs: UlogLog[];
    topics: UlogTopic[];
    dropouts: number;
    /** The file's bytes, read by `leafSeries`. */
    bytes: Uint8Array;
    notes: string[];
}

interface Field {
    type: string;
    count: number;
    name: string;
}

const PRIMITIVE_SIZE: Record<string, number> = {
    int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2, int32_t: 4, uint32_t: 4, int64_t: 8, uint64_t: 8, float: 4, double: 8, bool: 1, char: 1,
};

const LEVELS = ['EMERG', 'ALERT', 'CRIT', 'ERR', 'WARNING', 'NOTICE', 'INFO', 'DEBUG'];
const MAX_LEAVES = 256;
const MAX_ARRAY_LEAVES = 64;
const MAX_INDEXED = 6_000_000;
const MAX_LOGS = 5000;

const ascii = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

function parseFormat(text: string): Field[] {
    const fields: Field[] = [];
    for (const part of text.split(';')) {
        const t = part.trim();
        if (!t) continue;
        const sp = t.lastIndexOf(' ');
        if (sp < 0) continue;
        const m = /^(\w+)(?:\[(\d+)\])?$/.exec(t.slice(0, sp).trim());
        if (m) fields.push({ type: m[1], count: m[2] ? Number(m[2]) : 1, name: t.slice(sp + 1) });
    }
    return fields;
}

/** The numeric fields of a format, nested messages and arrays spelled out, with their byte offsets. */
function flatten(name: string, formats: Map<string, Field[]>, memo: Map<string, number>): { leaves: UlogLeaf[]; size: number } {
    const leaves: UlogLeaf[] = [];
    const sizeOf = (fmt: string, depth: number): number => {
        const cached = memo.get(fmt);
        if (cached !== undefined) return cached;
        const fields = formats.get(fmt);
        if (!fields || depth > 8) return 0;
        let total = 0;
        for (const f of fields) total += (PRIMITIVE_SIZE[f.type] ?? sizeOf(f.type, depth + 1)) * f.count;
        memo.set(fmt, total);
        return total;
    };
    const walk = (fmt: string, base: number, prefix: string, depth: number) => {
        const fields = formats.get(fmt);
        if (!fields || depth > 8) return;
        let off = base;
        for (const f of fields) {
            const prim = PRIMITIVE_SIZE[f.type];
            const size = prim ?? sizeOf(f.type, depth + 1);
            for (let i = 0; i < f.count && leaves.length < MAX_LEAVES; i++) {
                const path = `${prefix}${f.name}${f.count > 1 ? `[${i}]` : ''}`;
                if (prim !== undefined) {
                    if (f.type !== 'char' && !f.name.startsWith('_padding') && i < MAX_ARRAY_LEAVES) leaves.push({ path, type: f.type, offset: off });
                } else walk(f.type, off, `${path}.`, depth + 1);
                off += size;
            }
        }
    };
    walk(name, 0, '', 0);
    return { leaves, size: sizeOf(name, 0) };
}

export function parseUlog(bytes: Uint8Array, truncated: boolean): UlogDoc {
    if (bytes.length < 16 || ascii(bytes.subarray(0, 4)) !== 'ULog') throw new EmbeddedError('notUlog');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = bytes[7];
    const startUs = Number(dv.getBigUint64(8, true));
    const formats = new Map<string, Field[]>();
    const subs = new Map<number, UlogTopic>();
    const topics: UlogTopic[] = [];
    const info: [string, string][] = [];
    const params: [string, string][] = [];
    const logs: UlogLog[] = [];
    const notes: string[] = [];
    let dropouts = 0, indexed = 0;
    let first = Infinity, last = 0;

    const readKeyValue = (p: number, end: number, into: [string, string][], skip: number) => {
        const keyLen = bytes[p + skip];
        const key = ascii(bytes.subarray(p + skip + 1, p + skip + 1 + keyLen));
        const vStart = p + skip + 1 + keyLen;
        const sp = key.lastIndexOf(' ');
        const type = key.slice(0, sp);
        const name = key.slice(sp + 1);
        const v = bytes.subarray(vStart, end);
        let value: string;
        if (/^char\[\d+\]$/.test(type)) value = ascii(v).replace(/\0+$/, '');
        else if (v.length < PRIMITIVE_SIZE[type.replace(/\[\d+\]$/, '')]) return;
        else {
            const vv = new DataView(bytes.buffer, bytes.byteOffset + vStart, v.length);
            switch (type) {
                case 'float': value = String(Number(vv.getFloat32(0, true).toPrecision(7))); break;
                case 'double': value = String(vv.getFloat64(0, true)); break;
                case 'int32_t': value = String(vv.getInt32(0, true)); break;
                case 'uint32_t': value = String(vv.getUint32(0, true)); break;
                case 'int16_t': value = String(vv.getInt16(0, true)); break;
                case 'uint16_t': value = String(vv.getUint16(0, true)); break;
                case 'int8_t': value = String(vv.getInt8(0)); break;
                case 'uint8_t': case 'bool': value = String(vv.getUint8(0)); break;
                case 'int64_t': value = String(vv.getBigInt64(0, true)); break;
                case 'uint64_t': value = String(vv.getBigUint64(0, true)); break;
                default: return;
            }
        }
        into.push([name, value]);
    };

    let p = 16;
    const memo = new Map<string, number>();
    while (p + 3 <= bytes.length) {
        const size = dv.getUint16(p, true);
        const type = bytes[p + 2];
        const body = p + 3;
        const end = body + size;
        if (end > bytes.length) { if (!truncated) notes.push('ulogCut'); break; }
        switch (type) {
            case 0x46: { // F
                const text = ascii(bytes.subarray(body, end));
                const colon = text.indexOf(':');
                if (colon > 0) formats.set(text.slice(0, colon), parseFormat(text.slice(colon + 1)));
                break;
            }
            case 0x49: readKeyValue(body, end, info, 0); break; // I
            case 0x4d: readKeyValue(body, end, info, 1); break; // M
            case 0x50: readKeyValue(body, end, params, 0); break; // P
            case 0x41: { // A
                const name = ascii(bytes.subarray(body + 3, end));
                const { leaves } = flatten(name, formats, memo);
                const topic: UlogTopic = { name, multiId: bytes[body], count: 0, offsets: [], leaves };
                subs.set(dv.getUint16(body + 1, true), topic);
                topics.push(topic);
                break;
            }
            case 0x44: { // D
                const topic = subs.get(dv.getUint16(body, true));
                if (topic && indexed < MAX_INDEXED) {
                    topic.offsets.push(body + 2);
                    topic.count++;
                    indexed++;
                    if (size >= 10) {
                        const ts = Number(dv.getBigUint64(body + 2, true));
                        if (ts < first) first = ts;
                        if (ts > last) last = ts;
                    }
                }
                break;
            }
            case 0x4c: // L
                if (logs.length < MAX_LOGS && size >= 9) {
                    const lv = bytes[body];
                    logs.push({ t: (Number(dv.getBigUint64(body + 1, true)) - startUs) / 1e6, level: LEVELS[lv >= 48 ? lv - 48 : lv] ?? String(lv), text: ascii(bytes.subarray(body + 9, end)) });
                }
                break;
            case 0x43: // C
                if (logs.length < MAX_LOGS && size >= 11) {
                    const lv = bytes[body];
                    logs.push({ t: (Number(dv.getBigUint64(body + 3, true)) - startUs) / 1e6, level: LEVELS[lv >= 48 ? lv - 48 : lv] ?? String(lv), text: ascii(bytes.subarray(body + 11, end)) });
                }
                break;
            case 0x4f: dropouts++; break; // O
            default: break;
        }
        p = end;
    }
    if (indexed >= MAX_INDEXED) notes.push('ulogIndexCapped');
    if (truncated) notes.push('headOnly');
    return {
        version, durationS: Number.isFinite(first) ? Math.max(0, (last - Math.min(first, startUs)) / 1e6) : 0,
        info, params, logs, topics: topics.filter(t => t.count > 0).sort((a, b) => a.name.localeCompare(b.name) || a.multiId - b.multiId),
        dropouts, bytes, notes,
    };
}

/** One field of a topic over time: seconds from the log's start, and the value. */
export function leafSeries(doc: UlogDoc, topic: UlogTopic, leaf: UlogLeaf): { x: Float64Array; y: Float64Array } {
    const n = topic.offsets.length;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const dv = new DataView(doc.bytes.buffer, doc.bytes.byteOffset, doc.bytes.byteLength);
    const t0 = dv.getBigUint64(8, true);
    for (let i = 0; i < n; i++) {
        const o = topic.offsets[i];
        x[i] = Number(dv.getBigUint64(o, true) - t0) / 1e6;
        const f = o + leaf.offset;
        switch (leaf.type) {
            case 'float': y[i] = dv.getFloat32(f, true); break;
            case 'double': y[i] = dv.getFloat64(f, true); break;
            case 'int8_t': y[i] = dv.getInt8(f); break;
            case 'uint8_t': case 'bool': y[i] = dv.getUint8(f); break;
            case 'int16_t': y[i] = dv.getInt16(f, true); break;
            case 'uint16_t': y[i] = dv.getUint16(f, true); break;
            case 'int32_t': y[i] = dv.getInt32(f, true); break;
            case 'uint32_t': y[i] = dv.getUint32(f, true); break;
            case 'int64_t': y[i] = Number(dv.getBigInt64(f, true)); break;
            case 'uint64_t': y[i] = Number(dv.getBigUint64(f, true)); break;
            default: y[i] = NaN;
        }
    }
    return { x, y };
}

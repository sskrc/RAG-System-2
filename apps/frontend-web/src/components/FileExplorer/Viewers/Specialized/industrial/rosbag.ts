// ROS 1 bag (.bag, format 2.0): the topics, their types, message counts and time span, read
// from the index at the end of the file (connection and chunk-info records), so the messages
// themselves (which are in compressed chunks) are never read.

import { IndustrialError, latin1, makeTable, type IndustrialDoc, type InfoRow } from './types';

const MAGIC = '#ROSBAG V2.0\n';

const OP_BAG_HEADER = 0x03;
const OP_CONNECTION = 0x07;
const OP_CHUNK_INFO = 0x06;

interface BagRecord {
    op: number;
    fields: Map<string, Uint8Array>;
    data: Uint8Array;
}

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 4294967296;

/** `name=value` fields of a record header or of a connection's data. */
function readFields(b: Uint8Array): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    let o = 0;
    while (o + 4 <= b.length) {
        const n = u32(b, o);
        o += 4;
        if (n > b.length - o) break;
        const field = b.subarray(o, o + n);
        const eq = field.indexOf(0x3d);
        if (eq > 0) out.set(latin1(field, 0, eq), field.subarray(eq + 1));
        o += n;
    }
    return out;
}

function readRecords(b: Uint8Array, start: number, limit = 200000): BagRecord[] {
    const out: BagRecord[] = [];
    let o = start;
    while (o + 8 <= b.length && out.length < limit) {
        const hl = u32(b, o);
        if (hl > b.length - o - 8) break;
        const fields = readFields(b.subarray(o + 4, o + 4 + hl));
        const dl = u32(b, o + 4 + hl);
        const dataStart = o + 8 + hl;
        if (dl > b.length - dataStart) break;
        out.push({ op: fields.get('op')?.[0] ?? -1, fields, data: b.subarray(dataStart, dataStart + dl) });
        o = dataStart + dl;
    }
    return out;
}

/** Where the index starts (0 when the bag was never indexed), from the bag header record at the start. */
export function bagIndexPosition(head: Uint8Array): number {
    if (latin1(head, 0, MAGIC.length) !== MAGIC) throw new IndustrialError('FORMAT', 'not a ROS 1 bag (format 2.0)');
    const rec = readRecords(head, MAGIC.length, 1)[0];
    if (!rec || rec.op !== OP_BAG_HEADER) throw new IndustrialError('FORMAT', 'no bag header');
    const pos = rec.fields.get('index_pos');
    return pos && pos.length >= 8 ? u64(pos, 0) : 0;
}

const stamp = (b: Uint8Array | undefined): number => (b && b.length >= 8 ? u32(b, 0) + u32(b, 4) / 1e9 : NaN);

const iso = (t: number): string => (Number.isFinite(t) ? new Date(t * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '');

/** `index` holds the file from `bagIndexPosition(head)` to its end. */
export function parseBag(head: Uint8Array, index: Uint8Array | null, total: number | null): IndustrialDoc {
    const headerRec = readRecords(head, MAGIC.length, 1)[0];
    const records = index ? readRecords(index, 0) : [];
    interface Conn { id: number; topic: string; type: string; md5: string; definition: string; callerid: string; latching: string }
    const conns = new Map<number, Conn>();
    const counts = new Map<number, number>();
    const chunks: string[][] = [];
    let start = Infinity;
    let end = -Infinity;
    let messages = 0;
    for (const r of records) {
        if (r.op === OP_CONNECTION) {
            const id = r.fields.get('conn') ? u32(r.fields.get('conn')!, 0) : -1;
            const data = readFields(r.data);
            const text = (k: string) => (data.get(k) ? latin1(data.get(k)!) : '');
            conns.set(id, {
                id, topic: r.fields.get('topic') ? latin1(r.fields.get('topic')!) : text('topic'),
                type: text('type'), md5: text('md5sum'), definition: text('message_definition'), callerid: text('callerid'), latching: text('latching'),
            });
        } else if (r.op === OP_CHUNK_INFO) {
            const s = stamp(r.fields.get('start_time'));
            const e = stamp(r.fields.get('end_time'));
            const n = r.fields.get('count') ? u32(r.fields.get('count')!, 0) : 0;
            start = Math.min(start, s);
            end = Math.max(end, e);
            let chunkMessages = 0;
            for (let o = 0; o + 8 <= r.data.length && o / 8 < n; o += 8) {
                const conn = u32(r.data, o);
                const c = u32(r.data, o + 4);
                counts.set(conn, (counts.get(conn) ?? 0) + c);
                chunkMessages += c;
            }
            messages += chunkMessages;
            if (chunks.length < 3000) chunks.push([String(r.fields.get('chunk_pos') ? u64(r.fields.get('chunk_pos')!, 0) : ''), iso(s), iso(e), String(chunkMessages)]);
        }
    }
    const duration = end - start;
    const info: InfoRow[] = [
        ['format', 'ROS bag 2.0'],
        ['size', total !== null ? `${total}` : ''],
        ['connections', String(headerRec?.fields.get('conn_count') ? u32(headerRec.fields.get('conn_count')!, 0) : conns.size)],
        ['chunks', String(headerRec?.fields.get('chunk_count') ? u32(headerRec.fields.get('chunk_count')!, 0) : chunks.length)],
        ['messages', String(messages)],
        ['start', iso(start)],
        ['end', iso(end)],
        ['duration', Number.isFinite(duration) ? `${duration.toFixed(2)} s` : ''],
    ];
    const list = [...conns.values()].sort((a, b) => a.topic.localeCompare(b.topic));
    const rows = list.map(c => {
        const n = counts.get(c.id) ?? 0;
        return [c.topic, c.type, String(n), duration > 0 && n > 1 ? (n / duration).toFixed(2) : '', c.callerid, c.md5];
    });
    const types = new Map<string, Conn>();
    for (const c of list) if (c.type && !types.has(c.type)) types.set(c.type, c);
    const notes: string[] = [];
    if (!index) notes.push('bagUnindexed');
    else if (!conns.size) notes.push('bagNoConnections');
    const tables = [
        makeTable('topics', ['topic', 'type', 'messages', 'hz', 'callerid', 'md5'], rows),
        makeTable('messageTypes', ['type', 'definition'], [...types.values()].map(c => [c.type, c.definition.split('\n').filter(l => l.trim() && !l.startsWith('====')).slice(0, 40).join('\n')])),
        makeTable('chunkTable', ['position', 'start', 'end', 'messages'], chunks),
    ].filter(t => t.total > 0);
    return { format: 'ROS bag', title: 'bag', info: info.filter(r => r[1]), scenes: [], tables, notes };
}

/**
 * MCAP (the robotics log container): channels, schemas, message counts and the time range.
 *
 * A finished file ends with a summary section (schemas, channels, statistics) that the footer points at, so the
 * file is read from its end by ranges: no chunk is decompressed and an lz4 file gets its counts as well. A file
 * with no summary (a log that was cut off) is scanned from the start instead, which reads it whole; its zstd
 * chunks are expanded with fzstd, and lz4 chunks are counted as unread.
 */
import { decompress } from 'fzstd';
import { Cursor, type ByteSource } from './byteSource';

export interface McapChannel {
    id: number;
    topic: string;
    messageEncoding: string;
    schemaName: string;
    schemaEncoding: string;
    count: number | null;
}

export interface McapInfo {
    profile: string;
    library: string;
    channels: McapChannel[];
    messageCount: number | null;
    /** Nanoseconds since the epoch (or since the start, for a robot's own clock). */
    start: bigint | null;
    end: bigint | null;
    chunks: number | null;
    attachments: number | null;
    metadata: number | null;
    /** How the numbers were found. */
    source: 'summary' | 'scan';
    /** Chunks the scan could not read (lz4). */
    unreadChunks: number;
}

/** Whole files read for the scan are capped here. */
const MCAP_SCAN_LIMIT = 96 * 1024 * 1024;

const MAGIC = [0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a];
const FOOTER_RECORD = 1 + 8 + 20;
const SUMMARY_LIMIT = 32 * 1024 * 1024;

const hasMagic = (b: Uint8Array, at = 0) => MAGIC.every((v, i) => b[at + i] === v);

interface Draft {
    schemas: Map<number, { name: string; encoding: string }>;
    channels: Map<number, { topic: string; encoding: string; schemaId: number }>;
    counts: Map<number, number>;
    stats: { messages?: number; start?: bigint; end?: bigint; chunks?: number; attachments?: number; metadata?: number };
    chunkTimes: { start?: bigint; end?: bigint };
    chunkCount: number;
    unread: number;
    profile: string;
    library: string;
}

const newDraft = (): Draft => ({ schemas: new Map(), channels: new Map(), counts: new Map(), stats: {}, chunkTimes: {}, chunkCount: 0, unread: 0, profile: '', library: '' });

/** One record's body into the draft (schema, channel, statistics, chunk index, header). Messages are counted by the caller. */
function record(d: Draft, op: number, body: Uint8Array): void {
    const c = new Cursor(body);
    if (op === 0x01) { d.profile = c.str(); d.library = c.str(); return; }
    if (op === 0x03) {
        const id = c.u16();
        d.schemas.set(id, { name: c.str(), encoding: c.str() });
    } else if (op === 0x04) {
        const id = c.u16();
        const schemaId = c.u16();
        d.channels.set(id, { topic: c.str(), encoding: c.str(), schemaId });
    } else if (op === 0x0b) {
        d.stats.messages = c.len64();
        c.u16(); c.u32();
        d.stats.attachments = c.u32();
        d.stats.metadata = c.u32();
        d.stats.chunks = c.u32();
        d.stats.start = c.u64();
        d.stats.end = c.u64();
        const n = c.u32();
        const end = c.pos + n;
        while (c.pos + 10 <= end) d.counts.set(c.u16(), c.len64());
    } else if (op === 0x08) {
        const start = c.u64();
        const end = c.u64();
        d.chunkCount++;
        if (d.chunkTimes.start === undefined || start < d.chunkTimes.start) d.chunkTimes.start = start;
        if (d.chunkTimes.end === undefined || end > d.chunkTimes.end) d.chunkTimes.end = end;
    }
}

function walk(bytes: Uint8Array, visit: (op: number, body: Uint8Array) => void): void {
    const c = new Cursor(bytes);
    while (c.left >= 9) {
        const op = c.u8();
        const n = c.len64();
        if (n > c.left) return;
        visit(op, c.take(n));
    }
}

const finish = (d: Draft, source: McapInfo['source']): McapInfo => ({
    profile: d.profile,
    library: d.library,
    channels: [...d.channels.entries()].map(([id, ch]) => ({
        id,
        topic: ch.topic,
        messageEncoding: ch.encoding,
        schemaName: d.schemas.get(ch.schemaId)?.name ?? '',
        schemaEncoding: d.schemas.get(ch.schemaId)?.encoding ?? '',
        count: d.counts.get(id) ?? null,
    })),
    messageCount: d.stats.messages ?? (d.counts.size ? [...d.counts.values()].reduce((a, b) => a + b, 0) : null),
    start: d.stats.start ?? d.chunkTimes.start ?? null,
    end: d.stats.end ?? d.chunkTimes.end ?? null,
    chunks: d.stats.chunks ?? (d.chunkCount || null),
    attachments: d.stats.attachments ?? null,
    metadata: d.stats.metadata ?? null,
    source,
    unreadChunks: d.unread,
});

/** The scan: every record from the start, expanding zstd chunks and counting messages per channel. */
function scan(bytes: Uint8Array): McapInfo {
    const d = newDraft();
    const onMessage = (body: Uint8Array) => {
        const c = new Cursor(body);
        const ch = c.u16();
        c.u32();
        const t = c.u64();
        d.counts.set(ch, (d.counts.get(ch) ?? 0) + 1);
        d.stats.messages = (d.stats.messages ?? 0) + 1;
        if (d.stats.start === undefined || t < d.stats.start) d.stats.start = t;
        if (d.stats.end === undefined || t > d.stats.end) d.stats.end = t;
    };
    const inner = (op: number, body: Uint8Array) => (op === 0x05 ? onMessage(body) : record(d, op, body));
    walk(bytes.subarray(8), (op, body) => {
        if (op === 0x05) { onMessage(body); return; }
        if (op === 0x0b || op === 0x08) return; // a statistics or index record of a summary found while scanning
        if (op !== 0x06) { record(d, op, body); return; }
        d.chunkCount++;
        const c = new Cursor(body);
        c.u64(); c.u64();
        const size = c.len64();
        c.u32();
        const compression = c.str();
        const stored = c.take(c.len64());
        let records: Uint8Array | null = null;
        if (compression === '') records = stored;
        else if (compression === 'zstd') {
            try { records = decompress(stored, new Uint8Array(Math.min(size, MCAP_SCAN_LIMIT))); } catch { records = null; }
        }
        if (records) walk(records, inner); else d.unread++;
    });
    d.stats.chunks = d.chunkCount;
    return finish(d, 'scan');
}

/** Reads the summary, or scans the file when it has none. Throws `Error('format')` when it is not MCAP. */
export async function readMcap(source: ByteSource, forceScan = false): Promise<McapInfo> {
    if (source.size < 8 + FOOTER_RECORD + 8) throw new Error('format');
    const head = await source.read(0, Math.min(source.size, 4096));
    if (!hasMagic(head)) throw new Error('format');
    const tail = await source.read(source.size - 8 - FOOTER_RECORD, source.size);
    let summaryStart = 0;
    if (hasMagic(tail, FOOTER_RECORD) && tail[0] === 0x02) {
        const c = new Cursor(tail, 9);
        summaryStart = c.len64();
    }
    if (!forceScan && summaryStart > 0 && summaryStart < source.size) {
        const end = source.size - 8 - FOOTER_RECORD;
        if (end - summaryStart <= SUMMARY_LIMIT) {
            const d = newDraft();
            walk(head.subarray(8), (op, body) => { if (op === 0x01) record(d, op, body); });
            walk(await source.read(summaryStart, end), (op, body) => record(d, op, body));
            return finish(d, 'summary');
        }
    }
    if (source.size > MCAP_SCAN_LIMIT) throw new Error('large');
    return scan(await source.read(0, source.size));
}

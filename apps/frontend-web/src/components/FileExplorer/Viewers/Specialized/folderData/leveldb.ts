import type { FolderReader } from '../../Common/useFolderReader';
import { snappyDecode } from './snappy';

// A LevelDB or RocksDB folder: sorted tables (`*.ldb`, `*.sst`), the write-ahead
// log (`*.log`, records not yet moved into a table) and a MANIFEST. The key
// and value lists come from the tables and the log, the newest write of each
// key winning (its sequence number, the 8-byte tail of an internal key).
// Blocks packed with Snappy are unpacked here; zlib, LZ4 and Zstandard blocks are
// counted and named, not read. A table's data blocks use shared-prefix keys
// and a restart array. Chrome's stores (IndexedDB, Local Storage) are LevelDB
// with their own comparator, so their keys are shown in byte order.

export class LevelDbError extends Error {
    constructor(readonly code: string) {
        super(code);
        this.name = 'LevelDbError';
    }
}

export interface KvEntry {
    key: Uint8Array;
    /** The first bytes of the value. */
    value: Uint8Array;
    valueSize: number;
    seq: number;
    /** The file the winning write came from. */
    source: string;
}

export interface KvFile {
    name: string;
    size: number;
    kind: 'table' | 'log' | 'manifest' | 'other';
    /** Entries the file contributed (tables and the log). */
    entries: number;
    /** Why a table or log was not (fully) read: an i18n key suffix. */
    note?: string;
    level?: number;
}

export interface KvStore {
    engine: 'leveldb' | 'rocksdb';
    comparator: string;
    entries: KvEntry[];
    /** Live keys before the entry list was cut. */
    totalKeys: number;
    deletedKeys: number;
    files: KvFile[];
    /** Compression codecs of blocks that could not be read. */
    skippedCodecs: string[];
    truncated: boolean;
}

const VALUE_KEEP = 4096;
const ENTRIES_MAX = 400_000;
const TABLE_BYTES_MAX = 96 * 1024 * 1024;
const LEVELDB_MAGIC = [0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb];
const ROCKSDB_MAGIC = [0xf7, 0xcf, 0xf4, 0x85, 0xb7, 0x41, 0xe2, 0x88];
const CODEC_NAMES: Record<number, string> = { 2: 'zlib', 3: 'bzip2', 4: 'lz4', 5: 'lz4hc', 6: 'xpress', 7: 'zstd' };

class Reader {
    pos: number;
    constructor(readonly b: Uint8Array, pos = 0) { this.pos = pos; }
    varint(): number {
        let v = 0;
        for (let shift = 0; shift < 63; shift += 7) {
            if (this.pos >= this.b.length) throw new LevelDbError('truncated');
            const c = this.b[this.pos++];
            v += (c & 0x7f) * 2 ** shift;
            if (!(c & 0x80)) return v;
        }
        throw new LevelDbError('badVarint');
    }
    bytes(n: number): Uint8Array {
        if (n < 0 || this.pos + n > this.b.length) throw new LevelDbError('truncated');
        const out = this.b.subarray(this.pos, this.pos + n);
        this.pos += n;
        return out;
    }
    get done() { return this.pos >= this.b.length; }
}

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const endsWithBytes = (b: Uint8Array, magic: number[]) => magic.every((v, i) => b[b.length - 8 + i] === v);

interface Handle { offset: number; size: number }

const readHandle = (r: Reader): Handle => ({ offset: r.varint(), size: r.varint() });

/** A block's bytes, unpacked; `null` with the codec when it cannot be. */
function blockAt(file: Uint8Array, h: Handle): { data: Uint8Array } | { codec: string } {
    if (h.offset + h.size + 1 > file.length) throw new LevelDbError('truncated');
    const raw = file.subarray(h.offset, h.offset + h.size);
    const codec = file[h.offset + h.size];
    if (codec === 0) return { data: raw };
    if (codec === 1) {
        const out = snappyDecode(raw);
        if (!out) throw new LevelDbError('badBlock');
        return { data: out };
    }
    return { codec: CODEC_NAMES[codec] ?? `codec${codec}` };
}

/** Entries of one data or index block: [key, value] with shared-prefix keys undone. */
function blockEntries(block: Uint8Array, visit: (key: Uint8Array, value: Uint8Array) => void): void {
    if (block.length < 4) throw new LevelDbError('badBlock');
    const packed = u32(block, block.length - 4);
    if (packed >>> 31) throw new LevelDbError('hashIndex');
    const restarts = packed;
    const end = block.length - 4 - restarts * 4;
    if (end < 0) throw new LevelDbError('badBlock');
    const r = new Reader(block);
    let key = new Uint8Array(0);
    while (r.pos < end) {
        const shared = r.varint(); const nonShared = r.varint(); const valueLen = r.varint();
        if (shared > key.length) throw new LevelDbError('badBlock');
        const delta = r.bytes(nonShared);
        const next = new Uint8Array(shared + nonShared);
        next.set(key.subarray(0, shared));
        next.set(delta, shared);
        key = next;
        visit(key, r.bytes(valueLen));
    }
}

interface TableFooter { index: Handle; engine: 'leveldb' | 'rocksdb' }

function readFooter(file: Uint8Array): TableFooter {
    if (file.length < 48) throw new LevelDbError('notTable');
    if (endsWithBytes(file, ROCKSDB_MAGIC)) {
        // Format version 1 and later: a checksum byte, then the two handles, 53 bytes in all.
        const r = new Reader(file, file.length - 53 + 1);
        readHandle(r);
        return { index: readHandle(r), engine: 'rocksdb' };
    }
    if (endsWithBytes(file, LEVELDB_MAGIC)) {
        const r = new Reader(file, file.length - 48);
        readHandle(r);
        return { index: readHandle(r), engine: 'leveldb' };
    }
    throw new LevelDbError('notTable');
}

/** The sequence and kind of an internal key's tail; `key` is the user key. */
function splitInternal(key: Uint8Array): { user: Uint8Array; seq: number; kind: number } | null {
    if (key.length < 8) return null;
    const t = key.length - 8;
    const lo = u32(key, t);
    const hi = u32(key, t + 4);
    return { user: key.subarray(0, t), seq: hi * 2 ** 24 + (lo >>> 8), kind: lo & 0xff };
}

type Write = { user: Uint8Array; seq: number; kind: number; value: Uint8Array; valueSize: number; source: string };

function readTable(file: Uint8Array, source: string, sink: (w: Write) => void): { engine: 'leveldb' | 'rocksdb'; codecs: string[]; count: number } {
    const footer = readFooter(file);
    const codecs: string[] = [];
    let count = 0;
    const index = blockAt(file, footer.index);
    if (!('data' in index)) return { engine: footer.engine, codecs: [index.codec], count };
    const handles: Handle[] = [];
    blockEntries(index.data, (_, value) => {
        const r = new Reader(value);
        handles.push(readHandle(r));
    });
    for (const h of handles) {
        const block = blockAt(file, h);
        if (!('data' in block)) { if (!codecs.includes(block.codec)) codecs.push(block.codec); continue; }
        blockEntries(block.data, (key, value) => {
            const parts = splitInternal(key);
            if (!parts) return;
            count += 1;
            sink({ ...parts, value: value.slice(0, VALUE_KEEP), valueSize: value.length, source });
        });
    }
    return { engine: footer.engine, codecs, count };
}

/** The records of a write-ahead log or MANIFEST: 32 KiB blocks of fragments. */
function logRecords(file: Uint8Array): Uint8Array[] {
    const records: Uint8Array[] = [];
    const BLOCK = 32768;
    let partial: Uint8Array[] = [];
    for (let blockStart = 0; blockStart < file.length; blockStart += BLOCK) {
        const blockEnd = Math.min(file.length, blockStart + BLOCK);
        let p = blockStart;
        while (p + 7 <= blockEnd) {
            const length = file[p + 4] | (file[p + 5] << 8);
            const type = file[p + 6];
            if (type === 0 && length === 0) break;
            // RocksDB's recycled-log records carry the log number after the usual header.
            const header = type >= 5 && type <= 8 ? 11 : 7;
            const kind = type >= 5 ? type - 4 : type;
            if (p + header + length > blockEnd || kind < 1 || kind > 4) { partial = []; break; }
            const body = file.subarray(p + header, p + header + length);
            p += header + length;
            if (kind === 1) { records.push(body); partial = []; }
            else if (kind === 2) partial = [body];
            else if (kind === 3) partial.push(body);
            else if (partial.length) {
                partial.push(body);
                const all = new Uint8Array(partial.reduce((n, c) => n + c.length, 0));
                let o = 0;
                for (const c of partial) { all.set(c, o); o += c.length; }
                records.push(all);
                partial = [];
            }
        }
    }
    return records;
}

function readLog(file: Uint8Array, source: string, sink: (w: Write) => void): number {
    let count = 0;
    for (const rec of logRecords(file)) {
        if (rec.length < 12) continue;
        const seq = u32(rec, 0) + u32(rec, 4) * 2 ** 32;
        const n = u32(rec, 8);
        const r = new Reader(rec, 12);
        try {
            for (let i = 0; i < n && !r.done; i += 1) {
                const tag = r.bytes(1)[0];
                if (tag === 5 || tag === 4 || tag === 6 || tag === 8) r.varint(); // column family
                const withValue = tag === 1 || tag === 5 || tag === 2 || tag === 6;
                const isDelete = tag === 0 || tag === 4 || tag === 7 || tag === 8;
                if (!withValue && !isDelete) break;
                const key = r.bytes(r.varint());
                let value: Uint8Array = new Uint8Array(0);
                let valueSize = 0;
                if (withValue) { const v = r.bytes(r.varint()); value = v.slice(0, VALUE_KEEP); valueSize = v.length; }
                sink({ user: key, seq: seq + i, kind: isDelete ? 0 : 1, value, valueSize, source });
                count += 1;
            }
        } catch (e) {
            if (!(e instanceof LevelDbError)) throw e;
        }
    }
    return count;
}

/** The comparator and the table files the MANIFEST says are live (LevelDB's edit records; RocksDB's differ and are not followed). */
function readManifest(file: Uint8Array): { comparator: string; live: Map<number, number> | null } {
    let comparator = '';
    const live = new Map<number, number>();
    let ok = true;
    const text = new TextDecoder('utf-8');
    for (const rec of logRecords(file)) {
        const r = new Reader(rec);
        try {
            while (!r.done) {
                const tag = r.varint();
                if (tag === 1) comparator = text.decode(r.bytes(r.varint()));
                else if (tag === 2 || tag === 3 || tag === 4 || tag === 9) r.varint();
                else if (tag === 5) { r.varint(); r.bytes(r.varint()); }
                else if (tag === 6) { r.varint(); live.delete(r.varint()); }
                else if (tag === 7) {
                    const level = r.varint(); const number = r.varint(); r.varint();
                    r.bytes(r.varint()); r.bytes(r.varint());
                    live.set(number, level);
                } else { ok = false; break; }
            }
        } catch {
            ok = false;
        }
        if (!ok) break;
    }
    return { comparator, live: ok && live.size > 0 ? live : null };
}

const fileNumber = (name: string): number => Number.parseInt(/^(\d+)\./.exec(name)?.[1] ?? '', 10);

export async function openKvStore(reader: FolderReader, signal: AbortSignal): Promise<KvStore> {
    const listing = (await reader.list('', signal)).filter((e) => !e.isDir);
    const tables = listing.filter((e) => /\.(ldb|sst)$/i.test(e.name));
    const logs = listing.filter((e) => /\.log$/i.test(e.name) && /^\d+\./.test(e.name));
    const manifests = listing.filter((e) => /^MANIFEST-\d+$/.test(e.name));
    if (tables.length === 0 && logs.length === 0) throw new LevelDbError('notStore');

    let comparator = '';
    let live: Map<number, number> | null = null;
    const current = (await reader.readText('CURRENT', { signal, maxBytes: 4096 }).catch(() => null))?.trim();
    const manifest = manifests.find((m) => m.name === current) ?? manifests[manifests.length - 1];
    if (manifest) {
        const bytes = await reader.readBytes(manifest.name, { signal, maxBytes: TABLE_BYTES_MAX }).catch(() => null);
        if (bytes) ({ comparator, live } = readManifest(bytes));
    }

    // Newest write per user key. The key is its bytes as latin1 text, which keeps them apart exactly.
    const latest = new Map<string, Write>();
    let seen = 0;
    let truncated = false;
    const sink = (w: Write) => {
        seen += 1;
        const k = String.fromCharCode(...w.user.subarray(0, 4096));
        const old = latest.get(k);
        if (!old || w.seq >= old.seq) {
            if (!old && latest.size >= ENTRIES_MAX) { truncated = true; return; }
            latest.set(k, w);
        }
    };

    const files: KvFile[] = [];
    const skippedCodecs: string[] = [];
    let engine: 'leveldb' | 'rocksdb' = tables.some((t) => /\.sst$/i.test(t.name)) && listing.some((e) => /^OPTIONS-/.test(e.name)) ? 'rocksdb' : 'leveldb';
    const ordered = [...tables].sort((a, b) => fileNumber(a.name) - fileNumber(b.name));
    for (const t of ordered) {
        const entry: KvFile = { name: t.name, size: t.size, kind: 'table', entries: 0 };
        const level = live?.get(fileNumber(t.name));
        if (level !== undefined) entry.level = level;
        files.push(entry);
        if (live && level === undefined) { entry.note = 'obsolete'; continue; }
        try {
            const bytes = await reader.readBytes(t.name, { signal, maxBytes: TABLE_BYTES_MAX });
            if (!bytes) { entry.note = 'unreadable'; continue; }
            const r = readTable(bytes, t.name, sink);
            engine = r.engine === 'rocksdb' ? 'rocksdb' : engine;
            entry.entries = r.count;
            for (const c of r.codecs) { if (!skippedCodecs.includes(c)) skippedCodecs.push(c); }
            if (r.codecs.length) entry.note = 'codec';
        } catch (e) {
            if (signal.aborted) throw e;
            entry.note = e instanceof LevelDbError ? e.code : 'tooLarge';
        }
    }
    for (const l of [...logs].sort((a, b) => fileNumber(a.name) - fileNumber(b.name))) {
        const entry: KvFile = { name: l.name, size: l.size, kind: 'log', entries: 0 };
        files.push(entry);
        const bytes = await reader.readBytes(l.name, { signal, maxBytes: TABLE_BYTES_MAX }).catch(() => null);
        if (!bytes) { entry.note = 'unreadable'; continue; }
        entry.entries = readLog(bytes, l.name, sink);
    }
    for (const e of listing) {
        if (!files.some((f) => f.name === e.name)) files.push({ name: e.name, size: e.size, kind: /^MANIFEST-/.test(e.name) ? 'manifest' : 'other', entries: 0 });
    }

    const entries: KvEntry[] = [];
    let deleted = 0;
    for (const w of latest.values()) {
        if (w.kind === 0) { deleted += 1; continue; }
        entries.push({ key: w.user, value: w.value, valueSize: w.valueSize, seq: w.seq, source: w.source });
    }
    // A comparator the tables were not sorted by (Chrome's idb_cmp1) is still shown in byte order.
    entries.sort((a, b) => {
        const n = Math.min(a.key.length, b.key.length);
        for (let i = 0; i < n; i += 1) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
        return a.key.length - b.key.length;
    });
    if (seen === 0 && skippedCodecs.length === 0) throw new LevelDbError('empty');
    return { engine, comparator, entries, totalKeys: entries.length, deletedKeys: deleted, files, skippedCodecs, truncated };
}

/** A key or value as text: printable text as it is, anything else with escapes. */
export function kvText(bytes: Uint8Array, limit = 200): string {
    let out = '';
    const shown = bytes.subarray(0, limit);
    for (const b of shown) {
        if (b >= 0x20 && b < 0x7f) out += String.fromCharCode(b);
        else out += `\\x${b.toString(16).padStart(2, '0')}`;
    }
    return bytes.length > limit ? `${out}...` : out;
}

const looksUtf16 = (b: Uint8Array): boolean => {
    if (b.length < 4 || b.length % 2 !== 0) return false;
    let zeros = 0;
    for (let i = 1; i < b.length; i += 2) if (b[i] === 0) zeros += 1;
    return zeros * 2 >= b.length * 0.8;
};

/** A value for the table: text when it reads as text (UTF-8, UTF-16 as Chrome's Local Storage writes it, JSON), else hex bytes. */
export function kvValueText(bytes: Uint8Array, limit = 200): string {
    if (bytes.length === 0) return '';
    // Chrome's Local Storage: one format byte (0 UTF-16LE, 1 Latin-1) before the text.
    if (bytes[0] === 0) {
        const body = bytes.subarray(1, 1 + ((Math.min(bytes.length - 1, 4096)) & ~1));
        if (looksUtf16(body)) {
            const text = new TextDecoder('utf-16le').decode(body);
            return text.length > limit ? `${text.slice(0, limit)}...` : text;
        }
    }
    const probe = bytes[0] === 1 && bytes.length > 1 ? bytes.subarray(1, 4097) : bytes.subarray(0, 4096);
    let printable = 0;
    for (const b of probe) if ((b >= 0x20 && b < 0x7f) || b === 0x0a || b === 0x09 || b >= 0xc2) printable += 1;
    if (printable >= probe.length * 0.9) {
        const text = Array.from(new TextDecoder('utf-8').decode(probe), (ch) => { const c = ch.charCodeAt(0); return c < 0x20 && c !== 0x09 && c !== 0x0a ? '\u00b7' : ch; }).join('');
        return text.length > limit ? `${text.slice(0, limit)}...` : text;
    }
    const hex = Array.from(bytes.subarray(0, Math.floor(limit / 3)), (b) => b.toString(16).padStart(2, '0')).join(' ');
    return bytes.length > limit / 3 ? `${hex} ...` : hex;
}

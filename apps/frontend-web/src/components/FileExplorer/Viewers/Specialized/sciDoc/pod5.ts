/**
 * Oxford Nanopore POD5: the list of reads.
 *
 * A POD5 file is a signature, three Arrow IPC files (the signal table, the reads table, the run-info table)
 * and a FlatBuffers footer that says where each one is. The footer is read from the end of the file and the
 * reads table by range, so the signal (the bulk of the file, VBZ-compressed) is never fetched. Arrow's own
 * reader (`tableFromIPC`) reads the table; nothing is built from JS arrays (that path needs `new Function`).
 */
import { tableFromIPC, type Table } from 'apache-arrow';
import { Cursor, type ByteSource } from './byteSource';

const SIGNATURE = [0x8b, 0x50, 0x4f, 0x44, 0x0d, 0x0a, 0x1a, 0x0a];
const MARKER = 16;
/** The reads table is read whole; a larger one is refused. */
const READS_LIMIT = 256 * 1024 * 1024;
const POD5_ROWS = 200;

const hasSignature = (b: Uint8Array, at = 0) => SIGNATURE.every((v, i) => b[at + i] === v);

interface Embedded { offset: number; length: number; contentType: number }

/** The few FlatBuffers reads the footer needs: a table's field by index. */
function field(view: DataView, table: number, index: number): number | null {
    const vtable = table - view.getInt32(table, true);
    const slot = 4 + index * 2;
    if (slot >= view.getUint16(vtable, true)) return null;
    const off = view.getUint16(vtable + slot, true);
    return off === 0 ? null : table + off;
}

function parseFooter(bytes: Uint8Array): { software: string; version: string; files: Embedded[] } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const root = view.getUint32(0, true);
    const text = (pos: number | null) => {
        if (pos === null) return '';
        const at = pos + view.getUint32(pos, true);
        return new TextDecoder().decode(bytes.subarray(at + 4, at + 4 + view.getUint32(at, true)));
    };
    const contents = field(view, root, 3);
    const files: Embedded[] = [];
    if (contents !== null) {
        const vec = contents + view.getUint32(contents, true);
        const n = view.getUint32(vec, true);
        for (let i = 0; i < Math.min(n, 16); i++) {
            const slot = vec + 4 + i * 4;
            const t = slot + view.getUint32(slot, true);
            const off = field(view, t, 0);
            const len = field(view, t, 1);
            const kind = field(view, t, 3);
            if (off === null || len === null) continue;
            files.push({ offset: Number(view.getBigInt64(off, true)), length: Number(view.getBigInt64(len, true)), contentType: kind === null ? 0 : view.getInt8(kind) });
        }
    }
    return { software: text(field(view, root, 1)), version: text(field(view, root, 2)), files };
}

export interface Pod5Info {
    software: string;
    version: string;
    totalReads: number;
    columns: string[];
    rows: string[][];
}

const hex = (b: Uint8Array) => {
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return b.length === 16 ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : h;
};

const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    if (v instanceof Uint8Array) return hex(v);
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
    if (typeof v === 'object') return '…';
    return String(v);
};

/** Columns worth showing, in this order, if the file has them. */
const WANTED = ['read_id', 'read_number', 'channel', 'well', 'num_samples', 'start', 'median_before', 'end_reason', 'pore_type', 'num_minknow_events'];

export async function readPod5(source: ByteSource): Promise<Pod5Info> {
    if (source.size < 8 + MARKER + 8 + MARKER + 8) throw new Error('format');
    const head = await source.read(0, 8);
    if (!hasSignature(head)) throw new Error('format');
    const tail = await source.read(source.size - 8 - MARKER - 8, source.size);
    if (!hasSignature(tail, 8 + MARKER)) throw new Error('format');
    const footerLength = new Cursor(tail).len64();
    const footerEnd = source.size - 8 - MARKER - 8;
    if (footerLength < 16 || footerLength > footerEnd) throw new Error('format');
    const footer = parseFooter(await source.read(footerEnd - footerLength, footerEnd));
    // content_type: 0 reads table, 1 signal table, 2 run-info table (pod5 footer.fbs)
    const reads = footer.files.find((f) => f.contentType === 0);
    if (!reads || reads.length > READS_LIMIT || reads.offset + reads.length > source.size) throw new Error('format');
    const table: Table = tableFromIPC(await source.read(reads.offset, reads.offset + reads.length));
    const columns = WANTED.filter((name) => table.getChild(name) !== null);
    const take = Math.min(table.numRows, POD5_ROWS);
    const rows = Array.from({ length: take }, (_, i) => columns.map((name) => cell(table.getChild(name)?.get(i))));
    return { software: footer.software, version: footer.version, totalReads: table.numRows, columns, rows };
}

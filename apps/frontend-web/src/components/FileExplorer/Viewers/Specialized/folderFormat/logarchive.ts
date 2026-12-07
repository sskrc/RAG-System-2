import type { PlistValue } from '../../Code/binaryPlist';
import type { FolderReader } from '../../Common/useFolderReader';
import { ForensicError, col, section, type Doc, type Row } from '../devForensic/model';
import { plistDict, readPlist } from './plist';

// A unified log archive (`x.logarchive`, a folder, from `log collect`): an
// `Info.plist`, the `.tracev3` files of the log stream under `Persist`,
// `Special`, `Signpost` and `HighVolume`, and the `uuidtext` and `dsc` string
// tables the messages' formats are looked up in. A tracev3 file is a run of
// chunks (a header, then catalogs and compressed chunk sets of log entries);
// their lengths are all that is read here. Decoding the entries needs the
// string tables and a decompressor, which is not attempted.

const STREAM_DIRS = ['Persist', 'Special', 'Signpost', 'HighVolume'];
const CHUNKS_READ = 48;
const FILES_SHOWN = 500;

const CHUNK_NAMES: Record<number, string> = {
    0x1000: 'header',
    0x600b: 'catalog',
    0x600d: 'chunkset',
    0x6001: 'firehose',
    0x6002: 'oversize',
    0x6003: 'statedump',
    0x6004: 'simpledump',
};

const scalar = (v: PlistValue | undefined): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

/** The chunk headers at the start of one tracev3 file: (offset, tag, kind, data size). */
async function chunkRows(reader: FolderReader, path: string, fileSize: number, signal: AbortSignal): Promise<Row[]> {
    const rows: Row[] = [];
    let offset = 0;
    while (rows.length < CHUNKS_READ && offset + 16 <= fileSize && !signal.aborted) {
        const head = await reader.readBytes(path, { signal, range: { start: offset, end: offset + 15 } });
        if (!head || head.length < 16) break;
        const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
        const tag = view.getUint32(0, true);
        const length = Number(view.getBigUint64(8, true));
        const name = CHUNK_NAMES[tag];
        // A tag that is none of the known ones means this is not the stream it looks like: stop rather than follow a length that is noise.
        if (!name && rows.length === 0) break;
        rows.push({ cells: [offset, `0x${tag.toString(16)}`, name ?? '', length] });
        if (length > fileSize) break;
        offset += 16 + Math.ceil(length / 8) * 8;
    }
    return rows;
}

export async function openLogarchive(reader: FolderReader, signal: AbortSignal): Promise<Doc> {
    const bytes = await reader.readBytes('Info.plist', { signal, maxBytes: 1024 * 1024 });
    const info = bytes ? plistDict(readPlist(bytes)) : null;
    if (!info) throw new ForensicError('notLogarchive');

    const files: { folder: string; name: string; size: number; mtime?: string }[] = [];
    const root = await reader.list('', signal);
    for (const entry of root) if (!entry.isDir && entry.name.endsWith('.tracev3')) files.push({ folder: '', name: entry.name, size: entry.size, mtime: entry.mtime });
    for (const dir of STREAM_DIRS) {
        if (!root.some((entry) => entry.isDir && entry.name === dir)) continue;
        for (const entry of await reader.list(dir, signal)) {
            if (!entry.isDir && entry.name.endsWith('.tracev3')) files.push({ folder: dir, name: entry.name, size: entry.size, mtime: entry.mtime });
        }
    }
    const times = files.flatMap((f) => (f.mtime ? [Date.parse(f.mtime)] : [])).filter(Number.isFinite);

    const summary: Array<[string, string]> = [];
    const version = scalar(info.OSArchiveVersion);
    if (version) summary.push(['archiveVersion', version]);
    const identifier = scalar(info.ArchiveIdentifier);
    if (identifier) summary.push(['identifier', identifier]);
    summary.push(['tracev3Files', String(files.length)], ['tracev3Bytes', String(files.reduce((sum, f) => sum + f.size, 0))]);
    if (times.length > 0) summary.push(['modifiedFrom', new Date(Math.min(...times)).toISOString()], ['modifiedTo', new Date(Math.max(...times)).toISOString()]);
    for (const dir of ['dsc', 'uuidtext', 'timesync']) if (root.some((entry) => entry.isDir && entry.name === dir)) summary.push([dir, 'yes']);

    const sorted = [...files].sort((a, b) => b.size - a.size);
    const fileRows: Row[] = sorted.slice(0, FILES_SHOWN).map((f) => ({ cells: [f.folder, f.name, f.size, f.mtime ?? ''] }));
    // The chunk layout of the largest stream file.
    const biggest = sorted[0];
    const chunks = biggest ? await chunkRows(reader, biggest.folder ? `${biggest.folder}/${biggest.name}` : biggest.name, biggest.size, signal) : [];
    const propertyRows: Row[] = Object.entries(info).flatMap(([k, v]) => (scalar(v) ? [{ cells: [k, scalar(v)] } as Row] : []));
    return {
        format: 'logarchive',
        summary,
        sections: [
            section('files', [col('folder'), col('name', { mono: true }), col('size', { num: true }), col('modified', { mono: true })], fileRows, files.length),
            section('chunks', [col('offset', { num: true }), col('tag', { mono: true }), col('kind'), col('size', { num: true })], chunks),
            section('properties', [col('key'), col('value', { mono: true })], propertyRows),
        ],
        notes: ['tracev3NotDecoded'],
    };
}

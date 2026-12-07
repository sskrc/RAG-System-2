import type { FolderReader } from '../../Common/useFolderReader';
import { col, section, type Row } from '../devForensic/model';
import { FolderDataError, type DataDoc } from './model';
import { kvText, kvValueText, openKvStore, LevelDbError } from './leveldb';

const DETAIL_BYTES = 4096;

/** A LevelDB / RocksDB folder as the viewer's summary and tables. */
export async function openKvDoc(reader: FolderReader, signal: AbortSignal): Promise<DataDoc> {
    let store;
    try {
        store = await openKvStore(reader, signal);
    } catch (e) {
        if (e instanceof LevelDbError) throw new FolderDataError(e.code === 'notStore' ? 'notKvStore' : `kv_${e.code}`);
        throw e;
    }
    const rows: Row[] = store.entries.slice(0, 5000).map((e) => ({
        cells: [kvText(e.key, 120), kvValueText(e.value, 160), e.valueSize, e.seq, e.source],
        detail: `${kvText(e.key, DETAIL_BYTES)}\n\n${kvValueText(e.value, DETAIL_BYTES)}${e.valueSize > e.value.length ? `\n\n(${e.valueSize} bytes, first ${e.value.length} kept)` : ''}`,
    }));
    const tables = store.files.filter((f) => f.kind === 'table');
    const logs = store.files.filter((f) => f.kind === 'log');
    const summary: Array<[string, string]> = [
        ['engine', store.engine],
    ];
    if (store.comparator) summary.push(['comparator', store.comparator]);
    summary.push(['keys', String(store.totalKeys)], ['deleted', String(store.deletedKeys)], ['tables', String(tables.length)], ['logs', String(logs.length)]);
    if (store.skippedCodecs.length) summary.push(['codecsSkipped', store.skippedCodecs.join(', ')]);
    const notes: string[] = [];
    if (store.skippedCodecs.length) notes.push('codecSkipped');
    if (store.truncated) notes.push('entriesCut');
    if (store.comparator && store.comparator !== 'leveldb.BytewiseComparator' && store.comparator !== 'rocksdb.BytewiseComparator') notes.push('comparatorOrder');
    const fileRows: Row[] = store.files.map((f) => ({ cells: [f.name, f.size, f.kind, f.level ?? '', f.entries || '', f.note ?? ''] }));
    return {
        format: store.engine,
        summary,
        sections: [
            section('entries', [col('key', { mono: true }), col('value', { mono: true }), col('size', { num: true }), col('seq', { num: true }), col('file', { mono: true })], rows, store.totalKeys),
            section('files', [col('name', { mono: true }), col('size', { num: true }), col('kind'), col('level', { num: true }), col('entries', { num: true }), col('note')], fileRows),
        ],
        notes,
    };
}

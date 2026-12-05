import { FormatError, asArray, asRecord, num, section, type DocModel, type TableRow } from './model';

// A V8 .heapsnapshot: the nodes grouped by constructor (or kind), with how many
// there are and how much memory they hold themselves. The retained size needs
// the dominator tree, which is left out; the self size is the node's own bytes.

export function parseHeapSnapshot(text: string): DocModel {
    let json: Record<string, unknown> | null;
    try { json = asRecord(JSON.parse(text)); } catch { throw new FormatError('json'); }
    const snap = asRecord(json?.snapshot);
    const meta = asRecord(snap?.meta);
    if (!json || !snap || !meta) throw new FormatError('notHeap');
    const fields = asArray(meta.node_fields).map(String);
    const types = asArray(asArray(meta.node_types)[0]).map(String);
    const nodes = asArray(json.nodes) as number[];
    const strings = asArray(json.strings) as string[];
    const stride = fields.length;
    const iType = fields.indexOf('type');
    const iName = fields.indexOf('name');
    const iSize = fields.indexOf('self_size');
    if (stride === 0 || iType < 0 || iName < 0 || iSize < 0) throw new FormatError('notHeap');
    const groups = new Map<string, { count: number; size: number; kind: string }>();
    let totalSize = 0;
    const count = Math.floor(nodes.length / stride);
    for (let n = 0; n < count; n++) {
        const o = n * stride;
        const kind = types[nodes[o + iType]] ?? '?';
        const size = nodes[o + iSize] ?? 0;
        totalSize += size;
        // Objects group by constructor name; everything else by its kind.
        const key = kind === 'object' || kind === 'native' ? `${kind}\u0000${strings[nodes[o + iName]] ?? ''}` : `${kind}\u0000(${kind})`;
        const g = groups.get(key);
        if (g) { g.count++; g.size += size; } else groups.set(key, { count: 1, size, kind });
    }
    const rows: TableRow[] = [...groups.entries()].sort((a, b) => b[1].size - a[1].size).map(([key, g]) => ({
        cells: [key.slice(key.indexOf('\u0000') + 1), g.kind, g.count, g.size, totalSize > 0 ? `${((g.size / totalSize) * 100).toFixed(1)}%` : ''],
    }));
    const summary: Array<[string, string]> = [
        ['nodes', String(num(snap.node_count) || count)], ['edges', String(num(snap.edge_count))], ['selfSize', String(totalSize)],
    ];
    return {
        format: 'heapsnapshot',
        summary,
        sections: [section('constructors', [{ key: 'constructor', mono: true }, { key: 'kind' }, { key: 'count', num: true }, { key: 'selfSize', num: true }, { key: 'share', num: true }], rows)],
        notes: ['heapNoRetained'],
    };
}

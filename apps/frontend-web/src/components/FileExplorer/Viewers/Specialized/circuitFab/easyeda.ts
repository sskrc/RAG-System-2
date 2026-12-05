// EasyEDA Pro projects: `.epro` is a zip of JSON documents and `.eprj` is an
// SQLite database. There is no public specification: this lists what is in the
// container and, from the project JSON, the devices; it does not draw.

import { strFromU8, unzipSync } from 'fflate';
import { CircuitError, makeTable, type CircuitDoc } from './model';
import { formatBytes } from './text';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const SQLITE_MAGIC = 'SQLite format 3\0';

/** `.epro` is a zip (zsh also uses the extension for generated C headers), `.eprj` an SQLite file. */
export function looksLikeEasyedaProject(head: Uint8Array, filename: string): boolean {
    if (/\.eprj$/i.test(filename)) return new TextDecoder('latin1').decode(head.subarray(0, 16)) === SQLITE_MAGIC;
    return ZIP_MAGIC.every((b, i) => head[i] === b);
}

const MAX_JSON_BYTES = 8 * 1024 * 1024;

function summarise(name: string, text: string, kinds: Map<string, number>, deviceRows: string[][]): void {
    // A document is JSON, or one JSON array per line whose first item names the record.
    try {
        const json = JSON.parse(text) as Record<string, unknown>;
        const devices = json.devices;
        if (devices && typeof devices === 'object') {
            for (const d of Object.values(devices as Record<string, Record<string, unknown>>)) {
                const a = (d.attributes ?? {}) as Record<string, unknown>;
                deviceRows.push([String(d.title ?? a.Name ?? ''), String(a.Designator ?? ''), String(a.Value ?? ''), String(a.Footprint ?? '')]);
            }
        }
        kinds.set(`${name} (JSON)`, Object.keys(json).length);
        return;
    } catch { /* not one JSON value */ }
    for (const line of text.split('\n')) {
        if (!line.startsWith('[')) continue;
        const m = /^\["([A-Za-z_]+)"/.exec(line);
        if (m) kinds.set(`${name}: ${m[1]}`, (kinds.get(`${name}: ${m[1]}`) ?? 0) + 1);
    }
}

export function parseEasyeda(filename: string, bytes: Uint8Array): CircuitDoc {
    if (/\.eprj$/i.test(filename)) {
        if (new TextDecoder('latin1').decode(bytes.subarray(0, 16)) !== SQLITE_MAGIC) throw new CircuitError('FORMAT', 'not SQLite');
        const pageSize = (bytes[16] << 8) | bytes[17];
        // The schema is text on the first page.
        const page = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, pageSize === 1 ? 65536 : pageSize || 4096)));
        const tables = [...page.matchAll(/CREATE TABLE\s+["`[]?(\w+)/g)].map(m => [m[1]]);
        return {
            format: 'EasyEDA project (SQLite)', info: [['pageSize', String(pageSize === 1 ? 65536 : pageSize)], ['size', formatBytes(bytes.length)], ['tables', String(tables.length)]],
            views: [], tables: [makeTable('sqliteTables', ['name'], tables)].filter(t => t.total > 0), text: '', notes: ['NODRAW'],
        };
    }
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, { filter: f => f.originalSize <= MAX_JSON_BYTES });
    } catch { throw new CircuitError('ZIP', 'not a zip archive'); }
    const entries = Object.entries(files);
    if (entries.length === 0) throw new CircuitError('EMPTY', 'empty archive');
    const kinds = new Map<string, number>();
    const devices: string[][] = [];
    for (const [name, data] of entries.slice(0, 200)) {
        if (data.length > 0) summarise(name, strFromU8(data), kinds, devices);
    }
    return {
        format: 'EasyEDA project (zip)',
        info: [['entries', String(entries.length)], ['size', formatBytes(bytes.length)], ['devices', String(devices.length)]],
        views: [],
        tables: [
            makeTable('devices', ['name', 'designator', 'value', 'footprint'], devices),
            makeTable('archiveEntries', ['name', 'size'], entries.map(([n, d]) => [n, formatBytes(d.length)])),
            makeTable('records', ['record', 'count'], [...kinds.entries()].map(([k, v]) => [k, String(v)]), [1]),
        ].filter(t => t.total > 0),
        text: '',
        notes: ['NODRAW'],
    };
}

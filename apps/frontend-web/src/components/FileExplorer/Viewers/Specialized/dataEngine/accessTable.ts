import MDBReader from 'mdb-reader';
import { Buffer } from 'buffer';
import { DataEngineError } from './tableSource';
import type { GridCell, GridPage, TableEntry, TableSource } from './tableSource';

/**
 * Microsoft Access (`.mdb` Jet 3/4, `.accdb` ACE) and Enterprise Architect's `.eap` (a Jet file) through mdb-reader.
 * The package needs Node's `Buffer` and `process` globals; the app's `src/shims/node-shims.ts` (imported by main.tsx) sets them.
 */

const TEXT_LIMIT = 2000;

function accessCell(value: unknown): GridCell {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value.length > TEXT_LIMIT ? `${value.slice(0, TEXT_LIMIT)}...` : value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    if (value instanceof Uint8Array) return `<${value.length} bytes>`;
    if (Array.isArray(value)) {
        // A multi-value or attachment column: the attachments' file names.
        return value.map((item) => (typeof item === 'object' && item !== null && 'name' in item ? String((item as { name: unknown }).name) : String(item))).join(', ');
    }
    return String(value);
}

export function openAccess(bytes: Uint8Array, password: string | undefined): TableSource {
    let reader: MDBReader;
    try {
        reader = new MDBReader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), password ? { password } : undefined);
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (/password/i.test(message)) throw new DataEngineError('password');
        throw new DataEngineError('notDatabase', message);
    }
    const entries = (names: string[], group: TableEntry['group']): TableEntry[] => names.map((name) => ({ id: name, label: name, group }));
    const user = reader.getTableNames({ normalTables: true, systemTables: false, linkedTables: false });
    const system = reader.getTableNames({ normalTables: false, systemTables: true, linkedTables: false });
    const created = reader.getCreationDate();
    const meta: Array<[string, string]> = [['tables', String(user.length)]];
    if (created && !Number.isNaN(created.getTime())) meta.push(['created', created.toISOString().slice(0, 10)]);
    return {
        tables: [...entries(user, 'table'), ...entries(system, 'system')],
        meta,
        async readPage(id, offset, limit): Promise<GridPage> {
            const table = reader.getTable(id);
            const columns = table.getColumns().map((c) => ({ name: c.name, type: c.type }));
            const data = table.getData({ rowOffset: offset, rowLimit: limit });
            const rows = data.map((row) => columns.map((c) => accessCell(row[c.name])));
            return { columns, rows, total: table.rowCount };
        },
        close() {},
    };
}

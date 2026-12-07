import { tableFromIPC } from 'apache-arrow';
import type { Table } from 'apache-arrow';
import { arrowCell, arrowTypeLabel } from './formatArrow';
import { DataEngineError } from './tableSource';
import type { GridPage, TableSource } from './tableSource';

/**
 * Arrow IPC (`.arrow` file format, `.arrows` stream format) and Feather v2 (the same bytes as the file format).
 * `tableFromIPC` only reads: apache-arrow's builders (`vectorFromArray`, `tableFromJSON`) build a function with
 * `new Function` and the page's policy refuses that, so nothing here builds a vector.
 */

const FEATHER_V1 = [0x46, 0x45, 0x41, 0x31]; // "FEA1"
const META_VALUE_LIMIT = 200;

function readIpc(bytes: Uint8Array): Table {
    if (FEATHER_V1.every((b, i) => bytes[i] === b)) throw new DataEngineError('feather1');
    try {
        return tableFromIPC(bytes);
    } catch (e) {
        throw new DataEngineError('notArrow', e instanceof Error ? e.message : String(e));
    }
}

export function openArrow(bytes: Uint8Array, name: string): TableSource {
    const table = readIpc(bytes);
    const fields = table.schema.fields;
    const columns = fields.map((f) => ({ name: f.name, type: arrowTypeLabel(f.type) }));
    const meta: Array<[string, string]> = [
        ['rows', String(table.numRows)],
        ['columns', String(fields.length)],
        ['batches', String(table.batches.length)],
    ];
    for (const [key, value] of table.schema.metadata) {
        meta.push([`meta:${key}`, value.length > META_VALUE_LIMIT ? `${value.slice(0, META_VALUE_LIMIT)}...` : value]);
        if (meta.length > 20) break;
    }
    return {
        tables: [{ id: 'table', label: name, group: 'table', columnCount: fields.length }],
        meta,
        async readPage(_id, offset, limit): Promise<GridPage> {
            const end = Math.min(table.numRows, offset + limit);
            const vectors = fields.map((_f, j) => table.getChildAt(j));
            const rows = [];
            for (let i = offset; i < end; i++) {
                rows.push(fields.map((f, j) => arrowCell(f.type, vectors[j]?.get(i))));
            }
            return { columns, rows, total: table.numRows };
        },
        close() {},
    };
}

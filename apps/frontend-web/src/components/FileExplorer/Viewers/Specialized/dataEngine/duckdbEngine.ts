import * as duck from '@duckdb/duckdb-wasm';
import type { Table } from 'apache-arrow';
import { arrowCell, arrowTypeLabel } from './formatArrow';
import { apiFetchOptional } from '../../../../../lib/api';
import { DataEngineError } from './tableSource';
import type { GridCell, GridColumn, GridPage, QueryResult, TableEntry, TableSource } from './tableSource';

/**
 * A DuckDB database file, read only, in DuckDB-Wasm.
 *
 * The runtime is not in git (34 MB): `public/libs/duckdb/` is filled from a bundle, and a server without it
 * says so (`missingRuntime`) instead of failing in the worker. The file is handed over as a buffer, attached
 * with `READ_ONLY`, and then external access is switched off: a query cannot reach another file or a URL, nor
 * load an extension, and the setting cannot be turned back on (checked: DuckDB refuses to change it once the
 * database is running).
 *
 * The page never runs a query on Arrow built in JS: results are decoded with `Table.getChildAt(j).get(i)` only.
 * DuckDB-Wasm's Arrow export does not know every DuckDB type (TIME_NS, for one, fails the whole query), so the
 * table view casts every column that is not a plain scalar to VARCHAR and lets DuckDB write it.
 */

const WORKER_URL = '/libs/duckdb/duckdb-browser-eh.worker.js';
const WASM_URL = '/libs/duckdb/duckdb-eh.wasm';
const FILE_NAME = 'preview.duckdb';
const DB = 'src';

/** DuckDB types whose Arrow form the viewer decodes as they are. Everything else is cast to VARCHAR. */
const PLAIN_TYPE = /^(BOOLEAN|TINYINT|SMALLINT|INTEGER|BIGINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|VARCHAR|DATE|TIMESTAMP|BLOB|DECIMAL\(\d+,\s*\d+\))$/;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteString = (text: string) => `'${text.replace(/'/g, "''")}'`;

/** `INSTALL` would ask the network for an extension; nothing else a statement can do leaves the database. */
const INSTALL = /(^|;)\s*(force\s+)?install\b/i;

function stripComments(sql: string): string {
    return sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

async function runtimeIsHere(): Promise<boolean> {
    // A server with no such file may answer 200 with the app's index.html, so the type is checked as well.
    const probe = async (url: string, notType: RegExp) => {
        const res = await apiFetchOptional(url, { method: 'HEAD' });
        return res !== null && res.ok && !notType.test(res.headers.get('content-type') ?? '');
    };
    return (await probe(WASM_URL, /text\/html/i)) && (await probe(WORKER_URL, /text\/html/i));
}

function cells(table: Table): { columns: GridColumn[]; rows: GridCell[][] } {
    const fields = table.schema.fields;
    const columns = fields.map((f) => ({ name: f.name, type: arrowTypeLabel(f.type) }));
    const vectors = fields.map((_f, j) => table.getChildAt(j));
    const rows: GridCell[][] = [];
    for (let i = 0; i < table.numRows; i++) rows.push(fields.map((f, j) => arrowCell(f.type, vectors[j]?.get(i))));
    return { columns, rows };
}

/** A one-column or few-column result of the viewer's own queries, as plain strings. */
function plainRows(table: Table): string[][] {
    return cells(table).rows.map((row) => row.map((c) => c ?? ''));
}

/** `bytes` is handed to the worker and cannot be used again. */
export async function openDuckdb(bytes: Uint8Array): Promise<TableSource> {
    if (!(await runtimeIsHere())) throw new DataEngineError('missingRuntime');
    const worker = new Worker(WORKER_URL);
    const db = new duck.AsyncDuckDB(new duck.VoidLogger(), worker);
    let conn: duck.AsyncDuckDBConnection | null = null;
    const close = () => {
        void conn?.close().catch(() => {});
        void db.terminate().catch(() => {});
        worker.terminate();
    };
    try {
        await db.instantiate(WASM_URL);
        await db.registerFileBuffer(FILE_NAME, bytes);
        conn = await db.connect();
        try {
            await conn.query(`ATTACH ${quoteString(FILE_NAME)} AS ${DB} (READ_ONLY)`);
        } catch (e) {
            throw new DataEngineError('notDatabase', e instanceof Error ? e.message : String(e));
        }
        await conn.query(`USE ${DB}`);
        await conn.query('SET enable_external_access = false');
    } catch (e) {
        close();
        throw e;
    }
    const connection = conn;

    const tableRows = await connection.query(
        `SELECT schema_name, table_name, column_count, false AS is_view FROM duckdb_tables() WHERE database_name = ${quoteString(DB)}
         UNION ALL
         SELECT schema_name, view_name, column_count, true FROM duckdb_views() WHERE database_name = ${quoteString(DB)} AND NOT internal
         ORDER BY 4, 1, 2`,
    );
    const tables: TableEntry[] = cells(tableRows).rows.map((row) => {
        const [schema, name, count, view] = row.map((c) => c ?? '');
        return {
            id: JSON.stringify([schema, name]),
            label: schema === 'main' ? name : `${schema}.${name}`,
            group: view === 'true' ? 'view' : 'table',
            columnCount: Number(count),
        };
    });
    const version = plainRows(await connection.query('SELECT version()'))[0]?.[0] ?? '';

    return {
        tables,
        meta: [['tables', String(tables.filter((t) => t.group === 'table').length)], ['views', String(tables.filter((t) => t.group === 'view').length)], ['engine', `DuckDB ${version}`]],
        async readPage(id, offset, limit): Promise<GridPage> {
            const [schema, name] = JSON.parse(id) as [string, string];
            const target = `${DB}.${quoteIdent(schema)}.${quoteIdent(name)}`;
            const described = plainRows(await connection.query(
                `SELECT column_name, data_type FROM duckdb_columns() WHERE database_name = ${quoteString(DB)} AND schema_name = ${quoteString(schema)} AND table_name = ${quoteString(name)} ORDER BY column_index`,
            ));
            const select = described.map(([column, type]) => (PLAIN_TYPE.test(type) ? quoteIdent(column) : `CAST(${quoteIdent(column)} AS VARCHAR) AS ${quoteIdent(column)}`));
            const total = Number(plainRows(await connection.query(`SELECT count(*) FROM ${target}`))[0]?.[0]);
            const page = cells(await connection.query(`SELECT ${select.join(', ') || '1'} FROM ${target} LIMIT ${Math.floor(limit)} OFFSET ${Math.floor(offset)}`));
            return {
                columns: page.columns.map((c, i) => ({ name: c.name, type: described[i]?.[1] ?? c.type })),
                rows: page.rows,
                total: Number.isFinite(total) ? total : null,
            };
        },
        async runSql(sql, maxRows): Promise<QueryResult> {
            if (INSTALL.test(stripComments(sql))) throw new Error('INSTALL is not available');
            const reader = await connection.send(sql);
            const columns: GridColumn[] = [];
            const rows: GridCell[][] = [];
            let truncated = false;
            try {
                for await (const batch of reader) {
                    const fields = batch.schema.fields;
                    if (columns.length === 0) columns.push(...fields.map((f) => ({ name: f.name, type: arrowTypeLabel(f.type) })));
                    const vectors = fields.map((_f, j) => batch.getChildAt(j));
                    for (let i = 0; i < batch.numRows; i++) {
                        if (rows.length >= maxRows) {
                            truncated = true;
                            break;
                        }
                        rows.push(fields.map((f, j) => arrowCell(f.type, vectors[j]?.get(i))));
                    }
                    if (truncated) break;
                }
            } finally {
                if (truncated) await connection.cancelSent().catch(() => false);
            }
            return { columns, rows, truncated };
        },
        close,
    };
}

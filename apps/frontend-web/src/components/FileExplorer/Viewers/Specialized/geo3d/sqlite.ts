import type { Database } from 'sql.js';

// sql.js (SQLite in WASM) for MBTiles and GeoPackage. The wasm is served from
// /libs/sql.js/ (CSP: no CDN). The file is copied into the wasm heap, so it
// costs about twice its size in memory: SQLITE_LIMIT is the ceiling.

export const SQLITE_LIMIT = 192 * 1024 * 1024;

export async function openSqlite(bytes: Uint8Array): Promise<Database> {
    const { default: initSqlJs } = await import('sql.js');
    const SQL = await initSqlJs({ locateFile: () => '/libs/sql.js/sql-wasm-browser.wasm' });
    return new SQL.Database(bytes);
}

/** All rows of `sql` as arrays. */
export function rowsOf(db: Database, sql: string, params: (string | number)[] = []): unknown[][] {
    const res = db.exec(sql, params);
    return res[0]?.values ?? [];
}

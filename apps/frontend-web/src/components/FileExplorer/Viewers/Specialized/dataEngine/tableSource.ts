/**
 * What the table viewer (DataEnginePreview) needs of a format: a list of tables, one page of rows at a time,
 * and for DuckDB a way to run a query. Each reader (Arrow, Access, DuckDB) hands the viewer one of these,
 * so the viewer knows nothing about the formats.
 */

/** A cell as text; null is SQL NULL. */
export type GridCell = string | null;

export interface GridColumn {
    name: string;
    /** The format's own type name (`Int32`, `text`, `VARCHAR`). */
    type: string;
}

export interface GridPage {
    columns: GridColumn[];
    rows: GridCell[][];
    /** The rows the table holds, when known. */
    total: number | null;
}

export interface TableEntry {
    id: string;
    label: string;
    group: 'table' | 'view' | 'system';
    columnCount?: number;
}

export interface QueryResult {
    columns: GridColumn[];
    rows: GridCell[][];
    /** More rows came back than are shown. */
    truncated: boolean;
}

export interface TableSource {
    tables: TableEntry[];
    /** Header facts as [key, text]; the viewer translates the key. */
    meta: Array<[string, string]>;
    readPage(tableId: string, offset: number, limit: number): Promise<GridPage>;
    /** DuckDB only: run a statement against the (read-only) database. */
    runSql?(sql: string, maxRows: number): Promise<QueryResult>;
    close(): void;
}

/** The file is not (or no longer) in the format it claims, or uses a part we do not read. The viewer translates `code`. */
export class DataEngineError extends Error {
    constructor(readonly code: 'feather1' | 'notArrow' | 'password' | 'missingRuntime' | 'notDatabase' | 'notVega' | 'noCsv' | 'notRoot', detail?: string) {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'DataEngineError';
    }
}

import type { BackendRow } from './kinds';
import type { AiBackendRowStatus } from './rowStatus';

/** The columns the rows' table sorts by. */
export type SortColumn = 'name' | 'group' | 'liveness';
/** How the table is sorted; null is the table's own order (the saved one). */
export type RowSort = { column: SortColumn; descending: boolean } | null;

/** Reachable first, then the ones nobody has checked, switched off, down; a row not saved yet last. */
const LIVENESS_RANK: Record<AiBackendRowStatus['liveness'], number> = { up: 0, unknown: 1, disabled: 2, down: 3 };
const UNSAVED_RANK = 4;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The order the table shows the rows in, as indices into `rows`. Sorting only
 * changes the view: the saved order (which the edits address by index) stays.
 * Rows equal in the column keep the table's order, in both directions.
 */
export function sortedIndices(
    rows: BackendRow[],
    sort: RowSort,
    nameOf: (index: number) => string,
    statusOf: (row: BackendRow) => AiBackendRowStatus | undefined,
): number[] {
    const indices = rows.map((_, index) => index);
    if (!sort) return indices;
    const compare = (a: number, b: number): number => {
        switch (sort.column) {
            case 'name':
                return collator.compare(nameOf(a), nameOf(b));
            case 'group':
                return collator.compare(rows[a].group, rows[b].group);
            case 'liveness': {
                const rank = (index: number) => {
                    const status = statusOf(rows[index]);
                    return status ? LIVENESS_RANK[status.liveness] : UNSAVED_RANK;
                };
                return rank(a) - rank(b);
            }
        }
    };
    return indices.sort((a, b) => (sort.descending ? -compare(a, b) : compare(a, b)) || a - b);
}

/** A click on a column's heading: ascending, then descending, then the table's order. */
export function nextSort(sort: RowSort, column: SortColumn): RowSort {
    if (sort?.column !== column) return { column, descending: false };
    return sort.descending ? null : { column, descending: true };
}

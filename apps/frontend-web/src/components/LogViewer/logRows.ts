/** The rows the log view holds, newest first, and where rows are missing between them. */
export interface LogRows<Row extends { id: number }> {
    rows: Row[];
    /**
     * Ids of rows right below which rows were left out: a read brings the
     * newest ones up to its limit, so more new rows than that leave a hole
     * between them and what was shown (feature-review-2026-12-24.md 12).
     */
    gaps: number[];
    /** The oldest row there is has been read. */
    complete: boolean;
}

/** How many rows the live view keeps; rows asked for on purpose are kept beyond it. */
export const LIVE_ROWS = 200;

/** How far beyond that it goes for a reader who is not at the top. */
export const AWAY_ROWS = 2000;

/**
 * How many rows to keep once `arrived` more come: `keep` at the top. Away from it the ones
 * being read are not pushed out by new ones (feature-gaps-2026-12-28.md 57), up to `AWAY_ROWS` more.
 */
export const keptOnArrival = (held: number, arrived: number, keep: number, atTop: boolean): number =>
    atTop ? keep : Math.max(keep, Math.min(held + arrived, keep + AWAY_ROWS));

export const NO_ROWS: LogRows<never> = { rows: [], gaps: [], complete: false };

const join = <Row extends { id: number }>(a: Row[], b: Row[]): Row[] => {
    const byId = new Map<number, Row>();
    for (const row of [...a, ...b]) if (!byId.has(row.id)) byId.set(row.id, row);
    return [...byId.values()].sort((x, y) => y.id - x.id);
};

const lowest = <Row extends { id: number }>(rows: Row[]): number => rows.reduce((low, row) => Math.min(low, row.id), Infinity);

/** Rows newer than the ones shown. `limit` is what the read was allowed to bring. */
export const addNewer = <Row extends { id: number }>(held: LogRows<Row>, arrived: Row[], limit: number, keep = LIVE_ROWS): LogRows<Row> => {
    if (arrived.length === 0) return held;
    const newest = held.rows[0]?.id;
    const from = lowest(arrived);
    const gaps = newest !== undefined && arrived.length >= limit && from > newest ? [from, ...held.gaps] : held.gaps;
    return keepNewest({ rows: join(arrived, held.rows), gaps, complete: held.complete }, keep);
};

/** The newest `keep` rows, with the gaps between them: one under the last row is the end of the list. */
export const keepNewest = <Row extends { id: number }>(held: LogRows<Row>, keep: number): LogRows<Row> => {
    if (held.rows.length <= keep) return held;
    const rows = held.rows.slice(0, keep);
    const last = lowest(rows);
    return { rows, gaps: held.gaps.filter((id) => id > last), complete: false };
};

/** Rows read below the row `below`, into a gap there or under the oldest row. */
export const addOlder = <Row extends { id: number }>(held: LogRows<Row>, below: number, arrived: Row[], limit: number): LogRows<Row> => {
    const next = held.rows.find((row) => row.id < below)?.id;
    const from = lowest(arrived);
    const more = arrived.length >= limit;
    const gaps = held.gaps.filter((id) => id !== below);
    if (next !== undefined && more && from > next) gaps.push(from);
    return { rows: join(held.rows, arrived), gaps, complete: next === undefined ? !more : held.complete };
};

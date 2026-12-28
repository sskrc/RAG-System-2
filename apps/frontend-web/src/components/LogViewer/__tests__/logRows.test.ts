import { describe, expect, it } from 'vitest';
import { addNewer, addOlder, AWAY_ROWS, keepNewest, keptOnArrival, NO_ROWS, type LogRows } from '../logRows';

type Row = { id: number };
/** Rows `high` down to `low`, as the server answers. */
const span = (high: number, low: number): Row[] => Array.from({ length: high - low + 1 }, (_, i) => ({ id: high - i }));
const ids = (held: LogRows<Row>) => held.rows.map((row) => row.id);

describe('the rows of the log view', () => {
    it('marks where more rows arrived than one read brings', () => {
        const shown = addNewer<Row>(NO_ROWS, span(50, 41), 10);
        expect(shown.gaps).toEqual([]); // the first page leaves nothing out above it
        const held = addNewer(shown, span(100, 91), 10);
        expect(held.gaps).toEqual([91]);
        // Fewer than the limit: everything since the last row came.
        expect(addNewer(shown, span(53, 51), 10).gaps).toEqual([]);
    });

    it('fills a gap downwards until it meets the rows below', () => {
        let held = addNewer(addNewer<Row>(NO_ROWS, span(50, 41), 10), span(70, 61), 10);
        held = addOlder(held, 61, span(60, 54), 7);
        expect(held.gaps).toEqual([54]);
        held = addOlder(held, 54, span(53, 47), 7);
        expect(held.gaps).toEqual([]);
        expect(ids(held)).toEqual(span(70, 41).map((row) => row.id));
    });

    it('reads on below the oldest row until there is none', () => {
        const first = addNewer<Row>(NO_ROWS, span(20, 11), 10);
        const more = addOlder(first, 11, span(10, 1), 10);
        expect(more.complete).toBe(false);
        const all = addOlder(more, 1, [], 10);
        expect(all.complete).toBe(true);
        expect(ids(all)).toEqual(span(20, 1).map((row) => row.id));
    });

    it('drops the oldest beyond what it keeps, with their gaps', () => {
        let held = addNewer(addNewer<Row>(NO_ROWS, span(50, 41), 10), span(70, 61), 10);
        expect(held.gaps).toEqual([61]);
        held = addNewer({ ...held, complete: true }, span(75, 71), 10, 10);
        expect(ids(held)).toEqual(span(75, 66).map((row) => row.id));
        expect(held.gaps).toEqual([]);
        expect(held.complete).toBe(false);
    });

    it('keeps the rows being read away from the top, up to a limit, and cuts back (feature-gaps-2026-12-28.md 57)', () => {
        const shown = { ...addNewer<Row>(NO_ROWS, span(20, 11), 50, 10), complete: true };
        const arrive = (atTop: boolean) => addNewer(shown, span(25, 21), 50, keptOnArrival(shown.rows.length, 5, 10, atTop));
        expect(ids(arrive(true))).toEqual(span(25, 16).map((row) => row.id));
        const away = arrive(false);
        expect(ids(away)).toEqual(span(25, 11).map((row) => row.id));
        expect(away.complete).toBe(true);
        const back = keepNewest({ ...away, gaps: [21, 13] }, 10);
        expect(ids(back)).toEqual(ids(arrive(true)));
        expect(back.gaps).toEqual([21]);
        expect(back.complete).toBe(false);
        expect(keepNewest(back, 10)).toBe(back);
        expect(keptOnArrival(10 + AWAY_ROWS, 5, 10, false)).toBe(10 + AWAY_ROWS);
    });
});

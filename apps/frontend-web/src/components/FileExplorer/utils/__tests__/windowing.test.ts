import { describe, expect, it } from 'vitest';
import {
    DEFAULT_OVERSCAN_ROWS,
    WINDOWING_MIN_ITEMS,
    computeWindow,
    measureRowPitch,
    type WindowInput,
} from '../windowing';

const base: WindowInput = {
    itemCount: 1000,
    columns: 5,
    rowHeight: 200,
    scrollTop: 0,
    viewportHeight: 800,
};

describe('computeWindow — refusing to guess', () => {
    it('renders everything when the row height is unmeasured', () => {
        // The cost of not windowing is performance. The cost of windowing on
        // a bad measurement is an empty folder, so every unknown falls back.
        expect(computeWindow({ ...base, rowHeight: 0 }).renderingAll).toBe(true);
        expect(computeWindow({ ...base, rowHeight: Number.NaN }).renderingAll).toBe(true);
        expect(computeWindow({ ...base, rowHeight: -10 }).renderingAll).toBe(true);
    });

    it('renders everything when the viewport is unmeasured', () => {
        expect(computeWindow({ ...base, viewportHeight: 0 }).renderingAll).toBe(true);
        expect(computeWindow({ ...base, viewportHeight: Number.NaN }).renderingAll).toBe(true);
    });

    it('renders everything when the column count is unmeasured', () => {
        expect(computeWindow({ ...base, columns: 0 }).renderingAll).toBe(true);
        expect(computeWindow({ ...base, columns: Number.NaN }).renderingAll).toBe(true);
    });

    it('renders everything below the threshold', () => {
        const small = computeWindow({ ...base, itemCount: WINDOWING_MIN_ITEMS - 1 });
        expect(small.renderingAll).toBe(true);
        expect(small.endIndex).toBe(WINDOWING_MIN_ITEMS - 2);
    });

    it('handles an empty collection', () => {
        const empty = computeWindow({ ...base, itemCount: 0 });
        expect(empty.startIndex).toBe(0);
        expect(empty.endIndex).toBe(-1);
    });
});

describe('computeWindow — before the first measurement', () => {
    // Mounting every row of a large folder for the frame before it is
    // measured froze the tab (explorer-huge-folders-2026-12-11.md).
    const pending: WindowInput = { itemCount: 100_000, columns: 0, rowHeight: 0, scrollTop: 0, viewportHeight: 0, pending: true };

    it('mounts the first rows only, to be measured', () => {
        const result = computeWindow(pending);
        expect(result.renderingAll).toBe(false);
        expect(result.startIndex).toBe(0);
        expect(result.endIndex).toBe(WINDOWING_MIN_ITEMS - 1);
    });

    it('keeps the row that must stay mounted', () => {
        const result = computeWindow({ ...pending, ensureIndex: 50_000 });
        expect(result.startIndex).toBeLessThanOrEqual(50_000);
        expect(result.endIndex).toBeGreaterThanOrEqual(50_000);
        expect(result.endIndex - result.startIndex + 1).toBe(WINDOWING_MIN_ITEMS);
        const atTheEnd = computeWindow({ ...pending, ensureIndex: 99_999 });
        expect(atTheEnd.endIndex).toBe(99_999);
    });

    it('renders a small folder whole, and everything once a measurement failed', () => {
        expect(computeWindow({ ...pending, itemCount: WINDOWING_MIN_ITEMS - 1 }).renderingAll).toBe(true);
        expect(computeWindow({ ...pending, pending: false }).renderingAll).toBe(true);
    });
});

describe('computeWindow — the window itself', () => {
    it('starts at the top with only trailing padding', () => {
        const result = computeWindow(base);
        expect(result.startIndex).toBe(0);
        expect(result.paddingTop).toBe(0);
        // 4 visible rows + overscan below, out of 200 rows.
        expect(result.endIndex).toBe((4 + DEFAULT_OVERSCAN_ROWS + 1) * 5 - 1);
        expect(result.paddingBottom).toBeGreaterThan(0);
    });

    it('keeps the total height constant as it scrolls', () => {
        const totalRows = Math.ceil(base.itemCount / base.columns);
        const fullHeight = totalRows * base.rowHeight;

        for (const scrollTop of [0, 1000, 5000, 20000, 39000]) {
            const result = computeWindow({ ...base, scrollTop });
            const renderedRows = Math.ceil((result.endIndex - result.startIndex + 1) / base.columns);
            expect(result.paddingTop + renderedRows * base.rowHeight + result.paddingBottom).toBe(
                fullHeight
            );
        }
    });

    it('covers the visible range plus overscan', () => {
        const result = computeWindow({ ...base, scrollTop: 10_000 });
        const firstVisibleRow = 50;
        expect(result.startIndex).toBe((firstVisibleRow - DEFAULT_OVERSCAN_ROWS) * 5);
        expect(result.paddingTop).toBe((firstVisibleRow - DEFAULT_OVERSCAN_ROWS) * 200);
    });

    it('offsets by the header above the rows', () => {
        const withHeader = computeWindow({ ...base, scrollTop: 10_000, headerOffset: 200 });
        const withoutHeader = computeWindow({ ...base, scrollTop: 9_800 });
        expect(withHeader).toEqual(withoutHeader);
    });

    it('never runs past the last item on a partial final row', () => {
        const result = computeWindow({ ...base, itemCount: 1002, scrollTop: 40_200 });
        expect(result.endIndex).toBe(1001);
        expect(result.paddingBottom).toBe(0);
    });

    it('drops the spacers when the window covers everything anyway', () => {
        const result = computeWindow({ ...base, itemCount: 250, viewportHeight: 100_000 });
        expect(result.renderingAll).toBe(true);
        expect(result.paddingTop).toBe(0);
        expect(result.paddingBottom).toBe(0);
    });
});

describe('computeWindow — ensureIndex', () => {
    it('reaches down to a focused row far below the viewport', () => {
        // Arrow-key navigation moves focus and then calls scrollIntoView on
        // the row's element; a window that dropped it would make the call a
        // no-op and strand the user.
        const result = computeWindow({ ...base, scrollTop: 0, ensureIndex: 999 });
        expect(result.startIndex).toBeLessThanOrEqual(999);
        expect(result.endIndex).toBeGreaterThanOrEqual(999);
        expect(result.paddingBottom).toBe(0);
    });

    it('reaches up to a focused row above the viewport', () => {
        const result = computeWindow({ ...base, scrollTop: 30_000, ensureIndex: 0 });
        expect(result.startIndex).toBe(0);
        expect(result.paddingTop).toBe(0);
    });

    it('keeps the total height constant when it widens', () => {
        const totalRows = Math.ceil(base.itemCount / base.columns);
        const result = computeWindow({ ...base, scrollTop: 20_000, ensureIndex: 3 });
        const renderedRows = Math.ceil((result.endIndex - result.startIndex + 1) / base.columns);
        expect(result.paddingTop + renderedRows * base.rowHeight + result.paddingBottom).toBe(
            totalRows * base.rowHeight
        );
    });

    it('ignores an index that is not in the collection', () => {
        const plain = computeWindow({ ...base, scrollTop: 10_000 });
        expect(computeWindow({ ...base, scrollTop: 10_000, ensureIndex: -1 })).toEqual(plain);
        expect(computeWindow({ ...base, scrollTop: 10_000, ensureIndex: 5000 })).toEqual(plain);
    });
});

describe('measureRowPitch', () => {
    const node = (offsetTop: number, offsetHeight: number) =>
        ({ offsetTop, offsetHeight }) as HTMLElement;

    it('measures the gap between two rows, not just the row height', () => {
        expect(measureRowPitch(node(0, 180), node(200, 180))).toBe(200);
    });

    it('falls back to the single row height when there is no second row', () => {
        expect(measureRowPitch(node(0, 180), null)).toBe(180);
    });

    it('falls back when both rows sit at the same offset (same grid row)', () => {
        expect(measureRowPitch(node(0, 180), node(0, 180))).toBe(180);
    });

    it('reports nothing measurable rather than zero-height rows', () => {
        expect(measureRowPitch(null, null)).toBe(0);
        expect(measureRowPitch(node(0, 0), null)).toBe(0);
    });
});

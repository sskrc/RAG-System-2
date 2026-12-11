import { useCallback, useEffect, useInsertionEffect, useRef, useState } from 'react';
import { gridColumnCount, measureRowPitch, type WindowInput } from './windowing';

/**
 * What the DOM currently says about the scroll container and its rows.
 *
 * The measurement lives here and the windowing arithmetic lives in
 * `computeWindow`, which the caller runs during render. Splitting it that way
 * lets the caller fold in per-render facts — which row has keyboard focus —
 * without waiting a frame for an effect to catch up. A row that appears one
 * frame late is a row `scrollIntoView` cannot find.
 */
export type RowMetrics = Pick<
    WindowInput,
    'columns' | 'rowHeight' | 'scrollTop' | 'viewportHeight' | 'headerOffset' | 'pending'
>;

/** Measured and found nothing to measure by: `computeWindow` renders everything. */
const UNMEASURED: RowMetrics = {
    columns: 0,
    rowHeight: 0,
    scrollTop: 0,
    viewportHeight: 0,
    headerOffset: 0,
    pending: false,
};

/**
 * Not measured yet: on mount, and while the rows are too few to window. The
 * first render past `WINDOWING_MIN_ITEMS` mounts a bounded window instead of
 * every row, and the measurement it schedules replaces this.
 */
const PENDING: RowMetrics = { ...UNMEASURED, pending: true };

const sameMetrics = (a: RowMetrics, b: RowMetrics) =>
    a.pending === b.pending
    && a.columns === b.columns
    && a.rowHeight === b.rowHeight
    && a.scrollTop === b.scrollTop
    && a.viewportHeight === b.viewportHeight
    && a.headerOffset === b.headerOffset;

interface Options {
    /** Rows are only measured once the collection is worth windowing. */
    enabled: boolean;
    /**
     * Row count. Only used to re-measure after the rows are swapped out
     * wholesale (navigating to another folder), which can leave the container
     * the same size and so fire neither scroll nor resize.
     */
    itemCount: number;
    /** The element that actually scrolls. May be null before mount. */
    getScrollElement: () => HTMLElement | null;
    /** The element whose children are the rows (also the grid, if any). */
    getRowsElement: () => HTMLElement | null;
    /** Selector matching one rendered row inside the rows element. */
    rowSelector: string;
    /** Fixed column count for a list; omit to read the grid's track count. */
    columns?: number;
}

export const useRowMetrics = ({
    enabled,
    itemCount,
    getScrollElement,
    getRowsElement,
    rowSelector,
    columns,
}: Options): RowMetrics => {
    const [metrics, setMetrics] = useState<RowMetrics>(PENDING);

    // Read through a ref so the scroll listener never needs re-subscribing.
    // Written in an insertion effect (the same trick as useEventCallback):
    // assigning during render is not allowed, and insertion effects land
    // before anything can read the ref during commit.
    const optionsRef = useRef({ enabled, itemCount, getScrollElement, getRowsElement, rowSelector, columns });
    useInsertionEffect(() => {
        optionsRef.current = { enabled, itemCount, getScrollElement, getRowsElement, rowSelector, columns };
    });

    const measure = useCallback(() => {
        const options = optionsRef.current;
        const scrollElement = options.getScrollElement();
        const rowsElement = options.getRowsElement();

        // Too few rows: nothing to window, and the next time there are enough
        // the first render is bounded until this measures them.
        const fallback = options.enabled ? UNMEASURED : PENDING;
        if (!options.enabled || !scrollElement || !rowsElement) {
            setMetrics((previous) => (sameMetrics(previous, fallback) ? previous : fallback));
            return;
        }

        const rows = rowsElement.querySelectorAll<HTMLElement>(options.rowSelector);
        // Re-measured rather than cached: the grid reflows at the mobile
        // breakpoint and when the details sidebar opens, and a stale column
        // count would window the wrong rows.
        const perRow = options.columns ?? gridColumnCount(rowsElement);
        // With N columns, the row below the first one starts N tiles later.
        const rowHeight = measureRowPitch(rows[0] ?? null, rows[Math.max(1, perRow)] ?? null);
        const headerOffset = Math.max(0, rowsElement.offsetTop - scrollElement.offsetTop);

        const next: RowMetrics = {
            columns: perRow,
            rowHeight,
            // Quantized to the row pitch: `computeWindow` only ever divides
            // this by rowHeight and floors it, so storing the raw value would
            // re-render on every scroll frame to reach the same answer.
            scrollTop: rowHeight > 0
                ? Math.floor(Math.max(0, scrollElement.scrollTop - headerOffset) / rowHeight) * rowHeight
                    + headerOffset
                : scrollElement.scrollTop,
            viewportHeight: scrollElement.clientHeight,
            headerOffset,
            pending: false,
        };

        setMetrics((previous) => (sameMetrics(previous, next) ? previous : next));
    }, []);

    useEffect(() => {
        const scrollElement = getScrollElement();
        const rowsElement = getRowsElement();
        if (!scrollElement) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- the scroll container is gone, so a window measured from it must be dropped in this commit; deferring a frame like `schedule` would let computeWindow hide rows behind spacers sized for an element that no longer exists
            measure();
            return undefined;
        }

        let frame = 0;
        const schedule = () => {
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                measure();
            });
        };

        schedule();
        scrollElement.addEventListener('scroll', schedule, { passive: true });

        const resizeObserver = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(schedule)
            : null;
        resizeObserver?.observe(scrollElement);
        if (rowsElement) resizeObserver?.observe(rowsElement);

        return () => {
            if (frame) cancelAnimationFrame(frame);
            scrollElement.removeEventListener('scroll', schedule);
            resizeObserver?.disconnect();
        };
        // `enabled` and the row count both change what there is to measure.
    }, [measure, getScrollElement, getRowsElement, enabled, itemCount]);

    return metrics;
};

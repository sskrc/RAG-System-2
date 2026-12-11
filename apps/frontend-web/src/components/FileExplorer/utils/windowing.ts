/**
 * Row windowing for the file grid and list.
 *
 * A folder with thousands of entries mounts thousands of tiles, each with a
 * `framer-motion` node and an IntersectionObserver'd thumbnail. Memoizing the
 * rows stopped them re-rendering, but they still all *exist*. This computes
 * which rows are near the viewport so the rest can be replaced by two spacer
 * elements.
 *
 * Deliberately dependency-free and pure: the arithmetic is the part worth
 * testing, and the alternative was pulling in a windowing library for what is
 * a fixed-height grid in both views (names are `white-space: nowrap`, so no
 * row grows taller than its neighbours).
 *
 * The safety rule throughout: **when a measurement is missing, render
 * everything**. A wrong window shows the user an empty folder; a missing
 * window only costs performance. The one exception is the frame before the
 * first measurement (`pending`): the rows are mounted then so they can be
 * measured, and mounting all of a 100k-row folder for that one frame is what
 * froze the tab on every mount, list/grid switch and first frame past
 * `WINDOWING_MIN_ITEMS` (explorer-huge-folders-2026-12-11.md). That frame
 * renders the first `WINDOWING_MIN_ITEMS`, and the measurement that follows
 * either windows properly or, failing, renders everything.
 */

export interface WindowInput {
    /** Total items to lay out. */
    itemCount: number;
    /** Items per row. 1 for a list view. */
    columns: number;
    /** Row pitch — the row's own height plus the gap below it, in px. */
    rowHeight: number;
    /** Scroll offset of the scroll container. */
    scrollTop: number;
    /** Visible height of the scroll container. */
    viewportHeight: number;
    /** Distance from the scroll container's top to the first row, in px. */
    headerOffset?: number;
    /** Extra rows kept mounted above and below the viewport. */
    overscanRows?: number;
    /**
     * An item that must stay mounted wherever it is — the keyboard-focused
     * row. Arrow-key navigation moves focus and then calls `scrollIntoView`
     * on the row's element; if the window had dropped that row the call would
     * find nothing and silently do nothing, stranding the user. Widening the
     * window to reach it costs one oversized render, after which the scroll
     * lands and the next measurement tightens it again.
     */
    ensureIndex?: number;
    /**
     * The rows have not been measured yet, and a measurement is coming (the
     * frame after they mount). Not set when a measurement was tried and
     * failed: that renders everything.
     */
    pending?: boolean;
}

export interface WindowResult {
    /** First item index to render, inclusive. */
    startIndex: number;
    /** Last item index to render, inclusive. `-1` when there is nothing. */
    endIndex: number;
    /** Height of the spacer standing in for the rows above. */
    paddingTop: number;
    /** Height of the spacer standing in for the rows below. */
    paddingBottom: number;
    /** True when every item is rendered and the spacers are unnecessary. */
    renderingAll: boolean;
}

export const DEFAULT_OVERSCAN_ROWS = 4;

/**
 * Below this many items, windowing is skipped entirely.
 *
 * Ordinary folders keep exactly the behaviour they had, including anything
 * that depends on every row being in the DOM (scroll-into-view on a keyboard
 * focus move, `Ctrl+A` marquee bounds, drag autoscroll). Only folders large
 * enough for the cost to be real pay the complexity.
 */
export const WINDOWING_MIN_ITEMS = 200;

const renderEverything = (itemCount: number): WindowResult => ({
    startIndex: 0,
    endIndex: itemCount - 1,
    paddingTop: 0,
    paddingBottom: 0,
    renderingAll: true,
});

export const computeWindow = ({
    itemCount,
    columns,
    rowHeight,
    scrollTop,
    viewportHeight,
    headerOffset = 0,
    overscanRows = DEFAULT_OVERSCAN_ROWS,
    ensureIndex,
    pending = false,
}: WindowInput): WindowResult => {
    if (itemCount <= 0) return renderEverything(0);
    if (itemCount < WINDOWING_MIN_ITEMS) return renderEverything(itemCount);

    if (pending) {
        // The first rows, or the ones around the row that must stay mounted.
        // No spacers: there is no row height to size them by yet.
        const half = Math.floor(WINDOWING_MIN_ITEMS / 2);
        const start = ensureIndex !== undefined && ensureIndex >= WINDOWING_MIN_ITEMS
            ? Math.min(ensureIndex - half, itemCount - WINDOWING_MIN_ITEMS)
            : 0;
        return {
            startIndex: start,
            endIndex: start + WINDOWING_MIN_ITEMS - 1,
            paddingTop: 0,
            paddingBottom: 0,
            renderingAll: false,
        };
    }

    // Anything unmeasured (a container that has not laid out yet, a row height
    // of zero) means we cannot say what is visible. Render it all.
    const measured =
        Number.isFinite(rowHeight) && rowHeight > 0
        && Number.isFinite(viewportHeight) && viewportHeight > 0
        && Number.isFinite(columns) && columns >= 1;
    if (!measured) return renderEverything(itemCount);

    const perRow = Math.floor(columns);
    const totalRows = Math.ceil(itemCount / perRow);

    // Where the first row sits relative to the scroll origin. A sticky header
    // or a mobile search bar above the rows pushes this down.
    const scrolledIntoRows = scrollTop - headerOffset;

    const firstVisibleRow = Math.floor(scrolledIntoRows / rowHeight);
    const visibleRowCount = Math.ceil(viewportHeight / rowHeight);

    let startRow = Math.max(0, firstVisibleRow - overscanRows);
    let endRow = Math.min(totalRows - 1, firstVisibleRow + visibleRowCount + overscanRows);

    if (ensureIndex !== undefined && ensureIndex >= 0 && ensureIndex < itemCount) {
        const ensureRow = Math.floor(ensureIndex / perRow);
        startRow = Math.min(startRow, ensureRow);
        endRow = Math.max(endRow, ensureRow);
    }

    // A window covering everything gains nothing from the spacers, and
    // dropping them keeps the DOM identical to the un-windowed case.
    if (startRow === 0 && endRow === totalRows - 1) return renderEverything(itemCount);

    return {
        startIndex: startRow * perRow,
        endIndex: Math.min(itemCount - 1, (endRow + 1) * perRow - 1),
        paddingTop: startRow * rowHeight,
        paddingBottom: (totalRows - 1 - endRow) * rowHeight,
        renderingAll: false,
    };
};

/**
 * Column count of a CSS grid, read back from the computed style.
 *
 * `repeat(auto-fill, minmax(180px, 1fr))` resolves to a concrete track list at
 * layout time, so counting the tracks is the only way to know how many tiles
 * share a row. Returns 0 when the element has not been laid out, which
 * `computeWindow` treats as "render everything".
 */
export const gridColumnCount = (element: Element | null): number => {
    if (!element || typeof window === 'undefined') return 0;
    const template = window.getComputedStyle(element).gridTemplateColumns;
    if (!template || template === 'none') return 0;
    return template.split(' ').filter((track) => track.trim().length > 0).length;
};

/**
 * Row pitch measured from two adjacent rows.
 *
 * Measuring the gap rather than reading it from CSS keeps this correct across
 * the mobile breakpoint, which overrides both the gap and the padding.
 */
export const measureRowPitch = (first: HTMLElement | null, next: HTMLElement | null): number => {
    if (!first) return 0;
    if (next) {
        const pitch = next.offsetTop - first.offsetTop;
        if (pitch > 0) return pitch;
    }
    return first.offsetHeight > 0 ? first.offsetHeight : 0;
};

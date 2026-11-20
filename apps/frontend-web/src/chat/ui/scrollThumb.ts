/**
 * Where the scrollbar's thumb is, from the scroller's own size and position (ScrollArea.tsx): the numbers
 * the browser keeps (`offsetHeight`, `clientHeight`, `scrollHeight`, `scrollTop`) and nothing measured on the screen.
 */

/** Never draw a thumb shorter than this, however long the content is. */
export const MIN_THUMB = 28;
/** Inset from the box's top and bottom edges. The right edge has none: the bar sits flush against it, where the native scrollbar was. */
export const INSET = 2;

export interface ThumbMetrics {
    /** From the top of the box. */
    top: number;
    height: number;
    /** The room the thumb moves in: the box less its two insets. */
    trackHeight: number;
}

export interface ScrollerSize {
    offsetHeight: number;
    clientHeight: number;
    scrollHeight: number;
    scrollTop: number;
}

/** Where the thumb is for a scroller of this size and position, or null when there is nothing to scroll. */
export const thumbMetrics = ({ offsetHeight, clientHeight, scrollHeight, scrollTop }: ScrollerSize): ThumbMetrics | null => {
    // A scroller that fits its content has nothing to point at.
    if (offsetHeight < 1 || scrollHeight - clientHeight < 1) return null;
    const trackHeight = offsetHeight - INSET * 2;
    const height = Math.max(MIN_THUMB, (clientHeight / scrollHeight) * trackHeight);
    const progress = scrollTop / (scrollHeight - clientHeight);
    return { top: INSET + (trackHeight - height) * Math.min(1, Math.max(0, progress)), height, trackHeight };
};

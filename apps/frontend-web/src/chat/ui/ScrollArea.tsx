import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEventHandler, PointerEvent as ReactPointerEvent, ReactNode, RefObject, UIEventHandler } from 'react';
import { thumbMetrics, type ThumbMetrics } from './scrollThumb';
import styles from './ScrollArea.module.css';
import { chatHover } from '../chatHover';

/**
 * Said on a scroll element by whatever scrolls it for the reader without a wheel, a touch or a key on
 * the element itself: the scrollbar's thumb being dragged. A list that follows its bottom
 * (`useStickToBottom`) lets go of it only for a scroll the reader made.
 */
export const READER_SCROLL_EVENT = 'reader-scroll';

/**
 * A scrolling box with a scrollbar that takes no layout width.
 *
 * The browser's own scrollbar is part of the layout when it is styled at all (a "classic" bar: 6px
 * off the right of the list, taken whether or not anything scrolls), and no CSS turns it into an
 * overlay one. So the scroller hides its own bar and the box around it draws one over the content:
 *
 *   - invisible while nothing is happening,
 *   - fading in while the reader scrolls and for a moment after,
 *   - staying while the pointer is over the list (but not popping in there when the content alone
 *     grows past the box, a panel still loading: only once the pointer moves again), and
 *   - draggable, which is the part a platform overlay bar on a phone does not give.
 *
 * **The thumb is in the box, not over the page.** The scroller sits in a box that is `position:
 * relative`, and the thumb is `position: absolute` in the same box, beside the scroller, so it is
 * not clipped by the scroller and is not in the way of what is drawn over the page: it is part of
 * the chat where the chat is, so a dialog's `inert` is on it too and a drawer is over it. Nothing
 * is measured on the screen (no `getBoundingClientRect`, no `position: fixed`): the thumb's place
 * is the scroller's own `scrollTop`, `clientHeight` and `scrollHeight`.
 *
 * The box is what the part puts in the layout (`className`: a flex child, a size limit); the
 * scroller fills it (`flex: 1` in a column) and is what the part dresses (`scrollerClassName`: the
 * padding, the gap, the border). The scroller must have the box's own size, so the box takes no
 * padding or border of its own.
 */

/** How long the thumb stays up after the last scroll event. */
const FADE_AFTER_MS = 900;

interface ScrollAreaProps {
    /** The scroller. The part keeps it to read `scrollTop` and to scroll. */
    scrollerRef: RefObject<HTMLDivElement | null>;
    /** The box: what the part puts in its layout. */
    className?: string;
    /** The scroller: what the part dresses. */
    scrollerClassName?: string;
    onScroll?: UIEventHandler<HTMLDivElement>;
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    tabIndex?: number;
    children?: ReactNode;
}

const ScrollArea = ({ scrollerRef, className, scrollerClassName, onScroll, onKeyDown, tabIndex, children }: ScrollAreaProps) => {
    const [metrics, setMetrics] = useState<ThumbMetrics | null>(null);
    const [visible, setVisible] = useState(false);
    const [dragging, setDragging] = useState(false);
    const hoveringRef = useRef(false);
    // Whether the last measure found anything to scroll; see `measure`.
    const scrollableRef = useRef(false);
    const fadeTimer = useRef<number | undefined>(undefined);
    // Read by the pointermove handler, which is registered once per drag.
    const dragStart = useRef({ pointerY: 0, scrollTop: 0, metrics: null as ThumbMetrics | null });

    const measure = useCallback(() => {
        const el = scrollerRef.current;
        const next = el ? thumbMetrics(el) : null;
        if (next === null) {
            scrollableRef.current = false;
            setMetrics(null);
            return;
        }
        // Content that has only just outgrown the box (a panel mid-load, as often as not about to shrink back) does not bring the thumb
        // up by itself, even under a resting pointer. A scroll or the pointer moving does (both set `visible` after this).
        if (!scrollableRef.current) {
            scrollableRef.current = true;
            setVisible(false);
        }
        setMetrics(next);
    }, [scrollerRef]);

    const wake = useCallback(() => {
        setVisible(true);
        window.clearTimeout(fadeTimer.current);
        fadeTimer.current = window.setTimeout(() => {
            // A pointer resting on the list, or a thumb being dragged, keeps it up: both are read from refs so this timer never restarts.
            if (!hoveringRef.current) setVisible(false);
        }, FADE_AFTER_MS);
    }, []);

    useEffect(() => {
        const el = scrollerRef.current;
        if (!el) return undefined;

        const onScrolled = () => { measure(); wake(); };
        const onEnter = () => {
            // Chrome fires pointerenter again, with no pointerleave before it, when the element under a resting pointer is replaced. That
            // is not the pointer arriving, so it does not bring the thumb up.
            if (hoveringRef.current) return;
            hoveringRef.current = true;
            measure();
            setVisible(true);
        };
        const onLeave = () => { hoveringRef.current = false; wake(); };
        const onMove = () => { if (hoveringRef.current) setVisible(true); };

        el.addEventListener('scroll', onScrolled, { passive: true });
        el.addEventListener('pointerenter', onEnter);
        el.addEventListener('pointerleave', onLeave);
        el.addEventListener('pointermove', onMove, { passive: true });

        // The thumb's length depends on the content, which grows as pages load and as rows are filtered. Watching the scroller alone misses
        // that, so watch what is inside it too.
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        for (const child of Array.from(el.children)) observer.observe(child);

        const mutations = new MutationObserver(measure);
        mutations.observe(el, { childList: true, subtree: true });

        window.addEventListener('resize', measure);
        // No explicit first measure: a ResizeObserver reports once when observation starts, after layout and before the first paint.

        return () => {
            el.removeEventListener('scroll', onScrolled);
            el.removeEventListener('pointerenter', onEnter);
            el.removeEventListener('pointerleave', onLeave);
            el.removeEventListener('pointermove', onMove);
            observer.disconnect();
            mutations.disconnect();
            window.removeEventListener('resize', measure);
            window.clearTimeout(fadeTimer.current);
        };
    }, [scrollerRef, measure, wake]);

    const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        const el = scrollerRef.current;
        if (!el || !metrics) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragStart.current = { pointerY: event.clientY, scrollTop: el.scrollTop, metrics };
        hoveringRef.current = true;
        setDragging(true);
        setVisible(true);
    };

    const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const el = scrollerRef.current;
        const start = dragStart.current;
        if (!dragging || !el || !start.metrics) return;
        const travel = start.metrics.trackHeight - start.metrics.height;
        if (travel <= 0) return;
        const ratio = (event.clientY - start.pointerY) / travel;
        // The reader's hand is on the thumb: a list that follows its bottom lets go of it for this scroll.
        el.dispatchEvent(new Event(READER_SCROLL_EVENT));
        el.scrollTop = start.scrollTop + ratio * (el.scrollHeight - el.clientHeight);
    };

    const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!dragging) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        setDragging(false);
        hoveringRef.current = false;
        wake();
    };

    return (
        <div className={`${styles.box}${className ? ` ${className}` : ''}`}>
            <div ref={scrollerRef} className={`${styles.scroller}${scrollerClassName ? ` ${scrollerClassName}` : ''}`} onScroll={onScroll} onKeyDown={onKeyDown} tabIndex={tabIndex}>
                {children}
            </div>
            {metrics && (
                <div
                    data-chat-scroll-thumb=""
                    data-visible={visible || dragging ? 'true' : 'false'}
                    data-dragging={dragging ? 'true' : 'false'}
                    aria-hidden="true"
                    className={`${styles.thumb} ${chatHover.scrollThumb}`}
                    style={{ top: `${metrics.top}px`, height: `${metrics.height}px` }}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onPointerEnter={() => { hoveringRef.current = true; setVisible(true); }}
                    onPointerLeave={() => { if (!dragging) { hoveringRef.current = false; wake(); } }}
                >
                    <span className={styles.bar} />
                </div>
            )}
        </div>
    );
};

export default ScrollArea;

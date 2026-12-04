import type React from 'react';
import { useEffect, useRef } from 'react';
import useEventCallback from './ui/useEventCallback';
import { READER_SCROLL_EVENT } from './ui/ScrollArea';
import type { Message } from './chatTypes';

const NEAR_BOTTOM_PX = 96;
/** How long after a wheel turn or a key a scroll is still the reader's. */
const READER_MS = 600;
/** After a touch ends the list may still be flinging. */
const TOUCH_COAST_MS = 1500;

/** What a scroll event does to following the bottom. */
export type FollowChange = 'follow' | 'release' | 'keep';

/**
 * Whether a scroll event lets go of the bottom. The reader moving the list
 * up lets go, near the bottom too: a list that still followed there pulled
 * the reader back down on the next row or token, and scrolling up while an
 * answer streamed jerked (chat-scroll-up-jerk-2026-12-04.md). Otherwise the
 * list follows again near the bottom. A scroll that is not the reader's
 * (rows off screen give up the height they were drawn at,
 * `content-visibility`, and the browser moves `scrollTop` to match) does not
 * let go, whichever way `scrollTop` went.
 */
export const followChange = (distanceFromBottom: number, top: number, lastTop: number, byReader: boolean): FollowChange => {
    if (byReader && top < lastTop) return 'release';
    return distanceFromBottom < NEAR_BOTTOM_PX ? 'follow' : 'keep';
};

/** The browser keeps the reader's place itself (scroll anchoring; not in Safari). */
const NATIVE_ANCHORING = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('overflow-anchor', 'auto');

/**
 * The browser's anchoring is on only while the list does not follow the
 * bottom. Following, it is off: it moved `scrollTop` under a fast stream
 * (chat-history-light-2026-10-23.md). Released, it keeps the reader's place
 * when a row above is drawn for real after its guessed height, without
 * stopping a fling the way setting `scrollTop` would.
 */
const anchorWhileReleased = (element: HTMLElement | null, stick: boolean) => {
    if (element && NATIVE_ANCHORING) element.style.overflowAnchor = stick ? 'none' : 'auto';
};

/**
 * Keep a scrolling list at its bottom as messages grow, unless the reader
 * scrolled away from it. An empty list, or a last message that has just
 * started streaming (a message sent, a running turn joined), follows the
 * bottom again. The bottom is followed when the rows change height too (a
 * row drawn for real after a guess, an image that arrives), not only when a
 * message changes. Returns the list's scroll and key handlers, and `release`.
 *
 * The reader is told by what they did: a wheel turned up, a finger moved
 * down, a key that scrolls up (`onKeyDown`), the scrollbar's thumb dragged
 * (`READER_SCROLL_EVENT`). The size of the content going the other way is
 * not them (chat-stop-and-follow-2026-10-30.md CF1).
 */
export const useStickToBottom = (scrollRef: React.RefObject<HTMLDivElement | null>, messages: Message[]) => {
    const stickRef = useRef(true);
    const lastStreamingRef = useRef(false);
    const lastTopRef = useRef(0);
    // Until when a scroll is the reader's (a finger on the list: forever).
    const readerUntilRef = useRef(0);
    const touchingRef = useRef(false);
    const touchYRef = useRef(0);

    const onScroll = useEventCallback(() => {
        const element = scrollRef.current;
        if (!element) return;
        const top = element.scrollTop;
        const byReader = touchingRef.current || performance.now() < readerUntilRef.current;
        const change = followChange(element.scrollHeight - top - element.clientHeight, top, lastTopRef.current, byReader);
        if (change !== 'keep') {
            stickRef.current = change === 'follow';
            anchorWhileReleased(element, stickRef.current);
        }
        lastTopRef.current = top;
    });

    // The reader is reading above the bottom for another reason than a
    // gesture on the list (the button that reads the page above, say).
    const release = useEventCallback(() => {
        stickRef.current = false;
        anchorWhileReleased(scrollRef.current, false);
    });

    // A key that scrolls the list up: the list takes the focus when the
    // reader clicks in it (`tabIndex={-1}`), and the key reaches it there.
    const onKeyDown = useEventCallback((event: React.KeyboardEvent) => {
        if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home' || (event.key === ' ' && event.shiftKey)) {
            readerUntilRef.current = performance.now() + READER_MS;
        }
    });

    // What else the reader does to the list. Passive: none of it is held back.
    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return undefined;
        const byReaderFor = (ms: number) => { readerUntilRef.current = performance.now() + ms; };
        const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) byReaderFor(READER_MS); };
        const onTouchStart = (event: TouchEvent) => {
            touchingRef.current = true;
            touchYRef.current = event.touches[0]?.clientY ?? 0;
        };
        const onTouchMove = (event: TouchEvent) => {
            const y = event.touches[0]?.clientY ?? touchYRef.current;
            // A finger moving down takes the list up.
            if (y > touchYRef.current) byReaderFor(TOUCH_COAST_MS);
            touchYRef.current = y;
        };
        const onTouchEnd = () => {
            touchingRef.current = false;
        };
        const onReaderScroll = () => byReaderFor(READER_MS);
        element.addEventListener('wheel', onWheel, { passive: true });
        element.addEventListener('touchstart', onTouchStart, { passive: true });
        element.addEventListener('touchmove', onTouchMove, { passive: true });
        element.addEventListener('touchend', onTouchEnd, { passive: true });
        element.addEventListener('touchcancel', onTouchEnd, { passive: true });
        element.addEventListener(READER_SCROLL_EVENT, onReaderScroll);
        return () => {
            element.removeEventListener('wheel', onWheel);
            element.removeEventListener('touchstart', onTouchStart);
            element.removeEventListener('touchmove', onTouchMove);
            element.removeEventListener('touchend', onTouchEnd);
            element.removeEventListener('touchcancel', onTouchEnd);
            element.removeEventListener(READER_SCROLL_EVENT, onReaderScroll);
        };
    }, [scrollRef]);

    // The rows change height after the messages did (a row that was a guess
    // is drawn, an image arrives): a list that follows its bottom stays on it.
    // One that does not keeps the reader's place: where the browser has no
    // anchoring, a row above the top of the window that grew or shrank moves
    // the list by as much, before the frame is painted.
    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return undefined;
        const heights = new WeakMap<Element, number>();
        const keepPlace = (entries: ResizeObserverEntry[]) => {
            const viewTop = element.getBoundingClientRect().top;
            let shift = 0;
            entries.forEach((entry) => {
                if (entry.target === element) return;
                const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
                const before = heights.get(entry.target);
                heights.set(entry.target, height);
                if (before !== undefined && entry.target.getBoundingClientRect().top < viewTop) shift += height - before;
            });
            if (shift !== 0 && !stickRef.current && !NATIVE_ANCHORING) element.scrollTop += shift;
        };
        let frame = 0;
        const follow = () => {
            if (!stickRef.current || frame) return;
            frame = window.requestAnimationFrame(() => {
                frame = 0;
                if (stickRef.current) element.scrollTop = element.scrollHeight;
            });
        };
        const observer = new ResizeObserver((entries) => {
            keepPlace(entries);
            follow();
        });
        const watch = (node: Element) => observer.observe(node);
        watch(element);
        Array.from(element.children).forEach(watch);
        const rows = new MutationObserver((records) => {
            records.forEach((record) => record.addedNodes.forEach((node) => { if (node instanceof Element) watch(node); }));
            follow();
        });
        rows.observe(element, { childList: true });
        return () => {
            window.cancelAnimationFrame(frame);
            observer.disconnect();
            rows.disconnect();
        };
    }, [scrollRef]);

    useEffect(() => {
        const last = messages.length > 0 ? messages[messages.length - 1] : undefined;
        const streaming = Boolean(last?.isStreaming);
        if (messages.length === 0 || (streaming && !lastStreamingRef.current)) {
            stickRef.current = true;
            anchorWhileReleased(scrollRef.current, true);
        }
        lastStreamingRef.current = streaming;
        if (!stickRef.current) return undefined;
        const frame = window.requestAnimationFrame(() => {
            const element = scrollRef.current;
            if (element) element.scrollTop = element.scrollHeight;
        });
        return () => window.cancelAnimationFrame(frame);
    }, [messages, scrollRef]);

    return { onScroll, onKeyDown, release };
};

import { useEffect, useRef } from 'react';

export type TouchSweepAction = 'add' | 'remove';

interface TouchMultiSelectCallbacks {
    /**
     * Fired when a long-press lands on a `[data-file-id]` tile. Return the
     * sweep action the follow-up drag should apply, or null to ignore the
     * press (e.g. unknown file id).
     */
    onLongPress: (fileId: number) => TouchSweepAction | null;
    /** Fired for each tile the finger passes over while sweeping. */
    onSweepOver: (fileId: number, action: TouchSweepAction) => void;
}

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 12;
const EDGE_ZONE_PX = 56;
const EDGE_SCROLL_MAX_PX = 14;

/**
 * Touch-only multi-select for the file navigator: long-press enters selection
 * mode, and keeping the finger down while dragging sweeps additional tiles
 * into (or out of) the selection. Listeners are attached natively with
 * passive:false because React registers touch handlers as passive, which
 * would make preventDefault (needed to stop scrolling during a sweep) a no-op.
 */
export function useTouchMultiSelect(
    containerRef: React.RefObject<HTMLElement | null>,
    scrollRef: React.RefObject<HTMLElement | null>,
    callbacks: TouchMultiSelectCallbacks,
) {
    const callbacksRef = useRef(callbacks);

    useEffect(() => {
        callbacksRef.current = callbacks;
    }, [callbacks]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;

        let timer: number | null = null;
        let scrollFrame: number | null = null;
        let startX = 0;
        let startY = 0;
        let lastX = 0;
        let lastY = 0;
        let pressFileId: number | null = null;
        let sweepAction: TouchSweepAction | null = null;
        let longPressFired = false;

        const tileIdFromPoint = (x: number, y: number): number | null => {
            const hit = document.elementFromPoint(x, y);
            const tile = hit instanceof Element ? hit.closest<HTMLElement>('[data-file-id]') : null;
            if (!tile || !container.contains(tile)) return null;
            const id = Number(tile.dataset.fileId);
            return Number.isFinite(id) ? id : null;
        };

        const clearTimer = () => {
            if (timer !== null) {
                window.clearTimeout(timer);
                timer = null;
            }
        };

        const stopScrollLoop = () => {
            if (scrollFrame !== null) {
                window.cancelAnimationFrame(scrollFrame);
                scrollFrame = null;
            }
        };

        const reset = () => {
            clearTimer();
            stopScrollLoop();
            pressFileId = null;
            sweepAction = null;
            longPressFired = false;
        };

        const sweepAt = (x: number, y: number) => {
            if (sweepAction === null) return;
            const id = tileIdFromPoint(x, y);
            if (id !== null) callbacksRef.current.onSweepOver(id, sweepAction);
        };

        // While sweeping near the top/bottom edge the finger tends to stay
        // still, so touchmove stops firing; keep scrolling from a rAF loop.
        const scrollLoop = () => {
            scrollFrame = null;
            if (!longPressFired) return;
            const scroller = scrollRef.current;
            if (scroller) {
                const rect = scroller.getBoundingClientRect();
                let dy = 0;
                if (lastY < rect.top + EDGE_ZONE_PX) {
                    dy = -Math.ceil(((rect.top + EDGE_ZONE_PX - lastY) / EDGE_ZONE_PX) * EDGE_SCROLL_MAX_PX);
                } else if (lastY > rect.bottom - EDGE_ZONE_PX) {
                    dy = Math.ceil(((lastY - (rect.bottom - EDGE_ZONE_PX)) / EDGE_ZONE_PX) * EDGE_SCROLL_MAX_PX);
                }
                if (dy !== 0) {
                    scroller.scrollTop += dy;
                    sweepAt(lastX, lastY);
                }
            }
            scrollFrame = window.requestAnimationFrame(scrollLoop);
        };

        const onTouchStart = (event: TouchEvent) => {
            reset();
            if (event.touches.length !== 1) return;
            const target = event.target instanceof Element
                ? event.target.closest<HTMLElement>('[data-file-id]')
                : null;
            if (!target || !container.contains(target)) return;
            const id = Number(target.dataset.fileId);
            if (!Number.isFinite(id)) return;

            const touch = event.touches[0];
            pressFileId = id;
            startX = touch.clientX;
            startY = touch.clientY;
            lastX = startX;
            lastY = startY;
            timer = window.setTimeout(() => {
                timer = null;
                if (pressFileId === null) return;
                const action = callbacksRef.current.onLongPress(pressFileId);
                if (action === null) {
                    reset();
                    return;
                }
                longPressFired = true;
                sweepAction = action;
                navigator.vibrate?.(20);
                scrollFrame = window.requestAnimationFrame(scrollLoop);
            }, LONG_PRESS_MS);
        };

        const onTouchMove = (event: TouchEvent) => {
            if (event.touches.length !== 1) {
                reset();
                return;
            }
            const touch = event.touches[0];
            lastX = touch.clientX;
            lastY = touch.clientY;

            if (longPressFired) {
                event.preventDefault();
                sweepAt(touch.clientX, touch.clientY);
                return;
            }
            if (timer !== null
                && Math.hypot(touch.clientX - startX, touch.clientY - startY) > MOVE_TOLERANCE_PX) {
                // The finger is scrolling, not long-pressing.
                reset();
            }
        };

        const onTouchEnd = (event: TouchEvent) => {
            if (longPressFired) {
                // Suppress the synthetic click that would otherwise re-toggle
                // the tile the long-press started on.
                event.preventDefault();
            }
            reset();
        };

        const onTouchCancel = () => {
            reset();
        };

        // Android fires contextmenu on long-press; swallow it while our own
        // long-press gesture is pending or active.
        const onContextMenu = (event: Event) => {
            if (timer !== null || longPressFired) event.preventDefault();
        };

        container.addEventListener('touchstart', onTouchStart, { passive: true });
        container.addEventListener('touchmove', onTouchMove, { passive: false });
        container.addEventListener('touchend', onTouchEnd, { passive: false });
        container.addEventListener('touchcancel', onTouchCancel);
        container.addEventListener('contextmenu', onContextMenu);

        return () => {
            reset();
            container.removeEventListener('touchstart', onTouchStart);
            container.removeEventListener('touchmove', onTouchMove);
            container.removeEventListener('touchend', onTouchEnd);
            container.removeEventListener('touchcancel', onTouchCancel);
            container.removeEventListener('contextmenu', onContextMenu);
        };
    }, [containerRef, scrollRef]);
}

export default useTouchMultiSelect;

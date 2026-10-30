import { useEffect, useRef } from 'react';
import {
    getEdgeScrollDelta,
    getVisibleScrollBounds,
    resolveFileScrollElement,
} from './edgeAutoScroll';

export type TouchSweepAction = 'add' | 'remove';

export interface TouchDragTarget {
    /** Tile under the finger inside the file navigator, if any. */
    fileId: number | null;
    /** External drop target under the finger ([data-touch-drop-ino], e.g. breadcrumbs). */
    dropIno: number | null;
}

interface TouchFileGestureCallbacks {
    isSelectionMode: () => boolean;
    /**
     * A sweep gesture begins on this tile — either the stationary long-press
     * that enters selection mode, or a drag starting on a checkbox while in
     * selection mode. Toggle the tile, remember it as the sweep anchor, and
     * return the action the rest of the sweep applies (null to ignore).
     */
    onSweepBegin: (fileId: number) => TouchSweepAction | null;
    onSweepOver: (fileId: number, action: TouchSweepAction) => void;
    /**
     * A drag-move begins at (x, y): capture the move payload and show drag
     * feedback. Return false to ignore the gesture.
     */
    onDragStart: (fileId: number, x: number, y: number) => boolean;
    onDragMove: (x: number, y: number, target: TouchDragTarget) => void;
    onDragEnd: (target: TouchDragTarget, cancelled: boolean) => void;
    /**
     * Optional iOS-style horizontal row swipe. A clearly horizontal move on a
     * tile claims the gesture before the scroll/drag decision below, so the
     * row can trail the finger and reveal its actions. `dx` is the signed
     * travel from where the finger went down (negative = swiped left).
     */
    swipe?: {
        canSwipe: (fileId: number) => boolean;
        onSwipeStart: (fileId: number) => void;
        onSwipeMove: (fileId: number, dx: number) => void;
        onSwipeEnd: (fileId: number, dx: number, cancelled: boolean) => void;
    };
}

/** Stationary hold that enters selection mode (standard) or starts a drag (selection mode). */
const SELECTION_HOLD_MS = 500;
/**
 * Minimum hold before "moving off the tile" counts as a drag-move instead of
 * a scroll: flicks that start moving earlier than this stay native scrolls.
 */
const DRAG_HOLD_MS = 200;
const MOVE_TOLERANCE_PX = 12;
/**
 * Horizontal travel that turns a press into a row swipe. Lower than
 * MOVE_TOLERANCE_PX so the swipe claims the gesture before the browser can
 * commit to scrolling.
 */
const SWIPE_SLOP_PX = 8;

type GestureState =
    /** No gesture in progress. */
    | 'idle'
    /** Finger down on a tile outside selection mode; outcome undecided. */
    | 'pending'
    /** Finger down on a checkbox in selection mode: tap toggles, dragging sweeps. */
    | 'checkPending'
    /** Finger down on a tile body in selection mode: tap toggles, holding starts a drag. */
    | 'modePending'
    | 'sweep'
    | 'drag'
    /** Horizontal row swipe: the row trails the finger to reveal its actions. */
    | 'swipe';

/**
 * Touch gestures for the file navigator.
 *
 * Outside selection mode, a tile press resolves three ways: an immediate move
 * is a native scroll, a short hold (>=DRAG_HOLD_MS) followed by movement
 * drags that single tile to a folder, and a stationary SELECTION_HOLD_MS
 * enters selection mode (continuing to drag sweep-selects). In selection
 * mode, selection changes happen on the per-tile checkboxes (tap toggles,
 * dragging from one sweeps a range) while a stationary long-press anywhere
 * else on a tile drags the whole selection to a folder. Listeners are
 * attached natively with passive:false because React registers touch
 * handlers as passive, which would make preventDefault (needed to stop
 * scrolling mid-gesture) a no-op.
 */
export function useTouchMultiSelect(
    containerRef: React.RefObject<HTMLElement | null>,
    scrollRef: React.RefObject<HTMLElement | null>,
    callbacks: TouchFileGestureCallbacks,
    /** A page whose container is not there from the first render passes whether it is now: the listeners attach when it is. */
    containerMounted: boolean = true,
) {
    const callbacksRef = useRef(callbacks);

    useEffect(() => {
        callbacksRef.current = callbacks;
    }, [callbacks]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return undefined;

        let state: GestureState = 'idle';
        let pressTimer: number | null = null;
        let scrollFrame: number | null = null;
        let pressStartedAt = 0;
        let startX = 0;
        let startY = 0;
        let lastX = 0;
        let lastY = 0;
        let pressFileId: number | null = null;
        let sweepAction: TouchSweepAction | null = null;
        let suppressClick = false;
        let gestureTarget: Element | null = null;

        const tileIdFromPoint = (x: number, y: number): number | null => {
            const hit = document.elementFromPoint(x, y);
            const tile = hit instanceof Element ? hit.closest<HTMLElement>('[data-file-id]') : null;
            if (!tile || !container.contains(tile)) return null;
            const id = Number(tile.dataset.fileId);
            return Number.isFinite(id) ? id : null;
        };

        /**
         * Sweep selection should remain continuous when the finger is over a
         * grid gap or the floating mobile action toolbar. In those cases
         * elementFromPoint cannot see a tile, so use the nearest visible tile
         * as the range endpoint.
         */
        const sweepTileIdFromPoint = (x: number, y: number): number | null => {
            const directId = tileIdFromPoint(x, y);
            if (directId !== null) return directId;

            const scroller = resolveFileScrollElement(container, scrollRef.current);
            if (!scroller) return null;

            const scrollRect = scroller.getBoundingClientRect();
            const visibleBounds = getVisibleScrollBounds(scroller);
            if (!visibleBounds) return null;

            const targetX = Math.min(Math.max(x, scrollRect.left), scrollRect.right);
            const targetY = Math.min(Math.max(y, visibleBounds.top), visibleBounds.bottom);
            let nearestId: number | null = null;
            let nearestDistance = Number.POSITIVE_INFINITY;

            for (const tile of container.querySelectorAll<HTMLElement>('[data-file-id]')) {
                const rect = tile.getBoundingClientRect();
                if (
                    rect.bottom < visibleBounds.top
                    || rect.top > visibleBounds.bottom
                    || rect.right < scrollRect.left
                    || rect.left > scrollRect.right
                ) {
                    continue;
                }

                const dx = targetX < rect.left
                    ? rect.left - targetX
                    : targetX > rect.right
                        ? targetX - rect.right
                        : 0;
                const dy = targetY < rect.top
                    ? rect.top - targetY
                    : targetY > rect.bottom
                        ? targetY - rect.bottom
                        : 0;
                const distance = (dx * dx) + (dy * dy);
                if (distance >= nearestDistance) continue;

                const id = Number(tile.dataset.fileId);
                if (!Number.isFinite(id)) continue;
                nearestDistance = distance;
                nearestId = id;
            }

            return nearestId;
        };

        const dropInoFromPoint = (x: number, y: number): number | null => {
            const hit = document.elementFromPoint(x, y);
            const el = hit instanceof Element ? hit.closest<HTMLElement>('[data-touch-drop-ino]') : null;
            if (!el) return null;
            const ino = Number(el.dataset.touchDropIno);
            return Number.isFinite(ino) ? ino : null;
        };

        const dragTargetAt = (x: number, y: number): TouchDragTarget => ({
            fileId: tileIdFromPoint(x, y),
            dropIno: dropInoFromPoint(x, y),
        });

        const clearTimer = () => {
            if (pressTimer !== null) {
                window.clearTimeout(pressTimer);
                pressTimer = null;
            }
        };

        const stopScrollLoop = () => {
            if (scrollFrame !== null) {
                window.cancelAnimationFrame(scrollFrame);
                scrollFrame = null;
            }
        };

        // touchmove/touchend keep firing on the element the touch STARTED on,
        // even after it is removed from the DOM (e.g. spring-loading navigates
        // mid-drag and unmounts the pressed tile) — but then they no longer
        // bubble to the container. Attaching the move/end listeners directly
        // to the start target keeps the gesture alive across such swaps.
        const detachGestureListeners = () => {
            if (!gestureTarget) return;
            gestureTarget.removeEventListener('touchmove', onTouchMove as EventListener);
            gestureTarget.removeEventListener('touchend', onTouchEnd as EventListener);
            gestureTarget.removeEventListener('touchcancel', onTouchCancel as EventListener);
            gestureTarget = null;
        };

        const attachGestureListeners = (target: Element) => {
            detachGestureListeners();
            gestureTarget = target;
            target.addEventListener('touchmove', onTouchMove as EventListener, { passive: false });
            target.addEventListener('touchend', onTouchEnd as EventListener, { passive: false });
            target.addEventListener('touchcancel', onTouchCancel as EventListener);
        };

        const reset = () => {
            clearTimer();
            stopScrollLoop();
            detachGestureListeners();
            state = 'idle';
            pressFileId = null;
            sweepAction = null;
        };

        const cancelActiveDrag = () => {
            if (state === 'drag') {
                callbacksRef.current.onDragEnd(dragTargetAt(lastX, lastY), true);
            } else if (state === 'swipe' && pressFileId !== null) {
                callbacksRef.current.swipe?.onSwipeEnd(pressFileId, lastX - startX, true);
            }
            reset();
        };

        const sweepAt = (x: number, y: number) => {
            if (sweepAction === null) return;
            const id = sweepTileIdFromPoint(x, y);
            if (id !== null) callbacksRef.current.onSweepOver(id, sweepAction);
        };

        // While sweeping or dragging near the top/bottom edge the finger tends
        // to stay still, so touchmove stops firing; keep scrolling from a rAF
        // loop and re-apply the gesture at the (now shifted) touch point.
        const scrollLoop = () => {
            scrollFrame = null;
            if (state !== 'sweep' && state !== 'drag') return;
            const scroller = resolveFileScrollElement(container, scrollRef.current);
            if (scroller) {
                const bounds = getVisibleScrollBounds(scroller);
                const dy = bounds ? getEdgeScrollDelta(bounds, lastY) : 0;
                if (dy !== 0) {
                    const before = scroller.scrollTop;
                    scroller.scrollTop += dy;
                    // Re-apply the gesture only when content actually moved
                    // under the finger; at the scroll limits this loop must
                    // not keep re-firing hit-tests (a stationary finger over
                    // a folder would chain spring-loads otherwise).
                    if (scroller.scrollTop !== before) {
                        if (state === 'sweep') {
                            sweepAt(lastX, lastY);
                        } else {
                            callbacksRef.current.onDragMove(lastX, lastY, dragTargetAt(lastX, lastY));
                        }
                    }
                }
            }
            scrollFrame = window.requestAnimationFrame(scrollLoop);
        };

        const startSweep = () => {
            const action = pressFileId !== null
                ? callbacksRef.current.onSweepBegin(pressFileId)
                : null;
            if (action === null) {
                reset();
                return;
            }
            state = 'sweep';
            sweepAction = action;
            suppressClick = true;
            navigator.vibrate?.(25);
            scrollFrame = window.requestAnimationFrame(scrollLoop);
        };

        const startDrag = () => {
            if (pressFileId === null || !callbacksRef.current.onDragStart(pressFileId, lastX, lastY)) {
                reset();
                return;
            }
            state = 'drag';
            suppressClick = true;
            navigator.vibrate?.(20);
            callbacksRef.current.onDragMove(lastX, lastY, dragTargetAt(lastX, lastY));
            scrollFrame = window.requestAnimationFrame(scrollLoop);
        };

        const onTouchStart = (event: TouchEvent) => {
            if (event.touches.length !== 1) {
                cancelActiveDrag();
                return;
            }
            cancelActiveDrag();
            suppressClick = false;

            const origin = event.target instanceof Element ? event.target : null;
            const tile = origin?.closest<HTMLElement>('[data-file-id]') ?? null;
            if (!tile || !container.contains(tile)) return;
            const id = Number(tile.dataset.fileId);
            if (!Number.isFinite(id)) return;

            const touch = event.touches[0];
            pressFileId = id;
            pressStartedAt = event.timeStamp;
            startX = touch.clientX;
            startY = touch.clientY;
            lastX = startX;
            lastY = startY;
            if (origin) attachGestureListeners(origin);

            if (callbacksRef.current.isSelectionMode()) {
                if (origin?.closest('[data-file-check]')) {
                    state = 'checkPending';
                } else {
                    state = 'modePending';
                    pressTimer = window.setTimeout(() => {
                        pressTimer = null;
                        startDrag();
                    }, SELECTION_HOLD_MS);
                }
            } else {
                state = 'pending';
                pressTimer = window.setTimeout(() => {
                    pressTimer = null;
                    startSweep();
                }, SELECTION_HOLD_MS);
            }
        };

        const onTouchMove = (event: TouchEvent) => {
            if (event.touches.length !== 1) {
                cancelActiveDrag();
                return;
            }
            const touch = event.touches[0];
            lastX = touch.clientX;
            lastY = touch.clientY;
            const distance = Math.hypot(touch.clientX - startX, touch.clientY - startY);

            switch (state) {
                case 'pending': {
                    const swipe = callbacksRef.current.swipe;
                    // A clearly horizontal move is a row swipe: claim it
                    // before this press can become a scroll or a drag-move.
                    if (swipe
                        && pressFileId !== null
                        && event.cancelable
                        && Math.abs(touch.clientX - startX) > SWIPE_SLOP_PX
                        && Math.abs(touch.clientX - startX) > Math.abs(touch.clientY - startY) * 1.5
                        && swipe.canSwipe(pressFileId)) {
                        clearTimer();
                        event.preventDefault();
                        state = 'swipe';
                        suppressClick = true;
                        swipe.onSwipeStart(pressFileId);
                        swipe.onSwipeMove(pressFileId, touch.clientX - startX);
                        break;
                    }
                    const held = event.timeStamp - pressStartedAt >= DRAG_HOLD_MS;
                    if (held) {
                        // The tile is "grabbed": keep the browser from
                        // starting a scroll while the drag decision lands.
                        event.preventDefault();
                    }
                    if (distance > MOVE_TOLERANCE_PX) {
                        clearTimer();
                        if (held) {
                            startDrag();
                        } else {
                            // Moving right away is a scroll.
                            reset();
                        }
                    }
                    break;
                }
                case 'checkPending':
                    // Drags starting on a checkbox never scroll.
                    event.preventDefault();
                    if (distance > MOVE_TOLERANCE_PX) {
                        clearTimer();
                        startSweep();
                    }
                    break;
                case 'modePending':
                    // Tile-body drags scroll; a drag-move needs the
                    // stationary long-press first.
                    if (distance > MOVE_TOLERANCE_PX) reset();
                    break;
                case 'sweep':
                    event.preventDefault();
                    sweepAt(touch.clientX, touch.clientY);
                    break;
                case 'swipe':
                    event.preventDefault();
                    if (pressFileId !== null) {
                        callbacksRef.current.swipe?.onSwipeMove(pressFileId, touch.clientX - startX);
                    }
                    break;
                case 'drag':
                    event.preventDefault();
                    callbacksRef.current.onDragMove(
                        touch.clientX,
                        touch.clientY,
                        dragTargetAt(touch.clientX, touch.clientY),
                    );
                    break;
                default:
                    break;
            }
        };

        const onTouchEnd = (event: TouchEvent) => {
            if (state === 'drag') {
                callbacksRef.current.onDragEnd(dragTargetAt(lastX, lastY), false);
            } else if (state === 'swipe' && pressFileId !== null) {
                callbacksRef.current.swipe?.onSwipeEnd(pressFileId, lastX - startX, false);
            }
            if (suppressClick && event.cancelable) {
                // Suppress the synthetic click that would otherwise toggle the
                // tile the gesture started on.
                event.preventDefault();
            }
            reset();
        };

        const onTouchCancel = () => {
            cancelActiveDrag();
        };

        // Android fires contextmenu on long-press; swallow it while a gesture
        // is pending or active.
        const onContextMenu = (event: Event) => {
            if (state !== 'idle') event.preventDefault();
        };

        // Only touchstart lives on the container; move/end/cancel are attached
        // per-gesture to the start target (see attachGestureListeners).
        container.addEventListener('touchstart', onTouchStart, { passive: true });
        container.addEventListener('contextmenu', onContextMenu);

        return () => {
            cancelActiveDrag();
            container.removeEventListener('touchstart', onTouchStart);
            container.removeEventListener('contextmenu', onContextMenu);
        };
    }, [containerRef, scrollRef, containerMounted]);
}

export default useTouchMultiSelect;

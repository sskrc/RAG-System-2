import React from 'react';

/** Width of the revealed action panel (one iOS-style button). */
export const SWIPE_ACTION_WIDTH = 88;
/** Past this much reveal, lifting the finger latches the panel open. */
const SNAP_THRESHOLD_PX = SWIPE_ACTION_WIDTH / 2;
/** Hard stop for the elastic overpull past the panel. */
const MAX_REVEAL_PX = SWIPE_ACTION_WIDTH + 32;
/** Resistance applied to the part of the pull beyond the panel. */
const OVERPULL_RATIO = 0.35;
/** Long enough for the row to slide home before the panel unmounts. */
const CLOSE_ANIMATION_MS = 260;

export interface RowSwipeState {
    /** Row the panel belongs to, or null when no row is swiped. */
    fileId: number | null;
    /** Pixels the row is shifted left (>= 0). */
    reveal: number;
    /** True while the finger is down: the row must track it without easing. */
    dragging: boolean;
    /** True once the panel is latched open: a tap closes it instead of opening the row. */
    open: boolean;
}

const CLOSED: RowSwipeState = { fileId: null, reveal: 0, dragging: false, open: false };

/**
 * iOS-style swipe-to-reveal for file rows.
 *
 * Owns the revealed offset for the one row being swiped; the gesture itself
 * comes from useTouchMultiSelect, which hands over any press that turns out
 * to be horizontal (see its `swipe` callbacks). Disabled while touch
 * selection mode is active, matching iOS where edit mode takes the row over.
 */
export function useRowSwipeActions(enabled: boolean) {
    const [state, setState] = React.useState<RowSwipeState>(CLOSED);
    // Authoritative copy: the gesture callbacks fire from native touch
    // handlers, i.e. between renders.
    const stateRef = React.useRef<RowSwipeState>(CLOSED);
    // Reveal the current gesture started from, so swiping right on an open
    // row closes it instead of re-opening from zero.
    const baseRevealRef = React.useRef(0);
    const closeTimerRef = React.useRef<number | null>(null);

    const apply = React.useCallback((next: RowSwipeState) => {
        stateRef.current = next;
        setState(prev => (
            prev.fileId === next.fileId
                && prev.reveal === next.reveal
                && prev.dragging === next.dragging
                && prev.open === next.open
                ? prev
                : next
        ));
    }, []);

    const clearCloseTimer = React.useCallback(() => {
        if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);

    /** Slide the row home, keeping the panel mounted until it is covered again. */
    const close = React.useCallback(() => {
        clearCloseTimer();
        const current = stateRef.current;
        if (current.fileId === null) return;
        apply({ fileId: current.fileId, reveal: 0, dragging: false, open: false });
        closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = null;
            apply(CLOSED);
        }, CLOSE_ANIMATION_MS);
    }, [apply, clearCloseTimer]);

    const canSwipe = React.useCallback(() => enabled, [enabled]);

    const onSwipeStart = React.useCallback((fileId: number) => {
        clearCloseTimer();
        const current = stateRef.current;
        const sameRow = current.fileId === fileId;
        baseRevealRef.current = sameRow ? current.reveal : 0;
        apply({
            fileId,
            reveal: baseRevealRef.current,
            dragging: true,
            open: sameRow && current.open,
        });
    }, [apply, clearCloseTimer]);

    const onSwipeMove = React.useCallback((fileId: number, dx: number) => {
        let reveal = baseRevealRef.current - dx;
        if (reveal < 0) {
            reveal = 0;
        } else if (reveal > SWIPE_ACTION_WIDTH) {
            reveal = Math.min(
                MAX_REVEAL_PX,
                SWIPE_ACTION_WIDTH + ((reveal - SWIPE_ACTION_WIDTH) * OVERPULL_RATIO),
            );
        }
        apply({ fileId, reveal, dragging: true, open: stateRef.current.open });
    }, [apply]);

    const onSwipeEnd = React.useCallback((fileId: number, _dx: number, cancelled: boolean) => {
        const shouldOpen = cancelled
            ? baseRevealRef.current >= SNAP_THRESHOLD_PX
            : stateRef.current.reveal >= SNAP_THRESHOLD_PX;
        if (!shouldOpen) {
            close();
            return;
        }
        if (!stateRef.current.open) navigator.vibrate?.(15);
        apply({ fileId, reveal: SWIPE_ACTION_WIDTH, dragging: false, open: true });
    }, [apply, close]);

    // Selection mode (or leaving list view) takes the row over: drop the panel
    // right away rather than leaving it stranded mid-reveal.
    React.useEffect(() => {
        if (enabled) return;
        clearCloseTimer();
        apply(CLOSED);
    }, [apply, clearCloseTimer, enabled]);

    // Any touch outside the open row closes it, like iOS.
    React.useEffect(() => {
        if (!state.open) return undefined;
        const handlePointerDown = (event: Event) => {
            const target = event.target;
            if (target instanceof Element && target.closest('[data-swipe-open="true"]')) return;
            close();
        };
        document.addEventListener('pointerdown', handlePointerDown, true);
        return () => document.removeEventListener('pointerdown', handlePointerDown, true);
    }, [close, state.open]);

    React.useEffect(() => clearCloseTimer, [clearCloseTimer]);

    const callbacks = React.useMemo(() => ({
        canSwipe,
        onSwipeStart,
        onSwipeMove,
        onSwipeEnd,
    }), [canSwipe, onSwipeStart, onSwipeMove, onSwipeEnd]);

    return { state, close, callbacks };
}

export default useRowSwipeActions;

// The input layer for a 2D canvas viewer (architecture-review-stage-hooks-2026-10-18.md):
// pointer, touch, wheel and trackpad gestures turned into a few intents, in
// CSS pixels relative to the element. What a gesture does to the picture -
// pan a world view, scroll a time axis, step through slices - is the
// viewer's (or `useCanvasViewport`'s, for a world view). The DXF, Gerber,
// VCD, EDF, NIfTI and map viewers each handled the raw events themselves,
// and most of them could not be pinched.

export type CanvasPoint = [number, number];

export interface CanvasGestureHandlers {
    /** One pointer dragged by (dx, dy), now at `at`. */
    onPan?: (dx: number, dy: number, at: CanvasPoint, event: PointerEvent) => void;
    /**
     * Two pointers: zoom by `factor` around `center` since the last move, and
     * move with the midpoint by (dx, dy). `factorX` is the same for the
     * horizontal spread alone (at least 20 px apart), for a viewer with one
     * zoomable axis (a time axis), which fingers moving up and down must not zoom.
     */
    onPinch?: (factor: number, center: CanvasPoint, dx: number, dy: number, factorX: number) => void;
    /** The wheel, or a trackpad pinch (ctrl+wheel): zoom by `factor` around `at`. */
    onWheel?: (factor: number, at: CanvasPoint, event: WheelEvent) => void;
    /** The pointer over the element with no button down, or null when it left. */
    onHover?: (at: CanvasPoint | null, event: PointerEvent | null) => void;
    /** A press and release that did not move (more than 3 px). */
    onClick?: (at: CanvasPoint, event: PointerEvent) => void;
    onDoubleClick?: (at: CanvasPoint, event: MouseEvent) => void;
    /** The first pointer went down / the last one came up. */
    onDragChange?: (dragging: boolean) => void;
}

/** A wheel step as a zoom factor; a trackpad pinch arrives as ctrl+wheel and gets more travel. */
export const wheelZoomFactor = (event: WheelEvent): number => {
    const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    return Math.exp(-event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.0015));
};

const CLICK_SLOP = 3;

export interface CanvasGestureOptions {
    /** Elements inside `element` that are controls, not the picture (a selector): no gesture starts on them. */
    ignore?: string;
}

/**
 * Listens on `element` and reports gestures to `handlers()` (read at event
 * time, so the caller's state is always current). Returns the undo. The wheel
 * is taken (not passive) only when the viewer handles it.
 */
export function attachCanvasGestures(
    element: HTMLElement,
    handlers: () => CanvasGestureHandlers,
    options: CanvasGestureOptions = {},
): () => void {
    const ignored = (event: Event) =>
        Boolean(options.ignore) && event.target instanceof Element && event.target !== element && Boolean(event.target.closest(options.ignore!));
    const local = (event: MouseEvent): CanvasPoint => {
        const rect = element.getBoundingClientRect();
        return [event.clientX - rect.left, event.clientY - rect.top];
    };
    const points = new Map<number, CanvasPoint>();
    let pinch: { distance: number; spreadX: number; center: CanvasPoint } | null = null;
    let downAt: CanvasPoint | null = null;
    let moved = false;

    const pinchState = () => {
        const [a, b] = [...points.values()];
        return {
            distance: Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), 1e-6),
            spreadX: Math.max(Math.abs(a[0] - b[0]), 20),
            center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as CanvasPoint,
        };
    };

    const onDown = (event: PointerEvent) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (ignored(event)) return;
        try { element.setPointerCapture(event.pointerId); } catch { /* not capturable */ }
        if (points.size === 0) handlers().onDragChange?.(true);
        points.set(event.pointerId, local(event));
        pinch = points.size >= 2 ? pinchState() : null;
        downAt = local(event);
        // A second finger makes it a gesture, never a click.
        moved = points.size >= 2;
    };
    const onMove = (event: PointerEvent) => {
        const at = local(event);
        const previous = points.get(event.pointerId);
        if (!previous) {
            handlers().onHover?.(at, event);
            return;
        }
        points.set(event.pointerId, at);
        if (downAt && Math.hypot(at[0] - downAt[0], at[1] - downAt[1]) > CLICK_SLOP) moved = true;
        if (points.size >= 2) {
            const next = pinchState();
            const last = pinch ?? next;
            handlers().onPinch?.(
                next.distance / last.distance,
                next.center,
                next.center[0] - last.center[0],
                next.center[1] - last.center[1],
                next.spreadX / last.spreadX,
            );
            pinch = next;
        } else {
            handlers().onPan?.(at[0] - previous[0], at[1] - previous[1], at, event);
        }
    };
    const onUp = (event: PointerEvent) => {
        const had = points.delete(event.pointerId);
        pinch = points.size >= 2 ? pinchState() : null;
        if (points.size > 0) return;
        if (had) handlers().onDragChange?.(false);
        if (had && !moved && downAt) handlers().onClick?.(downAt, event);
        downAt = null;
    };
    const onLeave = (event: PointerEvent) => {
        if (points.size === 0) handlers().onHover?.(null, event);
    };
    const onDoubleClick = (event: MouseEvent) => {
        if (!ignored(event)) handlers().onDoubleClick?.(local(event), event);
    };
    const onWheel = (event: WheelEvent) => {
        const handle = handlers().onWheel;
        if (!handle || ignored(event)) return;
        event.preventDefault();
        handle(wheelZoomFactor(event), local(event), event);
    };

    element.addEventListener('pointerdown', onDown);
    element.addEventListener('pointermove', onMove);
    element.addEventListener('pointerup', onUp);
    element.addEventListener('pointercancel', onUp);
    element.addEventListener('pointerleave', onLeave);
    element.addEventListener('dblclick', onDoubleClick);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
        element.removeEventListener('pointerdown', onDown);
        element.removeEventListener('pointermove', onMove);
        element.removeEventListener('pointerup', onUp);
        element.removeEventListener('pointercancel', onUp);
        element.removeEventListener('pointerleave', onLeave);
        element.removeEventListener('dblclick', onDoubleClick);
        element.removeEventListener('wheel', onWheel);
    };
}

/* Pure helpers behind the piano roll's zoom: the limits both zoom axes share
   and the two-finger pinch. Nothing here touches the DOM, so vitest (node)
   can pin the arithmetic down. The player feeds it viewport-local points. */

/* ── Limits (Ctrl+wheel and pinch share them) ─────────────────────── */

export const MIN_TICK_WIDTH = 0.01;
export const MAX_TICK_WIDTH = 5;
export const MIN_KEY_HEIGHT = 6;
export const MAX_KEY_HEIGHT = 60;

export const clampTickWidth = (w: number) => Math.max(MIN_TICK_WIDTH, Math.min(MAX_TICK_WIDTH, w));
/** Key heights are kept on a quarter pixel. The keys column is 128 stacked
    divs, and layout snaps each height to its own grid (1/64 px in Chromium,
    1/60 in Firefox) while the canvas draws the exact value, so an arbitrary
    height drifts the bottom keys off their notes by up to a pixel. A quarter
    pixel is exact on both grids. */
export const KEY_HEIGHT_STEP = 0.25;
export const clampKeyHeight = (h: number) =>
    Math.round(Math.max(MIN_KEY_HEIGHT, Math.min(MAX_KEY_HEIGHT, h)) / KEY_HEIGHT_STEP) * KEY_HEIGHT_STEP;

/* ── Pinch ────────────────────────────────────────────────────────── */

export interface Point { x: number; y: number }

/** The roll is zoomed per axis: time and pitch are different units, so a
    single scale would never fit both. Fingers held side by side zoom time,
    fingers held one above the other zoom pitch, and a diagonal zooms both.
    The axes are fixed when the pinch starts so that the minor axis cannot
    wobble while the hand moves. */
export const PINCH_AXIS_LOCK_DEG = 30;
/** Below this span (px) an axis is too short to divide by: it stays put. */
export const PINCH_MIN_AXIS_SPAN = 24;

export interface PinchStart {
    /** Which axes this pinch zooms. The other one only pans. */
    zoomX: boolean;
    zoomY: boolean;
    spanX: number;
    spanY: number;
    /** Content point (tick, key row) under the midpoint at the start. */
    tick: number;
    row: number;
    tickWidth: number;
    keyHeight: number;
}

export interface PinchView {
    tickWidth: number;
    keyHeight: number;
    scrollLeft: number;
    scrollTop: number;
}

/** `allowX: false` is the piano keys column, which has no time axis. */
export function beginPinch(
    a: Point,
    b: Point,
    view: PinchView,
    allowX = true,
): PinchStart {
    const spanX = Math.abs(b.x - a.x);
    const spanY = Math.abs(b.y - a.y);
    const angle = (Math.atan2(spanY, spanX) * 180) / Math.PI;
    const mid = midpoint(a, b);
    return {
        zoomX: allowX && angle < 90 - PINCH_AXIS_LOCK_DEG && spanX >= PINCH_MIN_AXIS_SPAN,
        zoomY: (!allowX || angle > PINCH_AXIS_LOCK_DEG) && spanY >= PINCH_MIN_AXIS_SPAN,
        spanX,
        spanY,
        tick: (view.scrollLeft + mid.x) / view.tickWidth,
        row: (view.scrollTop + mid.y) / view.keyHeight,
        tickWidth: view.tickWidth,
        keyHeight: view.keyHeight,
    };
}

/** The view that keeps the content point first under the fingers' midpoint
    under their current midpoint: zooming and two-finger panning in one.
    Scroll offsets are not clamped here; the scroll container does that. */
export function pinchView(start: PinchStart, a: Point, b: Point): PinchView {
    const mid = midpoint(a, b);
    const tickWidth = start.zoomX
        ? clampTickWidth(start.tickWidth * (Math.abs(b.x - a.x) / start.spanX))
        : start.tickWidth;
    const keyHeight = start.zoomY
        ? clampKeyHeight(start.keyHeight * (Math.abs(b.y - a.y) / start.spanY))
        : start.keyHeight;
    return {
        tickWidth,
        keyHeight,
        scrollLeft: start.tick * tickWidth - mid.x,
        scrollTop: start.row * keyHeight - mid.y,
    };
}

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * What the browser's live view sends of the user's hand (BrowserLive.tsx,
 * browser-server-chromium-2026-11-29.md): the modifier keys as CDP counts them, which
 * keys go as keys (the rest arrive as text), and where a point of the view is on the page.
 */

/** CDP's bits of the modifier keys. */
export const modifiersOf = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number =>
    (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

/** A key that types nothing, or one held with Ctrl or ⌘ (but a paste, which comes as text). */
export const sentAsKey = (event: { key: string; ctrlKey: boolean; metaKey: boolean }): boolean => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() !== 'v') return true;
    return event.key.length > 1 && event.key !== 'Unidentified' && event.key !== 'Process' && event.key !== 'Dead';
};

/**
 * Where a point of the view is on the page (CSS pixels): the frame is drawn whole and
 * centred (`object-fit: contain`) in a box of `box` size, and shows a page of `page` size.
 */
export const pagePoint = (
    at: { x: number; y: number },
    box: { width: number; height: number },
    page: { width: number; height: number },
): { x: number; y: number } => {
    if (box.width <= 0 || box.height <= 0 || page.width <= 0 || page.height <= 0) return { x: 0, y: 0 };
    const scale = Math.min(box.width / page.width, box.height / page.height);
    const left = (box.width - page.width * scale) / 2;
    const top = (box.height - page.height * scale) / 2;
    return {
        x: Math.min(Math.max((at.x - left) / scale, 0), page.width),
        y: Math.min(Math.max((at.y - top) / scale, 0), page.height),
    };
};

/**
 * Where a point of the page (CSS pixels) is drawn in a box of `box` size (the frame whole and
 * centred), and at what scale: the other way of [`pagePoint`].
 */
export const viewPoint = (
    at: { x: number; y: number },
    box: { width: number; height: number },
    page: { width: number; height: number },
): { x: number; y: number; scale: number } => {
    if (box.width <= 0 || box.height <= 0 || page.width <= 0 || page.height <= 0) return { x: 0, y: 0, scale: 1 };
    const scale = Math.min(box.width / page.width, box.height / page.height);
    return {
        x: (box.width - page.width * scale) / 2 + at.x * scale,
        y: (box.height - page.height * scale) / 2 + at.y * scale,
        scale,
    };
};

/**
 * A box drawn on the view (`box`'s CSS pixels, corners in any order) as the frame's own pixels
 * (`bitmap`: the canvas's, drawn whole and centred in `view`), held to the frame; null when it
 * misses the frame.
 */
export const markedArea = (
    box: { x0: number; y0: number; x1: number; y1: number },
    view: { width: number; height: number },
    bitmap: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | null => {
    if (view.width <= 0 || view.height <= 0 || bitmap.width <= 0 || bitmap.height <= 0) return null;
    const scale = Math.min(view.width / bitmap.width, view.height / bitmap.height);
    const left = (view.width - bitmap.width * scale) / 2;
    const top = (view.height - bitmap.height * scale) / 2;
    const toX = (x: number) => Math.max(0, Math.min(bitmap.width, (x - left) / scale));
    const toY = (y: number) => Math.max(0, Math.min(bitmap.height, (y - top) / scale));
    const x0 = toX(Math.min(box.x0, box.x1));
    const x1 = toX(Math.max(box.x0, box.x1));
    const y0 = toY(Math.min(box.y0, box.y1));
    const y1 = toY(Math.max(box.y0, box.y1));
    if (x1 - x0 < 1 || y1 - y0 < 1) return null;
    return { x: Math.round(x0), y: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0) };
};

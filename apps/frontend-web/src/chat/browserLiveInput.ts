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

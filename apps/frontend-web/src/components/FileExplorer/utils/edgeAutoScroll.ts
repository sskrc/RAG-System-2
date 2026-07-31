const FILE_SCROLL_REGION_SELECTOR = '[data-file-scroll-region="true"]';

export const EDGE_SCROLL_ZONE_PX = 80;
export const EDGE_SCROLL_MIN_PX = 2;
export const EDGE_SCROLL_MAX_PX = 18;

export interface VisibleScrollBounds {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

/**
 * List view has its own scrolling row region so its header can stay fixed,
 * while grid view scrolls the outer explorer container.
 */
export const resolveFileScrollElement = (
    fileNavigator: HTMLElement,
    fallback: HTMLElement | null,
): HTMLElement | null => (
    fileNavigator.querySelector<HTMLElement>(FILE_SCROLL_REGION_SELECTOR) ?? fallback
);

export const getVisibleScrollBounds = (scroller: HTMLElement): VisibleScrollBounds | null => {
    const rect = scroller.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportBottom = viewport
        ? viewport.offsetTop + viewport.height
        : document.documentElement.clientHeight;
    const viewportRight = viewport
        ? viewport.offsetLeft + viewport.width
        : document.documentElement.clientWidth;
    const bounds = {
        top: Math.max(rect.top, viewportTop),
        right: Math.min(rect.right, viewportRight),
        bottom: Math.min(rect.bottom, viewportBottom),
        left: Math.max(rect.left, viewportLeft),
    };

    return bounds.bottom > bounds.top && bounds.right > bounds.left ? bounds : null;
};

/**
 * Return the number of pixels to scroll on this animation frame. Speed ramps
 * up as the pointer approaches (or passes) the visible top/bottom edge.
 */
export const getEdgeScrollDelta = (
    bounds: VisibleScrollBounds,
    pointerY: number,
): number => {
    const edgeZone = Math.min(
        EDGE_SCROLL_ZONE_PX,
        Math.max(0, (bounds.bottom - bounds.top) / 3),
    );
    if (edgeZone <= 0) return 0;

    if (pointerY < bounds.top + edgeZone) {
        const strength = Math.min(1, (bounds.top + edgeZone - pointerY) / edgeZone);
        return -Math.ceil(
            EDGE_SCROLL_MIN_PX
            + (strength * (EDGE_SCROLL_MAX_PX - EDGE_SCROLL_MIN_PX)),
        );
    }

    if (pointerY > bounds.bottom - edgeZone) {
        const strength = Math.min(1, (pointerY - (bounds.bottom - edgeZone)) / edgeZone);
        return Math.ceil(
            EDGE_SCROLL_MIN_PX
            + (strength * (EDGE_SCROLL_MAX_PX - EDGE_SCROLL_MIN_PX)),
        );
    }

    return 0;
};

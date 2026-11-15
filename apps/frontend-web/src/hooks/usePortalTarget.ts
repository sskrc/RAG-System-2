import { useCallback, useSyncExternalStore } from 'react';

/**
 * Where a component that lays itself over the page draws.
 *
 * ConfirmDialog, MediaLightbox and OverlayScrollbar used to draw on `<body>`
 * (the scrollbar on `#root`) and took no say in it. An app that wears its
 * own colours on a layer of its own -- the AI chat keeps one on `<body>`
 * (`data-ai-chat-layer`) -- found them outside it, in the kit's colours
 * (a design from the ui-kit repository, which has been taken apart). They now take `container`, and this
 * is how each one reads it:
 *
 *  - `undefined` (not given): the place they always drew, `fallback()`.
 *  - an element: that element, for as long as it is in the document. When it
 *    is taken out while the component is still drawn, the component moves to
 *    `fallback()`: a dialog drawn into a detached node is a dialog nobody can
 *    see, and its keyboard scope (exclusive) would still be held.
 *  - `null`: the element is not there yet (a `useState` that a ref callback
 *    fills). Nothing is drawn until it is, and nothing is held.
 *
 * What the layer does is the same wherever it is drawn: the bands of
 * z-index, `inert` underneath, focus in and back, and Escape are
 * useModalLayer's, and it reads the place from the DOM, not from `<body>`.
 * One thing is the app's to see to: `position: fixed` and the bands count
 * from the container's own stacking context, so a container that makes one
 * (a `transform`, `filter`, or `z-index` on a positioned element) lays the
 * layer over what is inside that context only.
 */
export const usePortalTarget = (
    container: HTMLElement | null | undefined,
    fallback: () => HTMLElement | null,
): HTMLElement | null => {
    const subscribe = useCallback((notify: () => void) => {
        if (!container) return () => undefined;
        // Taking the container, or an ancestor of it, out of the document is a
        // change of the tree below the document.
        const observer = new MutationObserver(notify);
        observer.observe(container.ownerDocument, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [container]);
    const attached = useSyncExternalStore(
        subscribe,
        () => (container ? container.isConnected : true),
        () => true,
    );
    if (container === null) return null;
    if (container && attached) return container;
    return typeof document === 'undefined' ? null : fallback();
};

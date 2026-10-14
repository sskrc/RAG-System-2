import { useCallback, useRef } from 'react';

/**
 * A modal dialog keeps the rest of the app out of reach while it is open.
 *
 * `aria-modal="true"` only tells assistive technology to stop reading outside
 * the dialog; Tab and the pointer still went to the explorer behind the
 * preview and to the page behind every dialog (unnamed-icon-buttons-remaining-2026-10-14.md).
 * While a layer is open, everything underneath it carries `inert`, and focus
 * goes into the dialog and comes back to where it was when the dialog closes.
 *
 * What is underneath is every sibling on the way up from the dialog, wherever
 * it is drawn — inside the app, in a portal of its own, or inside another
 * dialog (a viewer's drawer inside the preview):
 *
 *  - except a backdrop (`.modal-backdrop`, `[data-modal-backdrop]`), which
 *    sits next to the card and still has to take the click that closes it.
 *    A backdrop that is itself a dialog, or holds one, is a layer underneath
 *    and does go inert: the people page draws its group dialog as the
 *    backdrop, and its delete confirmation opens beside it.
 *  - and at `<body>`, only the app (`#root`) and the layers already open. The
 *    other children of body are what open dialogs put there themselves — a
 *    menu or a popover portalled out of a dialog — and they stay live.
 *
 * Layers can close in any order, so `inert` is counted per element and taken
 * off when the last layer that wanted it closes. An element that was inert
 * before any layer opened is left alone.
 */

/** How many open layers want each element inert. */
const inertCounts = new Map<Element, number>();
/** The body-level element of every open layer, oldest first. */
const layerRoots: Element[] = [];
/** The dialog element of every open layer, oldest first. Two layers can share a root (a drawer inside the preview). */
const layerDialogs: Element[] = [];

const UNRENDERED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK']);

const bodyLevel = (element: Element): Element => {
    let current = element;
    while (current.parentElement && current.parentElement !== document.body) current = current.parentElement;
    return current;
};

const BACKDROP = '.modal-backdrop, [data-modal-backdrop]';
const MODAL = '[aria-modal="true"]';

const underneath = (dialog: Element): Element[] => {
    const found: Element[] = [];
    for (let current: Element = dialog; current.parentElement; current = current.parentElement) {
        const parent = current.parentElement;
        for (const sibling of Array.from(parent.children)) {
            if (sibling === current || UNRENDERED.has(sibling.tagName)) continue;
            if (parent === document.body) {
                if (sibling.id === 'root' || layerRoots.includes(sibling)) found.push(sibling);
                continue;
            }
            if (sibling.matches(BACKDROP) && !sibling.matches(MODAL) && !sibling.querySelector(MODAL)) continue;
            found.push(sibling);
        }
        if (parent === document.body) break;
    }
    return found;
};

/** Opens a layer for `dialog`; the returned function closes it. */
export const openModalLayer = (dialog: HTMLElement): (() => void) => {
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = bodyLevel(dialog);
    const owned: Element[] = [];
    for (const element of underneath(dialog)) {
        const count = inertCounts.get(element) ?? 0;
        if (count === 0) {
            if (element.hasAttribute('inert')) continue;
            element.setAttribute('inert', '');
        }
        inertCounts.set(element, count + 1);
        owned.push(element);
    }
    layerRoots.push(root);
    layerDialogs.push(dialog);

    // Into the dialog, unless something in it already took focus (an
    // `autoFocus` field commits before this runs). The container itself is
    // `tabindex="-1"`, which the focus ring in index.css leaves alone.
    const focusDialog = () => {
        if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
        dialog.focus({ preventScroll: true });
    };
    if (!dialog.contains(document.activeElement)) focusDialog();

    // The dialog's own content can take the focused element away with it —
    // the preview's previous card slides out with the button that had focus.
    // Focus then falls to <body>, outside every layer; put it back on the
    // dialog while this is the top layer.
    const keepFocus = new MutationObserver(() => {
        const active = document.activeElement;
        if ((!active || active === document.body) && layerDialogs[layerDialogs.length - 1] === dialog && dialog.isConnected) focusDialog();
    });
    keepFocus.observe(dialog, { childList: true, subtree: true });

    return () => {
        keepFocus.disconnect();
        for (const element of owned) {
            const count = (inertCounts.get(element) ?? 1) - 1;
            if (count > 0) {
                inertCounts.set(element, count);
            } else {
                inertCounts.delete(element);
                element.removeAttribute('inert');
            }
        }
        const index = layerRoots.lastIndexOf(root);
        if (index >= 0) layerRoots.splice(index, 1);
        const dialogIndex = layerDialogs.lastIndexOf(dialog);
        if (dialogIndex >= 0) layerDialogs.splice(dialogIndex, 1);

        // Back to where focus was, unless the user has since put it somewhere
        // outside the dialog on purpose.
        const active = document.activeElement;
        const focusWasInDialog = !active || active === document.body || dialog.contains(active);
        if (focusWasInDialog && returnFocus?.isConnected && !returnFocus.closest('[inert]')) {
            returnFocus.focus({ preventScroll: true });
        }
    };
};

/**
 * A callback ref for the element that carries `role="dialog"` and
 * `aria-modal="true"`. The layer is open exactly while that element is
 * mounted, so it follows the dialog through conditional rendering and exit
 * animations without an `open` flag of its own.
 *
 * It handles both ways a callback ref is let go: React 19 calls the returned
 * cleanup, and framer-motion's `motion.*` components call the ref with `null`.
 */
export const useModalLayer = <T extends HTMLElement = HTMLElement>() => {
    const close = useRef<(() => void) | null>(null);
    return useCallback((element: T | null) => {
        close.current?.();
        close.current = null;
        if (!element) return undefined;
        const closeThis = openModalLayer(element);
        close.current = closeThis;
        return () => {
            if (close.current !== closeThis) return;
            close.current = null;
            closeThis();
        };
    }, []);
};

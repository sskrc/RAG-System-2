import { useCallback, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { isImeComposing } from './ime';
import useEventCallback from './useEventCallback';

/**
 * A modal dialog keeps the rest of the page out of reach while it is open.
 *
 * `aria-modal="true"` only tells assistive technology to stop reading outside
 * the dialog; Tab and the pointer still went to what is behind it. While a
 * dialog is open, everything underneath it carries `inert`, focus goes into the
 * dialog and comes back to where it was when the dialog closes, and the dialog
 * owns the keyboard: no key typed in it reaches the page's own handlers.
 *
 * **What it holds, it holds in the document, not in this module.** A page may
 * hold more than one chat (and more than one copy of this code), and the
 * dialogs of all of them stack in one document. So the count of how many open
 * dialogs want an element inert is `data-chat-inert` on the element, and the
 * order the dialogs were opened in is `data-chat-modal` on each dialog (the
 * greatest is the top one; `data-chat-keys` says it holds the keyboard). There
 * is no `Map` here and no listener on `window` or `document`: the keys come to
 * the dialog's own `onKeyDown`, which React hears on the root and on the layer
 * that dialogs are drawn in (chat-ui-standalone-u1c1-2026-11-14.md, M1).
 *
 * What is underneath is every sibling on the way up from the dialog, wherever
 * it is drawn: in the chat, in the layer of its own, or inside another dialog.
 *
 *  - except a backdrop (`[data-chat-backdrop]`), which sits next to the card
 *    and still has to take the click that closes it. A backdrop that is itself
 *    a dialog, or holds one, is a layer underneath and does go inert.
 *  - and at `<body>`, **everything** besides `script`, `style`, `link` and
 *    `template`: the page's own root, whatever else the page put there, and the
 *    layers of other chats that have a dialog open. The exception is a chat
 *    layer (`data-ai-chat-layer`) with no dialog open: it is where the dialogs
 *    this one opens next are drawn (a confirm over the drawer), so it stays
 *    live.
 *
 * Layers can close in any order, so `inert` is counted per element and taken off
 * when the last dialog that wanted it closes. An element that was inert before
 * any dialog opened (no count on it) is left alone.
 */

const INERT_COUNT = 'data-chat-inert';
const ORDER = 'data-chat-modal';
/**
 * On what holds the keyboard while it is open (a dialog; the model menu, which is no dialog): the page's own
 * handlers that listen in the capture phase of `window`, where the chat cannot stop a key, leave a key
 * that was typed in it to the chat (README.md).
 */
const KEYS = 'data-chat-keys';
/** On `<html>`: how many open dialogs hold the page's own scrolling, and what its inline `overflow-x`, `overflow-y` and `scrollbar-gutter` were. */
const SCROLL_LOCK = 'data-chat-scroll-lock';
const SCROLL_WAS = 'data-chat-scroll-was';
/** A sibling that takes the click that closes the dialog beside it. */
const BACKDROP = '[data-chat-backdrop]';
const LAYER = '[data-ai-chat-layer]';
const MODAL = '[aria-modal="true"]';
const UNRENDERED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK']);

const openDialogs = (document: Document): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[${ORDER}]`)];

const orderOf = (dialog: Element): number => Number(dialog.getAttribute(ORDER)) || 0;

/** The dialog opened last of those still open: the one that has the keyboard. */
const topDialog = (document: Document): HTMLElement | null => {
    let top: HTMLElement | null = null;
    for (const dialog of openDialogs(document)) if (top === null || orderOf(dialog) > orderOf(top)) top = dialog;
    return top;
};

/** The siblings on the way up from `dialog` that the page must not reach while it is open. */
const underneath = (dialog: HTMLElement): Element[] => {
    const { body } = dialog.ownerDocument;
    const found: Element[] = [];
    for (let current: Element = dialog; current.parentElement; current = current.parentElement) {
        const parent: Element = current.parentElement;
        for (const sibling of Array.from(parent.children)) {
            if (sibling === current || UNRENDERED.has(sibling.tagName)) continue;
            if (parent === body) {
                // A chat's layer with nothing open in it is where this dialog's own children go.
                if (sibling.matches(LAYER) && sibling.querySelector(`[${ORDER}]`) === null) continue;
            } else if (sibling.matches(BACKDROP) && !sibling.matches(MODAL) && sibling.querySelector(MODAL) === null) {
                continue;
            }
            found.push(sibling);
        }
        if (parent === body) break;
    }
    return found;
};

/** One property of `<html>`'s inline style, as it was: value and priority (`''` for neither). */
type Written = [value: string, priority: string];
interface ScrollWas {
    x: Written;
    y: Written;
    gutter: Written;
    /** Whether the gutter was set at all (a page whose scrollbar takes no room is given none). */
    gutterSet: boolean;
}

const writtenOf = (style: CSSStyleDeclaration, name: string): Written => [style.getPropertyValue(name), style.getPropertyPriority(name)];

/** What `<html>` had of its own, as the first dialog wrote it down; nothing, if the page has taken the note away or changed it. */
const scrollWas = (html: HTMLElement): ScrollWas => {
    const none: ScrollWas = { x: ['', ''], y: ['', ''], gutter: ['', ''], gutterSet: false };
    try {
        const was: unknown = JSON.parse(html.getAttribute(SCROLL_WAS) ?? '');
        const written = (value: unknown): value is Written => Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === 'string');
        if (typeof was === 'object' && was !== null) {
            const { x, y, gutter, gutterSet } = was as Record<string, unknown>;
            if (written(x) && written(y) && written(gutter) && typeof gutterSet === 'boolean') return { x, y, gutter, gutterSet };
        }
    } catch {
        // Not the note it was.
    }
    return none;
};

/**
 * Holds the page's own scrolling while a dialog is open: a wheel or a touch over the dialog or its backdrop
 * would otherwise scroll the page behind it (a backdrop that is a scroll container with `overscroll-behavior:
 * contain` does not stop that: it has nothing to scroll, so the wheel goes on to the page). Counted on
 * `<html>` like the `inert` (through the CSSOM, so a `style-src` without `'unsafe-inline'` allows it). A page whose
 * scrollbar takes room keeps that room (`scrollbar-gutter: stable`) so what is behind the dialog does not shift.
 *
 * What the page wrote on `<html>` is put back as it was, each longhand by itself (`overflow-y: scroll`
 * alone is a page's own `overflow` for the one axis, and the shorthand cannot say that), value and
 * priority. A value the page changed while the dialog was open is the page's now and is left.
 */
const lockPageScroll = (document: Document): (() => void) => {
    const html = document.documentElement;
    const count = Number(html.getAttribute(SCROLL_LOCK)) || 0;
    if (count === 0) {
        const { style } = html;
        const takesRoom = (document.defaultView?.innerWidth ?? html.clientWidth) - html.clientWidth > 0;
        const was: ScrollWas = { x: writtenOf(style, 'overflow-x'), y: writtenOf(style, 'overflow-y'), gutter: writtenOf(style, 'scrollbar-gutter'), gutterSet: takesRoom };
        html.setAttribute(SCROLL_WAS, JSON.stringify(was));
        style.setProperty('overflow-x', 'hidden');
        style.setProperty('overflow-y', 'hidden');
        if (takesRoom) style.setProperty('scrollbar-gutter', 'stable');
    }
    html.setAttribute(SCROLL_LOCK, String(count + 1));
    return () => {
        const left = (Number(html.getAttribute(SCROLL_LOCK)) || 1) - 1;
        if (left > 0) {
            html.setAttribute(SCROLL_LOCK, String(left));
            return;
        }
        const was = scrollWas(html);
        const { style } = html;
        const give = (name: string, ours: string, [value, priority]: Written) => {
            // Not ours any more: the page wrote it while the dialog was open, and that is what it wants.
            if (style.getPropertyValue(name) !== ours) return;
            if (value) style.setProperty(name, value, priority);
            else style.removeProperty(name);
        };
        give('overflow-x', 'hidden', was.x);
        give('overflow-y', 'hidden', was.y);
        if (was.gutterSet) give('scrollbar-gutter', 'stable', was.gutter);
        if (html.getAttribute('style') === '') html.removeAttribute('style');
        html.removeAttribute(SCROLL_LOCK);
        html.removeAttribute(SCROLL_WAS);
    };
};

/** Where focus goes when a dialog opens, if not on the dialog itself: an element of it, or nothing. */
export type InitialFocus = (dialog: HTMLElement) => HTMLElement | null | undefined;

/**
 * Opens a dialog for `dialog`; the returned function closes it, once (a second call does nothing: it
 * would take another dialog's count off the same elements).
 *
 * Focus is taken from where it is when the dialog opens, to be given back when it closes. A field of the
 * dialog that took focus by `autoFocus` did so before this runs, so the focus here is the field's and
 * there is nowhere to give it back to: a dialog with a field to start in names it by `initialFocus`.
 */
export const openModalLayer = (dialog: HTMLElement, initialFocus?: InitialFocus): (() => void) => {
    const { ownerDocument: document } = dialog;
    const returnFocus = document.activeElement instanceof HTMLElement && !dialog.contains(document.activeElement) ? document.activeElement : null;
    const owned: Element[] = [];
    for (const element of underneath(dialog)) {
        const count = Number(element.getAttribute(INERT_COUNT)) || 0;
        if (count === 0) {
            if (element.hasAttribute('inert')) continue;
            element.setAttribute('inert', '');
        }
        element.setAttribute(INERT_COUNT, String(count + 1));
        owned.push(element);
    }
    dialog.setAttribute(ORDER, String(Math.max(0, ...openDialogs(document).map(orderOf)) + 1));
    dialog.setAttribute(KEYS, '');
    const unlockScroll = lockPageScroll(document);

    // Into the dialog: where it says (`initialFocus`), else unless something in it already took focus, on the
    // dialog. The dialog itself is `tabindex="-1"`: focusable by script and by a click on its text, not by Tab.
    const focusDialog = () => {
        if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
        dialog.focus({ preventScroll: true });
    };
    const start = initialFocus?.(dialog) ?? null;
    if (start !== null && dialog.contains(start)) start.focus({ preventScroll: true });
    else if (!dialog.contains(document.activeElement)) focusDialog();

    // The dialog's own content can take the focused element away with it, and a click on what is not a control
    // (its backdrop) leaves focus on `<body>`, outside every dialog. Put it back on the dialog while this is the
    // top one: Escape is heard where focus is.
    const keepFocus = () => {
        const active = document.activeElement;
        if ((!active || active === document.body) && topDialog(document) === dialog && dialog.isConnected) focusDialog();
    };
    const watch = new MutationObserver(keepFocus);
    watch.observe(dialog, { childList: true, subtree: true });
    // `relatedTarget` is null when focus is going nowhere. When it is going to another element it is not null, and
    // that element has not got it yet when this runs (the browser sets `activeElement` to `<body>` for the
    // `focusout` and a microtask runs before the new element has it): taking focus back then would take it from
    // a click on a control of the dialog itself. `hasFocus` tells the window being left (the user in another
    // tab keeps the field they were in) from the pointer going to what is no control (a backdrop).
    const onFocusOut = (event: FocusEvent) => {
        if (event.relatedTarget === null) queueMicrotask(() => { if (document.hasFocus()) keepFocus(); });
    };
    dialog.addEventListener('focusout', onFocusOut);

    let closed = false;
    return () => {
        if (closed) return;
        closed = true;
        watch.disconnect();
        dialog.removeEventListener('focusout', onFocusOut);
        for (const element of owned) {
            const count = (Number(element.getAttribute(INERT_COUNT)) || 1) - 1;
            if (count > 0) {
                element.setAttribute(INERT_COUNT, String(count));
            } else {
                element.removeAttribute(INERT_COUNT);
                element.removeAttribute('inert');
            }
        }
        dialog.removeAttribute(ORDER);
        dialog.removeAttribute(KEYS);
        unlockScroll();

        // Back to where focus was, unless the user has since put it somewhere outside the dialog on purpose.
        const active = document.activeElement;
        const focusWasInDialog = !active || active === document.body || dialog.contains(active);
        if (focusWasInDialog && returnFocus?.isConnected && !returnFocus.closest('[inert]')) {
            returnFocus.focus({ preventScroll: true });
        }
    };
};

/**
 * What a dialog does with a key typed in it, and the only thing it does:
 * Escape closes it (not while an input method is composing: Escape then
 * cancels the composition, and not a repeat of a key held down), and no key goes further up than the dialog, so the
 * page's own handlers (the `keydown` of its document) never hear a key meant
 * for the dialog. A field's own handler has run before this (React runs the
 * target's first), and a menu inside the dialog that takes Escape for itself
 * stops it there.
 */
export const dialogKeyDown = (event: KeyboardEvent, onEscape?: () => void): void => {
    event.stopPropagation();
    if (event.key !== 'Escape' || isImeComposing(event)) return;
    event.preventDefault();
    // A key held down repeats: the first Escape closes the dialog on top, and the ones that follow it are not asked
    // to close the one below (the page's own keyboard did not take a repeat either).
    if (event.repeat) return;
    onEscape?.();
};

/**
 * `{ layerRef, onKeyDown }` for the element that carries `role="dialog"` and
 * `aria-modal="true"`: spread both on it. The dialog is open exactly while that
 * element is mounted, so it follows the dialog through conditional rendering and
 * exit animations without an `open` flag of its own.
 *
 * A dialog with a field to start in names it in `options.initialFocus` and has no `autoFocus` on it: the field
 * would take focus before the dialog opens, and focus would have nowhere to go back to on close.
 *
 * `layerRef` handles both ways a callback ref is let go: React 19 calls the returned
 * cleanup, and framer-motion's `motion.*` components call it with `null`.
 */
export const useChatModalLayer = <T extends HTMLElement = HTMLElement>(onEscape?: () => void, options: { initialFocus?: InitialFocus } = {}) => {
    const close = useRef<(() => void) | null>(null);
    // The latest `initialFocus` when the dialog opens, with `layerRef` still one function.
    const initialFocus = useEventCallback<[HTMLElement], HTMLElement | null | undefined>((dialog) => options.initialFocus?.(dialog));
    const layerRef = useCallback((element: T | null) => {
        close.current?.();
        close.current = null;
        if (!element) return undefined;
        const closeThis = openModalLayer(element, initialFocus);
        close.current = closeThis;
        return () => {
            if (close.current !== closeThis) return;
            close.current = null;
            closeThis();
        };
    }, [initialFocus]);
    // Stable, so a dialog that is given it is not drawn again for it, and the latest `onEscape` when a key comes.
    const onKeyDown = useEventCallback((event: KeyboardEvent) => dialogKeyDown(event, onEscape));
    return { layerRef, onKeyDown };
};

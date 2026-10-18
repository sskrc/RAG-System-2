import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';

/**
 * The browser's history, for the whole app: the one module that writes it
 * and the one popstate listener (architecture-review-router-2026-10-18.md).
 *
 * Ten files wrote `history` themselves and eight listened for popstate, and
 * the photos page was reached from the file preview by pushing its URL and
 * dispatching a fake PopStateEvent. Here:
 *
 *  - a page's place is its URL (`/photos?person=5`); a link to it comes from
 *    the page that owns it, and `navigate` goes there;
 *  - what an entry has open on top of the page (a preview, a folder, a
 *    person) is a *mark* in `history.state`, one key per owner
 *    (`historyMark`), so Back can tell "close it" from "leave the page";
 *  - `onHistoryPop` / `useHistoryPop` hear Back and Forward, in the order the
 *    listeners came;
 *  - `useLocationValue` re-renders when a derived value of the URL changes
 *    (the shell's tab), whoever moved it.
 */

type HistoryState = Record<string, unknown>;

/** Mark keys to set (a value) or to remove (`undefined`). */
export type StatePatch = Record<string, unknown>;

const stateObject = (state: unknown): HistoryState => (
    state && typeof state === 'object' ? state as HistoryState : {}
);

const pathOf = (url: URL) => `${url.pathname}${url.search}${url.hash}`;

/** The current entry's URL; a copy, safe to change. */
export const currentUrl = (): URL => new URL(window.location.href);

/** The current entry's query. */
export const currentQuery = (): URLSearchParams => new URLSearchParams(window.location.search);

const moveListeners = new Set<() => void>();
const notifyMove = () => {
    for (const listener of [...moveListeners]) listener();
};

const applyPatch = (base: HistoryState, patch: StatePatch | undefined): HistoryState => {
    if (!patch) return base;
    const next = { ...base };
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete next[key];
        else next[key] = value;
    }
    return next;
};

const resolve = (to: URL | string | null): string => (
    to === null ? pathOf(currentUrl()) : pathOf(typeof to === 'string' ? new URL(to, window.location.href) : to)
);

/**
 * A new entry on top, at `to`, carrying the current entry's marks with
 * `patch` applied. Something opened over the page (a preview, a folder).
 */
export const pushEntry = (to: URL | string | null, patch?: StatePatch) => {
    window.history.pushState(applyPatch(stateObject(window.history.state), patch), '', resolve(to));
    notifyMove();
};

/**
 * The current entry changed in place: its URL (`null` keeps it) and its
 * marks (`patch`). Nothing happens when neither changes.
 */
export const replaceEntry = (to: URL | string | null, patch?: StatePatch) => {
    const next = resolve(to);
    const state = stateObject(window.history.state);
    const nextState = applyPatch(state, patch);
    const marksChanged = patch !== undefined && Object.keys(patch).some((key) => state[key] !== nextState[key]);
    if (next === pathOf(currentUrl()) && !marksChanged) return;
    window.history.replaceState(nextState, '', next);
    notifyMove();
};

/** The current entry's query with `params` set (`null` removes one); the marks stay. */
export const setQuery = (params: Record<string, string | null>) => {
    const url = currentUrl();
    for (const [key, value] of Object.entries(params)) {
        if (value === null) url.searchParams.delete(key);
        else url.searchParams.set(key, value);
    }
    replaceEntry(url);
};

/**
 * Another page of the app: a new entry with no marks (the page starts from
 * its URL), or the current one replaced. Staying on the same URL does nothing.
 */
export const navigate = (to: string, { replace = false }: { replace?: boolean } = {}) => {
    const next = resolve(to);
    if (next === pathOf(currentUrl())) return;
    if (replace) window.history.replaceState(null, '', next);
    else window.history.pushState(null, '', next);
    notifyMove();
};

export const goBack = () => window.history.back();
export const goForward = () => window.history.forward();

/** One owner's key in `history.state`. */
export interface HistoryMark<T> {
    /** The mark on the current entry, or on `state` (a popstate's). */
    read: (state?: unknown) => T | null;
    /** A patch that sets the mark. */
    set: (value: T) => StatePatch;
    /** A patch that removes the mark. */
    remove: () => StatePatch;
    /** Removes the mark from the current entry, when it has one. */
    clear: () => void;
}

/** `parse` turns what is stored back into a value, or null when it is not one (an old shape, another app). */
export const historyMark = <T>(key: string, parse: (raw: unknown) => T | null): HistoryMark<T> => ({
    read: (state = window.history.state) => {
        const raw = stateObject(state)[key];
        return raw === undefined ? null : parse(raw);
    },
    set: (value) => ({ [key]: value }),
    remove: () => ({ [key]: undefined }),
    clear: () => {
        if (key in stateObject(window.history.state)) replaceEntry(null, { [key]: undefined });
    },
});

/** A record-shaped mark's value, or null. */
export const markRecord = (raw: unknown): Record<string, unknown> | null => (
    raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
);

let markSequence = 0;
/** A unique id for an entry a mark opens: Back over it can be told from Back over another. */
export const markId = (kind: string) => `${kind}-${Date.now()}-${++markSequence}`;

type PopListener = (event: PopStateEvent) => void;
const popListeners = new Set<PopListener>();

const onPopState = (event: PopStateEvent) => {
    for (const listener of [...popListeners]) listener(event);
    notifyMove();
};

/** Back or Forward: `listener` runs after the browser moved, in the order the listeners came. Returns the undo. */
export const onHistoryPop = (listener: PopListener) => {
    if (popListeners.size === 0) window.addEventListener('popstate', onPopState);
    popListeners.add(listener);
    return () => {
        popListeners.delete(listener);
        if (popListeners.size === 0) window.removeEventListener('popstate', onPopState);
    };
};

/** `onHistoryPop` for as long as the component is mounted; `listener` sees fresh props and state. */
export const useHistoryPop = (listener: PopListener) => {
    const run = useEffectEvent(listener);
    useEffect(() => onHistoryPop((event) => run(event)), []);
};

const subscribeMove = (listener: () => void) => {
    moveListeners.add(listener);
    const stopPop = onHistoryPop(() => {});
    return () => {
        moveListeners.delete(listener);
        stopPop();
    };
};

/**
 * A value derived from the current URL (`select` must return a primitive or
 * a stable value), kept current through every move: Back, Forward, `navigate`
 * and entries pushed or replaced. Re-renders only when the value changes.
 */
export const useLocationValue = <T>(select: (url: URL) => T): T => (
    useSyncExternalStore(subscribeMove, () => select(currentUrl()))
);

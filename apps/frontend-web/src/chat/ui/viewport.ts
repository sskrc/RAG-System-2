import { useCallback, useSyncExternalStore } from 'react';

/**
 * The two questions the chat's layout asks of the screen: is it narrow
 * (`COMPACT_WIDTH` or less), and is it narrow or short (a phone on its side is
 * 844 x 390: wide, and not much room to spend). Both are media queries, so
 * the stylesheet's `@media` blocks and these hooks read the same condition;
 * `viewport.test.ts` holds the numbers here to the ones in the stylesheets.
 */
export const COMPACT_WIDTH = 768;
export const SHORT_HEIGHT = 480;

export const NARROW_QUERY = `(max-width: ${COMPACT_WIDTH}px)`;
export const COMPACT_QUERY = `${NARROW_QUERY}, (max-height: ${SHORT_HEIGHT}px)`;

const useMediaQuery = (query: string): boolean => {
    const subscribe = useCallback((notify: () => void) => {
        const list = window.matchMedia(query);
        list.addEventListener('change', notify);
        return () => list.removeEventListener('change', notify);
    }, [query]);
    return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
};

/** Whether the screen wants the compact chrome: narrow, or short. */
export const useIsCompact = (): boolean => useMediaQuery(COMPACT_QUERY);

/** Whether the screen is narrow (a drawer instead of a side column). */
export const useIsMobile = (): boolean => useMediaQuery(NARROW_QUERY);

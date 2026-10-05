import { useEffect, useState, type RefObject } from 'react';
import { CONTAINER } from '../../../../theme/breakpoints';

// Width of the viewer's own root element (not the window): previews live inside
// overlays and sidebars, so responsive decisions must follow the container.
// The number itself lives with the other breakpoints; this is the name the
// viewers import.
export const NARROW_BREAKPOINT = CONTAINER.VIEWER_NARROW;

export function useElementWidth<T extends HTMLElement>(ref: RefObject<T | null>): number {
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) setWidth(e.contentRect.width);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return width;
}

/** Both sides of the viewer's root, for layouts that turn on its shape as well as its width. */
export function useElementSize<T extends HTMLElement>(ref: RefObject<T | null>): { width: number; height: number } {
    const [size, setSize] = useState({ width: 0, height: 0 });
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) {
                const { width, height } = e.contentRect;
                setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return size;
}

/**
 * Side panel open state that follows the layout: closed by default on narrow
 * containers, open on wide ones, and a manual toggle sticks until the layout
 * class (narrow / wide) changes again.
 */
export function usePanelOpen(narrow: boolean, compact: boolean) {
    const [pref, setPref] = useState<{ narrow: boolean; open: boolean } | null>(null);
    const open = compact ? false : (pref && pref.narrow === narrow ? pref.open : !narrow);
    const toggle = () => setPref({ narrow, open: !open });
    const close = () => setPref({ narrow, open: false });
    return { open, toggle, close };
}

import { useEffect, useRef, useState, type RefObject } from 'react';
import { CONTAINER } from '../../../../theme/breakpoints';

// Width of the viewer's own root element (not the window): previews live inside
// overlays and sidebars, so responsive decisions must follow the container.
// The number itself lives with the other breakpoints; this is the name the
// viewers import.
export const NARROW_BREAKPOINT = CONTAINER.VIEWER_NARROW;

/**
 * Watches the element `ref` holds after each commit. A viewer that parses its file first renders a
 * loading pane, and the element it measures (the drawing's scroll area) comes with the result: an
 * observer set up once, on mount, found `ref.current` empty and never measured it (the phylogeny
 * tree stayed blank). So the element is looked at on every commit and
 * observed again when it is another one, or when it has appeared.
 */
function useObservedElement<T extends HTMLElement>(ref: RefObject<T | null>, onSize: (width: number, height: number) => void): void {
    const observed = useRef<{ el: T; ro: ResizeObserver } | null>(null);
    const report = useRef(onSize);
    useEffect(() => {
        report.current = onSize;
    });
    useEffect(() => {
        const el = ref.current;
        if (observed.current?.el === el) return;
        observed.current?.ro.disconnect();
        observed.current = null;
        if (!el) return;
        const ro = new ResizeObserver(entries => {
            for (const e of entries) report.current(e.contentRect.width, e.contentRect.height);
        });
        ro.observe(el);
        observed.current = { el, ro };
    });
    useEffect(() => () => {
        observed.current?.ro.disconnect();
        observed.current = null;
    }, []);
}

export function useElementWidth<T extends HTMLElement>(ref: RefObject<T | null>): number {
    const [width, setWidth] = useState(0);
    useObservedElement(ref, w => setWidth(w));
    return width;
}

/** Both sides of the viewer's root, for layouts that turn on its shape as well as its width. */
export function useElementSize<T extends HTMLElement>(ref: RefObject<T | null>): { width: number; height: number } {
    const [size, setSize] = useState({ width: 0, height: 0 });
    useObservedElement(ref, (width, height) => setSize(prev => (prev.width === width && prev.height === height ? prev : { width, height })));
    return size;
}

/**
 * Side panel open state that follows the layout: closed by default on narrow
 * containers, open on wide ones, and a manual toggle sticks until the layout
 * class (narrow / wide) changes again.
 */
export function usePanelOpen(narrow: boolean) {
    const [pref, setPref] = useState<{ narrow: boolean; open: boolean } | null>(null);
    const open = pref && pref.narrow === narrow ? pref.open : !narrow;
    const toggle = () => setPref({ narrow, open: !open });
    const close = () => setPref({ narrow, open: false });
    return { open, toggle, close };
}

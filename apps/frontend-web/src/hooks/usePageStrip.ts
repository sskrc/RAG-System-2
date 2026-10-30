import { useEffect, useEffectEvent, useRef, useState } from 'react';

/** Below this many pixels from the page's edge, a smooth scroll counts as arrived. */
const ARRIVED_PX = 1;

/**
 * A strip of full-width pages that scroll sideways (the shared page's
 * download / files / photos), and the number of the page in view.
 *
 * The number is one state with one meaning: the page the strip shows. A swipe
 * writes it from the scroll position. A tab (`goTo`) writes it first and then
 * scrolls there smoothly; the pages the scroll passes on the way are not
 * "the page" and are not written back, so the tab does not flicker through
 * them. A touch or the wheel on the strip ends that scroll. A page that went
 * away (`pageCount` shrank) is clamped when read, not written back by an
 * effect.
 */
export const usePageStrip = (pageCount: number) => {
    const [page, setPage] = useState(0);
    const [strip, setStrip] = useState<HTMLDivElement | null>(null);
    // The page a tab's smooth scroll is heading to; null when no scroll is.
    const headingRef = useRef<number | null>(null);
    const lastPage = Math.max(0, pageCount - 1);
    const activePage = Math.min(page, lastPage);

    const widthOf = (element: HTMLElement) => element.clientWidth || 1;

    const syncFromScroll = useEffectEvent((element: HTMLDivElement) => {
        const heading = headingRef.current;
        if (heading !== null) {
            if (Math.abs(element.scrollLeft - widthOf(element) * heading) < ARRIVED_PX) headingRef.current = null;
            return;
        }
        setPage(Math.max(0, Math.min(Math.round(element.scrollLeft / widthOf(element)), lastPage)));
    });
    const keepPageInView = useEffectEvent((element: HTMLDivElement) => {
        element.scrollTo({ left: widthOf(element) * activePage, behavior: 'auto' });
    });

    useEffect(() => {
        if (!strip) return undefined;
        // A strip that has just been mounted (the page came back from the
        // password screen) starts at the first page: show the one it is on.
        keepPageInView(strip);
        const onScroll = () => syncFromScroll(strip);
        const onScrollEnd = () => {
            headingRef.current = null;
            syncFromScroll(strip);
        };
        const onUserInput = () => { headingRef.current = null; };
        const onResize = () => keepPageInView(strip);
        strip.addEventListener('scroll', onScroll, { passive: true });
        strip.addEventListener('scrollend', onScrollEnd);
        strip.addEventListener('touchstart', onUserInput, { passive: true });
        strip.addEventListener('wheel', onUserInput, { passive: true });
        window.addEventListener('resize', onResize);
        window.visualViewport?.addEventListener('resize', onResize);
        return () => {
            strip.removeEventListener('scroll', onScroll);
            strip.removeEventListener('scrollend', onScrollEnd);
            strip.removeEventListener('touchstart', onUserInput);
            strip.removeEventListener('wheel', onUserInput);
            window.removeEventListener('resize', onResize);
            window.visualViewport?.removeEventListener('resize', onResize);
        };
    }, [strip]);

    /** Show page `index`: the tab's click. */
    const goTo = (index: number) => {
        if (!strip) return;
        const next = Math.max(0, Math.min(index, lastPage));
        setPage(next);
        const left = widthOf(strip) * next;
        headingRef.current = Math.abs(strip.scrollLeft - left) < ARRIVED_PX ? null : next;
        strip.scrollTo({ left, behavior: 'smooth' });
    };

    return { activePage, goTo, stripRef: setStrip };
};

/* The device pixel ratio, as a value a screen can read and be told changes.

   It changes when the window moves to another monitor or the page is zoomed, and a `resize` event does not always come with it
   (the layout may keep its size). What does tell is the media query for the ratio it has now: it stops matching when the ratio
   changes, and the next query is made for the new ratio. */

import { useSyncExternalStore } from 'react';

function subscribe(listener: () => void): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
    let query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const changed = () => {
        query.removeEventListener('change', changed);
        query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        query.addEventListener('change', changed);
        listener();
    };
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
}

const read = (): number => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);

export function useDevicePixelRatio(): number {
    return useSyncExternalStore(subscribe, read, () => 1);
}

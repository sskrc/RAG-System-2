/* The display's clock: `requestAnimationFrame`, and the person's wish for less motion.

   The meters and the keyboard are drawn from the player's position at each frame, on a canvas, and not by React:
   a render per frame would redo the whole screen for a thing that has no state of its own. `prefers-reduced-motion`
   is read here, once and when it changes: the loop then draws a few times a second instead of at every frame, and
   the meters (fmMeter.ts) stop falling. */

import { useEffect, useSyncExternalStore } from 'react';
import { useEventCallback } from '@sskrc/ui-kit/hooks/useEventCallback';

const QUERY = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(listener: () => void): () => void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
    const query = window.matchMedia(QUERY);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
}

const reducedMotionNow = (): boolean => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches;

export function usePrefersReducedMotion(): boolean {
    return useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, () => false);
}

/** Calls `tick(nowMs, dtSec)` at every animation frame while mounted; with `reduced`, no oftener than REDUCED_INTERVAL_MS. */
const REDUCED_INTERVAL_MS = 250;

export function useFrameLoop(tick: (nowMs: number, dtSec: number) => void, reduced: boolean): void {
    const run = useEventCallback(tick);
    useEffect(() => {
        let handle = 0;
        let last = performance.now();
        const frame = (now: number) => {
            handle = requestAnimationFrame(frame);
            const elapsed = now - last;
            if (reduced && elapsed < REDUCED_INTERVAL_MS) return;
            last = now;
            run(now, Math.min(elapsed, 250) / 1000);
        };
        handle = requestAnimationFrame(frame);
        return () => cancelAnimationFrame(handle);
    }, [run, reduced]);
}

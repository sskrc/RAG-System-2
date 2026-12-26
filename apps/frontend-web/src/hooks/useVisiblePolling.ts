import { useEffect, useEffectEvent } from 'react';

/**
 * Runs `read` now and every `everyMs` while the page is shown.
 *
 * A hidden page asks for nothing. Shown again, it reads once if a turn was
 * due meanwhile, however many were. A read still running when the next is due
 * is not joined by a second one.
 *
 * `source` is what is read from: another one is read at once. `read` is given
 * `current`, false once the page has left or the source has changed, for an
 * answer that comes too late.
 */
export function useVisiblePolling(read: (current: () => boolean) => Promise<void>, everyMs: number, source?: unknown) {
    const run = useEffectEvent(read);

    useEffect(() => {
        let startedAt: number | null = null;
        let running = false;
        let live = true;

        const tick = () => {
            if (running || document.visibilityState === 'hidden') return;
            running = true;
            startedAt = Date.now();
            void run(() => live).finally(() => {
                running = false;
            });
        };
        const onShown = () => {
            if (startedAt === null || Date.now() - startedAt >= everyMs) tick();
        };

        tick();
        const timer = window.setInterval(tick, everyMs);
        document.addEventListener('visibilitychange', onShown);
        return () => {
            live = false;
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onShown);
        };
    }, [everyMs, source]);
}

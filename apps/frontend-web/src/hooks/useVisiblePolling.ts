import { useEffect, useEffectEvent } from 'react';

/**
 * Runs `read` now and every `everyMs` while the page is shown.
 *
 * A hidden page asks for nothing. Shown again, it reads once if a turn was
 * due meanwhile, however many were. A read still running when the next is due
 * is not joined by a second one.
 */
export function useVisiblePolling(read: () => Promise<void>, everyMs: number) {
    const run = useEffectEvent(read);

    useEffect(() => {
        let startedAt: number | null = null;
        let running = false;

        const tick = () => {
            if (running || document.visibilityState === 'hidden') return;
            running = true;
            startedAt = Date.now();
            void run().finally(() => {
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
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onShown);
        };
    }, [everyMs]);
}

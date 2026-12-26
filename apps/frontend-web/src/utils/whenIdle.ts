/** Runs `work` once the page has nothing else to do, within a few seconds; returns the cancel. */
export const whenIdle = (work: () => void): (() => void) => {
    if (typeof window.requestIdleCallback === 'function') {
        const handle = window.requestIdleCallback(work, { timeout: 5_000 });
        return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(work, 1_000);
    return () => window.clearTimeout(timer);
};

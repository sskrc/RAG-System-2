/**
 * How long a hidden page keeps its sync streams before it lets them go.
 *
 * Over plain HTTP a browser talks to one site over at most 6 connections, for
 * all its tabs together, and every open event stream holds one. Two streams per
 * tab left nothing after three tabs, and the next file read or editor load
 * waited for a stream to close (editor-open-speed-2026-12-15.md S1). A short
 * look at another tab keeps them; a longer one gives them back.
 */
export const HIDDEN_RELEASE_MS = 10_000;

/**
 * Calls `release` once the page has stayed hidden for `HIDDEN_RELEASE_MS`, and
 * `resume` when it is shown again after a release. Returns the stop.
 */
export const releaseWhileHidden = (release: () => void, resume: () => void): (() => void) => {
    if (typeof document === 'undefined') return () => undefined;
    let timer: number | null = null;
    let released = false;
    const onChange = () => {
        if (document.visibilityState === 'hidden') {
            if (timer === null && !released) {
                timer = window.setTimeout(() => {
                    timer = null;
                    released = true;
                    release();
                }, HIDDEN_RELEASE_MS);
            }
            return;
        }
        if (timer !== null) {
            window.clearTimeout(timer);
            timer = null;
        }
        if (released) {
            released = false;
            resume();
        }
    };
    document.addEventListener('visibilitychange', onChange);
    // A page opened in a background tab starts hidden.
    onChange();
    return () => {
        document.removeEventListener('visibilitychange', onChange);
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
    };
};

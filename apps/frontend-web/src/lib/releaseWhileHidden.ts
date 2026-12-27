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
 * Calls `release` when the browser puts the page away, and `resume` when it
 * brings it back. Returns the stop.
 *
 * Leaving a page does not end it: the browser may keep it, frozen, for the
 * back button (the back-forward cache), and a frozen page keeps its open event
 * streams and the connections under them. A few pages opened one after the
 * other held all 6, and the next page waited about 50 seconds for its HTML
 * (bfcache-event-streams-2026-12-27.md).
 */
export const releaseWhilePutAway = (release: () => void, resume: () => void): (() => void) => {
    if (typeof window === 'undefined') return () => undefined;
    let away = false;
    const onPageHide = () => {
        if (away) return;
        away = true;
        release();
    };
    const onPageShow = () => {
        if (!away) return;
        away = false;
        resume();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
    };
};

/**
 * Calls `release` once the page has stayed hidden for `HIDDEN_RELEASE_MS`, and
 * `resume` when it is shown again after a release. A page put away for
 * the back button lets go at once (`releaseWhilePutAway`). Returns the stop.
 */
export const releaseWhileHidden = (release: () => void, resume: () => void): (() => void) => {
    if (typeof document === 'undefined') return () => undefined;
    let timer: number | null = null;
    let released = false;
    let away = false;
    const letGo = () => {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        if (released) return;
        released = true;
        release();
    };
    const onChange = () => {
        // Put away: `pageshow` says when it is back, whatever its visibility says before.
        if (away) return;
        if (document.visibilityState === 'hidden') {
            if (timer === null && !released) {
                timer = window.setTimeout(letGo, HIDDEN_RELEASE_MS);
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
    const stopPutAway = releaseWhilePutAway(() => {
        away = true;
        letGo();
    }, () => {
        away = false;
        onChange();
    });
    // A page opened in a background tab starts hidden.
    onChange();
    return () => {
        document.removeEventListener('visibilitychange', onChange);
        stopPutAway();
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
    };
};

/**
 * How the player goes from the made preview to the original without the viewer
 * noticing (video-original-handoff-2026-12-24.md). The original runs hidden
 * and silent under the preview until both show the same moment; only then do
 * they change places. This is the decision taken at each look at the two
 * elements; `useSourceHandoff` carries it out.
 */

/** The two are together: within half a frame at 30 a second. */
const TOGETHER_SECONDS = 0.015;
/** Together for this many looks in a row before the swap. */
const SETTLED_LOOKS = 3;
/** How far ahead of the preview the original is first sent, to be ready when the preview gets there. */
export const FIRST_LEAD_SECONDS = 0.6;
const MAX_LEAD_SECONDS = 8;
/** Further apart than this, a seek is quicker than catching up. */
const CATCH_UP_SECONDS = 0.5;
/** What the original must have loaded ahead, so that it does not stall right after the swap. */
const BUFFER_SECONDS = 2;

export interface HandoffView {
    preview: {
        time: number;
        /** The chosen rate, the long press included. */
        rate: number;
        /** Paused, ended or broken: its picture does not move. */
        still: boolean;
        seeking: boolean;
    };
    original: {
        time: number;
        duration: number;
        paused: boolean;
        seeking: boolean;
        readyState: number;
        /** Seconds loaded ahead of `time`; Infinity when loaded to the end. */
        buffered: number;
    };
    /** Where the original was last sent, or null. */
    aimed: number | null;
    /** How far ahead it is sent. */
    lead: number;
    /** Looks in a row the two were together. */
    settled: number;
    /** The connection cannot keep ahead of the film: swap as soon as there is a picture. */
    overdue: boolean;
}

export type HandoffStep =
    | { kind: 'wait' }
    /** Send the original to `to`, paused; `lead` is the one to use from now on. */
    | { kind: 'aim'; to: number; lead: number }
    | { kind: 'pause' }
    | { kind: 'play' }
    /** Run the original at `rate`; `together` says whether this look counts as settled. */
    | { kind: 'rate'; rate: number; together: boolean }
    | { kind: 'swap' };

const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
const HAVE_ENOUGH_DATA = 4;

export const planHandoff = (view: HandoffView): HandoffStep => {
    const { preview, original, aimed } = view;
    if (original.readyState < 1 || preview.seeking) return { kind: 'wait' };
    const end = Number.isFinite(original.duration) ? original.duration : Number.POSITIVE_INFINITY;

    if (preview.still) {
        if (!original.paused) return { kind: 'pause' };
        const here = Math.min(preview.time, end);
        // `aimed`, not the element's time: a browser may round what it was sent to.
        if (aimed !== here) return { kind: 'aim', to: here, lead: FIRST_LEAD_SECONDS };
        if (original.seeking || original.readyState < HAVE_CURRENT_DATA) return { kind: 'wait' };
        return view.settled >= 1 ? { kind: 'swap' } : { kind: 'rate', rate: preview.rate, together: true };
    }

    const ahead = original.time - preview.time;
    const aim = (lead: number): HandoffStep => ({ kind: 'aim', to: Math.min(preview.time + lead * preview.rate, end), lead });
    if (aimed === null) return aim(view.lead);
    // The viewer moved the preview away from where the original was sent.
    if (ahead > (view.lead + 1) * preview.rate) return aim(view.lead);

    const loaded = !original.seeking
        && original.readyState >= HAVE_FUTURE_DATA
        && (original.readyState >= HAVE_ENOUGH_DATA || original.buffered >= BUFFER_SECONDS);
    const started = !original.seeking && original.readyState >= HAVE_FUTURE_DATA;
    if (view.overdue && started) return original.paused ? { kind: 'play' } : { kind: 'swap' };

    if (ahead < -CATCH_UP_SECONDS * preview.rate) {
        // A seek under way is let finish: starting over each time would never land.
        if (original.seeking) return { kind: 'wait' };
        return aim(Math.min(MAX_LEAD_SECONDS, view.lead * 2));
    }
    if (original.paused) return loaded && ahead <= 0 ? { kind: 'play' } : { kind: 'wait' };
    if (!loaded) return { kind: 'rate', rate: preview.rate, together: false };
    const together = Math.abs(ahead) <= TOGETHER_SECONDS;
    if (together && view.settled >= SETTLED_LOOKS) return { kind: 'swap' };
    // Hidden and silent, so its speed can close the gap. It goes on within
    // TOGETHER_SECONDS too: the original comes from behind and would otherwise
    // stay at that edge, always a little late.
    const factor = Math.min(1.5, Math.max(0.5, 1 - ahead * 4));
    return { kind: 'rate', rate: preview.rate * factor, together };
};

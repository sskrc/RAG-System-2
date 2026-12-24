import { useEffect, useEffectEvent, type RefObject } from 'react';
import { FIRST_LEAD_SECONDS, planHandoff } from './sourceHandoffPlan';

/** How often the two elements are looked at. */
const LOOK_MS = 40;
/** The sound passes from one to the other over this long: a hard cut clicks. */
const FADE_MS = 80;
/**
 * The volume nobody hears. Not 0: Chrome does not play a sound at 0, and
 * starting it when the volume leaves 0 sets the film back by 10 to 30 ms.
 */
const UNHEARD = 0.001;
/** After this long without coming together, a picture that may stall is better than none. */
const OVERDUE_MS = 30_000;

interface SourceHandoff {
    /** The original is asked for and the preview is still the one shown. */
    active: boolean;
    /** Another file or another URL starts over. */
    sourceKey: string;
    previewRef: RefObject<HTMLVideoElement | null>;
    originalRef: RefObject<HTMLVideoElement | null>;
    volume: number;
    rate: number;
    /** Make the original the shown element, before the next paint. */
    onSwap: (original: HTMLVideoElement) => void;
    onFail: () => void;
}

const bufferedAhead = (video: HTMLVideoElement): number => {
    for (let i = 0; i < video.buffered.length; i += 1) {
        if (video.buffered.start(i) > video.currentTime + 0.1 || video.buffered.end(i) < video.currentTime) continue;
        const end = video.buffered.end(i);
        return end >= video.duration - 0.25 ? Number.POSITIVE_INFINITY : end - video.currentTime;
    }
    return 0;
};

/**
 * Brings the original level with the preview, under it, and swaps the two
 * there. What to do at each look is `planHandoff`'s. The preview is never
 * touched before the swap, so whatever the viewer does meanwhile (a seek, a
 * pause, another rate) is the preview's as always and the original follows.
 */
export const useSourceHandoff = ({ active, sourceKey, previewRef, originalRef, volume, rate, onSwap, onFail }: SourceHandoff) => {
    const chosen = useEffectEvent(() => ({ volume, rate }));
    const swapped = useEffectEvent(onSwap);
    const failed = useEffectEvent(onFail);

    useEffect(() => {
        const preview = previewRef.current;
        const original = originalRef.current;
        if (!active || !preview || !original) return undefined;

        const begun = performance.now();
        let aimed: number | null = null;
        let lead = FIRST_LEAD_SECONDS;
        let settled = 0;
        let fadeStart: number | null = null;
        // The sound can join too, unheard: not where a page may not set the volume
        // (iOS), nor where the browser refuses to play it.
        original.volume = UNHEARD;
        let soundJoins = original.volume < 0.01;
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const still = () => preview.paused || preview.ended || preview.error !== null;

        const swap = () => {
            done = true;
            // A dub keeps the film silent: the original takes that over too.
            const muted = preview.muted;
            const playing = !preview.paused && !preview.ended;
            original.playbackRate = chosen().rate;
            swapped(original);
            original.muted = muted;
            original.volume = chosen().volume;
            // The preview broke while playing: the original goes on.
            if (playing && original.paused) void original.play().catch(() => {});
            preview.pause();
        };

        const endFade = () => {
            fadeStart = null;
            original.volume = UNHEARD;
            preview.volume = chosen().volume;
        };

        /** One step of the sound's passing over; the last one swaps. */
        const fade = () => {
            if (still() || preview.seeking || original.paused) {
                endFade();
                settled = 0;
                return LOOK_MS;
            }
            const share = Math.min(1, (performance.now() - fadeStart!) / FADE_MS);
            const level = chosen().volume;
            preview.volume = Math.max(Math.min(level, UNHEARD), level * (1 - share));
            original.volume = Math.max(Math.min(level, UNHEARD), level * share);
            if (share === 1) swap();
            return 10;
        };

        /**
         * Unmuting starts the sound's own path, which costs the film some
         * hundredths of a second. So it is done unheard while the two still
         * come together, not at the swap.
         */
        const joinSound = () => {
            const silent = !soundJoins || preview.muted;
            // The player writes the chosen volume to both elements when it changes.
            if (!silent && original.volume > UNHEARD) original.volume = UNHEARD;
            if (original.muted === silent) return;
            original.muted = silent;
            settled = 0;
        };

        const look = () => {
            const step = planHandoff({
                preview: { time: preview.currentTime, rate: chosen().rate, still: still(), seeking: preview.seeking && preview.error === null },
                original: {
                    time: original.currentTime,
                    duration: original.duration,
                    paused: original.paused,
                    seeking: original.seeking,
                    readyState: original.readyState,
                    buffered: bufferedAhead(original),
                },
                aimed,
                lead,
                settled,
                overdue: performance.now() - begun > OVERDUE_MS,
            });
            if (step.kind !== 'rate') settled = 0;
            switch (step.kind) {
                case 'aim':
                    aimed = step.to;
                    lead = step.lead;
                    original.pause();
                    original.currentTime = step.to;
                    break;
                case 'pause':
                    original.pause();
                    break;
                case 'play':
                    original.playbackRate = chosen().rate;
                    original.play().catch((error: unknown) => {
                        // Our own pause ends a play that has not begun; that is no failure.
                        if (done || (error instanceof DOMException && error.name === 'AbortError')) return;
                        if (!original.muted) {
                            soundJoins = false;
                            original.muted = true;
                            return;
                        }
                        done = true;
                        clearTimeout(timer);
                        failed();
                    });
                    break;
                case 'rate':
                    settled = step.together ? settled + 1 : 0;
                    if (original.playbackRate !== step.rate) original.playbackRate = step.rate;
                    if (!original.paused) joinSound();
                    break;
                case 'swap':
                    original.playbackRate = chosen().rate;
                    if (still() || original.muted || preview.muted) {
                        swap();
                    } else {
                        fadeStart = performance.now();
                    }
                    break;
                default:
            }
            return LOOK_MS;
        };

        const run = () => {
            const next = fadeStart === null ? look() : fade();
            if (!done) timer = setTimeout(run, next);
        };
        original.muted = true;
        run();
        return () => {
            clearTimeout(timer);
            if (done) return;
            done = true;
            if (fadeStart !== null) endFade();
            original.pause();
            original.muted = true;
        };
    }, [active, sourceKey, previewRef, originalRef]);
};

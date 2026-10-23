import { useCallback, useEffect, useState } from 'react';

/** The speeds the playback offers, in the order the speed button cycles them. */
export const PLAYBACK_SPEEDS = [1, 2, 0.5] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

/** A step `delta` away from `index`, wrapping at both ends. */
export const wrapStep = (index: number, delta: number, count: number): number =>
    count > 0 ? (((index + delta) % count) + count) % count : 0;

/** The speed after `speed` in `PLAYBACK_SPEEDS`. */
export const nextSpeed = (speed: PlaybackSpeed): PlaybackSpeed =>
    PLAYBACK_SPEEDS[(PLAYBACK_SPEEDS.indexOf(speed) + 1) % PLAYBACK_SPEEDS.length];

/**
 * Plays a sequence of timed steps (an animated cursor's): one timer for the
 * current step, so a step's own duration holds and a pause stops on it.
 * Stepping by hand pauses, as a frame-by-frame look expects.
 */
export const useFramePlayback = (durationsMs: readonly number[]) => {
    const count = durationsMs.length;
    const [index, setIndex] = useState(0);
    const [playing, setPlaying] = useState(true);
    const [speed, setSpeed] = useState<PlaybackSpeed>(1);
    const current = count > 0 ? Math.min(index, count - 1) : 0;

    useEffect(() => {
        if (!playing || count < 2) return undefined;
        const timer = window.setTimeout(
            () => setIndex((i) => wrapStep(Math.min(i, count - 1), 1, count)),
            durationsMs[current] / speed,
        );
        return () => window.clearTimeout(timer);
    }, [playing, count, current, durationsMs, speed]);

    const step = useCallback((delta: number) => {
        setPlaying(false);
        setIndex((i) => wrapStep(Math.min(i, count - 1), delta, count));
    }, [count]);

    return {
        index: current,
        playing,
        speed,
        togglePlaying: useCallback(() => setPlaying((p) => !p), []),
        step,
        cycleSpeed: useCallback(() => setSpeed(nextSpeed), []),
    };
};

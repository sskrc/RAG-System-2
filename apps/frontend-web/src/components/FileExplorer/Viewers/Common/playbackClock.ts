/* The playback clock the MIDI player and the FM music player share.

   One anchor ties song time to the AudioContext clock at one point:
   `positionSec` of the song sits at `startedAtCtx` on the context clock, and
   from there the song runs `rate` song seconds per context second. Everything
   a player shows or schedules (the playhead, every note, every meter) is
   derived from that anchor, so the paths cannot drift apart. A rate of 0 holds
   the song where it is (a pause, or a stream that ran dry).

   It was midiTiming.ts's (midi-player-timing-2026-09-20.md); the FM player
   reads the same type and the same arithmetic instead of a copy
   (fm-music-viewer-2026-11-14.md 3.3). The parts that are about notes and
   Set Tempo stay in midiTiming.ts. */

export interface PlaybackAnchor {
    /** Song position (seconds) at the anchor. */
    positionSec: number;
    /** AudioContext time the song reaches `positionSec`. */
    startedAtCtx: number;
    /** Song seconds per context second; 1 plays the song at its own speed, 0 holds it. */
    rate: number;
}

/** When playback (re)starts, the anchor is placed this far ahead of the
    context clock. The first scheduler pass then still finds the notes at
    the start position in the future instead of already late. */
export const START_LATENCY_SEC = 0.05;

/** Song position at `ctxNow`; holds at the anchor until the clock reaches it. */
export function songSecondsAt(anchor: PlaybackAnchor, ctxNow: number): number {
    return anchor.positionSec + Math.max(0, ctxNow - anchor.startedAtCtx) * anchor.rate;
}

/**
 * The anchor re-cut at `ctxNow` for a new rate. The song position at
 * `ctxNow` is the same under both, so the song does not jump; only its speed
 * from there on changes. Still inside the start hold nothing has played at
 * the old rate yet, so the anchor just takes the new one.
 */
export function retimeAnchor(anchor: PlaybackAnchor, rate: number, ctxNow: number): PlaybackAnchor {
    if (ctxNow <= anchor.startedAtCtx) return { ...anchor, rate };
    return { positionSec: songSecondsAt(anchor, ctxNow), startedAtCtx: ctxNow, rate };
}

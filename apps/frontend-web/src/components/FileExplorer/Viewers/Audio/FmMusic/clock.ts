/* Where the FM player's clock comes from, and whether it may play sound at all
   (fm-music-viewer-2026-11-14.md 3.3).

   The sound's clock is the AudioContext's. Where there is no AudioContext to
   play with (the page is on plain HTTP, as dev is), the player still runs, with
   no sound, on `performance.now()`. Both give the same PlaybackAnchor
   (Common/playbackClock.ts), so what is drawn does not know which it has. */

export type AudioCapability =
    /** The page can play through an AudioWorklet. */
    | 'ok'
    /** Not a secure context (plain HTTP): the browser does not give out `audioWorklet`. */
    | 'insecure'
    /** A secure context whose browser has no AudioWorklet. */
    | 'unsupported';

export interface CapabilityProbe {
    isSecureContext: boolean;
    hasAudioWorkletNode: boolean;
    /** `'audioWorklet' in AudioContext.prototype` */
    contextHasAudioWorklet: boolean;
}

/**
 * Whether sound can be played. `AudioWorkletNode` is defined even over plain HTTP; only
 * `AudioContext.prototype.audioWorklet` is missing there (docs/fm-audio.md, "CSP の実測"), so
 * `isSecureContext` decides first, as TrackerPlayer's check does, and the rest is for a browser
 * that has no Worklet at all.
 */
export function audioCapability(probe: CapabilityProbe): AudioCapability {
    if (!probe.isSecureContext) return 'insecure';
    if (!probe.hasAudioWorkletNode || !probe.contextHasAudioWorklet) return 'unsupported';
    return 'ok';
}

export function probeAudioCapability(): AudioCapability {
    return audioCapability({
        isSecureContext: typeof window !== 'undefined' && window.isSecureContext,
        hasAudioWorkletNode: typeof AudioWorkletNode !== 'undefined',
        contextHasAudioWorklet: typeof AudioContext !== 'undefined' && 'audioWorklet' in AudioContext.prototype,
    });
}

/** The clock of a silent run, in seconds: the same kind of number as `AudioContext.currentTime`. */
export function silentNow(): number {
    return performance.now() / 1000;
}

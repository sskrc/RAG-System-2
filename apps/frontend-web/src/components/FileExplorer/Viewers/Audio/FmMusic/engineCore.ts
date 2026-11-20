/* What an engine does for the Worker (fm-music-viewer-2026-11-14.md 3.2).

   The WASM's C functions differ from engine to engine; each engine has a core
   that speaks this, and EngineSession (the Worker's logic) knows nothing else.
   A call that the engine refuses throws FmEngineError; a core never returns a
   negative number to its caller. */

import type { FmCoreChoice, FmErrorCode, FmFile, FmInput, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';

export class FmEngineError extends Error {
    readonly code: FmErrorCode;

    constructor(code: FmErrorCode, message: string) {
        super(message);
        this.name = 'FmEngineError';
        this.code = code;
    }
}

export interface FmEngineCore {
    /** Frames per second of the PCM `render` makes. */
    readonly sampleRate: number;
    /** The call sizes the engine takes (frames). The session stays under them. */
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    /**
     * How far ahead of the sound the session makes blocks, in seconds (absent: AHEAD_SEC, which a song wants and a keyboard does not: a key is
     * heard after the blocks that are already made).
     */
    readonly aheadSec?: number;
    /**
     * Loads a song, and the files it names, from the start. A load that is refused leaves no
     * song. Loading again is how the song is rewound (the driver writes into the song's own memory).
     * `core`: the chip cores this song (and the ones after) plays on; absent, what is set stays.
     * `track`: which song of a file that holds several (counting from 0); absent, the first. An engine whose files hold one song takes no track.
     */
    load(song: Uint8Array, files: FmFile[], rhythmRom: Uint8Array | null | undefined, core?: FmCoreChoice, track?: number): FmSongInfo;
    /** Stereo interleaved int16 for `frames` frames. A view into the engine's memory: valid until the next call. */
    render(frames: number): Int16Array;
    /** Moves the song on `frames` frames without making sound. */
    skip(frames: number): void;
    /** A copy of the state words. */
    state(): Uint32Array;
    /** How many times the song has come round to its loop point, from the words `state` gave. */
    loopCount(state: Uint32Array): number;
    /** How long the song is, found without making sound and without touching the song that plays. */
    measure(loops: number, maxTicks: number): FmMeasure;
    setMask(mask: FmMask): void;
    /** A key or a voice, for an engine that plays them (a `.syx`'s voices: syxCore.ts). A call that is out of range throws FmEngineError. */
    input?(input: FmInput): void;
    unload(): void;
}

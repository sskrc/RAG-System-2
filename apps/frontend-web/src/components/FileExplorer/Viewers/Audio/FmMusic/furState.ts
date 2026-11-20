/* The Furnace engine's state words, read as objects (the page's side).

   `fmfur_state` gives a flat array of 32-bit words; where the fields are is the wrapper's (apps/fm-audio/furnace/wrapper.cpp), and
   `fmfur_layout` tells the numbers, which the Worker passes on once (`ready`). The Worker sends the raw words of each block; the
   screen decodes the one it draws (fm-music-viewer-f10-2026-11-20.md). */

/** The numbers `fmfur_layout(i)` gives, by name (the index is the call's argument). */
export const FUR_LAYOUT_KEYS = [
    'stateWords', 'headerWords', 'voiceOff', 'voiceStride', 'voiceMax', 'spcOff', 'spcWords',
    'renderMax', 'skipMax', 'songMax', 'poolMax', 'textLines', 'sampleRate',
] as const;

export type FurLayout = Record<(typeof FUR_LAYOUT_KEYS)[number], number>;

/** Indexes of the header words (wrapper.cpp H_*). */
export const FUR_HEADER = {
    flags: 1, loopCount: 2, framesLo: 3, framesHi: 4, track: 5, trackCount: 6, voices: 7, format: 8, mask: 9,
    endFrames: 10, known: 11, loops: 12, maskHi: 13,
} as const;

/** Indexes of a voice's words (wrapper.cpp V_*). */
export const FUR_VOICE = { level: 0, note: 1, flags: 2, tone: 3, volume: 4, pitch: 5, env: 6 } as const;

/** Bits of the header's flags (FLAG_*) and of a voice's (VF_*). */
const FUR_FLAG = { loaded: 1, ended: 2, trackEnded: 4 } as const;
export const FUR_VOICE_FLAG = { sounded: 1, noKey: 2 } as const;

const NONE = 0xffffffff;

export interface FurVoice {
    /** The voice's own peak in the block, 0 to 32768. */
    level: number;
    /** Semitones from C0, or null: no key (noise, a sample, nothing playing). */
    note: number | null;
    /** The voice has sounded since the track started. */
    sounded: boolean;
    /** The voice has no key: noise or a sample. */
    noKey: boolean;
    /** The instrument the channel last played, or null. */
    tone: number | null;
    /** The channel's volume (0 to 255), or null. */
    volume: number | null;
    /** Not used (0). */
    pitch: number;
}

export interface FurState {
    ended: boolean;
    loopCount: number;
    /** Frames made or skipped since the track started (of the engine's rate). */
    frames: number;
    track: number;
    trackCount: number;
    voiceCount: number;
    /** The format, in the numbers of the wrapper (FMT_*: 1 Furnace). */
    format: number;
    mask: number;
    maskHi: number;
    voices: FurVoice[];
    /** Not used: empty. */
    dsp: Uint8Array;
}

export function decodeFurState(words: Uint32Array, layout: Record<string, number>): FurState {
    const L = layout as FurLayout;
    const voiceCount = Math.min(words[FUR_HEADER.voices], L.voiceMax);
    const voices: FurVoice[] = [];
    for (let v = 0; v < voiceCount; v++) {
        const o = L.voiceOff + L.voiceStride * v;
        const flags = words[o + FUR_VOICE.flags];
        voices.push({
            level: words[o + FUR_VOICE.level],
            note: words[o + FUR_VOICE.note] === NONE ? null : words[o + FUR_VOICE.note],
            sounded: (flags & FUR_VOICE_FLAG.sounded) !== 0,
            noKey: (flags & FUR_VOICE_FLAG.noKey) !== 0,
            tone: words[o + FUR_VOICE.tone] === NONE ? null : words[o + FUR_VOICE.tone],
            volume: words[o + FUR_VOICE.volume] === NONE ? null : words[o + FUR_VOICE.volume],
            pitch: words[o + FUR_VOICE.pitch],
        });
    }
    const dsp = new Uint8Array(L.spcWords * 4);
    for (let i = 0; i < L.spcWords; i++) {
        const word = words[L.spcOff + i];
        for (let b = 0; b < 4; b++) dsp[i * 4 + b] = (word >>> (8 * b)) & 0xff;
    }
    return {
        ended: (words[FUR_HEADER.flags] & FUR_FLAG.ended) !== 0,
        loopCount: words[FUR_HEADER.loopCount],
        frames: words[FUR_HEADER.framesLo] + words[FUR_HEADER.framesHi] * 2 ** 32,
        track: words[FUR_HEADER.track],
        trackCount: words[FUR_HEADER.trackCount],
        voiceCount,
        format: words[FUR_HEADER.format],
        mask: words[FUR_HEADER.mask],
        maskHi: words[FUR_HEADER.maskHi],
        voices,
        dsp,
    };
}

/* The GME engine's state words, read as objects (the page's side).

   `fmgme_state` gives a flat array of 32-bit words; where the fields are is the wrapper's (apps/fm-audio/gme/wrapper.cpp), and
   `fmgme_layout` tells the numbers, which the Worker passes on once (`ready`). The Worker sends the raw words of each block; the
   screen decodes the one it draws (fm-music-viewer-f8-2026-11-15.md). */

/** The numbers `fmgme_layout(i)` gives, by name (the index is the call's argument). */
export const GME_LAYOUT_KEYS = [
    'stateWords', 'headerWords', 'voiceOff', 'voiceStride', 'voiceMax', 'spcOff', 'spcWords',
    'renderMax', 'skipMax', 'songMax', 'poolMax', 'textLines', 'sampleRate',
] as const;

export type GmeLayout = Record<(typeof GME_LAYOUT_KEYS)[number], number>;

/** Indexes of the header words (wrapper.cpp H_*). */
export const GME_HEADER = {
    flags: 1, loopCount: 2, framesLo: 3, framesHi: 4, track: 5, trackCount: 6, voices: 7, format: 8, mask: 9,
    endFrames: 10, known: 11, loops: 12,
} as const;

/** Indexes of a voice's words (wrapper.cpp V_*). */
export const GME_VOICE = { level: 0, note: 1, flags: 2, tone: 3, volume: 4, pitch: 5, env: 6 } as const;

/** Bits of the header's flags (FLAG_*) and of a voice's (VF_*). */
export const GME_FLAG = { loaded: 1, ended: 2, trackEnded: 4 } as const;
export const GME_VOICE_FLAG = { sounded: 1, noKey: 2 } as const;

const NONE = 0xffffffff;

export interface GmeVoice {
    /** The voice's own peak in the block, 0 to 32768. */
    level: number;
    /** Semitones from C0, or null: no key (noise, a sample, nothing playing). */
    note: number | null;
    /** The voice has sounded since the track started. */
    sounded: boolean;
    /** The voice has no key: noise or a sample. */
    noKey: boolean;
    /** A SPC's sample number, or null. */
    tone: number | null;
    /** A SPC voice's volume (0 to 127), or null. */
    volume: number | null;
    /** A SPC voice's 14-bit pitch, or 0. */
    pitch: number;
}

export interface GmeState {
    ended: boolean;
    loopCount: number;
    /** Frames made or skipped since the track started (of the engine's rate). */
    frames: number;
    track: number;
    trackCount: number;
    voiceCount: number;
    /** The format, in the numbers of the wrapper (FMT_*: 1 NSF, 2 NSFE, 3 HES, 4 SPC, 5 GBS, 6 AY, 7 SAP). */
    format: number;
    mask: number;
    voices: GmeVoice[];
    /** The 128 registers of a SPC's DSP (zeros for the other formats). */
    dsp: Uint8Array;
}

export function decodeGmeState(words: Uint32Array, layout: Record<string, number>): GmeState {
    const L = layout as GmeLayout;
    const voiceCount = Math.min(words[GME_HEADER.voices], L.voiceMax);
    const voices: GmeVoice[] = [];
    for (let v = 0; v < voiceCount; v++) {
        const o = L.voiceOff + L.voiceStride * v;
        const flags = words[o + GME_VOICE.flags];
        voices.push({
            level: words[o + GME_VOICE.level],
            note: words[o + GME_VOICE.note] === NONE ? null : words[o + GME_VOICE.note],
            sounded: (flags & GME_VOICE_FLAG.sounded) !== 0,
            noKey: (flags & GME_VOICE_FLAG.noKey) !== 0,
            tone: words[o + GME_VOICE.tone] === NONE ? null : words[o + GME_VOICE.tone],
            volume: words[o + GME_VOICE.volume] === NONE ? null : words[o + GME_VOICE.volume],
            pitch: words[o + GME_VOICE.pitch],
        });
    }
    const dsp = new Uint8Array(L.spcWords * 4);
    for (let i = 0; i < L.spcWords; i++) {
        const word = words[L.spcOff + i];
        for (let b = 0; b < 4; b++) dsp[i * 4 + b] = (word >>> (8 * b)) & 0xff;
    }
    return {
        ended: (words[GME_HEADER.flags] & GME_FLAG.ended) !== 0,
        loopCount: words[GME_HEADER.loopCount],
        frames: words[GME_HEADER.framesLo] + words[GME_HEADER.framesHi] * 2 ** 32,
        track: words[GME_HEADER.track],
        trackCount: words[GME_HEADER.trackCount],
        voiceCount,
        format: words[GME_HEADER.format],
        mask: words[GME_HEADER.mask],
        voices,
        dsp,
    };
}

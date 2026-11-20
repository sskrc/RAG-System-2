/* The register-log engine's state words, read as objects (the page's side).

   `fmvgm_state` gives a flat array of 32-bit words; where the fields are is the wrapper's (apps/fm-audio/vgm/wrapper.cpp), and `fmvgm_layout` tells the
   numbers, which the Worker passes on once (`ready`). The Worker sends the raw words of each block; the screen decodes the one it draws
   (fm-music-viewer-f5-2026-11-20.md). */

/** The numbers `fmvgm_layout(i)` gives, by name (the index is the call's argument). */
export const VGM_LAYOUT_KEYS = ['stateWords', 'headerWords', 'voiceOff', 'voiceStride', 'voiceMax', 'renderMax', 'skipMax', 'songMax', 'poolMax', 'textLines', 'sampleRate'] as const;

export type VgmLayout = Record<(typeof VGM_LAYOUT_KEYS)[number], number>;

/** Indexes of the header words (wrapper.cpp H_*). */
export const VGM_HEADER = { flags: 1, loopCount: 2, framesLo: 3, framesHi: 4, format: 5, maskLo: 6, maskHi: 7, voices: 8, chips: 9, total: 10, loops: 11 } as const;

/** Indexes of a voice's words (wrapper.cpp V_*). */
export const VGM_VOICE = { level: 0, note: 1, flags: 2, chip: 3, inst: 4, channel: 5, tone: 6 } as const;

export const VGM_FLAG = { loaded: 1, ended: 2 } as const;
export const VGM_VOICE_FLAG = { sounded: 1, noKey: 2 } as const;

/** The chips, in the numbers of the engine (song.h ChipType). */
export const VGM_CHIP = { YM2612: 0, YM2151: 1, YM2413: 2, YM2203: 3, YM2608: 4, YM2610: 5, YM3812: 6, YM3526: 7, Y8950: 8, YMF262: 9, SN76489: 10, AY8910: 11 } as const;

/** The text lines of the engine (song.h TextLine). The names of the voices follow from line 16. */
export const VGM_TEXT = {
    title: 0, author: 1, game: 2, system: 3, date: 4, converter: 5, notes: 6, format: 7, titleJp: 8, gameJp: 9, systemJp: 10, authorJp: 11, chips: 12, unsupported: 13, flags: 14,
} as const;
export const VGM_TEXT_LINES_OWN = 16;

const NONE = 0xffffffff;

export interface VgmVoice {
    /** 0 to 32768: what the registers say the voice is as loud as (not a measurement of the sound), run down after the key goes off. */
    level: number;
    /** Semitones from C0, or null: no note (noise, a drum, a sample). */
    note: number | null;
    sounded: boolean;
    noKey: boolean;
    chip: number;
    inst: number;
    channel: number;
    /** The YM2413's instrument number, or null. */
    tone: number | null;
}

export interface VgmState {
    ended: boolean;
    loopCount: number;
    frames: number;
    format: number;
    voiceCount: number;
    chipCount: number;
    voices: VgmVoice[];
}

export function decodeVgmState(words: Uint32Array, layout: Record<string, number>): VgmState {
    const L = layout as VgmLayout;
    const voiceCount = Math.min(words[VGM_HEADER.voices], L.voiceMax);
    const voices: VgmVoice[] = [];
    for (let v = 0; v < voiceCount; v++) {
        const o = L.voiceOff + L.voiceStride * v;
        const flags = words[o + VGM_VOICE.flags];
        voices.push({
            level: words[o + VGM_VOICE.level],
            note: words[o + VGM_VOICE.note] === NONE ? null : words[o + VGM_VOICE.note],
            sounded: (flags & VGM_VOICE_FLAG.sounded) !== 0,
            noKey: (flags & VGM_VOICE_FLAG.noKey) !== 0,
            chip: words[o + VGM_VOICE.chip],
            inst: words[o + VGM_VOICE.inst],
            channel: words[o + VGM_VOICE.channel],
            tone: words[o + VGM_VOICE.tone] === NONE ? null : words[o + VGM_VOICE.tone],
        });
    }
    return {
        ended: (words[VGM_HEADER.flags] & VGM_FLAG.ended) !== 0,
        loopCount: words[VGM_HEADER.loopCount],
        frames: words[VGM_HEADER.framesLo] + words[VGM_HEADER.framesHi] * 2 ** 32,
        format: words[VGM_HEADER.format],
        voiceCount,
        chipCount: words[VGM_HEADER.chips],
        voices,
    };
}

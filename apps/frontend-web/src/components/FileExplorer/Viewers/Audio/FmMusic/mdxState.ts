/* The MDX engine's state words, read as objects (the page's side).

   `fm98_mdx_state` gives a flat array of 32-bit words; where the fields are is the wrapper's (apps/fm-audio/mdx/wrapper.c,
   fm-music-viewer-f6-2026-11-15.md "状態"), and `fm98_layout` tells the numbers, which the Worker passes on once (`ready`). The Worker
   sends the raw words of each block; the screen decodes the one it draws. The tone record is the PMD engine's (pmdState.ts) with one
   more word: what OPM has that OPN does not. */

import { decodePmdTone, type PmdTone } from './pmdState';

/** The numbers `fm98_layout(i)` gives, by name (the index is the call's argument). */
export const MDX_LAYOUT_KEYS = [
    'stateWords', 'headerWords', 'trackOff', 'trackStride', 'trackCount', 'toneOff', 'toneWords', 'toneCount',
    'songMax', 'pdxMax', 'renderMax', 'skipMax', 'poolMax', 'measureMaxTicks', 'fmTracks',
] as const;

export type MdxLayout = Record<(typeof MDX_LAYOUT_KEYS)[number], number>;

/** Indexes of the header words (wrapper.c H_*). */
export const MDX_HEADER = { flags: 1, loopCount: 2, timerB: 3, ticks: 4, framesLo: 5, framesHi: 6, fmMask: 7, pcmMask: 8, pcmStatus: 9, tracks: 10, events: 13 } as const;

/** The flags word (wrapper.c): bit 0 loaded, 1 playing, 4 the song has voices, 6 stalled, 9 the PCM8 mode. */
export const MDX_FLAG = { playing: 2, hasVoices: 16, stalled: 64, pcm8: 512 } as const;

export interface MdxTrack {
    /** The track has not ended. */
    playing: boolean;
    /** The note in the song's numbering (0 to 95), or -1: no key. */
    note: number;
    /** The voice (FM) or the bank of the PDX (PCM) the track has set. */
    voice: number;
    /** 0 to 127 as the driver keeps it. */
    volume: number;
    gate: number;
    detune: number;
    /** 0 off, 1 left, 2 right, 3 both. */
    pan: number;
    /** The chip's peak since the state was last read (FM) or the PCM's; 1 << 15 is full. */
    level: number;
    keyOn: boolean;
    ticksLeft: number;
    plfo: boolean;
    alfo: boolean;
    hlfo: boolean;
    waiting: boolean;
    /** A PCM track: a tone is sounding. */
    pcmPlaying: boolean;
}

/** A tone of the chip (or of the file): the PMD record's fields, and what OPM adds. */
export interface MdxTone extends PmdTone {
    /** The second detune of each slot (0 to 3), in the chip's order. */
    dt2: [number, number, number, number];
    ams: number;
    pms: number;
    /** The number is a voice the song has (a tone read off the chip that the song never set has none). */
    numbered: boolean;
}

export interface MdxState {
    tracks: MdxTrack[];
    /** The eight FM channels' tones as the chip has them now. */
    fm: MdxTone[];
    playing: boolean;
    stalled: boolean;
    pcm8: boolean;
    loopCount: number;
    timerB: number;
    ticks: number;
    /** Frames made since the song was loaded (of the engine's rate). */
    frames: number;
    fmMask: number;
    pcmMask: number;
    pcmStatus: number;
    trackCount: number;
}

export function decodeMdxTone(words: ArrayLike<number>, offset = 0): MdxTone {
    const base = decodePmdTone(words, offset);
    const extra = words[offset + 43];
    return {
        ...base,
        dt2: [extra & 3, (extra >> 2) & 3, (extra >> 4) & 3, (extra >> 6) & 3],
        ams: (extra >> 8) & 3,
        pms: (extra >> 12) & 7,
        numbered: ((extra >> 16) & 1) !== 0,
    };
}

export function decodeMdxState(words: Uint32Array, layout: Record<string, number>): MdxState {
    const L = layout as MdxLayout;
    const signed = new Int32Array(words.buffer, words.byteOffset, words.length);
    const trackCount = Math.min(L.trackCount, words[MDX_HEADER.tracks]);
    const tracks: MdxTrack[] = [];
    for (let t = 0; t < trackCount; t++) {
        const o = L.trackOff + L.trackStride * t;
        tracks.push({
            playing: words[o] !== 0, note: signed[o + 1], voice: words[o + 2], volume: words[o + 3], gate: words[o + 4], detune: signed[o + 5],
            pan: words[o + 6], level: words[o + 7], keyOn: words[o + 8] !== 0, ticksLeft: words[o + 9], plfo: words[o + 10] !== 0,
            alfo: words[o + 11] !== 0, hlfo: words[o + 12] !== 0, waiting: words[o + 13] !== 0, pcmPlaying: words[o + 14] !== 0,
        });
    }
    const fm: MdxTone[] = [];
    for (let c = 0; c < L.toneCount; c++) fm.push(decodeMdxTone(words, L.toneOff + L.toneWords * c));
    const flags = words[MDX_HEADER.flags];
    return {
        tracks, fm,
        playing: (flags & MDX_FLAG.playing) !== 0, stalled: (flags & MDX_FLAG.stalled) !== 0, pcm8: (flags & MDX_FLAG.pcm8) !== 0,
        loopCount: words[MDX_HEADER.loopCount], timerB: words[MDX_HEADER.timerB], ticks: words[MDX_HEADER.ticks],
        frames: words[MDX_HEADER.framesLo] + words[MDX_HEADER.framesHi] * 2 ** 32,
        fmMask: words[MDX_HEADER.fmMask], pcmMask: words[MDX_HEADER.pcmMask], pcmStatus: words[MDX_HEADER.pcmStatus], trackCount,
    };
}

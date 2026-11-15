/* MDX's state words, built the way the wrapper lays them out (apps/fm-audio/mdx/wrapper.c; mdxState.ts), so a test can say
   "FM1 plays o4A at this level" and get the words the engine would give. */

import type { FmEngineMeta } from '../engine-protocol';

export const MDX_TEST_LAYOUT: Record<string, number> = {
    stateWords: 16 + 16 * 16 + 44 * 8, headerWords: 16, trackOff: 16, trackStride: 16, trackCount: 16, toneOff: 16 + 16 * 16, toneWords: 44, toneCount: 8,
    songMax: 1024 * 1024, pdxMax: 8 * 1024 * 1024, renderMax: 16384, skipMax: 312500, poolMax: 8 * 1024 * 1024, measureMaxTicks: 0xfffff, fmTracks: 8,
};

export const MDX_TEST_META: FmEngineMeta = { id: 'mdx', sampleRate: 62500, stateLayout: MDX_TEST_LAYOUT };

export interface MdxTrackWords {
    playing?: boolean;
    note?: number;
    voice?: number;
    volume?: number;
    gate?: number;
    detune?: number;
    pan?: number;
    level?: number;
}

export interface MdxToneWords {
    id?: number;
    alg?: number;
    fb?: number;
    /** Four slots of ar dr sr rr sl tl ks ml dt am, in the chip's order. */
    slots?: number[][];
    dt2?: [number, number, number, number];
    ams?: number;
    pms?: number;
    numbered?: boolean;
}

export interface MdxStateInit {
    tracks?: Record<number, MdxTrackWords>;
    /** How many tracks the song has: 9, or 16 in the PCM8 mode. */
    trackCount?: number;
    tones?: Record<number, MdxToneWords>;
    loopCount?: number;
    flags?: number;
    timerB?: number;
}

export function mdxStateWords(init: MdxStateInit = {}): Uint32Array {
    const L = MDX_TEST_LAYOUT;
    const words = new Uint32Array(L.stateWords);
    const signed = new Int32Array(words.buffer);
    words[1] = init.flags ?? 1 | 2 | 16; // loaded, playing, the song has voices
    words[2] = init.loopCount ?? 0;
    words[3] = init.timerB ?? 200;
    words[10] = init.trackCount ?? 9;
    for (let t = 0; t < (init.trackCount ?? 9); t++) {
        const o = L.trackOff + L.trackStride * t;
        words[o] = 1;
        signed[o + 1] = -1;
        words[o + 6] = 3;
    }
    for (const [index, track] of Object.entries(init.tracks ?? {})) {
        const o = L.trackOff + L.trackStride * Number(index);
        words[o] = track.playing === false ? 0 : 1;
        signed[o + 1] = track.note ?? -1;
        words[o + 2] = track.voice ?? 0;
        words[o + 3] = track.volume ?? 0;
        words[o + 4] = track.gate ?? 0;
        signed[o + 5] = track.detune ?? 0;
        words[o + 6] = track.pan ?? 3;
        words[o + 7] = track.level ?? 0;
        words[o + 8] = (track.note ?? -1) >= 0 ? 1 : 0;
    }
    for (const [index, tone] of Object.entries(init.tones ?? {})) {
        const o = L.toneOff + L.toneWords * Number(index);
        words[o] = tone.id ?? 0;
        words[o + 1] = tone.alg ?? 0;
        words[o + 2] = tone.fb ?? 0;
        (tone.slots ?? []).forEach((slot, s) => slot.forEach((value, k) => (words[o + 3 + 10 * s + k] = value)));
        const dt2 = tone.dt2 ?? [0, 0, 0, 0];
        words[o + 43] = dt2[0] | (dt2[1] << 2) | (dt2[2] << 4) | (dt2[3] << 6) | ((tone.ams ?? 0) << 8) | ((tone.pms ?? 0) << 12) | ((tone.numbered ?? true) ? 1 << 16 : 0);
    }
    return words;
}

/** A tone record the way `fm98_mdx_tone` gives it (the same words as a tone on the chip). */
export function mdxToneRecord(tone: MdxToneWords): Uint32Array {
    const words = mdxStateWords({ tones: { 0: tone } });
    return words.slice(MDX_TEST_LAYOUT.toneOff, MDX_TEST_LAYOUT.toneOff + MDX_TEST_LAYOUT.toneWords);
}

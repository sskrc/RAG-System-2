/* PMD's state words, built the way the wrapper lays them out (apps/fm-audio/pmd/wrapper.c; pmdState.ts), so a test can say
   "FM1 plays o4C+ at this level" and get the words the engine would give. */

import type { FmEngineMeta } from '../engine-protocol';

export const PMD_TEST_LAYOUT: Record<string, number> = {
    stateWords: 704, headerWords: 32, trackOff: 32, trackStride: 16, trackCount: 21,
    drumOff: 368, drumStride: 4, ssgOff: 392, ssgStride: 16, toneOff: 440, toneWords: 44, toneCount: 6,
    songMax: 65535, ppcMax: 0, bankMax: 0, renderMax: 16384, skipMax: 277335, romSize: 8192, poolMax: 0, measureMaxTicks: 0xfffff,
};

export const PMD_TEST_META: FmEngineMeta = { id: 'pmd', sampleRate: 55467, stateLayout: PMD_TEST_LAYOUT };

export interface TrackWords {
    playing?: boolean;
    key?: number;
    tone?: number;
    volume?: number;
    gate?: number;
    detune?: number;
    level?: number;
    ssgTone?: boolean;
    ssgNoise?: boolean;
}

export interface StateWordsInit {
    tracks?: Record<number, TrackWords>;
    drums?: Record<number, { level?: number; playing?: boolean }>;
    /** Per chip FM channel (0 to 5): the tone it has. */
    fmTones?: Record<number, { id: number; alg: number; fb: number; slots?: number[][] }>;
    /** Per SSG channel (0 to 2): the driver's envelope and what the chip was told. */
    ssg?: Record<number, { newEnv?: boolean; env?: number[]; sl?: number; vol?: number; period?: number }>;
    tempo?: number;
    loopCount?: number;
    rhythmActive?: number;
}

export function pmdStateWords(init: StateWordsInit = {}): Uint32Array {
    const L = PMD_TEST_LAYOUT;
    const words = new Uint32Array(L.stateWords);
    const signed = new Int32Array(words.buffer);
    words[1] = 1 | 2 | 16; // loaded, playing, the song holds its tones
    words[2] = init.loopCount ?? 0;
    words[9] = init.tempo ?? 40;
    words[30] = init.rhythmActive ?? 0;
    for (const [index, track] of Object.entries(init.tracks ?? {})) {
        const o = L.trackOff + L.trackStride * Number(index);
        words[o] = track.playing === false ? 0 : 1;
        words[o + 4] = track.key ?? 0xff;
        words[o + 6] = track.tone ?? 0;
        words[o + 7] = track.volume ?? 0;
        words[o + 8] = track.gate ?? 0;
        signed[o + 9] = track.detune ?? 0;
        words[o + 11] = track.ssgTone ? 1 : 0;
        words[o + 12] = track.ssgNoise ? 1 : 0;
        words[o + 14] = track.level ?? 0;
    }
    for (const [index, drum] of Object.entries(init.drums ?? {})) {
        const o = L.drumOff + L.drumStride * Number(index);
        words[o] = drum.level ?? 0;
        words[o + 1] = drum.playing ? 1 : 0;
    }
    for (const [index, ssg] of Object.entries(init.ssg ?? {})) {
        const o = L.ssgOff + L.ssgStride * Number(index);
        words[o] = ssg.newEnv ? 1 : 0;
        (ssg.env ?? [0, 0, 0, 0]).forEach((value, k) => { words[o + 1 + k] = value; });
        words[o + 5] = ssg.sl ?? 0;
        words[o + 11] = ssg.vol ?? 0;
        words[o + 12] = ssg.period ?? 0;
    }
    for (const [index, tone] of Object.entries(init.fmTones ?? {})) {
        const o = L.toneOff + L.toneWords * Number(index);
        words[o] = tone.id;
        words[o + 1] = tone.alg;
        words[o + 2] = tone.fb;
        (tone.slots ?? []).forEach((slot, s) => slot.forEach((value, k) => { words[o + 3 + 10 * s + k] = value; }));
    }
    return words;
}

/** A tone record as `fm98_pmd_tone` gives it (44 words), for a song's tone table. */
export function toneRecord(id: number, alg: number, fb: number, slots: number[][]): Uint32Array {
    const words = new Uint32Array(PMD_TEST_LAYOUT.toneWords);
    words[0] = id;
    words[1] = alg;
    words[2] = fb;
    slots.forEach((slot, s) => slot.forEach((value, k) => { words[3 + 10 * s + k] = value; }));
    return words;
}

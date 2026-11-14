/* The PMD engine's state words, read as objects (the page's side).

   `fm98_pmd_state` gives a flat array of 32-bit words; where the fields are is the
   wrapper's (apps/fm-audio/pmd/wrapper.c, fm-music-viewer-f2a-2026-11-14.md "状態"),
   and `fm98_layout` tells the numbers, which the Worker passes on once (`ready`). The
   Worker sends the raw words of each block; the screen decodes the one it draws. */

/** The numbers `fm98_layout(i)` gives, by name (the index is the call's argument). */
export const PMD_LAYOUT_KEYS = [
    'stateWords', 'headerWords', 'trackOff', 'trackStride', 'trackCount',
    'drumOff', 'drumStride', 'ssgOff', 'ssgStride', 'toneOff', 'toneWords', 'toneCount',
    'songMax', 'ppcMax', 'bankMax', 'renderMax', 'skipMax', 'romSize', 'poolMax', 'measureMaxTicks',
] as const;

export type PmdLayout = Record<(typeof PMD_LAYOUT_KEYS)[number], number>;

/** Indexes of the header words (wrapper.c H_*). */
export const PMD_HEADER = { flags: 1, loopCount: 2 } as const;

/** The tracks, in the order of the state (98fmplayer's `fmdriver_track`). */
export const PMD_TRACK = {
    FM1: 0, FM2: 1, FM3: 2, FM3EX1: 3, FM3EX2: 4, FM3EX3: 5, FM4: 6, FM5: 7, FM6: 8,
    SSG1: 9, SSG2: 10, SSG3: 11, ADPCM: 12, PPZ1: 13,
} as const;

export interface PmdOperator {
    ar: number; dr: number; sr: number; rr: number; sl: number; tl: number; ks: number; ml: number; dt: number; am: number;
}

/** An FM tone: the order of `slots` is the chip's (operators 1, 3, 2, 4); show `[0, 2, 1, 3]` as OP1..OP4. */
export interface PmdTone {
    id: number;
    alg: number;
    fb: number;
    slots: PmdOperator[];
}

export interface PmdTrack {
    playing: boolean;
    info: number;
    ticks: number;
    ticksLeft: number;
    /** High 4 bits the octave, low the note; 0xff a rest. */
    key: number;
    actualKey: number;
    tone: number;
    volume: number;
    gate: number;
    detune: number;
    slotMask: number;
    ssgTone: boolean;
    ssgNoise: boolean;
    ppz8Ch: number;
    /** The chip's peak since the state was last read; 1 << 15 is full. */
    level: number;
    pan: number;
}

export interface PmdDrum {
    level: number;
    playing: boolean;
    left: boolean;
    right: boolean;
}

export interface PmdSsg {
    newEnv: boolean;
    env: [number, number, number, number];
    sl: number;
    al: number;
    stateOld: number;
    stateNew: number;
    envVol: number;
    mix: number;
    vol: number;
    chipPeriod: number;
    chipVolume: number;
    chipMixer: number;
}

export interface PmdState {
    tracks: PmdTrack[];
    drums: PmdDrum[];
    ssg: PmdSsg[];
    /** The six FM channels' tones as the chip has them now. */
    fm: PmdTone[];
    playing: boolean;
    paused: boolean;
    toneIncluded: boolean;
    loopCount: number;
    tempo: number;
    /** Frames made since the song was loaded (of the engine's rate). */
    frames: number;
    opnaMask: number;
    ppz8Mask: number;
    measure: number;
    tickInMeasure: number;
    measureLength: number;
    pcmStatus: [number, number, number, number];
    rhythmActive: number;
}

export function decodePmdTone(words: ArrayLike<number>, offset = 0): PmdTone {
    const slots: PmdOperator[] = [];
    for (let s = 0; s < 4; s++) {
        const o = offset + 3 + 10 * s;
        slots.push({ ar: words[o], dr: words[o + 1], sr: words[o + 2], rr: words[o + 3], sl: words[o + 4], tl: words[o + 5], ks: words[o + 6], ml: words[o + 7], dt: words[o + 8], am: words[o + 9] });
    }
    return { id: words[offset], alg: words[offset + 1], fb: words[offset + 2], slots };
}

export function decodePmdState(words: Uint32Array, layout: Record<string, number>): PmdState {
    const L = layout as PmdLayout;
    const signed = new Int32Array(words.buffer, words.byteOffset, words.length);
    const tracks: PmdTrack[] = [];
    for (let t = 0; t < L.trackCount; t++) {
        const o = L.trackOff + L.trackStride * t;
        tracks.push({
            playing: words[o] !== 0, info: words[o + 1], ticks: words[o + 2], ticksLeft: words[o + 3], key: words[o + 4], actualKey: words[o + 5],
            tone: words[o + 6], volume: words[o + 7], gate: words[o + 8], detune: signed[o + 9], slotMask: words[o + 10],
            ssgTone: words[o + 11] !== 0, ssgNoise: words[o + 12] !== 0, ppz8Ch: words[o + 13], level: words[o + 14], pan: words[o + 15],
        });
    }
    const drums: PmdDrum[] = [];
    for (let d = 0; d < 6; d++) {
        const o = L.drumOff + L.drumStride * d;
        drums.push({ level: words[o], playing: words[o + 1] !== 0, left: words[o + 2] !== 0, right: words[o + 3] !== 0 });
    }
    const ssg: PmdSsg[] = [];
    for (let c = 0; c < 3; c++) {
        const o = L.ssgOff + L.ssgStride * c;
        ssg.push({
            newEnv: words[o] !== 0, env: [words[o + 1], words[o + 2], words[o + 3], words[o + 4]], sl: words[o + 5], al: words[o + 6],
            stateOld: words[o + 7], stateNew: words[o + 8], envVol: words[o + 9], mix: words[o + 10], vol: words[o + 11],
            chipPeriod: words[o + 12], chipVolume: words[o + 13], chipMixer: words[o + 14],
        });
    }
    const fm: PmdTone[] = [];
    for (let c = 0; c < L.toneCount; c++) fm.push(decodePmdTone(words, L.toneOff + L.toneWords * c));
    const flags = words[1];
    return {
        tracks, drums, ssg, fm,
        playing: (flags & 2) !== 0, paused: (flags & 4) !== 0, toneIncluded: (flags & 16) !== 0,
        loopCount: words[2], tempo: words[9], frames: words[7] + words[8] * 2 ** 32,
        opnaMask: words[11], ppz8Mask: words[12], measure: words[13], tickInMeasure: words[14], measureLength: words[15],
        pcmStatus: [words[21], words[22], words[23], words[24]], rhythmActive: words[30],
    };
}

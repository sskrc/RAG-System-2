import { describe, expect, it } from 'vitest';
import { MDX_CHANNELS, createMdxView, decodeMdxFrame, mdxChannelsUsingTone, mdxKeyText, mdxMaskFor, mdxNoteOf, mdxSongText, mdxSongTones } from '../mdxView';
import { decodeMdxState, decodeMdxTone, MDX_FLAG } from '../mdxState';
import type { FmBlockState } from '../fmPlayer';
import type { FmSongInfo } from '../engine-protocol';
import { fmToneToVopmFixture } from './mdxToneFixture';
import { MDX_TEST_META, mdxStateWords, mdxToneRecord } from './mdxViewFixtures';

const block = (words: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state: words });
const info = (over: Partial<FmSongInfo> = {}): FmSongInfo => ({ text: [], tones: [], companions: [], ...over });
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

describe('MDX\'s channels', () => {
    it('are the eight FM channels and the PCM tracks: the song\'s one is always listed, the PCM8 mode\'s others once they are used', () => {
        expect(MDX_CHANNELS.map((spec) => spec.id)).toEqual(['fm1', 'fm2', 'fm3', 'fm4', 'fm5', 'fm6', 'fm7', 'fm8', 'pcm1', 'pcm2', 'pcm3', 'pcm4', 'pcm5', 'pcm6', 'pcm7', 'pcm8']);
        expect(MDX_CHANNELS.filter((spec) => spec.optional).map((spec) => spec.id)).toEqual(['pcm2', 'pcm3', 'pcm4', 'pcm5', 'pcm6', 'pcm7', 'pcm8']);
        expect(MDX_CHANNELS.slice(0, 8).every((spec) => spec.group === 'fm')).toBe(true);
        expect(MDX_CHANNELS.slice(8).every((spec) => spec.group === 'adpcm')).toBe(true);
        expect(MDX_CHANNELS.slice(0, 8).map((spec) => spec.muteCode)).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8']);
        expect(new Set(MDX_CHANNELS.map((spec) => spec.muteId)).size).toBe(16);
    });
});

describe('the view', () => {
    it('is the MDX row\'s view: its own id and name, the YM2151, and the features the engine has (no rhythm: the screen offers no ROM)', async () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createMdxView(environment);
        expect(view.id).toBe('mdx');
        expect(view.name).toBe('MDX');
        expect(view.chips).toEqual(['YM2151']);
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: false });
        expect(view.createEnvironment).toBe(environment);
        expect(await view.shippedRhythmRom()).toBeNull();
    });

    it('writes the key as FMDSP does, from the song\'s note: MDX\'s note 0 sounds a D sharp and note 54 is A of octave 4 (measured on the chip)', () => {
        expect(mdxKeyText({ playing: true, note: 54 })).toBe('o4A');
        expect(mdxKeyText({ playing: true, note: 0 })).toBe('o0D+');
        expect(mdxKeyText({ playing: true, note: 9 })).toBe('o1C');
        expect(mdxKeyText({ playing: true, note: 95 })).toBe('o8D');
        expect(mdxKeyText({ playing: true, note: -1 })).toBe('R');
        expect(mdxKeyText({ playing: true, note: 96 })).toBe('R');
        expect(mdxKeyText({ playing: false, note: 54 })).toBe('S');
        expect(mdxNoteOf({ playing: true, note: 54 }, false)).toBe(57);
        expect(mdxNoteOf({ playing: true, note: 54 }, true)).toBeNull();
        expect(mdxNoteOf({ playing: true, note: -1 }, false)).toBeNull();
        expect(mdxNoteOf({ playing: false, note: 3 }, false)).toBeNull();
    });

    it('reads FM1\'s key, tone and meter, and the PCM track\'s (which has a bank of the PDX and no tone), and gives no tempo', () => {
        const words = mdxStateWords({
            loopCount: 2,
            tracks: { 0: { note: 54, voice: 3, volume: 100, level: 8000, gate: 5, detune: -12 }, 8: { note: 4, voice: 1, volume: 90, level: 3000 } },
            tones: { 0: { id: 3, alg: 4, fb: 5 } },
        });
        const frame = decodeMdxFrame(block(words), MDX_TEST_META);
        expect(frame.channels.fm1).toMatchObject({ active: true, note: 57, noteText: 'o4A', tone: 3, volume: 100, gate: 5, detune: -12 });
        expect(frame.channels.fm1.level).toBeGreaterThan(0.5);
        expect(frame.channels.pcm1).toMatchObject({ active: true, note: null, tone: null, detune: null, volume: 90 });
        expect(frame.channels.pcm1.level).toBeGreaterThan(0);
        expect(frame.tempo).toBeNull();
        expect(frame.loopCount).toBe(2);
        expect(frame.rhythmUsed).toBe(false);
        expect(frame.channels.fm2).toMatchObject({ active: true, note: null, noteText: 'R' });
        expect(frame.tones.pcm1).toBeUndefined();
    });

    it('lists the channels the song has: nine tracks give the FM and one PCM, the PCM8 mode\'s sixteen give all', () => {
        const nine = decodeMdxFrame(block(mdxStateWords()), MDX_TEST_META);
        expect(Object.keys(nine.channels)).toEqual(['fm1', 'fm2', 'fm3', 'fm4', 'fm5', 'fm6', 'fm7', 'fm8', 'pcm1']);
        const sixteen = decodeMdxFrame(block(mdxStateWords({ trackCount: 16 })), MDX_TEST_META);
        expect(Object.keys(sixteen.channels)).toHaveLength(16);
    });

    it('shows the tone the chip has for each FM channel, the operators in the diagram\'s order, with OPM\'s DT2, AMS and PMS, and the number when the song gave it', () => {
        const slots = [[31, 12, 3, 5, 4, 30, 1, 3, 2, 0], [20, 10, 2, 6, 3, 36, 0, 7, 1, 1], [25, 8, 4, 7, 2, 0, 2, 1, 0, 0], [28, 9, 5, 8, 1, 10, 3, 2, 3, 1]];
        const words = mdxStateWords({ tones: { 2: { id: 7, alg: 5, fb: 6, slots, dt2: [0, 1, 2, 3], ams: 2, pms: 5 }, 3: { id: 0, alg: 1, fb: 0, numbered: false } } });
        const frame = decodeMdxFrame(block(words), MDX_TEST_META);
        const tone = frame.tones.fm3;
        expect(tone).toMatchObject({ kind: 'fm4', number: 7, alg: 5, fb: 6, ams: 2, pms: 5 });
        if (tone.kind !== 'fm4') throw new Error('an FM tone');
        // the chip's order is M1 M2 C1 C2 (operators 1 3 2 4): the diagram's is operators 1 2 3 4
        expect(tone.ops.map((op) => op.ar)).toEqual([31, 25, 20, 28]);
        expect(tone.ops.map((op) => op.dt2)).toEqual([0, 2, 1, 3]);
        expect(tone.ops[0]).toEqual({ ar: 31, dr: 12, sr: 3, rr: 5, sl: 4, tl: 30, ks: 1, ml: 3, dt: 2, am: 0, dt2: 0 });
        expect(frame.tones.fm4).toMatchObject({ kind: 'fm4', number: null });
    });

    it('lists the song\'s voices as the file has them, numbered by the song, and writes one as VOPM text with the DT2 column, AMS and PMS', () => {
        const record = mdxToneRecord({ id: 12, alg: 4, fb: 3, slots: [[31, 12, 0, 5, 4, 30, 0, 3, 0, 0], [31, 14, 0, 6, 6, 36, 0, 7, 1, 0], [31, 6, 2, 7, 3, 0, 0, 1, 0, 0], [30, 8, 3, 8, 5, 0, 0, 2, 0, 1]], dt2: [0, 0, 0, 1], ams: 1, pms: 2 });
        const tones = mdxSongTones(info({ tones: [record] }));
        expect(tones).toHaveLength(1);
        expect(tones[0].number).toBe(12);
        expect(tones[0].ops[3].dt2).toBe(1);
        const text = fmToneToVopmFixture(tones[0]);
        const lines = text.split('\n');
        expect(lines[2]).toBe('CH: 64   3   4   1   2 120   0');
        // OP4 is the chip's slot 3: its DT2 (1) is the column before the AMS-EN flag
        expect(lines[6]).toBe('C2: 30   8   3   8   5   0   0   2   0   1   1');
        expect(decodeMdxTone(record).numbered).toBe(true);
    });

    it('says which FM channels sound with a tone number now', () => {
        const words = mdxStateWords({ tracks: { 0: { note: 5, voice: 4 }, 1: { note: 6, voice: 4 }, 2: { note: -1, voice: 4 }, 3: { note: 7, voice: 5 } } });
        const frame = decodeMdxFrame(block(words), MDX_TEST_META);
        expect(mdxChannelsUsingTone(frame, 4)).toEqual(['fm1', 'fm2', 'fm3', 'fm5', 'fm6', 'fm7', 'fm8'].filter((id) => frame.channels[id].tone === 4));
        expect(mdxChannelsUsingTone(frame, 5)).toEqual(['fm4']);
    });

    it('makes a mask of the muted: the FM channels are bits 0 to 7 of one word and the PCM tracks bits 0 to 7 of the other', () => {
        expect(mdxMaskFor(new Set())).toEqual({ opna: 0, ppz8: 0 });
        expect(mdxMaskFor(new Set(['fm1', 'fm8', 'pcm1', 'pcm3']))).toEqual({ opna: 0b10000001, ppz8: 0b101 });
        expect(mdxMaskFor(new Set(MDX_CHANNELS.map((spec) => spec.muteId)))).toEqual({ opna: 0xff, ppz8: 0xff });
        expect(mdxMaskFor(new Set(['not a channel']))).toEqual({ opna: 0, ppz8: 0 });
    });

    it('takes the title as the text, and has no composer, arranger or memo (the file has only a title)', () => {
        expect(mdxSongText(info({ text: [bytes('A Song')] }))).toEqual({ title: 'A Song', composer: '', arranger: '', memo: [] });
        expect(mdxSongText(info({ text: [] })).title).toBe('');
    });

    it('reads the flags and the header words of the state', () => {
        const state = decodeMdxState(mdxStateWords({ flags: 1 | 2 | MDX_FLAG.pcm8, loopCount: 255, timerB: 180, trackCount: 16 }), MDX_TEST_META.stateLayout);
        expect(state).toMatchObject({ playing: true, pcm8: true, stalled: false, loopCount: 255, timerB: 180, trackCount: 16 });
        expect(state.tracks).toHaveLength(16);
        expect(state.fm).toHaveLength(8);
    });
});

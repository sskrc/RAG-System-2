import { describe, expect, it } from 'vitest';
import { PMD_CHANNELS, decodePmdFrame, pmdChannelsUsingTone, pmdKeyText, pmdMaskFor, pmdNoteOf, pmdSongText, pmdSongTones } from '../pmdView';
import { PMD_TRACK } from '../pmdState';
import { meterOf } from '../fmMeter';
import type { FmBlockState } from '../fmPlayer';
import type { FmSongInfo } from '../engine-protocol';
import { PMD_TEST_META, pmdStateWords, toneRecord } from './pmdViewFixtures';

const block = (words: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state: words });
const sjis = (...bytes: number[]) => new Uint8Array(bytes);

describe('the channels', () => {
    it('are the ids a viewer can rely on: unique, and in FMDSP\'s order with the optional ones named', () => {
        const ids = PMD_CHANNELS.map((spec) => spec.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.slice(0, 3)).toEqual(['fm1', 'fm2', 'fm3']);
        expect(PMD_CHANNELS.filter((spec) => spec.optional).map((spec) => spec.id)).toEqual(['fm3b', 'fm3c', 'fm3d', ...Array.from({ length: 8 }, (_, n) => `ppz${n + 1}`)]);
    });

    it('have a mute key for each of the eleven FMDSP reaches, and none for the optional ones', () => {
        expect(PMD_CHANNELS.filter((spec) => spec.muteCode).map((spec) => spec.muteCode)).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus']);
        expect(PMD_CHANNELS.filter((spec) => spec.optional && spec.muteCode)).toEqual([]);
    });
});

describe('the mask the engine is given', () => {
    it("is libopna's channel bits: one per FM and SSG channel, all six drums for the rhythm, 0x8000 for the ADPCM; the PPZ8's own byte", () => {
        expect(pmdMaskFor(new Set(['fm1']))).toEqual({ opna: 0x0001, ppz8: 0 });
        expect(pmdMaskFor(new Set(['fm6']))).toEqual({ opna: 0x0020, ppz8: 0 });
        expect(pmdMaskFor(new Set(['ssg1', 'ssg3']))).toEqual({ opna: 0x0040 | 0x0100, ppz8: 0 });
        expect(pmdMaskFor(new Set(['rhythm']))).toEqual({ opna: 0x7e00, ppz8: 0 });
        expect(pmdMaskFor(new Set(['adpcm']))).toEqual({ opna: 0x8000, ppz8: 0 });
        expect(pmdMaskFor(new Set(['ppz1', 'ppz8']))).toEqual({ opna: 0, ppz8: 0x81 });
        expect(pmdMaskFor(new Set())).toEqual({ opna: 0, ppz8: 0 });
    });

    it('adds up several channels, and FM3 is one chip channel however many parts it has', () => {
        expect(pmdMaskFor(new Set(['fm1', 'fm2', 'adpcm']))).toEqual({ opna: 0x8003, ppz8: 0 });
        expect(pmdMaskFor(new Set(['fm3']))).toEqual({ opna: 0x0004, ppz8: 0 });
    });
});

describe('a key as FMDSP writes it', () => {
    it('is the octave and the note, a rest, or S for a part that is not playing', () => {
        expect(pmdKeyText({ playing: true, key: 0x41 })).toBe('o4C+');
        expect(pmdKeyText({ playing: true, key: 0x30 })).toBe('o3C');
        expect(pmdKeyText({ playing: true, key: 0x6b })).toBe('o6B');
        expect(pmdKeyText({ playing: true, key: 0xff })).toBe('R');
        expect(pmdKeyText({ playing: false, key: 0x41 })).toBe('S');
    });

    it('is the semitone a keyboard lights, and nothing for a rest or a part that is silent', () => {
        expect(pmdNoteOf({ playing: true, key: 0x00 })).toBe(0);
        expect(pmdNoteOf({ playing: true, key: 0x41 })).toBe(49);
        expect(pmdNoteOf({ playing: true, key: 0x7b })).toBe(95);
        expect(pmdNoteOf({ playing: true, key: 0xff })).toBeNull();
        expect(pmdNoteOf({ playing: true, key: 0x4c })).toBeNull();
        expect(pmdNoteOf({ playing: false, key: 0x41 })).toBeNull();
    });
});

describe('a frame of the display from the engine\'s state words', () => {
    const words = pmdStateWords({
        tempo: 62,
        loopCount: 1,
        tracks: {
            [PMD_TRACK.FM1]: { key: 0x41, tone: 3, volume: 100, gate: 24, detune: -12, level: 16384 },
            [PMD_TRACK.FM3EX1]: { key: 0x20, tone: 2, level: 0 },
            [PMD_TRACK.SSG2]: { key: 0x50, tone: 7, volume: 9, ssgTone: true, level: 8192 },
            [PMD_TRACK.ADPCM]: { playing: false },
            [PMD_TRACK.PPZ1 + 2]: { key: 0x35, level: 1024 },
        },
        drums: { 0: { level: 20000, playing: true }, 3: { level: 0, playing: false } },
        fmTones: {
            0: { id: 3, alg: 4, fb: 5, slots: [[31, 10, 4, 7, 2, 20, 1, 2, 3, 0], [30, 9, 3, 6, 1, 21, 0, 4, 2, 1], [29, 8, 2, 5, 0, 22, 2, 6, 1, 0], [28, 7, 1, 4, 3, 23, 3, 8, 0, 1]] },
            2: { id: 2, alg: 7, fb: 0 },
        },
    });
    const frame = decodePmdFrame(block(words), PMD_TEST_META);

    it('gives each channel its key, numbers and level on the meter\'s scale', () => {
        expect(frame.channels.fm1).toMatchObject({ active: true, note: 49, noteText: 'o4C+', tone: 3, volume: 100, gate: 24, detune: -12 });
        expect(frame.channels.fm1.level).toBeCloseTo(meterOf(16384), 6);
        expect(frame.channels.ssg2).toMatchObject({ note: 60, noteText: 'o5C', tone: 7 });
        expect(frame.channels.adpcm).toMatchObject({ active: false, noteText: 'S', note: null });
        expect(frame.channels.ppz3.noteText).toBe('o3F');
        expect(frame.tempo).toBe(62);
        expect(frame.loopCount).toBe(1);
    });

    it('gives FM3\'s extra parts their own key and the one chip tone', () => {
        expect(frame.channels.fm3b).toMatchObject({ noteText: 'o2C', tone: 2 });
        expect(frame.tones.fm3b).toEqual(frame.tones.fm3);
        expect(frame.tones.fm3).toMatchObject({ kind: 'fm4', number: 2, alg: 7 });
    });

    it('lists the operators as OP1 to OP4: the chip\'s slot order is 1, 3, 2, 4', () => {
        const tone = frame.tones.fm1;
        if (tone.kind !== 'fm4') throw new Error('an FM channel has a four-operator tone');
        expect(tone).toMatchObject({ number: 3, alg: 4, fb: 5 });
        // slot 0 -> OP1, slot 2 -> OP2, slot 1 -> OP3, slot 3 -> OP4
        expect(tone.ops.map((op) => op.ar)).toEqual([31, 29, 30, 28]);
        expect(tone.ops.map((op) => op.tl)).toEqual([20, 22, 21, 23]);
    });

    it('reads the SSG channel\'s envelope and mixer', () => {
        expect(frame.tones.ssg2).toMatchObject({ kind: 'ssg', tone: true, noise: false });
    });

    it('makes the rhythm one channel of six sounds, used when any is playing', () => {
        const rhythm = frame.channels.rhythm;
        expect(rhythm.drums?.map((drum) => drum.name)).toEqual(['BD', 'SD', 'TOP', 'HH', 'TOM', 'RIM']);
        expect(rhythm.drums?.[0]).toMatchObject({ playing: true });
        expect(rhythm.level).toBeCloseTo(meterOf(20000), 6);
        expect(frame.rhythmUsed).toBe(true);
        expect(decodePmdFrame(block(pmdStateWords()), PMD_TEST_META).rhythmUsed).toBe(false);
        expect(decodePmdFrame(block(pmdStateWords({ rhythmActive: 4 })), PMD_TEST_META).rhythmUsed).toBe(true);
    });

    it('says which FM channels sound with a tone', () => {
        expect(pmdChannelsUsingTone(frame, 3)).toEqual(['fm1']);
        expect(pmdChannelsUsingTone(frame, 2)).toEqual(['fm3b']);
        expect(pmdChannelsUsingTone(frame, 9)).toEqual([]);
    });
});

describe('what the song file says', () => {
    it('reads the title, composer, arranger and memo lines from the engine\'s text, undecoded Shift_JIS', () => {
        const info: FmSongInfo = {
            text: [sjis(0x83, 0x65, 0x83, 0x58, 0x83, 0x67), sjis(0x41, 0x42), null, sjis(0x6d, 0x31), null, sjis(0x6d, 0x32)],
            tones: [],
            companions: [],
            core: { chip: 'ymfm', ssg: 'libopna' },
        };
        expect(pmdSongText(info)).toEqual({ title: 'テスト', composer: 'AB', arranger: '', memo: ['m1', 'm2'] });
    });

    it('lists the song\'s tones in the file\'s order with their numbers', () => {
        const info: FmSongInfo = { text: [], tones: [toneRecord(0, 0, 7, [[31, 0, 0, 0, 0, 0, 0, 1, 0, 0], [], [], []]), toneRecord(5, 4, 2, [])], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } };
        const tones = pmdSongTones(info);
        expect(tones.map((tone) => [tone.number, tone.alg, tone.fb])).toEqual([[0, 0, 7], [5, 4, 2]]);
        expect(tones[0].ops[0]).toMatchObject({ ar: 31, ml: 1 });
    });
});

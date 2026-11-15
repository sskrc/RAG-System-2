import { describe, expect, it } from 'vitest';
import { FMP_CHANNELS, createFmpView, decodeFmpFrame, fmpSongText } from '../fmpView';
import { PMD_CHANNELS, decodePmdFrame, pmdSongTones } from '../pmdView';
import { PMD_TRACK } from '../pmdState';
import type { FmBlockState } from '../fmPlayer';
import type { FmSongInfo } from '../engine-protocol';
import { PMD_TEST_META, pmdStateWords, toneRecord } from './pmdViewFixtures';

// FMP's view is PMD's with the text and the tempo of its own (fmpView.ts): the engine lays its state out the same way.

const block = (words: Uint32Array): FmBlockState => ({ epoch: 1, startFrame: 0, frames: 4096, state: words });
const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const info = (text: (Uint8Array | null)[]): FmSongInfo => ({ text, tones: [], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } });

describe('FMP\'s channels', () => {
    it('are the parts FMP has: the same list as PMD\'s (FM x6 with FM3\'s extra parts, SSG x3, the rhythm, the ADPCM, the PPZ8\'s channels PDZF plays through)', () => {
        expect(FMP_CHANNELS).toBe(PMD_CHANNELS);
        expect(FMP_CHANNELS.map((spec) => spec.id).slice(0, 3)).toEqual(['fm1', 'fm2', 'fm3']);
    });
});

describe('the view', () => {
    it('is the FMP row\'s view: its own id and name, the YM2608, and the features the engine has', () => {
        const environment = () => { throw new Error('not made here'); };
        const view = createFmpView(environment);
        expect(view.id).toBe('fmp');
        expect(view.name).toBe('FMP');
        expect(view.chips).toEqual(['YM2608']);
        expect(view.features).toEqual({ mute: true, seek: true, loops: true, rhythmRom: true });
        expect(view.createEnvironment).toBe(environment);
    });

    it('reads the state words as PMD\'s: the key, the tone and the meter of FM1, and gives no tempo (FMP has the value of timer B only)', () => {
        const words = pmdStateWords({ tempo: 99, loopCount: 2, tracks: { [PMD_TRACK.FM1]: { playing: true, key: 0x4c, tone: 3, volume: 100, level: 8000 } } });
        const fmp = decodeFmpFrame(block(words), PMD_TEST_META);
        const pmd = decodePmdFrame(block(words), PMD_TEST_META);
        expect(pmd.tempo).toBe(99);
        expect(fmp.tempo).toBeNull();
        expect({ ...fmp, tempo: pmd.tempo }).toEqual(pmd);
        expect(fmp.channels.fm1).toMatchObject({ active: true, tone: 3, volume: 100 });
        expect(fmp.loopCount).toBe(2);
    });

    it('shows the SSG tone the engine says: the new form of the envelope, with its start level', () => {
        const words = pmdStateWords({ ssg: { 0: { newEnv: true, env: [31, 8, 2, 6], sl: 4, vol: 12, period: 300 } } });
        const frame = decodeFmpFrame(block(words), PMD_TEST_META);
        expect(frame.tones.ssg1).toMatchObject({ kind: 'ssg', newEnvelope: true, envelope: [31, 8, 2, 6], sl: 4, period: 300 });
    });

    it('numbers the file\'s tones as the record says (FMP\'s are numbered by their place), and lists the FM tone with its operators in the diagram\'s order', () => {
        const slots = [[31, 0, 0, 7, 0, 127, 0, 1, 0, 0], [30, 0, 0, 7, 0, 100, 0, 2, 0, 0], [29, 0, 0, 7, 0, 110, 0, 3, 0, 0], [28, 0, 0, 7, 0, 0, 0, 4, 0, 0]];
        const song: FmSongInfo = { ...info([]), tones: [toneRecord(0, 7, 0, slots), toneRecord(1, 4, 3, slots)] };
        const tones = createFmpView(() => { throw new Error('x'); }).songTones(song);
        expect(tones.map((tone) => tone.number)).toEqual([0, 1]);
        expect(tones).toEqual(pmdSongTones(song));
        // the file holds the chip's order 1 3 2 4: the diagrams are 1 2 3 4
        expect(tones[0].ops.map((op) => op.ml)).toEqual([1, 3, 2, 4]);
    });
});

describe('FMP\'s text', () => {
    it('is three lines of comment: the first is the title, the others the memo, and no composer or arranger is made up', () => {
        expect(fmpSongText(info([bytes('Title'), bytes('second'), bytes('third')]))).toEqual({ title: 'Title', composer: '', arranger: '', memo: ['second', 'third'] });
    });

    it('leaves out the lines that are empty, and has a title of nothing when the song has none', () => {
        expect(fmpSongText(info([bytes('T'), null, bytes('x')]))).toEqual({ title: 'T', composer: '', arranger: '', memo: ['x'] });
        expect(fmpSongText(info([]))).toEqual({ title: '', composer: '', arranger: '', memo: [] });
    });

    it('reads Shift_JIS, and drops what is not printable', () => {
        expect(fmpSongText(info([Uint8Array.of(0x82, 0xa0, 0x1b, 0x41)])).title).toBe('あA');
    });

    it('never shows more lines than the engine\'s three, whatever it hands over', () => {
        const lines = Array.from({ length: 10 }, (_, i) => bytes(`line${i}`));
        expect(fmpSongText(info(lines)).memo).toEqual(['line1', 'line2']);
    });
});

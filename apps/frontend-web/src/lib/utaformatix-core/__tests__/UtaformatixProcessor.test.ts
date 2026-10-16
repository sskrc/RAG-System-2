import { describe, expect, it } from 'vitest';
import { UtaformatixProcessor } from '../UtaformatixProcessor';
import type { UfDataDocument } from '../UtaformatixProcessor';

const doc = (): UfDataDocument => ({
    formatVersion: 1,
    project: {
        name: 'Test Project',
        tracks: [
            {
                name: 'Track 1',
                notes: [
                    { key: 60, lyric: 'la', tickOn: 0, tickOff: 480 },
                    { key: 62, lyric: 'xi-', tickOn: 500, tickOff: 980 }, // a 20-tick gap before it
                    { key: 64, lyric: '你好', tickOn: 1000, tickOff: 1480 },
                    { key: 65, lyric: 'あ', tickOn: 1500, tickOff: 1980 },
                ],
            },
        ],
        timeSignatures: [],
        tempos: [],
        measurePrefix: 0,
    },
} as UfDataDocument);

describe('UtaformatixProcessor', () => {
    it('fills a rest shorter than the threshold', () => {
        const notes = UtaformatixProcessor.fillData(doc(), 30).project.tracks[0].notes;
        expect(notes[0].tickOff).toBe(notes[1].tickOn);
    });

    it('replaces a lyric suffix by rule', () => {
        const replaced = UtaformatixProcessor.replaceLyrics(doc(), [{
            filterType: 'Suffix',
            filter: '-',
            matchType: 'Regex',
            from: '-$',
            to: '',
        }]);
        expect(replaced.project.tracks[0].notes[1].lyric).toBe('xi');
    });

    it('converts Chinese lyrics by the dictionary', () => {
        const converted = UtaformatixProcessor.convertToPinyin(doc(), { '你好': 'ni hao' });
        expect(converted.project.tracks[0].notes[2].lyric).toBe('ni hao');
    });

    it('clears phonemes', () => {
        const withPhoneme = doc();
        (withPhoneme.project.tracks[0].notes[0] as { phoneme?: string | null }).phoneme = 'l a';
        const cleared = UtaformatixProcessor.clearPhonemes(withPhoneme);
        expect((cleared.project.tracks[0].notes[0] as { phoneme?: string | null }).phoneme).toBeNull();
    });

    it('maps lyrics by the table', () => {
        const mapped = UtaformatixProcessor.mapLyrics(doc(), { 'あ': 'a' });
        expect(mapped.project.tracks[0].notes[3].lyric).toBe('a');
    });
});

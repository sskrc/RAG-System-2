import { describe, expect, it } from 'vitest';
import { pickVoice } from '../../../hooks/useSpeech';
import { speechSettings } from '../speechSettings';

const voices = [
    { id: 'en_a', name: 'A', lang: 'en' },
    { id: 'ja_a', name: 'B', lang: 'ja' },
    { id: 'ja_b', name: 'C', lang: 'ja' },
];

describe('the voice to read with', () => {
    it('is the one chosen if the engine has it, else the first of the page language, else the first', () => {
        expect(pickVoice(voices, 'ja_b', 'en-US')).toBe('ja_b');
        expect(pickVoice(voices, 'gone', 'ja')).toBe('ja_a');
        expect(pickVoice(voices, null, 'ja-JP')).toBe('ja_a');
        expect(pickVoice(voices, null, 'fr')).toBe('en_a');
        expect(pickVoice([], null, 'ja')).toBeNull();
    });
});

describe('the settings kept of reading aloud', () => {
    it('are one object until they change, per user, and none without a user', () => {
        const before = speechSettings.get(901);
        expect(speechSettings.get(901)).toBe(before);
        expect(before).toEqual({ voice: null, autoRead: false });
        let heard = 0;
        const stop = speechSettings.subscribe(() => { heard += 1; });
        speechSettings.setAutoRead(901, true);
        speechSettings.setVoice(901, 'ja_a');
        stop();
        expect(heard).toBe(2);
        expect(speechSettings.get(901)).toEqual({ voice: 'ja_a', autoRead: true });
        expect(speechSettings.get(902)).toEqual({ voice: null, autoRead: false });
        speechSettings.setAutoRead(undefined, true);
        expect(speechSettings.get(undefined)).toEqual({ voice: null, autoRead: false });
    });
});

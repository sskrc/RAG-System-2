import { describe, expect, it } from 'vitest';
import { dubLanguages } from '../dubLanguages';
import type { Voice } from '../../../../../../types/api.generated';

const voice = (lang: string): Voice => ({ id: `${lang}-1`, name: lang, lang }) as Voice;

describe('the languages a dub can be in', () => {
    it('are only those the speech engine has a voice for', () => {
        expect(dubLanguages([])).toEqual([]);
        const tags = dubLanguages([voice('ja')]).map((language) => language.tag.split('-')[0]);
        expect(tags).toEqual(['ja']);
    });

    it('are every language of the engine\'s voices that the translation offers, Traditional Chinese read by the Mandarin voices', () => {
        // Kokoro's: Japanese, English (two voices), Spanish, French, Hindi, Italian, Portuguese, Mandarin.
        const tags = dubLanguages(['ja', 'en', 'en', 'es', 'fr', 'hi', 'it', 'pt', 'zh'].map(voice)).map((language) => language.tag);
        expect(tags).toEqual(['ja', 'en', 'zh', 'zh-TW', 'fr', 'es', 'it', 'pt', 'hi']);
        // Korean, German and Russian have no Kokoro voice: they are not offered for a dub.
        expect(tags).not.toContain('ko');
        expect(tags).not.toContain('de');
        expect(tags).not.toContain('ru');
    });
});

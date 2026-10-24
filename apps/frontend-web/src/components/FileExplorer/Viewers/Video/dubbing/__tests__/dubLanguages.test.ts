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
});

import { describe, expect, it } from 'vitest';
import en from '../../../../../../locales/en/translation.json';
import ja from '../../../../../../locales/ja/translation.json';
import type { VoiceProblemCode } from '../voiceFileParse';

// The voice-file viewer's words (`preview.fmVoiceFiles.*`). The viewer builds some keys by name (`problem.${code}`, `error.${reason}`), which the scan of translationKeys.test.ts cannot see.

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
    Object.entries(tree).reduce<Record<string, string>>((all, [key, value]) => (typeof value === 'string' ? { ...all, [`${prefix}${key}`]: value } : { ...all, ...flatten(value, `${prefix}${key}.`) }), {});

const english = flatten((en.preview as unknown as { fmVoiceFiles: Tree }).fmVoiceFiles);
const japanese = flatten((ja.preview as unknown as { fmVoiceFiles: Tree }).fmVoiceFiles);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();

describe('the voice-file viewer\'s words', () => {
    it('are the same keys in both languages, with the same {{names}} in each, and none is empty', () => {
        expect(Object.keys(japanese).sort()).toEqual(Object.keys(english).sort());
        expect(Object.keys(english).filter((key) => JSON.stringify(placeholders(english[key])) !== JSON.stringify(placeholders(japanese[key])))).toEqual([]);
        expect(Object.entries({ ...english, ...japanese }).filter(([, text]) => text.trim() === '')).toEqual([]);
    });

    it('have a sentence for each problem a file can have and each way it can give nothing', () => {
        const codes: VoiceProblemCode[] = ['tooManyVoices', 'incomplete', 'orphanLine', 'duplicateLine', 'longLine', 'shortLine'];
        for (const code of codes) {
            expect(english[`problem.${code}`], code).toBeTruthy();
            expect(japanese[`problem.${code}`], code).toBeTruthy();
            if (code !== 'tooManyVoices') expect(english[`problem.${code}`], code).toContain('{{line}}');
        }
        for (const reason of ['size', 'format', 'unsupported', 'empty']) {
            expect(english[`error.${reason}`], reason).toBeTruthy();
            expect(japanese[`error.${reason}`], reason).toBeTruthy();
        }
    });
});

import { describe, expect, it } from 'vitest';
import en from '../../../../../../locales/en/translation.json';
import ja from '../../../../../../locales/ja/translation.json';
import type { SyxProblemCode } from '../syxParse';

// The voice viewer's words (`preview.fmVoices.*`, fm-music-viewer-f14a-2026-11-15.md). `translationKeys.test.ts` finds the keys the source writes out in full; the viewer
// also builds some by name (`preview.fmVoices.problem.${code}`, `.error.${reason}`), which that scan cannot see: they are held here.

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
    Object.entries(tree).reduce<Record<string, string>>((all, [key, value]) => (typeof value === 'string' ? { ...all, [`${prefix}${key}`]: value } : { ...all, ...flatten(value, `${prefix}${key}.`) }), {});

const english = flatten((en.preview as unknown as { fmVoices: Tree }).fmVoices);
const japanese = flatten((ja.preview as unknown as { fmVoices: Tree }).fmVoices);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();

describe('the voice viewer\'s words', () => {
    it('are the same keys in both languages, with the same {{names}} in each, and none is empty', () => {
        expect(Object.keys(japanese).sort()).toEqual(Object.keys(english).sort());
        expect(Object.keys(english).length).toBe(29);
        expect(Object.keys(english).filter((key) => JSON.stringify(placeholders(english[key])) !== JSON.stringify(placeholders(japanese[key])))).toEqual([]);
        expect(Object.entries({ ...english, ...japanese }).filter(([, text]) => text.trim() === '')).toEqual([]);
    });

    it('have a sentence for each thing the reader can say is wrong with a file and each way it can give nothing', () => {
        const codes: SyxProblemCode[] = ['bytesBetween', 'cut', 'tooLong', 'length', 'format', 'checksum', 'otherKind', 'limit'];
        for (const code of codes) {
            expect(english[`problem.${code}`], code).toContain(code === 'limit' ? 'more messages' : '{{offset}}');
            expect(japanese[`problem.${code}`], code).toBeTruthy();
        }
        for (const reason of ['empty', 'tooLarge', 'notSyx', 'noVoices']) {
            expect(english[`error.${reason}`], reason).toBeTruthy();
            expect(japanese[`error.${reason}`], reason).toBeTruthy();
        }
    });
});

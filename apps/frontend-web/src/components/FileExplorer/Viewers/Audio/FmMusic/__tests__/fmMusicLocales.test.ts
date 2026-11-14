import { describe, expect, it } from 'vitest';
import en from '../../../../../../locales/en/translation.json';
import ja from '../../../../../../locales/ja/translation.json';

// `translationKeys.test.ts` finds the keys the source writes out in full. The viewer also builds some by name
// (`preview.fmMusic.error.${code}`, `.companion.${status}`, `.rhythm.${source}`), which that scan cannot see: they are held here.

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
    Object.entries(tree).reduce<Record<string, string>>((all, [key, value]) => (typeof value === 'string' ? { ...all, [`${prefix}${key}`]: value } : { ...all, ...flatten(value, `${prefix}${key}.`) }), {});

const english = flatten((en.preview as unknown as { fmMusic: Tree }).fmMusic);
const japanese = flatten((ja.preview as unknown as { fmMusic: Tree }).fmMusic);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();

describe('the viewer\'s words', () => {
    it('are the same keys in both languages', () => {
        expect(Object.keys(japanese).sort()).toEqual(Object.keys(english).sort());
        expect(Object.keys(english).length).toBeGreaterThan(50);
    });

    it('take the same values in both: a {{name}} one has is in the other', () => {
        const mismatched = Object.keys(english).filter((key) => JSON.stringify(placeholders(english[key])) !== JSON.stringify(placeholders(japanese[key])));
        expect(mismatched).toEqual([]);
    });

    it('have no empty text', () => {
        expect(Object.entries({ ...english, ...japanese }).filter(([, text]) => text.trim() === '')).toEqual([]);
    });

    it('have a sentence for each way the engine can refuse a song that the notice names, and for each state of a file the song names', () => {
        for (const code of ['format', 'size', 'unsupported', 'stalled', 'worker', 'nomem', 'generic']) {
            expect(english[`error.${code}`], code).toBeTruthy();
            expect(japanese[`error.${code}`], code).toBeTruthy();
        }
        for (const status of ['needed', 'broken', 'unsupported']) {
            expect(english[`companion.${status}`], status).toContain('{{name}}');
            expect(japanese[`companion.${status}`], status).toContain('{{name}}');
        }
    });

    it('have a sentence for each way the rhythm is sounded, and for each reason there is no sound', () => {
        for (const source of ['none', 'substitute', 'user']) {
            expect(english[`rhythm.${source}`], source).toBeTruthy();
            expect(japanese[`rhythm.${source}`], source).toBeTruthy();
        }
        for (const reason of ['insecure', 'unsupported', 'failed']) {
            expect(english[`silent.${reason}`], reason).toBeTruthy();
            expect(japanese[`silent.${reason}`], reason).toBeTruthy();
        }
        // the reason the browser gave is part of one of them
        expect(english['silent.failed']).toContain('{{detail}}');
        expect(japanese['silent.failed']).toContain('{{detail}}');
    });
});

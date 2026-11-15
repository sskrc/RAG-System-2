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
        expect(Object.keys(english).length).toBe(137);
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
        // a file the song names that was not taken, for each reason (the notice builds the key from CompanionProblemReason)
        for (const reason of ['invalid', 'tooLarge', 'unreadable', 'shared']) {
            expect(english[`companion.problem.${reason}`], reason).toContain('{{name}}');
            expect(japanese[`companion.problem.${reason}`], reason).toContain('{{name}}');
        }
        expect(english['companion.loading']).toBeTruthy();
        expect(japanese['companion.loading']).toBeTruthy();
        for (const key of ['source.failed', 'source.engine']) {
            expect(english[key], key).toBeTruthy();
            expect(japanese[key], key).toBeTruthy();
        }
        // the two say different things: the song could not be read / the playing part could not be loaded
        expect(japanese['source.engine']).not.toBe(japanese['source.failed']);
    });

    it('have a word for each part of the "about this player" section, and none of them is a licence the screen gives itself', () => {
        const keys = Object.keys(english).filter((key) => key.startsWith('about.'));
        expect(keys.length).toBe(22);
        for (const key of keys) expect(japanese[key], key).toBeTruthy();
        // what the file says of a licence is shown as the file says it (notices.json): the screen's own words name none
        for (const text of [...Object.values(english), ...Object.values(japanese)]) expect(text).not.toMatch(/CC0/i);
    });

    it('have a sentence for each way the rhythm is sounded, and for each reason there is no sound', () => {
        for (const key of ['refusedSize', 'refusedUniform', 'refusedSizeSilent', 'refusedUniformSilent']) {
            expect(english[`rhythm.${key}`], key).toBeTruthy();
            expect(japanese[`rhythm.${key}`], key).toBeTruthy();
        }
        // the sentences the screen gives for a ROM it did not use name the file, and say what is played instead (or say no more than the refusal)
        expect(japanese['rhythm.refusedSize']).toBe('ym2608_adpcm_rom.bin は 8192 バイトではないので使いません。代替のサンプルで鳴らします。');
        expect(japanese['rhythm.refusedUniform']).toBe('ym2608_adpcm_rom.bin は中身がすべて同じ値で、ROM として使えません。代替のサンプルで鳴らします。');
        for (const text of [english['rhythm.refusedSize'], english['rhythm.refusedUniform'], japanese['rhythm.refusedSize'], japanese['rhythm.refusedUniform']]) expect(text).not.toMatch(/CC0/);
        // the sentences about what plays the rhythm are in the active voice, and say who plays it
        expect(japanese['rhythm.substitute']).toBe('このプレイヤーは、実機の ROM ではなく代替のサンプルでリズム音源を鳴らします。実機とは音色が異なります。');
        expect(japanese['rhythm.user']).toBe('このプレイヤーは、曲と同じフォルダの ym2608_adpcm_rom.bin でリズム音源を鳴らします。');
        expect(english['rhythm.substitute']).toMatch(/^This player plays the rhythm part with substitute samples/);
        expect(english['rhythm.user']).toMatch(/^This player plays the rhythm part with the ym2608_adpcm_rom\.bin/);
        for (const key of ['rhythm.substitute', 'rhythm.user', 'rhythm.none']) expect(english[key]).not.toMatch(/\b(is|are) played\b/);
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

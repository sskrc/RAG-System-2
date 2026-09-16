import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PAPER, PAPER_TOKENS, STAGE, STAGE_TOKENS, hexToInt } from '../viewerPalette';

/**
 * `viewerPalette.ts` is a copy of part of the token layer, kept for the
 * contexts CSS cannot reach: three.js, canvas, and sandboxed `srcDoc`
 * documents whose opaque origin cannot resolve a custom property declared
 * outside them.
 *
 * A copy nobody checks drifts, and this one drifts invisibly: a document
 * rendered in a sandboxed frame would simply be a slightly different white
 * from the page it is embedded in, which reads as a rendering quirk rather
 * than as a stale constant. So the values are read back out of index.css.
 */

const css = readFileSync(fileURLToPath(new URL('../../../../../index.css', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

const blockAfter = (selector: string): string => {
    const at = css.indexOf(selector);
    if (at < 0) throw new Error(`no ${selector} block in index.css`);
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        else if (css[i] === '}') {
            depth -= 1;
            if (depth === 0) return css.slice(open + 1, i);
        }
    }
    throw new Error(`unterminated ${selector} block`);
};

const tokensOf = (block: string): Map<string, string> =>
    new Map([...block.matchAll(/^\s*(--[\w-]+)\s*:\s*([^;]+);/gm)].map((m) => [m[1], m[2].trim()]));

const light = tokensOf(blockAfter("[data-theme='light'] {"));
const dark = tokensOf(blockAfter(":root,\n[data-theme='dark']"));

describe('viewerPalette', () => {
    it('renders paper in the same colors the light theme does', () => {
        // A page we lay out carries data-theme="light" and gets these from the
        // cascade; a page inside a sandboxed frame gets them from here. They
        // are the same page to the reader.
        for (const [key, token] of Object.entries(PAPER_TOKENS)) {
            expect(light.get(token), `${token} for PAPER.${key}`).toBe(
                PAPER[key as keyof typeof PAPER],
            );
        }
    });

    it('covers every PAPER entry with a token', () => {
        expect(Object.keys(PAPER_TOKENS).sort()).toEqual(Object.keys(PAPER).sort());
    });

    it('stands the stage on the same ground the CSS does', () => {
        for (const [key, token] of Object.entries(STAGE_TOKENS)) {
            const value = STAGE[key as keyof typeof STAGE];
            expect(dark.get(token), `${token} for STAGE.${key}`).toBe(value);
            // Fixed across themes: the stage is a light box, and a light box
            // does not change color because the room did.
            expect(light.get(token), `${token} in light`).toBe(value);
        }
    });

    it('converts a hex to the integer three.js wants', () => {
        expect(hexToInt('#0b0b10')).toBe(0x0b0b10);
        expect(hexToInt('334155')).toBe(0x334155);
    });
});

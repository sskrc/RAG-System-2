import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `!important` is a declaration that the cascade is being fought, and in this
 * app the opponent was always an inline `style` on the element.
 *
 * index.css had 53 of them on 2026-09-19. 46 sat inside the narrow-screen
 * `@media` blocks, each one beating a resting value written inline on the
 * element it tightened; the rest were `:hover` / `:focus` / `:active` rules
 * whose resting `background` or `border-color` was inline as well. They were
 * applied by hand, one declaration at a time, and the misses were silent --
 * three dead declarations were found two days earlier, and one rule was
 * outranking a JS ternary nobody knew had stopped doing anything.
 *
 * The resting values moved into classes and the blocks now win by order, which
 * `styleConventions.test.ts` holds in place. Whatever is left has to say why,
 * in a block comment on the line above it (or on the same line) that begins
 * `important:` -- the same shape as `off-scale:` and `no-sandbox:`.
 *
 * markdown.css is excluded as a whole: its 64 are overrides of the Bootstrap
 * classes other people's Markdown carries in, and one reason covers them all.
 * The ceiling below keeps that number from growing quietly.
 */

const stylesheet = (name: string): string => readFileSync(fileURLToPath(new URL(`../../${name}`, import.meta.url)), 'utf8');
/** The Markdown's sheet is the kit's (apps/ui-kit). */
const markdownSheet = (): string => readFileSync(fileURLToPath(new URL('../../../../ui-kit/src/markdown/markdown.css', import.meta.url)), 'utf8');

const APP_STYLESHEETS = ['index.css', 'viewers.css', 'widgets.css'];
/** The kit's own sheets (apps/ui-kit styles/): the tokens, the vocabulary, the shell. */
const KIT_STYLESHEETS = ['tokens.css', 'base.css', 'shell.css', 'index.css', 'global.css'];
const kitSheet = (name: string): string => readFileSync(fileURLToPath(new URL(`../../../../ui-kit/src/styles/${name}`, import.meta.url)), 'utf8');
const MARKDOWN_CEILING = 64;

/**
 * Lines that use `!important`, with whether a reason sits with them. Comments
 * are read separately from declarations: prose in index.css talks about
 * `!important` in the past tense, and a line-based scan cannot tell the two
 * apart, so the comment bodies are blanked (keeping their line breaks) before
 * the declarations are looked for, and the reasons are looked up in the
 * original text.
 */
const importantDeclarations = (css: string): { line: number; text: string; reasoned: boolean }[] => {
    const lines = css.split('\n');
    const blanked = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')).split('\n');
    return blanked.flatMap((text, index) => {
        if (!/!important/.test(text)) return [];
        // The reason may sit on the same line or on the nearest line above.
        const above = lines[index - 1] ?? '';
        const reasoned = /\/\*\s*important:/.test(lines[index]) || /\/\*\s*important:/.test(above);
        return [{ line: index + 1, text: lines[index].trim(), reasoned }];
    });
};

describe('!important', () => {
    it('reads the stylesheets it claims to check', () => {
        // A regex that matches nothing reports a clean result; markdown.css
        // is the file known to hold plenty.
        expect(importantDeclarations(markdownSheet()).length).toBeGreaterThan(50);
    });

    it('is written with a reason in the app stylesheets', () => {
        const unexplained = APP_STYLESHEETS.flatMap((name) =>
            importantDeclarations(stylesheet(name))
                .filter((d) => !d.reasoned)
                .map((d) => `${name}:${d.line} ${d.text}`),
        );
        expect(unexplained).toEqual([]);
    });

    it('is written with a reason in the kit stylesheets', () => {
        const unexplained = KIT_STYLESHEETS.flatMap((name) =>
            importantDeclarations(kitSheet(name))
                .filter((d) => !d.reasoned)
                .map((d) => `ui-kit/styles/${name}:${d.line} ${d.text}`),
        );
        expect(unexplained).toEqual([]);
    });

    it('does not grow in markdown.css without the ceiling being raised', () => {
        expect(importantDeclarations(markdownSheet()).length).toBeLessThanOrEqual(MARKDOWN_CEILING);
    });
});

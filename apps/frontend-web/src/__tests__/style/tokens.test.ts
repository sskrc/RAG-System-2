import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, THEME_IDS } from '@rag-system/ui-kit/theme/theme';
import { relOf, sourceRoots } from '../sourceRoots';

/**
 * Integrity of the token layer itself, as opposed to the palette.
 *
 * `contrast.test.ts` checks that pairs of *declared* tokens are legible
 * together. It cannot see the failure mode that outlived the tokenization
 * pass: a `var()` naming a token nobody declares. CSS resolves that to the
 * property's initial value, and for an inherited property like `color` that
 * means the text simply keeps the color it already had — no console warning,
 * no visual break loud enough to notice, just error text that is no longer
 * red. Six such references survived (`--accent-red`, `--status-error`,
 * `--error-color`, `--warning-color`), all of them pre-tokenization names for
 * what is now `--danger` / `--warning`. Measured in headless Chrome before
 * the fix, `color: var(--accent-red)` computed to rgb(248, 250, 252) — the
 * dark theme's `--text-primary`, i.e. body text.
 *
 * The remaining rules are conventions the theme and overlay work established
 * and then left to memory: both themes declare the same set (one that is
 * declared in only one of them evaporates when the user switches), a
 * declared color is reachable from somewhere, a token is declared once per
 * theme, and no two stacking layers share a number.
 */


const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.(css|ts|tsx)$/.test(entry.name) ? [path] : [];
    });

/**
 * Comments are stripped first. Both files here discuss token names in prose
 * — index.css explains why `--border-color` is not the hairline, this file
 * names the dead tokens it exists to catch — and a parser that reads those
 * as declarations reports a duplicate that is not there.
 */
const stripComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const sources = sourceRoots.flatMap(walk).map((path) => ({
    path: relOf(path),
    text: stripComments(readFileSync(path, 'utf8')),
}));

const collect = (...patterns: RegExp[]): Map<string, string[]> => {
    const found = new Map<string, string[]>();
    for (const file of sources) {
        for (const pattern of patterns) {
            for (const m of file.text.matchAll(pattern)) {
                const at = found.get(m[1]) ?? [];
                if (!at.includes(file.path)) at.push(file.path);
                found.set(m[1], at);
            }
        }
    }
    return found;
};

/**
 * Everything that writes a custom property, by each of the three routes the
 * app uses: a CSS declaration, a custom property in a React `style` object
 * (see `types/css.d.ts`), and `setProperty` on an element.
 *
 * A `var(--x, fallback)` fallback deliberately does NOT count as a writer. A
 * fallback hides a dead name rather than fixing it — that is how
 * `--warning-color` kept rendering a plausible amber from outside the theme.
 */
const writers = collect(
    /^\s*(--[\w-]+)\s*:/gm,
    /['"](--[\w-]+)['"]\s*:/g,
    /setProperty\(\s*['"`](--[\w-]+)/g,
);

const readers = collect(/var\(\s*(--[\w-]+)/g);

/** Declarations inside one `:root`-ish block of index.css, in source order. */
const css = stripComments(
    readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8'),
);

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

const declared = (block: string): string[] =>
    [...block.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]).sort();

/**
 * The palette block belonging to one theme, found by the theme's id rather
 * than by a hand-written selector, so a theme added to THEMES is held to the
 * same contract without this file being edited.
 *
 * The default theme shares its block with a bare `:root`, which is what a
 * no-JS first paint resolves against - hence the two spellings.
 */
const blockForTheme = (id: string): string =>
    id === DEFAULT_THEME
        ? blockAfter(`:root,\n[data-theme='${id}']`)
        : blockAfter(`[data-theme='${id}'] {`);

const palettes = new Map(THEME_IDS.map((id) => [id, declared(blockForTheme(id))]));
const dark = palettes.get(DEFAULT_THEME) ?? [];

describe('token integrity', () => {
    it('every var() names a token something writes', () => {
        const orphans = [...readers.entries()]
            .filter(([token]) => !writers.has(token))
            .map(([token, files]) => `${token} (${files.join(', ')})`)
            .sort();
        expect(orphans).toEqual([]);
    });

    it('every theme declares the same tokens', () => {
        // A token declared in only one theme resolves to nothing in the
        // others, which reads as "the color disappeared when I switched".
        const contract = [...new Set(dark)];
        const short = Object.fromEntries(
            [...palettes]
                .map(([id, tokens]) => [id, contract.filter((t) => !tokens.includes(t))] as const)
                .filter(([, missing]) => missing.length > 0),
        );
        expect(short).toEqual({});
        const extra = Object.fromEntries(
            [...palettes]
                .map(([id, tokens]) => [id, [...new Set(tokens)].filter((t) => !contract.includes(t))] as const)
                .filter(([, surplus]) => surplus.length > 0),
        );
        expect(extra).toEqual({});
    });

    it('declares each token once per theme', () => {
        // A second declaration silently wins over the first, so the value
        // being read is not the one an editor lands on.
        const twice = (block: string[]) => block.filter((t, i) => block.indexOf(t) !== i);
        const dupes = Object.fromEntries(
            [...palettes]
                .map(([id, tokens]) => [id, twice(tokens)] as const)
                .filter(([, found]) => found.length > 0),
        );
        expect(dupes).toEqual({});
    });

    it('gives every stacking layer its own number, in declared order', () => {
        // Two layers on the same number are ordered by DOM position, which is
        // not a decision anyone made: the album share dialog and the job
        // monitor were both on 9000, and the only reason the dialog won was
        // that it portals to <body> and therefore came later.
        const layers = [...blockAfter(':root {').matchAll(/^\s*(--z-[\w-]+):\s*(\d+);/gm)].map(
            (m) => [m[1], Number(m[2])] as const,
        );
        expect(layers.length).toBeGreaterThan(0);
        expect(new Set(layers.map(([, v]) => v)).size).toBe(layers.length);
        // Declared low to high, so the block reads as the stacking order.
        expect(layers).toEqual([...layers].sort((a, b) => a[1] - b[1]));
    });

    it('every declared color is used somewhere', () => {
        // Scoped to the theme blocks. The bare `:root` block holds the
        // dimension scale, whose adoption is `dimensionScale.test.ts`'s job:
        // a step with no call site is still a step the scale reserves.
        const unused = dark.filter((token) => !readers.has(token));
        expect(unused).toEqual([]);
    });

    it('every non-color token is used somewhere too', () => {
        // The check above stopped at the theme blocks, so the roles, the
        // viewport tokens and the z layers in `:root` had no reader check at
        // all. `--radius-card` and `--text-label` were each one call site from
        // dying silently when this was written (2026-09-19).
        //
        // Scale steps are the one exception: a step nobody uses yet is still a
        // step the scale reserves, and `dimensionScale.test.ts` holds the
        // block to the scale. `--space-0` and `--radius-0` are those today.
        const STEP = /^--(space|text|radius|weight|leading)-/;
        const root = declared(blockAfter(':root {'));
        const unused = root.filter((token) => !STEP.test(token) && !readers.has(token));
        expect(unused).toEqual([]);
    });
});

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { THEME_IDS } from '@rag-system/ui-kit/theme/theme';
import { relOf, sourceRoots } from '../sourceRoots';

/**
 * Two more token sets that existed and were not being used.
 *
 * This is the same failure the dimension scale had, twice over. Measured
 * 2026-09-16, before this test:
 *
 *   box-shadow   72 distinct values over 126 sites; `--shadow-sm/md/lg` used 19
 *   transition   17 durations over 165 sites; `--transition-smooth` used 8
 *
 * The durations were the 11 / 12 / 13px problem in the time domain -- 90, 100,
 * 120, 140, 150, 160 and 180ms all in use, and written in two units (`120ms`
 * next to `0.12s`). Nothing in that spread is perceptible as a difference.
 *
 * The shadows were worse than drift: most were `rgba(0, 0, 0, …)` written out
 * by hand, so they did not follow the light theme the way `--shadow-*` does.
 * Tokenising them fixed the light theme in ~59 places as a side effect.
 *
 * What is deliberately NOT swept:
 *
 *   - `animation` timings. A spinner's 1s is a *rate*, not a response to the
 *     user, and snapping it to a UI duration would be wrong.
 *   - `linear` easing. A constant rate is a decision (progress fills), so it
 *     passes; `ease` and friends do not, because they were the default nobody
 *     chose.
 *   - Coloured glows, `0 0 0 Npx` rings, insets and x-offset shadows. Each
 *     carries meaning (accent, selection, groove, drawer edge) that an
 *     elevation step cannot express. 29 of those remain, by design.
 */

const indexCss = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.(tsx?|css)$/.test(entry.name) ? [path] : [];
    });

const files = sourceRoots.flatMap(walk).map((path) => ({ path: relOf(path), text: readFileSync(path, 'utf8') }));

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/* ------------------------------------------------------------------ motion */

const TRANSITION = /\b(transition|transitionDuration|transition-duration|transition-timing-function)\b\s*:\s*['"`]?([^;'"`\n}]+)/g;
const rawDurations: string[] = [];
const rawEasings: string[] = [];
let transitionsSeen = 0;

for (const file of files) {
    for (const match of file.text.matchAll(TRANSITION)) {
        const value = match[2];
        transitionsSeen += 1;
        const where = `${file.path}:${lineOf(file.text, match.index)}`;
        for (const duration of value.matchAll(/(?<!--duration-[a-z]*|\d)(\d*\.?\d+)(ms|s)\b/g)) {
            rawDurations.push(`${where} ${duration[1]}${duration[2]}`);
        }
        // `linear` and `steps()` are choices; `ease*` and a hand-written curve
        // are the thing this replaces.
        for (const easing of value.matchAll(/(^|[\s,(])(ease-in-out|ease-out|ease-in|ease|cubic-bezier\([^)]*\))(?=$|[\s,)])/g)) {
            rawEasings.push(`${where} ${easing[2]}`);
        }
    }
}

/* --------------------------------------------------------------- elevation */

/**
 * A neutral, single-layer, outward cast shadow — the shape the elevation scale
 * covers. Returns false for everything the scale deliberately does not own.
 */
const isElevation = (value: string): boolean => {
    const v = value.trim();
    if (/\binset\b/.test(v) || v.includes('var(') || v === 'none') return false;
    if (v.split(/,(?![^(]*\))/).length > 1) return false;
    const parts = v.split(/\s+/);
    const lengths: number[] = [];
    let i = 0;
    for (; i < parts.length; i += 1) {
        const m = /^(-?\d*\.?\d+)(px|rem)?$/.exec(parts[i]);
        if (!m) break;
        lengths.push(Number(m[1]) * (m[2] === 'rem' ? 16 : 1));
    }
    if (lengths.length < 3 || lengths[0] !== 0) return false;
    const rgb = /rgba?\(\s*(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(parts.slice(i).join(' '));
    if (!rgb) return false;
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    const neutral = (r === g && g === b) || (r === 15 && g === 23 && b === 42);
    // A white halo is a different idiom from a cast shadow.
    return neutral && r <= 127;
};

const rawShadows: string[] = [];
let shadowsSeen = 0;
/** The same `off-scale: <why>` marker the dimension scale uses. */
const justified = (text: string, index: number): boolean =>
    /off-scale:[\s\S]{0,200}$/.test(text.slice(Math.max(0, index - 220), index));

for (const file of files) {
    for (const match of file.text.matchAll(/\b(box-shadow|boxShadow)\b\s*:\s*['"`]?([^;'"`\n}]+)/g)) {
        shadowsSeen += 1;
        if (!isElevation(match[2])) continue;
        if (justified(file.text, match.index)) continue;
        rawShadows.push(`${file.path}:${lineOf(file.text, match.index)} ${match[2].trim()}`);
    }
}

describe('motion', () => {
    it('reads the transitions it claims to check (parser health)', () => {
        expect(transitionsSeen).toBeGreaterThan(100);
    });

    it('declares three durations and one curve', () => {
        for (const token of ['--duration-fast', '--duration-base', '--duration-slow', '--ease-standard']) {
            expect(indexCss, `${token} is not declared`).toContain(`${token}:`);
        }
    });

    it('writes every transition duration as a token', () => {
        expect(rawDurations.sort()).toEqual([]);
    });

    it('writes every transition curve as a token (or leaves it linear on purpose)', () => {
        expect(rawEasings.sort()).toEqual([]);
    });
});

describe('elevation', () => {
    it('reads the shadows it claims to check (parser health)', () => {
        expect(shadowsSeen).toBeGreaterThan(80);
    });

    it('declares the elevation scale in every theme', () => {
        // A shadow written by hand is almost always `rgba(0,0,0,…)`, which is
        // invisible on a light background; the tokens are what carry the
        // other themes. Counted against THEME_IDS rather than a literal 2, so
        // a theme added to the registry has to bring its own elevation.
        for (const token of ['--shadow-ambient', '--shadow-sm', '--shadow-md', '--shadow-lg']) {
            const declarations = [...indexCss.matchAll(new RegExp(`^\\s*${token}:`, 'gm'))];
            expect(
                declarations.length,
                `${token} is declared ${declarations.length} times, not once per theme`,
            ).toBe(THEME_IDS.length);
        }
    });

    it('writes every neutral cast shadow as an elevation token', () => {
        expect(rawShadows.sort()).toEqual([]);
    });
});

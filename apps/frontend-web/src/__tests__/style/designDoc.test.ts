import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BREAKPOINT, HEIGHT } from '../../theme/breakpoints';
import { pageCss } from '../sourceRoots';

/**
 * DESIGN.md is read before a screen is changed, so a value in it that the
 * stylesheet no longer has is worse than none: it is followed.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const doc = readFileSync(join(repo, 'DESIGN.md'), 'utf8');
const css = pageCss();

const STEP = /^(--(?:space|text|radius|control)-(?:\d+|pill))$/;
const declared = new Map(
    [...css.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].filter((m) => STEP.test(m[1]) && m[2] !== '0').map((m) => [m[1], m[2]]),
);
const written = new Map([...doc.matchAll(/^\| `(--[\w-]+)` \| (\S+) \|/gm)].map((m) => [m[1], m[2]]));

describe('DESIGN.md', () => {
    it('lists every step of the scales, with the value tokens.css gives it', () => {
        expect(declared.size).toBeGreaterThan(30);
        expect([...written].sort()).toEqual([...declared].sort());
    });

    it('names only tokens that exist', () => {
        const names = [...doc.matchAll(/`(--[a-z][a-z0-9-]*)`/g)].map((m) => m[1]).filter((name) => !name.startsWith('--chat-x-'));
        expect(names.length).toBeGreaterThan(30);
        expect(names.filter((name) => !new RegExp(`^\\s*${name}:`, 'm').test(css))).toEqual([]);
    });

    it('states the widths and the height the layout changes at', () => {
        for (const px of [...Object.values(BREAKPOINT), ...Object.values(HEIGHT)]) expect(doc).toContain(`${px}px`);
    });

    it('is reached from the instructions an agent always reads, and from the ones a screen\'s file brings in', () => {
        expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf8')).toContain('(DESIGN.md)');
        for (const file of ['.claude/rules/frontend-design.md', '.claude/skills/frontend-design/SKILL.md']) {
            expect(existsSync(join(repo, file)), file).toBe(true);
            expect(readFileSync(join(repo, file), 'utf8')).toContain('DESIGN.md');
        }
    });
});

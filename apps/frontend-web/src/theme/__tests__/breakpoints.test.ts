import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BREAKPOINT, below } from '../breakpoints';

/**
 * The app changes layout at two widths, and both copies of those numbers agree.
 *
 * There were three, arrived at separately: 768 for the role tokens and the
 * swipe navigation, 900 in `SharedView` with no CSS rule at 900 to match it,
 * and 1024 in the explorer and the photo view. Between 768 and 1024 the app
 * contradicted itself — `--pad-section` had already collapsed to its narrow
 * value while `FileExplorer` still believed it was on a phone.
 *
 * `@media` cannot read a custom property, so the widths necessarily exist
 * twice: once in `breakpoints.ts` and once as literals in index.css. Nothing
 * but this test stops the two from drifting apart again, which is exactly how
 * they drifted the first time.
 */

const srcDir = fileURLToPath(new URL('../..', import.meta.url));
const indexCss = readFileSync(join(srcDir, 'index.css'), 'utf8');

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

const widths = Object.values(BREAKPOINT) as number[];

describe('breakpoints', () => {
    it('names two widths and formats them as media queries', () => {
        expect(widths).toEqual([768, 1024]);
        expect(below('COMPACT')).toBe('(max-width: 768px)');
    });

    it('uses only those widths in the stylesheet', () => {
        const used = [...indexCss.matchAll(/@media[^{]*?\(\s*(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]));
        expect(used.length).toBeGreaterThan(2);
        expect([...new Set(used)].sort((a, b) => a - b).filter((w) => !widths.includes(w))).toEqual([]);
    });

    it('uses only those widths in the components', () => {
        // A width written out by hand is one that cannot follow the constant.
        const offenders: string[] = [];
        for (const path of walk(srcDir)) {
            if (path.endsWith('breakpoints.ts')) continue;
            const text = readFileSync(path, 'utf8');
            const where = path.slice(srcDir.length);
            // Only widths used as a *breakpoint*: `max-width` is also an
            // ordinary declaration (a prose column, a popup), and those are
            // measurements, not places the layout changes.
            for (const m of text.matchAll(/useIsMobile\(\s*(\d+)\s*\)|@media[^{'"`]*?\(\s*(?:max|min)-width:\s*(\d+)px/g)) {
                const width = Number(m[1] ?? m[2]);
                if (widths.includes(width)) continue;
                // A frame the app does not own (a book's reading layout, a
                // rendered document) has its own breakpoints; it says so.
                const before = text.slice(Math.max(0, m.index - 220), m.index);
                if (/off-scale:[\s\S]{0,200}$/.test(before)) continue;
                offenders.push(`${where} ${width}px`);
            }
        }
        expect(offenders.sort()).toEqual([]);
    });

    it('switches the responsive role tokens at the compact width', () => {
        // The roles are the CSS half of `useIsMobile()`; if they moved apart,
        // a component would tighten its padding at a different width than the
        // layout it sits in.
        const query = new RegExp(`@media \\(max-width: ${BREAKPOINT.COMPACT}px\\)[^{]*\\{\\s*:root\\s*\\{([\\s\\S]*?)\\}`);
        const block = indexCss.match(query);
        expect(block, 'no :root override at the compact width').not.toBeNull();
        expect(block?.[1]).toContain('--pad-section');
        expect(block?.[1]).toContain('--text-title');
    });
});

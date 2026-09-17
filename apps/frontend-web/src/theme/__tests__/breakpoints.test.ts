import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { BREAKPOINT, CONTAINER, below } from '../breakpoints';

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

    it('uses only the declared container widths in the stylesheet', () => {
        // `@container` measures an element, not the viewport, so these are a
        // separate axis -- but they are still widths the layout changes at,
        // and they were invisible to this file until 2026-09-17.
        const declared = Object.values(CONTAINER) as number[];
        const used = [...indexCss.matchAll(/@container[^{]*?\(\s*(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]));
        expect(used.length).toBeGreaterThan(1);
        expect([...new Set(used)].sort((a, b) => a - b).filter((width) => !declared.includes(width))).toEqual([]);
    });

    it('does not compare a width against a number written by hand', () => {
        // The drift `breakpoints.ts` was written to stop had re-formed in a
        // shape the two scans above cannot see: `viewport.width < 768` in two
        // components, `width < 720` in a viewer, and two viewers each holding
        // a local `const BREAKPOINT = 720` that shadowed the name this module
        // exports. None of them is a `@media` rule or a `useIsMobile()` call.
        //
        // A width compared against a literal is the shape, read with the
        // parser rather than a regex so `1024` as a KiB multiplier and `560`
        // as a popup size do not get swept in. The floor of 200 keeps
        // `width > 0` guards out.
        const comparisons = new Set([
            ts.SyntaxKind.LessThanToken,
            ts.SyntaxKind.LessThanEqualsToken,
            ts.SyntaxKind.GreaterThanToken,
            ts.SyntaxKind.GreaterThanEqualsToken,
        ]);
        const offenders: string[] = [];
        for (const path of walk(srcDir)) {
            if (path.endsWith('breakpoints.ts')) continue;
            const where = path.slice(srcDir.length);
            const source = ts.createSourceFile(
                path,
                readFileSync(path, 'utf8'),
                ts.ScriptTarget.Latest,
                true,
                ts.ScriptKind.TSX,
            );
            const at = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
            const visit = (node: ts.Node): void => {
                if (ts.isBinaryExpression(node) && comparisons.has(node.operatorToken.kind)) {
                    for (const [subject, other] of [
                        [node.left, node.right],
                        [node.right, node.left],
                    ] as const) {
                        if (!ts.isNumericLiteral(other)) continue;
                        if (Number(other.text) < 200) continue;
                        if (!/width/i.test(subject.getText(source))) continue;
                        offenders.push(`${where}:${at(node)} ${node.getText(source).slice(0, 60)}`);
                    }
                }
                // ...and the constant that holds such a number.
                const named = ts.isParameter(node) || ts.isVariableDeclaration(node);
                if (named && node.initializer && ts.isNumericLiteral(node.initializer)) {
                    const name = node.name.getText(source);
                    if (Number(node.initializer.text) >= 200 && /breakpoint/i.test(name)) {
                        offenders.push(`${where}:${at(node)} ${name} = ${node.initializer.text}`);
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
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

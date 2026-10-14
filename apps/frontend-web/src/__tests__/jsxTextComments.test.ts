import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A `//` comment among JSX children is not a comment: it is text, and it is
 * drawn. On 2026-10-14 a note written that way above a HAR table row showed
 * up on every row of the viewer (keyboard-unreachable-controls-2026-10-14.md).
 * Among children a comment is `{/* … *\/}`. This finds JSX text that starts a
 * line with `// `.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

const slashText = (source: string, file: string): string[] => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isJsxText(node) && /(^|\n)[ \t]*\/\/ /.test(node.getText(sf))) {
            found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
};

describe('JSX text comments', () => {
    it('catches a // comment among children (parser health)', () => {
        const sample = [
            'export const A = () => (',
            '    <tbody>',
            '        // drawn on the page',
            '        <tr />',
            '        {/* a real comment */}',
            '        <a href="https://example.test">https://example.test</a>',
            '    </tbody>',
            ');',
        ].join('\n');
        expect(slashText(sample, 'a.tsx')).toEqual(['a.tsx:3']);
    });

    it('draws no comment as text', () => {
        expect(walk(srcDir).flatMap((path) => slashText(readFileSync(path, 'utf8'), path.slice(srcDir.length)))).toEqual([]);
    });
});

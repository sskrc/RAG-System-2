import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CATALOGS } from './catalogs';

/**
 * The viewers' words (`viewers.json`) are read with a viewer and not with the
 * first page (i18n.ts). So what is drawn without one asks for none of them:
 * its key would show in place of the words.
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));

/** The imports of a source: what it needs at once, and what it loads later, with whether that waits for the viewers' words. */
const importsOf = (path: string) => {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: Array<{ to: string; withWords: boolean }> = [];
    const add = (specifier: ts.Node | undefined, withWords: boolean) => {
        if (!specifier || !ts.isStringLiteralLike(specifier) || !specifier.text.startsWith('.')) return;
        const base = join(dirname(path), specifier.text);
        const to = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]
            .find((candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile());
        if (to) found.push({ to, withWords });
    };
    const visit = (node: ts.Node, withWords: boolean) => {
        if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) add(node.moduleSpecifier, false);
        if (ts.isExportDeclaration(node) && !node.isTypeOnly) add(node.moduleSpecifier, false);
        let inside = withWords;
        if (ts.isCallExpression(node)) {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], withWords);
            if (ts.isIdentifier(node.expression) && node.expression.text === 'withViewerWords') inside = true;
        }
        ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(source, false);
    return found;
};

/** Every source reached from `main.tsx` without passing `withViewerWords`, with the one it was reached from. */
const drawnWithoutAViewer = () => {
    const from = new Map<string, string | null>([[join(SRC, 'main.tsx'), null]]);
    for (const path of from.keys()) {
        for (const { to, withWords } of importsOf(path)) if (!withWords && !from.has(to)) from.set(to, path);
    }
    return from;
};

const leaf = (tree: unknown, key: string) => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], tree);

describe("the viewers' words", () => {
    const from = drawnWithoutAViewer();

    it('are not asked for by what is drawn without a viewer', () => {
        const asked: string[] = [];
        for (const path of from.keys()) {
            const text = readFileSync(path, 'utf8');
            for (const match of text.matchAll(/\bt\(\s*(['"`])(preview\.[^'"`$]*)/g)) {
                if (typeof leaf(CATALOGS.en.translation, match[2]) !== 'string') asked.push(`${relative(SRC, path)}: ${match[2]} (reached from ${relative(SRC, from.get(path) ?? '')})`);
            }
        }
        expect(asked, "move the word out of viewers.json, or load the module through withViewerWords").toEqual([]);
    });

    it('come with the viewer and the editor, and are found by the walk', () => {
        const reached = [...from.keys()].map((path) => relative(SRC, path));
        expect(reached.length).toBeGreaterThan(300);
        expect(reached).toContain('components/FileExplorer/LazyPreviewOverlay.tsx');
        for (const viewer of ['components/FileExplorer/FullPreviewOverlay.tsx', 'components/FileExplorer/Viewers/Registry.tsx', 'components/FileExplorer/Viewers/Code/TextEditor.tsx']) {
            expect(existsSync(join(SRC, viewer)), viewer).toBe(true);
            expect(reached).not.toContain(viewer);
        }
    });

    it('are in one catalog only, and nothing but `preview.*`', () => {
        const leaves = (tree: object, prefix = ''): string[] => Object.entries(tree)
            .flatMap(([key, value]) => (value && typeof value === 'object' ? leaves(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
        for (const language of ['en', 'ja'] as const) {
            expect(Object.keys(CATALOGS[language].viewers)).toEqual(['preview']);
            const first = new Set(leaves(CATALOGS[language].translation));
            expect(leaves(CATALOGS[language].viewers).filter((key) => first.has(key))).toEqual([]);
        }
    });
});

import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

// The viewers' table names every format's reader, 650 KB of them: a page that opens a file only now and then asks for
// it when it does (`LazyPreviewOverlay`, project-review-fixes-2026-12-26.md). One import written outright anywhere on
// the way brings it all back into the page, and nothing else would show it.

const SRC = fileURLToPath(new URL('../../..', import.meta.url));
const PAGES = ['Photos/PhotoExplorer.tsx', 'RagSystemChat/RagSystemChat.tsx', 'RagSystemChat/SharedChat.tsx', 'ChatFiles/ChatFilesView.tsx', 'FileExplorer/FileExplorer.tsx'];
const HEAVY = ['FileExplorer/FullPreviewOverlay.tsx', 'FileExplorer/Viewers/Registry.tsx'];
const inComponents = (path: string) => resolve(SRC, 'components', path);

/** The files of the app a file cannot load without: its imports that are not types, nor `import()`. */
const loadedWith = (file: string): string[] => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest).statements.flatMap((statement) => {
    let target: ts.Expression | undefined;
    if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        const named = clause?.namedBindings;
        const onlyTypes = clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
        if (!clause?.isTypeOnly && !onlyTypes) target = statement.moduleSpecifier;
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
        target = statement.moduleSpecifier;
    }
    if (!target || !ts.isStringLiteral(target) || !target.text.startsWith('.')) return [];
    const base = resolve(dirname(file), target.text);
    const found = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((path) => /\.tsx?$/.test(path) && existsSync(path));
    return found ? [found] : [];
});

it.each(PAGES)('%s does not load the viewers before a file is opened', (page) => {
    const from = new Map<string, string | null>([[inComponents(page), null]]);
    for (const file of from.keys()) for (const next of loadedWith(file)) if (!from.has(next)) from.set(next, file);
    expect(from.size).toBeGreaterThan(20);
    const ways = HEAVY.map(inComponents).filter((file) => {
        expect(existsSync(file), file).toBe(true);
        return from.has(file);
    }).map((file) => {
        const way: string[] = [];
        for (let at: string | null | undefined = file; at; at = from.get(at)) way.push(relative(SRC, at));
        return way.join(' <- ');
    });
    expect(ways).toEqual([]);
});

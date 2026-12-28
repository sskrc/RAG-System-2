import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Every read a viewer makes passes an AbortSignal, so that closing the viewer or moving to the next
 * file ends the transfer (project-review-fixes-2026-12-26.md). An effect's read takes the effect's
 * controller, a whole file `useFileLoad`, anything else `useReadSignal`.
 *
 * What it cannot see: whether the signal passed is one that is ever aborted.
 */

const root = fileURLToPath(new URL('../..', import.meta.url));

const READS = new Set(['apiFetch', 'apiFetchOptional', 'fetchHead', 'readRange', 'openRangeBuffer', 'apiClient.get']);

/** Calls without a signal, per file, and why. */
const WITHOUT: Record<string, { count: number; why: string }> = {
    'Viewers/Code/collabSession.ts': { count: 1, why: 'a save: it goes on after the editor is closed' },
    'Viewers/Specialized/ScratchPreview.tsx': { count: 1, why: 'a save' },
    'Viewers/Specialized/VensimPreview.tsx': { count: 1, why: 'a save' },
    'Viewers/Common/wordCorrections/useWordCorrections.ts': { count: 1, why: 'a save' },
    'Preview/usePhotoRotation.ts': { count: 1, why: 'a save' },
    'Viewers/Specialized/dataEngine/duckdbEngine.ts': { count: 1, why: 'a HEAD whose answer every viewer shares' },
};

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

/** The names of READS that this file imports from the app's lib (vcd/ghw.ts has a `readRange` of its own). */
const importedReads = (sf: ts.SourceFile): Set<string> => {
    const names = new Set<string>();
    for (const statement of sf.statements) {
        if (!ts.isImportDeclaration(statement) || !/\/lib\//.test(statement.moduleSpecifier.getText(sf))) continue;
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) names.add(element.name.text);
    }
    return names;
};

const scan = () => {
    let reads = 0;
    const bare: Record<string, string[]> = {};
    for (const path of [...walk(join(root, 'Viewers')), ...walk(join(root, 'Preview'))]) {
        const text = readFileSync(path, 'utf8');
        const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const imported = importedReads(sf);
        const visit = (node: ts.Node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText(sf);
                if (READS.has(callee) && imported.has(callee.split('.')[0])) {
                    reads += 1;
                    if (!node.arguments.slice(1).some((argument) => /\bsignal\b/.test(argument.getText(sf)))) {
                        const file = relative(root, path);
                        (bare[file] ??= []).push(`${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${node.getText(sf).slice(0, 80)}`);
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return { reads, bare };
};

describe('reads of the viewers', () => {
    const { reads, bare } = scan();

    it('finds the reads (parser health)', () => {
        expect(reads).toBeGreaterThan(100);
    });

    it('pass a signal', () => {
        const unexplained = Object.entries(bare).filter(([file, calls]) => calls.length !== WITHOUT[file]?.count);
        expect(unexplained).toEqual([]);
    });

    it('has no exception that is no longer needed', () => {
        expect(Object.keys(WITHOUT).filter((file) => !bare[file])).toEqual([]);
    });
});

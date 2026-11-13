import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/**
 * The modules a source names, for the tests that hold where the app imports
 * from: static imports, `export … from`, `import()`, `require()`, `import type`
 * and the `vi.mock` family, read with the TypeScript parser so a path in a
 * comment or a string is not one. (The chat package keeps the same reading for
 * its own boundary, `apps/chat-ui/src/__tests__/sourceGraph.ts`, a copy in the
 * chat's repository (sskrc/ai-chat); `sourceImportsCopy.test.ts` holds this one to the
 * cases that the chat's `sourceGraphCopy.test.ts` holds that one to.)
 *
 * Not a test file: the tests import it.
 */

const MODULE_CALLEES = new Set(['import', 'require', 'vi.mock', 'vi.doMock', 'vi.importActual', 'vi.importMock']);

export const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry.name) ? [path] : [];
    });

/** Every module a text names. */
export const specifiersOfText = (file: string, text: string): string[] => {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
            found.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
            const callee = node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : node.expression.getText(source);
            if (MODULE_CALLEES.has(callee)) found.push(node.arguments[0].text);
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
            found.push(node.argument.literal.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
};

export const specifiersOf = (file: string): string[] => specifiersOfText(file, readFileSync(file, 'utf8'));

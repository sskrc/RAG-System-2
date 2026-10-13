import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Every stylesheet that is not a CSS Module sits in the `global` cascade layer,
 * and CSS Modules sit outside it (global.css says why). The arrangement is
 * what lets a component's own rule beat the shared sheet the way the inline
 * style it replaced did (inline-style-to-css-modules-2026-10-13.md).
 *
 * A stylesheet that skips the layer breaks it without a sound. Imported plainly
 * from JS it lands unlayered, so each of its rules now beats every rule in
 * index.css whatever the specificity -- and a library sheet imported that way
 * turns round every contest index.css used to win against it. Nothing renders
 * wrong until the two happen to meet on one element.
 */

const srcDir = fileURLToPath(new URL('../..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'mermaidFrame' ? [] : walk(path);
        return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
    });

const files = walk(srcDir);
const rel = (path: string) => relative(srcDir, path);
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

const isVendorSheet = (path: string) => /^vendor\/[\w-]+\.css$/.test(rel(path));

describe('the global layer', () => {
    it('is declared first and holds index.css', () => {
        const statements = stripComments(readFileSync(join(srcDir, 'global.css'), 'utf8'))
            .split(';')
            .map((s) => s.trim())
            .filter(Boolean);
        expect(statements).toEqual(['@layer global', '@import "./index.css" layer(global)']);
    });

    it('is the only way a stylesheet reaches the page from JS', () => {
        const stray: string[] = [];
        let seen = 0;
        for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
            const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
            for (const statement of source.statements) {
                if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
                const spec = statement.moduleSpecifier.text;
                if (!/\.css(\?.*)?$/.test(spec)) continue;
                seen += 1;
                if (spec.endsWith('.module.css')) continue;
                const target = spec.startsWith('.') ? resolve(dirname(file), spec) : spec;
                if (target === join(srcDir, 'global.css') && rel(file) === 'main.tsx') continue;
                if (spec.startsWith('.') && isVendorSheet(target)) continue;
                stray.push(`${rel(file)} imports ${spec}`);
            }
        }
        // A scanner that sees nothing reports a clean result.
        expect(seen).toBeGreaterThan(5);
        expect(stray).toEqual([]);
    });

    it('wraps each library sheet in it and does nothing else', () => {
        const vendor = files.filter(isVendorSheet);
        expect(vendor.length).toBeGreaterThan(3);
        const wrong = vendor.flatMap((file) =>
            stripComments(readFileSync(file, 'utf8'))
                .split(';')
                .map((s) => s.trim())
                .filter(Boolean)
                .filter((s) => !/^@import "[^"]+" layer\(global\)$/.test(s))
                .map((s) => `${rel(file)}: ${s}`),
        );
        expect(wrong).toEqual([]);
    });

    it('also holds the CSS a component renders in a <style> element', () => {
        const outside: string[] = [];
        let seen = 0;
        for (const file of files.filter((f) => f.endsWith('.tsx'))) {
            const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            const templates = new Map<string, string>();
            const collect = (node: ts.Node): void => {
                if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
                    const init = node.initializer;
                    if (ts.isNoSubstitutionTemplateLiteral(init)) templates.set(node.name.text, init.text);
                    else if (ts.isTemplateExpression(init)) templates.set(node.name.text, init.head.text);
                }
                ts.forEachChild(node, collect);
            };
            collect(source);
            const visit = (node: ts.Node): void => {
                if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'style') {
                    seen += 1;
                    const child = node.children.find(ts.isJsxExpression)?.expression;
                    let text: string | undefined;
                    if (child && ts.isNoSubstitutionTemplateLiteral(child)) text = child.text;
                    else if (child && ts.isTemplateExpression(child)) text = child.head.text;
                    else if (child && ts.isIdentifier(child)) text = templates.get(child.text);
                    if (!text || !/^\s*@layer global \{/.test(stripComments(text))) {
                        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
                        outside.push(`${rel(file)}:${line}`);
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        expect(seen).toBeGreaterThan(0);
        expect(outside).toEqual([]);
    });

    it('leaves CSS Modules outside it, with nothing pulled in', () => {
        // An @import inside a module is inlined *before* the module transform,
        // so every class in the imported sheet would come out renamed.
        const imports = files
            .filter((f) => f.endsWith('.module.css'))
            .filter((f) => /@import\b/.test(stripComments(readFileSync(f, 'utf8'))))
            .map(rel);
        const layered = files
            .filter((f) => f.endsWith('.module.css'))
            .filter((f) => /@layer\b/.test(stripComments(readFileSync(f, 'utf8'))))
            .map(rel);
        expect(imports).toEqual([]);
        expect(layered).toEqual([]);
    });
});

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { relOf, sourceRoots } from '../sourceRoots';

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

const files = sourceRoots.flatMap(walk);
const rel = (path: string) => relOf(path);
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

const isVendorSheet = (path: string) => /^(ui-kit\/)?vendor\/[\w-]+\.css$/.test(rel(path));
/** A skin: a component's sheet for the DOM a library builds inside it (global.css). */
const isSkinSheet = (path: string) => /\.skin\.css$/.test(path);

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
                // The kit's own library sheet, read from the package.
                if (/^@rag-system\/ui-kit\/vendor\/[\w-]+\.css$/.test(spec)) continue;
                // A skin sits next to the component that reads it.
                if (/^\.\/[\w-]+\.skin\.css$/.test(spec)) continue;
                // The element's sheet for a page with no stylesheet of its own (checked whole below).
                if (spec === './aiChatElement.css' && rel(file) === 'chat-ui/aiChatElement.tsx') continue;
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

    it('holds each skin whole, next to the component that reads it', () => {
        const skins = files.filter(isSkinSheet);
        expect(skins.length).toBeGreaterThan(1);
        const wrong = skins.flatMap((file) => {
            const text = stripComments(readFileSync(file, 'utf8')).trim();
            // One block, nothing outside it: `@layer global { ... }`.
            const whole = /^@layer global \{[\s\S]*\}$/.test(text) && text.indexOf('@layer', 1) < 0;
            const readers = files.filter((f) => f.endsWith('.tsx') && dirname(f) === dirname(file)
                && readFileSync(f, 'utf8').includes(`'./${file.slice(dirname(file).length + 1)}'`));
            return [
                ...(whole ? [] : [`${rel(file)} is not one @layer global block`]),
                ...(readers.length ? [] : [`${rel(file)} is read by no component beside it`]),
            ];
        });
        expect(wrong).toEqual([]);
    });

    it('has the chat element\'s sheet bring the kit\'s in the layer, and nothing outside it', () => {
        // `<ai-chat>` is for a page with no stylesheet of its own (ui-kit styles/global.css is the same for an app that has none): the
        // kit's sheet goes in `global`, and the one rule the element needs is in `global` too, so the page's own rules win.
        const sheet = files.find((f) => rel(f) === 'chat-ui/aiChatElement.css');
        expect(sheet).toBeDefined();
        const text = stripComments(readFileSync(sheet!, 'utf8')).trim();
        expect(text.replace(/@layer global \{[\s\S]*\}$/, '').split(';').map((s) => s.trim()).filter(Boolean)).toEqual([
            '@layer global',
            '@import "@rag-system/ui-kit/styles/index.css" layer(global)',
        ]);
        expect(text).toMatch(/@layer global \{\s*ai-chat \{[^}]*\}\s*\}$/);
    });

    it('is not bypassed by a <style> element in a component', () => {
        // The last six went into skins, a module rule and the FontFace API
        // (inline-style-to-css-modules-2026-10-13.md, stage 12).
        const found: string[] = [];
        let parsed = 0;
        for (const file of files.filter((f) => f.endsWith('.tsx'))) {
            const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            parsed += 1;
            const visit = (node: ts.Node): void => {
                if ((ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'style')
                    || (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'style')) {
                    found.push(`${rel(file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        expect(parsed).toBeGreaterThan(100);
        expect(found).toEqual([]);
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

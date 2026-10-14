import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Every button and link has a name.
 *
 * A control whose only content is an icon is announced as "button" and
 * nothing else, and shows no tooltip under the pointer. On 2026-10-14 there
 * were 52 of them — the explorer's list/grid toggle, the drawer button on
 * every page, the preview's previous/next, the media transport, the zoom
 * plates (unnamed-icon-buttons-2026-10-14.md). Each now carries `aria-label`
 * (the name) and `title` (the tooltip); this keeps a new one from arriving.
 *
 * A control counts as named when it has `aria-label`, `aria-labelledby` or
 * `title`, when anything inside it can put words on the screen, or when an
 * `<img>` inside has `alt`. "Can put words on the screen" is read generously
 * so the test never fails on a control that is fine: any text, any expression
 * that is not plainly an element or `null`, and any component other than a
 * lucide icon (it may render text of its own) all count. A spread of props
 * may carry the name, so it counts too.
 *
 * Elements are read with the TypeScript parser, for the reason
 * styleConventions.test.ts gives: `<` in ordinary code is not a tag.
 */

const srcDir = fileURLToPath(new URL('..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

const CONTROL_TAGS = new Set(['button', 'a', 'motion.button', 'motion.a']);
const NAME_ATTRIBUTES = new Set(['aria-label', 'aria-labelledby', 'title']);

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const attribute = (opening: Opening, name: string) =>
    opening.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);

/** Names imported from lucide-react: the only components known to draw no words. */
const lucideIcons = (sf: ts.SourceFile): Set<string> => {
    const names = new Set<string>();
    for (const statement of sf.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        if (statement.moduleSpecifier.text !== 'lucide-react') continue;
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) names.add(element.name.text);
    }
    return names;
};

/** Whether this subtree can put words on the screen (or name its control through `alt`). */
const speaks = (node: ts.Node, icons: Set<string>): boolean => {
    if (ts.isJsxText(node)) return !node.containsOnlyTriviaWhiteSpaces;
    if (ts.isJsxExpression(node)) return node.expression ? speaks(node.expression, icons) : false;
    if (ts.isParenthesizedExpression(node)) return speaks(node.expression, icons);
    if (ts.isConditionalExpression(node)) return speaks(node.whenTrue, icons) || speaks(node.whenFalse, icons);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return speaks(node.right, icons);
    if (node.kind === ts.SyntaxKind.NullKeyword) return false;
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText();
        if (tag === 'img') return attribute(opening, 'alt') !== undefined;
        if (icons.has(tag)) return false;
        // Any other component may render words of its own.
        if (/^[A-Z]/.test(tag) && !tag.startsWith('motion.')) return true;
        return ts.isJsxElement(node) && node.children.some((child) => speaks(child, icons));
    }
    if (ts.isJsxFragment(node)) return node.children.some((child) => speaks(child, icons));
    // A string, a call, a variable: possibly words.
    return true;
};

const isControl = (opening: Opening) => {
    if (CONTROL_TAGS.has(opening.tagName.getText())) return true;
    const role = attribute(opening, 'role')?.initializer;
    return !!role && ts.isStringLiteral(role) && role.text === 'button';
};

const isNamed = (opening: Opening) =>
    opening.attributes.properties.some((a) => ts.isJsxSpreadAttribute(a) || NAME_ATTRIBUTES.has(a.name.getText()));

/** `file:line tag` for every control with no name, in source order. */
const unnamedControls = (source: string, file: string): string[] => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const icons = lucideIcons(sf);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
            const opening = ts.isJsxElement(node) ? node.openingElement : node;
            const children = ts.isJsxElement(node) ? node.children : ts.factory.createNodeArray<ts.JsxChild>();
            if (isControl(opening) && !isNamed(opening) && !children.some((child) => speaks(child, icons))) {
                const { line } = sf.getLineAndCharacterOfPosition(opening.getStart(sf));
                found.push(`${file}:${line + 1} ${opening.tagName.getText()}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
};

describe('control names', () => {
    it('catches each kind on a sample (parser health)', () => {
        // A checker that silently matches nothing reports a clean result.
        const sample = [
            "import { X, Play, Pause, ExternalLink } from 'lucide-react';",
            'export const Sample = ({ on, t, rest, label }) => (<>',
            '    <button onClick={close}><X size={14} /></button>',
            '    <button>{on ? <Pause /> : <Play />}</button>',
            '    <button>{/* why */}<X /></button>',
            '    <a href="/x" target="_blank"><ExternalLink /></a>',
            '    <div role="button" onClick={close}><span><X /></span></div>',
            '    <motion.button>{on && <Play />}</motion.button>',
            '    <button />',
            "    <button aria-label={t('common.close')}><X /></button>",
            "    <button title={t('common.close')}><X /></button>",
            '    <button aria-labelledby="heading"><X /></button>',
            '    <button><X /> {t("common.close")}</button>',
            '    <button>{label}</button>',
            '    <button><span>OK</span></button>',
            '    <button {...rest}><X /></button>',
            '    <button><img src="a.png" alt="Avatar" /></button>',
            '    <button><StatusBadge /></button>',
            '    <div onClick={close}><X /></div>',
            '</>);',
        ].join('\n');
        expect(unnamedControls(sample, 'sample.tsx')).toEqual([
            'sample.tsx:3 button',
            'sample.tsx:4 button',
            'sample.tsx:5 button',
            'sample.tsx:6 a',
            'sample.tsx:7 div',
            'sample.tsx:8 motion.button',
            'sample.tsx:9 button',
        ]);
    });

    it('names every button and link in the app', () => {
        const found = walk(srcDir).flatMap((path) => unnamedControls(readFileSync(path, 'utf8'), path.slice(srcDir.length)));
        expect(found).toEqual([]);
    });
});

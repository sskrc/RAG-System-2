import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { relOf, sourceRoots } from './sourceRoots';

/**
 * Every modal dialog is a dialog, has a name, and keeps the app behind it out
 * of reach.
 *
 * On 2026-10-14 no dialog made what was behind it inert, ten had no role at
 * all (the preview among them), and the two shared shells drew a title they
 * never tied to the dialog (unnamed-icon-buttons-remaining-2026-10-14.md).
 * Now:
 *
 *  - an element with `aria-modal` carries `role="dialog"` or `"alertdialog"`,
 *    a name (`aria-label` or `aria-labelledby`), and the ref from
 *    `useModalLayer()`, which is what makes the rest inert;
 *  - a file that draws a backdrop (`modal-backdrop`) has such a dialog: a
 *    backdrop is what a modal dialog looks like.
 *
 * What it cannot see is a modal layer that carries neither `aria-modal` nor
 * a backdrop class — the preview was one. A new full-screen layer has to be
 * written as a dialog in the first place.
 *
 * Elements are read with the TypeScript parser, for the reason
 * styleConventions.test.ts gives: `<` in ordinary code is not a tag.
 */


const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const attribute = (opening: Opening, name: string) =>
    opening.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);

/** Every string literal in an attribute's value, however it is computed. */
const literals = (node: ts.Node | undefined): string[] => {
    if (!node) return [];
    if (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
    const found: string[] = [];
    ts.forEachChild(node, (child) => { found.push(...literals(child)); });
    return found;
};

/** Every identifier in an attribute's value. */
const identifiers = (node: ts.Node | undefined): string[] => {
    if (!node) return [];
    if (ts.isIdentifier(node)) return [node.text];
    const found: string[] = [];
    ts.forEachChild(node, (child) => { found.push(...identifiers(child)); });
    return found;
};

/** `file:line problem` for every modal dialog that breaks a rule, in source order. */
const problems = (source: string, file: string): string[] => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const layerRefs = new Set<string>();
    const found: string[] = [];
    let modals = 0;
    let backdropLine: number | null = null;
    const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    const collectRefs = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
            && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'useModalLayer') {
            layerRefs.add(node.name.text);
        }
        // The chat's own layer (chat/ui/modalLayer.ts) hands back `{ layerRef, onKeyDown }`: the ref is the one that holds the layer.
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
            && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'useChatModalLayer') {
            layerRefs.add(node.name.text);
        }
        if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer
            && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'useChatModalLayer') {
            for (const element of node.name.elements) if (ts.isIdentifier(element.name) && (element.propertyName ?? element.name).getText() === 'layerRef') layerRefs.add(element.name.text);
        }
        ts.forEachChild(node, collectRefs);
    };
    collectRefs(sf);

    const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const className = attribute(node, 'className');
            if (backdropLine === null && literals(className?.initializer).some((text) => /(^|\s)modal-backdrop(\s|$)/.test(text))) {
                backdropLine = lineOf(node);
            }
            if (attribute(node, 'aria-modal')) {
                modals++;
                const where = `${file}:${lineOf(node)}`;
                const roles = literals(attribute(node, 'role')?.initializer);
                if (!roles.some((role) => role === 'dialog' || role === 'alertdialog')) found.push(`${where} no dialog role`);
                if (!attribute(node, 'aria-label') && !attribute(node, 'aria-labelledby')) found.push(`${where} no name`);
                if (!identifiers(attribute(node, 'ref')?.initializer).some((name) => layerRefs.has(name))) found.push(`${where} no useModalLayer ref`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    if (backdropLine !== null && modals === 0) found.push(`${file}:${backdropLine} backdrop without a modal dialog`);
    return found;
};

describe('modal dialogs', () => {
    it('catches each kind on a sample (parser health)', () => {
        // A checker that silently matches nothing reports a clean result.
        const sample = [
            "import { useModalLayer } from '../hooks/useModalLayer';",
            'export const Sample = ({ t, open }) => {',
            '    const layer = useModalLayer();',
            '    const other = useRef(null);',
            '    return (<>',
            '        <div aria-modal="true" aria-label="a" ref={layer} />',
            '        <div role="dialog" aria-modal="true" ref={layer} />',
            '        <div role="dialog" aria-modal="true" aria-label="a" ref={other} />',
            "        <div role={open ? 'alertdialog' : undefined} aria-modal aria-labelledby=\"t\" ref={open ? layer : undefined} />",
            '        <div role="dialog" aria-label="not modal" />',
            '    </>);',
            '};',
        ].join('\n');
        expect(problems(sample, 'sample.tsx')).toEqual([
            'sample.tsx:6 no dialog role',
            'sample.tsx:7 no name',
            'sample.tsx:8 no useModalLayer ref',
        ]);
        expect(problems('export const B = () => <div className={`modal-backdrop ${x}`} onClick={close} />;', 'b.tsx'))
            .toEqual(['b.tsx:1 backdrop without a modal dialog']);
    });

    it('finds the dialogs (parser health)', () => {
        const files = sourceRoots.flatMap(walk).filter((path) => readFileSync(path, 'utf8').includes('aria-modal'));
        expect(files.length).toBeGreaterThan(15);
    });

    it('makes every modal dialog a named dialog that holds a layer', () => {
        const found = sourceRoots.flatMap(walk).flatMap((path) => problems(readFileSync(path, 'utf8'), relOf(path)));
        expect(found).toEqual([]);
    }, 30000); // reads every source: 2 s of work, more when a run of the whole suite shares the CPUs

    // A layer holds the keyboard while it is open, so nothing under it hears
    // Escape: the layer has to answer it itself, or hold the keys in a scope
    // of its own (the preview overlay). A dialog that said nothing used to
    // pass Escape to the preview under it, which closed (architecture-review-shortcuts-2026-10-18.md).
    it('gives every layer its Escape', () => {
        const silent = sourceRoots.flatMap(walk).flatMap((path) => {
            const text = readFileSync(path, 'utf8');
            return [...text.matchAll(/useModalLayer(?:<[^>]*>)?\(([^;]*)\);/g)]
                .filter((call) => !/onEscape|keyboard: false/.test(call[1]))
                .map((call) => `${relOf(path)}:${text.slice(0, call.index).split('\n').length}`);
        });
        // The chat's own layer takes its Escape as the first argument (`useChatModalLayer(onClose)`).
        const chatSilent = sourceRoots.flatMap(walk).flatMap((path) => {
            const text = readFileSync(path, 'utf8');
            return [...text.matchAll(/useChatModalLayer(?:<[^>]*>)?\(([^;]*)\);/g)]
                .filter((call) => call[1].trim() === '')
                .map((call) => `${relOf(path)}:${text.slice(0, call.index).split('\n').length}`);
        });
        expect([...silent, ...chatSilent]).toEqual([]);
    });
});

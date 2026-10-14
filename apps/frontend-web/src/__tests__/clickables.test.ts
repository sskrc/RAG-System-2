import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Whatever reacts to a click can be reached from the keyboard.
 *
 * On 2026-10-14 there were 63 `div`s, `span`s, `tr`s and an SVG `g` that did
 * something on a click and nothing on a key: sort headers, breadcrumbs, tree
 * toggles, layer switches, list rows (keyboard-unreachable-controls-2026-10-14.md).
 * They are buttons now. A plain element with `onClick` passes only as one of:
 *
 *  - a widget that owns its keys: an interactive `role`, `tabIndex` and an
 *    `onKeyDown`;
 *  - `role="option"`: a row of a listbox whose container keeps the focus and
 *    names the row with `aria-activedescendant` (the explorer's list);
 *  - a backdrop that closes what it sits under (`backdrop` or `scrim` in its
 *    class, or `data-modal-backdrop`): Escape and a close button do the same;
 *  - a handler that only stops the click from reaching its parent;
 *  - a pointer shortcut for something the keyboard does elsewhere, said so in
 *    a `pointer-only:` comment just above it, naming where. Those files are
 *    listed below, so a new one is a decision rather than an escape hatch.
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

/** Elements the browser already makes operable (or that take no click of their own meaning). */
const NATIVE = new Set(['button', 'a', 'input', 'select', 'textarea', 'label', 'summary', 'option', 'details', 'form', 'video', 'audio', 'iframe']);
const WIDGET_ROLES = new Set(['button', 'switch', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'link', 'slider', 'gridcell', 'row']);

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

const attribute = (opening: Opening, name: string) =>
    opening.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);

const stringValue = (a: ts.JsxAttribute | undefined): string | null => {
    const init = a?.initializer;
    if (init && ts.isStringLiteral(init)) return init.text;
    if (init && ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression)) return init.expression.text;
    return null;
};

const onlyStopsPropagation = (handler: ts.JsxAttribute) => {
    const text = handler.initializer?.getText().replace(/\s+/g, '') ?? '';
    return /^\{\(?(\w+)\)?=>\{?\1\.stopPropagation\(\);?\}?\}$/.test(text);
};

/** `file:line tag` for every plain element that takes a click and no key, in source order. */
const unreachable = (source: string, file: string): { found: string[]; pointerOnly: number } => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const lines = source.split('\n');
    const found: string[] = [];
    let pointerOnly = 0;
    const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tag = node.tagName.getText();
            const base = tag.startsWith('motion.') ? tag.slice('motion.'.length) : tag;
            const intrinsic = /^[a-z]/.test(base);
            const onClick = attribute(node, 'onClick');
            if (intrinsic && !NATIVE.has(base) && onClick) {
                const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
                const role = stringValue(attribute(node, 'role'));
                const className = attribute(node, 'className')?.initializer?.getText() ?? '';
                const above = lines.slice(Math.max(0, line - 4), line).join('\n');
                const widget = role !== null && WIDGET_ROLES.has(role) && !!attribute(node, 'tabIndex') && !!attribute(node, 'onKeyDown');
                const listOption = role === 'option';
                const backdrop = /backdrop|scrim/i.test(className) || !!attribute(node, 'data-modal-backdrop');
                if (/pointer-only:/.test(above)) pointerOnly++;
                else if (!widget && !listOption && !backdrop && !onlyStopsPropagation(onClick)) found.push(`${file}:${line + 1} ${tag}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return { found, pointerOnly };
};

describe('clickable elements', () => {
    it('catches each kind on a sample (parser health)', () => {
        // A checker that silently matches nothing reports a clean result.
        const sample = [
            'export const Sample = ({ go, close }) => (<>',
            '    <div onClick={go}>row</div>',
            '    <span className="chip" onClick={go}>chip</span>',
            '    <tr onClick={go}><td>cell</td></tr>',
            '    <motion.div onClick={go} />',
            '    <div role="button" onClick={go}>no key</div>',
            '    <div role="button" tabIndex={0} onClick={go}>no keydown</div>',
            '    <g onClick={go} />',
            '    <button onClick={go}>native</button>',
            '    <div role="button" tabIndex={0} onClick={go} onKeyDown={go}>widget</div>',
            '    <div role="option" onClick={go}>listbox row</div>',
            '    <div className="modal-backdrop" onClick={close} />',
            '    <div className={styles.scrim} onClick={close} />',
            '    <div data-modal-backdrop onClick={close} />',
            '    <div onClick={(e) => e.stopPropagation()}>card</div>',
            '    {/* pointer-only: the button beside it does the same. */}',
            '    <div onClick={go}>shortcut</div>',
            '    <Custom onClick={go} />',
            '</>);',
        ].join('\n');
        expect(unreachable(sample, 'sample.tsx')).toEqual({
            found: [
                'sample.tsx:2 div',
                'sample.tsx:3 span',
                'sample.tsx:4 tr',
                'sample.tsx:5 motion.div',
                'sample.tsx:6 div',
                'sample.tsx:7 div',
                'sample.tsx:8 g',
            ],
            pointerOnly: 1,
        });
    });

    const results = walk(srcDir).map((path) => ({ file: path.slice(srcDir.length), ...unreachable(readFileSync(path, 'utf8'), path.slice(srcDir.length)) }));

    it('leaves no click without a key', () => {
        expect(results.flatMap((r) => r.found)).toEqual([]);
    });

    it('keeps the pointer shortcuts deliberate', () => {
        // Each is a click on a row or a picture whose action has a button of
        // its own nearby; adding a file here is a decision.
        expect(results.filter((r) => r.pointerOnly > 0).map((r) => r.file).sort()).toEqual([
            'components/FileExplorer/FullPreviewOverlay.tsx',
            'components/FileExplorer/Viewers/ArchiveViewer.tsx',
            'components/FileExplorer/Viewers/Audio/VocaloidPreview.tsx',
            'components/FileExplorer/Viewers/Code/HarPreview.tsx',
            'components/FileExplorer/Viewers/Image/LayerTree.tsx',
            'components/FileExplorer/Viewers/Specialized/IcLayoutPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/PcapPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/PlaylistPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/SequencePreview.tsx',
            'components/FileExplorer/Viewers/Specialized/VcdPreview.tsx',
            'components/FileExplorer/Viewers/Specialized/VensimPreview.tsx',
            'components/Markdown/GrowiMarkdownPreview.tsx',
        ]);
    });
});

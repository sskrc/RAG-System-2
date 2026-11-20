import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { moduleSheets, ownerOf } from './styleSites';
import { pageCss, relOf, sourceRoots } from '../sourceRoots';

/**
 * Keyboard focus stays visible.
 *
 * Two halves that only work together:
 *
 *  1. One element-level `:focus-visible` rule in index.css. The ~28 rules that
 *     came before it all hang off a `ui-*` class, and 228 of the 412 buttons
 *     carry none of those — measured 2026-09-15. Their only indicator was
 *     Chrome's own `outline: auto 1px`, which sits at offset 0 against the
 *     element's own border and looks nothing like the designed states.
 *
 *  2. Nothing inlines `outline: none` without saying why. Inline beats any
 *     stylesheet rule, so a single one of those silently removes the ring for
 *     that control — which is exactly what 16 sites were doing before this
 *     test existed (frontend-style-plan-2026-09-15.md, 段 2-1).
 *
 * The exceptions that remain are real: containers that are focusable only to
 * receive key events, fields that exist only while they are already focused,
 * and `input[type=range]`, where a ring needs `::-webkit-slider-thumb` as well
 * (frontend-structure-leftovers-2026-10-13.md). Each says so on the line above, the way
 * `iframeSandbox.test.ts` handles `no-sandbox:`.
 *
 * Elements are read with the TypeScript parser rather than a regex, for the
 * reason styleConventions.test.ts gives: `<` in ordinary code is not a tag.
 */


const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return entry.name.endsWith('.tsx') ? [path] : [];
    });

type Suppression = { file: string; line: number; justified: boolean };

const collect = (): Suppression[] => {
    const found: Suppression[] = [];
    for (const path of sourceRoots.flatMap(walk)) {
        const text = readFileSync(path, 'utf8');
        if (!text.includes('outline')) continue;
        const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        const lines = text.split('\n');
        const visit = (node: ts.Node) => {
            if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'outline') {
                const value = node.initializer;
                if (ts.isStringLiteralLike(value) && /^(none|0)$/.test(value.text.trim())) {
                    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                    found.push({
                        file: relOf(path),
                        line: line + 1,
                        justified: line > 0 && /no-outline:/.test(lines[line - 1]),
                    });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    // A CSS Module is the component's own style, so the same reason is due
    // there, as a comment right above the declaration (`/* no-outline: … */`).
    for (const sheet of moduleSheets()) {
        for (const rule of sheet.rules) {
            for (const decl of rule.decls) {
                if (decl.prop !== 'outline' || !/^(none|0)$/.test(decl.value)) continue;
                found.push({ file: ownerOf(sheet.rel), line: decl.line, justified: /no-outline:/.test(decl.comment) });
            }
        }
    }
    return found;
};

const suppressions = collect();
const css = pageCss();

describe('focus visibility', () => {
    it('keeps the element-level focus ring in the global sheet', () => {
        // Deleting this rule takes the ring away from every control that does
        // not carry a `ui-*` class — the majority — with nothing else failing.
        const rule = css.match(/button:focus-visible,[\s\S]*?\{([\s\S]*?)\}/);
        expect(rule, 'no element-level :focus-visible rule in the global sheet').not.toBeNull();
        expect(rule?.[1]).toMatch(/outline:\s*2px solid var\(--accent-primary\)/);
        expect(rule?.[1]).toMatch(/outline-offset/);
        // The selector list has to reach the controls people actually tab to.
        const selectors = css.slice(css.indexOf('button:focus-visible'), css.indexOf('button:focus-visible') + 400);
        for (const selector of ['a[href]', 'input', 'textarea', 'select', "[role='button']", '[tabindex]']) {
            expect(selectors, `${selector} is outside the focus rule`).toContain(selector);
        }
    });

    it('finds the inline suppressions (parser health)', () => {
        // A checker that silently matches nothing reports a clean result.
        expect(suppressions.length).toBeGreaterThan(5);
    });

    it('justifies every inline `outline: none` on the line above', () => {
        const unjustified = suppressions
            .filter((s) => !s.justified)
            .map((s) => `${s.file}:${s.line}`);
        expect(unjustified).toEqual([]);
    });

    it('keeps the list of justified exceptions deliberate', () => {
        // Adding a file here is a decision. Everything on this list is either a
        // container focusable only for key handling, or a field that is focused
        // the whole time it exists.
        //
        // The chat's two: the message list (a focus target for its key handling, tabIndex -1) and the composer's field
        // (its shell draws the ring, :focus-within).
        //
        // Range inputs used to be the third category. They are not any more:
        // index.css rings the THUMB through the vendor pseudo-elements, so the
        // three sliders that suppressed focus outright (MMD's seek bar, the
        // MIDI player's, the vertical reset slider) no longer have to.
        const files = [...new Set(suppressions.map((s) => s.file))].sort();
        expect(files).toEqual([
            'chat/ChatComposer.tsx',
            'chat/ChatThreadView.tsx',
            'components/FileExplorer/Components/FileList.tsx',
            'components/FileExplorer/FileExplorer.tsx',
            'components/FileExplorer/Viewers/Audio/AudioAnalysisPlayer.tsx',
            'components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx',
            'components/FileExplorer/Viewers/Code/EditorLanguagePicker.tsx',
            'components/FileExplorer/Viewers/Specialized/V86Preview.tsx',
            'components/FileExplorer/Viewers/Video/VideoPlayer.tsx',
            'components/Photos/PersonFolderDialog.tsx',
            'pages/SharedView.tsx',
        ]);
    });
});

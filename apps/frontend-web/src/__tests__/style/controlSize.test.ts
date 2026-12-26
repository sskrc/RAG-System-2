import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { pageCss } from '../sourceRoots';
import { type CssDecl, localClasses, parseCss, sourceFiles, splitTop, styleSites } from './styleSites';

/**
 * The height of anything a person presses or types into comes from one scale.
 *
 * Spacing, type and corners had theirs (dimensionScale.test.ts); the size of a
 * control did not, and it had drifted the same way: 24 / 26 / 27 / 28 / 30 /
 * 32 / 34 / 35 / 36 / 38 / 40 / 42 / 43 / 44px were all in use, and controls
 * standing side by side in one row disagreed by one or two pixels -- a 32px
 * name field between two 30px buttons, a 42px dropdown next to a 43px one
 * (control-size-scale-2026-12-27.md).
 *
 * WHAT COUNTS AS A CONTROL is decided here, not by eye: a rule whose subject is
 * a class carried by a `<button>`, `<a>`, `<input>`, `<select>` or `<textarea>`,
 * or a rule that sets `cursor: pointer`. An avatar, a status icon, a spinner, a
 * board-game tile and a toolbar are not controls, and their sizes are their own.
 *
 * Between 20 and 64px: smaller is a mark inside a control (a checkbox, a dot),
 * larger is a surface (a tile, a card, a text area).
 *
 * A size that belongs to something else -- a key on a drawn keyboard, a height
 * a virtualiser measures -- carries `off-scale: <why>` in the comment above it.
 */
export const CONTROL_SIZES = [24, 28, 32, 36, 40, 44, 56];

const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);
const SMALLEST = 20;
const LARGEST = 64;

/** Global class names, and `file#class` for the module ones, that a control element carries. */
const controlClasses = new Set<string>();
for (const site of styleSites()) {
    if (!CONTROL_TAGS.has(site.tag)) continue;
    for (const ref of site.modules) controlClasses.add(`${ref.sheet.rel}#${ref.name}`);
}
for (const file of sourceFiles) {
    if (!file.path.endsWith('.tsx')) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && CONTROL_TAGS.has(node.tagName.getText(source))) {
            for (const attr of node.attributes.properties) {
                if (!ts.isJsxAttribute(attr) || attr.name.getText(source) !== 'className' || !attr.initializer) continue;
                for (const [, text] of attr.initializer.getText(source).matchAll(/['"`]([^'"`]*)['"`]/g)) {
                    for (const name of text.split(/\s+/)) if (/^[a-z][\w-]*$/i.test(name)) controlClasses.add(name);
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

const subjectOf = (selector: string): string =>
    splitTop(selector.replace(/\s*[>+~]\s*/g, ' '), ' ').filter(Boolean).slice(-1)[0] ?? '';

const TOKEN = /^var\(--(chat-x-)?control-\d\)$/;
const isControlHeight = (decl: CssDecl): boolean =>
    /^(min-)?height$/.test(decl.prop) && (TOKEN.test(decl.value) || (/^\d+px$/.test(decl.value) && parseInt(decl.value, 10) >= SMALLEST));

const offenders: string[] = [];
let tokens = 0;
for (const file of sourceFiles) {
    if (!file.path.endsWith('.css')) continue;
    const isModule = file.path.endsWith('.module.css');
    for (const rule of parseCss(file.text)) {
        const isControl =
            rule.decls.some((d) => d.prop === 'cursor' && d.value === 'pointer') ||
            rule.selectors.some((selector) => {
                const subject = subjectOf(selector);
                if (subject.includes('::')) return false;
                return localClasses(subject).some((name) => controlClasses.has(isModule ? `${file.rel}#${name}` : name));
            });
        if (!isControl) continue;
        for (const decl of rule.decls) {
            if (!/^(min-)?(height|width)$/.test(decl.prop)) continue;
            if (TOKEN.test(decl.value)) tokens += 1;
            const px = /^(\d+(?:\.\d+)?)px$/.exec(decl.value);
            if (!px || /off-scale:/.test(decl.comment)) continue;
            const size = Number(px[1]);
            if (size < SMALLEST || size > LARGEST) continue;
            // A width is a control's size only beside a height of that kind: on its own it is a column or a track.
            if (decl.prop.endsWith('width') && !rule.decls.some(isControlHeight)) continue;
            offenders.push(`${file.rel}:${decl.line} ${rule.selectors[0]} ${decl.prop}: ${decl.value}`);
        }
    }
}

describe('control sizes', () => {
    it('sees the controls it claims to check (parser health)', () => {
        expect(controlClasses.size).toBeGreaterThan(400);
        expect(controlClasses.has('ui-icon-button')).toBe(true);
        expect(tokens).toBeGreaterThan(60);
    });

    it('writes the size of every control as a step', () => {
        expect(offenders.sort()).toEqual([]);
    });

    it('declares a token for every step, on the 4px grid, and nothing else', () => {
        const declared = [...pageCss().matchAll(/^\s*--control-(\d+):\s*(\d+)px;/gm)];
        expect(declared.map((m) => Number(m[2]))).toEqual(CONTROL_SIZES);
        expect(declared.map((m) => Number(m[1]))).toEqual(CONTROL_SIZES.map((_, index) => index + 1));
        expect(CONTROL_SIZES.filter((size) => size % 4 !== 0)).toEqual([]);
    });

    it('gives the chat the same steps under its own names', () => {
        const scope = sourceFiles.find((file) => file.rel.endsWith('chatScope.module.css'))!;
        const declared = [...scope.text.matchAll(/^\s*--chat-x-control-(\d+):\s*(\d+)px;/gm)];
        expect(declared.length).toBeGreaterThan(0);
        for (const [, step, px] of declared) expect(Number(px), `--chat-x-control-${step}`).toBe(CONTROL_SIZES[Number(step) - 1]);
    });
});

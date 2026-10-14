import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { kebab, literalOf, localClasses, moduleImports, moduleSheets, sourceFiles, splitTop, srcDir, styleSites } from './styleSites';

/**
 * A component's own look lives in the CSS Module next to it, and `style={{}}`
 * keeps only what is computed on each render (inline-style-to-css-modules-2026-10-13.md).
 *
 *   1. `Foo.tsx` reads `./Foo.module.css` as `styles`, and nothing else does.
 *   2. Every `styles.x` names a class the sheet defines, and every class the
 *      sheet defines is named. A typo renders as nothing and `tsc` cannot see
 *      it: Vite types a module as `{ [key: string]: string }`.
 *   3. A module rule styles only its own elements: each selector ends on one
 *      of the sheet's classes. It never needs `!important` -- outside the
 *      `global` layer it already beats the shared sheet.
 *   4. No literal is left in `style={{}}` that could live in the module. The
 *      test decides "could" by the same rules as the migration tool, so a
 *      literal that must stay inline (it overlaps a computed value on the same
 *      element, or framer-motion animates it) passes on its own. Files not yet
 *      migrated are listed in inlineStyleBaseline.json with how many such
 *      literals they hold; the number may only go down, and a file at zero
 *      leaves the list.
 */

const BASELINE: Record<string, number> = JSON.parse(readFileSync(join(srcDir, 'theme/__tests__/inlineStyleBaseline.json'), 'utf8'));

const tsxFiles = sourceFiles.filter((f) => f.path.endsWith('.tsx'));
const parsed = tsxFiles.map((f) => ({ ...f, source: ts.createSourceFile(f.path, f.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }));

describe('CSS Modules', () => {
    it('pairs each sheet with the component of the same name, read as `styles`', () => {
        const wrong: string[] = [];
        const importers = new Map<string, string[]>();
        for (const file of parsed) {
            for (const statement of file.source.statements) {
                if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
                const spec = statement.moduleSpecifier.text;
                if (!spec.endsWith('.module.css')) continue;
                const expected = `./${basename(file.path, '.tsx')}.module.css`;
                if (spec !== expected) wrong.push(`${file.rel} imports ${spec} (expected ${expected})`);
                if (statement.importClause?.name?.text !== 'styles' || statement.importClause.namedBindings) {
                    wrong.push(`${file.rel} imports ${spec} as something other than \`styles\``);
                }
                const target = join(dirname(file.path), spec).slice(srcDir.length);
                importers.set(target, [...(importers.get(target) ?? []), file.rel]);
            }
        }
        for (const sheet of moduleSheets()) {
            if (!importers.has(sheet.rel)) wrong.push(`${sheet.rel} is imported by nothing`);
        }
        expect(wrong).toEqual([]);
    });

    it('names only classes the sheet defines, and every class it defines', () => {
        const missing: string[] = [];
        const used = new Map<string, Set<string>>();
        for (const file of parsed) {
            const idents = moduleImports(file.source, file.path);
            if (!idents.size) continue;
            const visit = (node: ts.Node): void => {
                if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && idents.has(node.expression.text)) {
                    const sheet = idents.get(node.expression.text)!;
                    const name = node.name.text;
                    if (!sheet.classes.has(name)) {
                        const line = file.source.getLineAndCharacterOfPosition(node.getStart(file.source)).line + 1;
                        missing.push(`${file.rel}:${line} styles.${name} is not in ${sheet.rel}`);
                    }
                    used.set(sheet.rel, (used.get(sheet.rel) ?? new Set()).add(name));
                } else if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && idents.has(node.expression.text)) {
                    const line = file.source.getLineAndCharacterOfPosition(node.getStart(file.source)).line + 1;
                    missing.push(`${file.rel}:${line} reads a module class by a computed name; write styles.name`);
                } else if (ts.isIdentifier(node) && idents.has(node.text) && !ts.isPropertyAccessExpression(node.parent) && !ts.isElementAccessExpression(node.parent) && !ts.isImportClause(node.parent)) {
                    const line = file.source.getLineAndCharacterOfPosition(node.getStart(file.source)).line + 1;
                    missing.push(`${file.rel}:${line} passes the whole module object around; name the class`);
                }
                ts.forEachChild(node, visit);
            };
            visit(file.source);
        }
        const unused = moduleSheets().flatMap((sheet) =>
            [...sheet.classes].filter((c) => !used.get(sheet.rel)?.has(c)).map((c) => `${sheet.rel} .${c} is never used`),
        );
        expect([...missing, ...unused]).toEqual([]);
    });

    it('spells classes in camelCase, the way the component reads them', () => {
        const bad = moduleSheets().flatMap((sheet) => [...sheet.classes].filter((c) => !/^[a-z][a-zA-Z0-9]*$/.test(c)).map((c) => `${sheet.rel} .${c}`));
        expect(bad).toEqual([]);
    });

    it('styles only its own elements, without !important', () => {
        const bad: string[] = [];
        for (const sheet of moduleSheets()) {
            for (const rule of sheet.rules) {
                if (rule.at.some((a) => /^@keyframes\b/.test(a))) continue;
                for (const selector of rule.selectors) {
                    const subject = splitTop(selector.replace(/\s*[>+~]\s*/g, ' '), ' ').filter(Boolean).slice(-1)[0] ?? '';
                    if (!localClasses(subject).length) bad.push(`${sheet.rel}:${rule.line} \`${selector}\` does not end on one of this sheet's classes`);
                    if (/#[A-Za-z_]/.test(selector.replace(/:global\([^()]*\)/g, ''))) bad.push(`${sheet.rel}:${rule.line} \`${selector}\` uses an id`);
                }
                for (const decl of rule.decls) if (decl.important) bad.push(`${sheet.rel}:${decl.line} ${decl.prop} is !important`);
            }
        }
        expect(bad).toEqual([]);
    });

    it('leaves hover to the shared vocabulary', () => {
        // index.css tints every <button> that does not restyle itself on hover,
        // and tells the two apart by a `:where()` list of class names
        // (hoverFeedback.test.ts). A module class is renamed at build time, so
        // it can never be on that list: a `:hover` here would stack on the tint.
        const hovers = moduleSheets().flatMap((sheet) =>
            sheet.rules.filter((rule) => rule.selectors.some((sel) => /:hover\b/.test(sel))).map((rule) => `${sheet.rel}:${rule.line}`),
        );
        expect(hovers).toEqual([]);
    });

    it('names a shared @keyframes as global(), or CSS Modules renames it', () => {
        // `animation: pulse 1s` in a module compiles to `_pulse_<hash>`, which no
        // @keyframes defines: the animation silently stops. The shared sheet's
        // keyframes have to be written `global(pulse)`.
        const shared = new Set(
            sourceFiles
                .filter((f) => f.path.endsWith('.css') && !f.path.endsWith('.module.css'))
                .flatMap((f) => [...f.text.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1])),
        );
        expect(shared.size).toBeGreaterThan(3);
        const bare = moduleSheets().flatMap((sheet) => {
            const local = new Set([...sheet.text.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
            return sheet.rules.flatMap((rule) =>
                rule.decls
                    .filter((d) => /^(-webkit-)?animation(-name)?$/.test(d.prop))
                    .flatMap((d) =>
                        d.value
                            .replace(/global\([^()]*\)/g, '')
                            .split(/[\s,]+/)
                            .filter((word) => shared.has(word) && !local.has(word))
                            .map((word) => `${sheet.rel}:${d.line} ${word}`),
                    ),
            );
        });
        expect(bare).toEqual([]);
    });

    it('writes a media query the way the shared sheet does', () => {
        // The widths live in breakpoints.ts and, as literals, in index.css; a
        // module that spelled its own would be a third copy nobody checks.
        const known = new Set(
            sourceFiles
                .filter((f) => f.path.endsWith('.css') && !f.path.endsWith('.module.css'))
                .flatMap((f) => [...f.text.matchAll(/@media\s*([^{]+)\{/g)].map((m) => m[1].trim())),
        );
        expect(known.size).toBeGreaterThan(3);
        const unknown = moduleSheets().flatMap((sheet) =>
            sheet.rules.flatMap((rule) => rule.at.filter((a) => a.startsWith('@media') && !known.has(a.replace(/^@media\s*/, '').trim())).map((a) => `${sheet.rel}:${rule.line} ${a}`)),
        );
        expect([...new Set(unknown)]).toEqual([]);
    });
});

/* -------------------------------------------------------------------------
   Literals left in style={{}}.

   The same rules as the migration tool (scratchpad mig/lib.cjs): a property
   can move when its value is a literal, nothing on the same element that
   stays inline can change it (shorthand and longhand count as one family),
   and framer-motion does not own it.
   ------------------------------------------------------------------------- */

const FAMILY: Record<string, string[]> = {
    inset: ['top', 'right', 'bottom', 'left', 'inset-block', 'inset-inline'],
    gap: ['row-gap', 'column-gap', 'grid-gap', 'grid-row-gap', 'grid-column-gap'],
    'grid-gap': ['row-gap', 'column-gap', 'gap'],
    font: ['line-height', 'font-size', 'font-family', 'font-weight', 'font-style', 'font-variant', 'font-stretch'],
    'place-items': ['align-items', 'justify-items'],
    'place-content': ['align-content', 'justify-content'],
    'place-self': ['align-self', 'justify-self'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius'],
    'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
    'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
    'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
    grid: ['grid-template', 'grid-template-rows', 'grid-template-columns', 'grid-template-areas', 'grid-auto-rows', 'grid-auto-columns', 'grid-auto-flow'],
    'grid-area': ['grid-row', 'grid-column', 'grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'],
    'grid-row': ['grid-row-start', 'grid-row-end'],
    'grid-column': ['grid-column-start', 'grid-column-end'],
    overflow: ['overflow-x', 'overflow-y', 'overflow-block', 'overflow-inline'],
    'text-decoration': ['text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness'],
    'flex-flow': ['flex-direction', 'flex-wrap'],
    background: ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-clip', 'background-origin', 'background-attachment'],
    mask: ['mask-image', 'mask-size', 'mask-position', 'mask-repeat'],
};
const stripVendor = (p: string) => p.replace(/^-(webkit|moz|ms|o)-/, '');
/** Pairs that share a name prefix where neither one sets the other. */
const disjoint = (a: string, b: string): boolean => {
    // Corner radii belong to no border shorthand: only radius properties reset radius properties.
    if (a.includes('radius') !== b.includes('radius')) return true;
    // `flex` is grow/shrink/basis; direction and wrap belong to `flex-flow`.
    const flow = ['flex-direction', 'flex-wrap', 'flex-flow'];
    const size = ['flex', 'flex-grow', 'flex-shrink', 'flex-basis'];
    if ((flow.includes(a) && size.includes(b)) || (flow.includes(b) && size.includes(a))) return true;
    // `overflow` is overflow-x/-y; overflow-wrap is a text property.
    if (a.startsWith('overflow') && b.startsWith('overflow') && (a === 'overflow-wrap') !== (b === 'overflow-wrap')) return true;
    // The outline shorthand does not set the offset.
    if (a.startsWith('outline') && b.startsWith('outline') && (a === 'outline-offset') !== (b === 'outline-offset')) return true;
    // The grid shorthand does not place items.
    const place = /^grid-(row|column|area)/;
    if ((a === 'grid' && place.test(b)) || (b === 'grid' && place.test(a))) return true;
    // transform and perspective are not shorthands: their -origin/-style/-box are separate properties.
    const lone = ['transform', 'perspective'];
    if ((lone.includes(a) && b.startsWith(`${a}-`)) || (lone.includes(b) && a.startsWith(`${b}-`))) return true;
    // The border shorthand does not set a table's collapse or spacing.
    const table = ['border-collapse', 'border-spacing'];
    return (a === 'border' && table.includes(b)) || (b === 'border' && table.includes(a));
};
const overlaps = (x: string, y: string): boolean => {
    const a = stripVendor(x);
    const b = stripVendor(y);
    if (a.startsWith('--') || b.startsWith('--')) return a === b;
    if (a === b || a === 'all' || b === 'all') return true;
    if (disjoint(a, b)) return false;
    if (a.startsWith(`${b}-`) || b.startsWith(`${a}-`)) return true;
    return (FAMILY[a] ?? []).includes(b) || (FAMILY[b] ?? []).includes(a);
};

const MOTION_OWNED = new Set(['transform', 'opacity', 'x', 'y', 'z', 'scale', 'scaleX', 'scaleY', 'rotate', 'rotateX', 'rotateY', 'rotateZ', 'skew', 'skewX', 'skewY',
    'translateX', 'translateY', 'translateZ', 'originX', 'originY', 'transformOrigin', 'transformPerspective', 'perspective', 'pathLength', 'pathOffset', 'pathSpacing']);
const MOTION_ATTRS = new Set(['initial', 'animate', 'exit', 'whileHover', 'whileTap', 'whileFocus', 'whileDrag', 'whileInView', 'variants', 'transition', 'layout', 'layoutId', 'drag', 'custom']);

/** Literals in each file that could move to the module. */
const movableByFile = new Map<string, string[]>();
for (const site of styleSites()) {
    if (!site.styleObject) continue;
    const tag = site.tag;
    const lucide = [...site.source.statements].some(
        (s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'lucide-react' &&
            s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) &&
            s.importClause.namedBindings.elements.some((el) => el.name.text === tag),
    );
    const motion = tag.startsWith('motion.');
    if (!/^[a-z][a-z0-9]*$/.test(tag) && !motion && !lucide) continue;
    if (site.node.attributes.properties.some(ts.isJsxSpreadAttribute)) continue;
    const motionKeys = new Set<string>();
    if (motion) {
        for (const attr of site.node.attributes.properties) {
            if (!ts.isJsxAttribute(attr) || !MOTION_ATTRS.has(attr.name.getText(site.source))) continue;
            for (const m of (attr.initializer?.getText(site.source) ?? '').matchAll(/[A-Za-z_$][\w$]*/g)) motionKeys.add(m[0]);
        }
    }
    const props = site.styleObject.properties;
    if (props.some(ts.isSpreadAssignment)) continue;
    const entries = props.map((prop) => {
        // `{ fontFamily }` stays inline as fontFamily; a computed key could be anything.
        if (ts.isShorthandPropertyAssignment(prop)) return { prop: kebab(prop.name.text), movable: false, key: prop.name.text };
        if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return { prop: null, movable: false, key: '' };
        const key = prop.name.text;
        const value = literalOf(key, prop.initializer);
        const movable = value !== null && value !== '' && !/url\(|[;{}]|\/\*/.test(value) && !(motion && (MOTION_OWNED.has(key) || motionKeys.has(key)));
        return { prop: kebab(key), movable, key };
    });
    let changed = true;
    while (changed) {
        changed = false;
        for (const e of entries) {
            if (!e.movable || !e.prop) continue;
            if (entries.some((k) => !k.movable && (k.prop === null || overlaps(k.prop, e.prop!)))) {
                e.movable = false;
                changed = true;
            }
        }
    }
    const moving = entries.filter((e) => e.movable).map((e) => `${site.rel}:${site.line} ${e.key}`);
    if (moving.length) movableByFile.set(site.rel, [...(movableByFile.get(site.rel) ?? []), ...moving]);
}

describe('literals in style={{}}', () => {
    it('finds them where they are (parser health)', () => {
        // The baseline is the measured state on the day it was written, so a
        // scanner that matches nothing would report every entry stale.
        if (Object.keys(BASELINE).length) expect(movableByFile.size).toBeGreaterThan(0);
    });

    it('leaves none outside the files not yet migrated', () => {
        const outside = [...movableByFile.entries()].filter(([rel]) => !(rel in BASELINE)).flatMap(([, list]) => list);
        expect(outside).toEqual([]);
    });

    it('lets a not-yet-migrated file shrink, never grow', () => {
        const grown = Object.entries(BASELINE)
            .filter(([rel, count]) => (movableByFile.get(rel)?.length ?? 0) > count)
            .map(([rel, count]) => `${rel}: ${movableByFile.get(rel)?.length} > ${count}`);
        expect(grown).toEqual([]);
    });

    it('drops a file from the list once it has none', () => {
        const stale = Object.keys(BASELINE).filter((rel) => !movableByFile.has(rel));
        expect(stale).toEqual([]);
    });
});


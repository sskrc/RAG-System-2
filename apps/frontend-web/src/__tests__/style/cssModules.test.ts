import { basename, dirname, join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { kebab, literalOf, localClasses, moduleImports, moduleSheets, sourceFiles, splitTop, unwrap } from './styleSites';
import { relOf } from '../sourceRoots';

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
 *   4. Each class has one plain rule (`.x { … }`). Two would merge silently:
 *      a new class named like an old one once spread a pane to 3,000px.
 *   5. Nothing is left in `style` that could live in the module: a literal, a
 *      choice between literals (`cond ? 'a' : 'b'`, nested or not), a
 *      same-file constant of literals (`style={box}`, `{ ...box }`), or
 *      `style={cond ? { literals } : undefined}`. What stays inline does so
 *      for a reason the test can see: it overlaps a computed value on the same
 *      element (shorthand and longhand count as one family), or framer-motion
 *      animates it.
 */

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
                const target = relOf(join(dirname(file.path), spec));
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

    it('gives each class one plain rule', () => {
        const twice = moduleSheets().flatMap((sheet) => {
            const seen = new Map<string, number>();
            for (const rule of sheet.rules) {
                if (rule.at.length) continue;
                for (const selector of rule.selectors) {
                    const plain = /^\.([A-Za-z_][\w-]*)$/.exec(selector.trim());
                    if (plain) seen.set(plain[1], (seen.get(plain[1]) ?? 0) + 1);
                }
            }
            return [...seen].filter(([, n]) => n > 1).map(([name, n]) => `${sheet.rel} .${name} (${n} rules)`);
        });
        expect(twice).toEqual([]);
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
        expect(shared.size).toBeGreaterThan(2);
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
   What is left in style.

   The same rules as the migration tools (mig/lib.cjs, mig/tern.cjs): a
   property could live in the module when its value is a literal or a choice
   between literals, nothing on the same element that stays inline (or moves
   into a class under another condition) can change it, and framer-motion
   does not own it.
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
    if (a.includes('radius') !== b.includes('radius')) return true;
    const flow = ['flex-direction', 'flex-wrap', 'flex-flow'];
    const size = ['flex', 'flex-grow', 'flex-shrink', 'flex-basis'];
    if ((flow.includes(a) && size.includes(b)) || (flow.includes(b) && size.includes(a))) return true;
    if (a.startsWith('overflow') && b.startsWith('overflow') && (a === 'overflow-wrap') !== (b === 'overflow-wrap')) return true;
    if (a.startsWith('outline') && b.startsWith('outline') && (a === 'outline-offset') !== (b === 'outline-offset')) return true;
    const place = /^grid-(row|column|area)/;
    if ((a === 'grid' && place.test(b)) || (b === 'grid' && place.test(a))) return true;
    const lone = ['transform', 'perspective'];
    if ((lone.includes(a) && b.startsWith(`${a}-`)) || (lone.includes(b) && a.startsWith(`${b}-`))) return true;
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

/** Components that hand className and style, untouched, to one DOM element and style nothing there themselves. */
const PASS_THROUGH = new Set(['SmartThumbnailImage', 'DeferredThumbnailImage']);

const isUndefined = (e: ts.Expression) => e.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isIdentifier(e) && e.text === 'undefined');
const safe = (value: string) => value !== '' && !/url\(|[;{}]|\/\*/.test(value);

/** The values `cond ? 'a' : 'b'` can take (nested, or one side undefined), or null if a branch is computed. */
const choiceValues = (key: string, value: ts.Expression): string[] | null => {
    const e = unwrap(value);
    if (!ts.isConditionalExpression(e)) return null;
    const out: string[] = [];
    for (const branch of [e.whenTrue, e.whenFalse].map(unwrap)) {
        if (isUndefined(branch)) continue;
        const literal = literalOf(key, branch);
        if (literal !== null) { out.push(literal); continue; }
        const nested = choiceValues(key, branch);
        if (!nested) return null;
        out.push(...nested);
    }
    return out.length ? out : null;
};

/** Same-file `const X = { … }` objects whose every value is a literal. */
const literalObjectNames = (source: ts.SourceFile): Set<string> => {
    const names = new Set<string>();
    const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && n.parent && ts.isVariableDeclarationList(n.parent)
            && (n.parent.flags & ts.NodeFlags.Const)) {
            const init = unwrap(n.initializer);
            if (ts.isObjectLiteralExpression(init) && init.properties.length && init.properties.every((p) =>
                ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && literalOf(p.name.text, p.initializer) !== null)) {
                names.add(n.name.text);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return names;
};
const allLiteral = (obj: ts.ObjectLiteralExpression) => obj.properties.length > 0 && obj.properties.every((p) =>
    ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && literalOf(p.name.text, p.initializer) !== null);

/** What one file could still move to its module, as `rel:line what`. */
const movableIn = (source: ts.SourceFile, rel: string): string[] => {
    const found: string[] = [];
    const consts = literalObjectNames(source);
    const lucide = new Set<string>();
    for (const s of source.statements) {
        if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'lucide-react'
            && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)) {
            for (const el of s.importClause.namedBindings.elements) lucide.add(el.name.text);
        }
    }
    const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) check(node);
        ts.forEachChild(node, visit);
    };
    const check = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement): void => {
        const tag = node.tagName.getText(source);
        const motion = tag.startsWith('motion.');
        if (!/^[a-z][a-z0-9]*$/.test(tag) && !motion && !lucide.has(tag) && !PASS_THROUGH.has(tag)) return;
        // A spread may carry its own className or style: nothing here can say what wins.
        if (node.attributes.properties.some(ts.isJsxSpreadAttribute)) return;
        const attr = node.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(source) === 'style');
        const init = attr && ts.isJsxAttribute(attr) ? attr.initializer : undefined;
        if (!init || !ts.isJsxExpression(init) || !init.expression) return;
        const where = `${rel}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
        const expr = unwrap(init.expression);
        if (ts.isIdentifier(expr)) {
            if (consts.has(expr.text)) found.push(`${where} style={${expr.text}}`);
            return;
        }
        if (ts.isConditionalExpression(expr)) {
            const branches = [expr.whenTrue, expr.whenFalse].map(unwrap);
            if (branches.some(ts.isObjectLiteralExpression) && branches.every((b) => isUndefined(b) || (ts.isObjectLiteralExpression(b) && allLiteral(b)))) {
                found.push(`${where} style={cond ? {…} : …}`);
            }
            return;
        }
        if (!ts.isObjectLiteralExpression(expr)) return;
        for (const p of expr.properties) {
            if (!ts.isSpreadAssignment(p)) continue;
            const id = unwrap(p.expression);
            if (ts.isIdentifier(id) && consts.has(id.text)) found.push(`${where} ...${id.text}`);
        }
        if (expr.properties.some(ts.isSpreadAssignment)) return;
        const motionKeys = new Set<string>();
        let motionOpaque = false;
        if (motion) {
            for (const a of node.attributes.properties) {
                if (!ts.isJsxAttribute(a) || !MOTION_ATTRS.has(a.name.getText(source))) continue;
                for (const m of (a.initializer?.getText(source) ?? '').matchAll(/[A-Za-z_$][\w$]*/g)) motionKeys.add(m[0]);
                if (a.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression && !ts.isObjectLiteralExpression(unwrap(a.initializer.expression))) motionOpaque = true;
            }
        }
        const owned = (key: string) => motion && (MOTION_OWNED.has(key) || motionKeys.has(key) || (motionOpaque && MOTION_OWNED.has(key)));
        const entries = expr.properties.map((p) => {
            if (ts.isShorthandPropertyAssignment(p)) return { prop: kebab(p.name.text) as string | null, key: p.name.text, movable: false, group: '' };
            if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return { prop: null, key: '', movable: false, group: '' };
            const key = p.name.text;
            const literal = literalOf(key, p.initializer);
            const choice = literal === null ? choiceValues(key, p.initializer) : null;
            const cond = choice ? (unwrap(p.initializer) as ts.ConditionalExpression).condition.getText(source).replace(/\s+/g, ' ') : '';
            const candidate = literal !== null ? safe(literal) : !!choice && choice.every(safe);
            return { prop: kebab(key) as string | null, key, movable: candidate && !owned(key), group: literal !== null ? '' : `?${cond}` };
        });
        // Something that stays inline, or moves into another class, and shares a family keeps it inline.
        let changed = true;
        while (changed) {
            changed = false;
            for (const e of entries) {
                if (!e.movable || !e.prop) continue;
                const blocker = entries.find((k) => k !== e && (k.prop === null || overlaps(k.prop, e.prop!)) && (!k.movable || k.group !== e.group));
                if (blocker) { e.movable = false; changed = true; }
            }
        }
        for (const e of entries) if (e.movable) found.push(`${where} ${e.key}${e.group ? ' (state)' : ''}`);
    };
    visit(source);
    return found;
};

const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

describe('what is left in style', () => {
    it('catches each kind on a sample (parser health)', () => {
        // A detector that matches nothing reports a clean app.
        const sample = [
            "import { X } from 'lucide-react';",
            "const box = { padding: 'var(--space-4)', gap: 8 };",
            'const A = () => (<>',
            "  <div style={{ color: 'red', width: n }} />",
            "  <div style={{ cursor: busy ? 'wait' : ok ? 'pointer' : 'default' }} />",
            '  <div style={box} />',
            "  <div style={{ ...box, width: n }} />",
            "  <div style={on ? { opacity: 0.5 } : undefined} />",
            "  <motion.div animate={{ opacity: 1 }} style={{ opacity: 0.5, margin: 0 }} />",
            "  <div style={{ border: x, borderColor: 'red' }} />",
            "  <div style={{ border: on ? '1px solid red' : 'none', borderColor: 'blue' }} />",
            "  <div style={{ border: x, borderRadius: 4 }} />",
            '</>);',
        ].join('\n');
        expect(movableIn(parse('/sample.tsx', sample), 'sample.tsx')).toEqual([
            'sample.tsx:4 color',
            'sample.tsx:5 cursor (state)',
            'sample.tsx:6 style={box}',
            'sample.tsx:7 ...box',
            'sample.tsx:8 style={cond ? {…} : …}',
            'sample.tsx:9 margin',
            'sample.tsx:12 borderRadius',
        ]);
    });

    it('holds only computed values and what framer-motion animates', () => {
        const all = sourceFiles.filter((f) => f.path.endsWith('.tsx')).flatMap((f) => movableIn(parse(f.path, f.text), f.rel));
        expect(all).toEqual([]);
    });
});

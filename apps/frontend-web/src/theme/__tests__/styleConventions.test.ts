import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Conventions of the *component* layer, as opposed to the token layer.
 *
 * `tokens.test.ts` checks that a `var()` names a token somebody declares, and
 * `contrast.test.ts` that two declared tokens are legible together. Neither
 * can see the two ways a style silently does nothing:
 *
 *   1. An inline `style` sets the very property a class changes on `:hover`.
 *      Inline always wins over a class rule, so the class is inert. This is
 *      the failure the `onMouseEnter` cleanup existed to fix, and 20 sites
 *      still had it afterwards -- including two icon buttons next to a third
 *      that did react, in the same toolbar.
 *
 *   2. A `className` naming a class no stylesheet defines. It reads as
 *      styled, it survives review, and it renders as nothing. Two of them
 *      (`modal-backdrop`, `modal-content`) were on 18 and 12 files, and ten
 *      were Tailwind utility names in an app with no Tailwind.
 *
 * Both are invisible to `tsc` and to ESLint, and both came back after being
 * fixed by hand, so they are checked here instead of remembered.
 *
 * The JSX is read with the TypeScript parser rather than a regex. A regex
 * cannot tell `<` in `for (let i = 0; i<n; i++)` from the start of a tag, and
 * the first attempt silently reported *zero* shadowed elements because one
 * such match ran the scanner off the end of the file.
 */

const srcDir = fileURLToPath(new URL('../..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
    });

const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');

const files = walk(srcDir).map((path) => ({
    path: path.slice(srcDir.length),
    text: readFileSync(path, 'utf8'),
}));

/* -------------------------------------------------------------------------
   The stylesheet, from both places the app keeps CSS.

   Some viewers ship their own rules in a module-level template literal
   rendered as `<style>{CONST}</style>` -- the map's dark Leaflet chrome, the
   DICOM shell, the database viewer's scroll panes. A checker that reads only
   index.css calls those classes undefined.
   ------------------------------------------------------------------------- */

/** A template literal is CSS if it holds a declaration block. */
const isCss = (body: string): boolean => /[.#:\w][^{}]*\{[^{}]*[\w-]+\s*:/.test(body);

const styleSheets = files.flatMap((file) => {
    if (file.path.endsWith('.css')) return [stripComments(file.text)];
    return [...file.text.matchAll(/`([^`]*)`/g)]
        .filter((m) => isCss(m[1]))
        .map((m) => stripComments(m[1]));
});

/**
 * Rules as (selector list, declarations). Only the text before each `{` is
 * read as a selector, so a `.length` in a JS expression that happens to sit
 * inside a CSS-looking literal is not mistaken for a class.
 */
const rules = styleSheets.flatMap((css) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
        selectors: m[1].trim(),
        declarations: m[2],
    })),
);

const classesIn = (selector: string): string[] =>
    [...selector.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);

const definedClasses = new Set(rules.flatMap((rule) => classesIn(rule.selectors)));

/* -------------------------------------------------------------------------
   Interactive rules, by subject.

   The subject is the last compound selector: in `.growi-markdown a:hover` the
   thing being restyled is the `a`, so an inline background on the
   `.growi-markdown` element shadows nothing. In `.code-block:hover .code-copy`
   it is `.code-copy` -- hovering the ancestor restyles the child, and an
   inline background on the child does shadow it.
   ------------------------------------------------------------------------- */

const INTERACTIVE = /:(hover|focus-visible|focus|active)\b/;

/**
 * Splits on descendant / child / sibling combinators, keeping the last part.
 *
 * A `::pseudo-element` subject is dropped: `.vw-scroll::-webkit-scrollbar-thumb:hover`
 * restyles the scrollbar's THUMB, not the element, so an inline `background` on
 * the element shadows nothing. Keeping it attributed the thumb's hover to
 * `.vw-scroll` and made the class unusable on any scroller that paints its own
 * ground - which is most of them. Three viewers dropped the scrollbar skin to
 * get past it before the cause was found.
 */
const subjectOf = (selector: string): string => {
    const last = selector.split(/\s*[>+~]\s*|\s+/).filter(Boolean).slice(-1)[0] ?? '';
    return last.includes('::') ? '' : last;
};

/**
 * `.ui-selectable-row:not(.is-selected):hover` restyles the row, not the
 * selected state -- attributing the hover to `.is-selected` reports the same
 * element twice under a class that is not the one carrying the rule.
 */
const withoutNegations = (selector: string): string => selector.replace(/:not\([^()]*\)/g, '');

const declaredProps = (declarations: string): string[] =>
    declarations
        .split(';')
        .map((d) => d.trim())
        .filter((d) => d.includes(':') && !/!important\s*$/.test(d))
        .map((d) => d.slice(0, d.indexOf(':')).trim())
        // A custom property set on :hover is read through `var()` by the base
        // rule, so an inline value for it is the documented way to pass the
        // resting color in (`.ui-state-row`'s `--row-base`).
        .filter((prop) => /^[a-z][a-z-]*$/.test(prop));

/** class -> properties some interactive rule sets on it. */
const interactiveProps = new Map<string, Set<string>>();
for (const rule of rules) {
    for (const selector of rule.selectors.split(',')) {
        if (!INTERACTIVE.test(selector)) continue;
        const props = declaredProps(rule.declarations);
        if (!props.length) continue;
        for (const cls of classesIn(withoutNegations(subjectOf(selector.trim())))) {
            const at = interactiveProps.get(cls) ?? new Set<string>();
            props.forEach((p) => at.add(p));
            interactiveProps.set(cls, at);
        }
    }
}

/* -------------------------------------------------------------------------
   Classes whose look must not be written out inline again.

   The shared vocabulary only helps while the call sites use it. Both classes
   listed here had already been written, and were then re-inlined dozens of
   times anyway -- `.viewer-status` (now `.status-pane`) at 68 sites across 13
   different background values, `.ui-text-ellipsis` at 97 with the class itself
   used 4 times (docs/problem/frontend-style-plan-2026-09-15.md, 段 2-2).

   This is an OPT-IN list, not a sweep of index.css, because "these declarations
   match" is not the same question as "this is the same component". Measured on
   the same data, matching on property names alone reported 642 candidates for
   `.modal-backdrop--center`; matching values too still reported 170, every one
   of them an ordinary centred flex box rather than a modal backdrop. The
   difference is that `.modal-backdrop--center` is a component *name* over a
   utility *body* (display / align-items / justify-content), and no checker can
   tell those apart. So: when a cluster is consolidated into a class, add the
   class here. Nothing is guarded by default.

   A class is only usable here if its declarations are distinctive enough that
   an accidental match would itself be a bug, which is asserted below as "at
   least three declarations". A one-line modifier cannot qualify:
   `.status-pane--error` is `color: var(--danger)`, so guarding it would flag
   every element in the app that colours its own text red.
   ------------------------------------------------------------------------- */

const GUARDED_CLASSES = ['status-pane', 'ui-text-ellipsis'];

/** Below this a match says nothing; see the note above. */
const MIN_GUARDED_DECLARATIONS = 3;

const camel = (prop: string): string => prop.trim().replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** class -> declarations, for the guarded names only. */
const guardedClasses = new Map<string, Map<string, string>>();
for (const rule of rules) {
    const name = rule.selectors.trim().replace(/^\./, '');
    if (!GUARDED_CLASSES.includes(name)) continue;
    const decls = new Map<string, string>();
    for (const declaration of rule.declarations.split(';')) {
        const at = declaration.indexOf(':');
        if (at < 0) continue;
        const prop = camel(declaration.slice(0, at));
        if (!/^[a-zA-Z]+$/.test(prop)) continue;
        decls.set(prop, declaration.slice(at + 1).trim().replace(/\s+/g, ' ').toLowerCase());
    }
    if (decls.size) guardedClasses.set(name, decls);
}

/**
 * Inline declarations with a literal value, normalised the way the CSS side is.
 * A numeric length is what React turns into `px`; anything computed is left
 * out, so a conditional value never counts as reproducing a class.
 */
const LENGTH = /^(gap|padding|margin|width|height|top|left|right|bottom|inset|fontSize|borderRadius|min|max|rowGap|columnGap)/;
const literalDeclarations = (object: ts.ObjectLiteralExpression, source: ts.SourceFile): Map<string, string> => {
    const out = new Map<string, string>();
    for (const prop of object.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
        const key = prop.name.text;
        const value = prop.initializer;
        if (ts.isStringLiteralLike(value)) out.set(key, value.text.trim().replace(/\s+/g, ' ').toLowerCase());
        else if (ts.isNumericLiteral(value)) out.set(key, LENGTH.test(key) ? `${value.text}px` : value.text);
        void source;
    }
    return out;
};

/* -------------------------------------------------------------------------
   JSX elements carrying a class, and what they inline.
   ------------------------------------------------------------------------- */

const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * Whether an inline key overrides a CSS property. Either direction counts: an
 * inline `backgroundColor` defeats a hover on `background`, and an inline
 * `border` defeats a hover on `border-color`.
 */
const shadows = (cssProp: string, inlineKey: string): boolean => {
    const inline = kebab(inlineKey);
    return inline === cssProp || inline.startsWith(`${cssProp}-`) || cssProp.startsWith(`${inline}-`);
};

interface Element {
    path: string;
    line: number;
    classes: string[];
    /** Inline properties that are always set -- see `alwaysSet`. */
    styleKeys: string[];
}

/**
 * Whether an inline value is set unconditionally.
 *
 * `background: selected ? 'var(--accent-soft)' : undefined` does not shadow a
 * hover: React drops the property in the branch that matters, which is
 * precisely how `.ui-selectable-row:not(.is-selected):hover` is meant to be
 * driven. A value that is always a string does shadow.
 */
const alwaysSet = (value: ts.Expression): boolean => {
    if (value.kind === ts.SyntaxKind.UndefinedKeyword) return false;
    if (ts.isIdentifier(value) && value.text === 'undefined') return false;
    if (ts.isConditionalExpression(value)) {
        return alwaysSet(value.whenTrue) && alwaysSet(value.whenFalse);
    }
    // `a ?? b` / `a || b` are as set as their fallback.
    if (ts.isBinaryExpression(value)) {
        const kind = value.operatorToken.kind;
        if (
            kind === ts.SyntaxKind.QuestionQuestionToken ||
            kind === ts.SyntaxKind.BarBarToken ||
            kind === ts.SyntaxKind.AmpersandAmpersandToken
        ) {
            return alwaysSet(value.right);
        }
    }
    return true;
};

/**
 * String literals in a className expression, minus the ones being compared
 * against: `className={t.type === 'tool_start' ? a : b}` names a message
 * kind, not a class.
 */
const classLiterals = (node: ts.Node): string[] => {
    const out: string[] = [];
    const visit = (n: ts.Node) => {
        if (
            ts.isBinaryExpression(n) &&
            [
                ts.SyntaxKind.EqualsEqualsEqualsToken,
                ts.SyntaxKind.ExclamationEqualsEqualsToken,
                ts.SyntaxKind.EqualsEqualsToken,
                ts.SyntaxKind.ExclamationEqualsToken,
            ].includes(n.operatorToken.kind)
        ) {
            // Only the operands can be the compared value; anything nested
            // deeper (a ternary inside one) is still a class position.
            if (!ts.isStringLiteralLike(n.left)) visit(n.left);
            if (!ts.isStringLiteralLike(n.right)) visit(n.right);
            return;
        }
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
        else if (ts.isTemplateExpression(n)) {
            out.push(n.head.text, ...n.templateSpans.map((span) => span.literal.text));
            n.templateSpans.forEach((span) => visit(span.expression));
        } else ts.forEachChild(n, visit);
    };
    visit(node);
    return out;
};

const elements: Element[] = [];
/** Every inline `style={{...}}`, with or without a className. */
let inlineStyleCount = 0;
/** ...and the subset that also carries a className, i.e. what `elements` sees. */
let elementsWithBoth = 0;
/** Inline objects whose literal declarations reproduce a guarded class. */
const reinlined: string[] = [];
for (const file of files) {
    if (!file.path.endsWith('.tsx')) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningLikeElement(node)) {
            const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
            const byName = (name: string) =>
                attrs.find((attr) => ts.isIdentifier(attr.name) && attr.name.text === name);
            const classAttr = byName('className');
            const anyStyle = byName('style')?.initializer;
            const anyObject =
                anyStyle && ts.isJsxExpression(anyStyle) && anyStyle.expression && ts.isObjectLiteralExpression(anyStyle.expression)
                    ? anyStyle.expression
                    : undefined;
            if (anyObject) {
                inlineStyleCount += 1;
                if (classAttr) elementsWithBoth += 1;
                const inline = literalDeclarations(anyObject, source);
                const own = classAttr ? classAttr.getText(source) : '';
                for (const [name, decls] of guardedClasses) {
                    if (own.includes(name)) continue;
                    if ([...decls].every(([prop, value]) => inline.get(prop) === value)) {
                        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
                        reinlined.push(`${file.path}:${line} reproduces .${name}`);
                    }
                }
            }
            if (classAttr?.initializer) {
                const classes = classLiterals(classAttr.initializer)
                    .flatMap((literal) => literal.split(/\s+/))
                    .filter((cls) => cls && /^-?[A-Za-z_][\w:./[\]-]*$/.test(cls));
                const styleAttr = byName('style')?.initializer;
                const objectLiteral =
                    styleAttr && ts.isJsxExpression(styleAttr) && styleAttr.expression
                        ? styleAttr.expression
                        : undefined;
                const styleKeys =
                    objectLiteral && ts.isObjectLiteralExpression(objectLiteral)
                        ? objectLiteral.properties.flatMap((prop) =>
                              ts.isPropertyAssignment(prop) &&
                              (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
                              alwaysSet(prop.initializer)
                                  ? [prop.name.text]
                                  : [],
                          )
                        : [];
                if (classes.length) {
                    elements.push({
                        path: file.path,
                        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                        classes,
                        styleKeys,
                    });
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

describe('inline styles do not shadow interactive rules', () => {
    it('parses the JSX it claims to check', () => {
        // Guards against the regex-era failure mode: a scanner that finds
        // nothing reports a clean result.
        //
        // `elements` only holds JSX that carries a className, which is the only
        // place the shadowing check below can apply — but it is also a small
        // slice of what carries an inline `style` (466 of 3,539 on 2026-09-15).
        // The two totals are asserted separately so a sweep that quietly
        // converted classes back into inline styles shows up as a number
        // moving, not as this file still passing
        // (docs/problem/frontend-style-plan-2026-09-15.md, 段 2-3).
        expect(elements.length).toBeGreaterThan(400);
        expect(interactiveProps.size).toBeGreaterThan(20);
        expect(inlineStyleCount).toBeGreaterThan(3000);
        expect(elementsWithBoth).toBeGreaterThan(400);
    });

    it('knows which classes it is guarding', () => {
        // A typo in GUARDED_CLASSES would silently guard nothing.
        expect([...guardedClasses.keys()].sort()).toEqual([...GUARDED_CLASSES].sort());
        // ...and a class too thin to be distinctive would flag the whole app.
        const thin = [...guardedClasses.entries()]
            .filter(([, decls]) => decls.size < MIN_GUARDED_DECLARATIONS)
            .map(([name, decls]) => `.${name} (${decls.size})`);
        expect(thin).toEqual([]);
    });

    it('does not write a guarded class back out as an inline style', () => {
        expect(reinlined).toEqual([]);
    });

    it('no element inlines a property its own class changes on hover', () => {
        const shadowed = elements.flatMap((el) => {
            const clashes = new Map<string, Set<string>>();
            for (const cls of el.classes) {
                for (const prop of interactiveProps.get(cls) ?? []) {
                    if (!el.styleKeys.some((key) => shadows(prop, key))) continue;
                    const at = clashes.get(cls) ?? new Set<string>();
                    at.add(prop);
                    clashes.set(cls, at);
                }
            }
            if (!clashes.size) return [];
            const detail = [...clashes.entries()]
                .map(([cls, props]) => `.${cls} <- ${[...props].sort().join(', ')}`)
                .sort()
                .join('; ');
            return [`${el.path}:${el.line} ${detail}`];
        });
        expect(shadowed).toEqual([]);
    });
});

/* -------------------------------------------------------------------------
   Definedness of class names.
   ------------------------------------------------------------------------- */

/** Classes some module hands to querySelector / closest / classList. */
const selectorClasses = new Set(
    files
        .filter((file) => !file.path.endsWith('.css'))
        .flatMap((file) => [...file.text.matchAll(/['"`]\.(-?[A-Za-z_][\w-]*)['"`,\s)]/g)])
        .map((m) => m[1]),
);

/**
 * Class names that are deliberately not ours to define.
 *
 * Anything else must resolve to a rule, or be a BEM base whose modifiers are
 * defined (`full-preview-scroll-section` + `--media` / `--info`), or be used
 * as a selector from TS.
 */
const EXTERNAL = new Set([
    // highlight.js applies its own theme through this hook.
    'hljs',
    // Marker with no rule on purpose; index.css says why next to
    // `.thumbnail-image`: a dimmed fallback glyph reads as a disabled item.
    'thumbnail-fallback',
]);

describe('every class name resolves to a rule', () => {
    it('has no className that nothing defines', () => {
        // `file-list-header-column-${kind}` arrives as the literal prefix
        // `file-list-header-column-`; it is defined if any rule extends it.
        // The same test covers a BEM base whose modifiers carry the rules
        // (`full-preview-scroll-section` + `--media` / `--info`).
        const extended = (cls: string) =>
            [...definedClasses].some(
                (defined) => defined !== cls && defined.startsWith(cls.endsWith('-') ? cls : `${cls}--`),
            );
        const missing = new Map<string, string[]>();
        for (const el of elements) {
            for (const cls of el.classes) {
                if (definedClasses.has(cls) || selectorClasses.has(cls) || EXTERNAL.has(cls)) continue;
                if (extended(cls)) continue;
                const at = missing.get(cls) ?? [];
                if (!at.includes(el.path)) at.push(el.path);
                missing.set(cls, at);
            }
        }
        expect(
            [...missing.entries()]
                .map(([cls, paths]) => `.${cls} (${paths.length} file(s), e.g. ${paths[0]})`)
                .sort(),
        ).toEqual([]);
    });
});

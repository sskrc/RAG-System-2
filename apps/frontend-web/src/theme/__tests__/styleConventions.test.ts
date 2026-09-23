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
   used 4 times (frontend-style-plan-2026-09-15.md, 段 2-2).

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

const GUARDED_CLASSES = [
    'status-pane',
    'ui-text-ellipsis',
    // The seven clusters 段 1〜10 (2026-09-17) folded into classes, registered
    // 2026-09-19 -- they had been written without the guard for two days.
    'ui-drawer-button',
    'confirm-dialog-badge',
    'ui-field-label',
    'ui-field-hint',
    'section-toggle-content',
    'ui-primary-action',
    'ui-secondary-action',
    'modal-backdrop',
];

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
    // The FIRST rule for the name, not the last. The parser above cannot see
    // at-rules, so a narrow-screen override arrives here looking like another
    // rule for the same class -- and `set` used to let it replace the resting
    // one. A one-declaration override (`.ui-drawer-button { align-self }`,
    // 2026-09-23) therefore reduced the guarded cluster to that one property,
    // which made the class "too thin" AND flagged every unrelated element
    // that happened to inline it. The resting rule is the class's identity,
    // and the ordering check further down guarantees it comes first.
    if (decls.size && !guardedClasses.has(name)) guardedClasses.set(name, decls);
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
        // (frontend-style-plan-2026-09-15.md, 段 2-3).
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

/* -------------------------------------------------------------------------
   Declarations a class already makes, written out inline again.

   The guarded-class check above is about a call site that does NOT wear the
   class. This is the other half: it wears the class *and* repeats it. The
   look is right, so nothing shows -- but the class stops being the place the
   value lives. `.glass` was re-stated on 42 elements, `.ui-primary-action` on
   17 and `.ui-secondary-action` on 19; changing any of those classes would
   have reached none of them.

   Unlike the guarded-class list this needs no registry, because the test is
   not "do these declarations look like that component" but "is this exact
   value already coming from a class on this exact element". A match is a
   no-op by construction, which is also why the 144 removals it drove were
   checked in a real browser and came back identical in both themes.

   Only a base rule counts (`.foo { … }`, no combinator, no state, not inside
   an at-rule): those are the ones that apply unconditionally, so removing the
   inline cannot change anything. A `@media` rule is the *previous* check's
   subject, where inline wins and the class does not.
   ------------------------------------------------------------------------- */

/** class -> property -> value, for single-class unconditioned rules only. */
const unconditionalDecls = new Map<string, Map<string, string>>();
for (const file of files.filter((f) => f.path.endsWith('.css'))) {
    const css = stripComments(file.text);
    let at = 0;
    let head = '';
    const open: string[] = [];
    while (at < css.length) {
        const char = css[at];
        if (char === '{') {
            const prelude = head.trim();
            head = '';
            if (prelude.startsWith('@')) {
                open.push(prelude);
                at += 1;
                continue;
            }
            let end = at + 1;
            let depth = 1;
            while (end < css.length && depth > 0) {
                if (css[end] === '{') depth += 1;
                else if (css[end] === '}') depth -= 1;
                end += 1;
            }
            if (!open.some((rule) => /^@(media|container)\b/.test(rule))) {
                for (const selector of prelude.split(',')) {
                    const one = selector.trim();
                    if (!/^\.[-\w]+$/.test(one)) continue;
                    for (const declaration of css.slice(at + 1, end - 1).split(';')) {
                        const colon = declaration.indexOf(':');
                        if (colon < 0) continue;
                        const property = declaration.slice(0, colon).trim();
                        if (!/^[a-z][a-z-]*$/.test(property)) continue;
                        const decls = unconditionalDecls.get(one.slice(1)) ?? new Map<string, string>();
                        decls.set(
                            property,
                            declaration.slice(colon + 1).trim().replace(/\s+/g, ' ').replace('!important', '').trim().toLowerCase(),
                        );
                        unconditionalDecls.set(one.slice(1), decls);
                    }
                }
            }
            at = end;
            continue;
        }
        if (char === '}') {
            open.pop();
            head = '';
            at += 1;
            continue;
        }
        head += char;
        at += 1;
    }
}

const restated: string[] = [];
for (const file of files.filter((f) => f.path.endsWith('.tsx'))) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningLikeElement(node)) {
            const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
            const byName = (name: string) => attrs.find((a) => ts.isIdentifier(a.name) && a.name.text === name);
            const classAttr = byName('className');
            const styleAttr = byName('style')?.initializer;
            if (
                classAttr?.initializer &&
                styleAttr &&
                ts.isJsxExpression(styleAttr) &&
                styleAttr.expression &&
                ts.isObjectLiteralExpression(styleAttr.expression)
            ) {
                const classes = classLiterals(classAttr.initializer)
                    .flatMap((literal) => literal.split(/\s+/))
                    .filter(Boolean);
                for (const prop of styleAttr.expression.properties) {
                    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
                    const value = prop.initializer;
                    let inline: string | null = null;
                    if (ts.isStringLiteralLike(value)) inline = value.text.trim().replace(/\s+/g, ' ').toLowerCase();
                    else if (ts.isNumericLiteral(value)) inline = LENGTH.test(prop.name.text) ? `${value.text}px` : value.text;
                    if (inline === null) continue;
                    const property = kebab(prop.name.text);
                    const declaring = classes.filter((cls) => unconditionalDecls.get(cls)?.has(property));
                    if (!declaring.length) continue;
                    // Two classes can disagree; only the unanimous case is a
                    // certain no-op, and the cascade then settles it either way.
                    if (!declaring.every((cls) => unconditionalDecls.get(cls)!.get(property) === inline)) continue;
                    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
                    restated.push(`${file.path}:${line} .${declaring.join('/.')} already says ${property}: ${inline}`);
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

describe('no element repeats what its own class says', () => {
    it('reads the rules it claims to check', () => {
        expect(unconditionalDecls.size).toBeGreaterThan(150);
    });

    it('has no inline declaration a class on the same element already makes', () => {
        expect(restated.sort()).toEqual([]);
    });
});

/* -------------------------------------------------------------------------
   Responsive rules an inline style defeats.

   The check above only looks at `:hover` / `:focus` / `:active`, because those
   were the states the class vocabulary existed to carry. A `@media` rule is
   just as easy to defeat and just as silent: inline beats a class at every
   width, so a narrow-screen override lands only if it carries `!important`.

   That `!important` is applied by hand, per declaration, and the misses are
   invisible. All three found when this was written sat in a rule whose
   *neighbouring* declaration had it -- `.full-preview-shell` overrode
   `border-radius` but not `flex-basis`, `.full-preview-header` overrode
   `padding` but not `gap`. Nineteen more declarations were alive only because
   someone had remembered.

   `@container` counts too: it is the same specificity story measured against
   a container instead of the viewport.
   ------------------------------------------------------------------------- */

type Rule = { file: string; at: number; where: string; selectors: string; declarations: string };

/** Rules inside a width-conditioned at-rule, and the unconditioned ones. */
const responsiveRules: Rule[] = [];
const baseRules: Rule[] = [];
for (const file of files.filter((f) => f.path.endsWith('.css'))) {
    const css = stripComments(file.text);
    const open: string[] = [];
    let head = '';
    let at = 0;
    while (at < css.length) {
        const char = css[at];
        if (char === '{') {
            const prelude = head.trim();
            head = '';
            if (prelude.startsWith('@')) {
                open.push(prelude);
                at += 1;
                continue;
            }
            let end = at + 1;
            let depth = 1;
            while (end < css.length && depth > 0) {
                if (css[end] === '{') depth += 1;
                else if (css[end] === '}') depth -= 1;
                end += 1;
            }
            const conditions = open.filter((rule) => /^@(media|container)\b/.test(rule) && /width/.test(rule));
            const rule = {
                file: file.path,
                at,
                where: `${file.path} ${conditions.join(' && ')}`,
                selectors: prelude,
                declarations: css.slice(at + 1, end - 1),
            };
            if (conditions.length) responsiveRules.push(rule);
            else if (!open.length) baseRules.push(rule);
            at = end;
            continue;
        }
        if (char === '}') {
            open.pop();
            head = '';
            at += 1;
            continue;
        }
        head += char;
        at += 1;
    }
}

/** class -> property -> the rule that sets it without `!important`. */
const defeatableProps = new Map<string, Map<string, string>>();
for (const rule of responsiveRules) {
    for (const selector of rule.selectors.split(',')) {
        const one = selector.trim();
        // An interactive rule is the check above's subject, not this one's.
        if (INTERACTIVE.test(one)) continue;
        const subject = withoutNegations(subjectOf(one));
        const classes = classesIn(subject);
        if (!classes.length) continue;
        for (const declaration of rule.declarations.split(';')) {
            const colon = declaration.indexOf(':');
            if (colon < 0) continue;
            const property = declaration.slice(0, colon).trim();
            if (!/^[a-z][a-z-]*$/.test(property)) continue;
            // `!important` wins over inline, so those declarations are safe.
            if (/!important/.test(declaration)) continue;
            for (const cls of classes) {
                const at = defeatableProps.get(cls) ?? new Map<string, string>();
                at.set(property, `${rule.where} ${one}`);
                defeatableProps.set(cls, at);
            }
        }
    }
}

describe('inline styles do not defeat responsive rules', () => {
    it('reads the at-rules it claims to check', () => {
        // Floors under the counts on 2026-09-17 (44 rules, 20 classes). A
        // parser that matches nothing reports a clean result -- the first
        // draft of this block did exactly that, because a regex escape had
        // been eaten on the way into the file.
        expect(responsiveRules.length).toBeGreaterThan(30);
        expect(defeatableProps.size).toBeGreaterThan(15);
    });

    it('puts the resting value above the override that tightens it', () => {
        // The other way a `@media` declaration dies. Both are one class deep,
        // so at equal specificity the later rule wins -- a resting value
        // written *after* the narrow-screen block defeats it just as
        // thoroughly as an inline style, and reads as correct in the file.
        //
        // Only an identical selector is compared, which is the subset where
        // the conflict is certain rather than guessed at.
        const normalise = (selector: string) => selector.trim().replace(/\s+/g, ' ');
        const settable = (rule: Rule) =>
            rule.declarations
                .split(';')
                .map((declaration) => ({
                    property: declaration.slice(0, declaration.indexOf(':')).trim(),
                    important: /!important/.test(declaration),
                }))
                .filter(({ property }) => /^[a-z][a-z-]*$/.test(property));
        const outranked = responsiveRules.flatMap((rule) =>
            rule.selectors.split(',').flatMap((selector) =>
                settable(rule)
                    .filter(({ important }) => !important)
                    .flatMap(({ property }) =>
                        baseRules
                            .filter(
                                (later) =>
                                    later.file === rule.file &&
                                    later.at > rule.at &&
                                    later.selectors.split(',').some((other) => normalise(other) === normalise(selector)) &&
                                    settable(later).some((declaration) => declaration.property === property),
                            )
                            .map(() => `${normalise(selector)} {${property}} in ${rule.where} <- a later rule in the same file`),
                    ),
            ),
        );
        expect([...new Set(outranked)].sort()).toEqual([]);
    });

    it('has no responsive declaration an inline style overrides', () => {
        const defeated = elements.flatMap((el) =>
            el.classes.flatMap((cls) =>
                [...(defeatableProps.get(cls) ?? [])]
                    .filter(([property]) => el.styleKeys.some((key) => shadows(property, key)))
                    .map(([property, where]) => `${el.path}:${el.line} .${cls} {${property}} <- inline  [${where}]`),
            ),
        );
        expect(defeated.sort()).toEqual([]);
    });
});

/* -------------------------------------------------------------------------
   ...and the other direction: a rule nobody uses.

   The check above holds a `className` to a rule. Nothing held a rule to a
   `className`, and the gap produced the exact mirror of the bug it guards:
   `.loading-spinner` was written *because* two viewers named a class no
   stylesheet defined, and when those viewers moved to the `.vw-*` vocabulary
   the rule became the orphan. The same sweep left `.search-container`'s
   narrow-screen override pointing at a name the toolbar had renamed to
   `.explorer-search-container`, so the cap it sets has not applied to
   anything since.

   Three things make a rule legitimately userless, and each is derived rather
   than listed, because a list is where this kind of work goes to be parked:

     1. It styles someone else's document. Everything under `.growi-markdown`
        is Bootstrap and GitHub-callout markup that arrives inside a user's
        Markdown; the app never writes those names.
     2. A template literal builds the name. `growi-md-alert--${type}` leaves
        the literal `growi-md-alert--` in the source, so a class is used when
        some string literal is a proper prefix of it. Only a prefix ending in
        `-` counts -- otherwise `.glass` would vouch for `.glass-button`.
     3. `:where()` / `:not()` members are references, not subjects. The hover
        fallback excludes 40 class names it does not style, and `.btn` is only
        ever mentioned there.

   Rules living in a component's own `<style>{CSS}</style>` are out of scope:
   they sit in the same file as their only caller, so they cannot outlive it
   the way a name in a 4,000-line shared stylesheet can. That also keeps the
   `isCss` heuristic out of this check -- it reads `React.FC<T> = ({ a }) =>`
   as a rule and would report `.FC` as a dead class.

   Usage is read from string literals via the parser, never from raw text: a
   comment that explains why a class is *not* used ("the unfilled half is the
   browser's own, not `.vw-media-track`") would otherwise count as a use.
   ------------------------------------------------------------------------- */

/**
 * Scopes whose contents are authored by someone other than this app.
 *
 * `pcb-board` is the Gerber viewer's board render: pcb-stackup composites the
 * SVG and tags each part (`pcbv_cu`, `pcbv_sm`, ...), so the app writes the
 * scope but never the names inside it. It colours them from custom
 * properties because the library's own `<style>` element does not survive the
 * SVG sanitizer -- see the block in viewers.css.
 */
const EXTERNAL_SCOPES = ['growi-markdown', 'pcb-board'];

/** Functional pseudo-classes hold filters, not the thing being styled. */
const withoutFunctionalPseudos = (selector: string): string =>
    selector.replace(/:(?:not|where|is|has)\([^()]*\)/g, '');

/** class -> is every rule for it scoped inside someone else's document? */
const cssFileClasses = new Map<string, boolean>();
for (const file of files.filter((f) => f.path.endsWith('.css'))) {
    for (const rule of stripComments(file.text).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        // The pseudo contents go first: splitting on `,` before stripping
        // would tear `:where(.a, .b)` into fragments and make `.a` a subject.
        for (const selector of withoutFunctionalPseudos(rule[1]).split(',')) {
            const parts = selector.trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean);
            parts.forEach((part, index) => {
                const scoped = parts
                    .slice(0, index)
                    .some((ancestor) => EXTERNAL_SCOPES.some((scope) => ancestor.includes(`.${scope}`)));
                for (const cls of classesIn(part)) {
                    if (EXTERNAL_SCOPES.includes(cls)) {
                        cssFileClasses.set(cls, false);
                        continue;
                    }
                    const known = cssFileClasses.get(cls);
                    cssFileClasses.set(cls, known === undefined ? scoped : known && scoped);
                }
            });
        }
    }
}

/** Every word that appears inside a string literal somewhere in the sources. */
const literalWords = new Set<string>();
for (const file of files.filter((f) => !f.path.endsWith('.css'))) {
    const source = ts.createSourceFile(
        file.path,
        file.text,
        ts.ScriptTarget.Latest,
        true,
        file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
        const isLiteral =
            ts.isStringLiteralLike(node) ||
            ts.isJsxText(node) ||
            node.kind === ts.SyntaxKind.TemplateHead ||
            node.kind === ts.SyntaxKind.TemplateMiddle ||
            node.kind === ts.SyntaxKind.TemplateTail;
        if (isLiteral) {
            for (const word of ((node as ts.LiteralLikeNode).text ?? '').matchAll(/[A-Za-z_][\w-]*/g)) {
                literalWords.add(word[0]);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

const literalPrefixes = [...literalWords].filter((word) => word.endsWith('-'));

describe('every rule has a class name that reaches it', () => {
    it('reads the stylesheet and the sources it claims to check', () => {
        // A checker that finds nothing reports a clean result.
        expect(cssFileClasses.size).toBeGreaterThan(400);
        expect([...cssFileClasses.values()].filter(Boolean).length).toBeGreaterThan(100);
        expect(literalWords.size).toBeGreaterThan(5000);
    });

    it('has no rule whose class nothing uses', () => {
        const orphans = [...cssFileClasses]
            .filter(([cls, scoped]) => {
                if (scoped || literalWords.has(cls)) return false;
                return !literalPrefixes.some((prefix) => cls.startsWith(prefix) && cls.length > prefix.length);
            })
            .map(([cls]) => `.${cls}`)
            .sort();
        expect(orphans).toEqual([]);
    });
});

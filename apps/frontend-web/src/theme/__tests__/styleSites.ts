import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/**
 * What the style tests share: every JSX element that carries a style, read
 * from both places a style can now come from.
 *
 * A component's CSS Module sits outside the `global` layer and so beats the
 * shared sheet the way an inline `style` does (global.css). The checks that
 * guard against an inline style defeating a class -- its `:hover`, its
 * `@media` override, its exact value repeated -- therefore have to read a
 * module rule as if it were inline, or every declaration moved out of
 * `style={{…}}` would silently leave their view (inline-style-to-css-modules-2026-10-13.md).
 *
 * Not a test file: the style tests import it.
 */

export const srcDir = fileURLToPath(new URL('../..', import.meta.url));

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'mermaidFrame' ? [] : walk(path);
        return /\.(css|tsx?)$/.test(entry.name) ? [path] : [];
    });

export const sourceFiles = walk(srcDir).map((path) => ({ path, rel: path.slice(srcDir.length), text: readFileSync(path, 'utf8') }));

export const kebab = (key: string): string =>
    key.startsWith('--') ? key : key.replace(/^ms(?=[A-Z])/, '-ms').replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/* -------------------------------------------------------------------------
   CSS, enough of it for a module sheet: rules, the at-rules around them,
   declarations, and the comment just above a declaration (where an
   `off-scale:` or `no-outline:` reason lives).
   ------------------------------------------------------------------------- */

export interface CssDecl {
    prop: string;
    value: string;
    important: boolean;
    line: number;
    /** The comment immediately above the declaration, if any. */
    comment: string;
}

export interface CssRule {
    selectors: string[];
    /** Enclosing at-rule preludes, outermost first. */
    at: string[];
    decls: CssDecl[];
    line: number;
}

const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** Splits on `sep` outside parentheses and brackets. */
export const splitTop = (text: string, sep: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of text) {
        if (char === '(' || char === '[') depth += 1;
        if (char === ')' || char === ']') depth -= 1;
        if (depth === 0 && char === sep) {
            out.push(current);
            current = '';
            continue;
        }
        current += char;
    }
    out.push(current);
    return out;
};

export const parseCss = (text: string): CssRule[] => {
    const rules: CssRule[] = [];
    const stack: string[] = [];
    let at = 0;
    let head = '';
    let headStart = 0;
    while (at < text.length) {
        if (text.startsWith('/*', at)) {
            const end = text.indexOf('*/', at + 2);
            at = end < 0 ? text.length : end + 2;
            continue;
        }
        const char = text[at];
        if (char === '{') {
            const prelude = head.trim();
            head = '';
            if (prelude.startsWith('@')) {
                stack.push(prelude);
                at += 1;
                headStart = at;
                continue;
            }
            // A rule body. Module sheets do not nest rules, so the body ends at
            // the next `}` that is not inside a comment.
            const bodyStart = at + 1;
            let end = bodyStart;
            while (end < text.length && text[end] !== '}') {
                if (text.startsWith('/*', end)) {
                    const close = text.indexOf('*/', end + 2);
                    end = close < 0 ? text.length : close + 2;
                    continue;
                }
                end += 1;
            }
            const decls: CssDecl[] = [];
            let piece = '';
            let pieceStart = bodyStart;
            let comment = '';
            for (let i = bodyStart; i <= end; i += 1) {
                if (i < end && text.startsWith('/*', i)) {
                    const close = text.indexOf('*/', i + 2);
                    const stop = close < 0 ? end : close + 2;
                    if (!piece.trim()) comment = text.slice(i + 2, stop - 2).trim();
                    i = stop - 1;
                    continue;
                }
                if (i === end || text[i] === ';') {
                    const raw = piece.trim();
                    if (raw.includes(':')) {
                        const colon = raw.indexOf(':');
                        let value = raw.slice(colon + 1).trim();
                        const important = /!important\s*$/.test(value);
                        if (important) value = value.replace(/!important\s*$/, '').trim();
                        const offset = piece.search(/\S/);
                        decls.push({
                            prop: raw.slice(0, colon).trim().toLowerCase(),
                            value,
                            important,
                            line: lineAt(text, pieceStart + Math.max(0, offset)),
                            comment,
                        });
                    }
                    piece = '';
                    pieceStart = i + 1;
                    comment = '';
                    continue;
                }
                piece += text[i];
            }
            rules.push({
                selectors: splitTop(prelude, ',').map((s) => s.trim()).filter(Boolean),
                at: [...stack],
                decls,
                line: lineAt(text, headStart + Math.max(0, text.slice(headStart).search(/\S/))),
            });
            at = end + 1;
            headStart = at;
            continue;
        }
        if (char === '}') {
            stack.pop();
            head = '';
            at += 1;
            headStart = at;
            continue;
        }
        if (char === ';' && head.trim().startsWith('@')) {
            // a statement at-rule (`@layer global;`)
            head = '';
            at += 1;
            headStart = at;
            continue;
        }
        head += char;
        at += 1;
    }
    return rules;
};

/* -------------------------------------------------------------------------
   Module sheets.
   ------------------------------------------------------------------------- */

/** Local class names in a selector: `.x` outside `:global(…)`. */
export const localClasses = (selector: string): string[] =>
    [...selector.replace(/:global\([^()]*\)/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);

export interface ModuleSheet {
    path: string;
    rel: string;
    text: string;
    rules: CssRule[];
    classes: Set<string>;
    /** class -> declarations of its plain `.name { … }` rules, outside any at-rule. */
    unconditional: Map<string, CssDecl[]>;
    /** class -> declarations that apply only sometimes (a state, a pseudo-class, an at-rule). */
    conditional: Map<string, CssDecl[]>;
}

const sheets = new Map<string, ModuleSheet>();

export const loadModuleSheet = (path: string): ModuleSheet => {
    const cached = sheets.get(path);
    if (cached) return cached;
    const text = readFileSync(path, 'utf8');
    const rules = parseCss(text);
    const classes = new Set<string>();
    const unconditional = new Map<string, CssDecl[]>();
    const conditional = new Map<string, CssDecl[]>();
    for (const rule of rules) {
        if (rule.at.some((a) => /^@keyframes\b/.test(a))) continue;
        for (const selector of rule.selectors) {
            localClasses(selector).forEach((c) => classes.add(c));
            const plain = /^\.([A-Za-z_][\w-]*)$/.exec(selector);
            const target = plain && rule.at.length === 0 ? unconditional : conditional;
            const subject = splitTop(selector.replace(/\s*[>+~]\s*/g, ' '), ' ').filter(Boolean).slice(-1)[0] ?? '';
            for (const cls of plain ? [plain[1]] : localClasses(subject)) {
                const list = target.get(cls) ?? [];
                list.push(...rule.decls);
                target.set(cls, list);
            }
        }
    }
    const sheet = { path, rel: path.slice(srcDir.length), text, rules, classes, unconditional, conditional };
    sheets.set(path, sheet);
    return sheet;
};

export const moduleSheets = (): ModuleSheet[] =>
    sourceFiles.filter((f) => f.path.endsWith('.module.css')).map((f) => loadModuleSheet(f.path));

/* -------------------------------------------------------------------------
   Elements.
   ------------------------------------------------------------------------- */

export interface InlineDecl {
    /** The key as written (`backgroundColor`, `'--row-base'`). */
    key: string;
    prop: string;
    /** Every string or number literal the value can take, normalised like CSS. */
    literals: string[];
    /** The value is one literal, always. */
    literal: boolean;
    /** React sets it on every render (not `cond ? x : undefined`). */
    alwaysSet: boolean;
    line: number;
    /** The source line above the property. */
    lineAbove: string;
    node: ts.PropertyAssignment;
}

export interface ModuleRef {
    sheet: ModuleSheet;
    name: string;
    /** The class is on the element on every render. */
    always: boolean;
}

export interface StyleSite {
    rel: string;
    line: number;
    tag: string;
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement;
    source: ts.SourceFile;
    /** Global class names written as literals in className. */
    classes: string[];
    classText: string;
    modules: ModuleRef[];
    /** The inline object literal, if there is one. */
    styleObject: ts.ObjectLiteralExpression | null;
    inline: InlineDecl[];
}

/** Numbers React writes with `px` (the unitless set is React's, not ours). */
const UNITLESS = new Set([
    'animationIterationCount', 'aspectRatio', 'borderImageOutset', 'borderImageSlice', 'borderImageWidth', 'boxFlex', 'boxFlexGroup',
    'boxOrdinalGroup', 'columnCount', 'columns', 'flex', 'flexGrow', 'flexPositive', 'flexShrink', 'flexNegative', 'flexOrder',
    'gridArea', 'gridRow', 'gridRowEnd', 'gridRowSpan', 'gridRowStart', 'gridColumn', 'gridColumnEnd', 'gridColumnSpan',
    'gridColumnStart', 'fontWeight', 'lineClamp', 'lineHeight', 'opacity', 'order', 'orphans', 'scale', 'tabSize', 'widows',
    'zIndex', 'zoom', 'fillOpacity', 'floodOpacity', 'stopOpacity', 'strokeDasharray', 'strokeDashoffset', 'strokeMiterlimit',
    'strokeOpacity', 'strokeWidth', 'WebkitLineClamp',
]);

export const unwrap = (e: ts.Expression): ts.Expression => {
    let out = e;
    while (ts.isParenthesizedExpression(out) || ts.isAsExpression(out) || ts.isSatisfiesExpression(out)) out = out.expression;
    return out;
};

/** The single literal a value always is, normalised the way React writes it. */
export const literalOf = (key: string, value: ts.Expression): string | null => {
    const e = unwrap(value);
    if (ts.isStringLiteralLike(e)) return e.text.trim();
    let n: number | null = null;
    if (ts.isNumericLiteral(e)) n = Number(e.text);
    if (ts.isPrefixUnaryExpression(e) && ts.isNumericLiteral(e.operand)) n = (e.operator === ts.SyntaxKind.MinusToken ? -1 : 1) * Number(e.operand.text);
    if (n === null) return null;
    if (n === 0 || key.startsWith('--') || UNITLESS.has(key)) return String(n);
    return `${n}px`;
};

const literalsIn = (key: string, value: ts.Expression): string[] => {
    const out: string[] = [];
    const visit = (n: ts.Node) => {
        if (ts.isExpression(n)) {
            const lit = literalOf(key, n);
            if (lit !== null) {
                out.push(lit);
                return;
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(value);
    return out;
};

/**
 * Whether an inline value is set unconditionally.
 *
 * `background: selected ? 'var(--accent-soft)' : undefined` does not shadow a
 * hover: React drops the property in the branch that matters, which is
 * precisely how `.ui-selectable-row:not(.is-selected):hover` is meant to be
 * driven. A value that is always a string does shadow. `a ?? b` / `a || b`
 * are as set as their fallback.
 */
export const alwaysSet = (value: ts.Expression): boolean => {
    const e = unwrap(value);
    if (e.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return false;
    if (ts.isConditionalExpression(e)) return alwaysSet(e.whenTrue) && alwaysSet(e.whenFalse);
    if (ts.isBinaryExpression(e)) {
        const kind = e.operatorToken.kind;
        if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            return alwaysSet(e.right);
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
            [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(n.operatorToken.kind)
        ) {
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

/** `styles.x` / `styles['x']` inside a className expression, and whether each is unconditional. */
const moduleRefsIn = (node: ts.Node, idents: Map<string, ModuleSheet>): ModuleRef[] => {
    const out: ModuleRef[] = [];
    const visit = (n: ts.Node, always: boolean) => {
        if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && idents.has(n.expression.text)) {
            out.push({ sheet: idents.get(n.expression.text)!, name: n.name.text, always });
            return;
        }
        if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && idents.has(n.expression.text) && ts.isStringLiteralLike(n.argumentExpression)) {
            out.push({ sheet: idents.get(n.expression.text)!, name: n.argumentExpression.text, always });
            return;
        }
        if (ts.isConditionalExpression(n)) {
            visit(n.condition, false);
            visit(n.whenTrue, false);
            visit(n.whenFalse, false);
            return;
        }
        if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) {
            visit(n.left, false);
            visit(n.right, false);
            return;
        }
        ts.forEachChild(n, (child) => visit(child, always));
    };
    visit(node, true);
    return out;
};

/** `import styles from './X.module.css'` -> identifier -> sheet. */
export const moduleImports = (source: ts.SourceFile, path: string): Map<string, ModuleSheet> => {
    const out = new Map<string, ModuleSheet>();
    for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const spec = statement.moduleSpecifier.text;
        if (!spec.endsWith('.module.css') || !statement.importClause?.name) continue;
        out.set(statement.importClause.name.text, loadModuleSheet(resolve(dirname(path), spec)));
    }
    return out;
};

let cachedSites: StyleSite[] | null = null;

/** Every JSX element with an inline style object or a module class. */
export const styleSites = (): StyleSite[] => {
    if (cachedSites) return cachedSites;
    const sites: StyleSite[] = [];
    for (const file of sourceFiles) {
        if (!file.path.endsWith('.tsx')) continue;
        const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        const idents = moduleImports(source, file.path);
        const lines = file.text.split('\n');
        const visit = (node: ts.Node): void => {
            if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
                const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
                const byName = (name: string) => attrs.find((a) => ts.isIdentifier(a.name) && a.name.text === name);
                const classAttr = byName('className');
                const styleInit = byName('style')?.initializer;
                const styleExpr = styleInit && ts.isJsxExpression(styleInit) && styleInit.expression ? unwrap(styleInit.expression) : undefined;
                const styleObject = styleExpr && ts.isObjectLiteralExpression(styleExpr) ? styleExpr : null;
                const classInit = classAttr?.initializer;
                const modules = classInit && idents.size ? moduleRefsIn(classInit, idents) : [];
                if (styleObject || modules.length || classInit) {
                    const inline: InlineDecl[] = [];
                    for (const prop of styleObject?.properties ?? []) {
                        if (!ts.isPropertyAssignment(prop)) continue;
                        if (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) continue;
                        const key = prop.name.text;
                        const single = literalOf(key, prop.initializer);
                        const { line } = source.getLineAndCharacterOfPosition(prop.getStart(source));
                        inline.push({
                            key,
                            prop: kebab(key),
                            literals: single !== null ? [single] : literalsIn(key, prop.initializer),
                            literal: single !== null,
                            alwaysSet: alwaysSet(prop.initializer),
                            line: line + 1,
                            lineAbove: line > 0 ? lines[line - 1] : '',
                            node: prop,
                        });
                    }
                    const classes = classInit
                        ? classLiterals(classInit)
                              .flatMap((literal) => literal.split(/\s+/))
                              .filter((cls) => cls && /^-?[A-Za-z_][\w:./[\]-]*$/.test(cls))
                        : [];
                    if (styleObject || modules.length || classes.length) {
                        sites.push({
                            rel: file.rel,
                            line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
                            tag: node.tagName.getText(source),
                            node,
                            source,
                            classes,
                            classText: classAttr ? classAttr.getText(source) : '',
                            modules,
                            styleObject,
                            inline,
                        });
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    cachedSites = sites;
    return sites;
};

export interface Effective {
    prop: string;
    /** Every value it can take. */
    values: string[];
    /** Set on every render, from a single literal or an unconditional module rule. */
    always: boolean;
    from: 'inline' | 'module';
    /** Where to point a failure. */
    where: string;
    /** The comment above it (inline: the line above; module: the CSS comment above). */
    note: string;
}

/**
 * What the element's own style says: its inline declarations plus the rules
 * of the module classes it wears. Both outrank every class in the shared
 * sheet, so for the checks below they are one thing.
 */
export const effective = (site: StyleSite): Effective[] => {
    const out: Effective[] = site.inline.map((d) => ({
        prop: d.prop,
        values: d.literals,
        always: d.alwaysSet,
        from: 'inline' as const,
        where: `${site.rel}:${d.line}`,
        note: d.lineAbove,
    }));
    for (const ref of site.modules) {
        for (const decl of ref.sheet.unconditional.get(ref.name) ?? []) {
            out.push({ prop: decl.prop, values: [decl.value], always: ref.always, from: 'module', where: `${ref.sheet.rel}:${decl.line}`, note: decl.comment });
        }
        for (const decl of ref.sheet.conditional.get(ref.name) ?? []) {
            out.push({ prop: decl.prop, values: [decl.value], always: false, from: 'module', where: `${ref.sheet.rel}:${decl.line}`, note: decl.comment });
        }
    }
    return out;
};

/** The component a module sheet belongs to: `Foo.module.css` -> `Foo.tsx`. */
export const ownerOf = (moduleRel: string): string => moduleRel.replace(/\.module\.css$/, '.tsx');

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Type sizes, radii and spacing come from a fixed set of steps.
 *
 * Before this, the app used **31 font sizes, 30 radii, 40 gaps and 34 single
 * paddings** (2026-09-15). Not a scale with exceptions -- three of the four
 * most common font sizes were 11px, 12px and 13px, at 178 / 297 / 219 sites.
 * Steps one pixel apart do not read as a hierarchy, they read as whatever
 * looked right in that file, and that is what makes a UI look assembled rather
 * than designed (frontend-style-plan-2026-09-15.md).
 *
 * The scales below are the whole spec: there is no `--font-size-*` token set,
 * because 96% of these values are written inline where a token would only add
 * indirection (frontend-design-decisions-2026-10-13.md's "寸法トークンは足さない"). This test is what
 * keeps them honest instead.
 *
 * Steps are at least 2px apart at the small end, so no two can be confused.
 * Snapping ties go UP for type (never shrink text) and DOWN for boxes (a looser
 * box is what overflows a toolbar) -- recorded here because the next sweep
 * should use the same rule.
 *
 * A value that is *derived* from something else -- an alignment computed from
 * row metrics, a pitch a virtualiser measures -- is not a step. Those carry
 * `off-scale: <why>` in a comment on the line above, the way
 * `iframeSandbox.test.ts` handles `no-sandbox:`.
 */

export const FONT_SIZES = [10, 12, 14, 16, 20, 24, 32];
export const RADII = [0, 4, 8, 12, 16, 24];
export const SPACES = [0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64];
export const FONT_WEIGHTS = [400, 500, 600, 700];
export const LINE_HEIGHTS = [1, 1.2, 1.5, 1.7];

/** A radius at or above this is the pill idiom, not a measurement. */
const PILL = 100;
/** ...and `--radius-pill` is what it is declared as. */
const PILL_VALUE = 999;

const SCALES: Record<string, number[]> = {
    fontSize: FONT_SIZES,
    borderRadius: RADII,
    // The corner long-hands. Keying only on `borderRadius` left them out, and
    // 10 declarations had drifted off the scale behind that gap -- a 7px tree
    // elbow, an 18px drawer edge, four 9px table corners. A value written as
    // `borderTopLeftRadius` is the same decision as one written as
    // `borderRadius`; only the corner differs.
    borderTopLeftRadius: RADII,
    borderTopRightRadius: RADII,
    borderBottomLeftRadius: RADII,
    borderBottomRightRadius: RADII,
    fontWeight: FONT_WEIGHTS,
    lineHeight: LINE_HEIGHTS,
    gap: SPACES,
    rowGap: SPACES,
    columnGap: SPACES,
    padding: SPACES,
    paddingTop: SPACES,
    paddingBottom: SPACES,
    paddingLeft: SPACES,
    paddingRight: SPACES,
    margin: SPACES,
    marginTop: SPACES,
    marginBottom: SPACES,
    marginLeft: SPACES,
    marginRight: SPACES,
};

const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const CSS_SCALES = new Map(Object.entries(SCALES).map(([k, v]) => [kebab(k), v]));

/**
 * Whether one space-separated value is written in the scale.
 *
 * Every step has a token, so a size, radius or spacing that survives as a raw
 * number is a call site the scale cannot reach: the point of the tokens is
 * that this block of index.css is the only place the proportions live.
 *
 * `0` stays a bare `0` (`--space-0` reads worse than the thing it names), and
 * anything in someone else's unit -- `auto`, a percentage, `calc()`, `env()`,
 * a negative offset -- is left alone rather than forced onto a pixel grid.
 */
const onScale = (value: string, steps: number[], property: string): boolean =>
    value
        .trim()
        .split(/\s+/)
        .every((part) => {
            if (part.startsWith('var(--')) return true;
            const match = /^(-?\d*\.?\d+)(px)?$/.exec(part);
            if (!match) return true;
            const n = Number(match[1]);
            if (n <= 0) return true;
            if (property === 'borderRadius' && n >= PILL) return false;
            void steps;
            return false;
        });

/**
 * Every literal a property can end up holding.
 *
 * A dimension is often written as a choice -- `isMobile ? '12px' : '24px'`,
 * `size ?? '8px'` -- and reading only a bare literal initializer left **140
 * off-scale values** in those branches when the scale first went in, invisible
 * to both the codemod and this test. `&&` contributes only its right side;
 * its left is a condition, not a value.
 */
const chosenLiterals = (node: ts.Expression): (ts.StringLiteralLike | ts.NumericLiteral)[] => {
    if (ts.isParenthesizedExpression(node)) return chosenLiterals(node.expression);
    if (ts.isConditionalExpression(node)) {
        return [...chosenLiterals(node.whenTrue), ...chosenLiterals(node.whenFalse)];
    }
    if (ts.isBinaryExpression(node)) {
        const kind = node.operatorToken.kind;
        if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken) {
            return [...chosenLiterals(node.left), ...chosenLiterals(node.right)];
        }
        if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return chosenLiterals(node.right);
        return [];
    }
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [node];
    return [];
};

const srcDir = fileURLToPath(new URL('../..', import.meta.url));
const indexCss = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');

const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === '__tests__' ? [] : walk(path);
        return /\.(tsx?|css)$/.test(entry.name) ? [path] : [];
    });

type Offender = { where: string; property: string; value: string };

/** The inline half, as a function so its parser can be checked on a fixture. */
const inlineOffenders = (text: string, where: string): { checked: number; offenders: Offender[] } => {
    const offenders: Offender[] = [];
    let checked = 0;
    const source = ts.createSourceFile(where, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const lines = text.split('\n');
    const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
            const steps = SCALES[node.name.text];
            if (steps) {
                for (const value of chosenLiterals(node.initializer)) {
                    checked += 1;
                    const { line } = source.getLineAndCharacterOfPosition(value.getStart(source));
                    const justified = line > 0 && /off-scale:/.test(lines[line - 1]);
                    if (!justified && !onScale(value.text, steps, node.name.text)) {
                        offenders.push({ where: `${where}:${line + 1}`, property: node.name.text, value: value.text });
                    }
                }
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return { checked, offenders };
};

const inline: Offender[] = [];
const stylesheet: Offender[] = [];
let inlineChecked = 0;
let cssChecked = 0;

for (const path of walk(srcDir)) {
    const text = readFileSync(path, 'utf8');
    const where = path.slice(srcDir.length);

    if (path.endsWith('.css')) {
        for (const match of text.matchAll(/(^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)(?=;|\})/g)) {
            const [, , property, value] = match;
            const steps = CSS_SCALES.get(property);
            if (!steps) continue;
            cssChecked += 1;
            if (/calc\(|env\(|clamp\(|%|auto|inherit/.test(value)) continue;
            const before = text.slice(Math.max(0, match.index - 200), match.index);
            if (/off-scale:[^\n]*\n[^\n]*$/.test(before)) continue;
            const camel = property.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
            if (!onScale(value, steps, camel)) {
                const line = text.slice(0, match.index).split('\n').length;
                stylesheet.push({ where: `${where}:${line}`, property, value: value.trim() });
            }
        }
        continue;
    }

    const found = inlineOffenders(text, where);
    inlineChecked += found.checked;
    inline.push(...found.offenders);
}

const format = (offenders: Offender[]): string[] =>
    offenders.map((o) => `${o.where} ${o.property}: ${o.value}`).sort();

describe('dimension scale', () => {
    it('reads the values it claims to check (parser health)', () => {
        // A checker that matches nothing reports a clean result. Inline values
        // move into CSS Modules (inline-style-to-css-modules-2026-10-13.md), so
        // the floor is on both halves together, and the inline half is shown
        // to still read a style object on a fixture.
        expect(inlineChecked + cssChecked).toBeGreaterThan(2200);
        expect(cssChecked).toBeGreaterThan(200);
        const fixture = inlineOffenders(
            "const a = <div style={{ padding: active ? 'var(--space-4)' : '13px', fontSize: 14 }} />;\n" +
                "const b = <div style={{\n    // off-scale: a reason\n    gap: '3px' }} />;",
            'fixture.tsx',
        );
        expect(fixture.checked).toBe(4);
        expect(fixture.offenders.map((o) => `${o.property}: ${o.value}`)).toEqual(['padding: 13px', 'fontSize: 14']);
    });

    it('keeps every step at least 2px apart at the small end', () => {
        // Two steps 1px apart are not a hierarchy; that is the condition this
        // whole scale exists to remove, so it is asserted rather than assumed.
        for (const [name, steps] of [['font', FONT_SIZES], ['radius', RADII], ['space', SPACES]] as const) {
            const tooClose = steps
                .slice(1)
                .map((step, index) => [steps[index], step] as const)
                .filter(([a, b]) => b - a < 2);
            expect(tooClose, `${name} steps closer than 2px`).toEqual([]);
        }
    });

    it('writes every inline size, radius and spacing as a token', () => {
        expect(format(inline)).toEqual([]);
    });

    it('writes every stylesheet size, radius and spacing as a token', () => {
        expect(format(stylesheet)).toEqual([]);
    });

    it('declares a token for every step, and nothing else', () => {
        // The scales above are the spec; index.css has to say the same thing.
        // A step with no token cannot be written at a call site, and a token
        // with no step is a size that escaped the scale.
        const root = indexCss.slice(indexCss.indexOf('--space-0'), indexCss.indexOf('--z-floating-toolbar'));
        // Steps only: the semantic roles below the scale are named, not numbered,
        // and `--radius-pill` is spelled out because it is an idiom.
        const declared = (prefix: string, tail: string[] = []): string[] =>
            [...root.matchAll(new RegExp(`(--${prefix}-(?:\\d+|${tail.join('|') || '\\u0000'}))\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[2].trim());
        const px = (steps: number[]) => steps.filter((s) => s > 0).map((s) => `${s}px`);
        expect(declared('space')).toEqual(['0', ...px(SPACES)]);
        expect(declared('text')).toEqual(px(FONT_SIZES));
        expect(declared('radius', ['pill'])).toEqual(['0', ...px(RADII), `${PILL_VALUE}px`]);
        expect(declared('weight', ['normal', 'medium', 'semibold', 'bold'])).toEqual(FONT_WEIGHTS.map(String));
        expect(declared('leading', ['none', 'tight', 'normal', 'loose'])).toEqual(LINE_HEIGHTS.map(String));
    });

    it('resolves every responsive role to a step, in both breakpoints', () => {
        // The roles are the only dimensions that move with the viewport, and
        // they move by pointing at a different step -- never at a raw size, or
        // the scale stops being the single source of the proportions.
        // Named, not pattern-matched: `--text-muted` is a colour, and a regex
        // over `--text-*` happily swept those in. Adding a role here is a
        // decision, the way the iframe exceptions are.
        const ROLES = ['--pad-section', '--pad-panel', '--pad-card', '--gap-section',
            '--radius-card', '--text-page-title', '--text-title', '--text-label'];
        const declarations = ROLES.flatMap((role) =>
            [...indexCss.matchAll(new RegExp(`${role}:\\s*([^;]+);`, 'g'))].map((m) => `${role} = ${m[1].trim()}`));
        // Each role is declared twice: the base and the narrow override.
        expect(declarations.length).toBe(ROLES.length * 2);
        expect(declarations.filter((d) => !/= var\(--(space|text|radius)-\d+\)$/.test(d))).toEqual([]);
    });
});

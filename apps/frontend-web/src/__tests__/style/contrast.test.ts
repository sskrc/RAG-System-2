import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME, THEME_IDS } from '@rag-system/ui-kit/theme/theme';

/**
 * Contrast of the token pairs the components actually put together.
 *
 * The light theme was added by giving every color token a second value, and
 * that sweep is what introduced most of the theme bugs found since:
 * `.glass-input { color: white }` on a near-white surface, `color: 'white'`
 * on `--bg-elevated`, delete buttons whose hover collapsed onto their own
 * background. Every one of those is a pair of tokens that do not contrast —
 * checkable here, rather than something to catch by eye one screen at a time.
 */

const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');

/** Tokens declared in a `:root`-ish block, in source order. */
const readTokens = (block: string): Map<string, string> => {
    const tokens = new Map<string, string>();
    for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
        tokens.set(m[1], m[2].trim());
    }
    return tokens;
};

const blockAfter = (selector: string): string => {
    const at = css.indexOf(selector);
    if (at < 0) throw new Error(`no ${selector} block in index.css`);
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        else if (css[i] === '}') {
            depth -= 1;
            if (depth === 0) return css.slice(open + 1, i);
        }
    }
    throw new Error(`unterminated ${selector} block`);
};

/**
 * One map per theme, found by id so a theme added to THEMES is measured here
 * without this file being edited.
 *
 * The default theme's colors live in `:root, [data-theme='dark']` - the bare
 * `:root` block above it holds only non-color tokens (spacing, viewport),
 * which is why the selector is spelled out. Every other theme is layered over
 * the default's map: a block that overrides only some tokens still resolves
 * the rest, and measuring it without that layer would report a token as
 * missing when the cascade supplies it. `tokens.test.ts` is what insists the
 * blocks are in fact complete.
 */
const blockForTheme = (id: string): string =>
    id === DEFAULT_THEME
        ? blockAfter(`:root,\n[data-theme='${id}']`)
        : blockAfter(`[data-theme='${id}'] {`);

const base = readTokens(blockForTheme(DEFAULT_THEME));
const palettes = new Map(
    THEME_IDS.map((id) => [
        id,
        id === DEFAULT_THEME ? base : new Map([...base, ...readTokens(blockForTheme(id))]),
    ]),
);

type Rgb = { r: number; g: number; b: number; a: number };

const parseColor = (value: string): Rgb | null => {
    const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
        const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
        return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
            a: 1,
        };
    }
    const rgb = value.match(/^rgba?\(([^)]+)\)$/i);
    if (rgb) {
        const parts = rgb[1].split(',').map((p) => Number(p.trim()));
        if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
        return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
    }
    return null;
};

const resolve = (tokens: Map<string, string>, name: string): Rgb => {
    const raw = tokens.get(name);
    if (raw === undefined) throw new Error(`token ${name} is not defined`);
    const color = parseColor(raw);
    if (!color) throw new Error(`token ${name} is not a plain color: ${raw}`);
    return color;
};

/** Flatten a translucent color onto an opaque one. */
const over = (top: Rgb, bottom: Rgb): Rgb => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
});

const luminance = ({ r, g, b }: Rgb) => {
    const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (fg: Rgb, bg: Rgb) => {
    const a = luminance(fg);
    const b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/**
 * The pairs the components render together, with the ratio each has to clear.
 *
 * The thresholds are the ones the current palette already meets — the test is
 * a ratchet against regressions, not a redesign. Raising them is a separate,
 * deliberate change to the palette.
 */
const PAIRS: { fg: string; bg: string; min: number }[] = [
    // Body text on the page and on panels.
    { fg: '--text-primary', bg: '--bg-color', min: 4.5 },
    { fg: '--text-primary', bg: '--bg-elevated', min: 4.5 },
    { fg: '--text-secondary', bg: '--bg-elevated', min: 3 },
    // Muted was at 3 here, on the premise that it is incidental text. It is
    // not: 395 call sites, and the ones that matter are 12px figures and 10px
    // labels. Dark measured 4.02 against this ground and 3.46 against a second
    // surface before the palette moved on 2026-09-17.
    { fg: '--text-muted', bg: '--bg-elevated', min: 4.5 },
    // One surface deep - the darkest ground a single token pair can express,
    // and the shape a hovered row with muted metadata takes. --surface-active
    // is deliberately NOT here: light sits at 4.31 on it and the running app
    // produces zero violations of that pair, so holding it would move a
    // palette to satisfy a combination that does not occur.
    { fg: '--text-muted', bg: '--surface-hover', min: 4.5 },
    // A well sunk below the page (a segmented track, a breadcrumb strip, a
    // code block). Here because --bg-inset is the token most likely to be
    // darkened again the next time the light theme wants more separation, and
    // darkening it takes the muted label down with it: the 2026-09-17 pass
    // moved it one step and left this pair at 4.33:1 in the running app.
    // 4.3 is where dark already sits (light is at 4.87) - the usual rule here,
    // that the bar is the palette's current worst rather than a target.
    { fg: '--text-muted', bg: '--bg-inset', min: 4.3 },
    { fg: '--text-primary', bg: '--bg-inset', min: 4.5 },
    // The surfaces are translucent, so they are composited over the page
    // first — this is where `color: white` on `--surface-hover` went wrong.
    { fg: '--text-primary', bg: '--surface-hover', min: 4.5 },
    { fg: '--text-primary', bg: '--surface-active', min: 4.5 },
    // Labels on filled buttons. Every one of these is now AA (4.5:1); the bar
    // was 4 / 3.5 / 3 / 3 / 2.5 while the dark theme still used the Tailwind
    // 500 shades, which are the *light* theme's choice and measured as low as
    // 2.54 with a white label. The palette moved on 2026-09-16 instead of the
    // thresholds staying where the colours happened to land.
    { fg: '--on-solid', bg: '--accent-solid', min: 4.5 },
    { fg: '--on-solid', bg: '--danger-solid', min: 4.5 },
    { fg: '--on-solid', bg: '--info-solid', min: 4.5 },
    { fg: '--on-solid', bg: '--warning-solid', min: 4.5 },
    { fg: '--on-solid', bg: '--success-solid', min: 4.5 },
    // ...and their hover states, added with the hover utilities.
    { fg: '--on-solid', bg: '--danger-solid-hover', min: 4.5 },
    { fg: '--on-solid', bg: '--warning-solid-hover', min: 4.5 },
    /* `--text-on-accent` on `--accent-primary` was here at min 2, and that is
       what let `.ui-primary-action` - the app's main button - ship a white
       label at 2.98:1 in dark. The pair is gone rather than raised, because
       raising it would push `--accent-primary` darker, and that token's other
       job is being the INK on a dark page (#818cf8 on #05060a = 5.26:1).
       A fill uses `--accent-solid`, which the block above holds at 4.5. */
    // A status colour printed on its own wash - which is what a chip is, and
    // the shape almost every status in this UI takes (log actions, service
    // health, benchmark verdicts). Light measured 4.14 / 4.38 for danger and
    // warning before the palette moved on 2026-09-17; dark was already 5.9 and
    // 8.9, because a light ink on a dark wash has far more room to work in.
    { fg: '--danger', bg: '--danger-soft', min: 4.5 },
    { fg: '--warning', bg: '--warning-soft', min: 4.5 },
    { fg: '--success', bg: '--success-soft', min: 4.5 },
    { fg: '--info', bg: '--info-soft', min: 4.5 },
    // The accent has its own ink for this job, because --accent-primary reads
    // dim inside its own tint.
    { fg: '--accent-on-soft', bg: '--accent-soft', min: 4.5 },
];

describe.each([...palettes])('%s theme', (themeName, tokens) => {
    const page = resolve(tokens, '--bg-color');

    it.each(PAIRS)('$fg on $bg reaches $min:1', ({ fg, bg, min }) => {
        const background = over(resolve(tokens, bg), page);
        const foreground = over(resolve(tokens, fg), background);
        const ratio = contrast(foreground, background);
        expect(
            Number(ratio.toFixed(2)),
            `${fg} on ${bg} in ${themeName}`
        ).toBeGreaterThanOrEqual(min);
    });

    it('keeps every filled control visible against the page', () => {
        // WCAG 1.4.11: a control is a non-text element and needs 3:1 against
        // its surroundings. Darkening the fills for the label's sake is what
        // makes this worth asserting -- push one further and the button stops
        // reading as a button.
        for (const fill of ['--accent-solid', '--danger-solid', '--warning-solid', '--success-solid', '--info-solid']) {
            const ratio = contrast(resolve(tokens, fill), page);
            expect(Number(ratio.toFixed(2)), `${fill} on the page in ${themeName}`).toBeGreaterThanOrEqual(3);
        }
    });

    it('defines a distinct hover state for every solid fill that hovers', () => {
        // A missing hover value is how three delete buttons ended up with no
        // hover feedback at all.
        //
        // --accent-solid is not in this list: nothing hovers off it. The
        // primary button is `--accent-primary` + filter: brightness(), and
        // the five other uses are static fills (an avatar gradient, a
        // selected-state chip). It did have an `--accent-solid-hover` for a
        // while, declared in both themes and checked here, with no CSS rule
        // reading it — a hover state that looked handled and was not.
        for (const solid of ['--danger-solid', '--warning-solid']) {
            expect(tokens.has(`${solid}-hover`), `${solid}-hover in ${themeName}`).toBe(true);
            expect(tokens.get(`${solid}-hover`)).not.toBe(tokens.get(solid));
        }
    });
});

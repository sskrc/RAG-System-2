// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MERMAID_COLOR_SOURCES, canvasResolver, mermaidThemeVariables, type ColorResolver } from '../mermaidTheme';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// vitest runs in the package's folder.
const SOURCES = join(process.cwd(), 'src', 'chat', 'ui', 'markdown');

// The colours of a Mermaid chart are the chat's: each is a `--chat-*` as the browser computes it where the chart is, laid
// over the ground behind it and written as `#rrggbb` (mermaid reads strings in a script; it knows neither `var()` nor `color-mix()`).
// The conversion itself (the canvas, `color-mix`) is the browser's and is measured in a browser (examples/check.mjs); here are
// the table, the order things are laid in, and what happens when a part of it cannot be done.

const box = (): HTMLElement => {
    const element = document.createElement('div');
    document.body.append(element);
    return element;
};

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

/** What the browser would say each `var(--chat-x-…)` is, as an app's palette. */
const PALETTE: Record<string, string> = {
    'var(--chat-x-accent-soft)': 'rgba(129, 140, 248, 0.16)',
    'var(--chat-x-text-primary)': 'rgb(248, 250, 252)',
    'var(--chat-x-accent-primary)': 'rgb(129, 140, 248)',
    'var(--chat-x-surface-hover)': 'rgba(255, 255, 255, 0.06)',
    'var(--chat-x-border-strong)': 'rgba(255, 255, 255, 0.2)',
    'var(--chat-x-surface-color)': 'rgba(255, 255, 255, 0.03)',
    'var(--chat-x-border-color)': 'rgba(255, 255, 255, 0.1)',
    'var(--chat-x-text-secondary)': 'rgb(148, 163, 184)',
    'var(--chat-x-warning-soft)': 'rgba(251, 191, 36, 0.14)',
    'var(--chat-x-warning)': 'rgb(251, 191, 36)',
    'var(--chat-x-warning-border)': 'rgba(251, 191, 36, 0.35)',
};
const computed = (_box: HTMLElement, value: string) => PALETTE[value] ?? null;

/** Lays colours over each other the way a canvas does: `#rrggbb`, `rgb()` and `rgba()` only, here. Null for anything that is not opaque in the end. */
const layer: ColorResolver = (colors) => {
    let channels = [0, 0, 0];
    let alpha = 0;
    for (const color of colors) {
        const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(color);
        const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
        const parsed = hex ? [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16), 1] : rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)] : null;
        if (parsed === null) return null;
        const top = parsed[3];
        const outAlpha = top + alpha * (1 - top);
        channels = outAlpha === 0 ? channels : channels.map((under, index) => Math.round((parsed[index] * top + under * alpha * (1 - top)) / outAlpha));
        alpha = outAlpha;
    }
    if (Math.abs(alpha - 1) > 1e-6) return null;
    return `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
};

const ground = (element: HTMLElement, color: string) => {
    element.style.backgroundColor = color;
};

describe('the variables given to mermaid', () => {
    it('has every colour from a `--chat-*` of the chat, by the table, as an opaque #rrggbb; and the font and size that are not colours', () => {
        const element = box();
        ground(element, 'rgb(13, 15, 22)');
        const variables = mermaidThemeVariables(element, layer, computed);
        for (const name of Object.keys(MERMAID_COLOR_SOURCES)) expect(variables[name], name).toMatch(/^#[0-9a-f]{6}$/);
        expect(variables.fontSize).toBe('14px');
        expect(String(variables.fontFamily)).toContain('Inter');
        expect(variables.background).toBe('transparent');
        // The text is the primary text exactly (an opaque colour is itself).
        expect(variables.primaryTextColor).toBe('#f8fafc');
        expect(variables.lineColor).toBe('#94a3b8');
    });

    it('takes a wash as it looks over the ground behind the chart, not as the wash alone', () => {
        const element = box();
        ground(element, 'rgb(13, 15, 22)');
        const dark = mermaidThemeVariables(element, layer, computed).primaryColor;
        ground(element, 'rgb(255, 255, 255)');
        const light = mermaidThemeVariables(element, layer, computed).primaryColor;
        expect(dark).not.toBe(light);
    });

    it('lays the grounds in order, from the document down to the chart\'s own box', () => {
        const outer = box();
        ground(outer, 'rgb(0, 0, 0)');
        const inner = document.createElement('div');
        ground(inner, 'rgba(255, 255, 255, 0.5)');
        outer.append(inner);
        const seen: string[][] = [];
        mermaidThemeVariables(inner, (colors) => { seen.push([...colors]); return layer(colors); }, computed);
        // (The document's own clear grounds come first and add nothing.)
        expect(seen[0].slice(-2)).toEqual(['rgb(0, 0, 0)', 'rgba(255, 255, 255, 0.5)']);
    });

    it('says whether it is a dark ground by the ground, not by a theme', () => {
        const element = box();
        ground(element, 'rgb(13, 15, 22)');
        expect(mermaidThemeVariables(element, layer, computed).darkMode).toBe(true);
        ground(element, 'rgb(250, 250, 255)');
        expect(mermaidThemeVariables(element, layer, computed).darkMode).toBe(false);
    });

    it('draws a colour the page does not give in mermaid\'s own theme: it is left out, not written for the page', () => {
        const element = box();
        ground(element, 'rgb(13, 15, 22)');
        const partial = (_box: HTMLElement, value: string) => (value === 'var(--chat-x-text-primary)' ? null : PALETTE[value] ?? null);
        const variables = mermaidThemeVariables(element, layer, partial);
        expect('textColor' in variables).toBe(false);
        expect('primaryTextColor' in variables).toBe(false);
        expect(variables.lineColor).toBe('#94a3b8');
    });

    it('leaves out a colour the canvas could not make of what the browser said (it is not written as the CSS it came from)', () => {
        const element = box();
        ground(element, 'rgb(13, 15, 22)');
        const refusing: ColorResolver = (colors) => (colors.length === 2 && colors[1] === 'rgb(148, 163, 184)' ? null : layer(colors));
        const variables = mermaidThemeVariables(element, refusing, computed);
        expect('lineColor' in variables).toBe(false);
        expect(variables.textColor).toBe('#f8fafc');
        expect(Object.values(variables).every((value) => typeof value !== 'string' || !/var\(/.test(value))).toBe(true);
    });

    it('is the fixed part only, with no canvas or no opaque ground to read the chart against', () => {
        const element = box();
        expect(Object.keys(mermaidThemeVariables(element, () => null, computed)).sort()).toEqual(['background', 'fontFamily', 'fontSize']);
        // No ground at all: nothing is opaque under it (`getComputedStyle` of an element in jsdom with no background).
        expect(Object.keys(mermaidThemeVariables(element, layer, computed)).sort()).toEqual(['background', 'fontFamily', 'fontSize']);
    });

    it('names only `--chat-*` colours, and writes no colour of its own', () => {
        for (const source of Object.values(MERMAID_COLOR_SOURCES)) expect(source).toMatch(/^var\(--chat-[a-z-]+\)$/);
        const text = readFileSync(join(SOURCES, 'mermaidTheme.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        // No colour written as a string or a function: the `#` of a template (`#${hex2(red)}`) is the one the conversion makes.
        expect(text.replace(/`#\$\{/g, '`')).not.toMatch(/['"`]#[0-9a-fA-F]{3,8}['"`]|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/);
    });
});

describe('the canvas as a resolver', () => {
    /** A one-pixel canvas of the shape the browser has: `fillStyle` takes a colour it can parse and keeps the last one if it cannot. */
    const fakeCanvas = () => {
        let pixel = [0, 0, 0, 0];
        let style = '#000000';
        const parse = (value: string): number[] | null => {
            const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
            if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16), 1];
            const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
            if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4] ?? 1)];
            const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(value);
            if (srgb) return [Math.round(Number(srgb[1]) * 255), Math.round(Number(srgb[2]) * 255), Math.round(Number(srgb[3]) * 255), Number(srgb[4] ?? 1)];
            return null;
        };
        const context = {
            get fillStyle() { return style; },
            set fillStyle(value: string) { if (parse(value)) style = value; },
            clearRect() { pixel = [0, 0, 0, 0]; },
            fillRect() {
                const [r, g, b, a] = parse(style)!;
                const [pr, pg, pb, pa] = [pixel[0], pixel[1], pixel[2], pixel[3] / 255];
                const outA = a + pa * (1 - a);
                const mix = (top: number, under: number) => (outA === 0 ? 0 : Math.round((top * a + under * pa * (1 - a)) / outA));
                pixel = [mix(r, pr), mix(g, pg), mix(b, pb), Math.round(outA * 255)];
            },
            getImageData: () => ({ data: Uint8ClampedArray.from(pixel) }),
        };
        return context;
    };
    const installCanvas = (context: unknown) => {
        vi.resetModules();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never);
    };

    it('lays colours over each other, the first at the bottom, and answers `#rrggbb`', async () => {
        installCanvas(fakeCanvas());
        const { canvasResolver: fresh } = await import('../mermaidTheme');
        expect(fresh(['rgb(0, 0, 0)', 'rgba(255, 255, 255, 0.5)'])).toBe('#808080');
        expect(fresh(['rgb(10, 20, 30)'])).toBe('#0a141e');
        // A colour in a space of its own (color-mix computes to `color(srgb …)`).
        expect(fresh(['rgb(0, 0, 0)', 'color(srgb 1 1 1 / 0.5)'])).toBe('#808080');
    });

    it('says nothing for what it cannot paint: no colour it could read, a ground that is not opaque, and no canvas', async () => {
        installCanvas(fakeCanvas());
        const { canvasResolver: fresh } = await import('../mermaidTheme');
        expect(fresh(['not a colour'])).toBeNull();
        expect(fresh(['rgba(255, 255, 255, 0.5)'])).toBeNull();
        expect(fresh([])).toBeNull();
        installCanvas(null);
        const { canvasResolver: none } = await import('../mermaidTheme');
        expect(none(['rgb(0, 0, 0)'])).toBeNull();
    });

    it('is a function of the module (jsdom has no canvas: it gives nothing there, and does not throw)', () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => null) as never);
        expect(() => canvasResolver(['rgb(0, 0, 0)'])).not.toThrow();
    });
});

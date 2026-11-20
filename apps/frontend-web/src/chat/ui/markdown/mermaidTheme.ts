import type { MermaidThemeVariables } from './mermaidFrame/protocol';

/**
 * The colours a Mermaid chart is drawn in, taken from the chat's own (`--chat-x-*`, the scope's names for the app's `--chat-*`).
 *
 * Mermaid lays the chart out in a script, in a frame of the host's (mermaidFrameClient.ts),
 * and reads its colours there as strings: `var(--chat-x-text-primary)` arrives as the
 * text of a variable, and `color-mix()` is not a colour it knows. So the chat resolves
 * each colour here first, as the browser draws it where the chart will be (the computed
 * `color` of a probe element in the chart's box), and has the canvas turn that into
 * the `#rrggbb` mermaid reads (the canvas takes `rgb()`, `color(srgb …)`, `lab()` and
 * the rest, whatever space the app wrote its colour in, and puts it inside sRGB). A colour
 * with an alpha (the soft washes) is laid over the ground behind the chart first, so the
 * chart's fills are the ones the reader sees there (a ground that is not opaque all the way
 * up gives no colours at all, below).
 *
 * Nothing is written here as a colour. A colour that cannot be resolved (no canvas) is left
 * out, and mermaid draws that one in its own `base` theme: a chart that is plain and legible,
 * not one in a palette the app did not give. What each part of a chart is drawn from is
 * the table below, as `--chat-x-*` names.
 */

/** mermaid's theme variable -> the chat's colour it is drawn in. */
export const MERMAID_COLOR_SOURCES: Readonly<Record<string, string>> = {
    primaryColor: 'var(--chat-x-accent-soft)',
    primaryTextColor: 'var(--chat-x-text-primary)',
    primaryBorderColor: 'var(--chat-x-accent-primary)',
    secondaryColor: 'var(--chat-x-surface-hover)',
    secondaryTextColor: 'var(--chat-x-text-primary)',
    secondaryBorderColor: 'var(--chat-x-border-strong)',
    tertiaryColor: 'var(--chat-x-surface-color)',
    tertiaryTextColor: 'var(--chat-x-text-primary)',
    tertiaryBorderColor: 'var(--chat-x-border-color)',
    lineColor: 'var(--chat-x-text-secondary)',
    textColor: 'var(--chat-x-text-primary)',
    noteBkgColor: 'var(--chat-x-warning-soft)',
    noteTextColor: 'var(--chat-x-warning)',
    noteBorderColor: 'var(--chat-x-warning-border)',
};

const MERMAID_FONT_FAMILY = "'Inter', 'Helvetica Neue', Arial, sans-serif";

/** What does not come from a colour: the transparent ground, the font and the size. Mermaid reads the size in JS to lay the chart out, and a `var()` arrives as NaN. */
const FIXED_VARIABLES = {
    background: 'transparent',
    fontFamily: MERMAID_FONT_FAMILY,
    // off-scale: mermaid reads the size in JS to lay the chart out, and a `var()` arrives as NaN
    fontSize: '14px',
} as const;

/** How a colour string becomes an opaque `#rrggbb` over a ground (the ground first, then the colour on it). `null`: it cannot be done here. */
export type ColorResolver = (colors: readonly string[]) => string | null;

const hex2 = (value: number): string => value.toString(16).padStart(2, '0');

/** Two colours that are no colour of anyone's: what `fillStyle` is set to before a value is tried, to tell one it took from one it did not. Made, not written. */
const PROBE_MARKERS = ['1', '2'].map((digit) => `#${digit.repeat(6)}`);

let canvas: CanvasRenderingContext2D | null | undefined;

const sharedCanvas = (): CanvasRenderingContext2D | null => {
    if (canvas !== undefined) return canvas;
    try {
        const element = document.createElement('canvas');
        element.width = 1;
        element.height = 1;
        canvas = element.getContext('2d', { willReadFrequently: true });
    } catch {
        canvas = null;
    }
    return canvas;
};

/**
 * Lays `colors` over each other (the first is the bottom) on one pixel and says what comes out, as `#rrggbb`.
 * A string the canvas does not take is skipped, not read as the last colour it held.
 */
export const canvasResolver: ColorResolver = (colors) => {
    const context = sharedCanvas();
    if (context === null) return null;
    try {
        context.clearRect(0, 0, 1, 1);
        // The canvas starts clear, and `source-over` on clear leaves the colour as it is: an alpha stays an alpha
        // unless something opaque is under it, which is what the first of `colors` is.
        let painted = false;
        for (const color of colors) {
            // A value the canvas cannot parse leaves `fillStyle` as it was: two different markers say which happened.
            const [first, second] = [PROBE_MARKERS[0], PROBE_MARKERS[1]].map((marker) => {
                context.fillStyle = marker;
                context.fillStyle = color;
                return context.fillStyle;
            });
            if (first !== second) continue;
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            painted = true;
        }
        if (!painted) return null;
        const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
        // What is left is read as a colour of a fill only if it is opaque: a ground that is not (the page is clear all the way
        // up) says nothing of what the reader sees, and a chart is not drawn in a guess.
        if (alpha !== 255) return null;
        return `#${hex2(red)}${hex2(green)}${hex2(blue)}`;
    } catch {
        return null;
    }
};

/** The colour a CSS value is as the browser computes it where `box` is (a probe element in it, so `var()` and `color-mix()` are as the chat's own sheet resolves them). */
const computedColor = (box: HTMLElement, value: string): string | null => {
    const probe = box.ownerDocument.createElement('span');
    probe.style.display = 'none';
    box.append(probe);
    try {
        probe.style.color = value;
        // A value the browser does not take leaves `color` unset, and the probe inherits the box's: the same string, which is no answer.
        if (probe.style.color === '') return null;
        return getComputedStyle(probe).color || null;
    } finally {
        probe.remove();
    }
};

/** The backgrounds from the document down to `box`, as the browser computes them (the document's first): what the chart is drawn over. */
const groundsBehind = (box: HTMLElement): string[] => {
    const grounds: string[] = [];
    for (let at: HTMLElement | null = box; at !== null; at = at.parentElement) {
        // A clear one is kept: laid on the canvas it adds nothing, and there is no need to say what a clear colour is called.
        const background = getComputedStyle(at).backgroundColor;
        if (background) grounds.unshift(background);
    }
    return grounds;
};

/** Whether `#rrggbb` is a dark colour (by relative luminance): which way round the chart's own palette goes. */
const isDarkHex = (hex: string): boolean => {
    const channel = (at: number) => {
        const value = parseInt(hex.slice(at, at + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) < 0.18;
};

/**
 * What mermaid is given as `themeVariables` for a chart drawn in `box`. `darkMode` is whether the ground
 * the chart is on is dark (read off the ground, not asked of a theme: the same here and in a card drawn outside `AIChat`).
 * Without a canvas (`resolve` gives nothing) it is the fixed part only.
 */
export const mermaidThemeVariables = (
    box: HTMLElement,
    resolve: ColorResolver = canvasResolver,
    computed: (box: HTMLElement, value: string) => string | null = computedColor,
): MermaidThemeVariables => {
    const variables: MermaidThemeVariables = { ...FIXED_VARIABLES };
    // Laid in order, the grounds are what is behind the chart; with none opaque there is no ground to read the chart against.
    const ground = resolve(groundsBehind(box));
    if (ground === null) return variables;
    variables.darkMode = isDarkHex(ground);
    for (const [name, source] of Object.entries(MERMAID_COLOR_SOURCES)) {
        const color = computed(box, source);
        if (color === null) continue;
        const resolved = resolve([ground, color]);
        if (resolved !== null) variables[name] = resolved;
    }
    return variables;
};

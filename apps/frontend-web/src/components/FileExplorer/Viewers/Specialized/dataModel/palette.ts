/**
 * The colors a tldraw drawing names (`color: "light-green"`). They are the
 * drawing's own ink, shown on a light page whatever the theme is.
 */
const TLDRAW_INK: Record<string, string> = {
    black: '#1d1d1d',
    grey: '#adb5bd',
    'light-violet': '#e085f4',
    violet: '#ae3ec9',
    blue: '#4465e9',
    'light-blue': '#4ba1f2',
    yellow: '#f1ac4b',
    orange: '#e16919',
    green: '#099268',
    'light-green': '#4cb05e',
    'light-red': '#f87777',
    red: '#e03131',
    white: '#ffffff',
};

const FALLBACK_INK = { text: TLDRAW_INK.black, note: TLDRAW_INK.yellow, muted: TLDRAW_INK.grey };

/** The ink a tldraw color name stands for; a missing or unknown name takes the role's own (text, note, or muted lines). */
export function tldrawInk(name: string, role: keyof typeof FALLBACK_INK = 'text'): string {
    return TLDRAW_INK[name] ?? FALLBACK_INK[role];
}

/** tldraw v1's color names, and the color of the current format each one is drawn as. */
export const TLDRAW_V1_COLOR: Record<string, string> = {
    white: 'white', lightGray: 'grey', gray: 'grey', black: 'black', green: 'green', cyan: 'light-blue',
    blue: 'blue', indigo: 'violet', violet: 'light-violet', red: 'red', orange: 'orange', yellow: 'yellow',
};

/** The page under a tinted fill (a note, a filled shape), so it hides what lies below. */
export const TLDRAW_PAPER = '#ffffff';

/** UML diagram ink for Graphviz (node outline, fill of a header, edge). The pane around it follows the theme. */
export const UML_INK = {
    stroke: '#5b6470',
    header: '#e8eef7',
    body: '#ffffff',
    text: '#1d1d1d',
    edge: '#5b6470',
};

/** The line colors of a plot of several series (MATLAB variables), cycled. */
export const PLOT_INK = ['#4465e9', '#e16919', '#099268', '#ae3ec9', '#e03131', '#4ba1f2', '#f1ac4b', '#7a8591'];

/** Heat map ramp: a value in 0..1 to red, green, blue bytes (dark blue through teal to yellow). */
export function rampRgb(t: number): [number, number, number] {
    const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
    const stops: [number, number, number][] = [[24, 32, 110], [30, 120, 160], [40, 170, 130], [240, 220, 70]];
    const p = x * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(p));
    const f = p - i;
    return [0, 1, 2].map(k => Math.round(stops[i][k] + (stops[i + 1][k] - stops[i][k]) * f)) as [number, number, number];
}

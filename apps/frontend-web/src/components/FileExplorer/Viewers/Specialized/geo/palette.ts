// The colours the extra geo views draw their data in. They are CONTENT (a curve
// or a surface is told apart by its colour, not by the theme), so they are
// fixed across themes, like GeoMapPreview's FEATURE_COLORS.
import type { ColorStop } from './dem';

/** One per chart curve, in the order the series come. */
export const SERIES_COLORS = ['#60a5fa', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#22d3ee'] as const;

/** One per feature in the plan (a map without a basemap). */
export const PLAN_COLORS = ['#60a5fa', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#22d3ee'] as const;

/** Hypsometric tint of a DEM, low to high: [position 0-1, r, g, b]. */
export const DEM_RAMP: readonly ColorStop[] = [
    [0, 38, 110, 80],
    [0.2, 96, 160, 80],
    [0.45, 222, 214, 120],
    [0.7, 170, 118, 72],
    [0.9, 140, 112, 100],
    [1, 250, 250, 250],
];

/** The ramp as a CSS gradient for the legend bar. */
export const demRampCss = (): string =>
    `linear-gradient(to top, ${DEM_RAMP.map(s => `rgb(${s[1]}, ${s[2]}, ${s[3]}) ${Math.round(s[0] * 100)}%`).join(', ')})`;

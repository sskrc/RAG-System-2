/**
 * Colours of the signal-plot viewer's data.
 *
 * Drawing data, not chrome: these sit on the fixed `STAGE.ground`, so they are
 * picked once for a near-black ground and do not follow the theme. Grid lines
 * and axis text come from `STAGE`.
 */

/** Line colours, in the order series are numbered. */
const SERIES_COLORS: readonly string[] = [
    '#60a5fa', '#f87171', '#34d399', '#fbbf24', '#c084fc', '#22d3ee',
    '#fb923c', '#f472b6', '#a3e635', '#93c5fd', '#fca5a5', '#e5e7eb',
];

export const seriesColor = (i: number): string => SERIES_COLORS[((i % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length];

/** Sanger traces, by nucleotide (the convention of the sequencers' own software). */
export const BASE_COLORS: Readonly<Record<string, string>> = {
    A: '#4ade80',
    C: '#60a5fa',
    G: '#e5e7eb',
    T: '#f87171',
    N: '#a1a1aa',
};
export const baseColor = (b: string): string => BASE_COLORS[b.toUpperCase()] ?? BASE_COLORS.N;

/** Quality bars under the base calls: high, middle, low. */
export const QUAL_HIGH = '#4ade80';
export const QUAL_MID = '#fbbf24';
export const QUAL_LOW = '#f87171';

/** Peak markers and the hover cursor. */
export const PEAK_COLOR = '#ffb347';
export const CURSOR_COLOR = '#8ab4ff';

/** Cytometry density, sparse to dense (blue, green, yellow, red). */
export const DENSITY_RAMP: readonly string[] = [
    '#3b4cc0', '#3f6be0', '#3f8ff0', '#35b0e0', '#2ec4b6', '#3cd18f', '#6fdb5d', '#a6e04a',
    '#d5e043', '#f3d23c', '#f9ae3a', '#f98638', '#f45f37', '#e03a35',
];
export const HISTOGRAM_FILL = 'rgba(96, 165, 250, 0.35)';
export const HISTOGRAM_LINE = '#60a5fa';

/** Seismic section: negative, zero, positive (blue, white, red); and grey. */
export const SEISMIC_NEG: readonly [number, number, number] = [40, 90, 200];
export const SEISMIC_MID: readonly [number, number, number] = [245, 245, 245];
export const SEISMIC_POS: readonly [number, number, number] = [200, 40, 40];
export const WIGGLE_LINE = '#d6deeb';
export const WIGGLE_FILL = '#8ab4ff';

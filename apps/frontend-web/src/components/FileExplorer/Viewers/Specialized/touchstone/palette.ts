// Trace colours of the Touchstone plots.
//
// These are data, not chrome: each colour names one Sij trace, and the same
// trace keeps the same colour in the magnitude, phase, Smith and delay plots,
// the parameter matrix and the hover readout. The plots are drawn on the fixed
// media stage (STAGE.ground), so the set is tuned for a near-black ground and
// does not follow the theme.

const TRACE = [
    '#60a5fa', // blue
    '#f87171', // red
    '#34d399', // green
    '#fbbf24', // amber
    '#c084fc', // violet
    '#22d3ee', // cyan
    '#fb923c', // orange
    '#f472b6', // pink
    '#a3e635', // lime
    '#93c5fd', // light blue
    '#fca5a5', // light red
    '#e5e7eb', // near white
] as const;

const DASHES: readonly number[][] = [[], [6, 4], [2, 3], [8, 3, 2, 3], [12, 4], [2, 7]];

/**
 * Colour and dash for the trace at matrix position (i, j) of an n-port.
 * Past twelve traces the colours repeat with a dash so neighbours stay apart.
 */
export function traceStyle(i: number, j: number, n: number): { color: string; dash: number[] } {
    const idx = i * n + j;
    const color = TRACE[idx % TRACE.length];
    const cycle = Math.floor(idx / TRACE.length);
    return { color, dash: DASHES[cycle % DASHES.length] };
}

/** The two stability traces (K, |Δ|) and the unity reference line they are read against. */
export const STABILITY = { k: '#60a5fa', delta: '#fbbf24', mu: '#34d399', unity: '#f87171' } as const;

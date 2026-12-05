/**
 * Drawing data for the audio viewers, on the fixed `STAGE.ground`: waveform, loop band,
 * playhead, decay and response curves, annotation tiers and the feature heat map. Grid lines
 * and axis text come from `STAGE`.
 */

export const WAVE_COLOR = '#7fd4ff';
export const WAVE_CENTRE = 'rgba(208, 208, 224, 0.18)';
export const LOOP_BAND = 'rgba(255, 209, 102, 0.14)';
export const LOOP_EDGE = '#ffd166';
export const PLAYHEAD_COLOR = '#ff7b7b';

export const EDC_COLOR = '#9fe0cf';
export const SPECTRUM_COLOR = '#b9f18c';

/** One colour per tier, cycled. */
export const TIER_COLORS = ['#7fd4ff', '#b9f18c', '#ffd166', '#f4a3ff', '#ff9f7a', '#9fe0cf'] as const;
export const ACTIVE_BAND = 'rgba(255, 209, 102, 0.28)';

/** Low to high: dark blue, teal, green, yellow (a viridis-like ramp), as RGB triples. */
const HEAT_STOPS: readonly (readonly [number, number, number])[] = [
    [68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37],
];

/** A colour on the ramp for `v` in [0, 1]. */
export function heatColor(v: number): string {
    const x = Math.min(1, Math.max(0, v)) * (HEAT_STOPS.length - 1);
    const i = Math.min(HEAT_STOPS.length - 2, Math.floor(x));
    const f = x - i;
    const a = HEAT_STOPS[i], b = HEAT_STOPS[i + 1];
    return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)}, ${Math.round(a[1] + (b[1] - a[1]) * f)}, ${Math.round(a[2] + (b[2] - a[2]) * f)})`;
}

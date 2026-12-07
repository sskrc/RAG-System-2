/**
 * The colours the HDF5 plots paint with: trace hues and the heat-map ramp. They are drawing data on the
 * fixed `STAGE.ground`, so they do not follow the theme (grid lines and axis text come from `STAGE`).
 */

export const TRACE_COLORS: readonly string[] = ['#7fd4ff', '#ffd166', '#b9f18c', '#ff7b7b', '#f4a3ff', '#9fe0cf', '#ffb347', '#a5b4fc'];

/** A viridis-like ramp, dark to light, as [r, g, b] stops. */
export const HEAT_STOPS: ReadonlyArray<readonly [number, number, number]> = [
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
];

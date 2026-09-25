// The colours the NIfTI viewer draws the DATA with: intensity colormaps and
// the crosshair / side-letter ink painted into the slice canvases. They are
// part of the picture on a fixed media stage, so they do not follow the theme.

export type ColormapName = 'grayscale' | 'hot' | 'viridis';

export const COLORMAPS: readonly ColormapName[] = ['grayscale', 'hot', 'viridis'];

/** matplotlib's viridis, sampled at 9 evenly spaced stops. */
const VIRIDIS_STOPS = [
    '#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c',
    '#28ae80', '#5ec962', '#addc30', '#fde725',
];

/** Crosshair lines across the three panes. */
export const CROSSHAIR = 'rgba(74, 222, 128, 0.8)';
/** Side letters (R/L, A/P, S/I) and their halo, readable on any intensity. */
export const LABEL_INK = '#fde047';
export const LABEL_HALO = 'rgba(0, 0, 0, 0.75)';

const hex = (s: string): [number, number, number] => [
    parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16),
];

/** 256-entry RGB lookup table, flat [r0 g0 b0 r1 ...]. */
export function buildLut(name: ColormapName): Uint8Array {
    const lut = new Uint8Array(256 * 3);
    const stops = name === 'viridis' ? VIRIDIS_STOPS.map(hex) : null;
    for (let i = 0; i < 256; i++) {
        const x = i / 255;
        let r: number, g: number, b: number;
        if (name === 'hot') {
            r = Math.min(1, x * 3); g = Math.min(1, Math.max(0, x * 3 - 1)); b = Math.min(1, Math.max(0, x * 3 - 2));
            r *= 255; g *= 255; b *= 255;
        } else if (stops) {
            const f = x * (stops.length - 1);
            const k = Math.min(stops.length - 2, Math.floor(f));
            const u = f - k;
            r = stops[k][0] + (stops[k + 1][0] - stops[k][0]) * u;
            g = stops[k][1] + (stops[k + 1][1] - stops[k][1]) * u;
            b = stops[k][2] + (stops[k + 1][2] - stops[k][2]) * u;
        } else {
            r = g = b = i;
        }
        lut[i * 3] = Math.round(r); lut[i * 3 + 1] = Math.round(g); lut[i * 3 + 2] = Math.round(b);
    }
    return lut;
}

/** CSS gradient of a colormap, for the legend swatch in the panel. */
export function lutGradient(name: ColormapName): string {
    const lut = buildLut(name);
    const parts: string[] = [];
    for (let i = 0; i <= 8; i++) {
        const k = Math.round((i / 8) * 255) * 3;
        parts.push(`rgb(${lut[k]}, ${lut[k + 1]}, ${lut[k + 2]}) ${(i / 8) * 100}%`);
    }
    return `linear-gradient(to right, ${parts.join(', ')})`;
}

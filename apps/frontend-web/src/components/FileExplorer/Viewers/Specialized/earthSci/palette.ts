// The colours the earth-science viewer draws its data in: a colour ramp for
// gridded fields and point heights, and the colours of the ASPRS point classes.
// They are CONTENT (a value is told from the next by its colour, not by the
// theme), so they are fixed across themes.

type Rgb = readonly [number, number, number];

/** Low to high, evenly spaced (a perceptual ramp, dark purple to yellow). */
const RAMP: readonly Rgb[] = [
    [68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142],
    [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37],
];

/** The ramp colour at `t` in 0-1. */
export const rampColor = (t: number): Rgb => {
    const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
    const i = Math.min(RAMP.length - 2, Math.floor(x));
    const f = x - i;
    const a = RAMP[i]; const b = RAMP[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
};

/** The ramp as a CSS gradient, low at the bottom, for the legend bar. */
export const rampCss = (): string => `linear-gradient(to top, ${RAMP.map((c, i) => `rgb(${c[0]}, ${c[1]}, ${c[2]}) ${Math.round((i / (RAMP.length - 1)) * 100)}%`).join(', ')})`;

const CLASS_RGB: Record<number, Rgb> = {
    0: [150, 150, 150], 1: [190, 190, 190], 2: [160, 110, 60], 3: [150, 210, 110], 4: [80, 180, 70], 5: [20, 120, 50],
    6: [230, 90, 80], 7: [255, 0, 255], 9: [60, 120, 230], 10: [90, 90, 90], 11: [120, 120, 130], 12: [240, 220, 120],
    13: [255, 160, 0], 14: [255, 200, 60], 15: [200, 120, 200], 17: [200, 160, 120], 18: [255, 60, 160],
};
/** The colour of an ASPRS class code; codes with no entry share one. */
export const classColor = (code: number): Rgb => CLASS_RGB[code] ?? [210, 170, 255];

/** A colour a document names itself (an ArcGIS symbol, a QGIS fill), as a CSS value. */
export const rgbCss = (r: number, g: number, b: number): string => `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;

// Colormaps for FITS images. These colours ARE the data display (value ->
// colour), so they are fixed across themes and live in this one module.
//
// viridis / inferno are matplotlib's, sampled at 11 stops and interpolated;
// heat is ds9's piecewise-linear ramp.

export type ColormapId = 'grayscale' | 'inferno' | 'viridis' | 'heat';
export const COLORMAPS: ColormapId[] = ['grayscale', 'inferno', 'viridis', 'heat'];

const VIRIDIS = ['#440154', '#482475', '#414487', '#355f8d', '#2a788e', '#21918c', '#22a884', '#44bf70', '#7ad151', '#bddf26', '#fde725'];
const INFERNO = ['#000004', '#160b39', '#420a68', '#6a176e', '#932667', '#bc3754', '#dd513a', '#f37819', '#fca50a', '#f6d746', '#fcffa4'];

const hex = (h: string): [number, number, number] =>
    [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function fromStops(stops: string[]): Uint8Array {
    const rgb = stops.map(hex);
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
        const p = (i / 255) * (rgb.length - 1);
        const a = Math.min(rgb.length - 2, Math.floor(p));
        const f = p - a;
        for (let c = 0; c < 3; c++) lut[i * 3 + c] = Math.round(rgb[a][c] * (1 - f) + rgb[a + 1][c] * f);
    }
    return lut;
}

/** Piecewise-linear channel through (x, y) points, x ascending in 0..1. */
const ramp = (pts: [number, number][], t: number): number => {
    for (let i = 1; i < pts.length; i++) {
        if (t <= pts[i][0]) {
            const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
            return x1 > x0 ? y0 + ((t - x0) / (x1 - x0)) * (y1 - y0) : y1;
        }
    }
    return pts[pts.length - 1][1];
};

function heat(): Uint8Array {
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
        const t = i / 255;
        lut[i * 3] = Math.round(255 * ramp([[0, 0], [0.34, 1], [1, 1]], t));
        lut[i * 3 + 1] = Math.round(255 * ramp([[0, 0], [1, 1]], t));
        lut[i * 3 + 2] = Math.round(255 * ramp([[0, 0], [0.65, 0], [0.98, 1], [1, 1]], t));
    }
    return lut;
}

function gray(): Uint8Array {
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) lut[i * 3] = lut[i * 3 + 1] = lut[i * 3 + 2] = i;
    return lut;
}

const cache = new Map<ColormapId, Uint8Array>();

/** 256 RGB triples. */
export function colormapLut(id: ColormapId): Uint8Array {
    let lut = cache.get(id);
    if (!lut) {
        lut = id === 'viridis' ? fromStops(VIRIDIS) : id === 'inferno' ? fromStops(INFERNO) : id === 'heat' ? heat() : gray();
        cache.set(id, lut);
    }
    return lut;
}

/** CSS gradient of a colormap, for the swatch in the picker. */
export function colormapGradient(id: ColormapId, invert = false): string {
    const lut = colormapLut(id);
    const stops: string[] = [];
    for (let k = 0; k <= 8; k++) {
        const i = Math.round((k / 8) * 255);
        const j = invert ? 255 - i : i;
        stops.push(`rgb(${lut[j * 3]}, ${lut[j * 3 + 1]}, ${lut[j * 3 + 2]})`);
    }
    return `linear-gradient(to right, ${stops.join(', ')})`;
}

// Colour arithmetic for the swatch viewer. The colours themselves come from the file.

export type Rgb = [number, number, number];

const clamp255 = (v: number) => Math.min(255, Math.max(0, Math.round(v)));

export const toHex = (rgb: Rgb): string => `#${rgb.map((v) => clamp255(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const gammaEncode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const gammaDecode = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** CIE L*a*b* (D50, as Photoshop and ASE store it) to sRGB. */
export const labToRgb = (L: number, a: number, b: number): Rgb => {
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
    const inv = (f: number) => (f ** 3 > 0.008856 ? f ** 3 : (f - 16 / 116) / 7.787);
    const X = 0.9642 * inv(fx), Y = inv(fy), Z = 0.8249 * inv(fz);
    const r = 3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z;
    const g = -0.9787684 * X + 1.9161415 * Y + 0.033454 * Z;
    const bl = 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z;
    return [gammaEncode(r) * 255, gammaEncode(g) * 255, gammaEncode(bl) * 255].map((v) => Math.min(255, Math.max(0, v))) as Rgb;
};

export const rgbToLab = ([r, g, b]: Rgb): [number, number, number] => {
    const lr = gammaDecode(r / 255), lg = gammaDecode(g / 255), lb = gammaDecode(b / 255);
    const X = (0.4360747 * lr + 0.3850649 * lg + 0.1430804 * lb) / 0.9642;
    const Y = 0.2225045 * lr + 0.7168786 * lg + 0.0606169 * lb;
    const Z = (0.0139322 * lr + 0.0971045 * lg + 0.7141733 * lb) / 0.8249;
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};

/** The plain device conversion (no profile), as a swatch panel shows it. */
export const cmykToRgb = (c: number, m: number, y: number, k: number): Rgb =>
    [255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)];

export const rgbToCmyk = ([r, g, b]: Rgb): [number, number, number, number] => {
    const k = 1 - Math.max(r, g, b) / 255;
    if (k >= 1) return [0, 0, 0, 1];
    return [1 - r / 255 / (1 - k), 1 - g / 255 / (1 - k), 1 - b / 255 / (1 - k), k];
};

/** h in degrees, s and v in 0..1. */
export const hsbToRgb = (h: number, s: number, v: number): Rgb => {
    const f = (n: number) => {
        const k = (n + h / 60) % 6;
        return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
    };
    return [f(5), f(3), f(1)];
};

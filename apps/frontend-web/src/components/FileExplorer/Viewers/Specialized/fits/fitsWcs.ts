// Celestial WCS for the cursor readout: the gnomonic (TAN) projection only,
// which is what the overwhelming majority of optical images carry.
//
// FITS pixel coordinates are 1-based with the pixel CENTRE at the integer, so
// the 0-based array pixel (x, y) is at p = (x + 1, y + 1). The linear part is
// taken from CDi_j, else PCi_j * CDELTi, else CDELTi with CROTA2 (Greisen &
// Calabretta 2002, paper II §6). Distortion terms (-SIP, TPV) are ignored, so
// the readout is the undistorted solution; the viewer says so.

import { hduNumber, hduString, type FitsHdu } from './fitsParser';

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export interface TanWcs {
    /** 0 if axis 1 is longitude (RA---TAN), 1 if axis 2 is. */
    lonAxis: 0 | 1;
    crpix: [number, number];
    /** Reference point in degrees: [lon, lat]. */
    crval: [number, number];
    /** Pixel offset -> intermediate world (degrees), per FITS axis order. */
    cd: [[number, number], [number, number]];
    inv: [[number, number], [number, number]];
    /** 'RA' / 'GLON' / 'ELON' ... */
    lonName: string;
    latName: string;
    /** CTYPE suffix beyond TAN (e.g. 'SIP'); shown as a caveat. */
    distortion: string;
    radesys: string;
}

const LON_LAT: Record<string, string> = { RA: 'DEC', GLON: 'GLAT', ELON: 'ELAT', SLON: 'SLAT', HPLN: 'HPLT' };

export function parseTanWcs(h: FitsHdu): TanWcs | null {
    const c1 = hduString(h, 'CTYPE1').toUpperCase();
    const c2 = hduString(h, 'CTYPE2').toUpperCase();
    const split = (c: string) => {
        const m = /^([A-Z]{1,4})-*-(TAN)(?:-(\w+))?$/.exec(c);
        return m ? { axis: m[1], proj: m[2], extra: m[3] ?? '' } : null;
    };
    const a1 = split(c1), a2 = split(c2);
    if (!a1 || !a2) return null;
    let lonAxis: 0 | 1;
    if (LON_LAT[a1.axis] === a2.axis) lonAxis = 0;
    else if (LON_LAT[a2.axis] === a1.axis) lonAxis = 1;
    else return null;

    const crpix: [number, number] = [hduNumber(h, 'CRPIX1', 0), hduNumber(h, 'CRPIX2', 0)];
    const crvalAxes: [number, number] = [hduNumber(h, 'CRVAL1', 0), hduNumber(h, 'CRVAL2', 0)];

    const has = (k: string) => typeof h.values.get(k) === 'number';
    let cd: [[number, number], [number, number]];
    if (has('CD1_1') || has('CD1_2') || has('CD2_1') || has('CD2_2')) {
        cd = [[hduNumber(h, 'CD1_1', 0), hduNumber(h, 'CD1_2', 0)], [hduNumber(h, 'CD2_1', 0), hduNumber(h, 'CD2_2', 0)]];
    } else {
        const cdelt1 = hduNumber(h, 'CDELT1', 1), cdelt2 = hduNumber(h, 'CDELT2', 1);
        if (has('PC1_1') || has('PC1_2') || has('PC2_1') || has('PC2_2')) {
            cd = [
                [cdelt1 * hduNumber(h, 'PC1_1', 1), cdelt1 * hduNumber(h, 'PC1_2', 0)],
                [cdelt2 * hduNumber(h, 'PC2_1', 0), cdelt2 * hduNumber(h, 'PC2_2', 1)],
            ];
        } else {
            const rho = hduNumber(h, 'CROTA2', 0) * D2R;
            const c = Math.cos(rho), s = Math.sin(rho);
            cd = [[cdelt1 * c, -cdelt2 * s], [cdelt1 * s, cdelt2 * c]];
        }
    }
    const det = cd[0][0] * cd[1][1] - cd[0][1] * cd[1][0];
    if (!Number.isFinite(det) || det === 0) return null;
    const inv: [[number, number], [number, number]] = [
        [cd[1][1] / det, -cd[0][1] / det],
        [-cd[1][0] / det, cd[0][0] / det],
    ];
    const lonA = lonAxis === 0 ? a1 : a2;
    const latA = lonAxis === 0 ? a2 : a1;
    return {
        lonAxis,
        crpix,
        crval: lonAxis === 0 ? crvalAxes : [crvalAxes[1], crvalAxes[0]],
        cd,
        inv,
        lonName: lonA.axis,
        latName: latA.axis,
        distortion: a1.extra || a2.extra,
        radesys: hduString(h, 'RADESYS') || hduString(h, 'RADECSYS'),
    };
}

/** FITS 1-based pixel (p1, p2) -> [lon, lat] in degrees (lon in 0..360). */
export function pixToWorld(w: TanWcs, p1: number, p2: number): [number, number] {
    const dx = p1 - w.crpix[0], dy = p2 - w.crpix[1];
    const i1 = w.cd[0][0] * dx + w.cd[0][1] * dy;
    const i2 = w.cd[1][0] * dx + w.cd[1][1] * dy;
    const xi = (w.lonAxis === 0 ? i1 : i2) * D2R;
    const eta = (w.lonAxis === 0 ? i2 : i1) * D2R;
    const a0 = w.crval[0] * D2R, d0 = w.crval[1] * D2R;
    // Inverse gnomonic (native pole at the reference point, LONPOLE = 180).
    const den = Math.cos(d0) - eta * Math.sin(d0);
    const a = a0 + Math.atan2(xi, den);
    const d = Math.atan2(Math.sin(d0) + eta * Math.cos(d0), Math.hypot(xi, den));
    let lon = a * R2D;
    lon = ((lon % 360) + 360) % 360;
    return [lon, d * R2D];
}

/** [lon, lat] degrees -> FITS 1-based pixel; null on the far hemisphere. */
export function worldToPix(w: TanWcs, lon: number, lat: number): [number, number] | null {
    const a = lon * D2R, d = lat * D2R;
    const a0 = w.crval[0] * D2R, d0 = w.crval[1] * D2R;
    const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
    if (cosc <= 0) return null;
    const xi = (Math.cos(d) * Math.sin(a - a0)) / cosc * R2D;
    const eta = (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cosc * R2D;
    const i1 = w.lonAxis === 0 ? xi : eta;
    const i2 = w.lonAxis === 0 ? eta : xi;
    return [
        w.crpix[0] + w.inv[0][0] * i1 + w.inv[0][1] * i2,
        w.crpix[1] + w.inv[1][0] * i1 + w.inv[1][1] * i2,
    ];
}

const pad = (n: number, width: number, digits: number) => {
    const s = n.toFixed(digits);
    const [int, frac] = s.split('.');
    return int.padStart(width, '0') + (frac !== undefined ? `.${frac}` : '');
};

/** RA degrees -> "hh:mm:ss.ss". */
export function formatHours(deg: number): string {
    let s = (((deg % 360) + 360) % 360) / 15 * 3600;
    s = Math.round(s * 100) / 100;
    if (s >= 86400) s -= 86400;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s - h * 3600) / 60);
    const sec = s - h * 3600 - m * 60;
    return `${pad(h, 2, 0)}:${pad(m, 2, 0)}:${pad(sec, 2, 2)}`;
}

/** Dec degrees -> "+dd:mm:ss.s". */
export function formatDegrees(deg: number): string {
    const sign = deg < 0 ? '-' : '+';
    let s = Math.round(Math.abs(deg) * 36000) / 10;
    const d = Math.floor(s / 3600);
    s -= d * 3600;
    const m = Math.floor(s / 60);
    const sec = s - m * 60;
    return `${sign}${pad(d, 2, 0)}:${pad(m, 2, 0)}:${pad(sec, 2, 1)}`;
}

// The few coordinate systems the geo readers invert on their own, so no
// projection library is needed: geographic ones (4326, 4612, 6668, 6697 ...),
// Web Mercator (3857), UTM (WGS84 326xx / 327xx, ETRS89 258xx) and the Japan
// plane rectangular systems (JGD2011 6669-6687, JGD2000 2443-2461).
// Anything else returns null and the caller draws a plan with no basemap.

const RAD = Math.PI / 180;

interface TmParams { a: number; f: number; lon0: number; lat0: number; k0: number; fe: number; fn: number }

const WGS84 = { a: 6378137, f: 1 / 298.257223563 };
const GRS80 = { a: 6378137, f: 1 / 298.257222101 };

/** Inverse transverse Mercator (Snyder, USGS PP 1395 eq. 8-17 to 8-25); x east, y north, metres. */
const tmInverse = (p: TmParams, x: number, y: number): { lat: number; lon: number } => {
    const { a, f, k0 } = p;
    const e2 = 2 * f - f * f;
    const ep2 = e2 / (1 - e2);
    const meridian = (phi: number) => a * (
        (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
        - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi)
        + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi)
        - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
    const m = meridian(p.lat0 * RAD) + (y - p.fn) / k0;
    const mu = m / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256));
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const phi1 = mu
        + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
        + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
        + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
        + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
    const s = Math.sin(phi1);
    const c = Math.cos(phi1);
    const t1 = Math.tan(phi1) ** 2;
    const c1 = ep2 * c * c;
    const n1 = a / Math.sqrt(1 - e2 * s * s);
    const r1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5;
    const d = (x - p.fe) / (n1 * k0);
    const lat = phi1 - (n1 * Math.tan(phi1) / r1) * (
        d ** 2 / 2
        - (5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * ep2) * d ** 4 / 24
        + (61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * ep2 - 3 * c1 ** 2) * d ** 6 / 720);
    const lon = p.lon0 * RAD + (
        d - (1 + 2 * t1 + c1) * d ** 3 / 6
        + (5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * ep2 + 24 * t1 ** 2) * d ** 5 / 120) / c;
    return { lat: lat / RAD, lon: lon / RAD };
};

/** Japan plane rectangular zones I..XIX: [lon0, lat0] in degrees. */
const dms = (d: number, m: number) => d + m / 60;
const JAPAN_ZONES: [number, number][] = [
    [dms(129, 30), 33], [131, 33], [dms(132, 10), 36], [dms(133, 30), 33], [dms(134, 20), 36], [136, 36], [dms(137, 10), 36],
    [dms(138, 30), 36], [dms(139, 50), 36], [dms(140, 50), 40], [dms(140, 15), 44], [dms(142, 15), 44], [dms(144, 15), 44],
    [142, 26], [dms(127, 30), 26], [124, 26], [131, 26], [136, 20], [154, 26],
];

type ToLonLat = (x: number, y: number) => { lat: number; lon: number } | null;

interface CrsInfo {
    epsg: number;
    /** Degrees: x = lon, y = lat (the reader swaps for the URN lat-lon order itself). */
    geographic: boolean;
    /** Japan plane rectangular systems state X as north and Y as east. */
    northFirst: boolean;
    toLonLat: ToLonLat;
}

const GEOGRAPHIC = new Set([4326, 4612, 6668, 4979, 6697, 6667, 4258, 4269, 4019, 4301, 6706]);

export const crsOf = (epsg: number): CrsInfo | null => {
    if (GEOGRAPHIC.has(epsg)) {
        return { epsg, geographic: true, northFirst: false, toLonLat: (x, y) => ({ lon: x, lat: y }) };
    }
    if (epsg === 3857 || epsg === 900913 || epsg === 3785) {
        return {
            epsg, geographic: false, northFirst: false,
            toLonLat: (x, y) => ({ lon: (x / 6378137) / RAD, lat: (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) / RAD }),
        };
    }
    const utm = (zone: number, south: boolean, ell: { a: number; f: number }): CrsInfo => ({
        epsg, geographic: false, northFirst: false,
        toLonLat: (x, y) => tmInverse({ ...ell, lon0: zone * 6 - 183, lat0: 0, k0: 0.9996, fe: 500000, fn: south ? 10000000 : 0 }, x, y),
    });
    if (epsg >= 32601 && epsg <= 32660) return utm(epsg - 32600, false, WGS84);
    if (epsg >= 32701 && epsg <= 32760) return utm(epsg - 32700, true, WGS84);
    if (epsg >= 25828 && epsg <= 25838) return utm(epsg - 25800, false, GRS80);
    const japan = epsg >= 6669 && epsg <= 6687 ? epsg - 6669 : epsg >= 2443 && epsg <= 2461 ? epsg - 2443 : -1;
    if (japan >= 0) {
        const [lon0, lat0] = JAPAN_ZONES[japan];
        return {
            epsg, geographic: false, northFirst: true,
            toLonLat: (x, y) => tmInverse({ ...GRS80, lon0, lat0, k0: 0.9999, fe: 0, fn: 0 }, x, y),
        };
    }
    return null;
};

/** The EPSG code in an srsName / referenceSystem string ("urn:ogc:def:crs:EPSG::6677", ".../EPSG/0/7415", "EPSG:3857"). */
export const epsgFromName = (name: string | null | undefined): number | null => {
    if (!name) return null;
    const m = /EPSG[:/]+(?:\d+(?:\.\d+)*[:/]+)?(\d{4,6})/i.exec(name) ?? /\/(\d{4,6})\s*$/.exec(name);
    return m ? Number(m[1]) : null;
};

/** Japan plane rectangular zone number (1-19) of an EPSG code, or null. */
const japanZoneOf = (epsg: number): number | null =>
    epsg >= 6669 && epsg <= 6687 ? epsg - 6668 : epsg >= 2443 && epsg <= 2461 ? epsg - 2442 : null;

/**
 * A converter that takes a pair as the file wrote it and picks the axis order
 * that lands inside the zone: the registry says Japan's planes are (north, east)
 * but files of the same system are written both ways. `null` when the pair
 * cannot be placed.
 */
export const makeConverter = (crs: CrsInfo): ToLonLat => (a, b) => {
    const tries = crs.northFirst ? [[b, a], [a, b]] : [[a, b], [b, a]];
    for (const [x, y] of tries) {
        const r = crs.toLonLat(x, y);
        if (!r || !Number.isFinite(r.lat) || !Number.isFinite(r.lon) || Math.abs(r.lat) > 90 || Math.abs(r.lon) > 360) continue;
        if (crs.geographic) return r;
        // A plane system: the right order stays within a few degrees of the origin of the zone.
        if (crs.northFirst || crs.epsg >= 25828) {
            const zone = japanZoneOf(crs.epsg);
            if (zone != null) {
                const [lon0] = JAPAN_ZONES[zone - 1];
                if (Math.abs(r.lon - lon0) > 8 || r.lat < 18 || r.lat > 47) continue;
            }
        }
        return r;
    }
    return null;
};

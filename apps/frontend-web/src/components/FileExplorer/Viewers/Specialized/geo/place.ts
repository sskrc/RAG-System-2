// Puts raw (x, y, z) coordinates on the map when the CRS is known or the
// numbers are plausible degrees, and otherwise keeps them as a plan in metres.
import { crsOf, makeConverter } from './crs';
import type { GeoFeat, GeoFeatKind } from './types';

export interface RawFeat {
    id: string;
    kind: GeoFeatKind;
    name?: string | null;
    coords: number[][];
}

interface Placed {
    features: GeoFeat[];
    planar: boolean;
    /** The EPSG code was given but is not one this viewer inverts. */
    unsupportedCrs: boolean;
}

export const placeFeatures = (raw: RawFeat[], epsg: number | null, forcePlanar = false): Placed => {
    const crs = epsg != null ? crsOf(epsg) : null;
    const convert = crs ? makeConverter(crs) : null;
    const sample = raw.flatMap(f => f.coords.slice(0, 3)).slice(0, 50);
    let geographic = false;
    if (forcePlanar) {
        geographic = false;
    } else if (convert && sample.length > 0) {
        geographic = sample.every(c => convert(c[0], c[1]) != null);
    } else if (!crs) {
        geographic = sample.length > 0 && sample.every(c => Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90);
    }
    if (geographic) {
        const features: GeoFeat[] = [];
        for (const f of raw) {
            const points = f.coords.map((c) => {
                const r = convert ? convert(c[0], c[1]) : { lon: c[0], lat: c[1] };
                return r ? { lat: r.lat, lon: r.lon, alt: c.length > 2 && Number.isFinite(c[2]) ? c[2] : null } : null;
            }).filter((p): p is NonNullable<typeof p> => p != null);
            if (points.length > 0) features.push({ id: f.id, kind: f.kind, name: f.name, points });
        }
        return { features, planar: false, unsupportedCrs: false };
    }
    const swap = crs?.northFirst === true;
    return {
        features: raw.map(f => ({
            id: f.id,
            kind: f.kind,
            name: f.name,
            points: f.coords.map(c => ({ lat: swap ? c[0] : c[1], lon: swap ? c[1] : c[0], alt: c.length > 2 && Number.isFinite(c[2]) ? c[2] : null })),
        })).filter(f => f.points.length > 0),
        planar: true,
        unsupportedCrs: epsg != null && !crs,
    };
};

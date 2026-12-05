// The shapes the extra geo readers (IGC, TCX, NMEA, AIS, WKT, CityGML, SIMA,
// FlatGeobuf, TLE ...) hand to GeoMapPreview. `GeoPt` and `GeoFeat` match the
// viewer's own GeoPoint / GeoFeature, so a reader's features go straight in.

export type GeoFeatKind = 'track' | 'route' | 'line' | 'polygon' | 'point' | 'waypoint';

export interface GeoPt {
    lat: number;
    lon: number;
    alt?: number | null;
    name?: string | null;
    time?: string | null;
}

export interface GeoFeat {
    id: string;
    kind: GeoFeatKind;
    name?: string | null;
    points: GeoPt[];
    closed?: boolean;
}

/** One curve of the chart under the map (altitude by distance, heart rate by time ...). */
export interface GeoSeries {
    id: string;
    /** i18n key under `preview.geoExtra.series.` */
    labelKey: string;
    unit: string;
    xKind: 'distance' | 'time' | 'index';
    /** x in metres / seconds / index; ys in `unit`. Same length. */
    xs: number[];
    ys: number[];
}

interface GeoTable {
    /** i18n key under `preview.geoExtra.table.` for the title. */
    titleKey: string;
    headers: string[];
    rows: string[][];
    /** How many rows the file had when the table was cut. */
    totalRows?: number;
}

/** A label/value pair of the facts list; `labelKey` is under `preview.geoExtra.fact.`. */
interface GeoFact {
    labelKey: string;
    value: string;
}

export interface GeoExtra {
    /** The mark in the header chip ("IGC", "CityJSON" ...). */
    label: string;
    features: GeoFeat[];
    /** What the Raw tab shows: the file's text, or a summary for a binary file. */
    rawText: string;
    series: GeoSeries[];
    tables: GeoTable[];
    facts: GeoFact[];
    /** Notes shown over the panel (i18n keys under `preview.geoExtra.note.`). */
    notes: string[];
    /**
     * The coordinates are local metres (lat holds y, lon holds x), not degrees:
     * the viewer draws a plan with no basemap instead of a map.
     */
    planar?: boolean;
}

export const emptyExtra = (label: string, rawText = ''): GeoExtra => ({
    label,
    features: [],
    rawText,
    series: [],
    tables: [],
    facts: [],
    notes: [],
});

/** Most points one feature keeps; a longer log is thinned to this (the map cannot show more). */
const MAX_FEATURE_POINTS = 20_000;

export const thin = <T,>(items: T[], max = MAX_FEATURE_POINTS): T[] => {
    if (items.length <= max) return items;
    const step = items.length / max;
    const out: T[] = [];
    for (let i = 0; i < max; i += 1) out.push(items[Math.floor(i * step)]);
    out.push(items[items.length - 1]);
    return out;
};

const R = 6_371_000;
export const haversine = (a: GeoPt, b: GeoPt): number => {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** Cumulative distance along `pts` in metres. */
export const cumulativeDistance = (pts: GeoPt[]): number[] => {
    const out: number[] = [0];
    for (let i = 1; i < pts.length; i += 1) out.push(out[i - 1] + haversine(pts[i - 1], pts[i]));
    return out;
};

export const validLatLon = (lat: number, lon: number) =>
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export const utf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
export const latin1 = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);
export const pad2 = (n: number) => String(n).padStart(2, '0');
export const isoSeconds = (sec: number) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

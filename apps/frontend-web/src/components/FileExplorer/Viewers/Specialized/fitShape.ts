import type { FitDocumentData } from './fitParse';

/**
 * What the page takes from the answer of the FIT worker (fitImport.ts), field
 * by field and by own property only. The answer is the file's, and a point
 * that lacks `lat`, or a session that lacks `sport`, would otherwise read the
 * name off `Object.prototype` of the page (`in` and a destructuring both walk
 * the chain), so a value planted there by anything else became the file's.
 */

export interface FitPoint {
    lat: number;
    lon: number;
    alt: number | null;
    time: string | null;
}

export interface FitShape {
    points: FitPoint[];
    sessions: unknown[];
    recordCount: number;
    /** The first session's sport. */
    sport: string | undefined;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** `source[key]` when `source` has it as its own, else undefined. */
export const ownValue = (source: unknown, key: string): unknown =>
    source !== null && typeof source === 'object' && Object.hasOwn(source, key)
        ? (source as Record<string, unknown>)[key]
        : undefined;

export function fitShapeOf(data: FitDocumentData): FitShape {
    const rawPoints = ownValue(data, 'points');
    const points: FitPoint[] = (Array.isArray(rawPoints) ? rawPoints : []).flatMap((point: unknown) => {
        const lat = ownValue(point, 'lat');
        const lon = ownValue(point, 'lon');
        if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return [];
        const alt = ownValue(point, 'alt');
        const time = ownValue(point, 'time');
        return [{ lat, lon, alt: isFiniteNumber(alt) ? alt : null, time: typeof time === 'string' ? time : null }];
    });
    const rawSessions = ownValue(data, 'sessions');
    const sessions = Array.isArray(rawSessions) ? rawSessions : [];
    const count = ownValue(data, 'recordCount');
    const sport = ownValue(sessions[0], 'sport');
    return {
        points,
        sessions,
        recordCount: isFiniteNumber(count) ? count : points.length,
        sport: typeof sport === 'string' ? sport : undefined,
    };
}

import FitParser from 'fit-file-parser';

/**
 * The part of a FIT file the map viewer uses, and the parse that produces it.
 * Only fitImport.worker.ts runs this: fit-file-parser writes with names the
 * file chooses (`developerFields[developer_data_index]`, binary.js), so a file
 * that names `__proto__` writes into Array.prototype of whatever realm the
 * parse runs in. In the worker that is the worker's own realm, which is
 * thrown away after the file (fitImport.ts). Nothing the parser built crosses
 * back: the worker copies out the numbers and strings below, and the page
 * receives them by structured clone, which creates own properties and never
 * reads a prototype (SE-45).
 */

/** One FIT record, cut down to the fields the viewer reads. */
export interface FitTrackPoint {
    lat: number;
    lon: number;
    alt: number | null;
    time: string | null;
}

export interface FitDocumentData {
    /** Every record in the file, including the ones without a position. */
    recordCount: number;
    /** The records that have a position. */
    points: FitTrackPoint[];
    sessions: unknown[];
}

interface FitRecord {
    position_lat?: unknown;
    position_long?: unknown;
    altitude?: unknown;
    enhanced_altitude?: unknown;
    timestamp?: unknown;
}

interface FitParsed {
    records?: FitRecord[];
    sessions?: unknown[];
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export const parseFitData = (buffer: ArrayBuffer): Promise<FitDocumentData> => {
    const parser = new FitParser({
        force: true,
        speedUnit: 'm/s',
        lengthUnit: 'm',
        temperatureUnit: 'celsius',
        elapsedRecordField: true,
        mode: 'list',
    });

    return new Promise<FitParsed>((resolve, reject) => {
        parser.parse(buffer, (error: unknown, result: FitParsed | undefined) => {
            if (error) reject(error instanceof Error ? error : new Error(String(error)));
            else resolve(result || {});
        });
    }).then((data) => {
        const records = Array.isArray(data.records) ? data.records : [];
        const points: FitTrackPoint[] = [];
        for (const record of records) {
            const lat = record.position_lat;
            const lon = record.position_long;
            if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) continue;
            const alt = isFiniteNumber(record.enhanced_altitude) ? record.enhanced_altitude
                : (isFiniteNumber(record.altitude) ? record.altitude : null);
            const time = record.timestamp instanceof Date && !Number.isNaN(record.timestamp.getTime())
                ? record.timestamp.toISOString()
                : (typeof record.timestamp === 'string' ? record.timestamp : null);
            points.push({ lat, lon, alt, time });
        }
        return { recordCount: records.length, points, sessions: Array.isArray(data.sessions) ? data.sessions : [] };
    });
};

import { afterEach, describe, expect, it } from 'vitest';
import { fitShapeOf } from '../fitShape';
import type { FitDocumentData } from '../fitParse';

// 42c: the page reads the FIT worker's answer by own properties only.

const planted: string[] = [];
const plant = (name: string, value: unknown) => {
    planted.push(name);
    Object.defineProperty(Object.prototype, name, { value, configurable: true, enumerable: false, writable: true });
};
afterEach(() => {
    for (const name of planted.splice(0)) delete (Object.prototype as unknown as Record<string, unknown>)[name];
});

describe('fitShapeOf', () => {
    it('reads a normal answer', () => {
        const data: FitDocumentData = {
            recordCount: 3,
            points: [{ lat: 35, lon: 139, alt: 12, time: '2026-01-01T00:00:00.000Z' }],
            sessions: [{ sport: 'running' }],
        };
        expect(fitShapeOf(data)).toEqual({ points: data.points, sessions: data.sessions, recordCount: 3, sport: 'running' });
    });

    it('takes nothing from Object.prototype where the answer has no such field', () => {
        plant('lat', 1);
        plant('lon', 2);
        plant('sport', 'planted');
        plant('recordCount', 99);
        plant('points', [{ lat: 1, lon: 2 }]);
        const shaped = fitShapeOf({ points: [{}, { lat: 35, lon: 139 }], sessions: [{}] } as unknown as FitDocumentData);
        expect(shaped.points).toEqual([{ lat: 35, lon: 139, alt: null, time: null }]);
        expect(shaped.sport).toBeUndefined();
        expect(shaped.recordCount).toBe(1);
        expect(fitShapeOf({} as FitDocumentData).points).toEqual([]);
    });
});

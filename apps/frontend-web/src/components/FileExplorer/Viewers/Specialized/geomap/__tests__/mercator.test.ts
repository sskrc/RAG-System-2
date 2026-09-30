import { describe, expect, it } from 'vitest';
import { MAX_VISIBLE_TILES, MAX_ZOOM, MIN_ZOOM, getFitView, project, visibleTiles } from '../mercator';

describe('Web Mercator (PA-192)', () => {
    it('keeps the poles finite', () => {
        for (const lat of [90, -90, 1000, -1000]) {
            const p = project(lat, 0, 5);
            expect(Number.isFinite(p.x)).toBe(true);
            expect(Number.isFinite(p.y)).toBe(true);
        }
        // ±90 lands on the edge of the square, like 85.05°.
        expect(project(90, 0, 1).y).toBeCloseTo(0, 3);
        expect(project(-90, 0, 1).y).toBeCloseTo(512, 3);
    });

    it('fits bounds that touch a pole to a finite view', () => {
        for (const bounds of [
            { minLat: 90, maxLat: 90, minLon: 0, maxLon: 0 },
            { minLat: -90, maxLat: 83.6, minLon: -180, maxLon: 180 },
            { minLat: 35, maxLat: 90, minLon: 139, maxLon: 140 },
            { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
        ]) {
            const view = getFitView(bounds, 800, 600);
            expect(Number.isFinite(view.centerLat)).toBe(true);
            expect(Number.isFinite(view.centerLon)).toBe(true);
            expect(view.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
            expect(view.zoom).toBeLessThanOrEqual(MAX_ZOOM);
        }
    });

    it('lists the tiles of a view centred on the pole, and returns', () => {
        // The path that used to hang: the fitted centre projected back at the pole.
        const view = getFitView({ minLat: 90, maxLat: 90, minLon: 0, maxLon: 0 }, 800, 600);
        const zoom = Math.round(view.zoom);
        const center = project(view.centerLat, view.centerLon, zoom);
        const tiles = visibleTiles({ x: center.x - 400, y: center.y - 300 }, 800, 600, 1, zoom);
        expect(tiles.length).toBeGreaterThan(0);
        for (const tile of tiles) {
            expect(tile.y).toBeGreaterThanOrEqual(0);
            expect(tile.y).toBeLessThan(2 ** zoom);
        }
    });

    it('returns nothing for a non-finite corner and stays bounded for a huge one', () => {
        expect(visibleTiles({ x: 0, y: Infinity }, 800, 600, 1, 3)).toEqual([]);
        expect(visibleTiles({ x: -Infinity, y: 0 }, 800, 600, 1, 3)).toEqual([]);
        expect(visibleTiles({ x: NaN, y: 0 }, 800, 600, 1, 3)).toEqual([]);
        // 1e300 + 1 === 1e300: a `x += 1` loop would never end here.
        expect(visibleTiles({ x: 1e300, y: 0 }, 800, 600, 1, 3).length).toBeLessThanOrEqual(MAX_VISIBLE_TILES);
        // A viewport far wider than the world is capped, not laid out in full.
        expect(visibleTiles({ x: 0, y: 0 }, 1e9, 1e9, 1, 19).length).toBe(MAX_VISIBLE_TILES);
    });

    it('wraps columns for the tile URL and keeps rows inside the world', () => {
        const tiles = visibleTiles({ x: -300, y: -300 }, 800, 800, 1, 1);
        expect(tiles.every(tile => tile.wrappedX >= 0 && tile.wrappedX < 2)).toBe(true);
        expect(new Set(tiles.map(tile => tile.y))).toEqual(new Set([0, 1]));
    });
});

/*
 * Web Mercator maths for GeoMapPreview: the projection, the fit-to-bounds
 * view, and the list of basemap tiles a view covers.
 *
 * Everything here takes coordinates straight from the file, so it has to stay
 * finite and bounded for any input. A pole (lat = ±90) projects to y = ±Infinity;
 * that used to reach the tile loop as `for (y = Inf; y <= Inf; y += 1)` and hung
 * the tab on opening a GPX with a North Pole waypoint or a world GeoJSON with
 * Antarctica (PA-192).
 */

export const TILE_SIZE = 256;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 19;

/** The latitude where the Web Mercator square ends (atan(sinh(pi))). */
export const MAX_MERCATOR_LAT = 85.05112878;

/**
 * Upper bound on the tiles one frame lays out. An 8K viewport at the smallest
 * tile scale (2^-0.5) needs about 45 x 25; the cap only matters for input that
 * would otherwise produce an absurd range.
 */
export const MAX_VISIBLE_TILES = 2048;

export interface LatLonBounds {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
}

export interface MapView {
    centerLat: number;
    centerLon: number;
    zoom: number;
}

export interface VisibleTile {
    /** Unwrapped column (used for the screen position). */
    x: number;
    y: number;
    /** Column wrapped into [0, 2^zoom) for the tile URL. */
    wrappedX: number;
}

const clampLat = (lat: number) => Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));

export const project = (lat: number, lon: number, zoom: number) => {
    const scale = TILE_SIZE * (2 ** zoom);
    // Clamp before the log: at ±90 the ratio is 0 or Infinity (PA-192).
    const sinLat = Math.sin((clampLat(lat) * Math.PI) / 180);
    return {
        x: ((lon + 180) / 360) * scale,
        y: (0.5 - (Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI))) * scale,
    };
};

export const unproject = (x: number, y: number, zoom: number) => {
    const scale = TILE_SIZE * (2 ** zoom);
    const lon = (x / scale) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * y) / scale;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lon };
};

export const getFitView = (bounds: LatLonBounds, width: number, height: number, padding = 40): MapView => {
    const safeWidth = Math.max(1, width - (padding * 2));
    const safeHeight = Math.max(1, height - (padding * 2));

    for (let zoom = MAX_ZOOM; zoom >= MIN_ZOOM; zoom -= 1) {
        const northWest = project(bounds.maxLat, bounds.minLon, zoom);
        const southEast = project(bounds.minLat, bounds.maxLon, zoom);
        const spanX = Math.abs(southEast.x - northWest.x);
        const spanY = Math.abs(southEast.y - northWest.y);
        if (spanX <= safeWidth && spanY <= safeHeight) {
            const centerPx = {
                x: (northWest.x + southEast.x) / 2,
                y: (northWest.y + southEast.y) / 2,
            };
            const center = unproject(centerPx.x, centerPx.y, zoom);
            return { centerLat: center.lat, centerLon: center.lon, zoom };
        }
    }

    const northWest = project(bounds.maxLat, bounds.minLon, MIN_ZOOM);
    const southEast = project(bounds.minLat, bounds.maxLon, MIN_ZOOM);
    const center = unproject((northWest.x + southEast.x) / 2, (northWest.y + southEast.y) / 2, MIN_ZOOM);
    return { centerLat: center.lat, centerLon: center.lon, zoom: MIN_ZOOM };
};

/**
 * The tiles covering a `width` x `height` viewport whose top-left corner is at
 * `topLeft` (in tile-zoom pixels), drawn at `zoomScale`. Rows outside the
 * world are skipped, and the loops count by index so a non-finite or huge
 * corner (a longitude of 1e300 still parses as a number) cannot stall on
 * `x += 1` (PA-192).
 */
export const visibleTiles = (
    topLeft: { x: number; y: number },
    width: number,
    height: number,
    zoomScale: number,
    tileZoom: number,
): VisibleTile[] => {
    const tileCount = 2 ** tileZoom;
    const startX = Math.floor(topLeft.x / TILE_SIZE);
    const endX = Math.floor((topLeft.x + (width / zoomScale)) / TILE_SIZE);
    const startY = Math.max(0, Math.floor(topLeft.y / TILE_SIZE));
    const endY = Math.min(tileCount - 1, Math.floor((topLeft.y + (height / zoomScale)) / TILE_SIZE));
    if (![startX, endX, startY, endY].every(Number.isFinite)) return [];

    const columns = Math.min(endX - startX + 1, MAX_VISIBLE_TILES);
    const rows = Math.min(endY - startY + 1, MAX_VISIBLE_TILES);
    const tiles: VisibleTile[] = [];
    for (let i = 0; i < columns; i += 1) {
        const x = startX + i;
        const wrappedX = ((x % tileCount) + tileCount) % tileCount;
        for (let j = 0; j < rows; j += 1) {
            if (tiles.length >= MAX_VISIBLE_TILES) return tiles;
            tiles.push({ x, y: startY + j, wrappedX });
        }
    }
    return tiles;
};

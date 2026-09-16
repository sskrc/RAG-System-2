import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Crosshair, ExternalLink, FileText, Loader2, Map, MapPin, Minus, Plus, Route } from 'lucide-react';
import ViewModeTabs from '../Common/ViewModeTabs';
import { buildContentUrl } from '../Common/fileUrls';
import { formatTileUrl, useExternalService } from '../../../../config';
import ExternalServiceUnavailable from '../../../common/ExternalServiceUnavailable';
import { apiFetch } from '../../../../lib/api';

interface GeoMapPreviewProps {
    fileUuid?: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
    initialData?: string | ArrayBuffer;
}

type GeoSourceKind = 'gpx' | 'kml' | 'geojson' | 'topojson' | 'shp' | 'fit';
type GeoFeatureKind = 'track' | 'route' | 'line' | 'polygon' | 'point' | 'waypoint';

interface GeoPoint {
    lat: number;
    lon: number;
    alt?: number | null;
    name?: string | null;
    time?: string | null;
}

interface GeoFeature {
    id: string;
    kind: GeoFeatureKind;
    name?: string | null;
    points: GeoPoint[];
    closed?: boolean;
}

interface GeoBounds {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
}

interface GeoDocument {
    kind: GeoSourceKind;
    rawText: string;
    features: GeoFeature[];
    bounds: GeoBounds | null;
    center: GeoPoint | null;
    pointCount: number;
    distanceMeters: number;
}

interface ViewState {
    centerLat: number;
    centerLon: number;
    zoom: number;
}

const TILE_SIZE = 256;
const MIN_ZOOM = 1;
const MAX_ZOOM = 19;
const MAP_IGNORED_SELECTOR = 'button, a, input, textarea, select, [role="button"]';
/*
 * The colours the geometry itself is drawn in: one per feature, plus the start,
 * end and waypoint markers. These are CONTENT - they tell one track apart from
 * the next over an arbitrary basemap, the way a layer colour tells one KiCad
 * layer from another - so they are deliberately not tokenized and do not move
 * with the theme. The same holds for the white ring and the drop shadow every
 * marker wears further down: those are part of the marker's own drawing, and
 * they are what keeps a small coloured dot legible on a pale street map.
 */
const FEATURE_COLORS = ['#60a5fa', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#22d3ee'];
const START_COLOR = '#22c55e';
const END_COLOR = '#ef4444';
const WAYPOINT_COLOR = '#f472b6';

const decodeUtf8 = (buffer: ArrayBuffer) => new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');

const normalizeSourceText = (text: string) => text.replace(/^\uFEFF/, '');

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const parseNumber = (value: string | null | undefined): number | null => {
    if (value == null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
};

const isElement = (node: unknown): node is Element => node instanceof Element;

const directChildren = (element: Element) => Array.from(element.children);

const firstDirectChild = (element: Element, names: string[]) =>
    directChildren(element).find(child => names.includes(child.localName));

const firstDirectText = (element: Element, names: string[]) => firstDirectChild(element, names)?.textContent?.trim() || null;

const elementsOfType = (root: Document | Element, name: string) => {
    const items = 'getElementsByTagNameNS' in root
        ? Array.from(root.getElementsByTagNameNS('*', name))
        : [];
    return items.filter(isElement);
};

const parseXml = (rawText: string) => {
    const doc = new DOMParser().parseFromString(rawText, 'application/xml');
    const parserError = doc.getElementsByTagName('parsererror')[0];
    if (parserError) {
        throw new Error(parserError.textContent?.trim() || 'Invalid XML document');
    }
    return doc;
};

const parseGeoPoint = (element: Element): GeoPoint | null => {
    const lat = parseNumber(element.getAttribute('lat'));
    const lon = parseNumber(element.getAttribute('lon'));
    if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return null;

    const alt = parseNumber(firstDirectText(element, ['ele', 'alt', 'altitude']));
    const name = firstDirectText(element, ['name']);
    const time = firstDirectText(element, ['time']);

    return { lat, lon, alt, name, time };
};

const parseKmlCoordinateList = (text: string | null | undefined): GeoPoint[] => {
    if (!text) return [];
    return text
        .trim()
        .split(/\s+/)
        .map((tuple) => {
            const parts = tuple.split(',').map(part => part.trim()).filter(Boolean);
            if (parts.length < 2) return null;
            const lon = Number(parts[0]);
            const lat = Number(parts[1]);
            const alt = parts[2] != null ? Number(parts[2]) : null;
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
            return { lat, lon, alt: Number.isFinite(alt ?? NaN) ? alt : null } as GeoPoint;
        })
        .filter((point): point is GeoPoint => point != null);
};

const parseKmlTrackCoord = (text: string | null | undefined): GeoPoint | null => {
    if (!text) return null;
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return null;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    const alt = parts[2] != null ? Number(parts[2]) : null;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return { lat, lon, alt: Number.isFinite(alt ?? NaN) ? alt : null };
};

const pointsEqual = (a: GeoPoint, b: GeoPoint) =>
    Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;

const closeRing = (points: GeoPoint[]) => {
    if (points.length < 3) return points;
    const first = points[0];
    const last = points[points.length - 1];
    return pointsEqual(first, last) ? points : [...points, first];
};

const haversineMeters = (a: GeoPoint, b: GeoPoint) => {
    const radius = 6_371_000;
    const toRad = (value: number) => (value * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);

    const h =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1) * Math.cos(lat2) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
};

const featureDistanceMeters = (feature: GeoFeature) => {
    if (feature.points.length < 2) return 0;
    const path = feature.kind === 'polygon' ? closeRing(feature.points) : feature.points;
    let total = 0;
    for (let i = 1; i < path.length; i += 1) {
        total += haversineMeters(path[i - 1], path[i]);
    }
    return total;
};

const computeBounds = (points: GeoPoint[]): GeoBounds | null => {
    if (points.length === 0) return null;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;

    for (const point of points) {
        minLat = Math.min(minLat, point.lat);
        maxLat = Math.max(maxLat, point.lat);
        minLon = Math.min(minLon, point.lon);
        maxLon = Math.max(maxLon, point.lon);
    }

    return { minLat, maxLat, minLon, maxLon };
};

const finalizeDocument = (kind: GeoSourceKind, rawText: string, features: GeoFeature[]): GeoDocument => {
    const allPoints = features.flatMap(feature => feature.points);
    const bounds = computeBounds(allPoints);
    const center = bounds
        ? {
            lat: (bounds.minLat + bounds.maxLat) / 2,
            lon: (bounds.minLon + bounds.maxLon) / 2,
        }
        : null;

    return {
        kind,
        rawText,
        features,
        bounds,
        center,
        pointCount: allPoints.length,
        distanceMeters: features.reduce((sum, feature) => sum + featureDistanceMeters(feature), 0),
    };
};

const parseGpxDocument = (doc: Document, rawText: string): GeoDocument => {
    const features: GeoFeature[] = [];

    const waypoints = elementsOfType(doc, 'wpt');
    waypoints.forEach((wpt, index) => {
        const point = parseGeoPoint(wpt);
        if (!point) return;
        features.push({
            id: `wpt-${index}`,
            kind: 'waypoint',
            name: point.name || `Waypoint ${index + 1}`,
            points: [point],
        });
    });

    const tracks = elementsOfType(doc, 'trk');
    tracks.forEach((track, trackIndex) => {
        const trackName = firstDirectText(track, ['name']) || `Track ${trackIndex + 1}`;
        const segments = directChildren(track).filter(child => child.localName === 'trkseg');

        if (segments.length === 0) {
            const points = directChildren(track)
                .filter(child => child.localName === 'trkpt')
                .map(parseGeoPoint)
                .filter((point): point is GeoPoint => point != null);
            if (points.length > 0) {
                features.push({
                    id: `trk-${trackIndex}-0`,
                    kind: 'track',
                    name: trackName,
                    points,
                });
            }
            return;
        }

        segments.forEach((segment, segmentIndex) => {
            const points = directChildren(segment)
                .filter(child => child.localName === 'trkpt')
                .map(parseGeoPoint)
                .filter((point): point is GeoPoint => point != null);
            if (points.length === 0) return;
            features.push({
                id: `trk-${trackIndex}-${segmentIndex}`,
                kind: 'track',
                name: segments.length > 1 ? `${trackName} ${segmentIndex + 1}` : trackName,
                points,
            });
        });
    });

    const routes = elementsOfType(doc, 'rte');
    routes.forEach((route, routeIndex) => {
        const routeName = firstDirectText(route, ['name']) || `Route ${routeIndex + 1}`;
        const points = directChildren(route)
            .filter(child => child.localName === 'rtept')
            .map(parseGeoPoint)
            .filter((point): point is GeoPoint => point != null);
        if (points.length === 0) return;
        features.push({
            id: `rte-${routeIndex}`,
            kind: 'route',
            name: routeName,
            points,
        });
    });

    return finalizeDocument('gpx', rawText, features);
};

const parseKmlGeometry = (geometry: Element, baseName: string, idPrefix: string): GeoFeature[] => {
    switch (geometry.localName) {
        case 'Point': {
            const points = parseKmlCoordinateList(firstDirectText(geometry, ['coordinates']) || geometry.textContent || '');
            if (points.length === 0) return [];
            return [{
                id: `${idPrefix}-point`,
                kind: 'point',
                name: baseName,
                points: [points[0]],
            }];
        }
        case 'LineString': {
            const points = parseKmlCoordinateList(firstDirectText(geometry, ['coordinates']) || geometry.textContent || '');
            if (points.length === 0) return [];
            return [{
                id: `${idPrefix}-line`,
                kind: 'line',
                name: baseName,
                points,
            }];
        }
        case 'LinearRing': {
            const points = parseKmlCoordinateList(firstDirectText(geometry, ['coordinates']) || geometry.textContent || '');
            if (points.length === 0) return [];
            return [{
                id: `${idPrefix}-ring`,
                kind: 'polygon',
                name: baseName,
                points: closeRing(points),
                closed: true,
            }];
        }
        case 'Polygon': {
            const outerBoundary = directChildren(geometry).find(child => child.localName === 'outerBoundaryIs');
            const outerRing = outerBoundary
                ? directChildren(outerBoundary).find(child => child.localName === 'LinearRing')
                : null;
            const ring = outerRing || directChildren(geometry).find(child => child.localName === 'LinearRing');
            const points = ring ? parseKmlCoordinateList(firstDirectText(ring, ['coordinates']) || ring.textContent || '') : [];
            if (points.length === 0) return [];
            return [{
                id: `${idPrefix}-polygon`,
                kind: 'polygon',
                name: baseName,
                points: closeRing(points),
                closed: true,
            }];
        }
        case 'Track': {
            const coordNodes = directChildren(geometry).filter(child => child.localName === 'coord');
            const whenNodes = directChildren(geometry).filter(child => child.localName === 'when');
            const points = coordNodes
                .map((coordNode, index) => {
                    const point = parseKmlTrackCoord(coordNode.textContent);
                    if (!point) return null;
                    point.time = whenNodes[index]?.textContent?.trim() || null;
                    return point;
                })
                .filter((point): point is GeoPoint => point != null);
            if (points.length === 0) return [];
            return [{
                id: `${idPrefix}-track`,
                kind: 'track',
                name: baseName,
                points,
            }];
        }
        case 'MultiGeometry': {
            const nested: GeoFeature[] = [];
            directChildren(geometry).forEach((child, index) => {
                nested.push(...parseKmlGeometry(child, baseName, `${idPrefix}-${index}`));
            });
            return nested;
        }
        default:
            return [];
    }
};

const parseKmlDocument = (doc: Document, rawText: string): GeoDocument => {
    const features: GeoFeature[] = [];
    const placemarks = elementsOfType(doc, 'Placemark');

    placemarks.forEach((placemark, index) => {
        const placemarkName = firstDirectText(placemark, ['name']) || `Placemark ${index + 1}`;
        const geometries = directChildren(placemark).filter(child =>
            ['Point', 'LineString', 'LinearRing', 'Polygon', 'MultiGeometry', 'Track'].includes(child.localName)
        );

        if (geometries.length === 0) {
            const point = parseKmlCoordinateList(firstDirectText(placemark, ['coordinates']) || placemark.textContent || '');
            if (point.length > 0) {
                features.push({
                    id: `placemark-${index}-point`,
                    kind: 'point',
                    name: placemarkName,
                    points: [point[0]],
                });
            }
            return;
        }

        geometries.forEach((geometry, geometryIndex) => {
            features.push(...parseKmlGeometry(geometry, placemarkName, `placemark-${index}-${geometryIndex}`));
        });
    });

    return finalizeDocument('kml', rawText, features);
};

const detectKind = (filename: string, doc: Document): GeoSourceKind => {
    const root = doc.documentElement?.localName?.toLowerCase() || '';
    if (root === 'gpx' || root.endsWith(':gpx')) return 'gpx';
    if (root === 'kml' || root.endsWith(':kml')) return 'kml';
    return filename.toLowerCase().endsWith('.gpx') ? 'gpx' : 'kml';
};

const parseGeoDocument = (filename: string, rawText: string): GeoDocument => {
    if (!rawText.trim()) {
        const kind: GeoSourceKind = filename.toLowerCase().endsWith('.gpx') ? 'gpx' : 'kml';
        return finalizeDocument(kind, rawText, []);
    }

    const doc = parseXml(rawText);
    const primaryKind = detectKind(filename, doc);
    const primary = primaryKind === 'gpx'
        ? parseGpxDocument(doc, rawText)
        : parseKmlDocument(doc, rawText);

    if (primary.features.length > 0) {
        return primary;
    }

    const fallback = primaryKind === 'gpx'
        ? parseKmlDocument(doc, rawText)
        : parseGpxDocument(doc, rawText);

    return fallback.features.length > 0 ? fallback : primary;
};

// ---------------------------------------------------------------------------
// GeoJSON / TopoJSON
// ---------------------------------------------------------------------------

type JsonPosition = number[];

const positionToGeoPoint = (pos: JsonPosition): GeoPoint | null => {
    if (!Array.isArray(pos) || pos.length < 2) return null;
    const [lon, lat, alt] = pos;
    if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return null;
    return { lat, lon, alt: isFiniteNumber(alt) ? alt : null };
};

const positionsToGeoPoints = (positions: JsonPosition[]): GeoPoint[] =>
    (Array.isArray(positions) ? positions : []).map(positionToGeoPoint).filter((p): p is GeoPoint => p !== null);

const geoJsonGeometryToFeatures = (
    geometry: Record<string, unknown> | null | undefined,
    baseName: string | null,
    idPrefix: string
): GeoFeature[] => {
    if (!geometry || typeof geometry !== 'object') return [];
    const type = String((geometry as { type?: unknown }).type || '');
    const coords = (geometry as { coordinates?: unknown }).coordinates;
    const features: GeoFeature[] = [];

    switch (type) {
        case 'Point': {
            const point = positionToGeoPoint(coords as JsonPosition);
            if (point) features.push({ id: idPrefix, kind: 'point', name: baseName, points: [point] });
            break;
        }
        case 'MultiPoint': {
            positionsToGeoPoints(coords as JsonPosition[]).forEach((point, index) => {
                features.push({ id: `${idPrefix}-${index}`, kind: 'point', name: baseName, points: [point] });
            });
            break;
        }
        case 'LineString': {
            const points = positionsToGeoPoints(coords as JsonPosition[]);
            if (points.length > 0) features.push({ id: idPrefix, kind: 'line', name: baseName, points });
            break;
        }
        case 'MultiLineString': {
            (Array.isArray(coords) ? coords : []).forEach((line, index) => {
                const points = positionsToGeoPoints(line as JsonPosition[]);
                if (points.length > 0) features.push({ id: `${idPrefix}-${index}`, kind: 'line', name: baseName, points });
            });
            break;
        }
        case 'Polygon': {
            (Array.isArray(coords) ? coords : []).forEach((ring, index) => {
                const points = positionsToGeoPoints(ring as JsonPosition[]);
                if (points.length > 0) {
                    features.push({ id: `${idPrefix}-${index}`, kind: 'polygon', name: baseName, points, closed: true });
                }
            });
            break;
        }
        case 'MultiPolygon': {
            (Array.isArray(coords) ? coords : []).forEach((polygon, polygonIndex) => {
                (Array.isArray(polygon) ? polygon : []).forEach((ring, ringIndex) => {
                    const points = positionsToGeoPoints(ring as JsonPosition[]);
                    if (points.length > 0) {
                        features.push({ id: `${idPrefix}-${polygonIndex}-${ringIndex}`, kind: 'polygon', name: baseName, points, closed: true });
                    }
                });
            });
            break;
        }
        case 'GeometryCollection': {
            const geometries = (geometry as { geometries?: unknown }).geometries;
            (Array.isArray(geometries) ? geometries : []).forEach((nested, index) => {
                features.push(...geoJsonGeometryToFeatures(nested as Record<string, unknown>, baseName, `${idPrefix}-${index}`));
            });
            break;
        }
        default:
            break;
    }

    return features;
};

const geoJsonFeatureName = (properties: unknown): string | null => {
    if (!properties || typeof properties !== 'object') return null;
    const record = properties as Record<string, unknown>;
    for (const key of ['name', 'Name', 'NAME', 'title', 'label', 'id']) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number') return String(value);
    }
    return null;
};

const geoJsonObjectToFeatures = (input: unknown, idPrefix: string): GeoFeature[] => {
    if (!input || typeof input !== 'object') return [];
    const obj = input as Record<string, unknown>;
    const type = String(obj.type || '');

    if (type === 'FeatureCollection') {
        const items = Array.isArray(obj.features) ? obj.features : [];
        return items.flatMap((feature, index) =>
            geoJsonObjectToFeatures(feature, `${idPrefix}-${index}`));
    }
    if (type === 'Feature') {
        const name = geoJsonFeatureName(obj.properties);
        return geoJsonGeometryToFeatures(obj.geometry as Record<string, unknown>, name, idPrefix);
    }
    return geoJsonGeometryToFeatures(obj, null, idPrefix);
};

// Minimal TopoJSON decoder (quantized or plain arcs)
const topoJsonToFeatures = (topology: Record<string, unknown>): GeoFeature[] => {
    const transform = topology.transform as { scale: [number, number]; translate: [number, number] } | undefined;
    const rawArcs = (Array.isArray(topology.arcs) ? topology.arcs : []) as number[][][];

    const decodeArc = (arc: number[][]): JsonPosition[] => {
        if (transform) {
            let x = 0;
            let y = 0;
            return arc.map(([dx, dy]) => {
                x += dx;
                y += dy;
                return [x * transform.scale[0] + transform.translate[0], y * transform.scale[1] + transform.translate[1]];
            });
        }
        return arc.map(([px, py]) => [px, py]);
    };

    const decodedArcs = rawArcs.map(decodeArc);

    const stitchArcs = (arcIndexes: number[]): JsonPosition[] => {
        const points: JsonPosition[] = [];
        arcIndexes.forEach(index => {
            const arc = index >= 0 ? decodedArcs[index] : decodedArcs[~index]?.slice().reverse();
            if (!arc) return;
            // Skip duplicated join point between consecutive arcs
            const start = points.length > 0 ? 1 : 0;
            for (let i = start; i < arc.length; i++) points.push(arc[i]);
        });
        return points;
    };

    const transformPoint = (pos: JsonPosition): JsonPosition => {
        if (transform && Array.isArray(pos) && pos.length >= 2) {
            return [pos[0] * transform.scale[0] + transform.translate[0], pos[1] * transform.scale[1] + transform.translate[1]];
        }
        return pos;
    };

    const geometryToGeoJson = (geometry: Record<string, unknown>): Record<string, unknown> | null => {
        const type = String(geometry.type || '');
        switch (type) {
            case 'Point':
                return { type, coordinates: transformPoint(geometry.coordinates as JsonPosition) };
            case 'MultiPoint':
                return { type, coordinates: ((geometry.coordinates as JsonPosition[]) || []).map(transformPoint) };
            case 'LineString':
                return { type, coordinates: stitchArcs(geometry.arcs as number[]) };
            case 'MultiLineString':
                return { type, coordinates: ((geometry.arcs as number[][]) || []).map(stitchArcs) };
            case 'Polygon':
                return { type, coordinates: ((geometry.arcs as number[][]) || []).map(stitchArcs) };
            case 'MultiPolygon':
                return { type, coordinates: ((geometry.arcs as number[][][]) || []).map(rings => rings.map(stitchArcs)) };
            case 'GeometryCollection':
                return {
                    type,
                    geometries: ((geometry.geometries as Record<string, unknown>[]) || [])
                        .map(geometryToGeoJson)
                        .filter(Boolean),
                };
            default:
                return null;
        }
    };

    const objects = (topology.objects && typeof topology.objects === 'object') ? topology.objects as Record<string, unknown> : {};
    const features: GeoFeature[] = [];
    Object.entries(objects).forEach(([objectName, object], objectIndex) => {
        if (!object || typeof object !== 'object') return;
        const record = object as Record<string, unknown>;
        const idPrefix = `topo-${objectIndex}`;
        if (String(record.type) === 'GeometryCollection' && Array.isArray(record.geometries)) {
            (record.geometries as Record<string, unknown>[]).forEach((geometry, index) => {
                const name = geoJsonFeatureName(geometry.properties) || objectName;
                const geoJson = geometryToGeoJson(geometry);
                if (geoJson) features.push(...geoJsonGeometryToFeatures(geoJson, name, `${idPrefix}-${index}`));
            });
        } else {
            const geoJson = geometryToGeoJson(record);
            if (geoJson) features.push(...geoJsonGeometryToFeatures(geoJson, objectName, idPrefix));
        }
    });
    return features;
};

const parseGeoJsonText = (rawText: string): GeoDocument => {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (String(parsed?.type) === 'Topology') {
        return finalizeDocument('topojson', rawText, topoJsonToFeatures(parsed));
    }
    return finalizeDocument('geojson', rawText, geoJsonObjectToFeatures(parsed, 'feature'));
};

// ---------------------------------------------------------------------------
// Shapefile (.shp) — converted to GeoJSON geometries via shpjs
// ---------------------------------------------------------------------------

const parseShpDocument = async (buffer: ArrayBuffer): Promise<GeoDocument> => {
    const shpModule = await import('shpjs');
    const parseShp = (shpModule as unknown as { parseShp?: (b: ArrayBuffer) => unknown }).parseShp
        || (shpModule.default as unknown as { parseShp?: (b: ArrayBuffer) => unknown })?.parseShp;
    if (!parseShp) throw new Error('shpjs parseShp is unavailable');

    const geometries = parseShp(buffer);
    const list = Array.isArray(geometries) ? geometries : [geometries];
    const features = list.flatMap((geometry, index) =>
        geoJsonGeometryToFeatures(geometry as Record<string, unknown>, null, `shp-${index}`));
    const rawText = JSON.stringify({ type: 'GeometryCollection', geometries: list }, null, 2);
    return finalizeDocument('shp', rawText, features);
};

// ---------------------------------------------------------------------------
// Garmin FIT — activity records become a single track
// ---------------------------------------------------------------------------

interface FitRecord {
    position_lat?: number;
    position_long?: number;
    altitude?: number;
    enhanced_altitude?: number;
    timestamp?: string | Date;
}

const parseFitDocument = async (buffer: ArrayBuffer): Promise<GeoDocument> => {
    const fitModule = await import('fit-file-parser');
    const FitParser = (fitModule.default || fitModule) as new (options: Record<string, unknown>) => {
        parse: (content: ArrayBuffer, callback: (error: unknown, data: { records?: FitRecord[]; sessions?: Array<{ sport?: string }> }) => void) => void;
    };

    const parser = new FitParser({
        force: true,
        speedUnit: 'm/s',
        lengthUnit: 'm',
        temperatureUnit: 'celsius',
        elapsedRecordField: true,
        mode: 'list',
    });

    const data = await new Promise<{ records?: FitRecord[]; sessions?: Array<{ sport?: string }> }>((resolve, reject) => {
        parser.parse(buffer, (error, result) => {
            if (error) reject(error instanceof Error ? error : new Error(String(error)));
            else resolve(result || {});
        });
    });

    const records = Array.isArray(data.records) ? data.records : [];
    const points: GeoPoint[] = [];
    records.forEach(record => {
        const lat = record.position_lat;
        const lon = record.position_long;
        if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return;
        const alt = isFiniteNumber(record.enhanced_altitude) ? record.enhanced_altitude
            : (isFiniteNumber(record.altitude) ? record.altitude : null);
        const time = record.timestamp instanceof Date
            ? record.timestamp.toISOString()
            : (typeof record.timestamp === 'string' ? record.timestamp : null);
        points.push({ lat, lon, alt, time });
    });

    const sport = data.sessions?.[0]?.sport;
    const features: GeoFeature[] = points.length > 0
        ? [{ id: 'fit-track', kind: 'track', name: sport ? `FIT (${sport})` : 'FIT activity', points }]
        : [];
    const rawText = JSON.stringify({ recordCount: records.length, trackPoints: points.length, sessions: data.sessions || [] }, null, 2);
    return finalizeDocument('fit', rawText, features);
};

const extractKmzText = async (buffer: ArrayBuffer) => {
    const zip = await JSZip.loadAsync(buffer);
    const entries = Object.values(zip.files).filter(file => !file.dir && !file.name.toLowerCase().startsWith('__macosx/'));
    const preferred = entries.find(file => file.name.toLowerCase().endsWith('.kml')) ||
        entries.find(file => file.name.toLowerCase().endsWith('.gpx')) ||
        entries.find(file => file.name.toLowerCase().endsWith('.xml'));

    if (!preferred) {
        throw new Error('No KML or GPX payload was found inside the KMZ archive.');
    }

    return preferred.async('text');
};

const formatDistance = (meters: number) => {
    if (!Number.isFinite(meters) || meters <= 0) return null;
    if (meters >= 10_000) return `${(meters / 1000).toFixed(0)} km`;
    if (meters >= 1_000) return `${(meters / 1000).toFixed(1)} km`;
    return `${Math.round(meters)} m`;
};

const formatCount = (count: number, singular: string, plural: string) => `${count} ${count === 1 ? singular : plural}`;

const project = (lat: number, lon: number, zoom: number) => {
    const scale = TILE_SIZE * (2 ** zoom);
    const sinLat = Math.sin((lat * Math.PI) / 180);
    return {
        x: ((lon + 180) / 360) * scale,
        y: (0.5 - (Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI))) * scale,
    };
};

const unproject = (x: number, y: number, zoom: number) => {
    const scale = TILE_SIZE * (2 ** zoom);
    const lon = (x / scale) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * y) / scale;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return { lat, lon };
};

const getFitView = (bounds: GeoBounds, width: number, height: number, padding = 40): ViewState => {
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

    const centerPx = {
        x: (project(bounds.maxLat, bounds.minLon, MIN_ZOOM).x + project(bounds.minLat, bounds.maxLon, MIN_ZOOM).x) / 2,
        y: (project(bounds.maxLat, bounds.minLon, MIN_ZOOM).y + project(bounds.minLat, bounds.maxLon, MIN_ZOOM).y) / 2,
    };
    const center = unproject(centerPx.x, centerPx.y, MIN_ZOOM);
    return { centerLat: center.lat, centerLon: center.lon, zoom: MIN_ZOOM };
};

const buildOpenStreetMapPageUrl = (lat: number, lon: number, zoom: number) =>
    `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${zoom}/${lat}/${lon}`;

const resolveSourceUrl = (fileUuid?: string, shareToken?: string) => {
    if (!shareToken && !fileUuid) {
        throw new Error('Missing file identifier');
    }
    return buildContentUrl(fileUuid, shareToken);
};

const getFeatureLabel = (feature: GeoFeature, index: number) => feature.name || `${feature.kind} ${index + 1}`;

const GeoMapPreview: React.FC<GeoMapPreviewProps> = ({
    fileUuid,
    filename,
    shareToken,
    compact = false,
    initialData,
}) => {
    const { t } = useTranslation();
    // The basemap is a third-party raster source. The geometry itself is in
    // the file, so without tiles the tracks and waypoints still draw — over an
    // empty backdrop, with a note saying why.
    const tileService = useExternalService('mapTiles');
    const tileTemplate = tileService.available ? tileService.url : null;
    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const [parseError, setParseError] = useState<string | null>(null);
    const [rawText, setRawText] = useState<string | null>(null);
    const [documentData, setDocumentData] = useState<GeoDocument | null>(null);
    const [viewMode, setViewMode] = useState<'map' | 'raw'>('map');
    const [view, setView] = useState<ViewState | null>(null);
    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
    const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const manualViewRef = useRef(false);
    const autoFitKeyRef = useRef<string | null>(null);
    const dragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        startView: ViewState;
    } | null>(null);

    const normalizeInitialData = useMemo(() => {
        if (typeof initialData === 'string') {
            const text = normalizeSourceText(initialData);
            return text.trim() ? text : null;
        }
        if (initialData instanceof ArrayBuffer) {
            return initialData.byteLength > 0 ? initialData : null;
        }
        return null;
    }, [initialData]);

    const sourceLabel = useMemo(() => {
        const lower = filename.toLowerCase();
        if (lower.endsWith('.kmz')) return 'KMZ';
        if (lower.endsWith('.gpx')) return 'GPX';
        if (lower.endsWith('.kml')) return 'KML';
        const ext = filename.split('.').pop()?.trim();
        return ext ? ext.toUpperCase() : 'MAP';
    }, [filename]);

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            setLoading(true);
            setFetchError(null);
            setParseError(null);
            setRawText(null);
            setDocumentData(null);
            setView(null);
            autoFitKeyRef.current = null;
            manualViewRef.current = false;
            setViewMode('map');

            try {
                const lower = filename.toLowerCase();
                const wantsZipExtraction = lower.endsWith('.kmz');
                const isBinarySource = lower.endsWith('.shp') || lower.endsWith('.fit');
                const isJsonSource = lower.endsWith('.geojson') || lower.endsWith('.topojson');

                if (isBinarySource) {
                    let buffer: ArrayBuffer;
                    if (normalizeInitialData instanceof ArrayBuffer) {
                        buffer = normalizeInitialData;
                    } else {
                        const response = await apiFetch(resolveSourceUrl(fileUuid, shareToken));
                        buffer = await response.arrayBuffer();
                    }
                    const parsed = lower.endsWith('.shp')
                        ? await parseShpDocument(buffer)
                        : await parseFitDocument(buffer);
                    if (cancelled) return;
                    setRawText(parsed.rawText);
                    setDocumentData(parsed);
                    return;
                }

                let sourceText: string;

                if (typeof normalizeInitialData === 'string') {
                    sourceText = normalizeInitialData;
                } else if (normalizeInitialData instanceof ArrayBuffer) {
                    sourceText = wantsZipExtraction
                        ? await extractKmzText(normalizeInitialData)
                        : decodeUtf8(normalizeInitialData);
                } else {
                    const response = await apiFetch(resolveSourceUrl(fileUuid, shareToken));
                    if (wantsZipExtraction) {
                        sourceText = await extractKmzText(await response.arrayBuffer());
                    } else {
                        sourceText = normalizeSourceText(await response.text());
                    }
                }

                if (cancelled) return;
                setRawText(sourceText);

                const parsed = isJsonSource
                    ? parseGeoJsonText(sourceText)
                    : parseGeoDocument(filename, sourceText);
                if (cancelled) return;
                setDocumentData(parsed);
            } catch (error) {
                if (cancelled) return;
                const message = error instanceof Error ? error.message : String(error);
                if (message.includes('XML') || message.includes('parse')) {
                    setParseError(message);
                } else {
                    setFetchError(message);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        load();
        return () => {
            cancelled = true;
        };
    }, [fileUuid, filename, normalizeInitialData, shareToken]);

    const setMapViewportRef = useCallback((node: HTMLDivElement | null) => {
        viewportRef.current = node;
        setViewportNode(node);
    }, []);

    useEffect(() => {
        if (!viewportNode) return;

        const updateSize = () => {
            setContainerSize({
                width: viewportNode.clientWidth,
                height: viewportNode.clientHeight,
            });
        };

        updateSize();

        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() => {
                updateSize();
            });
            observer.observe(viewportNode);
            return () => observer.disconnect();
        }

        window.addEventListener('resize', updateSize);
        return () => window.removeEventListener('resize', updateSize);
    }, [viewportNode]);

    const effectiveView = useMemo(() => {
        if (view) return view;
        const width = containerSize.width || viewportNode?.clientWidth || 0;
        const height = containerSize.height || viewportNode?.clientHeight || 0;
        if (documentData?.bounds && width > 0 && height > 0) {
            return getFitView(documentData.bounds, width, height, compact ? 24 : 40);
        }
        return { centerLat: 0, centerLon: 0, zoom: 2 };
    }, [compact, containerSize.height, containerSize.width, documentData?.bounds, view, viewportNode]);

    useEffect(() => {
        if (!documentData?.bounds || containerSize.width <= 0 || containerSize.height <= 0) return;
        if (manualViewRef.current && view) return;

        const padding = compact ? 24 : 40;
        const fitKey = [
            documentData.bounds.minLat,
            documentData.bounds.maxLat,
            documentData.bounds.minLon,
            documentData.bounds.maxLon,
            containerSize.width,
            containerSize.height,
            padding,
        ].join('|');

        if (autoFitKeyRef.current === fitKey) return;
        autoFitKeyRef.current = fitKey;
        setView(getFitView(documentData.bounds, containerSize.width, containerSize.height, padding));
    }, [compact, containerSize.height, containerSize.width, documentData?.bounds, view]);

    const pathFeatures = useMemo(() => documentData?.features.filter(feature => feature.points.length > 1) ?? [], [documentData?.features]);
    const primaryPath = pathFeatures[0] || null;
    const mapLink = documentData?.center
        ? buildOpenStreetMapPageUrl(effectiveView.centerLat, effectiveView.centerLon, effectiveView.zoom)
        : null;

    const zoomBy = (delta: number, anchor?: { clientX: number; clientY: number }) => {
        if (!documentData?.bounds && !view) return;
        manualViewRef.current = true;
        setView(prev => {
            const current = prev || effectiveView;
            const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.zoom + delta));
            if (nextZoom === current.zoom) return current;

            if (!anchor || !viewportNode) {
                return { ...current, zoom: nextZoom };
            }

            const rect = viewportNode.getBoundingClientRect();
            const width = Math.max(1, rect.width);
            const height = Math.max(1, rect.height);
            const anchorScreen = {
                x: anchor.clientX - rect.left,
                y: anchor.clientY - rect.top,
            };

            const centerPx = project(current.centerLat, current.centerLon, current.zoom);
            const topLeft = {
                x: centerPx.x - (width / 2),
                y: centerPx.y - (height / 2),
            };
            const anchorGeo = unproject(topLeft.x + anchorScreen.x, topLeft.y + anchorScreen.y, current.zoom);
            const anchorPxNext = project(anchorGeo.lat, anchorGeo.lon, nextZoom);
            const nextCenterPx = {
                x: anchorPxNext.x - anchorScreen.x + (width / 2),
                y: anchorPxNext.y - anchorScreen.y + (height / 2),
            };
            const nextCenter = unproject(nextCenterPx.x, nextCenterPx.y, nextZoom);
            return {
                centerLat: nextCenter.lat,
                centerLon: nextCenter.lon,
                zoom: nextZoom,
            };
        });
    };

    const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
        if (!documentData?.bounds || viewMode !== 'map') return;
        event.preventDefault();
        const wheelDelta = Math.max(-0.6, Math.min(0.6, -event.deltaY / 360));
        const normalizedDelta = Math.abs(wheelDelta) < 0.08
            ? (wheelDelta < 0 ? -0.08 : 0.08)
            : wheelDelta;
        zoomBy(normalizedDelta, { clientX: event.clientX, clientY: event.clientY });
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        if (!documentData?.bounds || viewMode !== 'map') return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(MAP_IGNORED_SELECTOR)) return;
        event.preventDefault();
        zoomBy(1, { clientX: event.clientX, clientY: event.clientY });
    };

    const stopMapControlPointer = (event: React.PointerEvent<HTMLElement>) => {
        event.stopPropagation();
    };

    const fitToData = () => {
        if (!documentData?.bounds || containerSize.width <= 0 || containerSize.height <= 0) return;
        manualViewRef.current = false;
        setView(getFitView(documentData.bounds, containerSize.width, containerSize.height, compact ? 24 : 40));
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !documentData?.bounds || viewMode !== 'map') return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(MAP_IGNORED_SELECTOR)) return;

        manualViewRef.current = true;
        dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            startView: effectiveView,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;

        const startCenterPx = project(drag.startView.centerLat, drag.startView.centerLon, drag.startView.zoom);
        const nextCenterPx = {
            x: startCenterPx.x - (event.clientX - drag.startX),
            y: startCenterPx.y - (event.clientY - drag.startY),
        };
        const nextCenter = unproject(nextCenterPx.x, nextCenterPx.y, drag.startView.zoom);
        setView({
            centerLat: nextCenter.lat,
            centerLon: nextCenter.lon,
            zoom: drag.startView.zoom,
        });
    };

    const clearDrag = (event: React.PointerEvent<HTMLDivElement>) => {
        if (dragRef.current?.pointerId === event.pointerId) {
            dragRef.current = null;
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    // The chips stay inline styles: the shared vocabulary has classes for a bar,
    // a note and a card, but none for a static pill badge, so the literals became
    // tokens with no class to move to - `--info-soft` for the format mark and
    // `--success-soft` for the distance (the two that state something), plain
    // `--surface-hover` for the two neutral counters. Reported as a gap.
    const headerChips = (
        <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-4)',
            flexWrap: 'wrap',
        }}>
            <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--space-3)',
                padding: 'var(--space-3) var(--space-4)',
                borderRadius: 'var(--radius-pill)',
                background: 'var(--info-soft)',
                color: 'var(--info)',
                fontSize: 'var(--text-2)',
                fontWeight: 'var(--weight-bold)',
                letterSpacing: '0.04em',
            }}>
                <Map size={13} />
                {sourceLabel}
            </span>
            <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--space-3)',
                padding: 'var(--space-3) var(--space-4)',
                borderRadius: 'var(--radius-pill)',
                background: 'var(--surface-hover)',
                color: 'var(--text-primary)',
                fontSize: 'var(--text-2)',
                fontWeight: 'var(--weight-semibold)',
            }}>
                <Route size={13} />
                {formatCount(documentData?.features.length || 0, t('preview.geoMap.feature', 'feature'), t('preview.geoMap.features', 'features'))}
            </span>
            <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 'var(--space-3)',
                padding: 'var(--space-3) var(--space-4)',
                borderRadius: 'var(--radius-pill)',
                background: 'var(--surface-hover)',
                color: 'var(--text-primary)',
                fontSize: 'var(--text-2)',
                fontWeight: 'var(--weight-semibold)',
            }}>
                <MapPin size={13} />
                {formatCount(documentData?.pointCount || 0, t('preview.geoMap.point', 'point'), t('preview.geoMap.points', 'points'))}
            </span>
            {documentData && formatDistance(documentData.distanceMeters) && (
                <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 'var(--space-3)',
                    padding: 'var(--space-3) var(--space-4)',
                    borderRadius: 'var(--radius-pill)',
                    background: 'var(--success-soft)',
                    color: 'var(--success)',
                    fontSize: 'var(--text-2)',
                    fontWeight: 'var(--weight-semibold)',
                }}>
                    <Route size={13} />
                    {formatDistance(documentData.distanceMeters)}
                </span>
            )}
        </div>
    );

    const renderLoading = () => (
        <div className="status-pane status-pane--filled" style={{ minHeight: compact ? '220px' : '320px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                <Loader2 size={compact ? 20 : 28} className="animate-spin" />
                <span style={{ fontSize: 'var(--text-3)' }}>
                    {t('preview.geoMap.loading', 'Loading map preview...')}
                </span>
            </div>
        </div>
    );

    const renderError = (title: string, details?: string | null) => (
        <div className="status-pane status-pane--filled status-pane--padded status-pane--error" style={{ minHeight: compact ? '220px' : '320px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-4)', maxWidth: '480px' }}>
                <AlertCircle size={compact ? 26 : 36} />
                <strong style={{ fontSize: compact ? 'var(--text-3)' : 'var(--text-4)' }}>{title}</strong>
                {details && (
                    /* The pane carries `.status-pane--error`, so the title above
                       inherits `--danger`; the detail steps DOWN to secondary text
                       rather than to a second, paler red, which the token layer has
                       no name for and which would invert to a dark smudge on the
                       light theme's pale canvas. */
                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)' }}>
                        {details}
                    </span>
                )}
            </div>
        </div>
    );

    const renderNoData = () => (
        <div className="status-pane status-pane--filled status-pane--padded" style={{ minHeight: compact ? '220px' : '320px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-4)', maxWidth: '420px' }}>
                <Route size={compact ? 24 : 34} />
                <strong style={{ fontSize: compact ? 'var(--text-3)' : 'var(--text-4)' }}>
                    {t('preview.geoMap.noCoordinates', 'No coordinates found in this file.')}
                </strong>
                {rawText && !compact && (
                    <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-secondary)', lineHeight: 'var(--leading-normal)' }}>
                        {t('preview.geoMap.noDataHint', 'The raw source is still available in the Raw tab.')}
                    </span>
                )}
            </div>
        </div>
    );

    const renderMap = () => {
        if (fetchError) {
            return renderError(
                t('preview.geoMap.fetchFailed', 'Failed to load map data.'),
                fetchError
            );
        }

        if (parseError) {
            return renderError(
                t('preview.geoMap.parseFailed', 'Could not parse this map file.'),
                parseError
            );
        }

        if (!documentData || documentData.features.length === 0 || !documentData.bounds) {
            return renderNoData();
        }

        const width = Math.max(1, containerSize.width || viewportNode?.clientWidth || 0);
        const height = Math.max(1, containerSize.height || viewportNode?.clientHeight || 0);
        const viewZoom = effectiveView.zoom;
        const tileZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(viewZoom)));
        const zoomScale = 2 ** (viewZoom - tileZoom);
        const centerPx = project(effectiveView.centerLat, effectiveView.centerLon, tileZoom);
        const topLeft = {
            x: centerPx.x - (width / (2 * zoomScale)),
            y: centerPx.y - (height / (2 * zoomScale)),
        };
        const tileStartX = Math.floor(topLeft.x / TILE_SIZE);
        const tileEndX = Math.floor((topLeft.x + (width / zoomScale)) / TILE_SIZE);
        const tileStartY = Math.floor(topLeft.y / TILE_SIZE);
        const tileEndY = Math.floor((topLeft.y + (height / zoomScale)) / TILE_SIZE);
        const tileCount = 2 ** tileZoom;
        const displayTileSize = TILE_SIZE * zoomScale;
        const tiles: Array<{ x: number; y: number; key: string; src: string; left: number; top: number }> = [];

        for (let tileX = tileStartX; tileX <= tileEndX; tileX += 1) {
            const wrappedX = ((tileX % tileCount) + tileCount) % tileCount;
            for (let tileY = tileStartY; tileY <= tileEndY; tileY += 1) {
                if (tileY < 0 || tileY >= tileCount) continue;
                if (!tileTemplate) continue;
                tiles.push({
                    x: tileX,
                    y: tileY,
                    key: `${tileZoom}:${tileX}:${tileY}`,
                    src: formatTileUrl(tileTemplate, { z: tileZoom, x: wrappedX, y: tileY }),
                    left: ((tileX * TILE_SIZE) - topLeft.x) * zoomScale,
                    top: ((tileY * TILE_SIZE) - topLeft.y) * zoomScale,
                });
            }
        }

        const pointToScreen = (point: GeoPoint) => {
            const projected = project(point.lat, point.lon, tileZoom);
            return {
                x: (projected.x - topLeft.x) * zoomScale,
                y: (projected.y - topLeft.y) * zoomScale,
            };
        };

        const primaryStart = primaryPath?.points[0] || null;
        const primaryEnd = primaryPath ? primaryPath.points[primaryPath.points.length - 1] : null;

        return (
            <div
                ref={setMapViewportRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={clearDrag}
                onPointerCancel={clearDrag}
                onWheel={handleWheel}
                onDoubleClick={handleDoubleClick}
                /* The basemap is the file's own pixels, so the rectangle it
                   occupies is a media stage. `.vw-stage` brings the fixed
                   `--media-ground` that raster tiles are judged against - a
                   lightbox does not change colour because the room did - along
                   with the relative position and the clipping this element used to
                   declare inline. It replaces a hand-rolled two-layer backdrop (a
                   near-black gradient with blue and green radial glows painted
                   over it) that no token names and that only ever showed through
                   where the basemap was missing. `--grab` owns the cursor, and
                   flipping it on `:active` is also more honest than the
                   `dragRef.current` read it replaces: writing to a ref does not
                   re-render, so that expression was evaluated against whatever the
                   previous paint happened to leave behind. */
                className="vw-stage vw-stage--grab"
                style={{
                    width: '100%',
                    height: '100%',
                    minHeight: compact ? '240px' : '320px',
                    borderRadius: compact ? 'var(--radius-4)' : '0 0 var(--radius-4) var(--radius-4)',
                    touchAction: 'none',
                }}
            >
                {tiles.map((tile) => (
                    <img
                        key={tile.key}
                        src={tile.src}
                        alt=""
                        loading="lazy"
                        style={{
                            position: 'absolute',
                            left: `${tile.left}px`,
                            top: `${tile.top}px`,
                            width: `${displayTileSize}px`,
                            height: `${displayTileSize}px`,
                            objectFit: 'cover',
                            userSelect: 'none',
                            pointerEvents: 'none',
                            opacity: 0.98,
                            transition: 'left var(--duration-fast) linear, top var(--duration-fast) linear, width var(--duration-fast) linear, height var(--duration-fast) linear',
                        }}
                    />
                ))}

                <svg
                    width={width}
                    height={height}
                    viewBox={`0 0 ${Math.max(width, 1)} ${Math.max(height, 1)}`}
                    style={{
                        position: 'absolute',
                        inset: 0,
                        pointerEvents: 'none',
                    }}
                >
                    {documentData.features.map((feature, index) => {
                        const points = feature.kind === 'polygon' ? closeRing(feature.points) : feature.points;
                        if (points.length === 0) return null;
                        const screenPoints = points.map(pointToScreen);
                        const color = FEATURE_COLORS[index % FEATURE_COLORS.length];

                        if (feature.kind === 'polygon') {
                            return (
                                <polygon
                                    key={feature.id}
                                    points={screenPoints.map(point => `${point.x},${point.y}`).join(' ')}
                                    fill={color}
                                    fillOpacity={0.16}
                                    stroke={color}
                                    strokeOpacity={0.85}
                                    strokeWidth={2}
                                    strokeLinejoin="round"
                                />
                            );
                        }

                        return (
                            <polyline
                                key={feature.id}
                                points={screenPoints.map(point => `${point.x},${point.y}`).join(' ')}
                                fill="none"
                                stroke={color}
                                strokeWidth={feature.kind === 'line' ? 2 : 3}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                                strokeOpacity={0.92}
                            />
                        );
                    })}
                </svg>

                {/* Marker furniture - the fill, the white ring and the drop
                    shadow - is drawing data and stays exactly as written; see
                    FEATURE_COLORS at the top of the file. */}
                {documentData.features.map((feature, index) => {
                    if (feature.points.length !== 1) return null;
                    const screen = pointToScreen(feature.points[0]);
                    const label = getFeatureLabel(feature, index);
                    const color = feature.kind === 'waypoint' ? WAYPOINT_COLOR : FEATURE_COLORS[index % FEATURE_COLORS.length];
                    return (
                        <div
                            key={feature.id}
                            title={label}
                            style={{
                                position: 'absolute',
                                left: `${screen.x}px`,
                                top: `${screen.y}px`,
                                transform: 'translate(-50%, -100%)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: 'var(--space-2)',
                                pointerEvents: 'none',
                                transition: 'left var(--duration-fast) linear, top var(--duration-fast) linear',
                            }}
                        >
                            <div style={{
                                width: '14px',
                                height: '14px',
                                borderRadius: 'var(--radius-pill)',
                                border: '2px solid rgba(255,255,255,0.9)',
                                background: color,
                                boxShadow: '0 0 0 6px rgba(0,0,0,0.12), 0 6px 14px rgba(0,0,0,0.25)',
                            }} />
                        </div>
                    );
                })}

                {primaryStart && (
                    <div
                        title={t('preview.geoMap.start', 'Start')}
                        style={{
                            position: 'absolute',
                            left: `${pointToScreen(primaryStart).x}px`,
                            top: `${pointToScreen(primaryStart).y}px`,
                            transform: 'translate(-50%, -100%)',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 'var(--space-2)',
                            pointerEvents: 'none',
                            transition: 'left var(--duration-fast) linear, top var(--duration-fast) linear',
                        }}
                    >
                        <div style={{
                            width: '18px',
                            height: '18px',
                            borderRadius: 'var(--radius-pill)',
                            background: START_COLOR,
                            border: '2px solid rgba(255,255,255,0.9)',
                            boxShadow: '0 0 0 6px rgba(34,197,94,0.14), 0 6px 16px rgba(0,0,0,0.3)',
                        }} />
                        {/* The letter is a LABEL drawn on the map rather than part
                            of the marker, so it takes `.vw-plate` and the
                            `--on-media-*` family with it. Its old
                            `border: 1px solid var(--border-color)` was the exact
                            bug that family exists to prevent: in the light theme
                            that token is a dark tint, i.e. invisible on a
                            near-black plate. Only the pill's proportions stay
                            inline - the base plate is sized for a coordinate
                            readout, not for one glyph. */}
                        <span
                            className="vw-plate"
                            style={{
                                fontSize: 'var(--text-1)',
                                fontWeight: 'var(--weight-bold)',
                                padding: 'var(--space-1) var(--space-3)',
                                borderRadius: 'var(--radius-pill)',
                            }}
                        >
                            S
                        </span>
                    </div>
                )}

                {primaryEnd && (!primaryStart || !pointsEqual(primaryStart, primaryEnd)) && (
                    <div
                        title={t('preview.geoMap.end', 'End')}
                        style={{
                            position: 'absolute',
                            left: `${pointToScreen(primaryEnd).x}px`,
                            top: `${pointToScreen(primaryEnd).y}px`,
                            transform: 'translate(-50%, -100%)',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 'var(--space-2)',
                            pointerEvents: 'none',
                            transition: 'left var(--duration-fast) linear, top var(--duration-fast) linear',
                        }}
                    >
                        <div style={{
                            width: '18px',
                            height: '18px',
                            borderRadius: 'var(--radius-pill)',
                            background: END_COLOR,
                            border: '2px solid rgba(255,255,255,0.9)',
                            boxShadow: '0 0 0 6px rgba(239,68,68,0.14), 0 6px 16px rgba(0,0,0,0.3)',
                        }} />
                        <span
                            className="vw-plate"
                            style={{
                                fontSize: 'var(--text-1)',
                                fontWeight: 'var(--weight-bold)',
                                padding: 'var(--space-1) var(--space-3)',
                                borderRadius: 'var(--radius-pill)',
                            }}
                        >
                            E
                        </span>
                    </div>
                )}

                <div style={{
                    position: 'absolute',
                    top: '12px',
                    right: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 'var(--space-4)',
                    pointerEvents: 'none',
                }}>
                    {/* The fit / zoom / open-externally cluster sits ON the map,
                        so it becomes a plate holding `.vw-media-btn` controls
                        rather than four of the app's `.ui-secondary-action`
                        buttons: that class is chrome, and in the light theme it
                        resolves to near-black glyphs on a 6%-black wash, which is
                        unreadable over street tiles. The plate also gives the
                        cluster one dark translucent ground, which is what keeps
                        light glyphs legible over a basemap that is mostly pale. */}
                    <div
                        className="vw-plate"
                        style={{
                            pointerEvents: 'auto',
                            position: 'relative',
                            zIndex: 4,
                        }}
                    >
                        <button
                            type="button"
                            className="vw-media-btn"
                            onPointerDown={stopMapControlPointer}
                            onClick={fitToData}
                            disabled={!documentData?.bounds}
                            title={t('preview.geoMap.fit', 'Fit to data')}
                            style={{ width: compact ? '34px' : '38px', height: compact ? '34px' : '38px', padding: 0 }}
                        >
                            <Crosshair size={16} />
                        </button>
                        <button
                            type="button"
                            className="vw-media-btn"
                            onPointerDown={stopMapControlPointer}
                            onClick={() => zoomBy(-1)}
                            disabled={!documentData?.bounds}
                            title={t('preview.geoMap.zoomOut', 'Zoom out')}
                            style={{ width: compact ? '34px' : '38px', height: compact ? '34px' : '38px', padding: 0 }}
                        >
                            <Minus size={16} />
                        </button>
                        <button
                            type="button"
                            className="vw-media-btn"
                            onPointerDown={stopMapControlPointer}
                            onClick={() => zoomBy(1)}
                            disabled={!documentData?.bounds}
                            title={t('preview.geoMap.zoomIn', 'Zoom in')}
                            style={{ width: compact ? '34px' : '38px', height: compact ? '34px' : '38px', padding: 0 }}
                        >
                            <Plus size={16} />
                        </button>
                        {mapLink && (
                            <a
                                href={mapLink}
                                target="_blank"
                                rel="noreferrer"
                                className="vw-media-btn"
                                onPointerDown={stopMapControlPointer}
                                title={t('preview.geoMap.openMap', 'Open in OpenStreetMap')}
                                /* `.vw-media-btn` already centres its glyph, so
                                   only the square footprint and the anchor's
                                   underline reset stay here. */
                                style={{
                                    width: compact ? '34px' : '38px',
                                    height: compact ? '34px' : '38px',
                                    padding: 0,
                                    textDecoration: 'none',
                                }}
                            >
                                <ExternalLink size={15} />
                            </a>
                        )}
                    </div>
                </div>

                {/* Nothing to attribute when no tiles were drawn. */}
                {tileService.available && (
                    <div style={{
                        position: 'absolute',
                        left: '12px',
                        bottom: '12px',
                        pointerEvents: 'none',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-3)',
                    }}>
                        {/* Attribution is printed over the tiles it credits, so it
                            is a plate. `.vw-plate` already carries every one of
                            the ten declarations this block spelled out: the
                            translucent near-black ground, the hairline that keeps
                            it visible over dark aerial imagery, the blur and
                            `--on-media-text`. */}
                        <div className="vw-plate">
                            {t('preview.geoMap.attribution', 'Map data © OpenStreetMap contributors')}
                        </div>
                    </div>
                )}

                {!tileService.isLoading && !tileService.available && (
                    <div className="geo-map-tiles-missing">
                        <ExternalServiceUnavailable service="mapTiles" state={tileService} compact />
                    </div>
                )}

                {compact && documentData.features.length > 1 && (
                    <div style={{
                        position: 'absolute',
                        right: '12px',
                        bottom: '12px',
                        pointerEvents: 'none',
                    }}>
                        <div className="vw-plate">
                            {formatCount(documentData.features.length, t('preview.geoMap.segment', 'segment'), t('preview.geoMap.segments', 'segments'))}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderRaw = () => {
        if (!rawText) {
            return renderNoData();
        }

        return (
            /* The Raw tab is the file speaking, so it is a code listing: the region
               takes `.vw-code--pane` for the `--code-bg` ground it used to write as
               a near-black literal, and the listing takes `.vw-code`, which is
               where the mono face, the reading size and `--syntax-plain` live. The
               class has to sit on the `<pre>` rather than be inherited from the
               region, because the UA stylesheet sets `font-family: monospace` on
               `pre` directly and a rule that matches the element beats an
               inherited value. */
            <div
                className="vw-code--pane scrollbar-hidden"
                style={{
                    width: '100%',
                    height: '100%',
                    minHeight: compact ? '240px' : '320px',
                    overflow: 'auto',
                    borderRadius: compact ? 'var(--radius-4)' : '0 0 var(--radius-4) var(--radius-4)',
                    border: '1px solid var(--border-color)',
                }}
            >
                <pre
                    className="vw-code"
                    style={{
                        margin: 0,
                        padding: compact ? 'var(--space-5) var(--space-5) calc(12px + env(safe-area-inset-bottom))' : 'var(--space-6) var(--space-6) calc(16px + env(safe-area-inset-bottom))',
                        lineHeight: 'var(--leading-normal)',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                    }}
                >
                    {rawText}
                </pre>
            </div>
        );
    };

    if (loading) {
        return renderLoading();
    }

    if (fetchError) {
        return renderError(
            t('preview.geoMap.fetchFailed', 'Failed to load map data.'),
            fetchError
        );
    }

    const body = compact || viewMode === 'map' ? renderMap() : renderRaw();

    return (
        <div
            className="vw-shell"
            style={{
                minHeight: compact ? '240px' : '320px',
                borderRadius: compact ? 'var(--radius-4)' : '0 0 var(--radius-4) var(--radius-4)',
            }}
        >
            {/* The strip of format chips and the Map / Raw tabs is the viewer's own
                header, which is what `--viewer-bar` - and so `.vw-bar` - exists
                for. It does lift the strip off the body where the hand-written
                `rgba(0,0,0,0.18)` sank it a shade into the shell, but that wash was
                a tint rather than a relationship: the bar sits ABOVE the content
                here, not pinned over a scrolling list, which is the case
                `--bar-sunken` is for. `flex-direction` and `align-items` are
                pinned back to what this element already had, because the row
                inside it distributes the chips against the tabs itself and would
                otherwise shrink to its own content. */}
            <div
                className="vw-bar"
                style={{
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    padding: compact ? 'var(--space-5) var(--space-5) var(--space-4)' : 'var(--space-5) var(--space-6) var(--space-5)',
                    gap: 'var(--space-4)',
                }}
            >
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 'var(--space-5)',
                    flexWrap: 'wrap',
                }}>
                    {headerChips}
                    {!compact && documentData && (
                        <ViewModeTabs
                            active={viewMode}
                            onChange={setViewMode}
                            items={[
                                { key: 'map', label: <><Map size={14} />{t('preview.geoMap.map', 'Map')}</> },
                                { key: 'raw', label: <><FileText size={14} />{t('preview.geoMap.raw', 'Raw')}</> },
                            ]}
                        />
                    )}
                </div>
            </div>

            <div style={{ flex: 1, minHeight: 0 }}>
                {body}
            </div>
        </div>
    );
};

export default GeoMapPreview;

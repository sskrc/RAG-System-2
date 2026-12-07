import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { type GeoExtra, type GeoFeat, emptyExtra } from '../geo/types';
import { MAX_FEATURES } from '../geo/limits';
import { FILL_ALPHA, colorForLayer } from './palette';

// Mapbox Vector Tiles: a lone .mvt / .pbf, and the tiles inside PMTiles and
// MBTiles. Decoded with @mapbox/vector-tile (pure JS; pbf/compile, which uses
// new Function, is never imported).

export const decodeMvt = (bytes: Uint8Array): VectorTile => new VectorTile(new PbfReader(bytes));

/** Draws a decoded tile into `ctx` scaled to `size` pixels. */
export function drawMvt(ctx: CanvasRenderingContext2D, tile: VectorTile, size: number): void {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    Object.keys(tile.layers).forEach((name, li) => {
        const layer = tile.layers[name];
        const scale = size / layer.extent;
        const color = colorForLayer(li);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        for (let i = 0; i < layer.length; i++) {
            const f = layer.feature(i);
            const rings = f.loadGeometry();
            if (f.type === 1) {
                for (const ring of rings) for (const pt of ring) { ctx.beginPath(); ctx.arc(pt.x * scale, pt.y * scale, 2.5, 0, Math.PI * 2); ctx.fill(); }
                continue;
            }
            ctx.beginPath();
            for (const ring of rings) {
                ring.forEach((pt, k) => (k === 0 ? ctx.moveTo(pt.x * scale, pt.y * scale) : ctx.lineTo(pt.x * scale, pt.y * scale)));
                if (f.type === 3) ctx.closePath();
            }
            if (f.type === 3) { ctx.globalAlpha = FILL_ALPHA; ctx.fill('evenodd'); ctx.globalAlpha = 1; }
            ctx.lineWidth = 1.2;
            ctx.stroke();
        }
    });
}

interface MvtSummary { layers: { name: string; features: number; extent: number; types: string }[] }

function summarizeMvt(tile: VectorTile): MvtSummary {
    return {
        layers: Object.keys(tile.layers).map((name) => {
            const l = tile.layers[name];
            const kinds = new Set<string>();
            for (let i = 0; i < l.length; i++) kinds.add(['Unknown', 'Point', 'LineString', 'Polygon'][l.feature(i).type] ?? 'Unknown');
            return { name, features: l.length, extent: l.extent, types: [...kinds].join(', ') };
        }),
    };
}

/** z/x/y out of a file name ("14-8801-5371.pbf", "14/8801/5371.mvt"), or null. */
const tileCoordsOf = (filename: string): { z: number; x: number; y: number } | null => {
    const m = /(\d{1,2})[-_/. ](\d{1,7})[-_/. ](\d{1,7})(?:\.[^/]*)?$/.exec(filename);
    if (!m) return null;
    const z = Number(m[1]); const x = Number(m[2]); const y = Number(m[3]);
    return z <= 24 && x < 2 ** z && y < 2 ** z ? { z, x, y } : null;
};

/** A lone tile as features: on the map when z/x/y are known, otherwise a plan in tile units (y up). */
export function readMvtFile(bytes: Uint8Array, filename: string): GeoExtra {
    const tile = decodeMvt(bytes);
    const at = tileCoordsOf(filename);
    const out = emptyExtra('MVT', '');
    const summary = summarizeMvt(tile);
    out.planar = !at;
    if (at) out.notes.push('tilePlaced'); else out.notes.push('tilePlan');
    const n = 2 ** (at?.z ?? 0);
    const toPt = (px: number, py: number, extent: number) => {
        if (!at) return { lat: -py, lon: px };
        const fx = (at.x + px / extent) / n;
        const fy = (at.y + py / extent) / n;
        return { lon: fx * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * fy))) * 180) / Math.PI };
    };
    let count = 0;
    Object.keys(tile.layers).forEach((name) => {
        const layer = tile.layers[name];
        for (let i = 0; i < layer.length && count < MAX_FEATURES; i++) {
            const f = layer.feature(i);
            const rings = f.loadGeometry();
            const mk = (kind: GeoFeat['kind'], pts: { x: number; y: number }[], sub: number): GeoFeat => ({
                id: `mvt-${count}-${sub}`, kind, name: `${name}${f.id != null ? ` #${f.id}` : ''}`, points: pts.map((p) => toPt(p.x, p.y, layer.extent)),
            });
            if (f.type === 1) { rings.forEach((r, k) => r.length && out.features.push(mk('point', r.slice(0, 1), k))); }
            else rings.forEach((r, k) => r.length > 1 && out.features.push(mk(f.type === 3 ? 'polygon' : 'line', r, k)));
            count += 1;
        }
    });
    out.facts.push({ labelKey: 'layers', value: String(summary.layers.length) });
    if (at) out.facts.push({ labelKey: 'tile', value: `${at.z}/${at.x}/${at.y}` });
    out.tables.push({
        titleKey: 'mvtLayers', headers: ['layer', 'features', 'extent', 'geometry'],
        rows: summary.layers.map((l) => [l.name, String(l.features), String(l.extent), l.types]),
    });
    out.rawText = JSON.stringify(summary, null, 2);
    return out;
}

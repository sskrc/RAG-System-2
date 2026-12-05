// Drawing a tile map onto a canvas: Tiled layers (orthogonal grid), LDtk
// levels. A tileset whose picture is not available is drawn as flat colours
// keyed by tile id.

import { idColor, TILE_MAP } from './palette';
import type { LdtkLevel, LdtkProject, TmxMap, Tileset } from './tiled';

/** A tileset with its picture, when it could be read next to the map. */
export interface TileSource { set: Tileset; image: ImageBitmap | null }

const FLIP_H = 0x80000000, FLIP_V = 0x40000000, FLIP_D = 0x20000000, FLIP_ROT = 0x10000000;

const MAX_SIDE = 8192;
const MAX_PIXELS = 16 * 1024 * 1024;

const fitScale = (width: number, height: number): number => Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));

export interface Extent { x: number; y: number; width: number; height: number; scale: number }

export function tmxExtent(map: TmxMap): Extent {
    let x0 = 0, y0 = 0, x1 = map.width * map.tilewidth, y1 = map.height * map.tileheight;
    if (map.infinite) {
        x1 = 0; y1 = 0;
        for (const l of map.layers) {
            if (l.kind !== 'tile') continue;
            x0 = Math.min(x0, l.x0 * map.tilewidth); y0 = Math.min(y0, l.y0 * map.tileheight);
            x1 = Math.max(x1, (l.x0 + l.width) * map.tilewidth); y1 = Math.max(y1, (l.y0 + l.height) * map.tileheight);
        }
    }
    const width = Math.max(1, x1 - x0), height = Math.max(1, y1 - y0);
    return { x: x0, y: y0, width, height, scale: fitScale(width, height) };
}

/** The tileset a gid belongs to: the one with the highest firstgid not above it. */
function sourceOf(sources: TileSource[], gid: number): TileSource | null {
    let best: TileSource | null = null;
    for (const s of sources) if (s.set.firstgid <= gid && (!best || s.set.firstgid > best.set.firstgid)) best = s;
    return best;
}

function drawTile(ctx: CanvasRenderingContext2D, src: TileSource | null, gid: number, raw: number, dx: number, dy: number, tw: number, th: number): void {
    const id = gid - (src?.set.firstgid ?? 0);
    const flips = raw & (FLIP_H | FLIP_V | FLIP_D | FLIP_ROT);
    if (flips) {
        ctx.save();
        ctx.translate(dx + tw / 2, dy + th / 2);
        if (raw & FLIP_D) { ctx.transform(0, 1, 1, 0, 0, 0); }
        ctx.scale(raw & FLIP_H ? -1 : 1, raw & FLIP_V ? -1 : 1);
        ctx.translate(-tw / 2, -th / 2);
        paint(ctx, src, id, gid, 0, 0, tw, th);
        ctx.restore();
    } else paint(ctx, src, id, gid, dx, dy, tw, th);
}

function paint(ctx: CanvasRenderingContext2D, src: TileSource | null, id: number, gid: number, dx: number, dy: number, tw: number, th: number): void {
    const set = src?.set;
    if (src?.image && set && set.image) {
        const cols = set.columns || Math.max(1, Math.floor((src.image.width - set.margin * 2 + set.spacing) / (set.tilewidth + set.spacing)));
        const sx = set.margin + (id % cols) * (set.tilewidth + set.spacing);
        const sy = set.margin + Math.floor(id / cols) * (set.tileheight + set.spacing);
        ctx.drawImage(src.image, sx, sy, set.tilewidth, set.tileheight, dx, dy, tw, th);
    } else {
        ctx.fillStyle = idColor(gid);
        ctx.fillRect(dx, dy, tw, th);
    }
}

/** Draws every visible layer of `map` (tile layers, then object outlines). */
export function drawTmx(ctx: CanvasRenderingContext2D, map: TmxMap, sources: TileSource[], hidden: ReadonlySet<number>, extent: Extent): void {
    ctx.save();
    ctx.scale(extent.scale, extent.scale);
    ctx.translate(-extent.x, -extent.y);
    ctx.imageSmoothingEnabled = false;
    const { tilewidth: tw, tileheight: th } = map;
    map.layers.forEach((layer, li) => {
        if (hidden.has(li) || !layer.visible) return;
        ctx.globalAlpha = layer.opacity;
        if (layer.kind === 'tile') {
            for (let y = 0; y < layer.height; y++) {
                for (let x = 0; x < layer.width; x++) {
                    const raw = layer.gids[y * layer.width + x];
                    if (!raw) continue;
                    const gid = raw & 0x0fffffff;
                    drawTile(ctx, sourceOf(sources, gid), gid, raw, (layer.x0 + x) * tw + layer.offsetx, (layer.y0 + y) * th + layer.offsety, tw, th);
                }
            }
        } else {
            ctx.strokeStyle = TILE_MAP.object;
            ctx.lineWidth = 1 / extent.scale;
            for (const o of layer.objects) ctx.strokeRect(o.x + layer.offsetx, o.y + layer.offsety, o.width || tw / 2, o.height || th / 2);
        }
    });
    ctx.restore();
}

export function ldtkExtent(level: LdtkLevel): Extent {
    const width = Math.max(1, level.w), height = Math.max(1, level.h);
    return { x: 0, y: 0, width, height, scale: fitScale(width, height) };
}

/** An LDtk level: layers from the bottom of the stack up (the file lists the top one first). */
export function drawLdtkLevel(ctx: CanvasRenderingContext2D, project: LdtkProject, level: LdtkLevel, images: Map<number, ImageBitmap | null>, hidden: ReadonlySet<number>, extent: Extent): void {
    ctx.save();
    ctx.scale(extent.scale, extent.scale);
    ctx.imageSmoothingEnabled = false;
    for (let li = level.layers.length - 1; li >= 0; li--) {
        const layer = level.layers[li];
        if (hidden.has(li) || !layer.visible) continue;
        ctx.globalAlpha = layer.opacity;
        const g = layer.gridSize;
        if (layer.cells) {
            for (let y = 0; y < layer.rows; y++) {
                for (let x = 0; x < layer.cols; x++) {
                    const v = layer.cells[y * layer.cols + x];
                    if (!v) continue;
                    ctx.fillStyle = layer.values.get(v) ?? idColor(v);
                    ctx.fillRect(x * g, y * g, g, g);
                }
            }
        }
        if (layer.tiles.length) {
            const image = layer.tilesetUid !== null ? images.get(layer.tilesetUid) ?? null : null;
            const tg = project.tilesets.find((t) => t.uid === layer.tilesetUid)?.tileGridSize ?? g;
            for (const t of layer.tiles) {
                ctx.save();
                ctx.translate(t.x + g / 2, t.y + g / 2);
                ctx.scale(t.flip & 1 ? -1 : 1, t.flip & 2 ? -1 : 1);
                if (image) ctx.drawImage(image, t.sx, t.sy, tg, tg, -g / 2, -g / 2, g, g);
                else { ctx.fillStyle = idColor(t.sx * 7 + t.sy); ctx.fillRect(-g / 2, -g / 2, g, g); }
                ctx.restore();
            }
        }
        for (const e of layer.entities) {
            ctx.strokeStyle = e.color;
            ctx.lineWidth = 2 / extent.scale;
            ctx.strokeRect(e.x, e.y, e.w, e.h);
        }
    }
    ctx.restore();
}

// Tile maps: Tiled (.tmx, with its .tsx tilesets) and LDtk (.ldtk).
// https://doc.mapeditor.org/en/stable/reference/tmx-map-format/
// https://ldtk.io/json/

import { fail, inflateCapped, wrapperOf } from './binary';
import { TILE_MAP } from './palette';

const MAX_CELLS = 16_000_000;

export interface Tileset {
    firstgid: number;
    name: string;
    tilewidth: number;
    tileheight: number;
    tilecount: number;
    columns: number;
    margin: number;
    spacing: number;
    /** Image path as written, relative to the file that holds the tileset. */
    image: string;
    /** The external .tsx this tileset came from, relative to the map; empty when inline. */
    source: string;
}

export interface TmxObject { name: string; type: string; x: number; y: number; width: number; height: number }

export interface TmxLayer {
    kind: 'tile' | 'object';
    name: string;
    visible: boolean;
    opacity: number;
    offsetx: number;
    offsety: number;
    /** Tile layers: the cells (infinite maps are merged over `x0, y0`). */
    x0: number;
    y0: number;
    width: number;
    height: number;
    gids: Uint32Array;
    objects: TmxObject[];
}

export interface TmxMap {
    orientation: string;
    renderorder: string;
    width: number;
    height: number;
    tilewidth: number;
    tileheight: number;
    infinite: boolean;
    tilesets: Tileset[];
    layers: TmxLayer[];
    properties: [string, string][];
}

const num = (el: Element | null | undefined, name: string, d = 0): number => {
    const v = Number(el?.getAttribute(name));
    return Number.isFinite(v) && el?.hasAttribute(name) ? v : d;
};

/** A <tileset>'s own fields (shared by the inline element and a .tsx root). */
function readTileset(el: Element, firstgid: number, source: string): Tileset {
    const img = el.getElementsByTagName('image')[0];
    return {
        firstgid,
        name: el.getAttribute('name') ?? '',
        tilewidth: num(el, 'tilewidth', 16),
        tileheight: num(el, 'tileheight', 16),
        tilecount: num(el, 'tilecount', 0),
        columns: num(el, 'columns', 0),
        margin: num(el, 'margin', 0),
        spacing: num(el, 'spacing', 0),
        image: img?.getAttribute('source') ?? '',
        source,
    };
}

/** An external `.tsx` file: the tileset with the map's firstgid. */
export function parseTsx(xml: string, firstgid: number, source: string): Tileset {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'tileset') fail('not a tileset (.tsx)');
    return readTileset(root, firstgid, source);
}

function decodeBase64(s: string): Uint8Array {
    const bin = atob(s.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** The gids a <data> or <chunk> holds, `count` of them. */
function readCells(el: Element, count: number, enc: string, comp: string): Uint32Array {
    const out = new Uint32Array(count);
    if (enc === 'csv') {
        const parts = (el.textContent ?? '').split(',');
        for (let i = 0; i < count && i < parts.length; i++) out[i] = Number(parts[i].trim()) >>> 0;
        return out;
    }
    if (enc === 'base64') {
        let bytes = decodeBase64(el.textContent ?? '');
        if (comp === 'zstd') fail('zstd-compressed layer data is not supported');
        if (comp === 'gzip' || comp === 'zlib') bytes = inflateCapped(bytes, wrapperOf(bytes), count * 4 + 16);
        else if (comp) fail(`unknown compression ${comp}`);
        const n = Math.min(count, bytes.length >> 2);
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i < n; i++) out[i] = dv.getUint32(i * 4, true);
        return out;
    }
    // XML encoding: <tile gid="..."/> children.
    const tiles = el.getElementsByTagName('tile');
    for (let i = 0; i < count && i < tiles.length; i++) out[i] = num(tiles[i], 'gid', 0) >>> 0;
    return out;
}

function readProps(el: Element): [string, string][] {
    const props = Array.from(el.children).find((c) => c.nodeName === 'properties');
    return props ? Array.from(props.children).map((p) => [p.getAttribute('name') ?? '', p.getAttribute('value') ?? p.textContent ?? ''] as [string, string]) : [];
}

function readLayers(parent: Element, out: TmxLayer[], infinite: boolean, mapW: number, mapH: number, depth: number): void {
    for (const el of Array.from(parent.children)) {
        const base = {
            name: el.getAttribute('name') ?? '',
            visible: el.getAttribute('visible') !== '0',
            opacity: num(el, 'opacity', 1),
            offsetx: num(el, 'offsetx', 0),
            offsety: num(el, 'offsety', 0),
        };
        if (el.nodeName === 'group' && depth < 8) { readLayers(el, out, infinite, mapW, mapH, depth + 1); continue; }
        if (el.nodeName === 'objectgroup') {
            const objects = Array.from(el.getElementsByTagName('object')).slice(0, 5000).map((o) => ({
                name: o.getAttribute('name') ?? '', type: o.getAttribute('type') ?? o.getAttribute('class') ?? '',
                x: num(o, 'x'), y: num(o, 'y'), width: num(o, 'width'), height: num(o, 'height'),
            }));
            out.push({ ...base, kind: 'object', x0: 0, y0: 0, width: 0, height: 0, gids: new Uint32Array(0), objects });
            continue;
        }
        if (el.nodeName !== 'layer') continue;
        const data = Array.from(el.children).find((c) => c.nodeName === 'data');
        if (!data) continue;
        const chunks = Array.from(data.children).filter((c) => c.nodeName === 'chunk');
        if (infinite && chunks.length) {
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const c of chunks) {
                const cx = num(c, 'x'), cy = num(c, 'y');
                x0 = Math.min(x0, cx); y0 = Math.min(y0, cy);
                x1 = Math.max(x1, cx + num(c, 'width')); y1 = Math.max(y1, cy + num(c, 'height'));
            }
            const w = x1 - x0, h = y1 - y0;
            if (w * h > MAX_CELLS) fail('map too large');
            const gids = new Uint32Array(w * h);
            for (const c of chunks) {
                const cw = num(c, 'width'), ch = num(c, 'height');
                const cells = readCells(c, cw * ch, data.getAttribute('encoding') ?? '', data.getAttribute('compression') ?? '');
                for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) gids[(num(c, 'y') - y0 + y) * w + (num(c, 'x') - x0 + x)] = cells[y * cw + x];
            }
            out.push({ ...base, kind: 'tile', x0, y0, width: w, height: h, gids, objects: [] });
        } else {
            const w = num(el, 'width', mapW), h = num(el, 'height', mapH);
            if (w * h > MAX_CELLS) fail('map too large');
            out.push({ ...base, kind: 'tile', x0: 0, y0: 0, width: w, height: h, gids: readCells(data, w * h, data.getAttribute('encoding') ?? '', data.getAttribute('compression') ?? ''), objects: [] });
        }
    }
}

export function parseTmx(xml: string): TmxMap {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'map') fail('not a Tiled map (no <map> root)');
    const infinite = root.getAttribute('infinite') === '1';
    const width = num(root, 'width'), height = num(root, 'height');
    const tilesets = Array.from(root.children).filter((c) => c.nodeName === 'tileset').map((el) => {
        const source = el.getAttribute('source') ?? '';
        return readTileset(el, num(el, 'firstgid', 1), source);
    });
    const layers: TmxLayer[] = [];
    readLayers(root, layers, infinite, width, height, 0);
    return {
        orientation: root.getAttribute('orientation') ?? 'orthogonal',
        renderorder: root.getAttribute('renderorder') ?? 'right-down',
        width, height,
        tilewidth: num(root, 'tilewidth', 16), tileheight: num(root, 'tileheight', 16),
        infinite, tilesets, layers, properties: readProps(root),
    };
}

// ───────────────────────── LDtk ─────────────────────────

export interface LdtkEntity { id: string; x: number; y: number; w: number; h: number; color: string }
export interface LdtkTile { x: number; y: number; sx: number; sy: number; flip: number }
export interface LdtkLayer {
    id: string;
    type: string;
    gridSize: number;
    cols: number;
    rows: number;
    visible: boolean;
    opacity: number;
    /** IntGrid values, row-major, with the value's colour from the layer definition. */
    cells: Uint16Array | null;
    values: Map<number, string>;
    tiles: LdtkTile[];
    tilesetUid: number | null;
    entities: LdtkEntity[];
}
export interface LdtkTilesetDef { uid: number; id: string; relPath: string; tileGridSize: number }
export interface LdtkLevel { id: string; x: number; y: number; w: number; h: number; layers: LdtkLayer[]; external: boolean }
export interface LdtkProject { version: string; gridSize: number; levels: LdtkLevel[]; tilesets: LdtkTilesetDef[]; entityDefs: number; worldLayout: string }

type J = Record<string, unknown>;
const arr = (v: unknown): J[] => (Array.isArray(v) ? (v as J[]) : []);
const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

export function parseLdtk(text: string): LdtkProject {
    let root: J;
    try { root = JSON.parse(text) as J; } catch { return fail('not valid JSON'); }
    if (typeof root !== 'object' || root === null || !Array.isArray(root.levels) && !Array.isArray(root.worlds)) fail('not an LDtk project (no levels)');
    const defs = (root.defs ?? {}) as J;
    const tilesets = arr(defs.tilesets).map((t) => ({ uid: n(t.uid), id: s(t.identifier), relPath: s(t.relPath), tileGridSize: n(t.tileGridSize, 16) }));
    const intValues = new Map<number, Map<number, string>>();
    for (const l of arr(defs.layers)) {
        const m = new Map<number, string>();
        for (const v of arr(l.intGridValues)) m.set(n(v.value), s(v.color, TILE_MAP.intGrid));
        intValues.set(n(l.uid), m);
    }
    const entityColor = new Map<string, string>();
    for (const e of arr(defs.entities)) entityColor.set(s(e.identifier), s(e.color, TILE_MAP.entity));
    const levelList = arr(root.levels).length ? arr(root.levels) : arr(root.worlds).flatMap((w) => arr(w.levels));
    const levels: LdtkLevel[] = levelList.slice(0, 2000).map((lv) => {
        const li = lv.layerInstances;
        const layers: LdtkLayer[] = arr(li).map((l) => {
            const gridSize = n(l.__gridSize, 16);
            const cols = n(l.__cWid), rows = n(l.__cHei);
            const csv = Array.isArray(l.intGridCsv) ? (l.intGridCsv as number[]) : [];
            const cells = csv.length && cols * rows <= MAX_CELLS ? Uint16Array.from(csv.slice(0, cols * rows), (x) => x & 0xffff) : null;
            const mkTiles = (list: unknown): LdtkTile[] => arr(list).map((t) => {
                const px = (t.px as number[]) ?? [0, 0], src = (t.src as number[]) ?? [0, 0];
                return { x: n(px[0]), y: n(px[1]), sx: n(src[0]), sy: n(src[1]), flip: n(t.f) };
            });
            return {
                id: s(l.__identifier), type: s(l.__type), gridSize, cols, rows,
                visible: l.visible !== false, opacity: n(l.__opacity, 1), cells,
                values: intValues.get(n(l.layerDefUid)) ?? new Map<number, string>(),
                tiles: [...mkTiles(l.gridTiles), ...mkTiles(l.autoLayerTiles)].slice(0, 400_000),
                tilesetUid: typeof l.__tilesetDefUid === 'number' ? l.__tilesetDefUid : null,
                entities: arr(l.entityInstances).slice(0, 20000).map((e) => {
                    const px = (e.px as number[]) ?? [0, 0];
                    const id = s(e.__identifier);
                    return { id, x: n(px[0]), y: n(px[1]), w: n(e.width, gridSize), h: n(e.height, gridSize), color: s(e.__smartColor, entityColor.get(id) ?? TILE_MAP.entity) };
                }),
            };
        });
        return { id: s(lv.identifier), x: n(lv.worldX), y: n(lv.worldY), w: n(lv.pxWid), h: n(lv.pxHei), layers, external: li === null };
    });
    return {
        version: s(root.jsonVersion), gridSize: n(root.defaultGridSize, 16), levels, tilesets,
        entityDefs: arr(defs.entities).length, worldLayout: s(root.worldLayout),
    };
}

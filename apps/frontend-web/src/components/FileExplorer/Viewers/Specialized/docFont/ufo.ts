import type { FolderReader } from '../../Common/useFolderReader';
import { plistDict, readPlist } from '../folderFormat/plist';
import { codeLabel, GlyphFontError, num, type GlyphFont, type GlyphItem } from './glyphFont';

// A UFO font (`x.ufo`, a folder): `metainfo.plist`, `fontinfo.plist`, and in
// the default layer's folder (`glyphs/` unless `layercontents.plist` names
// another) a `contents.plist` that maps glyph names to `.glif` files, each an
// XML outline of contours of points and of components of other glyphs. Every
// file is read through the folder's own routes (`useFolderReader`), so a glyph
// costs one request: the glyphs shown are the first of the font by name length,
// which puts the letters and digits first.

/** Glyph files read; the count of the font is shown beside them. */
const GLYPHS_SHOWN = 240;
const READS_AT_ONCE = 8;
const COMPONENT_DEPTH = 3;

interface Point {
    x: number;
    y: number;
    type: string;
}

interface Component {
    base: string;
    matrix: [number, number, number, number, number, number];
}

interface Glif {
    unicode?: number;
    contours: Point[][];
    components: Component[];
}

const attr = (el: Element, name: string, fallback = 0): number => {
    const v = Number(el.getAttribute(name));
    return el.hasAttribute(name) && Number.isFinite(v) ? v : fallback;
};

function parseGlif(text: string): Glif | null {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0 || doc.documentElement.tagName !== 'glyph') return null;
    const unicodeEl = doc.querySelector('glyph > unicode');
    const hex = unicodeEl ? parseInt(unicodeEl.getAttribute('hex') ?? '', 16) : NaN;
    const contours: Point[][] = [];
    for (const contour of Array.from(doc.querySelectorAll('glyph > outline > contour'))) {
        const points = Array.from(contour.querySelectorAll(':scope > point')).map((p) => ({
            x: attr(p, 'x'),
            y: attr(p, 'y'),
            type: p.getAttribute('type') ?? 'offcurve',
        }));
        if (points.length > 1) contours.push(points);
    }
    const components: Component[] = Array.from(doc.querySelectorAll('glyph > outline > component')).map((c) => ({
        base: c.getAttribute('base') ?? '',
        matrix: [attr(c, 'xScale', 1), attr(c, 'xyScale'), attr(c, 'yxScale'), attr(c, 'yScale', 1), attr(c, 'xOffset'), attr(c, 'yOffset')],
    }));
    return { unicode: Number.isFinite(hex) ? hex : undefined, contours, components };
}

/** One contour as path data: closed unless it starts with a `move`. Off-curve runs of a `qcurve` have implied points between them. */
function contourPath(points: Point[]): string {
    const open = points[0].type === 'move';
    const start = open ? 0 : points.findIndex((p) => p.type !== 'offcurve');
    if (start < 0) return '';
    const P = (p: { x: number; y: number }) => `${num(p.x)} ${num(p.y)}`;
    const order = open ? points.slice(1) : [...points.slice(start + 1), ...points.slice(0, start + 1)];
    let d = `M${P(points[start])}`;
    let off: Point[] = [];
    for (const p of order) {
        if (p.type === 'offcurve') {
            off.push(p);
            continue;
        }
        if (p.type === 'qcurve' && off.length > 0) {
            off.forEach((control, i) => {
                const end = i < off.length - 1 ? { x: (control.x + off[i + 1].x) / 2, y: (control.y + off[i + 1].y) / 2 } : p;
                d += `Q${P(control)} ${P(end)}`;
            });
        } else if (p.type === 'curve' && off.length >= 2) d += `C${P(off[0])} ${P(off[1])} ${P(p)}`;
        else if (off.length === 1) d += `Q${P(off[0])} ${P(p)}`;
        else d += `L${P(p)}`;
        off = [];
    }
    return open ? d : `${d}Z`;
}

type Matrix = Component['matrix'];

const compose = (outer: Matrix, inner: Matrix): Matrix => [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

const moved = (points: Point[], m: Matrix): Point[] =>
    points.map((p) => ({ type: p.type, x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }));

const plistNumber = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const plistText = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** The font of a UFO folder. `signal` ends the reading early. */
export async function openUfo(reader: FolderReader, signal: AbortSignal): Promise<GlyphFont> {
    const read = { signal, maxBytes: 8 * 1024 * 1024 };
    const metaBytes = await reader.readBytes('metainfo.plist', read);
    const meta = metaBytes ? plistDict(readPlist(metaBytes)) : null;
    if (!meta) throw new GlyphFontError('notUfo');
    const infoBytes = await reader.readBytes('fontinfo.plist', read);
    const info = (infoBytes ? plistDict(readPlist(infoBytes)) : null) ?? {};

    // UFO 3 names its layers in `layercontents.plist` ([name, directory] pairs); UFO 2 has the one `glyphs`.
    let layerDir = 'glyphs';
    const layerBytes = await reader.readBytes('layercontents.plist', read);
    const layers = layerBytes ? readPlist(layerBytes) : null;
    if (Array.isArray(layers)) {
        const pairs = layers.filter((pair): pair is [string, string] => Array.isArray(pair) && typeof pair[1] === 'string');
        const chosen = pairs.find((pair) => pair[0] === 'public.default') ?? pairs[0];
        if (chosen && /^[^/\\]+$/.test(chosen[1]) && chosen[1] !== '..') layerDir = chosen[1];
    }
    const contentsBytes = await reader.readBytes(`${layerDir}/contents.plist`, read);
    const contents = contentsBytes ? plistDict(readPlist(contentsBytes)) : null;
    if (!contents) throw new GlyphFontError('noGlyphs');
    const files = new Map<string, string>();
    for (const [name, file] of Object.entries(contents)) {
        if (typeof file === 'string' && /^[^/\\]+$/.test(file) && file !== '..') files.set(name, file);
    }

    const cache = new Map<string, Promise<Glif | null>>();
    const load = (name: string): Promise<Glif | null> => {
        const file = files.get(name);
        if (!file) return Promise.resolve(null);
        let cached = cache.get(name);
        if (!cached) {
            cached = reader.readText(`${layerDir}/${file}`, { signal, maxBytes: 2 * 1024 * 1024 }).then((text) => (text ? parseGlif(text) : null), () => null);
            cache.set(name, cached);
        }
        return cached;
    };
    const outline = async (glif: Glif, m: Matrix, depth: number): Promise<string> => {
        let d = glif.contours.map((c) => contourPath(moved(c, m))).join('');
        if (depth >= COMPONENT_DEPTH) return d;
        for (const component of glif.components) {
            const base = await load(component.base);
            if (base) d += await outline(base, compose(m, component.matrix), depth + 1);
        }
        return d;
    };

    const names = [...files.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const shown = names.slice(0, GLYPHS_SHOWN);
    const glyphs: GlyphItem[] = [];
    for (let first = 0; first < shown.length && !signal.aborted; first += READS_AT_ONCE) {
        const batch = await Promise.all(shown.slice(first, first + READS_AT_ONCE).map(async (name) => {
            const glif = await load(name);
            if (!glif) return null;
            return { label: glif.unicode !== undefined ? codeLabel(glif.unicode) : name, d: await outline(glif, [1, 0, 0, 1, 0, 0], 0) };
        }));
        glyphs.push(...batch.filter((g): g is GlyphItem => g !== null));
    }

    const em = plistNumber(info.unitsPerEm) ?? 1000;
    const asc = plistNumber(info.ascender) ?? em * 0.8;
    const desc = -(plistNumber(info.descender) ?? -em * 0.2);
    const creator = plistText(meta.creator);
    const rows: [string, string][] = [
        ['k.family', plistText(info.familyName)],
        ['k.style', plistText(info.styleName)],
        ['k.unitsPerEm', String(em)],
        ['k.ufoFormat', [plistText(meta.formatVersion), plistText(meta.formatVersionMinor)].filter(Boolean).join('.')],
        ['k.creator', creator],
        ['k.glyphs', String(files.size)],
    ];
    return {
        format: 'UFO',
        info: rows.filter((r) => r[1]),
        cell: [-em * 0.05, -asc, em * 1.1, asc + desc],
        flip: true,
        glyphs,
        total: files.size,
        notes: names.length > shown.length ? ['n.ufoPartial'] : [],
    };
}

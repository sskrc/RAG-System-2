import { descendants, kids, parseXml, type XNode } from '../hobbyData/xml';
import { normalizeColor, toNumber } from './graphModel';
import { DIAGRAM_FILL, INK } from './palette';
import { arrowHead, type Scene, type SceneItem } from './scene';

// GNOME Dia: a (usually gzipped) XML of objects. The common shapes are drawn
// (Standard box, ellipse, line, polyline, polygon, text; Flowchart; UML class,
// and UML lines); any other object that has a corner and a size becomes a box
// with its text, and one that has points becomes a polyline.

const UNIT = 30; // Dia's unit is the centimetre

const attrOf = (o: XNode, name: string): XNode | undefined => o.children.find(c => c.name === 'attribute' && c.attrs.name === name);
const valOf = (a: XNode | undefined, tag: string): string | undefined => a?.children.find(c => c.name === tag)?.attrs.val;

function point(s: string | undefined): [number, number] | undefined {
    if (!s) return undefined;
    const [x, y] = s.split(',').map(Number);
    return Number.isFinite(x) && Number.isFinite(y) ? [x * UNIT, y * UNIT] : undefined;
}

const pointOf = (o: XNode, name: string) => point(valOf(attrOf(o, name), 'point'));
const realOf = (o: XNode, name: string) => toNumber(valOf(attrOf(o, name), 'real'));
const colorOf = (o: XNode, name: string) => normalizeColor(valOf(attrOf(o, name), 'color'));
const enumOf = (o: XNode, name: string) => toNumber(valOf(attrOf(o, name), 'enum'));
const pointsOf = (o: XNode, name: string): Array<[number, number]> => {
    const a = attrOf(o, name);
    return a ? kids(a, 'point').map(p => point(p.attrs.val)).filter((p): p is [number, number] => p !== undefined) : [];
};
const stringOf = (a: XNode | undefined): string => {
    const s = a?.children.find(c => c.name === 'string')?.text.trim() ?? '';
    return s.replace(/^#/, '').replace(/#$/, '');
};

interface TextSpec {
    text: string;
    pos?: [number, number];
    size: number;
    align: number;
    fill?: string;
}

function textOf(o: XNode, name = 'text'): TextSpec | undefined {
    const a = attrOf(o, name);
    const comp = a?.children.find(c => c.name === 'composite');
    if (!comp) return undefined;
    const text = stringOf(attrOf(comp, 'string'));
    if (text === '') return undefined;
    return {
        text,
        pos: pointOf(comp, 'pos'),
        size: (realOf(comp, 'height') ?? 0.8) * UNIT,
        align: enumOf(comp, 'alignment') ?? 0,
        fill: colorOf(comp, 'color'),
    };
}

function lines(t: TextSpec, at: [number, number]): SceneItem[] {
    return t.text.split('\n').map((line, i) => ({
        k: 'text', x: at[0], y: at[1] + i * t.size * 1.2, text: line, size: t.size * 0.85, fill: t.fill,
        anchor: t.align === 1 ? 'middle' : t.align === 2 ? 'end' : 'start',
    }));
}

/** The text of a closed shape, centred in it. */
function centred(t: TextSpec | undefined, x: number, y: number, w: number, h: number): SceneItem[] {
    if (!t) return [];
    const n = t.text.split('\n').length;
    const top = y + h / 2 - ((n - 1) * t.size * 1.2) / 2 + t.size * 0.3;
    return lines({ ...t, align: 1 }, [x + w / 2, top]);
}

const DASHES: Readonly<Record<number, string>> = { 1: '6 4', 2: '4 3', 3: '8 3 2 3', 4: '8 3 2 3 2 3', 5: '2 3' };

function lineEnds(o: XNode, type: string, pts: Array<[number, number]>, stroke: string | undefined, out: SceneItem[]) {
    if (pts.length < 2) return;
    const start = enumOf(o, 'start_arrow') ?? 0;
    let end = enumOf(o, 'end_arrow') ?? 0;
    if (attrOf(o, 'end_arrow') === undefined && /Generalization|Dependency|Realizes|Implements/.test(type)) end = 3;
    if (end > 0) out.push(arrowHead(pts[pts.length - 2], pts[pts.length - 1], 9, stroke));
    if (start > 0) out.push(arrowHead(pts[1], pts[0], 9, stroke));
}

function drawObject(o: XNode, out: SceneItem[]): boolean {
    const type = o.attrs.type ?? '';
    const corner = pointOf(o, 'elem_corner');
    const w = (realOf(o, 'elem_width') ?? 0) * UNIT;
    const h = (realOf(o, 'elem_height') ?? 0) * UNIT;
    const stroke = colorOf(o, 'border_color') ?? colorOf(o, 'line_color') ?? INK;
    const sw = Math.max(1, (realOf(o, 'border_width') ?? realOf(o, 'line_width') ?? 0.1) * UNIT);
    const dash = DASHES[enumOf(o, 'line_style') ?? 0];
    const filled = valOf(attrOf(o, 'show_background'), 'boolean') !== 'false';
    const fill = filled ? colorOf(o, 'inner_color') ?? colorOf(o, 'fill_color') ?? DIAGRAM_FILL : 'none';

    if (type === 'Standard - Text') {
        const t = textOf(o);
        const at = pointOf(o, 'obj_pos');
        if (t && at) out.push(...lines(t, t.pos ?? at));
        return true;
    }
    if (type === 'UML - Class' && corner) {
        out.push({ k: 'rect', x: corner[0], y: corner[1], w, h, fill, stroke, sw });
        const name = stringOf(attrOf(o, 'name'));
        const fontSize = (realOf(o, 'classname_font_height') ?? 1) * UNIT;
        let y = corner[1] + fontSize;
        const stereo = stringOf(attrOf(o, 'stereotype'));
        if (stereo) {
            out.push({ k: 'text', x: corner[0] + w / 2, y, text: `«${stereo}»`, size: fontSize * 0.7, anchor: 'middle' });
            y += fontSize * 0.8;
        }
        out.push({ k: 'text', x: corner[0] + w / 2, y, text: name, size: fontSize * 0.85, anchor: 'middle', bold: true, italic: valOf(attrOf(o, 'abstract'), 'boolean') === 'true' });
        y += fontSize * 0.5;
        const members = (key: string, sig: (c: XNode) => string): string[] => {
            const a = attrOf(o, key);
            return a ? kids(a, 'composite').map(sig) : [];
        };
        const vis = (c: XNode) => ['+', '-', '#', ' '][enumOf(c, 'visibility') ?? 0] ?? '+';
        const attrsList = members('attributes', c => `${vis(c)} ${stringOf(attrOf(c, 'name'))}: ${stringOf(attrOf(c, 'type'))}`);
        const opsList = members('operations', c => {
            const params = kids(attrOf(c, 'parameters') ?? c, 'composite').map(p => `${stringOf(attrOf(p, 'name'))}: ${stringOf(attrOf(p, 'type'))}`).join(', ');
            const ret = stringOf(attrOf(c, 'type'));
            return `${vis(c)} ${stringOf(attrOf(c, 'name'))}(${params})${ret ? `: ${ret}` : ''}`;
        });
        const row = fontSize * 0.8;
        out.push({ k: 'poly', pts: [[corner[0], y], [corner[0] + w, y]], stroke, sw: 1 });
        y += row;
        for (const s of attrsList) { out.push({ k: 'text', x: corner[0] + 4, y, text: s, size: row * 0.85 }); y += row; }
        out.push({ k: 'poly', pts: [[corner[0], y - row * 0.6], [corner[0] + w, y - row * 0.6]], stroke, sw: 1 });
        y += row * 0.4;
        for (const s of opsList) { out.push({ k: 'text', x: corner[0] + 4, y, text: s, size: row * 0.85 }); y += row; }
        return true;
    }
    if (corner && (w > 0 || h > 0)) {
        const paint = { fill, stroke, sw, dash };
        if (/Ellipse|Usecase/.test(type)) out.push({ k: 'ellipse', cx: corner[0] + w / 2, cy: corner[1] + h / 2, rx: w / 2, ry: h / 2, ...paint });
        else if (/Diamond|Decision/.test(type)) out.push({ k: 'poly', pts: [[corner[0] + w / 2, corner[1]], [corner[0] + w, corner[1] + h / 2], [corner[0] + w / 2, corner[1] + h], [corner[0], corner[1] + h / 2]], closed: true, ...paint });
        else if (/Parallelogram/.test(type)) out.push({ k: 'poly', pts: [[corner[0] + w * 0.15, corner[1]], [corner[0] + w, corner[1]], [corner[0] + w * 0.85, corner[1] + h], [corner[0], corner[1] + h]], closed: true, ...paint });
        else out.push({ k: 'rect', x: corner[0], y: corner[1], w, h, r: /Terminal|Rounded/.test(type) ? Math.min(w, h) / 2 : undefined, ...paint });
        const t = textOf(o) ?? (stringOf(attrOf(o, 'name')) ? { text: stringOf(attrOf(o, 'name')), size: 0.8 * UNIT, align: 1 } : undefined);
        out.push(...centred(t, corner[0], corner[1], w, h));
        return true;
    }
    const pts = pointsOf(o, 'poly_points').length ? pointsOf(o, 'poly_points')
        : pointsOf(o, 'orth_points').length ? pointsOf(o, 'orth_points')
            : pointsOf(o, 'conn_endpoints').length ? pointsOf(o, 'conn_endpoints') : pointsOf(o, 'bez_points');
    if (pts.length >= 2) {
        const polygon = type === 'Standard - Polygon';
        out.push({ k: 'poly', pts, closed: polygon, fill: polygon ? fill : 'none', stroke, sw, dash });
        if (!polygon) lineEnds(o, type, pts, stroke, out);
        return true;
    }
    return false;
}

export function parseDia(src: string): Scene {
    const root = parseXml(src);
    const objects = descendants(root, 'object');
    if (objects.length === 0) throw new Error('format');
    const items: SceneItem[] = [];
    let skipped = 0;
    for (const o of objects.slice(0, 20000)) if (!drawObject(o, items)) skipped++;
    return { items, skipped };
}

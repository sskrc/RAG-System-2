import { unzipSync } from 'fflate';
import { attr, find, kids, parseXml, type XmlNode } from '../projectTimeline/xml';

// Page-layout documents: InDesign IDML (a zip of XML) and Scribus SLA (XML).
// Both reduce to spreads of pages and frames in one coordinate space, in points,
// plus the text of the stories.

type Matrix = [number, number, number, number, number, number];

export type LayoutItemKind = 'text' | 'image' | 'shape' | 'line' | 'group';

export interface LayoutItem {
    kind: LayoutItemKind;
    /** SVG path data in the frame's own coordinates. */
    d: string;
    /** Frame's own coordinates to the spread's. */
    matrix: Matrix;
    /** The frame's box in its own coordinates. */
    box: { x: number; y: number; w: number; h: number };
    text: string;
    /** What the frame points at: a story id, an image's file name. */
    label: string;
    size: number;
}

export interface LayoutPage { name: string; x: number; y: number; w: number; h: number }

export interface LayoutSpread {
    name: string;
    pages: LayoutPage[];
    items: LayoutItem[];
    /** minX, minY, maxX, maxY of the pages and the frames. */
    bounds: [number, number, number, number];
    /** Frames left out past the cap. */
    omitted: number;
}

export interface LayoutDoc {
    format: string;
    spreads: LayoutSpread[];
    masters: LayoutSpread[];
    stories: { id: string; text: string }[];
    info: [string, string][];
}

const MAX_ITEMS = 3000;
const MAX_SPREADS = 200;
const MAX_STORY_CHARS = 50_000;
const MAX_ZIP_ENTRY = 64 * 1024 * 1024;

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const num = (s: string, fallback = 0): number => {
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : fallback;
};

const parseMatrix = (s: string): Matrix => {
    const v = s.trim().split(/\s+/).map(Number);
    return v.length === 6 && v.every(Number.isFinite) ? (v as Matrix) : IDENTITY;
};

/** `child` applied first, then `parent`. */
const multiply = (child: Matrix, parent: Matrix): Matrix => [
    child[0] * parent[0] + child[1] * parent[2],
    child[0] * parent[1] + child[1] * parent[3],
    child[2] * parent[0] + child[3] * parent[2],
    child[2] * parent[1] + child[3] * parent[3],
    child[4] * parent[0] + child[5] * parent[2] + parent[4],
    child[4] * parent[1] + child[5] * parent[3] + parent[5],
];

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function growBounds(b: [number, number, number, number], m: Matrix, box: { x: number; y: number; w: number; h: number }) {
    for (const [x, y] of [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]]) {
        const [px, py] = apply(m, x, y);
        b[0] = Math.min(b[0], px); b[1] = Math.min(b[1], py); b[2] = Math.max(b[2], px); b[3] = Math.max(b[3], py);
    }
}

const emptyBounds = (): [number, number, number, number] => [Infinity, Infinity, -Infinity, -Infinity];

const finishBounds = (b: [number, number, number, number]): [number, number, number, number] =>
    Number.isFinite(b[0]) ? b : [0, 0, 100, 100];

// ---------------------------------------------------------------- IDML

const fileText = (files: Record<string, Uint8Array>, name: string): string | undefined => {
    const f = files[name];
    return f ? new TextDecoder('utf-8').decode(f) : undefined;
};

/** The text of one `<Story>`: its `<Content>` runs, a line break at each `<Br/>` and each paragraph end. */
function storyText(root: XmlNode): string {
    let out = '';
    const walk = (n: XmlNode) => {
        for (const c of n.children) {
            if (out.length > MAX_STORY_CHARS) return;
            if (c.name === 'Content') out += c.text;
            else if (c.name === 'Br') out += '\n';
            else if (c.name === 'ParagraphStyleRange') {
                walk(c);
                if (!out.endsWith('\n')) out += '\n';
            } else walk(c);
        }
    };
    const story = root.name === 'Story' ? root : find(root, 'Story')[0] ?? root;
    walk(story);
    return out.replace(/\n+$/, '');
}

function pathOf(node: XmlNode): { d: string; box: { x: number; y: number; w: number; h: number } } {
    const geometry = find(node, 'PathGeometry', false)[0];
    let d = '';
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const sub of find(geometry, 'GeometryPathType', true)) {
        const pts = find(sub, 'PathPointType', false).map((p) => {
            const read = (k: string): [number, number] => {
                const v = attr(p, k).split(/\s+/).map(Number);
                return [v[0] ?? 0, v[1] ?? 0];
            };
            return { a: read('Anchor'), l: read('LeftDirection'), r: read('RightDirection') };
        });
        if (pts.length === 0) continue;
        for (const p of pts) {
            minX = Math.min(minX, p.a[0]); minY = Math.min(minY, p.a[1]);
            maxX = Math.max(maxX, p.a[0]); maxY = Math.max(maxY, p.a[1]);
        }
        d += `M${pts[0].a[0]} ${pts[0].a[1]}`;
        const segment = (from: typeof pts[number], to: typeof pts[number]) => {
            d += from.r[0] === from.a[0] && from.r[1] === from.a[1] && to.l[0] === to.a[0] && to.l[1] === to.a[1]
                ? `L${to.a[0]} ${to.a[1]}`
                : `C${from.r[0]} ${from.r[1]} ${to.l[0]} ${to.l[1]} ${to.a[0]} ${to.a[1]}`;
        };
        for (let i = 1; i < pts.length; i++) segment(pts[i - 1], pts[i]);
        if (attr(sub, 'PathOpen') !== 'true') {
            segment(pts[pts.length - 1], pts[0]);
            d += 'Z';
        }
    }
    if (!Number.isFinite(minX)) return { d: '', box: { x: 0, y: 0, w: 0, h: 0 } };
    return { d, box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY } };
}

const FRAME_NAMES: Record<string, LayoutItemKind> = {
    TextFrame: 'text', Rectangle: 'shape', Oval: 'shape', Polygon: 'shape', GraphicLine: 'line',
};

function readIdmlSpread(root: XmlNode, name: string): LayoutSpread {
    const spread = find(root, 'Spread', false)[0] ?? find(root, 'MasterSpread', false)[0] ?? root;
    const bounds = emptyBounds();
    const pages: LayoutPage[] = [];
    for (const p of kids(spread, 'Page')) {
        const gb = attr(p, 'GeometricBounds').split(/\s+/).map(Number);
        if (gb.length !== 4 || !gb.every(Number.isFinite)) continue;
        const m = parseMatrix(attr(p, 'ItemTransform'));
        const [x, y] = apply(m, gb[1], gb[0]);
        const page = { name: attr(p, 'Name'), x, y, w: gb[3] - gb[1], h: gb[2] - gb[0] };
        pages.push(page);
        growBounds(bounds, IDENTITY, page);
    }
    const items: LayoutItem[] = [];
    let omitted = 0;
    const walk = (parent: XmlNode, parentMatrix: Matrix) => {
        for (const n of parent.children) {
            if (n.name === 'Group') {
                walk(n, multiply(parseMatrix(attr(n, 'ItemTransform')), parentMatrix));
                continue;
            }
            const kind = FRAME_NAMES[n.name];
            if (!kind) continue;
            if (items.length >= MAX_ITEMS) { omitted++; continue; }
            const { d, box } = pathOf(n);
            if (!d) continue;
            const matrix = multiply(parseMatrix(attr(n, 'ItemTransform')), parentMatrix);
            const link = find(n, 'Link', true)[0];
            const hasImage = find(n, 'Image', true).length + find(n, 'PDF', true).length + find(n, 'EPS', true).length > 0;
            let label = '';
            if (kind === 'text') label = attr(n, 'ParentStory');
            else if (link) label = decodeURIComponent(attr(link, 'LinkResourceURI').split('/').pop() ?? '');
            items.push({ kind: hasImage ? 'image' : kind, d, matrix, box, text: '', label, size: 10 });
            growBounds(bounds, matrix, box);
        }
    };
    walk(spread, IDENTITY);
    return { name, pages, items, bounds: finishBounds(bounds), omitted };
}

export function parseIdml(zip: Uint8Array): LayoutDoc {
    const files = unzipSync(zip, {
        filter: (f) => f.originalSize <= MAX_ZIP_ENTRY && /^(designmap\.xml|(Spreads|MasterSpreads|Stories)\/[^/]+\.xml)$/.test(f.name),
    });
    const designmap = fileText(files, 'designmap.xml');
    if (designmap === undefined) throw new Error('IDML: designmap.xml is missing');
    const map = parseXml(designmap);
    const src = (tag: string) => kids(map).filter((n) => n.name === `idPkg:${tag}`).map((n) => attr(n, 'src'));
    const spreads: LayoutSpread[] = [];
    for (const f of src('Spread').slice(0, MAX_SPREADS)) {
        const text = fileText(files, f);
        if (text !== undefined) spreads.push(readIdmlSpread(parseXml(text), f.replace(/^.*\/|\.xml$/g, '')));
    }
    const masters: LayoutSpread[] = [];
    for (const f of src('MasterSpread').slice(0, MAX_SPREADS)) {
        const text = fileText(files, f);
        if (text !== undefined) masters.push(readIdmlSpread(parseXml(text), f.replace(/^.*\/|\.xml$/g, '')));
    }
    const stories: { id: string; text: string }[] = [];
    const byId = new Map<string, string>();
    for (const f of src('Story').slice(0, 4000)) {
        const text = fileText(files, f);
        if (text === undefined) continue;
        const doc = parseXml(text);
        const story = find(doc, 'Story', false)[0] ?? doc;
        const body = storyText(doc);
        const id = attr(story, 'Self') || f;
        byId.set(id, body);
        if (body.trim()) stories.push({ id, text: body });
    }
    // Text goes into the first frame of each story; the frames it flows on to stay empty.
    const seen = new Set<string>();
    for (const sp of [...spreads, ...masters]) {
        for (const it of sp.items) {
            if (it.kind !== 'text') continue;
            const body = byId.get(it.label);
            if (body !== undefined && !seen.has(it.label)) {
                seen.add(it.label);
                it.text = body;
            }
        }
    }
    const doc = find(map, 'Document', false)[0] ?? map;
    const pageCount = spreads.reduce((a, s) => a + s.pages.length, 0);
    const info: [string, string][] = [
        ['Spreads', String(spreads.length)], ['Pages', String(pageCount)], ['Master spreads', String(masters.length)], ['Stories', String(src('Story').length)],
    ];
    const version = attr(doc, 'DOMVersion') || attr(map, 'DOMVersion');
    if (version) info.unshift(['DOM version', version]);
    const links = new Set<string>();
    for (const sp of spreads) for (const it of sp.items) if (it.kind === 'image' && it.label) links.add(it.label);
    if (links.size) info.push(['Linked files', [...links].slice(0, 30).join(', ')]);
    return { format: 'InDesign IDML', spreads, masters, stories, info };
}

// ---------------------------------------------------------------- Scribus

const SLA_KIND: Record<string, LayoutItemKind> = {
    '2': 'image', '3': 'shape', '4': 'text', '5': 'line', '6': 'shape', '7': 'line', '8': 'text', '9': 'line', '11': 'text', '12': 'group', '13': 'image', '14': 'text',
};

function slaText(n: XmlNode): { text: string; size: number } {
    let text = '';
    let size = 0;
    for (const c of find(n, 'StoryText', false)[0]?.children ?? []) {
        if (text.length > MAX_STORY_CHARS) break;
        if (c.name === 'ITEXT') {
            text += attr(c, 'CH');
            if (!size) size = num(attr(c, 'FONTSIZE'));
        } else if (c.name === 'para' || c.name === 'breakline') text += '\n';
    }
    return { text: text.replace(/\n+$/, ''), size };
}

export function parseSla(src: string): LayoutDoc {
    const root = parseXml(src);
    if (!root.name.startsWith('SCRIBUS')) throw new Error('SLA: not a Scribus document');
    const doc = find(root, 'DOCUMENT', false)[0];
    if (!doc) throw new Error('SLA: DOCUMENT is missing');
    const defaultSize = num(attr(doc, 'DSIZE'), 12);
    const pageNodes = kids(doc, 'PAGE');
    const spreads: LayoutSpread[] = pageNodes.map((p, i) => {
        const page = { name: attr(p, 'NAM') || String(num(attr(p, 'NUM'), i) + 1), x: 0, y: 0, w: num(attr(p, 'PAGEWIDTH')), h: num(attr(p, 'PAGEHEIGHT')) };
        const bounds = emptyBounds();
        growBounds(bounds, IDENTITY, page);
        return { name: page.name, pages: [page], items: [], bounds, omitted: 0 };
    });
    const stories: { id: string; text: string }[] = [];
    let pasteboard = 0;
    for (const n of kids(doc, 'PAGEOBJECT')) {
        const own = num(attr(n, 'OwnPage'), -1);
        const sp = spreads[own];
        const pn = pageNodes[own];
        if (!sp || !pn) { pasteboard++; continue; }
        if (sp.items.length >= MAX_ITEMS) { sp.omitted++; continue; }
        const w = num(attr(n, 'WIDTH'));
        const h = num(attr(n, 'HEIGHT'));
        const rot = (num(attr(n, 'ROT')) * Math.PI) / 180;
        const cos = Math.cos(rot), sin = Math.sin(rot);
        const matrix: Matrix = [cos, sin, -sin, cos, num(attr(n, 'XPOS')) - num(attr(pn, 'PAGEXPOS')), num(attr(n, 'YPOS')) - num(attr(pn, 'PAGEYPOS'))];
        const kind = SLA_KIND[attr(n, 'PTYPE')] ?? 'shape';
        const { text, size } = kind === 'text' ? slaText(n) : { text: '', size: 0 };
        const d = attr(n, 'path') || `M0 0L${w} 0L${w} ${h}L0 ${h}Z`;
        const label = kind === 'image' ? (attr(n, 'PFILE').split(/[\\/]/).pop() ?? '') : attr(n, 'ANNAME');
        const box = { x: 0, y: 0, w, h };
        sp.items.push({ kind, d, matrix, box, text, label, size: size || defaultSize });
        growBounds(sp.bounds, matrix, box);
        if (text.trim()) stories.push({ id: label || `p${own + 1}`, text });
    }
    const info: [string, string][] = [
        ['Scribus version', attr(root, 'Version')], ['Pages', String(spreads.length)],
        ['Page size', `${attr(doc, 'PAGEWIDTH')} × ${attr(doc, 'PAGEHEIGHT')} pt (${attr(doc, 'PAGESIZE')})`],
        ['Title', attr(doc, 'TITLE')], ['Author', attr(doc, 'AUTHOR')],
    ];
    if (pasteboard > 0) info.push(['Frames off the pages', String(pasteboard)]);
    return {
        format: 'Scribus document', spreads, masters: [], stories,
        info: info.filter(([, v]) => v && v.trim() && v !== 'undefined'),
    };
}

/** Greedy wrap for the frame preview: CJK glyphs count a full em, the rest about half. */
export function wrapText(text: string, width: number, fontSize: number, maxLines: number): string[] {
    const lines: string[] = [];
    for (const para of text.split('\n')) {
        let line = '';
        let used = 0;
        for (const ch of para) {
            const em = /[⺀-鿿豈-﫿＀-￯]/.test(ch) ? 1 : 0.52;
            if (used + em * fontSize > width && line) {
                lines.push(line);
                if (lines.length >= maxLines) return lines;
                line = '';
                used = 0;
            }
            line += ch;
            used += em * fontSize;
        }
        lines.push(line);
        if (lines.length >= maxLines) return lines;
    }
    return lines;
}

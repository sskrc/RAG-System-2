import { descendants, kid, kids, parseXml } from './xml';

// OXS: the XML chart format of Stitch Fiddle / Pattern Keeper style tools -
// a grid of full stitches over a palette of threads, plus back stitches.

export interface KnitFloss {
    index: number;
    number: string;
    name: string;
    /** `#rrggbb` taken from the file's `color` attribute. */
    color: string;
    symbol: string;
    count: number;
}

export interface KnitChart {
    title: string;
    author: string;
    width: number;
    height: number;
    floss: KnitFloss[];
    /** Row-major palette indexes, -1 for an empty cell. */
    cells: Int16Array;
    back: Array<{ x1: number; y1: number; x2: number; y2: number; palette: number }>;
    info: Array<[string, string]>;
}

const MAX_CELLS = 4_000_000;

export function parseOxs(text: string): KnitChart {
    const root = parseXml(text);
    const chart = kid(root, 'chart');
    if (!chart) throw new Error('format');
    const props = new Map<string, string>();
    const propsNode = kid(chart, 'properties');
    for (const [k, v] of Object.entries(propsNode?.attrs ?? {})) props.set(k, v);
    for (const p of descendants(propsNode ?? chart, 'property')) props.set(p.attrs.name ?? '', p.attrs.value ?? p.text.trim());
    for (const [k, v] of Object.entries(kid(chart, 'format')?.attrs ?? {})) if (!props.has(k)) props.set(k, v);
    const width = Number(props.get('chartwidth') ?? props.get('width') ?? 0);
    const height = Number(props.get('chartheight') ?? props.get('height') ?? 0);
    if (!(width > 0 && height > 0) || width * height > MAX_CELLS) throw new Error(width * height > MAX_CELLS ? 'large' : 'empty');
    const floss: KnitFloss[] = kids(kid(chart, 'palette'), 'palette_item').map((n, i) => {
        const idx = Number(n.attrs.index ?? i);
        const hex = (n.attrs.color ?? '').replace(/^#/, '').toLowerCase();
        return {
            index: Number.isFinite(idx) ? idx : i,
            number: n.attrs.number ?? '',
            name: n.attrs.name ?? '',
            color: /^[0-9a-f]{6}$/.test(hex) ? `#${hex}` : '',
            symbol: n.attrs.symbol ?? '',
            count: 0,
        };
    });
    const slot = new Map(floss.map((f, i) => [f.index, i]));
    const cells = new Int16Array(width * height).fill(-1);
    for (const s of kids(kid(chart, 'fullstitches'), 'stitch')) {
        const x = Number(s.attrs.x);
        const y = Number(s.attrs.y);
        const pi = slot.get(Number(s.attrs.palindex));
        if (pi === undefined || !(x >= 0 && x < width && y >= 0 && y < height)) continue;
        cells[Math.floor(y) * width + Math.floor(x)] = pi;
        floss[pi].count++;
    }
    const back = kids(kid(chart, 'backstitches'), 'backstitch').map(b => ({
        x1: Number(b.attrs.x1), y1: Number(b.attrs.y1), x2: Number(b.attrs.x2), y2: Number(b.attrs.y2), palette: slot.get(Number(b.attrs.palindex)) ?? -1,
    })).filter(b => [b.x1, b.y1, b.x2, b.y2].every(Number.isFinite));
    const info: Array<[string, string]> = [];
    for (const key of ['charttitle', 'author', 'copyright', 'instructions', 'comments']) {
        const v = props.get(key);
        if (v) info.push([key, v]);
    }
    return { title: props.get('charttitle') ?? '', author: props.get('author') ?? '', width, height, floss, cells, back, info };
}

// Obsidian Canvas / JSON Canvas (.canvas): nodes (text, file, link, group)
// and the edges between them, laid out in the file's own coordinates.

export interface CanvasNode {
    id: string;
    type: 'text' | 'file' | 'link' | 'group';
    x: number;
    y: number;
    w: number;
    h: number;
    text?: string;
    file?: string;
    subpath?: string;
    url?: string;
    label?: string;
    color?: string;
}

type Side = 'top' | 'right' | 'bottom' | 'left';

export interface CanvasEdge {
    id: string;
    from: string;
    to: string;
    fromSide?: Side;
    toSide?: Side;
    color?: string;
    label?: string;
    fromArrow: boolean;
    toArrow: boolean;
}

export interface CanvasData {
    nodes: CanvasNode[];
    edges: CanvasEdge[];
    /** Offset to subtract from the file's coordinates, and the size of what is left. */
    minX: number;
    minY: number;
    width: number;
    height: number;
}

const CANVAS_PAD = 48;
const MAX_NODES = 5000;
const SIDES = new Set(['top', 'right', 'bottom', 'left']);

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const side = (v: unknown): Side | undefined => (typeof v === 'string' && SIDES.has(v) ? (v as Side) : undefined);

export function parseCanvas(bytes: Uint8Array): CanvasData {
    const json: unknown = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    if (!json || typeof json !== 'object') throw new Error('format');
    const root = json as { nodes?: unknown; edges?: unknown };
    const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
    const nodes: CanvasNode[] = [];
    for (const r of rawNodes.slice(0, MAX_NODES)) {
        const n = (r ?? {}) as Record<string, unknown>;
        const type = n.type === 'file' || n.type === 'link' || n.type === 'group' ? n.type : 'text';
        nodes.push({
            id: String(n.id ?? nodes.length), type,
            x: num(n.x, 0), y: num(n.y, 0), w: Math.max(20, num(n.width, 250)), h: Math.max(20, num(n.height, 60)),
            text: str(n.text), file: str(n.file), subpath: str(n.subpath), url: str(n.url), label: str(n.label), color: str(n.color),
        });
    }
    if (!nodes.length) throw new Error('empty');
    const ids = new Set(nodes.map((n) => n.id));
    const edges: CanvasEdge[] = [];
    for (const r of (Array.isArray(root.edges) ? root.edges : []).slice(0, MAX_NODES * 2)) {
        const e = (r ?? {}) as Record<string, unknown>;
        const from = String(e.fromNode ?? '');
        const to = String(e.toNode ?? '');
        if (!ids.has(from) || !ids.has(to)) continue;
        edges.push({
            id: String(e.id ?? edges.length), from, to, fromSide: side(e.fromSide), toSide: side(e.toSide), color: str(e.color), label: str(e.label),
            fromArrow: e.fromEnd === 'arrow', toArrow: e.toEnd !== 'none',
        });
    }
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxX = Math.max(...nodes.map((n) => n.x + n.w));
    const maxY = Math.max(...nodes.map((n) => n.y + n.h));
    return { nodes, edges, minX: minX - CANVAS_PAD, minY: minY - CANVAS_PAD, width: maxX - minX + CANVAS_PAD * 2, height: maxY - minY + CANVAS_PAD * 2 };
}

const PRESET: Record<string, string> = {
    '1': 'var(--danger)',
    '2': 'var(--warning)',
    '3': 'var(--success)',
    '4': 'var(--info)',
    '5': 'var(--accent-primary)',
    '6': 'var(--accent-secondary)',
};

/** A canvas colour for CSS: the six presets map to theme tokens, a "#rrggbb" value is the author's own. */
export function canvasColor(c: string | undefined): string | undefined {
    if (!c) return undefined;
    if (PRESET[c]) return PRESET[c];
    return c[0] === '#' && (c.length === 4 || c.length === 7 || c.length === 9) && !Number.isNaN(parseInt(c.slice(1), 16)) && /^#\w+$/.test(c) ? c : undefined;
}

type Pt = [number, number];
const NORMAL: Record<Side, Pt> = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };

const anchor = (n: CanvasNode, s: Side): Pt =>
    s === 'top' ? [n.x + n.w / 2, n.y] : s === 'bottom' ? [n.x + n.w / 2, n.y + n.h] : s === 'left' ? [n.x, n.y + n.h / 2] : [n.x + n.w, n.y + n.h / 2];

/** The side facing the other node, when the file names none. */
function facing(a: CanvasNode, b: CanvasNode): Side {
    const dx = b.x + b.w / 2 - (a.x + a.w / 2);
    const dy = b.y + b.h / 2 - (a.y + a.h / 2);
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
}

const ARROW = 12;

function arrowhead(tip: Pt, s: Side): string {
    const [nx, ny] = NORMAL[s];
    // The head points into the node: against the side's outward normal.
    const bx = tip[0] + nx * ARROW;
    const by = tip[1] + ny * ARROW;
    const px = -ny * (ARROW / 2);
    const py = nx * (ARROW / 2);
    return `${tip[0]},${tip[1]} ${bx + px},${by + py} ${bx - px},${by - py}`;
}

export interface EdgeShape {
    d: string;
    label: Pt;
    heads: string[];
}

export function edgeShape(edge: CanvasEdge, from: CanvasNode, to: CanvasNode): EdgeShape {
    const fs = edge.fromSide ?? facing(from, to);
    const ts = edge.toSide ?? facing(to, from);
    const a = anchor(from, fs);
    const b = anchor(to, ts);
    const reach = Math.max(40, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.5);
    const c1: Pt = [a[0] + NORMAL[fs][0] * reach, a[1] + NORMAL[fs][1] * reach];
    const c2: Pt = [b[0] + NORMAL[ts][0] * reach, b[1] + NORMAL[ts][1] * reach];
    // Stop the line at the arrow's base so the head is not drawn over it.
    const start: Pt = edge.fromArrow ? [a[0] + NORMAL[fs][0] * ARROW, a[1] + NORMAL[fs][1] * ARROW] : a;
    const end: Pt = edge.toArrow ? [b[0] + NORMAL[ts][0] * ARROW, b[1] + NORMAL[ts][1] * ARROW] : b;
    const mid: Pt = [(a[0] + 3 * c1[0] + 3 * c2[0] + b[0]) / 8, (a[1] + 3 * c1[1] + 3 * c2[1] + b[1]) / 8];
    const heads: string[] = [];
    if (edge.fromArrow) heads.push(arrowhead(a, fs));
    if (edge.toArrow) heads.push(arrowhead(b, ts));
    return { d: `M${start[0]},${start[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${end[0]},${end[1]}`, label: mid, heads };
}

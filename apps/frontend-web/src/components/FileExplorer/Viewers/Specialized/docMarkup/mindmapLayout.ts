import type { MindNode } from './mindmap';

// The classic map: the centre in the middle, first-level branches split
// between right and left, each branch a tidy tree growing outward.

interface Placed {
    node: MindNode;
    label: string;
    x: number;
    y: number;
    w: number;
    h: number;
    /** 0 for the centre, else the first-level branch's index (for its colour). */
    branch: number;
    depth: number;
}

interface MapLayout {
    boxes: Placed[];
    links: { d: string; branch: number }[];
    width: number;
    height: number;
}

const ROW = 32;
const BOX_H = 24;
const GAP = 40;
const PAD = 24;
const MAX_LABEL = 40;

const charWidth = (c: string): number => (/[⺀-鿿＀-￯]/.test(c) ? 12 : 6.6);
const textWidth = (s: string): number => [...s].reduce((w, c) => w + charWidth(c), 0);

function shorten(s: string): string {
    const flat = s.replace(/\s+/g, ' ').trim() || '…';
    const chars = [...flat];
    return chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : flat;
}

const rows = (n: MindNode): number => Math.max(1, n.children.reduce((s, c) => s + rows(c), 0));

export function layoutMindMap(root: MindNode): MapLayout {
    const label = (n: MindNode) => shorten(n.text);
    const size = (n: MindNode) => ({ w: Math.ceil(textWidth(label(n))) + 20, h: BOX_H });
    // First-level branches go to the side the file says, otherwise to the lighter side.
    const sides: (1 | -1)[] = [];
    const total = { 1: 0, [-1]: 0 } as Record<1 | -1, number>;
    const anySide = root.children.some((c) => c.side);
    for (const c of root.children) {
        const s: 1 | -1 = anySide ? (c.side === 'left' ? -1 : 1) : total[1] <= total[-1] ? 1 : -1;
        sides.push(s);
        total[s] += rows(c);
    }
    // The widest label of each depth on each side sets that column's offset.
    const colWidth: Record<1 | -1, number[]> = { 1: [], [-1]: [] };
    const widen = (n: MindNode, depth: number, s: 1 | -1) => {
        colWidth[s][depth] = Math.max(colWidth[s][depth] ?? 0, size(n).w);
        n.children.forEach((c) => widen(c, depth + 1, s));
    };
    root.children.forEach((c, i) => widen(c, 1, sides[i]));
    const rootSize = size(root);
    const offset = (s: 1 | -1, depth: number): number => {
        let o = rootSize.w / 2 + GAP;
        for (let d = 1; d < depth; d++) o += (colWidth[s][d] ?? 0) + GAP;
        return o;
    };

    const boxes: Placed[] = [{ node: root, label: label(root), x: -rootSize.w / 2, y: -rootSize.h / 2, w: rootSize.w, h: rootSize.h, branch: 0, depth: 0 }];
    const links: MapLayout['links'] = [];
    const place = (n: MindNode, parent: Placed, top: number, depth: number, s: 1 | -1, branch: number): void => {
        const { w, h } = size(n);
        const cy = top + (rows(n) * ROW) / 2;
        const o = offset(s, depth);
        const box: Placed = { node: n, label: label(n), x: s === 1 ? o : -(o + w), y: cy - h / 2, w, h, branch, depth };
        boxes.push(box);
        const px = s === 1 ? parent.x + parent.w : parent.x;
        const py = parent.y + parent.h / 2;
        const cx = s === 1 ? box.x : box.x + box.w;
        const mid = (px + cx) / 2;
        links.push({ d: `M${px},${py} C${mid},${py} ${mid},${cy} ${cx},${cy}`, branch });
        let t = top;
        for (const c of n.children) {
            place(c, box, t, depth + 1, s, branch);
            t += rows(c) * ROW;
        }
    };
    const tops: Record<1 | -1, number> = { 1: (-total[1] * ROW) / 2, [-1]: (-total[-1] * ROW) / 2 };
    root.children.forEach((c, i) => {
        const s = sides[i];
        place(c, boxes[0], tops[s], 1, s, i + 1);
        tops[s] += rows(c) * ROW;
    });

    const minX = Math.min(...boxes.map((b) => b.x)) - PAD;
    const minY = Math.min(...boxes.map((b) => b.y)) - PAD;
    const maxX = Math.max(...boxes.map((b) => b.x + b.w)) + PAD;
    const maxY = Math.max(...boxes.map((b) => b.y + b.h)) + PAD;
    for (const b of boxes) {
        b.x -= minX;
        b.y -= minY;
    }
    // Links were built in the same coordinates; shift their numbers with a transform in the viewer.
    return { boxes, links: links.map((l) => ({ ...l, d: shiftPath(l.d, -minX, -minY) })), width: maxX - minX, height: maxY - minY };
}

function shiftPath(d: string, dx: number, dy: number): string {
    return d.replace(/(-?[\d.]+),(-?[\d.]+)/g, (_, x: string, y: string) => `${Number(x) + dx},${Number(y) + dy}`);
}

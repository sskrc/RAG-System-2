import { formatSize } from '../../../../../utils/fileUtils';
import type { FNode, Profile, ProfileUnit } from './profile';
import { FLAME_DIM_INK, FLAME_GROUND, FLAME_INK, FLAME_SELECT, flameFill } from './palette';

// The flame graph, drawn as an icicle (the root on top) on one canvas. The
// layout is not stored: `visitFlame` walks the tree for a width and calls back
// with each box, and both the drawing and the hit test use it, so they cannot
// disagree about where a box is.

export const ROW_H = 18;
/** Rows drawn at most; a deeper stack is cut (the canvas has a size limit). */
const MAX_ROWS_DRAWN = 1000;

export interface Box { node: FNode; x: number; w: number; depth: number }

/**
 * Walk the boxes of `root` laid out over `width` pixels. A box narrower than
 * `minPx` is not visited, and neither is anything below it. `visit` may return
 * false to stop descending.
 */
function visitFlame(root: FNode, width: number, minPx: number, visit: (box: Box) => boolean | void): void {
    if (root.total <= 0) return;
    const scale = width / root.total;
    const stack: Box[] = [{ node: root, x: 0, w: width, depth: 0 }];
    while (stack.length) {
        const box = stack.pop()!;
        if (visit(box) === false) continue;
        if (box.depth + 1 >= MAX_ROWS_DRAWN) continue;
        let x = box.x;
        for (const kid of box.node.kids) {
            const w = kid.total * scale;
            if (w >= minPx) stack.push({ node: kid, x, w, depth: box.depth + 1 });
            x += w;
        }
    }
}

export function flameDepth(root: FNode): number {
    let max = 0;
    const stack: Array<[FNode, number]> = [[root, 0]];
    while (stack.length) {
        const [n, d] = stack.pop()!;
        if (d > max) max = d;
        if (d + 1 >= MAX_ROWS_DRAWN) continue;
        for (const k of n.kids) stack.push([k, d + 1]);
    }
    return max + 1;
}

export function boxAt(root: FNode, width: number, px: number, py: number): Box | null {
    const depth = Math.floor(py / ROW_H);
    let found: Box | null = null;
    visitFlame(root, width, 0.5, box => {
        if (box.depth > depth) return false;
        if (px < box.x || px >= box.x + box.w) return false;
        if (box.depth === depth) { found = box; return false; }
        return true;
    });
    return found;
}

export function drawFlame(
    ctx: CanvasRenderingContext2D,
    profile: Profile,
    root: FNode,
    width: number,
    height: number,
    match: ((fn: number) => boolean) | null,
    selected: FNode | null,
): void {
    ctx.fillStyle = FLAME_GROUND;
    ctx.fillRect(0, 0, width, height);
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    visitFlame(root, width, 0.5, ({ node, x, w, depth }) => {
        const f = node.fn >= 0 ? profile.funcs[node.fn] : null;
        const name = f ? f.name : '';
        const dim = match !== null && (node.fn < 0 || !match(node.fn));
        const y = depth * ROW_H;
        ctx.fillStyle = flameFill(name, dim);
        ctx.fillRect(x, y, Math.max(0.5, w - 0.5), ROW_H - 1);
        if (node === selected) {
            ctx.strokeStyle = FLAME_SELECT;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(x + 0.75, y + 0.75, Math.max(0.5, w - 2), ROW_H - 2.5);
        }
        if (w > 28 && name) {
            const chars = Math.floor((w - 6) / 6.6);
            const label = name.length > chars ? `${name.slice(0, Math.max(1, chars - 1))}…` : name;
            ctx.fillStyle = dim ? FLAME_DIM_INK : FLAME_INK;
            ctx.fillText(label, x + 3, y + ROW_H / 2);
        }
    });
}

export function formatValue(value: number, unit: ProfileUnit, unitName = ''): string {
    const round = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
    switch (unit) {
        case 'bytes': return formatSize(value);
        case 'ns':
            return value >= 1e9 ? `${round(value / 1e9)} s` : value >= 1e6 ? `${round(value / 1e6)} ms` : value >= 1e3 ? `${round(value / 1e3)} µs` : `${value} ns`;
        case 'us':
            return value >= 1e6 ? `${round(value / 1e6)} s` : value >= 1e3 ? `${round(value / 1e3)} ms` : `${Math.round(value)} µs`;
        case 'ms': return value >= 1e3 ? `${round(value / 1e3)} s` : `${round(value)} ms`;
        case 's': return `${round(value)} s`;
        default: return `${Math.round(value).toLocaleString('en-US')}${unitName ? ` ${unitName}` : ''}`;
    }
}

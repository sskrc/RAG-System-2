import type { NodeGraph } from './types';

// Where the boxes of a node graph go: the positions the file gives (Substance)
// or, when it gives none, columns by depth (the longest chain of nodes that
// feeds it) and rows within a column.

export const NODE_WIDTH = 150;
export const NODE_HEIGHT = 38;
const COLUMN_GAP = 70;
const ROW_GAP = 16;
const MARGIN = 20;

export interface LaidOut {
    width: number;
    height: number;
    boxes: Map<string, { x: number; y: number }>;
}

function depths(graph: NodeGraph): Map<string, number> {
    const inputs = new Map<string, string[]>();
    for (const e of graph.edges) {
        const list = inputs.get(e.to) ?? [];
        list.push(e.from);
        inputs.set(e.to, list);
    }
    const memo = new Map<string, number>();
    const visiting = new Set<string>();
    const depth = (id: string): number => {
        const known = memo.get(id);
        if (known !== undefined) return known;
        if (visiting.has(id)) return 0;
        visiting.add(id);
        let d = 0;
        for (const from of inputs.get(id) ?? []) d = Math.max(d, depth(from) + 1);
        visiting.delete(id);
        memo.set(id, d);
        return d;
    };
    for (const n of graph.nodes) depth(n.id);
    return memo;
}

export function layoutGraph(graph: NodeGraph): LaidOut {
    const boxes = new Map<string, { x: number; y: number }>();
    const placed = graph.nodes.every((n) => n.x !== undefined && n.y !== undefined);
    if (placed) {
        const minX = Math.min(...graph.nodes.map((n) => n.x ?? 0));
        const minY = Math.min(...graph.nodes.map((n) => n.y ?? 0));
        for (const n of graph.nodes) boxes.set(n.id, { x: (n.x ?? 0) - minX + MARGIN, y: (n.y ?? 0) - minY + MARGIN });
    } else {
        const level = depths(graph);
        const rows = new Map<number, number>();
        for (const n of graph.nodes) {
            const d = level.get(n.id) ?? 0;
            const row = rows.get(d) ?? 0;
            rows.set(d, row + 1);
            boxes.set(n.id, { x: MARGIN + d * (NODE_WIDTH + COLUMN_GAP), y: MARGIN + row * (NODE_HEIGHT + ROW_GAP) });
        }
    }
    let width = 0;
    let height = 0;
    for (const b of boxes.values()) {
        width = Math.max(width, b.x + NODE_WIDTH + MARGIN);
        height = Math.max(height, b.y + NODE_HEIGHT + MARGIN);
    }
    return { width, height, boxes };
}

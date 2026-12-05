import type { GraphData } from './graphModel';

// Where the nodes go, and what the viewer asks of the graph's shape. A file's
// own coordinates win; without them a force-directed layout (Fruchterman and
// Reingold with a grid for the repulsion) is run for a few hundred rounds, and
// a graph too big for that is put on a circle.

export type LayoutMethod = 'file' | 'force' | 'circle';

export interface Placed {
    x: Float64Array;
    y: Float64Array;
    method: LayoutMethod;
}

/** Above this many nodes no simulation is run. */
const FORCE_MAX_NODES = 5000;

export interface GraphIndex {
    inDegree: Int32Array;
    outDegree: Int32Array;
    degree: Int32Array;
    /** Neighbours of each node, either direction, without repeats. */
    neighbors: number[][];
}

export function indexGraph(g: GraphData): GraphIndex {
    const n = g.nodes.length;
    const inDegree = new Int32Array(n);
    const outDegree = new Int32Array(n);
    const sets: Array<Set<number>> = Array.from({ length: n }, () => new Set<number>());
    for (const e of g.edges) {
        outDegree[e.s]++;
        inDegree[e.t]++;
        if (e.s !== e.t) {
            sets[e.s].add(e.t);
            sets[e.t].add(e.s);
        }
    }
    const degree = new Int32Array(n);
    for (let i = 0; i < n; i++) degree[i] = inDegree[i] + outDegree[i];
    return { inDegree, outDegree, degree, neighbors: sets.map(s => [...s]) };
}

function circle(n: number): Placed {
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const r = Math.max(50, n * 2);
    for (let i = 0; i < n; i++) {
        const a = (i / Math.max(n, 1)) * Math.PI * 2;
        x[i] = Math.cos(a) * r;
        y[i] = Math.sin(a) * r;
    }
    return { x, y, method: 'circle' };
}

/** A small deterministic generator, so the same file always lays out the same. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function force(g: GraphData): Placed {
    const n = g.nodes.length;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const rand = rng(n * 7919 + g.edges.length);
    const side = Math.sqrt(n) * 40;
    for (let i = 0; i < n; i++) {
        x[i] = (rand() - 0.5) * side;
        y[i] = (rand() - 0.5) * side;
    }
    const k = 30; // the ideal edge length
    const k2 = k * k;
    const rounds = n <= 300 ? 300 : n <= 1000 ? 200 : n <= 2500 ? 120 : 70;
    const dx = new Float64Array(n);
    const dy = new Float64Array(n);
    const exact = n <= 600;
    const cell = k * 3;
    let temperature = side / 8;
    const cooling = temperature / (rounds + 1);

    const repel = (i: number, j: number) => {
        let ex = x[i] - x[j];
        let ey = y[i] - y[j];
        let d2 = ex * ex + ey * ey;
        if (d2 < 0.01) {
            ex = rand() - 0.5;
            ey = rand() - 0.5;
            d2 = ex * ex + ey * ey + 0.01;
        }
        const f = k2 / d2;
        dx[i] += ex * f;
        dy[i] += ey * f;
        dx[j] -= ex * f;
        dy[j] -= ey * f;
    };

    for (let round = 0; round < rounds; round++) {
        dx.fill(0);
        dy.fill(0);
        if (exact) {
            for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) repel(i, j);
        } else {
            const grid = new Map<number, number[]>();
            for (let i = 0; i < n; i++) {
                const key = Math.floor(x[i] / cell) * 100003 + Math.floor(y[i] / cell);
                const bucket = grid.get(key);
                if (bucket) bucket.push(i); else grid.set(key, [i]);
            }
            for (const [key, bucket] of grid) {
                const cx = Math.round(key / 100003);
                const cy = key - cx * 100003;
                // Each pair once: inside the bucket, and against four of the eight neighbours.
                for (let a = 0; a < bucket.length; a++) for (let c = a + 1; c < bucket.length; c++) repel(bucket[a], bucket[c]);
                for (const [ox, oy] of [[1, -1], [1, 0], [1, 1], [0, 1]]) {
                    const other = grid.get((cx + ox) * 100003 + (cy + oy));
                    if (other) for (const a of bucket) for (const c of other) repel(a, c);
                }
            }
        }
        for (const e of g.edges) {
            if (e.s === e.t) continue;
            const ex = x[e.s] - x[e.t];
            const ey = y[e.s] - y[e.t];
            const d = Math.sqrt(ex * ex + ey * ey) + 0.01;
            const f = d / k;
            dx[e.s] -= ex * f;
            dy[e.s] -= ey * f;
            dx[e.t] += ex * f;
            dy[e.t] += ey * f;
        }
        for (let i = 0; i < n; i++) {
            // A pull to the middle keeps separate components near each other.
            dx[i] -= x[i] * 0.02;
            dy[i] -= y[i] * 0.02;
            const d = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
            const step = Math.min(d, temperature);
            x[i] += (dx[i] / d) * step;
            y[i] += (dy[i] / d) * step;
        }
        temperature -= cooling;
    }
    return { x, y, method: 'force' };
}

export function placeNodes(g: GraphData): Placed {
    const n = g.nodes.length;
    if (g.positioned) {
        const x = new Float64Array(n);
        const y = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            x[i] = g.nodes[i].x ?? 0;
            y[i] = g.nodes[i].y ?? 0;
        }
        return { x, y, method: 'file' };
    }
    if (n > FORCE_MAX_NODES) return circle(n);
    return force(g);
}

/**
 * A 2D picture for a bare graph (SMILES, InChI): rings are regular polygons
 * (fused rings share an edge; spiro and bridged rings get an arc), chains
 * zigzag at 120 degrees, and substituents leave a ring atom along the
 * outside bisector. Bond length is 1.
 *
 * This is a layout, not a depiction engine: it never untangles a crossing,
 * so a cage compound can overlap itself. Plain organic molecules read right.
 */
import { emptyDrawing, type Drawing } from './model';
import type { Graph } from './smiles';

type P = [number, number];

/** Rings are searched only below this many atoms (one BFS per bond). */
const MAX_RING_SEARCH = 2500;
const TAU = Math.PI * 2;

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const ang = (v: P) => Math.atan2(v[1], v[0]);
const polar = (o: P, a: number, r = 1): P => [o[0] + Math.cos(a) * r, o[1] + Math.sin(a) * r];

// ───────────── rings ─────────────

function shortestPath(adj: number[][], a: number, b: number): number[] | null {
    const prev = new Map<number, number>([[a, -1]]);
    const queue = [a];
    for (let h = 0; h < queue.length; h++) {
        const v = queue[h];
        for (const w of adj[v]) {
            if ((v === a && w === b) || prev.has(w)) continue;
            prev.set(w, v);
            if (w === b) {
                const path = [b];
                for (let p = prev.get(b)!; p !== -1; p = prev.get(p)!) path.push(p);
                return path.reverse();
            }
            queue.push(w);
        }
    }
    return null;
}

/** A small set of smallest rings (one per independent cycle), each as its atoms in order. */
function findRings(adj: number[][], nodes: number[]): number[][] {
    if (nodes.length > MAX_RING_SEARCH) return [];
    const n = adj.length;
    const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a);
    let edges = 0;
    for (const v of nodes) edges += adj[v].length;
    edges /= 2;
    const expected = edges - nodes.length + 1;
    if (expected <= 0) return [];
    const found = new Map<string, number[]>();
    for (const a of nodes) {
        for (const b of adj[a]) {
            if (b < a) continue;
            const path = shortestPath(adj, a, b);
            if (path && path.length >= 3) found.set([...path].sort((x, y) => x - y).join(','), path);
        }
    }
    const sorted = [...found.values()].sort((x, y) => x.length - y.length);
    const covered = new Set<number>();
    const chosen: number[][] = [];
    for (const ring of sorted) {
        const ek = ring.map((v, i) => key(v, ring[(i + 1) % ring.length]));
        if (ek.every(k => covered.has(k))) continue;
        for (const k of ek) covered.add(k);
        chosen.push(ring);
        if (chosen.length >= expected) break;
    }
    return chosen;
}

// ───────────── ring systems ─────────────

/** `m` points from U to V, one bond apart, on the arc that bulges to the side of `away`. */
function arc(U: P, V: P, m: number, away: P): P[] {
    const k = m + 1;
    const chord = Math.hypot(V[0] - U[0], V[1] - U[1]);
    const M: P = [(U[0] + V[0]) / 2, (U[1] + V[1]) / 2];
    let nrm: P = chord > 0 ? [-(V[1] - U[1]) / chord, (V[0] - U[0]) / chord] : [1, 0];
    if ((away[0] - M[0]) * nrm[0] + (away[1] - M[1]) * nrm[1] < 0) nrm = [-nrm[0], -nrm[1]];
    if (chord >= k) {
        return Array.from({ length: m }, (_, j) => [U[0] + ((V[0] - U[0]) * (j + 1)) / k, U[1] + ((V[1] - U[1]) * (j + 1)) / k] as P);
    }
    // Total angle phi so that k equal chords of length 1 span U..V.
    let lo = 1e-6, hi = TAU - 1e-6;
    for (let it = 0; it < 50; it++) {
        const phi = (lo + hi) / 2;
        const g = (chord * Math.sin(phi / (2 * k))) / Math.sin(phi / 2);
        if (g < 1) lo = phi; else hi = phi;
    }
    const phi = (lo + hi) / 2;
    const r = chord / (2 * Math.sin(phi / 2));
    const d = r * Math.cos(phi / 2);
    const C: P = [M[0] - nrm[0] * d, M[1] - nrm[1] * d];
    const a0 = ang(sub(U, C));
    const at = (dir: number, j: number) => polar(C, a0 + (dir * phi * j) / k, r);
    // The sweep direction that ends at V (the other one ends on the far side of the circle).
    const end = at(1, k);
    const dir = Math.hypot(end[0] - V[0], end[1] - V[1]) < 1e-6 * (1 + chord) + 1e-3 ? 1 : -1;
    return Array.from({ length: m }, (_, j) => at(dir, j + 1));
}

/** Local coordinates for every atom of one ring system (rings that share atoms). */
function placeSystem(rings: number[][]): Map<number, P> {
    const pos = new Map<number, P>();
    const first = rings[0];
    const R = 1 / (2 * Math.sin(Math.PI / first.length));
    first.forEach((a, i) => pos.set(a, polar([0, 0], (TAU * i) / first.length - Math.PI / 2, R)));
    const left = rings.slice(1);
    while (left.length) {
        let best = -1, bestShared = 0;
        left.forEach((r, i) => {
            const shared = r.filter(a => pos.has(a)).length;
            // Rings sharing an edge (two atoms) first, then spiro ones.
            const score = shared >= 2 ? shared + 100 : shared;
            if (shared > 0 && score > bestShared) { best = i; bestShared = score; }
        });
        if (best < 0) break;
        const ring = left.splice(best, 1)[0];
        const n = ring.length;
        let cx = 0, cy = 0;
        for (const p of pos.values()) { cx += p[0]; cy += p[1]; }
        const centroid: P = [cx / pos.size, cy / pos.size];
        const placed = ring.map(a => pos.has(a));
        if (placed.every(Boolean)) continue;
        // Runs of unplaced atoms, each bounded by the placed atoms on either side.
        for (let s = 0; s < n; s++) {
            if (!placed[s] || placed[(s + 1) % n]) continue;
            let m = 0;
            while (!placed[(s + 1 + m) % n]) m++;
            const U = pos.get(ring[s])!;
            const vAtom = ring[(s + 1 + m) % n];
            const V = pos.get(vAtom)!;
            let pts: P[];
            if (vAtom === ring[s]) {
                // Spiro: a regular polygon with a vertex at the shared atom, away from the rest.
                const rr = 1 / (2 * Math.sin(Math.PI / n));
                const out = sub(U, centroid);
                const len = Math.hypot(out[0], out[1]);
                const C = polar(U, len > 0 ? ang(out) : 0, rr);
                const a0 = ang(sub(U, C));
                pts = Array.from({ length: m }, (_, j) => polar(C, a0 + (TAU * (j + 1)) / n, rr));
            } else pts = arc(U, V, m, [U[0] + V[0] - centroid[0], U[1] + V[1] - centroid[1]]);
            pts.forEach((p, j) => pos.set(ring[(s + 1 + j) % n], p));
            placed.forEach((_, i) => { if (pos.has(ring[i])) placed[i] = true; });
        }
    }
    return pos;
}

// ───────────── whole graph ─────────────

export function layoutGraph(g: Graph): Drawing {
    const n = g.el.length;
    const adj: number[][] = g.el.map(() => []);
    const orderOf = new Map<number, number>();
    for (const b of g.bonds) {
        adj[b.a].push(b.b); adj[b.b].push(b.a);
        orderOf.set(b.a * n + b.b, b.order); orderOf.set(b.b * n + b.a, b.order);
    }
    const order = (a: number, b: number) => orderOf.get(a * n + b) ?? 1;

    const comp = new Array<number>(n).fill(-1);
    const comps: number[][] = [];
    for (let s = 0; s < n; s++) {
        if (comp[s] >= 0) continue;
        const members = [s];
        comp[s] = comps.length;
        for (let h = 0; h < members.length; h++) {
            for (const w of adj[members[h]]) if (comp[w] < 0) { comp[w] = comps.length; members.push(w); }
        }
        comps.push(members);
    }

    const pos = new Array<P | null>(n).fill(null);
    let offsetX = 0;
    for (const members of comps) {
        const rings = findRings(adj, members);
        // Ring systems: rings linked by shared atoms.
        const systems: number[][][] = [];
        const sysOf = new Map<number, number>();
        for (const ring of rings) {
            const hit = [...new Set(ring.map(a => sysOf.get(a)).filter((x): x is number => x !== undefined))];
            let target: number;
            if (hit.length === 0) { target = systems.length; systems.push([]); }
            else {
                target = hit[0];
                for (const other of hit.slice(1)) {
                    for (const r of systems[other]) { systems[target].push(r); r.forEach(a => sysOf.set(a, target)); }
                    systems[other] = [];
                }
            }
            systems[target].push(ring);
            ring.forEach(a => sysOf.set(a, target));
        }
        const locals = new Map<number, Map<number, P>>();
        const localOf = (s: number) => {
            let l = locals.get(s);
            if (!l) { l = placeSystem(systems[s]); locals.set(s, l); }
            return l;
        };

        const turn = new Map<number, number>();
        const queue: number[] = [];
        const put = (a: number, p: P) => { pos[a] = p; queue.push(a); };
        /** Placed atoms nearer than this to `p` count as a clash. */
        const crowd = (p: P) => {
            let c = 0;
            for (const q of pos) if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.75) c++;
            return c;
        };
        const systemAt = (s: number, anchor: number | null, target: P, dir: number, mirror: boolean): Map<number, P> => {
            const local = localOf(s);
            let aL: P = [0, 0], beta = 0;
            if (anchor !== null) {
                aL = local.get(anchor)!;
                let cx = 0, cy = 0;
                for (const p of local.values()) { cx += p[0]; cy += p[1]; }
                const toC = sub([cx / local.size, cy / local.size], aL);
                beta = Math.hypot(toC[0], toC[1]) > 1e-9 ? ang(toC) : dir;
            }
            const out = new Map<number, P>();
            const delta = anchor === null ? 0 : dir - beta;
            for (const [a, p] of local) {
                let v = sub(p, aL);
                if (mirror) {
                    // Reflect across the axis from the anchor through the system's centre.
                    const c = Math.cos(-beta), si = Math.sin(-beta);
                    v = [v[0] * c - v[1] * si, -(v[0] * si + v[1] * c)];
                    const c2 = Math.cos(beta), s2 = Math.sin(beta);
                    v = [v[0] * c2 - v[1] * s2, v[0] * s2 + v[1] * c2];
                }
                const cos = Math.cos(delta), sin = Math.sin(delta);
                out.set(a, [target[0] + v[0] * cos - v[1] * sin, target[1] + v[0] * sin + v[1] * cos]);
            }
            return out;
        };
        const putSystem = (s: number, anchor: number | null, target: P, dir: number) => {
            let best = systemAt(s, anchor, target, dir, false);
            if (anchor !== null && n <= 400) {
                const cost = (m: Map<number, P>) => { let c = 0; for (const p of m.values()) c += crowd(p); return c; };
                const flipped = systemAt(s, anchor, target, dir, true);
                if (cost(flipped) < cost(best)) best = flipped;
            }
            for (const [a, p] of best) put(a, p);
        };

        // Start: the biggest ring system, else a chain end.
        const biggest = systems.reduce((best, sys, i) => (sys.length > (systems[best]?.length ?? 0) ? i : best), 0);
        if (systems.length > 0) putSystem(biggest, null, [0, 0], 0);
        else put(members.find(a => adj[a].length <= 1) ?? members[0], [0, 0]);

        for (let h = 0; h < queue.length; h++) {
            const A = queue[h];
            const here = pos[A]!;
            const kids = adj[A].filter(w => pos[w] === null);
            if (kids.length === 0) continue;
            const around = adj[A].filter(w => pos[w] !== null).map(w => ang(sub(pos[w]!, here)));
            const k = kids.length;
            const linear = adj[A].some(w => order(A, w) === 3) || adj[A].filter(w => order(A, w) === 2).length >= 2;
            const t = turn.get(A) ?? 1;
            let angles: number[];
            if (around.length === 0) angles = k === 1 ? [0] : kids.map((_, j) => (TAU * j) / k);
            else if (around.length === 1) {
                const theta = around[0];
                if (k === 1) {
                    const straight = theta + Math.PI;
                    const a1 = straight - t * (Math.PI / 3), a2 = straight + t * (Math.PI / 3);
                    // Zigzag, unless the other way has more room.
                    angles = [linear ? straight : n <= 400 && crowd(polar(here, a2)) < crowd(polar(here, a1)) ? a2 : a1];
                } else angles = kids.map((_, j) => theta + (TAU * (j + 1)) / (k + 1));
            } else {
                const sorted = [...around].sort((a, b) => a - b);
                let start = sorted[0], size = -1;
                sorted.forEach((a, i) => {
                    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + TAU;
                    if (next - a > size) { size = next - a; start = a; }
                });
                angles = kids.map((_, j) => start + (size * (j + 1)) / (k + 1));
            }
            kids.forEach((w, j) => {
                if (pos[w] !== null) return;
                const p = polar(here, angles[j]);
                const s = sysOf.get(w);
                if (s !== undefined && !locals.has(s)) putSystem(s, w, p, angles[j]);
                else put(w, p);
                // The next bond of a chain turns the other way: remember which way this one did.
                const rot = around.length === 1 && k === 1 ? Math.sin(angles[j] - (around[0] + Math.PI)) : 0;
                turn.set(w, rot > 1e-6 ? 1 : rot < -1e-6 ? -1 : around.length === 1 && k === 1 ? -t : j % 2 === 0 ? 1 : -1);
            });
        }

        // Anything the walk could not reach (a ring system met first from inside): leave at the origin.
        for (const a of members) if (pos[a] === null) pos[a] = [0, 0];
        let minX = Infinity, maxX = -Infinity;
        for (const a of members) { minX = Math.min(minX, pos[a]![0]); maxX = Math.max(maxX, pos[a]![0]); }
        const shift = offsetX - minX;
        for (const a of members) pos[a] = [pos[a]![0] + shift, pos[a]![1]];
        offsetX += maxX - minX + 1.6;
    }

    const d = emptyDrawing();
    d.bondLength = 1;
    for (let i = 0; i < n; i++) {
        d.atoms.push({ x: pos[i]![0], y: pos[i]![1], el: g.el[i], charge: g.charge[i], hs: g.hs[i] });
    }
    for (const b of g.bonds) d.bonds.push({ a: b.a, b: b.b, order: b.order, style: 'plain' });
    return d;
}

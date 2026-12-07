// The model LDraw files, LDD's LXFML and Studio's model.ldr are all read into: submodels, each a list
// of build steps, each step a list of placed things (a part, or another submodel).

import type { ColorSpace } from './palette';

/** Rotation (row-major 3x3) and translation of a placed thing. */
export interface Placement {
    m: readonly [number, number, number, number, number, number, number, number, number];
    x: number;
    y: number;
    z: number;
}

export interface Ref extends Placement {
    /** The part's number (`3001`), or the file name of a submodel that is not in the file. */
    part: string;
    color: number;
    /** Set when `part` is a submodel defined in the same file. */
    sub: LegoSub | null;
}

export interface LegoStep {
    refs: Ref[];
}

export interface LegoSub {
    name: string;
    title: string;
    meta: Array<[string, string]>;
    steps: LegoStep[];
    /** Lines that draw the shape itself (triangles and quads): a part defined in the file. */
    shapeLines: number;
}

export interface LegoModel {
    format: 'ldraw' | 'lxfml';
    colorSpace: ColorSpace;
    title: string;
    meta: Array<[string, string]>;
    /** The first one is the model itself. */
    subs: LegoSub[];
    /** The file's text, for the source tab. */
    source: string | null;
    /** A picture the file carries (PNG), and what it was called. */
    picture: Uint8Array | null;
    notes: Array<'noLibrary' | 'noSteps'>;
}

export interface Placed {
    part: string;
    color: number;
    x: number;
    y: number;
    z: number;
    step: number;
}

export interface Flattened {
    placed: Placed[];
    stepCount: number;
    truncated: boolean;
}

const MAX_PLACED = 150_000;
const MAX_DEPTH = 32;
/** The colour "of the part it sits in". */
const INHERIT = 16;

/**
 * Every part of `root`, submodels opened, at its place in the model. A submodel counts toward
 * the step of the line that places it: building instructions show a finished subassembly
 * arriving in one step.
 */
export function flatten(root: LegoSub): Flattened {
    const placed: Placed[] = [];
    let truncated = false;
    const walk = (sub: LegoSub, parent: Placement, parentColor: number, step: number, depth: number) => {
        for (const s of sub.steps) {
            for (const ref of s.refs) {
                if (placed.length >= MAX_PLACED) { truncated = true; return; }
                const m = parent.m;
                const x = m[0] * ref.x + m[1] * ref.y + m[2] * ref.z + parent.x;
                const y = m[3] * ref.x + m[4] * ref.y + m[5] * ref.z + parent.y;
                const z = m[6] * ref.x + m[7] * ref.y + m[8] * ref.z + parent.z;
                const color = ref.color === INHERIT ? parentColor : ref.color;
                if (ref.sub) {
                    if (depth >= MAX_DEPTH) { truncated = true; continue; }
                    const r = ref.m;
                    const child: Placement = {
                        m: [
                            m[0] * r[0] + m[1] * r[3] + m[2] * r[6], m[0] * r[1] + m[1] * r[4] + m[2] * r[7], m[0] * r[2] + m[1] * r[5] + m[2] * r[8],
                            m[3] * r[0] + m[4] * r[3] + m[5] * r[6], m[3] * r[1] + m[4] * r[4] + m[5] * r[7], m[3] * r[2] + m[4] * r[5] + m[5] * r[8],
                            m[6] * r[0] + m[7] * r[3] + m[8] * r[6], m[6] * r[1] + m[7] * r[4] + m[8] * r[7], m[6] * r[2] + m[7] * r[5] + m[8] * r[8],
                        ],
                        x, y, z,
                    };
                    walk(ref.sub, child, color, step, depth + 1);
                } else {
                    placed.push({ part: ref.part, color, x, y, z, step });
                }
            }
        }
    };
    const identity: Placement = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], x: 0, y: 0, z: 0 };
    // The root's own steps give the step numbers; a submodel is opened inside the step that places it.
    root.steps.forEach((s, i) => walk({ ...root, steps: [s] }, identity, INHERIT, i, 0));
    return { placed, stepCount: root.steps.length, truncated };
}

export interface InventoryRow {
    part: string;
    color: number;
    count: number;
}

/** Part x colour x count, the most numerous first. */
export function inventory(placed: readonly Placed[]): InventoryRow[] {
    const rows = new Map<string, InventoryRow>();
    for (const p of placed) {
        const key = `${p.part}\u0000${p.color}`;
        const row = rows.get(key);
        if (row) row.count++;
        else rows.set(key, { part: p.part, color: p.color, count: 1 });
    }
    return [...rows.values()].sort((a, b) => b.count - a.count || a.part.localeCompare(b.part, 'en', { numeric: true }) || a.color - b.color);
}

export interface TreeRow {
    sub: LegoSub;
    depth: number;
    /** How many times its parent places it. */
    times: number;
}

/** Submodels as a tree from `root`; one that is placed in several submodels appears under each. */
export function submodelTree(root: LegoSub): TreeRow[] {
    const rows: TreeRow[] = [];
    const walk = (sub: LegoSub, depth: number, times: number, path: Set<LegoSub>) => {
        rows.push({ sub, depth, times });
        if (path.has(sub) || depth > 12) return;
        const counts = new Map<LegoSub, number>();
        for (const s of sub.steps) for (const r of s.refs) if (r.sub) counts.set(r.sub, (counts.get(r.sub) ?? 0) + 1);
        const next = new Set(path).add(sub);
        for (const [child, n] of counts) walk(child, depth + 1, n, next);
    };
    walk(root, 0, 1, new Set());
    return rows;
}

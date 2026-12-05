/*
 * G-code of a mill or a router (`.nc`, `.ngc`), for GCodeViewer.
 *
 * The 3D-printer parser (parseGCode.ts) draws only the moves that extrude, and
 * hides the rest as travel, so a file that never extrudes showed nothing. Here
 * the feed moves (G1, G2, G3) are the cuts and G0 is the rapid travel, kept as
 * the two vertex arrays the viewer already draws (cuts as the first, rapids as
 * the second, in three.js axes: x, height, depth).
 *
 * G2 / G3 arcs are drawn from I / J / K (from the start point, or absolute
 * after G90.1) or from R, in the plane G17 / G18 / G19 selects; the axis
 * along the plane's normal is interpolated, so a helix rises. G20 / G21 and
 * G90 / G91 are honoured. Canned cycles (G73, G81-G89), G53, G28 / G30 and
 * G92 draw nothing; the first positioning move only sets where the tool is.
 *
 * There is no layer in a cut. The "layers" the viewer's slider counts are
 * steps along the toolpath, each an equal share of the feed commands, so the
 * slider replays the cutting order (the colour ramp follows it too).
 */

import { arcPoints } from '../circuitFab/model';
import { FloatGrow } from './floatGrow';
import type { GCodeLayer, ParsedGCode } from './parseGCode';

/** Steps the slider moves through, at most. */
const MAX_STEPS = 120;

/** Axis indexes (X, Y, Z) of an arc's plane: its two axes, the one along its normal, and the offset words of the two. */
const PLANES: Record<number, { a: number; b: number; c: number; offsetA: string; offsetB: string }> = {
    17: { a: 0, b: 1, c: 2, offsetA: 'I', offsetB: 'J' },
    18: { a: 2, b: 0, c: 1, offsetA: 'K', offsetB: 'I' },
    19: { a: 1, b: 2, c: 0, offsetA: 'J', offsetB: 'K' },
};

/** G codes that move nothing the toolpath should draw. */
const NO_DRAW = new Set([4, 10, 28, 30, 53, 92]);

export function parseCutGCode(text: string): ParsedGCode {
    const feed = new FloatGrow();
    const rapid = new FloatGrow();
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    // After each feed command: the vertex counts of both arrays, to cut the steps from.
    const marks: number[] = [];

    const pos = [0, 0, 0];
    let placed = false;
    let motion: number | null = null;
    let absolute = true;
    let arcAbsolute = false;
    let scale = 1;
    let plane = 17;

    const segment = (target: FloatGrow, from: number[], to: number[]) => {
        // three.js axes: x, height (Z), depth (Y).
        target.push6(from[0], from[2], from[1], to[0], to[2], to[1]);
        for (const p of [from, to]) {
            if (p[0] < min[0]) min[0] = p[0];
            if (p[2] < min[1]) min[1] = p[2];
            if (p[1] < min[2]) min[2] = p[1];
            if (p[0] > max[0]) max[0] = p[0];
            if (p[2] > max[1]) max[1] = p[2];
            if (p[1] > max[2]) max[2] = p[1];
        }
    };

    let start = 0;
    while (start <= text.length) {
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const line = text.slice(start, end).replace(/\(.*?\)|;.*$/g, '').toUpperCase();
        start = end + 1;
        if (!/[A-Z]/.test(line)) continue;

        const v: Record<string, number> = {};
        let noDraw = false;
        for (const word of line.matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)) {
            const n = Number(word[2]);
            if (word[1] !== 'G') {
                if (!(word[1] in v) && Number.isFinite(n)) v[word[1]] = n;
                continue;
            }
            if (n === 90) absolute = true;
            else if (n === 91) absolute = false;
            else if (n === 90.1) arcAbsolute = true;
            else if (n === 91.1) arcAbsolute = false;
            else if (n === 20) scale = 25.4;
            else if (n === 21) scale = 1;
            else if (n === 17 || n === 18 || n === 19) plane = n;
            else if (n === 0 || n === 1 || n === 2 || n === 3) motion = n;
            else if (n === 80 || (n >= 73 && n <= 89)) motion = null;
            else if (NO_DRAW.has(n)) noDraw = true;
        }
        if (noDraw || motion === null) continue;
        const given = ['X', 'Y', 'Z'].map((letter) => letter in v);
        if (!given.some(Boolean)) continue;

        const target = ['X', 'Y', 'Z'].map((letter, i) => {
            if (!given[i]) return pos[i];
            return absolute ? v[letter] * scale : pos[i] + v[letter] * scale;
        });
        if (!placed) {
            // Where the tool is before the first move is not known: that move only places it.
            placed = true;
            pos[0] = target[0]; pos[1] = target[1]; pos[2] = target[2];
            continue;
        }
        const from = [pos[0], pos[1], pos[2]];
        const into = motion === 0 ? rapid : feed;
        const { a, b, c, offsetA, offsetB } = PLANES[plane];
        const hasCenter = offsetA in v || offsetB in v;
        if ((motion === 2 || motion === 3) && (hasCenter || 'R' in v)) {
            const ccw = motion === 3;
            let ca: number, cb: number;
            if (hasCenter) {
                const oa = (v[offsetA] ?? 0) * scale;
                const ob = (v[offsetB] ?? 0) * scale;
                ca = arcAbsolute ? oa : from[a] + oa;
                cb = arcAbsolute ? ob : from[b] + ob;
            } else {
                const r = Math.abs(v.R) * scale;
                const da = target[a] - from[a];
                const db = target[b] - from[b];
                const d = Math.hypot(da, db);
                const h = d > 0 && r >= d / 2 ? Math.sqrt(r * r - (d * d) / 4) : 0;
                // The centre is left of the chord for a short counter-clockwise arc, right for a clockwise one; a negative R takes the long way.
                const side = ccw === (v.R > 0) ? 1 : -1;
                ca = from[a] + da / 2 - (side * h * db) / (d || 1);
                cb = from[b] + db / 2 + (side * h * da) / (d || 1);
            }
            const r0 = Math.hypot(from[a] - ca, from[b] - cb);
            const a0 = Math.atan2(from[b] - cb, from[a] - ca);
            let sweep = Math.atan2(target[b] - cb, target[a] - ca) - a0;
            // The same start and end is a full circle.
            if (ccw && sweep <= 1e-9) sweep += Math.PI * 2;
            if (!ccw && sweep >= -1e-9) sweep -= Math.PI * 2;
            if (r0 > 0) {
                const points = arcPoints(ca, cb, r0, a0, sweep);
                const count = points.length / 2;
                let previous = from;
                for (let i = 1; i < count; i += 1) {
                    const next = [0, 0, 0];
                    // The last point is the commanded end: I / J are rounded, so the arc's own end is a hair off.
                    const last = i === count - 1;
                    next[a] = last ? target[a] : points[i * 2];
                    next[b] = last ? target[b] : points[i * 2 + 1];
                    next[c] = from[c] + ((target[c] - from[c]) * i) / (count - 1);
                    segment(into, previous, next);
                    previous = next;
                }
            } else {
                segment(into, from, target);
            }
        } else {
            segment(into, from, target);
        }
        pos[0] = target[0]; pos[1] = target[1]; pos[2] = target[2];
        if (motion !== 0) marks.push(feed.vertices, rapid.vertices);
    }

    const commands = marks.length / 2;
    const steps = Math.min(MAX_STEPS, commands);
    const layers: GCodeLayer[] = [];
    for (let i = 0; i < steps; i += 1) {
        const at = Math.ceil(((i + 1) * commands) / steps) - 1;
        // Rapids after the last cut belong to the last step.
        layers.push({ z: null, extrusionEnd: marks[at * 2], travelEnd: i === steps - 1 ? rapid.vertices : marks[at * 2 + 1] });
    }
    // Rapids only: one step that shows them.
    if (layers.length === 0 && rapid.vertices > 0) layers.push({ z: null, extrusionEnd: 0, travelEnd: rapid.vertices });

    return {
        extrusion: feed.finish(),
        travel: rapid.finish(),
        layers,
        bounds: Number.isFinite(min[0]) ? { min, max } : null,
        layersFrom: 'toolpath',
        kind: 'cut',
    };
}

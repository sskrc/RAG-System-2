/*
 * G-code toolpath parser for GCodeViewer.
 *
 * The result is two flat vertex arrays (extrusion and travel, two vertices per
 * segment, in three.js axes: x, height, depth) plus the layer table as vertex
 * offsets into them. Layers are contiguous, so "layers 0..n" is one draw range
 * of one geometry - the viewer draws the whole print with two LineSegments
 * whatever the layer count.
 *
 * A layer is not "a new Z". Retraction Z-hop raises and lowers the nozzle on
 * every travel, and vase (spiral) mode changes Z on every G1, so cutting on
 * each Z change turned a 200-layer print into 12 200 layers and 24 400 meshes
 * (PA-191). Layers come from the slicer's own layer comments when the file
 * has them (Cura / ideaMaker `;LAYER:n`, PrusaSlicer / Orca `;LAYER_CHANGE`,
 * Bambu `; CHANGE_LAYER`, Simplify3D `; layer n, Z = ...`); otherwise a new
 * layer starts when an extruding move runs at a Z other than the current
 * layer's. Hops travel without extruding, so they stay in their layer.
 */

import { FloatGrow } from './floatGrow';
import { parseCutGCode } from './parseCutGCode';

export interface GCodeLayer {
    /** Z of the layer's first extruding move (null while it has none). */
    z: number | null;
    /** Vertex count of `extrusion` up to the end of this layer. */
    extrusionEnd: number;
    /** Vertex count of `travel` up to the end of this layer. */
    travelEnd: number;
}

export interface ParsedGCode {
    /** A print's extruding moves; a cutting file's feed moves (G1, G2, G3). */
    extrusion: Float32Array;
    /** A print's travel moves; a cutting file's rapids (G0). */
    travel: Float32Array;
    layers: GCodeLayer[];
    /** Box of the move end points, in the same axes as the vertices; null without moves. */
    bounds: { min: [number, number, number]; max: [number, number, number] } | null;
    layersFrom: 'comments' | 'extrusion-z' | 'toolpath';
    /** `cut`: a milling or routing file (no extrusion anywhere), drawn as a toolpath whose "layers" are steps along it. */
    kind: 'print' | 'cut';
}

/** Some move of the file extrudes (an `E` word before any comment on its line). */
const EXTRUDES = /^[^;(\n]*?(?:[\s\d.]|^)E[-+]?\.?\d/m;

/** Extruding moves closer than this in Z are the same layer (float noise in slicer output). */
const SAME_LAYER_Z = 1e-4;

const LAYER_COMMENT = /^\s*(?:LAYER:|LAYER_CHANGE\b|CHANGE_LAYER\b|layer \d+,)/;
const LAYER_COMMENT_LINE = /^[ \t]*;[ \t]*(?:LAYER:|LAYER_CHANGE\b|CHANGE_LAYER\b|layer \d+,)/m;

const param = (line: string, letter: string): number | null => {
    const m = line.match(new RegExp(`${letter}([-\\d.]+)`, 'i'));
    if (!m) return null;
    const value = parseFloat(m[1]);
    return Number.isFinite(value) ? value : null;
};

export function parseGCode(text: string): ParsedGCode {
    // A file that never extrudes is a mill's or a router's (`.nc`, `.ngc`): its
    // moves are the cuts, not the travel the print path hides.
    if (!EXTRUDES.test(text)) return parseCutGCode(text);
    const byComments = LAYER_COMMENT_LINE.test(text);
    const extrusion = new FloatGrow();
    const travel = new FloatGrow();
    const layers: GCodeLayer[] = [];
    let layer: GCodeLayer | null = null;
    let sawLayerComment = false;

    let x = 0, y = 0, z = 0, e = 0;
    let absoluteExtrusion = true;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

    // A new layer starts at the current totals, so a layer that receives no
    // moves still ends where the one before it did.
    const startLayer = (): GCodeLayer => {
        const next: GCodeLayer = { z: null, extrusionEnd: extrusion.vertices, travelEnd: travel.vertices };
        layers.push(next);
        layer = next;
        return next;
    };

    let start = 0;
    while (start <= text.length) {
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const rawLine = text.slice(start, end);
        start = end + 1;

        const semi = rawLine.indexOf(';');
        if (byComments && semi >= 0 && LAYER_COMMENT.test(rawLine.slice(semi + 1))) {
            // Moves before the first layer comment (start G-code, purge line)
            // belong to the first layer rather than to a layer of their own.
            if (sawLayerComment || !layer) startLayer();
            sawLayerComment = true;
        }
        const line = (semi >= 0 ? rawLine.slice(0, semi) : rawLine).trim();
        if (!line) continue;

        if (line === 'M82') { absoluteExtrusion = true; continue; }
        if (line === 'M83') { absoluteExtrusion = false; continue; }
        if (line.startsWith('G92')) {
            const reset = param(line, 'E');
            if (reset !== null) e = reset;
            continue;
        }
        // G0 / G1 / G00 / G01, not G04 (dwell), G10 (offsets) or G17 (plane).
        if (!/^G0*[01](?![\d.])/.test(line)) continue;

        const nx = param(line, 'X');
        const ny = param(line, 'Y');
        const nz = param(line, 'Z');
        const ne = param(line, 'E');
        const prevX = x, prevY = y, prevZ = z, prevE = e;
        if (nx !== null) x = nx;
        if (ny !== null) y = ny;
        if (nz !== null) z = nz;
        if (ne !== null) e = absoluteExtrusion ? ne : prevE + ne;

        // Only XY moves draw; pure Z (hops) and pure E (retract / prime) moves
        // just update the state.
        if (nx === null && ny === null) continue;

        const extruding = ne !== null && e > prevE + 0.0001;
        let current: GCodeLayer = layer ?? startLayer();
        if (extruding) {
            if (!byComments && current.z !== null && Math.abs(z - current.z) > SAME_LAYER_Z) {
                current = startLayer();
            }
            if (current.z === null) current.z = z;
            extrusion.push6(prevX, prevZ, prevY, x, z, y);
            current.extrusionEnd = extrusion.vertices;
        } else {
            travel.push6(prevX, prevZ, prevY, x, z, y);
            current.travelEnd = travel.vertices;
        }

        if (x < min[0]) min[0] = x;
        if (z < min[1]) min[1] = z;
        if (y < min[2]) min[2] = y;
        if (x > max[0]) max[0] = x;
        if (z > max[1]) max[1] = z;
        if (y > max[2]) max[2] = y;
    }

    return {
        extrusion: extrusion.finish(),
        travel: travel.finish(),
        layers,
        bounds: Number.isFinite(min[0]) ? { min, max } : null,
        layersFrom: byComments ? 'comments' : 'extrusion-z',
        kind: 'print',
    };
}

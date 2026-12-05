import { splitLines } from './text';

// Crease patterns: FOLD (.fold, JSON; edges with an assignment) and the
// Orihime / Oripa text format (.cp: `type x1 y1 x2 y2` per line).

/** FOLD's assignment letters; `U` also stands for the .cp "auxiliary" type. */
export type Assignment = 'B' | 'M' | 'V' | 'F' | 'U' | 'C' | 'J';

export interface Crease {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    kind: Assignment;
}

export interface CreasePattern {
    title: string;
    creases: Crease[];
    /** Several frames in one FOLD file: how many, and which this is. */
    frames: number;
    frame: number;
    classes: string[];
    info: Array<[string, string]>;
}

const ASSIGNMENTS = new Set(['B', 'M', 'V', 'F', 'U', 'C', 'J']);

type Json = Record<string, unknown>;

function inheritedFrame(file: Json, index: number): Json {
    // Frame 0 is the file's top level; the others live in file_frames and may
    // name a parent whose arrays they inherit.
    const frames = Array.isArray(file.file_frames) ? (file.file_frames as Json[]) : [];
    const chain: Json[] = [];
    let cur: Json | undefined = index === 0 ? file : frames[index - 1];
    let guard = 0;
    while (cur && guard++ < 16) {
        chain.unshift(cur);
        const parent: unknown = cur.frame_parent;
        cur = typeof parent === 'number' ? (parent === 0 ? file : frames[parent - 1]) : undefined;
    }
    return Object.assign({}, ...chain);
}

export function parseFold(text: string, frame = 0): CreasePattern {
    let file: Json;
    try {
        file = JSON.parse(text.replace(/^\uFEFF/, '')) as Json;
    } catch {
        throw new Error('format');
    }
    const frames = 1 + (Array.isArray(file.file_frames) ? file.file_frames.length : 0);
    const f = inheritedFrame(file, Math.min(Math.max(frame, 0), frames - 1));
    const coords = f.vertices_coords as number[][] | undefined;
    const edges = f.edges_vertices as number[][] | undefined;
    if (!Array.isArray(coords) || !Array.isArray(edges)) throw new Error('empty');
    const assign = Array.isArray(f.edges_assignment) ? (f.edges_assignment as string[]) : [];
    const creases: Crease[] = [];
    edges.forEach((e, i) => {
        const a = coords[e[0]];
        const b = coords[e[1]];
        if (!a || !b) return;
        const letter = String(assign[i] ?? 'U').toUpperCase();
        creases.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], kind: ASSIGNMENTS.has(letter) ? (letter as Assignment) : 'U' });
    });
    const info: Array<[string, string]> = [];
    for (const key of ['file_creator', 'file_author', 'file_title', 'file_description', 'frame_description']) {
        const v = f[key] ?? file[key];
        if (typeof v === 'string' && v) info.push([key, v]);
    }
    return {
        title: String(f.frame_title ?? file.file_title ?? ''),
        creases,
        frames,
        frame: Math.min(Math.max(frame, 0), frames - 1),
        classes: [...(Array.isArray(f.frame_classes) ? (f.frame_classes as string[]) : []), ...(Array.isArray(f.frame_attributes) ? (f.frame_attributes as string[]) : [])],
        info,
    };
}

const CP_KIND: Readonly<Record<number, Assignment>> = { 0: 'F', 1: 'B', 2: 'M', 3: 'V', 4: 'U' };

export function parseCp(text: string): CreasePattern {
    const creases: Crease[] = [];
    for (const line of splitLines(text)) {
        const p = line.trim().split(/\s+/).map(Number);
        if (p.length < 5 || p.slice(0, 5).some(n => !Number.isFinite(n))) continue;
        creases.push({ x1: p[1], y1: p[2], x2: p[3], y2: p[4], kind: CP_KIND[p[0]] ?? 'U' });
    }
    if (creases.length === 0) throw new Error('empty');
    return { title: '', creases, frames: 1, frame: 0, classes: [], info: [] };
}

export const countByKind = (cp: CreasePattern): Record<Assignment, number> => {
    const out: Record<Assignment, number> = { B: 0, M: 0, V: 0, F: 0, U: 0, C: 0, J: 0 };
    for (const c of cp.creases) out[c.kind]++;
    return out;
};

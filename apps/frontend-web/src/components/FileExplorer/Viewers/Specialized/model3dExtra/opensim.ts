/**
 * OpenSim files for the motion-capture viewer:
 *   - `.trc`, the marker trajectories of a capture: a tab-separated text file
 *     with a two-line header (`DataRate`, `NumFrames`, `NumMarkers`, `Units`),
 *     a row of marker names, a row of X1 Y1 Z1 ... and one row per frame
 *     (frame number, time, then x y z per marker). Drawn as a cloud of points;
 *   - `.mot` and `.sto`, tables of curves over time (joint angles, ground
 *     reaction forces, muscle states): a short `key=value` header ending in
 *     `endheader`, a row of column labels and the numbers;
 *   - `.osim`, the model: XML with bodies, joints (and their coordinates),
 *     markers and forces, shown as a tree from the ground down.
 * `.trc` is also used by Vector CAN traces and `.sto` by Stockholm alignments,
 * so `sniffOpenSim` looks at the head. Format notes: the OpenSim documentation
 * ("OpenSim Documentation: Motion Files .trc / .mot / .sto").
 */

import { MotionError, formatSeconds, type MotionData } from './motion';
import type { Report, TreeNode } from '../gameAsset/report';

const MAX_VALUES = 60_000_000;
const MAX_ROWS = 300_000;
const MAX_COLUMNS = 2000;
const MAX_LIST = 400;

const head = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes.subarray(0, 4096));

/** Whether the head is an OpenSim `.trc` (first word `PathFileType`) or `.sto` (a header ending in `endheader`). */
export function sniffOpenSim(bytes: Uint8Array, filename: string): boolean {
    const name = filename.toLowerCase();
    if (name.endsWith('.trc')) return /^\s*PathFileType\b/.test(head(bytes));
    if (name.endsWith('.sto')) {
        const text = new TextDecoder('utf-8').decode(bytes);
        return !/^\s*# STOCKHOLM/.test(text) && /^endheader\s*$/m.test(text);
    }
    return true;
}

// ───────────────────────── .trc ─────────────────────────

const cells = (line: string) => line.split('\t');

/** Marker trajectories as the motion viewer's point cloud. */
export function parseTrc(text: string): MotionData {
    const lines = text.split(/\r?\n/);
    const first = lines.findIndex(l => l.trim().startsWith('PathFileType'));
    if (first < 0 || lines.length < first + 5) throw new MotionError('not a TRC file');
    const keys = cells(lines[first + 1]).map(s => s.trim());
    const values = cells(lines[first + 2]).map(s => s.trim());
    const header = (key: string) => values[keys.indexOf(key)];
    const names = cells(lines[first + 3]).slice(2).map(s => s.trim()).filter(Boolean);
    const rate = Number(header('DataRate'));
    const units = header('Units') ?? '';
    const markers = names.length;
    if (markers < 1) throw new MotionError('no marker names');
    const fps = rate > 0 ? rate : 100;
    const maxFrames = Math.max(1, Math.floor(MAX_VALUES / (3 * markers)));
    const data: number[] = [];
    let frames = 0;
    let capped = false;
    for (let i = first + 5; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        if (frames >= maxFrames) { capped = true; break; }
        const c = cells(line);
        for (let k = 0; k < markers * 3; k++) {
            const raw = c[2 + k];
            data.push(raw === undefined || raw.trim() === '' ? NaN : Number(raw));
        }
        frames++;
    }
    if (frames < 1) throw new MotionError('no frames');
    const flat = Float32Array.from(data);
    return {
        format: 'TRC', up: 'y', frames, fps, pointCount: markers, lines: new Uint32Array(0),
        info: [
            ['markers', String(markers)], ['frames', String(frames)], ['rate', `${fps} Hz`],
            ['duration', formatSeconds(frames / fps)], ...(units ? [['units', units] as [string, string]] : []),
        ],
        notes: capped ? ['truncated'] : [],
        fill(frame, out) {
            const at = frame * markers * 3;
            for (let i = 0; i < markers * 3; i++) out[i] = flat[at + i];
        },
    };
}

// ───────────────────────── .mot / .sto ─────────────────────────

export interface MotionTable {
    /** The `name` line of the header, if any. */
    name: string;
    /** `null` when the header does not say (a `.sto` of states or forces). */
    inDegrees: boolean | null;
    /** The first column (time, or a sample index when the first column is not time). */
    time: Float64Array;
    timeLabel: string;
    names: string[];
    data: Float32Array[];
    rows: number;
    /** Columns of vectors or text that are not drawn. */
    skipped: number;
    cappedRows: boolean;
    cappedColumns: boolean;
}

export function parseMotionTable(text: string): MotionTable {
    const lines = text.split(/\r?\n/);
    const end = lines.findIndex(l => l.trim() === 'endheader');
    if (end < 0) throw new MotionError('no endheader line');
    let name = '', inDegrees: boolean | null = null;
    for (let i = 0; i < end; i++) {
        const line = lines[i].trim();
        const m = /^(\w+)\s*[= \t]\s*(.*)$/.exec(line);
        if (i === 0 && !/[=]/.test(line)) { name = line.replace(/^name\s+/, ''); continue; }
        if (!m) continue;
        if (m[1] === 'name') name = m[2];
        else if (m[1] === 'inDegrees') inDegrees = /^yes|true$/i.test(m[2].trim());
    }
    let labelLine = end + 1;
    while (labelLine < lines.length && !lines[labelLine].trim()) labelLine++;
    if (labelLine >= lines.length) throw new MotionError('no column labels');
    const split = (line: string) => (line.includes('\t') ? line.split('\t') : line.trim().split(/\s+/)).map(s => s.trim()).filter((s, i, a) => s !== '' || i < a.length - 1);
    const labels = split(lines[labelLine]).filter(Boolean);
    if (labels.length < 2) throw new MotionError('fewer than two columns');
    const nCols = Math.min(labels.length, MAX_COLUMNS + 1);
    const cols: number[][] = Array.from({ length: nCols }, () => []);
    const bad = new Array<boolean>(nCols).fill(false);
    let rows = 0, cappedRows = false;
    for (let i = labelLine + 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        if (rows >= MAX_ROWS || rows * nCols >= MAX_VALUES) { cappedRows = true; break; }
        const c = split(line);
        for (let k = 0; k < nCols; k++) {
            const raw = c[k];
            const x = raw === undefined ? NaN : Number(raw);
            if (Number.isNaN(x) && raw !== undefined && raw !== 'nan' && raw !== 'NaN') bad[k] = true;
            cols[k].push(x);
        }
        rows++;
    }
    if (rows < 1) throw new MotionError('no rows');
    const keep: number[] = [];

    for (let k = 1; k < nCols; k++) if (!bad[k]) keep.push(k);
    if (keep.length === 0) throw new MotionError('no numeric columns (vectors or text only)');
    return {
        name, inDegrees, rows, time: Float64Array.from(cols[0]), timeLabel: labels[0],
        names: keep.map(k => labels[k]), data: keep.map(k => Float32Array.from(cols[k])),
        skipped: nCols - 1 - keep.length, cappedRows, cappedColumns: labels.length > nCols,
    };
}

// ───────────────────────── .osim ─────────────────────────

interface Joint { name: string; type: string; parent: string; child: string; coordinates: Array<{ name: string; motion: string; range: string }> }

export interface OsimModel {
    name: string;
    version: string;
    bodies: Array<{ name: string; mass: string }>;
    joints: Joint[];
    markers: string[];
    forces: Array<{ name: string; type: string }>;
}

const kids = (el: Element) => Array.from(el.children);
const childText = (el: Element, tag: string) => kids(el).find(c => c.tagName === tag)?.textContent?.trim() ?? '';
const frameBody = (ref: string) => (ref.split('/').pop() ?? ref).replace(/_offset$/, '');

export function parseOsim(xml: string): OsimModel {
    const doc = new DOMParser().parseFromString(xml.replace(/<(\/?)(\w+)::(\w+)/g, '<$1$2_$3'), 'application/xml');
    if (doc.querySelector('parsererror')) throw new MotionError('not well-formed XML');
    const root = doc.documentElement;
    if (root.tagName !== 'OpenSimDocument') throw new MotionError('not an OpenSimDocument');
    const model = kids(root).find(c => c.tagName === 'Model');
    if (!model) throw new MotionError('no Model element');
    const objects = (setTag: string) => Array.from(model.querySelectorAll(`${setTag} > objects`)).flatMap(o => kids(o));
    const bodyEls = Array.from(model.querySelectorAll('BodySet > objects > Body'));
    const bodies = bodyEls.map(b => ({ name: b.getAttribute('name') ?? '', mass: childText(b, 'mass') }));
    const coords = (j: Element) => Array.from(j.querySelectorAll('Coordinate')).map(c => ({
        name: c.getAttribute('name') ?? '', motion: childText(c, 'motion_type'), range: childText(c, 'range'),
    }));
    const joints: Joint[] = [];
    const jointSet = model.querySelector('JointSet > objects');
    if (jointSet) {
        for (const j of kids(jointSet)) {
            joints.push({
                name: j.getAttribute('name') ?? '', type: j.tagName,
                parent: frameBody(childText(j, 'socket_parent_frame')), child: frameBody(childText(j, 'socket_child_frame')),
                coordinates: coords(j),
            });
        }
    } else {
        // Older models keep each joint inside the body it moves.
        for (const b of bodyEls) {
            const holder = kids(b).find(c => c.tagName === 'Joint');
            const j = holder ? kids(holder)[0] : undefined;
            if (!j) continue;
            joints.push({
                name: j.getAttribute('name') ?? '', type: j.tagName, parent: childText(j, 'parent_body'),
                child: b.getAttribute('name') ?? '', coordinates: coords(j),
            });
        }
    }
    return {
        name: model.getAttribute('name') ?? '', version: root.getAttribute('Version') ?? '',
        bodies, joints,
        markers: objects('MarkerSet').filter(m => m.tagName === 'Marker').map(m => m.getAttribute('name') ?? ''),
        forces: objects('ForceSet').map(f => ({ name: f.getAttribute('name') ?? '', type: f.tagName })),
    };
}

const num = (s: string) => {
    const x = Number(s);
    return Number.isFinite(x) ? String(+x.toPrecision(4)) : s;
};

/** The model as a report: counts, then bodies and joints as a tree from the ground. */
export function osimReport(model: OsimModel, label: (key: string) => string, source: string): Report {
    const byParent = new Map<string, Joint[]>();
    for (const j of model.joints) byParent.set(j.parent, [...(byParent.get(j.parent) ?? []), j]);
    const mass = new Map(model.bodies.map(b => [b.name, b.mass]));
    const seen = new Set<string>();
    const bodyNode = (name: string, via: Joint | null, depth: number): TreeNode => {
        seen.add(name);
        const m = Number(mass.get(name)) > 0 ? mass.get(name) : undefined;
        const children: TreeNode[] = [];
        if (via) {
            for (const c of via.coordinates) {
                const range = c.range.split(/\s+/).filter(Boolean).map(num).join(' … ');
                children.push({ label: c.name, tag: c.motion || undefined, value: range || undefined });
            }
        }
        if (depth < 64) {
            for (const j of byParent.get(name) ?? []) if (!seen.has(j.child)) children.push(bodyNode(j.child, j, depth + 1));
        }
        return {
            label: name, tag: via ? via.type : undefined,
            value: [via?.name, m ? `${num(m)} kg` : ''].filter(Boolean).join(' · ') || undefined,
            children: children.length ? children : undefined,
        };
    };
    const groundName = model.joints.find(j => !model.joints.some(k => k.child === j.parent))?.parent || 'ground';
    const tree = bodyNode(groundName, null, 0);
    const loose = model.bodies.filter(b => !seen.has(b.name));
    const roots: TreeNode[] = [tree, ...loose.map(b => ({ label: b.name, value: b.mass ? `${num(b.mass)} kg` : undefined }))];
    const group = (title: string, items: TreeNode[]): TreeNode => ({
        label: title, value: String(items.length), children: items.slice(0, MAX_LIST), total: items.length > MAX_LIST ? items.length : undefined,
    });
    const nodes: TreeNode[] = [...roots];
    if (model.markers.length) nodes.push(group(label('markers'), model.markers.map(m => ({ label: m }))));
    if (model.forces.length) nodes.push(group(label('forces'), model.forces.map(f => ({ label: f.name, tag: f.type }))));
    const totalMass = model.bodies.reduce((a, b) => a + (Number(b.mass) || 0), 0);
    const coordinates = model.joints.reduce((a, j) => a + j.coordinates.length, 0);
    return {
        summary: `OpenSim ${model.version} · ${model.bodies.length} / ${model.joints.length}`,
        sections: [
            {
                kind: 'kv', rows: [
                    [label('model'), model.name], [label('version'), model.version], [label('bodies'), String(model.bodies.length)],
                    [label('joints'), String(model.joints.length)], [label('coordinates'), String(coordinates)],
                    [label('markers'), String(model.markers.length)], [label('forces'), String(model.forces.length)],
                    ...(totalMass > 0 ? [[label('mass'), `${num(String(totalMass))} kg`] as [string, string]] : []),
                ],
            },
            { kind: 'tree', root: { label: model.name || 'model', children: nodes } },
        ],
        source,
    };
}

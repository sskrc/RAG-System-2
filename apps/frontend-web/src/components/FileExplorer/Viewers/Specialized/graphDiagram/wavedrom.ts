import JSON5 from 'json5';
import { INK, INK_DIM, WAVE_DATA, WAVE_MARK, WAVE_UNKNOWN } from './palette';
import { arrowHead, type Scene, type SceneItem } from './scene';
import { parseBitField } from './wavedromReg';

// WaveDrom: a JSON5 timing diagram (or, with `reg`, a bit-field diagram: wavedromReg.ts). Each signal's `wave` string has one
// character per period (p n P N clocks, 0 1 h l levels, x unknown, z high-Z,
// = and 2-9 data, u d pulled levels, | a gap, . repeats the one before);
// `data` names the data boxes, `node` marks points that `edge` connects.
// Groups (nested arrays) get a bracket and a rotated name.

interface Lane {
    name: string;
    wave: string;
    data: string[];
    node: string;
    depth: number;
}

interface Group {
    name: string;
    depth: number;
    from: number;
    to: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function collect(list: unknown[], depth: number, lanes: Lane[], groups: Group[]): void {
    let start = 0;
    let name = '';
    const items = list.slice();
    if (typeof items[0] === 'string') {
        name = items.shift() as string;
        start = lanes.length;
    }
    for (const it of items) {
        if (Array.isArray(it)) collect(it, depth + 1, lanes, groups);
        else if (isRecord(it)) {
            const wave = typeof it.wave === 'string' ? it.wave : '';
            const data = Array.isArray(it.data) ? it.data.map(String) : typeof it.data === 'string' ? it.data.split(/\s+/) : [];
            lanes.push({ name: typeof it.name === 'string' ? it.name : '', wave, data, node: typeof it.node === 'string' ? it.node : '', depth });
        }
    }
    if (name !== '' && lanes.length > start) groups.push({ name, depth, from: start, to: lanes.length - 1 });
}

const LANE_H = 30;
const LEVEL_HIGH = 6;
const LEVEL_LOW = 24;
const MID = 15;
const SLOPE = 3;

interface Cell {
    ch: string;
    cont: boolean;
    gap: boolean;
}

function cellsOf(wave: string): Cell[] {
    const cells: Cell[] = [];
    let last = 'x';
    for (const raw of wave) {
        if (raw === '.') cells.push({ ch: last, cont: true, gap: false });
        else if (raw === '|') cells.push({ ch: last, cont: true, gap: true });
        else {
            last = raw;
            cells.push({ ch: raw, cont: false, gap: false });
        }
    }
    return cells;
}

const levelOf = (ch: string): number | null => {
    if ('1hHu'.includes(ch)) return LEVEL_HIGH;
    if ('0lLd'.includes(ch)) return LEVEL_LOW;
    return null;
};

function drawLane(cells: Cell[], data: string[], x0: number, y0: number, cw: number, out: SceneItem[]): void {
    let prev: number | null = null; // the level the previous cell ended on
    let dataAt = 0;
    const line = (pts: Array<[number, number]>) => out.push({ k: 'poly', pts: pts.map(([x, y]) => [x, y0 + y] as [number, number]), stroke: INK, sw: 1.5 });
    for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const x = x0 + i * cw;
        if (c.ch === 'p' || c.ch === 'P' || c.ch === 'n' || c.ch === 'N') {
            const hi = c.ch === 'p' || c.ch === 'P';
            const a = hi ? LEVEL_LOW : LEVEL_HIGH;
            const b = hi ? LEVEL_HIGH : LEVEL_LOW;
            line([[x, a], [x, b], [x + cw / 2, b], [x + cw / 2, a], [x + cw, a]]);
            prev = a;
            continue;
        }
        const level = levelOf(c.ch);
        if (level !== null) {
            const dashed = c.ch === 'u' || c.ch === 'd';
            const pts: Array<[number, number]> = prev !== null && prev !== level && !c.cont ? [[x, prev], [x + SLOPE, level], [x + cw, level]] : [[x, level], [x + cw, level]];
            if (prev === null && !c.cont) pts.unshift([x, MID]);
            out.push({ k: 'poly', pts: pts.map(([px, py]) => [px, y0 + py] as [number, number]), stroke: INK, sw: 1.5, dash: dashed ? '4 3' : undefined });
            prev = level;
        } else if (c.ch === 'z') {
            line([[x, MID], [x + cw, MID]]);
            prev = null;
        } else if (c.ch === 'x' || (c.ch >= '2' && c.ch <= '9') || c.ch === '=') {
            if (c.cont) {
                // The box was drawn from its first cell; only the gap mark is left.
            } else {
                let span = 1;
                while (i + span < cells.length && cells[i + span].cont && cells[i + span].ch === c.ch) span++;
                const w = span * cw;
                const unknown = c.ch === 'x';
                const fill = unknown ? WAVE_UNKNOWN : WAVE_DATA[c.ch === '=' ? 0 : Number(c.ch) - 1] ?? WAVE_DATA[0];
                out.push({
                    k: 'poly',
                    pts: [[x + SLOPE, LEVEL_HIGH], [x + w - SLOPE, LEVEL_HIGH], [x + w, MID], [x + w - SLOPE, LEVEL_LOW], [x + SLOPE, LEVEL_LOW], [x, MID]].map(([px, py]) => [px, y0 + py] as [number, number]),
                    closed: true, fill, stroke: INK, sw: 1.5,
                });
                if (!unknown) {
                    const label = data[dataAt++];
                    if (label !== undefined) out.push({ k: 'text', x: x + w / 2, y: y0 + MID + 4, text: label, size: 11, anchor: 'middle', fill: INK });
                }
            }
            prev = null;
        } else {
            prev = null;
        }
        if (c.gap) {
            const gx = x + cw / 2;
            out.push({ k: 'poly', pts: [[gx - 2, y0 + MID + 6], [gx + 2, y0 + MID - 6]], stroke: INK_DIM, sw: 1 });
            out.push({ k: 'poly', pts: [[gx + 2, y0 + MID + 6], [gx + 6, y0 + MID - 6]], stroke: INK_DIM, sw: 1 });
        }
    }
}

export function parseWaveDrom(src: string): Scene {
    // WaveDrom files are sometimes written as `{signal: [...]}` after a variable, e.g. `var a = {...}`.
    const body = src.replace(/^\s*(?:var|let|const)\s+\w+\s*=\s*/, '').replace(/;\s*$/, '');
    const doc: unknown = JSON5.parse(body);
    if (isRecord(doc) && Array.isArray(doc.reg)) return parseBitField(doc);
    if (!isRecord(doc) || !Array.isArray(doc.signal)) throw new Error('format');
    const lanes: Lane[] = [];
    const groups: Group[] = [];
    collect(doc.signal, 0, lanes, groups);
    if (lanes.length === 0) throw new Error('format');

    const config = isRecord(doc.config) ? doc.config : {};
    const hscale = typeof config.hscale === 'number' && config.hscale > 0 ? Math.min(config.hscale, 8) : 1;
    const cw = 40 * hscale;
    const maxDepth = lanes.reduce((m, l) => Math.max(m, l.depth), 0);
    const nameWidth = lanes.reduce((m, l) => Math.max(m, l.name.length * 7), 20);
    const left = 24 * (maxDepth + (groups.length ? 1 : 0)) + nameWidth + 8;
    const head = isRecord(doc.head) ? doc.head : {};
    const foot = isRecord(doc.foot) ? doc.foot : {};
    const tick = typeof head.tick === 'number' ? head.tick : typeof head.tock === 'number' ? head.tock : undefined;
    const top = (typeof head.text === 'string' ? 28 : 0) + (tick !== undefined ? 18 : 0);
    const items: SceneItem[] = [];
    const maxCells = Math.min(512, lanes.reduce((m, l) => Math.max(m, l.wave.length), 0));

    if (typeof head.text === 'string') items.push({ k: 'text', x: left, y: 18, text: head.text, size: 14, bold: true });
    if (tick !== undefined) for (let i = 0; i < maxCells; i++) items.push({ k: 'text', x: left + i * cw + cw / 2, y: top - 4, text: String(tick + i), size: 10, anchor: 'middle', fill: INK_DIM });

    const nodes = new Map<string, [number, number]>();
    lanes.forEach((lane, row) => {
        const y0 = top + row * LANE_H;
        if (lane.name) items.push({ k: 'text', x: left - 8, y: y0 + MID + 4, text: lane.name, size: 12, anchor: 'end' });
        const cells = cellsOf(lane.wave.slice(0, maxCells));
        drawLane(cells, lane.data, left, y0, cw, items);
        for (let i = 0; i < lane.node.length && i < cells.length; i++) {
            const ch = lane.node[i];
            if (ch !== '.') nodes.set(ch, [left + i * cw + cw / 2, y0 + MID]);
        }
    });
    for (const g of groups) {
        const x = 12 + g.depth * 24 - 4;
        const y0 = top + g.from * LANE_H + 3;
        const y1 = top + (g.to + 1) * LANE_H - 3;
        items.push({ k: 'poly', pts: [[x + 6, y0], [x, y0], [x, y1], [x + 6, y1]], stroke: WAVE_MARK, sw: 1 });
        items.push({ k: 'text', x: x - 4, y: (y0 + y1) / 2, text: g.name, size: 11, anchor: 'middle', fill: INK_DIM, rot: -90 });
    }
    if (Array.isArray(doc.edge)) {
        for (const spec of doc.edge.slice(0, 500)) {
            const m = typeof spec === 'string' ? /^(\w)\s*(<?)([-~|]+)(>?)\s*(\w)\s*(.*)$/.exec(spec.trim()) : null;
            if (!m) continue;
            const a = nodes.get(m[1]);
            const b = nodes.get(m[5]);
            if (!a || !b) continue;
            items.push({ k: 'poly', pts: [a, b], stroke: WAVE_MARK, sw: 1 });
            if (m[4]) items.push(arrowHead(a, b, 7, WAVE_MARK));
            if (m[2]) items.push(arrowHead(b, a, 7, WAVE_MARK));
            if (m[6]) items.push({ k: 'text', x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 - 3, text: m[6], size: 10, anchor: 'middle', fill: INK });
        }
    }
    const bottom = top + lanes.length * LANE_H;
    if (typeof foot.text === 'string') items.push({ k: 'text', x: left, y: bottom + 18, text: foot.text, size: 12 });
    return { items, skipped: 0 };
}

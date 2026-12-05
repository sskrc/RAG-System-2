// Go: SGF trees (mainline played out with captures, branch marks, setup
// stones) and the main line of the Korean / Chinese formats NGF, GIB, UGF.

import type { InfoRows, PlyEntry } from './types';
import { MAX_GAMES, MAX_PLIES } from './types';
import { splitLines } from './text';

export type Stone = 0 | 1 | 2; // empty, black, white

export interface GoMove {
    color: 1 | 2;
    /** -1 for a pass. */
    x: number;
    y: number;
    comment?: string;
    /** Alternatives to this move at the same point of the tree: [x, y] pairs. */
    branches?: Array<[number, number]>;
    /** Labels (LB) at this node: "x,y,text". */
    labels?: Array<[number, number, string]>;
}

export interface GoRecord {
    cols: number;
    rows: number;
    info: InfoRows;
    /** AB / AW / AE before the first move. */
    setup: Array<{ x: number; y: number; c: Stone }>;
    moves: GoMove[];
    comment?: string;
    /** Whether the tree has more than the mainline. */
    hasBranches: boolean;
}

// ───────────────────────── SGF ─────────────────────────

interface SgfNode {
    props: Map<string, string[]>;
    children: SgfNode[];
}

const MAX_SGF_NODES = 400_000;

/** Every game tree of an SGF collection. */
export function parseSgfCollection(text: string): SgfNode[] {
    const roots: SgfNode[] = [];
    let i = 0;
    const n = text.length;
    let budget = MAX_SGF_NODES;

    const parseProps = (node: SgfNode) => {
        for (;;) {
            while (i < n && /\s/.test(text[i])) i++;
            let j = i;
            while (j < n && /[A-Za-z]/.test(text[j])) j++;
            if (j === i) return;
            const key = text.slice(i, j).replace(/[a-z]/g, '');
            i = j;
            const values: string[] = [];
            for (;;) {
                while (i < n && /\s/.test(text[i])) i++;
                if (text[i] !== '[') break;
                i++;
                let v = '';
                while (i < n && text[i] !== ']') {
                    if (text[i] === '\\' && i + 1 < n) {
                        i++;
                        if (text[i] === '\n' || text[i] === '\r') { i++; if (text[i] === '\n' && text[i - 1] === '\r') i++; continue; }
                    }
                    v += text[i++];
                }
                i++;
                values.push(v);
            }
            if (key) node.props.set(key, [...(node.props.get(key) ?? []), ...values]);
        }
    };

    /** Parses "(" sequence { "(" ... ")" } ")" and returns its first node; `attach` receives the last node of the sequence. */
    const parseTree = (depth: number): SgfNode | null => {
        // text[i] === '('
        i++;
        let first: SgfNode | null = null;
        let tail: SgfNode | null = null;
        for (;;) {
            while (i < n && /\s/.test(text[i])) i++;
            if (i >= n) break;
            const ch = text[i];
            if (ch === ';') {
                i++;
                if (budget-- <= 0) { i = n; break; }
                const node: SgfNode = { props: new Map(), children: [] };
                parseProps(node);
                if (tail) tail.children.push(node); else first = node;
                tail = node;
            } else if (ch === '(') {
                if (depth > 200) { i = n; break; }
                const sub = parseTree(depth + 1);
                if (sub && tail) tail.children.push(sub);
                else if (sub && !first) { first = sub; }
            } else if (ch === ')') {
                i++;
                break;
            } else i++;
        }
        return first;
    };

    while (i < n && roots.length < MAX_GAMES) {
        const open = text.indexOf('(', i);
        if (open < 0) break;
        i = open;
        const root = parseTree(0);
        if (root) roots.push(root);
    }
    return roots;
}

const aCode = 'a'.charCodeAt(0);
const ACode = 'A'.charCodeAt(0);
function sgfCoord(s: string): [number, number] | null {
    if (s.length < 2) return null;
    const f = (c: string) => (c >= 'a' ? c.charCodeAt(0) - aCode : c.charCodeAt(0) - ACode + 26);
    return [f(s[0]), f(s[1])];
}

/** "aa" or "aa:cc" (a rectangle) as points. */
function sgfPoints(values: string[] | undefined, cols: number, rows: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const v of values ?? []) {
        const [a, b] = v.split(':');
        const p = sgfCoord(a);
        if (!p) continue;
        const q = b ? sgfCoord(b) : p;
        if (!q) continue;
        for (let x = Math.min(p[0], q[0]); x <= Math.max(p[0], q[0]) && x < cols; x++) {
            for (let y = Math.min(p[1], q[1]); y <= Math.max(p[1], q[1]) && y < rows; y++) out.push([x, y]);
        }
    }
    return out;
}

const SGF_INFO: Array<[string, string]> = [
    ['PB', 'playerBlack'], ['BR', 'blackRank'], ['BT', 'blackTeam'], ['PW', 'playerWhite'], ['WR', 'whiteRank'], ['WT', 'whiteTeam'],
    ['RE', 'result'], ['KM', 'komi'], ['HA', 'handicap'], ['DT', 'date'], ['EV', 'event'], ['RO', 'round'], ['PC', 'place'],
    ['GN', 'gameName'], ['RU', 'rules'], ['TM', 'time'], ['OT', 'overtime'], ['SO', 'source'], ['AN', 'annotator'], ['GC', 'gameComment'],
];

/** Info labels are keys under preview.boardGame.info.*; the view translates them. */
export function sgfToRecord(root: SgfNode): GoRecord {
    const sz = root.props.get('SZ')?.[0] ?? '19';
    const [c, r] = sz.split(':');
    const cols = Math.min(52, Math.max(2, Number(c) || 19));
    const rows = Math.min(52, Math.max(2, Number(r ?? c) || cols));
    const info: InfoRows = [];
    for (const [k, label] of SGF_INFO) {
        const v = root.props.get(k)?.[0];
        if (v && v.trim()) info.push([label, v.trim()]);
    }
    const setup: GoRecord['setup'] = [];
    const moves: GoMove[] = [];
    let hasBranches = false;
    let comment: string | undefined;
    let parent: SgfNode | null = null;
    let node: SgfNode | undefined = root;
    while (node && moves.length < MAX_PLIES) {
        const p = node.props;
        for (const [key, c2] of [['AE', 0], ['AB', 1], ['AW', 2]] as const) {
            for (const [x, y] of sgfPoints(p.get(key), cols, rows)) setup.push({ x, y, c: c2 });
        }
        const bm = p.get('B');
        const mv = bm ?? p.get('W');
        const cm = p.get('C')?.[0];
        if (mv !== undefined) {
            const pt = mv[0] ? sgfCoord(mv[0]) : null;
            const pass = !pt || pt[0] >= cols || pt[1] >= rows;
            const move: GoMove = { color: bm ? 1 : 2, x: pass ? -1 : pt![0], y: pass ? -1 : pt![1] };
            if (cm) move.comment = cm;
            const lb = p.get('LB');
            if (lb) {
                move.labels = [];
                for (const l of lb) {
                    const m = /^([a-zA-Z]{2}):(.*)$/.exec(l);
                    const q = m && sgfCoord(m[1]);
                    if (m && q) move.labels.push([q[0], q[1], m[2]]);
                }
            }
            if (parent && parent.children.length > 1) {
                hasBranches = true;
                const alts: Array<[number, number]> = [];
                for (const alt of parent.children) {
                    if (alt === node) continue;
                    const am = alt.props.get('B') ?? alt.props.get('W');
                    const q = am?.[0] ? sgfCoord(am[0]) : null;
                    if (q && q[0] < cols && q[1] < rows) alts.push(q);
                }
                if (alts.length) move.branches = alts;
            }
            moves.push(move);
        } else if (cm) {
            if (!moves.length) comment = comment ? `${comment}\n${cm}` : cm;
            else moves[moves.length - 1].comment = [moves[moves.length - 1].comment, cm].filter(Boolean).join('\n');
        }
        parent = node;
        node = node.children[0];
    }
    if (!hasBranches) {
        // A fork can also sit after the last mainline move that was cut by MAX_PLIES: ignore.
        hasBranches = false;
    }
    return { cols, rows, info, setup, moves, comment, hasBranches };
}

// ───────────────────────── frames ─────────────────────────

export interface GoFrame {
    cols: number;
    rows: number;
    stones: Uint8Array;
    /** Move number that put each stone on the board (0 for setup stones). */
    numbers: Uint16Array;
    last: [number, number] | null;
    /** Stones taken so far: [by black, by white]. */
    captured: [number, number];
}

const NEIGHBOURS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** The group containing (x, y) and whether it has a liberty. */
function groupAt(stones: Uint8Array, cols: number, rows: number, x: number, y: number): { cells: number[]; alive: boolean } {
    const color = stones[y * cols + x];
    const cells: number[] = [];
    const seen = new Set<number>([y * cols + x]);
    const stack = [y * cols + x];
    let alive = false;
    while (stack.length) {
        const idx = stack.pop()!;
        cells.push(idx);
        const cx = idx % cols, cy = Math.floor(idx / cols);
        for (const [dx, dy] of NEIGHBOURS) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
            const ni = ny * cols + nx;
            const s = stones[ni];
            if (s === 0) alive = true;
            else if (s === color && !seen.has(ni)) { seen.add(ni); stack.push(ni); }
        }
    }
    return { cells, alive };
}

export function buildGoFrames(rec: GoRecord): GoFrame[] {
    const { cols, rows } = rec;
    const stones = new Uint8Array(cols * rows);
    const numbers = new Uint16Array(cols * rows);
    for (const s of rec.setup) { stones[s.y * cols + s.x] = s.c; numbers[s.y * cols + s.x] = 0; }
    const captured: [number, number] = [0, 0];
    const snap = (last: [number, number] | null): GoFrame => ({
        cols, rows, stones: stones.slice(), numbers: numbers.slice(), last, captured: [captured[0], captured[1]],
    });
    const frames = [snap(null)];
    rec.moves.forEach((m, k) => {
        if (m.x >= 0) {
            const at = m.y * cols + m.x;
            stones[at] = m.color;
            numbers[at] = k + 1;
            const foe = m.color === 1 ? 2 : 1;
            for (const [dx, dy] of NEIGHBOURS) {
                const nx = m.x + dx, ny = m.y + dy;
                if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || stones[ny * cols + nx] !== foe) continue;
                const g = groupAt(stones, cols, rows, nx, ny);
                if (!g.alive) {
                    for (const idx of g.cells) { stones[idx] = 0; numbers[idx] = 0; }
                    captured[m.color - 1] += g.cells.length;
                }
            }
            const own = groupAt(stones, cols, rows, m.x, m.y);
            if (!own.alive) {
                for (const idx of own.cells) { stones[idx] = 0; numbers[idx] = 0; }
                captured[foe - 1] += own.cells.length;
            }
        }
        frames.push(snap(m.x >= 0 ? [m.x, m.y] : null));
    });
    return frames;
}

export const goPointName = (x: number, y: number, rows: number): string => {
    const letters = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';
    return `${letters[x] ?? x}${rows - y}`;
};

export function goEntries(rec: GoRecord, passLabel: string): PlyEntry[] {
    return rec.moves.map((m, k) => ({
        label: `${k + 1}. ${m.color === 1 ? '●' : '○'}${m.x >= 0 ? goPointName(m.x, m.y, rec.rows) : passLabel}`,
        note: m.comment,
        extra: m.branches?.map((b) => goPointName(b[0], b[1], rec.rows)),
    }));
}

// ───────────────────────── NGF / GIB / UGF (main line only) ─────────────────────────

/** Coordinates in these formats are letters or numbers with an offset that differs between writers: pick the offset that fits the board. */
function fitOffset(points: Array<[number, number]>, size: number, offsets: number[]): number {
    let best = offsets[0];
    let bestBad = Infinity;
    for (const off of offsets) {
        const seen = new Set<number>();
        let bad = 0;
        for (const [x, y] of points) {
            const a = x - off, b = y - off;
            if (a < 0 || b < 0 || a >= size || b >= size || seen.has(b * 64 + a)) bad++;
            seen.add(b * 64 + a);
        }
        if (bad < bestBad) { best = off; bestBad = bad; }
    }
    return best;
}

export function parseNgf(text: string): GoRecord | null {
    const lines = splitLines(text).map((l) => l.trim());
    // Header: [0] title, [1] size, [2] white, [3] black, [4] place, [5] handicap, [6] ?, [7] komi, [8] date, [9] ?, [10] result text, [11] move count.
    const size = Number(lines[1]) || 19;
    const moves: Array<{ color: 1 | 2; x: number; y: number }> = [];
    for (const l of lines) {
        const m = /^PM[A-Z]{2}([BW])([A-Z])([A-Z])([A-Z])([A-Z])$/.exec(l) ?? /^PM[A-Z]{2}([BW])([A-Z])([A-Z])/.exec(l);
        if (m) moves.push({ color: m[1] === 'B' ? 1 : 2, x: m[2].charCodeAt(0) - ACode, y: m[3].charCodeAt(0) - ACode });
        if (moves.length >= MAX_PLIES) break;
    }
    if (!moves.length) return null;
    const off = fitOffset(moves.map((m) => [m.x, m.y]), size, [1, 0]);
    const info: InfoRows = [];
    const add = (k: string, v?: string) => { if (v && v.trim() && v.trim() !== '0') info.push([k, v.trim()]); };
    add('title', lines[0]);
    add('playerWhite', lines[2]);
    add('playerBlack', lines[3]);
    add('place', lines[4]);
    add('handicap', lines[6]);
    add('date', lines[8]);
    add('result', lines[10]);
    return {
        cols: size, rows: size, info, setup: [], hasBranches: false,
        moves: moves.map((m) => ({ color: m.color, x: m.x - off, y: m.y - off })),
    };
}

export function parseGib(text: string): GoRecord | null {
    const lines = splitLines(text);
    const info: InfoRows = [];
    const black = /GAMEBLACKNAME=([^\\\]\r\n]*)/.exec(text)?.[1];
    const white = /GAMEWHITENAME=([^\\\]\r\n]*)/.exec(text)?.[1];
    const result = /GAMERESULT:([^,\\\]\r\n]*)/.exec(text)?.[1];
    const tag = /GAMETAG=([^\\\]\r\n]*)/.exec(text)?.[1];
    if (black) info.push(['playerBlack', black.trim()]);
    if (white) info.push(['playerWhite', white.trim()]);
    const date = /C(\d{4}[:/.-]\d{2}[:/.-]\d{2})/.exec(tag ?? '')?.[1];
    if (date) info.push(['date', date]);
    if (result) info.push(['result', result.trim()]);
    const moves: GoMove[] = [];
    const setup: GoRecord['setup'] = [];
    for (const l of lines) {
        const m = /^STO\s+\d+\s+(\d+)\s+([12])\s+(\d+)\s+(\d+)/.exec(l.trim());
        if (!m) continue;
        const color = m[2] === '1' ? 1 : 2;
        const x = Number(m[3]), y = Number(m[4]);
        if (x > 18 || y > 18) continue;
        if (m[1] === '0') setup.push({ x, y, c: color });
        else moves.push({ color, x, y });
        if (moves.length >= MAX_PLIES) break;
    }
    if (!moves.length && !setup.length) return null;
    return { cols: 19, rows: 19, info, setup, moves, hasBranches: false };
}

export function parseUgf(text: string): GoRecord | null {
    const lines = splitLines(text).map((l) => l.trim());
    const info: InfoRows = [];
    let size = 19;
    let section = '';
    const raw: Array<{ color: 1 | 2; x: number; y: number }> = [];
    for (const l of lines) {
        const sec = /^\[(\w+)\]$/.exec(l);
        if (sec) { section = sec[1].toLowerCase(); continue; }
        if (section === 'header') {
            const [k, ...rest] = l.split('=');
            const v = rest.join('=');
            if (/^size$/i.test(k)) size = Number(v.split(',')[0]) || 19;
            else if (/^playerb$/i.test(k)) info.push(['playerBlack', v.split(',')[0]]);
            else if (/^playerw$/i.test(k)) info.push(['playerWhite', v.split(',')[0]]);
            else if (/^(date|dt)$/i.test(k)) info.push(['date', v]);
            else if (/^(rst|result)$/i.test(k)) info.push(['result', v]);
            else if (/^(ttl|title)$/i.test(k)) info.push(['title', v]);
            else if (/^komi$/i.test(k)) info.push(['komi', v]);
        } else if (section === 'data') {
            const m = /^([A-Za-z]{2}),([BW]),/.exec(l) ?? /^([A-Za-z]{2}),([BW])/.exec(l);
            if (m) {
                raw.push({ color: m[2] === 'B' ? 1 : 2, x: m[1][0].toLowerCase().charCodeAt(0) - aCode, y: m[1][1].toLowerCase().charCodeAt(0) - aCode });
                if (raw.length >= MAX_PLIES) break;
            }
        }
    }
    if (!raw.length) return null;
    const off = fitOffset(raw.map((m) => [m.x, m.y]), size, [1, 0]);
    return {
        cols: size, rows: size, info, setup: [], hasBranches: false,
        moves: raw.map((m) => ({ color: m.color, x: m.x - off, y: m.y - off })),
    };
}

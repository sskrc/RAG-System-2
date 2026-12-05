// Delay and parasitics: SPEF (.spef: the nets' capacitance and resistance) and
// SDF (.sdf: cell and interconnect delays, timing checks).

import { CircuitError, makeTable, type CircuitDoc } from './model';
import { fmt, headText, lines } from './text';

/** `.sdf` that is a Standard Delay Format file (the extension is also the structure-data file of chemistry). */
export const looksLikeSdf = (head: Uint8Array): boolean => /^\s*\(\s*DELAYFILE\b/i.test(headText(head, 1024));

/* ───────────────────────── SPEF ───────────────────────── */

export function parseSpef(text: string): CircuitDoc {
    const all = lines(text);
    if (!all.some(l => l.startsWith('*SPEF'))) throw new CircuitError('FORMAT', 'no *SPEF header');
    const header = new Map<string, string>();
    const names = new Map<string, string>();
    const nets: string[][] = [];
    let section = '';
    let net: { name: string; cap: number; conns: number; caps: number; res: number; resSum: number } | null = null;
    const resolve = (token: string) => token.replace(/^\*\d+/, m => names.get(m) ?? m);
    let totalCap = 0;
    for (const raw of all) {
        const line = raw.trim();
        if (!line || line.startsWith('//')) continue;
        if (line.startsWith('*D_NET')) {
            const w = line.split(/\s+/);
            net = { name: resolve(w[1]), cap: Number(w[2]), conns: 0, caps: 0, res: 0, resSum: 0 };
            section = '';
            continue;
        }
        if (line.startsWith('*END')) {
            if (net) { nets.push([net.name, fmt(net.cap, 6), String(net.conns), String(net.caps), String(net.res), fmt(net.resSum, 6)]); totalCap += Number.isFinite(net.cap) ? net.cap : 0; }
            net = null; section = '';
            continue;
        }
        if (line === '*NAME_MAP' || line === '*PORTS' || line === '*CONN' || line === '*CAP' || line === '*RES' || line === '*INDUCT' || line === '*POWER_NETS' || line === '*GROUND_NETS') { section = line; continue; }
        if (line.startsWith('*R_NET') || line.startsWith('*D_PNET') || line.startsWith('*R_PNET')) { section = ''; continue; }
        if (!net) {
            if (section === '*NAME_MAP') { const w = line.split(/\s+/); if (w[0].startsWith('*')) names.set(w[0], w[1]); continue; }
            if (line.startsWith('*') && !/^\*\d/.test(line)) { const m = /^\*(\S+)\s+(.*)$/.exec(line); if (m && !header.has(m[1])) header.set(m[1], m[2].replace(/"/g, '')); }
            continue;
        }
        if (section === '*CONN') { if (line.startsWith('*P') || line.startsWith('*I')) net.conns += 1; }
        else if (section === '*CAP') { net.caps += 1; }
        else if (section === '*RES') { const w = line.split(/\s+/); net.res += 1; net.resSum += Number(w[w.length - 1]) || 0; }
    }
    if (nets.length === 0) throw new CircuitError('EMPTY', 'no nets');
    const unit = (k: string) => header.get(k) ?? '';
    return {
        format: 'SPEF',
        info: [
            ['design', unit('DESIGN')], ['program', unit('PROGRAM')], ['version', unit('VERSION')], ['date', unit('DATE')], ['vendor', unit('VENDOR')],
            ['timeUnit', unit('T_UNIT')], ['capUnit', unit('C_UNIT')], ['resUnit', unit('R_UNIT')], ['nets', String(nets.length)],
            ['totalCap', `${fmt(totalCap, 7)} ${unit('C_UNIT').split(/\s+/).slice(1).join(' ')}`],
        ],
        views: [],
        tables: [makeTable('parasiticNets', ['net', 'totalCap', 'connections', 'capacitors', 'resistors', 'sumResistance'], nets, [1, 2, 3, 4, 5])],
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: [],
    };
}

/* ───────────────────────── SDF ───────────────────────── */

type Node = string | Node[];

function sexp(text: string): Node[] {
    const out: Node[] = [];
    const stack: Node[][] = [out];
    const re = /"([^"]*)"|\(|\)|[^\s()"]+/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        const t = m[0];
        if (t === '(') { const n: Node[] = []; stack[stack.length - 1].push(n); if (stack.length < 64) stack.push(n); else stack.push([]); }
        else if (t === ')') { if (stack.length > 1) stack.pop(); }
        else stack[stack.length - 1].push(m[1] !== undefined ? m[1] : t);
    }
    return out;
}

const head = (n: Node): string => (Array.isArray(n) && typeof n[0] === 'string' ? n[0].toUpperCase() : '');
const flat = (n: Node): string => (Array.isArray(n) ? n.map(flat).join(' ') : n);
const value = (n: Node): string => (Array.isArray(n) ? n.map(flat).join(' ') : n);

export function parseSdf(text: string): CircuitDoc {
    const root = sexp(text)[0];
    if (!Array.isArray(root) || head(root) !== 'DELAYFILE') throw new CircuitError('FORMAT', 'no DELAYFILE');
    const info: [string, string][] = [];
    const rows: string[][] = [];
    let cellCount = 0;
    for (const item of root.slice(1)) {
        const h = head(item);
        if (!Array.isArray(item)) continue;
        if (h === 'CELL') {
            cellCount += 1;
            let type = '', inst = '';
            for (const part of item.slice(1)) {
                const ph = head(part);
                if (ph === 'CELLTYPE') type = value((part as Node[]).slice(1));
                else if (ph === 'INSTANCE') inst = value((part as Node[]).slice(1)) || '*';
            }
            for (const part of item.slice(1)) {
                const ph = head(part);
                if (ph !== 'DELAY' && ph !== 'TIMINGCHECK') continue;
                const walk = (arr: Node[]) => {
                    for (const e of arr) {
                        const eh = head(e);
                        if (!Array.isArray(e)) continue;
                        if (eh === 'ABSOLUTE' || eh === 'INCREMENT') walk(e.slice(1));
                        else if (eh === 'IOPATH') rows.push([inst, type, 'IOPATH', flat(e[1]), flat(e[2]), ...pair(e.slice(3))]);
                        else if (eh === 'INTERCONNECT') rows.push([inst, type, 'INTERCONNECT', flat(e[1]), flat(e[2]), ...pair(e.slice(3))]);
                        else if (eh === 'PORT') rows.push([inst, type, 'PORT', '', flat(e[1]), ...pair(e.slice(2))]);
                        else if (eh === 'DEVICE') rows.push([inst, type, 'DEVICE', '', '', ...pair(e.slice(1))]);
                        else if (ph === 'TIMINGCHECK') rows.push([inst, type, eh, flat(e[1]), flat(e[2] ?? ''), flat(e[3] ?? ''), '']);
                    }
                };
                walk((part as Node[]).slice(1));
            }
        } else if (h !== '') info.push([h.toLowerCase(), value(item.slice(1))]);
    }
    if (cellCount === 0) throw new CircuitError('EMPTY', 'no cells');
    return {
        format: 'SDF',
        info: [...info.slice(0, 14), ['cells', String(cellCount)], ['entries', String(rows.length)]],
        views: [],
        tables: [makeTable('delays', ['instance', 'cellType', 'kind', 'from', 'to', 'rise', 'fall'], rows)],
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: [],
    };
}

/** The rise and fall of an IOPATH: its first two value groups. */
function pair(nodes: Node[]): string[] {
    const groups = nodes.filter(Array.isArray).map(g => flat(g));
    return [groups[0] ?? '', groups[1] ?? groups[0] ?? ''];
}

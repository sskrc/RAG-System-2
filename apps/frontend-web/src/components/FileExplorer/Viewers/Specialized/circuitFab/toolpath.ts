// NC tool paths: APT / CL data (.apt) and milling G-code (.cnc, .tap). Both
// become a list of moves, drawn from above (XY) with the cuts coloured by
// depth and the rapid travel dashed. The G-code viewer of the 3D printers
// (GCodeViewer) reads extrusion, so a milling file shows nothing there.

import { CircuitError, arcPoints, makeTable, makeView, type CircuitDoc, type InfoRow, type SceneLayer } from './model';
import { TOOLPATH } from './palette';
import { fmt, headText, lines } from './text';

interface Move { x: number; y: number; z: number; rapid: boolean; arc?: number[] }

const MAX_MOVES = 1_500_000;

/** `.tap`/`.cnc`/`.nc` that is G-code for a mill or lathe, not a TAP test report. */
export function looksLikeNcGcode(head: Uint8Array): boolean {
    const text = headText(head, 8192);
    if (/^\s*(TAP version|\d+\.\.\d+|(not )?ok\b)/m.test(text)) return false;
    const body = lines(text).map(l => l.replace(/\(.*?\)|;.*$/g, '').trim()).filter(l => l && l !== '%');
    if (body.length < 2) return false;
    const code = body.filter(l => /^(N\d+\s*)?([GMTFSXYZIJKR][-+]?\d|O\d)/i.test(l)).length;
    const motion = body.some(l => /\bG0?[0123]\b/i.test(l) || /\bM0?[3458]\b/.test(l) || /\bM30\b/.test(l));
    return motion && code / body.length >= 0.6;
}

function build(format: string, moves: Move[], unit: string, tools: string[][], text: string, notes: string[], extra: InfoRow[]): CircuitDoc {
    if (moves.length === 0) throw new CircuitError('EMPTY', 'no moves');
    let zMin = Infinity, zMax = -Infinity, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    let cutLen = 0, rapidLen = 0, cuts = 0, rapids = 0;
    let px = moves[0].x, py = moves[0].y, pz = moves[0].z;
    for (const m of moves) {
        if (m.x < xMin) xMin = m.x; if (m.x > xMax) xMax = m.x;
        if (m.y < yMin) yMin = m.y; if (m.y > yMax) yMax = m.y;
        let len = Math.hypot(m.x - px, m.y - py, m.z - pz);
        if (m.arc) {
            // An arc is as long as the polyline through its points (plus the climb).
            let flat = 0, ax = px, ay = py;
            for (let i = 0; i + 1 < m.arc.length; i += 2) { flat += Math.hypot(m.arc[i] - ax, m.arc[i + 1] - ay); ax = m.arc[i]; ay = m.arc[i + 1]; }
            len = Math.hypot(flat, m.z - pz);
        }
        if (m.rapid) { rapidLen += len; rapids += 1; } else {
            cutLen += len; cuts += 1;
            if (m.z < zMin) zMin = m.z; if (m.z > zMax) zMax = m.z;
        }
        px = m.x; py = m.y; pz = m.z;
    }
    if (!Number.isFinite(zMin)) { zMin = 0; zMax = 0; }
    const bins = zMax - zMin > 1e-9 ? TOOLPATH.cuts.length : 1;
    const binOf = (z: number) => (bins === 1 ? 0 : Math.min(bins - 1, Math.floor(((zMax - z) / (zMax - zMin)) * bins)));
    const cutLayers: SceneLayer[] = Array.from({ length: bins }, (_, i) => {
        const hi = zMax - ((zMax - zMin) * i) / bins, lo = zMax - ((zMax - zMin) * (i + 1)) / bins;
        return { id: `cut${i}`, label: bins === 1 ? 'cut' : `Z ${fmt(hi, 4)} … ${fmt(lo, 4)}`, color: TOOLPATH.cuts[i], items: [] };
    });
    const rapid: SceneLayer = { id: 'rapid', label: 'rapid', color: TOOLPATH.rapid, dashed: true, items: [] };
    let cur: number[] | null = null, curLayer = -2;
    const flush = () => {
        if (cur && cur.length >= 4 && curLayer >= -1) (curLayer === -1 ? rapid : cutLayers[curLayer]).items.push({ t: 'l', p: cur });
        cur = null; curLayer = -2;
    };
    px = moves[0].x; py = moves[0].y;
    for (const m of moves) {
        const layer = m.rapid ? -1 : binOf(m.z);
        const flat = m.x === px && m.y === py && !m.arc;
        if (!flat) {
            if (layer !== curLayer) { flush(); cur = [px, py]; curLayer = layer; }
            if (m.arc) cur!.push(...m.arc); else cur!.push(m.x, m.y);
        }
        px = m.x; py = m.y;
    }
    flush();
    const view = makeView('path', format, true, unit, [rapid, ...cutLayers]);
    return {
        format,
        info: [
            ['moves', String(moves.length)],
            ['cuts', `${cuts} · ${fmt(cutLen, 6)} ${unit}`],
            ['rapids', `${rapids} · ${fmt(rapidLen, 6)} ${unit}`],
            ['extentX', `${fmt(xMin, 6)} … ${fmt(xMax, 6)} ${unit}`],
            ['extentY', `${fmt(yMin, 6)} … ${fmt(yMax, 6)} ${unit}`],
            ['depthZ', `${fmt(zMin, 6)} … ${fmt(zMax, 6)} ${unit}`],
            ...extra,
        ],
        views: [view],
        tables: tools.length > 0 ? [makeTable('tools', ['tool', 'description'], tools)] : [],
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes,
    };
}

/* ───────────────────────── APT / CL data ───────────────────────── */

export function parseApt(text: string): CircuitDoc {
    const moves: Move[] = [];
    const tools: string[][] = [];
    const extra: InfoRow[] = [];
    let unit = 'mm';
    let x = 0, y = 0, z = 0, rapid = false, capped = false;
    // A record ends at a line that does not finish with `$`.
    const records: string[] = [];
    let pending = '';
    for (const line of lines(text)) {
        const t = line.trim();
        if (!t) continue;
        if (t.endsWith('$')) { pending += t.slice(0, -1); continue; }
        records.push(pending + t);
        pending = '';
    }
    if (pending) records.push(pending);
    let recognised = 0;
    for (const rec of records) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\/\s*(.*))?$/.exec(rec);
        if (!m) continue;
        const word = m[1].toUpperCase();
        const args = (m[2] ?? '').split(/\s*,\s*/).filter(Boolean);
        if (word === 'GOTO' || word === 'GODLTA') {
            const nums = args.map(Number);
            if (nums.length >= 3 && nums.slice(0, 3).every(Number.isFinite)) {
                recognised += 1;
                if (word === 'GOTO') { x = nums[0]; y = nums[1]; z = nums[2]; } else { x += nums[0]; y += nums[1]; z += nums[2]; }
                if (moves.length < MAX_MOVES) moves.push({ x, y, z, rapid });
                else capped = true;
                rapid = false;
            }
        } else if (word === 'RAPID') rapid = true;
        else if (word === 'UNIT' || word === 'UNITS') unit = /INCH/i.test(m[2] ?? '') ? 'in' : 'mm';
        else if (word === 'PARTNO') extra.push(['part', m[2] ?? '']);
        else if (word === 'LOADTL' || word === 'LOAD' || word === 'SELECT') tools.push([args.filter(a => !/^TOOL$/i.test(a)).join(' '), word]);
        else if (word === 'CUTTER') tools.push(['', `CUTTER ${args.join(', ')}`]);
        else if (word === 'INSERT' && tools.length < 40) tools.push(['', `INSERT ${args.join(', ')}`]);
    }
    if (recognised === 0) throw new CircuitError('FORMAT', 'no GOTO');
    return build('APT', moves, unit, tools, text, capped ? ['MAX'] : [], extra);
}

/* ───────────────────────── G-code (milling) ───────────────────────── */

export function parseMillingGcode(text: string): CircuitDoc {
    const moves: Move[] = [];
    const tools = new Map<string, string>();
    let x = 0, y = 0, z = 0, mode = 0, absolute = true, scale = 1, capped = false, canned = false, started = false;
    for (const raw of lines(text)) {
        const line = raw.replace(/\(.*?\)|;.*$/g, '').trim().toUpperCase();
        if (!line || line === '%' || line.startsWith('O')) continue;
        const words = [...line.matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)].map(w => [w[1], Number(w[2])] as const);
        const v: Record<string, number> = {};
        for (const [l, n] of words) {
            if (l === 'G') {
                if (n === 90) absolute = true;
                else if (n === 91) absolute = false;
                else if (n === 20) scale = 25.4;
                else if (n === 21) scale = 1;
                else if (n === 0 || n === 1 || n === 2 || n === 3) mode = n;
                else if (n >= 73 && n <= 89) canned = true;
            } else if (l === 'T') tools.set(String(n), `T${n}`);
            else if (!(l in v)) v[l] = n;
        }
        if (!('X' in v || 'Y' in v || 'Z' in v)) continue;
        const nx = 'X' in v ? (absolute ? v.X : x + v.X) : x;
        const ny = 'Y' in v ? (absolute ? v.Y : y + v.Y) : y;
        const nz = 'Z' in v ? (absolute ? v.Z : z + v.Z) : z;
        if (!started) { started = true; x = nx; y = ny; z = nz; moves.push({ x: x * scale, y: y * scale, z: z * scale, rapid: true }); continue; }
        let arc: number[] | undefined;
        if ((mode === 2 || mode === 3) && ('I' in v || 'J' in v || 'R' in v)) {
            let cx: number, cy: number;
            if ('R' in v) {
                const r = Math.abs(v.R), dx = nx - x, dy = ny - y, d = Math.hypot(dx, dy);
                const h = d > 0 && r >= d / 2 ? Math.sqrt(r * r - (d * d) / 4) : 0;
                const sign = (mode === 3) === (v.R > 0) ? 1 : -1;
                cx = x + dx / 2 - (sign * h * dy) / (d || 1); cy = y + dy / 2 + (sign * h * dx) / (d || 1);
            } else { cx = x + (v.I ?? 0); cy = y + (v.J ?? 0); }
            const r = Math.hypot(x - cx, y - cy);
            const a0 = Math.atan2(y - cy, x - cx);
            let sweep = Math.atan2(ny - cy, nx - cx) - a0;
            if (mode === 3 && sweep <= 1e-9) sweep += Math.PI * 2;
            if (mode === 2 && sweep >= -1e-9) sweep -= Math.PI * 2;
            if (r > 0) arc = arcPoints(cx, cy, r, a0, sweep).slice(2);
        }
        x = nx; y = ny; z = nz;
        if (moves.length < MAX_MOVES) moves.push({ x: x * scale, y: y * scale, z: z * scale, rapid: mode === 0, arc: arc?.map(c => c * scale) });
        else capped = true;
    }
    if (moves.length === 0) throw new CircuitError('EMPTY', 'no moves');
    const notes: string[] = [];
    if (capped) notes.push('MAX');
    if (canned) notes.push('CANNED');
    return build('G-code (NC)', moves, 'mm', [...tools.values()].map(t => [t, 'T']), text, notes, []);
}

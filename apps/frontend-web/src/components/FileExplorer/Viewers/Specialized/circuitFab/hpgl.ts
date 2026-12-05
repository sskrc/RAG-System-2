// HP-GL / HP-GL/2 plotter files (.hpgl .plt .hpg): the pen commands (IN SP PU
// PD PA PR CI AA AR EA ER LB) drawn as polylines, one layer per pen. The
// binary polyline encoding (PE) and the scaling (SC) are not interpreted.

import { CircuitError, arcPoints, boundsOf, makeTable, makeView, type CircuitDoc, type Item, type SceneLayer } from './model';
import { penColor } from './palette';
import { fmt } from './text';

const MAX_POINTS = 2_000_000;
/** Plotter units per millimetre (0.025 mm). */
const PLU_PER_MM = 40;

interface PenStats { polylines: number; points: number; length: number }

export const looksLikeHpgl = (text: string): boolean => /(^|[;\s])(IN|SP\d|PU|PD|PA)[-\d.;,\s]/.test(text.slice(0, 4096));

export function parseHpgl(bytes: Uint8Array): CircuitDoc {
    // PCL wrappers (`ESC % 0 B`, `ESC E`) around the HP-GL stream.
    const raw = new TextDecoder('latin1').decode(bytes)
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b%-?\d*[A-Z]/g, ';').replace(/\x1b[&*(E)][^A-Z\x1b]*[A-Za-z]?/g, ';');
    if (!looksLikeHpgl(raw)) throw new CircuitError('FORMAT', 'no HP-GL commands');

    const layers = new Map<number, SceneLayer>();
    const stats = new Map<number, PenStats>();
    const commands = new Map<string, number>();
    const labels: { x: number; y: number; text: string; pen: number }[] = [];
    let x = 0, y = 0, pen = 1, down = false, absolute = true, points = 0, scaled = false, binary = false;
    let current: number[] | null = null;

    const layerOf = (n: number) => {
        let l = layers.get(n);
        if (!l) {
            l = { id: `pen${n}`, label: `${n}`, color: penColor(n), items: [] };
            layers.set(n, l);
            stats.set(n, { polylines: 0, points: 0, length: 0 });
        }
        return l;
    };
    const flush = () => {
        if (current && current.length >= 4) {
            layerOf(pen).items.push({ t: 'l', p: current });
            const s = stats.get(pen)!;
            s.polylines += 1;
            s.points += current.length / 2;
            for (let i = 2; i < current.length; i += 2) s.length += Math.hypot(current[i] - current[i - 2], current[i + 1] - current[i - 1]);
        }
        current = null;
    };
    const lineTo = (nx: number, ny: number) => {
        if (points >= MAX_POINTS) return;
        if (!current) { current = [x, y]; points += 1; }
        current.push(nx, ny);
        points += 1;
    };
    const moveTo = (nx: number, ny: number) => {
        if (down) lineTo(nx, ny);
        else flush();
        x = nx; y = ny;
    };
    const emit = (p: number[]) => { flush(); layerOf(pen).items.push({ t: 'l', p }); };

    const n = raw.length;
    let i = 0;
    while (i < n) {
        const ch = raw[i];
        if (ch === ';' || ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t' || ch === '\x00') { i++; continue; }
        if (!/[A-Za-z]/.test(ch) || i + 1 >= n || !/[A-Za-z]/.test(raw[i + 1])) { i++; continue; }
        const op = (ch + raw[i + 1]).toUpperCase();
        i += 2;
        commands.set(op, (commands.get(op) ?? 0) + 1);
        if (op === 'LB') {
            const stop = raw.indexOf('\x03', i);
            const semi = raw.indexOf(';', i);
            const end = stop >= 0 ? stop : semi >= 0 ? semi : n;
            const text = raw.slice(i, end).replace(/[\r\n]+$/, '');
            if (text) labels.push({ x, y, text, pen });
            i = end + 1;
            continue;
        }
        if (op === 'PE') {
            binary = true;
            const end = raw.indexOf(';', i);
            i = end < 0 ? n : end + 1;
            continue;
        }
        let j = i;
        while (j < n && raw[j] !== ';' && !/[A-Za-z]/.test(raw[j])) j++;
        const args = raw.slice(i, j).split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite);
        i = j;
        switch (op) {
            case 'IN': case 'DF': flush(); down = false; absolute = true; if (op === 'IN') pen = 1; break;
            case 'SC': scaled = true; break;
            case 'SP': flush(); pen = Math.max(0, Math.round(args[0] ?? 0)) || 1; layerOf(pen); break;
            case 'PU': flush(); down = false; for (let k = 0; k + 1 < args.length; k += 2) moveTo(absolute ? args[k] : x + args[k], absolute ? args[k + 1] : y + args[k + 1]); break;
            case 'PD':
                if (!down) { flush(); down = true; }
                for (let k = 0; k + 1 < args.length; k += 2) moveTo(absolute ? args[k] : x + args[k], absolute ? args[k + 1] : y + args[k + 1]);
                break;
            case 'PA': case 'PR':
                absolute = op === 'PA';
                for (let k = 0; k + 1 < args.length; k += 2) moveTo(absolute ? args[k] : x + args[k], absolute ? args[k + 1] : y + args[k + 1]);
                break;
            case 'CI': if (args[0] > 0 && points < MAX_POINTS) { emit(arcPoints(x, y, args[0], 0, Math.PI * 2)); points += 49; } break;
            case 'AA': case 'AR': {
                if (args.length < 3) break;
                const cx = op === 'AA' ? args[0] : x + args[0], cy = op === 'AA' ? args[1] : y + args[1];
                const r = Math.hypot(x - cx, y - cy);
                if (r <= 0) break;
                const a0 = Math.atan2(y - cy, x - cx), sweep = (args[2] * Math.PI) / 180;
                const p = arcPoints(cx, cy, r, a0, sweep);
                if (down) { flush(); layerOf(pen).items.push({ t: 'l', p }); } else emit(p);
                x = p[p.length - 2]; y = p[p.length - 1];
                points += p.length / 2;
                break;
            }
            case 'EA': case 'ER': {
                if (args.length < 2) break;
                const x2 = op === 'EA' ? args[0] : x + args[0], y2 = op === 'EA' ? args[1] : y + args[1];
                emit([x, y, x2, y, x2, y2, x, y2, x, y]);
                points += 5;
                break;
            }
            default: break;
        }
    }
    flush();

    const textSize = (() => {
        const b = boundsOf([...layers.values()]);
        if (!b) return 150;
        const diag = Math.hypot(b[2] - b[0], b[3] - b[1]);
        return Math.max(1e-6, Math.min(150, diag / 60));
    })();
    for (const lb of labels) layerOf(lb.pen).items.push({ t: 's', x: lb.x, y: lb.y, text: lb.text, size: textSize } as Item);

    const ordered = [...layers.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
    const view = makeView('plot', 'HP-GL', true, 'plu', ordered);
    if (!view.bounds && labels.length === 0) throw new CircuitError('EMPTY', 'nothing is drawn');

    const b = view.bounds;
    const pensRows = [...layers.keys()].sort((a, c) => a - c).map(p => {
        const s = stats.get(p)!;
        return [String(p), String(s.polylines), String(s.points), fmt(s.length / PLU_PER_MM, 5)];
    });
    const notes: string[] = [];
    if (scaled) notes.push('SC');
    if (binary) notes.push('PE');
    if (points >= MAX_POINTS) notes.push('MAX');
    return {
        format: 'HP-GL',
        info: [
            ['pens', String(layers.size)],
            ['polylines', String([...stats.values()].reduce((a, s) => a + s.polylines, 0))],
            ['points', String(points)],
            ...(b ? [['extentMm', `${fmt((b[2] - b[0]) / PLU_PER_MM, 5)} × ${fmt((b[3] - b[1]) / PLU_PER_MM, 5)}`] as [string, string]] : []),
            ['labels', String(labels.length)],
        ],
        views: [view],
        tables: [
            makeTable('pens', ['pen', 'polylines', 'points', 'lengthMm'], pensRows, [0, 1, 2, 3]),
            makeTable('commands', ['command', 'count'], [...commands.entries()].sort((a, c) => c[1] - a[1]).map(([k, v]) => [k, String(v)]), [1]),
        ],
        text: raw.length > 400_000 ? raw.slice(0, 400_000) : raw,
        notes,
    };
}

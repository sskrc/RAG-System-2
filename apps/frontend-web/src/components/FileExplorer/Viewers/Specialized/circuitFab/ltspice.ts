// LTspice: the schematic (.asc), the symbol (.asy) and the waveform file
// (.raw). The symbol shapes of a schematic live in the .asy files next to it,
// which are not here: each part is drawn as a box named by its symbol.

import { CircuitError, arcPoints, makeTable, makeView, type CircuitDoc, type InfoRow, type Item, type SceneLayer } from './model';
import { DRAWING } from './palette';
import { decodeText, fmt, headText, lines } from './text';
import type { SeriesDoc } from '../signalPlot/types';

/** `.asc` that is an LTspice schematic: `Version 4` then a `SHEET` line. */
export function looksLikeLtspiceAsc(head: Uint8Array): boolean {
    const text = headText(head, 2048);
    return /^\s*Version\s+4(\.\d+)?\s*[\r\n]+\s*SHEET\s+\d+/.test(text);
}

/** `.raw` that is a SPICE waveform file: a `Title:` header, ASCII or UTF-16. */
export function looksLikeLtspiceRaw(head: Uint8Array): boolean {
    const text = headText(head, 512);
    return /^\s*Title:/.test(text) && /\n\s*(Date|Plotname|Flags|No\. Variables):/.test(text);
}

const TEXT_SIZES = [0.625, 1, 1.5, 2, 2.5, 3.5, 5, 7];
const textSize = (index: number) => 11 * (TEXT_SIZES[index] ?? 1.5);

/** A rotation / mirror code (`R90`, `M0`) as a point transform (y grows downward). */
function transformOf(code: string): (x: number, y: number) => [number, number] {
    const m = /^([RM])(\d+)$/.exec(code) ?? ['', 'R', '0'];
    const mirror = m[1] === 'M';
    const a = Number(m[2]) % 360;
    return (x, y) => {
        const px = mirror ? -x : x;
        switch (a) {
            case 90: return [-y, px];
            case 180: return [-px, -y];
            case 270: return [y, -px];
            default: return [px, y];
        }
    };
}

const textItems = (x: number, y: number, just: string, size: number, text: string): Item[] => {
    const rows = text.split('\\n');
    return rows.map((row, i) => {
        const width = row.length * size * 0.55;
        const dx = /^(Center|VCenter)$/i.test(just) ? -width / 2 : /^(Right|VRight)$/i.test(just) ? -width : 0;
        return { t: 's', x: x + dx, y: y + i * size * 1.3, text: row, size } as Item;
    });
};

/* ───────────────────────── .asc ───────────────────────── */

export function parseAsc(text: string): CircuitDoc {
    const wires: SceneLayer = { id: 'wires', label: 'wire', color: DRAWING.wire, items: [] };
    const parts: SceneLayer = { id: 'parts', label: 'part', color: DRAWING.body, items: [] };
    const labels: SceneLayer = { id: 'labels', label: 'label', color: DRAWING.text, items: [] };
    const flags: SceneLayer = { id: 'flags', label: 'flag', color: DRAWING.flag, items: [] };
    const graphics: SceneLayer = { id: 'graphics', label: 'graphics', color: DRAWING.outline, items: [] };
    const comps: string[][] = [];
    const directives: string[][] = [];
    const flagNames = new Map<string, number>();
    let sheet = '';
    let cur: { type: string; x: number; y: number; rot: string; name: string; value: string; attrs: string[] } | null = null;
    const closeSymbol = () => {
        if (!cur) return;
        const f = transformOf(cur.rot);
        const corners = ([[0, 0], [32, 0], [32, 80], [0, 80]] as const).map(([cx, cy]) => f(cx, cy));
        const p: number[] = [];
        for (const [cx, cy] of corners) p.push(cur.x + cx, cur.y + cy);
        parts.items.push({ t: 'l', p, closed: true });
        const [mx, my] = f(16, 40);
        parts.items.push({ t: 's', x: cur.x + mx - cur.type.length * 3, y: cur.y + my, text: cur.type, size: 11 });
        if (cur.name) parts.items.push({ t: 's', x: cur.x + mx - cur.name.length * 3, y: cur.y + my - 14, text: cur.name, size: 12 });
        if (cur.value) parts.items.push({ t: 's', x: cur.x + mx - cur.value.length * 3, y: cur.y + my + 14, text: cur.value, size: 11 });
        comps.push([cur.name, cur.type, cur.value, cur.attrs.join(' ')]);
        cur = null;
    };
    let version = '', recognised = 0;
    for (const line of lines(text)) {
        const w = line.split(/\s+/);
        const key = w[0];
        if (key === 'SYMBOL') { closeSymbol(); cur = { type: w[1] ?? '', x: Number(w[2]), y: Number(w[3]), rot: w[4] ?? 'R0', name: '', value: '', attrs: [] }; recognised += 1; continue; }
        if (key === 'SYMATTR' && cur) {
            const val = line.replace(/^\s*SYMATTR\s+\S+\s?/, '');
            if (w[1] === 'InstName') cur.name = val;
            else if (w[1] === 'Value') cur.value = val;
            else cur.attrs.push(`${w[1]}=${val}`);
            continue;
        }
        if (key === 'WINDOW' || key === 'SYMATTR') continue;
        closeSymbol();
        if (key === 'Version') version = w[1] ?? '';
        else if (key === 'SHEET') sheet = `${w[2] ?? ''} × ${w[3] ?? ''}`;
        else if (key === 'WIRE' && w.length >= 5) { wires.items.push({ t: 'l', p: w.slice(1, 5).map(Number) }); recognised += 1; }
        else if (key === 'FLAG' && w.length >= 4) {
            const x = Number(w[1]), y = Number(w[2]), name = w.slice(3).join(' ');
            flagNames.set(name, (flagNames.get(name) ?? 0) + 1);
            if (name === '0') flags.items.push({ t: 'l', p: [x - 12, y, x + 12, y, x, y + 14, x - 12, y], closed: true });
            else { flags.items.push({ t: 'o', x, y, r: 3 }); flags.items.push({ t: 's', x: x + 6, y: y - 4, text: name, size: 12 }); }
            recognised += 1;
        } else if (key === 'TEXT') {
            const m = /^TEXT\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(\d+)\s?([\s\S]*)$/.exec(line);
            if (m) {
                const body = m[5];
                const isDirective = body.startsWith('!');
                (isDirective ? labels : graphics).items.push(...textItems(Number(m[1]), Number(m[2]), m[3], textSize(Number(m[4])), body.replace(/^[!;]/, '')));
                if (isDirective) directives.push(...body.slice(1).split('\\n').map(d => [d]));
            }
        } else if (key === 'LINE' || key === 'RECTANGLE') {
            const n = w.slice(2).map(Number);
            if (n.length >= 4 && n.every(Number.isFinite)) {
                if (key === 'LINE') graphics.items.push({ t: 'l', p: n.slice(0, 4) });
                else graphics.items.push({ t: 'l', p: [n[0], n[1], n[2], n[1], n[2], n[3], n[0], n[3]], closed: true });
            }
        } else if (key === 'CIRCLE') {
            const n = w.slice(2).map(Number);
            if (n.length >= 4) graphics.items.push({ t: 'l', p: ellipse(n[0], n[1], n[2], n[3]), closed: true });
        }
    }
    closeSymbol();
    if (recognised === 0) throw new CircuitError('FORMAT', 'no SYMBOL or WIRE');
    const view = makeView('sheet', 'SHEET', false, 'grid', [graphics, wires, parts, flags, labels]);
    const info: InfoRow[] = [['version', version], ['sheet', sheet], ['parts', String(comps.length)], ['wires', String(wires.items.length)], ['flags', String(flagNames.size)]];
    return {
        format: 'LTspice schematic',
        info,
        views: [view],
        tables: [
            makeTable('parts', ['name', 'symbol', 'value', 'attributes'], comps),
            makeTable('flags', ['net', 'count'], [...flagNames.entries()].map(([k, v]) => [k, String(v)]), [1]),
            makeTable('directives', ['directive'], directives),
        ],
        text,
        notes: ['SYMBOLS'],
    };
}

function ellipse(x1: number, y1: number, x2: number, y2: number): number[] {
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2;
    const p = arcPoints(0, 0, 1, 0, Math.PI * 2);
    for (let i = 0; i < p.length; i += 2) { p[i] = cx + p[i] * rx; p[i + 1] = cy + p[i + 1] * ry; }
    return p;
}

/* ───────────────────────── .asy ───────────────────────── */

export function parseAsy(text: string): CircuitDoc {
    const body: SceneLayer = { id: 'body', label: 'body', color: DRAWING.body, items: [] };
    const pins: SceneLayer = { id: 'pins', label: 'pin', color: DRAWING.pin, items: [] };
    const texts: SceneLayer = { id: 'text', label: 'text', color: DRAWING.text, items: [] };
    const pinRows: string[][] = [];
    const attrs: string[][] = [];
    let type = '', recognised = 0;
    let pin: { x: number; y: number; just: string; name: string; order: string } | null = null;
    const closePin = () => {
        if (!pin) return;
        pins.items.push({ t: 'r', x: pin.x - 3, y: pin.y - 3, w: 6, h: 6, fill: true });
        if (pin.name) {
            const off = 10;
            const j = pin.just.toUpperCase();
            const dx = j.endsWith('LEFT') ? -off - pin.name.length * 6 : j.endsWith('RIGHT') ? off : -pin.name.length * 3;
            const dy = j.endsWith('TOP') ? off : j.endsWith('BOTTOM') ? -off - 6 : 0;
            texts.items.push({ t: 's', x: pin.x + dx, y: pin.y + dy, text: pin.name, size: 10 });
        }
        pinRows.push([pin.name, pin.order, String(pin.x), String(pin.y), pin.just]);
        pin = null;
    };
    for (const line of lines(text)) {
        const w = line.split(/\s+/);
        const key = w[0];
        const n = w.slice(2).map(Number);
        if (key === 'PIN') { closePin(); pin = { x: Number(w[1]), y: Number(w[2]), just: w[3] ?? '', name: '', order: '' }; recognised += 1; continue; }
        if (key === 'PINATTR' && pin) { const v = line.replace(/^\s*PINATTR\s+\S+\s?/, ''); if (w[1] === 'PinName') pin.name = v; else if (w[1] === 'SpiceOrder') pin.order = v; continue; }
        if (key === 'PINATTR') continue;
        closePin();
        if (key === 'SymbolType') type = w[1] ?? '';
        else if (key === 'SYMATTR') attrs.push([w[1] ?? '', line.replace(/^\s*SYMATTR\s+\S+\s?/, '')]);
        else if (key === 'LINE' && n.length >= 4) { body.items.push({ t: 'l', p: n.slice(0, 4) }); recognised += 1; }
        else if (key === 'RECTANGLE' && n.length >= 4) { body.items.push({ t: 'l', p: [n[0], n[1], n[2], n[1], n[2], n[3], n[0], n[3]], closed: true }); recognised += 1; }
        else if (key === 'CIRCLE' && n.length >= 4) { body.items.push({ t: 'l', p: ellipse(n[0], n[1], n[2], n[3]), closed: true }); recognised += 1; }
        else if (key === 'ARC' && n.length >= 8) {
            const cx = (n[0] + n[2]) / 2, cy = (n[1] + n[3]) / 2, rx = Math.abs(n[2] - n[0]) / 2 || 1, ry = Math.abs(n[3] - n[1]) / 2 || 1;
            const a0 = Math.atan2((n[5] - cy) / ry, (n[4] - cx) / rx), a1 = Math.atan2((n[7] - cy) / ry, (n[6] - cx) / rx);
            let sweep = a1 - a0;
            if (sweep > 0) sweep -= Math.PI * 2;
            const p = arcPoints(0, 0, 1, a0, sweep);
            for (let i = 0; i < p.length; i += 2) { p[i] = cx + p[i] * rx; p[i + 1] = cy + p[i + 1] * ry; }
            body.items.push({ t: 'l', p });
            recognised += 1;
        } else if (key === 'TEXT') {
            const m = /^TEXT\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(\d+)\s?([\s\S]*)$/.exec(line);
            if (m) texts.items.push(...textItems(Number(m[1]), Number(m[2]), m[3], textSize(Number(m[4])), m[5]));
        }
    }
    closePin();
    if (recognised === 0) throw new CircuitError('FORMAT', 'no shapes or pins');
    return {
        format: 'LTspice symbol',
        info: [['symbolType', type], ['pins', String(pinRows.length)]],
        views: [makeView('symbol', 'symbol', false, 'grid', [body, pins, texts])],
        tables: [makeTable('pins', ['name', 'order', 'x', 'y', 'side'], pinRows, [1, 2, 3]), makeTable('attributes', ['name', 'value'], attrs)],
        text,
        notes: [],
    };
}

/* ───────────────────────── .raw ───────────────────────── */

const MAX_RAW_POINTS = 2_000_000;

function find(hay: Uint8Array, needle: number[], from = 0): number {
    outer: for (let i = from; i <= hay.length - needle.length; i++) {
        for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
        return i;
    }
    return -1;
}

export function parseLtspiceRaw(bytes: Uint8Array): CircuitDoc {
    const wide = bytes.length > 4 && bytes[1] === 0 && bytes[3] === 0;
    const enc = (s: string) => [...s].flatMap(c => (wide ? [c.charCodeAt(0), 0] : [c.charCodeAt(0)]));
    const bin = find(bytes, enc('Binary:\n'));
    const val = find(bytes, enc('Values:\n'));
    const isBinary = bin >= 0 && (val < 0 || bin < val);
    const marker = isBinary ? bin : val;
    if (marker < 0) throw new CircuitError('FORMAT', 'no Binary: or Values: marker');
    const markerLen = (isBinary ? 'Binary:\n' : 'Values:\n').length * (wide ? 2 : 1);
    const header = decodeText(wide ? Uint8Array.from([0xff, 0xfe, ...bytes.subarray(0, marker)]) : bytes.subarray(0, marker));
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, 'mi').exec(header)?.[1].trim() ?? '';
    const nvars = Number(field('No\\. Variables')), npts = Number(field('No\\. Points'));
    const flags = field('Flags').toLowerCase().split(/\s+/);
    const complex = flags.includes('complex');
    if (!Number.isFinite(nvars) || nvars < 1 || !Number.isFinite(npts) || npts < 1) throw new CircuitError('FORMAT', 'bad header');
    if (flags.includes('fastaccess')) throw new CircuitError('FORMAT', 'fast access layout');
    const vars: { name: string; type: string }[] = [];
    const vsec = header.slice(header.search(/^Variables:/m));
    for (const l of lines(vsec).slice(1)) {
        const m = /^\s*(\d+)\s+(\S+)\s+(\S+)/.exec(l);
        if (m) vars[Number(m[1])] = { name: m[2], type: m[3] };
    }
    if (vars.length < nvars || vars.some(v => !v)) throw new CircuitError('FORMAT', 'variables');

    const count = Math.min(npts, MAX_RAW_POINTS);
    const xs = new Float64Array(count);
    const cols: Float64Array[] = []; // real, or (re, im) pairs per variable
    const width = complex ? 2 : 1;
    for (let v = 0; v < nvars * width; v++) cols.push(new Float64Array(count));
    let points = 0;
    const dataStart = marker + markerLen;
    if (isBinary) {
        const view = new DataView(bytes.buffer, bytes.byteOffset + dataStart, bytes.byteLength - dataStart);
        const remaining = view.byteLength;
        const allDouble = nvars * 8 * (complex ? 2 : 1);
        const mixed = 8 + 4 * (nvars - 1);
        // LTspice stores time as a double and the rest as float; ngspice stores everything as doubles.
        const useMixed = !complex && (flags.includes('double') ? false : npts * mixed === remaining ? true : npts * allDouble === remaining ? false : remaining / npts < allDouble - 1);
        const size = complex ? allDouble : useMixed ? mixed : allDouble;
        points = Math.min(count, Math.floor(remaining / size));
        for (let p = 0; p < points; p++) {
            let o = p * size;
            if (complex) {
                for (let v = 0; v < nvars; v++) { cols[2 * v][p] = view.getFloat64(o, true); cols[2 * v + 1][p] = view.getFloat64(o + 8, true); o += 16; }
            } else {
                for (let v = 0; v < nvars; v++) {
                    if (useMixed && v > 0) { cols[v][p] = view.getFloat32(o, true); o += 4; } else { cols[v][p] = view.getFloat64(o, true); o += 8; }
                }
            }
        }
    } else {
        const tokens = decodeText(wide ? Uint8Array.from([0xff, 0xfe, ...bytes.subarray(dataStart)]) : bytes.subarray(dataStart)).split(/\s+/).filter(Boolean);
        let t = 0;
        for (; points < count && t < tokens.length; points++) {
            t += 1; // the point index
            for (let v = 0; v < nvars && t < tokens.length; v++, t++) {
                if (complex) { const [re, im] = tokens[t].split(','); cols[2 * v][points] = Number(re); cols[2 * v + 1][points] = Number(im); } else cols[v][points] = Number(tokens[t]);
            }
        }
    }
    if (points < 2) throw new CircuitError('EMPTY', 'no points');

    const plot = field('Plotname');
    const isLog = flags.includes('log');
    const series: SeriesDoc['series'] = [];
    for (let p = 0; p < points; p++) xs[p] = complex ? cols[0][p] : Math.abs(cols[0][p]);
    const x = xs.subarray(0, points);
    let xAxis: Float64Array = x;
    let xLabel = `${vars[0].name} (${vars[0].type})`;
    if (complex && (isLog || vars[0].type === 'frequency')) {
        xAxis = new Float64Array(points).map((_, i) => (x[i] > 0 ? Math.log10(x[i]) : NaN));
        xLabel = `log10 ${vars[0].name} (Hz)`;
    }
    if (complex) {
        for (let v = 1; v < nvars; v++) {
            const mag = new Float64Array(points);
            for (let p = 0; p < points; p++) {
                const re = cols[2 * v][p], im = cols[2 * v + 1][p];
                mag[p] = 20 * Math.log10(Math.hypot(re, im) || 1e-300);
            }
            series.push({ name: `${vars[v].name} [dB]`, colorIndex: v - 1, x: xAxis, y: mag });
        }
        for (let v = 1; v < nvars; v++) {
            const ph = new Float64Array(points);
            for (let p = 0; p < points; p++) ph[p] = (Math.atan2(cols[2 * v + 1][p], cols[2 * v][p]) * 180) / Math.PI;
            series.push({ name: `${vars[v].name} [deg]`, colorIndex: nvars - 1 + v - 1, x: xAxis, y: ph });
        }
    } else {
        for (let v = 1; v < nvars; v++) series.push({ name: vars[v].name, colorIndex: v - 1, x: xAxis, y: cols[v].subarray(0, points) });
    }
    const info: InfoRow[] = [
        ['title', field('Title')], ['date', field('Date')], ['plotname', plot], ['flags', field('Flags')],
        ['variables', String(nvars)], ['points', npts > points ? `${points} / ${npts}` : String(points)],
        ['command', field('Command')], ['xRange', `${fmt(x[0], 6)} … ${fmt(x[points - 1], 6)}`],
    ];
    const doc: SeriesDoc = {
        kind: 'series', format: `SPICE raw (${isBinary ? 'binary' : 'ASCII'})`, title: field('Title') || plot, series,
        select: 'overlay', xLabel, yLabel: complex ? 'dB / deg' : vars[1]?.type ?? '', info, notes: flags.includes('stepped') ? ['STEPPED'] : [], rawText: header,
    };
    return {
        format: doc.format, info, views: [], series: doc,
        tables: [makeTable('variables', ['index', 'name', 'type'], vars.slice(0, nvars).map((v, i) => [String(i), v.name, v.type]), [0])],
        text: header, notes: doc.notes,
    };
}

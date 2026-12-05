// ASIC place and route: LEF (the layers and the cells' shapes and pins) and
// DEF (the die, the placed cells, the pins and the routed nets).

import { CircuitError, makeTable, makeView, type CircuitDoc, type Item, type SceneLayer, type SceneView } from './model';
import { DRAWING, chipColor } from './palette';
import { fmt, headText } from './text';

/** `.def` that is a Design Exchange Format file (and not a Windows module definition). */
export function looksLikeDef(head: Uint8Array): boolean {
    const text = headText(head, 8192).replace(/^\s*#.*$/gm, '');
    return /^\s*(VERSION\s+[\d.]+\s*;|DESIGN\s+\S+\s*;|DIEAREA\s*\(|UNITS\s+DISTANCE\s+MICRONS)/m.test(text);
}

/** LEF text: the tokens, with `#` comments dropped and the punctuation split off. */
function tokenize(text: string): string[] {
    return text.replace(/#.*$/gm, '').match(/"[^"]*"|[();]|[^\s();]+/g) ?? [];
}

const layerNumber = (name: string): number | null => {
    const m = /(\d+)\s*$/.exec(name);
    return m ? Number(m[1]) - 1 : null;
};

class LayerColors {
    private order = new Map<string, number>();
    of(name: string): string {
        const n = layerNumber(name);
        if (n !== null && n >= 0) return chipColor(n);
        if (!this.order.has(name)) this.order.set(name, this.order.size + 5);
        return chipColor(this.order.get(name)!);
    }
}

/* ───────────────────────── LEF ───────────────────────── */

interface Shape { layer: string; item: Item }

export function parseLef(text: string): CircuitDoc {
    const toks = tokenize(text);
    const colors = new LayerColors();
    let dbu = 1000;
    const layerRows: string[][] = [];
    const macroRows: string[][] = [];
    const siteRows: string[][] = [];
    const views: SceneView[] = [];
    const n = toks.length;
    const MAX_MACROS = 600;
    let i = 0;
    while (i < n) {
        const t = toks[i];
        if (t === 'UNITS') {
            const j = toks.indexOf('MICRONS', i);
            if (j > 0 && j < i + 8) dbu = Number(toks[j + 1]) || dbu;
            i += 1;
        } else if ((t === 'VIA' || t === 'VIARULE' || t === 'NONDEFAULTRULE') && toks[i + 1]) {
            // Their LAYER statements are not technology layers.
            const name = toks[i + 1];
            let j = i + 2;
            while (j < n && !(toks[j] === 'END' && toks[j + 1] === name)) j++;
            i = j + 2;
        } else if (t === 'LAYER' && toks[i + 1]) {
            const name = toks[i + 1];
            let j = i + 2;
            while (j < n && !(toks[j] === 'END' && toks[j + 1] === name)) j++;
            const body = toks.slice(i + 2, j);
            const get = (k: string) => { const p = body.indexOf(k); return p >= 0 ? body[p + 1] ?? '' : ''; };
            // Only a LAYER block of the technology part (it has a TYPE) is a layer; inside a MACRO it is a shape statement.
            if (body.includes('TYPE')) layerRows.push([name, get('TYPE'), get('DIRECTION'), get('PITCH'), get('WIDTH')]);
            i = j + 2;
        } else if (t === 'SITE' && toks[i + 1]) {
            const name = toks[i + 1];
            let j = i + 2;
            while (j < n && !(toks[j] === 'END' && toks[j + 1] === name)) j++;
            const body = toks.slice(i + 2, j);
            const s = body.indexOf('SIZE');
            siteRows.push([name, body[body.indexOf('CLASS') + 1] ?? '', s >= 0 ? `${body[s + 1]} × ${body[s + 3]}` : '']);
            i = j + 2;
        } else if (t === 'MACRO' && toks[i + 1]) {
            const name = toks[i + 1];
            let cls = '', w = 0, h = 0, pinCount = 0;
            const pins = new Map<string, { dir: string; use: string }>();
            const pinShapes: Shape[] = [];
            const pinLabels: { x: number; y: number; text: string }[] = [];
            const obs: Shape[] = [];
            let mode: 'macro' | 'pin' | 'obs' = 'macro';
            let pin = '', layer = '';
            let pinBox: [number, number, number, number] | null = null;
            let k = i + 2;
            for (; k < n; k++) {
                const u = toks[k];
                if (u === 'END' && toks[k + 1] === name) break;
                if (u === 'CLASS' && mode === 'macro') cls = toks[k + 1];
                else if (u === 'SIZE' && mode === 'macro') { w = Number(toks[k + 1]); h = Number(toks[k + 3]); }
                else if (u === 'PIN' && mode === 'macro') { pin = toks[k + 1]; mode = 'pin'; pinCount += 1; pins.set(pin, { dir: '', use: '' }); pinBox = null; }
                else if (u === 'DIRECTION' && mode === 'pin') pins.get(pin)!.dir = toks[k + 1];
                else if (u === 'USE' && mode === 'pin') pins.get(pin)!.use = toks[k + 1];
                else if (u === 'OBS' && mode === 'macro') mode = 'obs';
                else if (u === 'LAYER' && mode !== 'macro') layer = toks[k + 1];
                else if (u === 'RECT' && mode !== 'macro') {
                    const [x1, y1, x2, y2] = [1, 2, 3, 4].map(d => Number(toks[k + d]));
                    if ([x1, y1, x2, y2].every(Number.isFinite)) {
                        const shape: Shape = { layer, item: { t: 'r', x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), fill: mode === 'pin' } };
                        (mode === 'pin' ? pinShapes : obs).push(shape);
                        if (mode === 'pin' && !pinBox) { pinBox = [x1, y1, x2, y2]; pinLabels.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, text: pin }); }
                    }
                } else if (u === 'POLYGON' && mode !== 'macro') {
                    const p: number[] = [];
                    for (let q = k + 1; q < n && toks[q] !== ';'; q++) p.push(Number(toks[q]));
                    if (p.length >= 6 && p.every(Number.isFinite)) (mode === 'pin' ? pinShapes : obs).push({ layer, item: { t: 'l', p, closed: true } });
                } else if (u === 'END') {
                    if (mode === 'pin' && toks[k + 1] === pin) { mode = 'macro'; pin = ''; }
                    else if (mode === 'obs') mode = 'macro';
                }
            }
            macroRows.push([name, cls, `${fmt(w, 5)} × ${fmt(h, 5)}`, fmt(w * h, 6), String(pinCount)]);
            if (views.length < MAX_MACROS) {
                const byLayer = new Map<string, SceneLayer>();
                const layerFor = (id: string, label: string, color: string, dim: boolean) => {
                    let l = byLayer.get(id);
                    if (!l) { l = { id, label, color, dim, items: [] }; byLayer.set(id, l); }
                    return l;
                };
                const outline: SceneLayer = { id: 'outline', label: 'outline', color: DRAWING.outline, items: [{ t: 'r', x: 0, y: 0, w, h }] };
                for (const s of obs) layerFor(`obs:${s.layer}`, `${s.layer} (obs)`, colors.of(s.layer), true).items.push(s.item);
                for (const s of pinShapes) layerFor(s.layer, s.layer, colors.of(s.layer), false).items.push(s.item);
                const labelLayer: SceneLayer = { id: 'pinNames', label: 'pin', color: DRAWING.text, items: pinLabels.map(p => ({ t: 's' as const, x: p.x, y: p.y, text: p.text, size: Math.max(h, w) / 14 })) };
                views.push(makeView(name, name, true, 'µm', [outline, ...byLayer.values(), labelLayer]));
            }
            i = k + 2;
        } else i += 1;
    }
    if (macroRows.length === 0 && layerRows.length === 0) throw new CircuitError('FORMAT', 'no MACRO or LAYER');
    return {
        format: 'LEF',
        info: [['unitsPerMicron', String(dbu)], ['layers', String(layerRows.length)], ['macros', String(macroRows.length)], ['sites', String(siteRows.length)]],
        views,
        tables: [
            makeTable('macros', ['name', 'class', 'size', 'area', 'pins'], macroRows, [3, 4]),
            makeTable('layers', ['name', 'type', 'direction', 'pitch', 'width'], layerRows),
            makeTable('sites', ['name', 'class', 'size'], siteRows),
        ].filter(t => t.total > 0),
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: macroRows.length > MAX_MACROS ? ['MACROCUT'] : [],
    };
}

/* ───────────────────────── DEF ───────────────────────── */

const MAX_COMPONENTS = 200_000;
const MAX_ROUTE_ITEMS = 1_500_000;
const ROUTE_WORDS = new Set(['ROUTED', 'NEW', 'FIXED', 'COVER', 'NOSHIELD']);

export function parseDef(text: string): CircuitDoc {
    const toks = tokenize(text);
    const n = toks.length;
    const colors = new LayerColors();
    let dbu = 1000;
    let design = '', version = '';
    let die: number[] = [];
    const rows: { x: number; y: number; nx: number; sx: number; sy: number }[] = [];
    const comps: { name: string; macro: string; x: number; y: number }[] = [];
    const pinsOut: { name: string; layer: string; x: number; y: number; w: number; h: number; dir: string }[] = [];
    const nets: { name: string; conns: number; segs: number; special: boolean }[] = [];
    const routeLayers = new Map<string, SceneLayer>();
    const viaLayer: SceneLayer = { id: 'vias', label: 'via', color: DRAWING.via, items: [] };
    const layerStats = new Map<string, { segs: number; len: number }>();
    let routeItems = 0, truncated = false;
    const routeLayer = (name: string) => {
        let l = routeLayers.get(name);
        if (!l) { l = { id: `r:${name}`, label: name, color: colors.of(name), items: [] }; routeLayers.set(name, l); layerStats.set(name, { segs: 0, len: 0 }); }
        return l;
    };
    const section = (name: string, cb: (entry: string[]) => void) => {
        const start = toks.findIndex((t, idx) => t === name && toks[idx - 1] !== 'END' && toks[idx + 2] === ';' && /^\d+$/.test(toks[idx + 1]));
        if (start < 0) return;
        let k = start;
        while (k < n && toks[k] !== ';') k++;
        k += 1;
        while (k < n && !(toks[k] === 'END' && toks[k + 1] === name)) {
            if (toks[k] === '-') {
                let e = k + 1;
                while (e < n && toks[e] !== ';') e++;
                cb(toks.slice(k + 1, e));
                k = e + 1;
            } else k += 1;
        }
    };

    for (let i = 0; i < n; i++) {
        const t = toks[i];
        if (t === 'VERSION' && !version) version = toks[i + 1] ?? '';
        else if (t === 'DESIGN' && !design && toks[i - 1] !== 'END') design = toks[i + 1] ?? '';
        else if (t === 'UNITS' && toks[i + 1] === 'DISTANCE') dbu = Number(toks[i + 3]) || dbu;
        else if (t === 'DIEAREA') {
            die = [];
            for (let q = i + 1; q < n && toks[q] !== ';'; q++) if (toks[q] !== '(' && toks[q] !== ')') die.push(Number(toks[q]));
        } else if (t === 'ROW' && toks[i - 1] === ';') {
            const q = toks.slice(i, i + 16);
            const x = Number(q[3]), y = Number(q[4]), d = q.indexOf('DO'), s = q.indexOf('STEP');
            if (Number.isFinite(x) && Number.isFinite(y)) rows.push({ x, y, nx: Number(q[d + 1]) || 1, sx: Number(q[s + 1]) || 0, sy: Number(q[s + 2]) || 0 });
        }
    }

    section('COMPONENTS', e => {
        const at = e.indexOf('(');
        if (at < 0 || comps.length >= MAX_COMPONENTS) { if (comps.length >= MAX_COMPONENTS) truncated = true; return; }
        comps.push({ name: e[0], macro: e[1], x: Number(e[at + 1]), y: Number(e[at + 2]) });
    });
    section('PINS', e => {
        const lp = e.indexOf('LAYER');
        const pl = e.indexOf('PLACED') >= 0 ? e.indexOf('PLACED') : e.indexOf('FIXED');
        if (lp < 0 || pl < 0) return;
        // LAYER name ( x1 y1 ) ( x2 y2 ) ... PLACED ( x y ) orient
        const r = e.slice(lp + 2, pl).filter(v => v !== '(' && v !== ')' && v !== '+' && !Number.isNaN(Number(v))).map(Number);
        const px = Number(e[pl + 2]), py = Number(e[pl + 3]);
        if (r.length >= 4 && Number.isFinite(px) && Number.isFinite(py)) pinsOut.push({ name: e[0], layer: e[lp + 1], x: px + r[0], y: py + r[1], w: r[2] - r[0], h: r[3] - r[1], dir: e[e.indexOf('DIRECTION') + 1] ?? '' });
    });
    const routeEntry = (special: boolean) => (e: string[]) => {
        let conns = 0, segs = 0;
        for (let k = 1; k < e.length && e[k] !== '+'; k++) if (e[k] === '(') conns += 1;
        for (let k = 0; k < e.length; k++) {
            if (!ROUTE_WORDS.has(e[k]) || routeItems >= MAX_ROUTE_ITEMS) { if (routeItems >= MAX_ROUTE_ITEMS) truncated = true; continue; }
            const layer = e[k + 1];
            if (!layer || layer === '(') continue;
            const L = routeLayer(layer);
            let q = k + 2;
            const poly: number[] = [];
            let lx = NaN, ly = NaN;
            // After a `+` (SHAPE, STYLE, USE ...) words are options, until the next point.
            let option = false, closed = false;
            while (q < e.length && !ROUTE_WORDS.has(e[q])) {
                const u = e[q];
                if (u === '+') { option = true; closed = false; }
                else if (u === '(') {
                    option = false;
                    const px = e[q + 1] === '*' ? lx : Number(e[q + 1]), py = e[q + 2] === '*' ? ly : Number(e[q + 2]);
                    if (Number.isFinite(px) && Number.isFinite(py)) { poly.push(px, py); lx = px; ly = py; }
                    while (q < e.length && e[q] !== ')') q += 1;
                    closed = true;
                } else if (u === 'RECT') { while (q < e.length && e[q] !== ')') q += 1; closed = false; }
                else if (closed && !option && Number.isNaN(Number(u)) && Number.isFinite(lx)) viaLayer.items.push({ t: 'r', x: lx - dbu * 0.04, y: ly - dbu * 0.04, w: dbu * 0.08, h: dbu * 0.08, fill: true });
                q += 1;
            }
            if (poly.length >= 4) {
                L.items.push({ t: 'l', p: poly });
                segs += poly.length / 2 - 1;
                const s = layerStats.get(layer)!;
                s.segs += poly.length / 2 - 1;
                for (let z = 2; z < poly.length; z += 2) s.len += Math.abs(poly[z] - poly[z - 2]) + Math.abs(poly[z + 1] - poly[z - 1]);
                routeItems += 1;
            }
        }
        nets.push({ name: e[0], conns, segs, special });
    };
    section('SPECIALNETS', routeEntry(true));
    section('NETS', routeEntry(false));

    if (!design && die.length === 0 && comps.length === 0) throw new CircuitError('FORMAT', 'no DESIGN');
    const pitchY = (() => {
        const ys = [...new Set(rows.map(r => r.y))].sort((a, b) => a - b);
        let d = Infinity;
        for (let k = 1; k < ys.length; k++) d = Math.min(d, ys[k] - ys[k - 1]);
        return Number.isFinite(d) ? d : rows[0]?.sy || dbu * 1.4;
    })();
    const siteW = rows.find(r => r.sx > 0)?.sx ?? dbu * 0.19;
    const byRow = new Map<number, typeof comps>();
    for (const c of comps) { const l = byRow.get(c.y); if (l) l.push(c); else byRow.set(c.y, [c]); }
    const cells: SceneLayer = { id: 'cells', label: 'cell', color: DRAWING.cell, items: [] };
    const fillers: SceneLayer = { id: 'filler', label: 'filler', color: DRAWING.cell, dim: true, items: [] };
    for (const list of byRow.values()) {
        list.sort((a, b) => a.x - b.x);
        list.forEach((c, k) => {
            const next = list[k + 1];
            const w = Math.min(next ? next.x - c.x : siteW * 8, siteW * 40);
            (/FILL|TAP|DECAP/i.test(c.macro) ? fillers : cells).items.push({ t: 'r', x: c.x, y: c.y, w: Math.max(w, siteW * 0.3), h: pitchY });
        });
    }
    const dieLayer: SceneLayer = {
        id: 'die', label: 'die', color: DRAWING.outline,
        items: die.length >= 4 ? [{ t: 'l', p: die.filter(Number.isFinite), closed: true }] : [],
    };
    const pinLayers = new Map<string, SceneLayer>();
    for (const p of pinsOut) {
        let l = pinLayers.get(p.layer);
        if (!l) { l = { id: `p:${p.layer}`, label: `${p.layer} (pin)`, color: colors.of(p.layer), items: [] }; pinLayers.set(p.layer, l); }
        l.items.push({ t: 'r', x: p.x, y: p.y, w: Math.max(p.w, dbu * 0.1), h: Math.max(p.h, dbu * 0.1), fill: true });
    }
    const sortedRoutes = [...routeLayers.entries()].sort((a, b) => (layerNumber(a[0]) ?? 99) - (layerNumber(b[0]) ?? 99)).map(([, l]) => l);
    const view = makeView('design', design || 'DEF', true, 'dbu', [dieLayer, fillers, cells, ...sortedRoutes, viaLayer, ...pinLayers.values()]);

    const hist = new Map<string, number>();
    for (const c of comps) hist.set(c.macro, (hist.get(c.macro) ?? 0) + 1);
    const um = (v: number) => fmt(v / dbu, 6);
    return {
        format: 'DEF',
        info: [
            ['design', design], ['version', version], ['unitsPerMicron', String(dbu)],
            ['die', die.length >= 4 ? `${um(die[2] - die[0])} × ${um(die[3] - die[1])} µm` : ''],
            ['components', String(comps.length)], ['pins', String(pinsOut.length)], ['nets', String(nets.filter(x => !x.special).length)], ['specialNets', String(nets.filter(x => x.special).length)], ['rows', String(rows.length)],
        ],
        views: [view],
        tables: [
            makeTable('cellTypes', ['macro', 'count'], [...hist.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, String(v)]), [1]),
            makeTable('routing', ['layer', 'segments', 'lengthUm'], [...layerStats.entries()].map(([k, v]) => [k, String(v.segs), um(v.len)]), [1, 2]),
            makeTable('nets', ['name', 'connections', 'segments', 'special'], nets.map(x => [x.name, String(x.conns), String(x.segs), x.special ? '✓' : '']), [1, 2]),
            makeTable('pins', ['name', 'layer', 'direction'], pinsOut.map(p => [p.name, p.layer, p.dir])),
        ].filter(t => t.total > 0),
        text: text.length > 400_000 ? text.slice(0, 400_000) : text,
        notes: ['CELLSIZE', ...(truncated ? ['MAX'] : [])],
    };
}

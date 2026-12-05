// Altium Designer files. SchDoc, PcbDoc and IntLib are OLE containers (cfb/cfbReader.ts)
// whose streams hold records of `|KEY=VALUE|KEY=VALUE` text (every PcbDoc table, the
// whole schematic) or of packed binary (the PCB primitives). PrjPcb is an INI file.
// The older ASCII flavours of SchDoc and PcbDoc (the same records, one per line) are read too.

import { unzlibSync } from 'fflate';
import { CfbError, isCfb, parseCfb, type CfbFile } from '../cfb/cfbReader';
import { IndustrialError, SceneBuilder, latin1, makeTable, toMil, type IndustrialDoc, type InfoRow, type Scene } from './types';

type Props = Map<string, string>;

const MAX_STREAM = 256 * 1024 * 1024;

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function parseProps(text: string): Props {
    const props: Props = new Map();
    for (const part of text.split('|')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        let key = part.slice(0, eq).toUpperCase();
        let value = part.slice(eq + 1);
        if (key.startsWith('%UTF8%')) {
            key = key.slice(6);
            const bytes = new Uint8Array(value.length);
            for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 0xff;
            value = new TextDecoder().decode(bytes);
        }
        props.set(key, value);
    }
    return props;
}

/** Length-prefixed text records of a stream (the 4th length byte flags binary records, which are skipped). */
function readTextRecords(bytes: Uint8Array): Props[] {
    const out: Props[] = [];
    let o = 0;
    while (o + 4 <= bytes.length) {
        const n = u32(bytes, o) & 0x00ffffff;
        const flag = bytes[o + 3];
        o += 4;
        if (n > bytes.length - o) break;
        if (flag === 0 && n > 0) {
            let end = o + n;
            if (bytes[end - 1] === 0) end--;
            out.push(parseProps(latin1(bytes, o, end)));
        }
        o += n;
    }
    return out;
}

function readAsciiRecords(text: string): Props[] {
    return text.split(/\r?\n|\r/).filter(l => l.startsWith('|')).map(parseProps);
}

const num = (p: Props, key: string, fallback = 0): number => {
    const v = p.get(key);
    if (v === undefined || v === '') return fallback;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
};

/** Schematic coordinate (10 mil units with a fraction in 1/100000) of `LOCATION.X` and the like. */
const coord = (p: Props, key: string): number => num(p, key) + num(p, `${key}_FRAC`) / 100000;

// ───────────────────────── SchDoc ─────────────────────────

const SHEET_SIZES: Record<number, [number, number]> = {
    0: [1150, 760], 1: [1550, 1110], 2: [2230, 1570], 3: [3150, 2230], 4: [4460, 3150],
    5: [950, 750], 6: [1500, 950], 7: [2000, 1500], 8: [3200, 2000], 9: [4200, 3200],
    10: [1100, 850], 11: [1400, 850], 12: [1700, 1100],
};

const PT_TO_UNIT = 100 / 72;

interface SchRecord {
    index: number;
    props: Props;
    record: number;
    owner: number;
}

function schRecords(file: Uint8Array, cfb: CfbFile | null): Props[] {
    if (cfb) {
        const entry = cfb.find('FileHeader');
        if (!entry) throw new IndustrialError('FORMAT', 'no FileHeader stream');
        return readTextRecords(cfb.read(entry, MAX_STREAM));
    }
    return readAsciiRecords(latin1(file, 0, Math.min(file.length, MAX_STREAM)));
}

function arcPoints(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): number[] {
    let end = a1;
    if (end <= a0) end += 360;
    const steps = Math.max(8, Math.ceil((end - a0) / 10));
    const pts: number[] = [];
    for (let i = 0; i <= steps; i++) {
        const a = ((a0 + ((end - a0) * i) / steps) * Math.PI) / 180;
        pts.push(cx + rx * Math.cos(a), cy - ry * Math.sin(a));
    }
    return pts;
}

export function parseSchDoc(file: Uint8Array): IndustrialDoc {
    const cfb = isCfb(file) ? openCfb(file) : null;
    const raw = schRecords(file, cfb);
    if (raw.length === 0 || !(raw[0].get('HEADER') ?? '').includes('Schematic')) throw new IndustrialError('FORMAT', 'not a schematic');
    const header = raw[0].get('HEADER') ?? '';
    // Records after the header are numbered from 0: `OWNERINDEX` points into this list.
    const records: SchRecord[] = raw.slice(1).map((props, index) => ({ index, props, record: num(props, 'RECORD', -1), owner: num(props, 'OWNERINDEX', -1) }));

    const sheet = records.find(r => r.record === 31);
    const fonts = new Map<number, number>();
    if (sheet) {
        for (let i = 1; i <= num(sheet.props, 'FONTIDCOUNT'); i++) fonts.set(i, num(sheet.props, `SIZE${i}`, 10));
    }
    const fontSize = (p: Props) => (fonts.get(num(p, 'FONTID', 1)) ?? 10) * PT_TO_UNIT;
    const sizeId = sheet ? num(sheet.props, 'SHEETSTYLE') : 0;
    let [sw, sh] = SHEET_SIZES[sizeId] ?? SHEET_SIZES[0];
    if (sheet?.props.get('USECUSTOMSHEET') === 'T') {
        sw = num(sheet.props, 'CUSTOMX', sw);
        sh = num(sheet.props, 'CUSTOMY', sh);
    }

    const byIndex = new Map<number, SchRecord>(records.map(r => [r.index, r]));
    // The part of a multi-part component that is on show; its children are drawn only when they belong to it.
    const visible = (r: SchRecord): boolean => {
        const p = r.props;
        if (p.get('ISHIDDEN') === 'T') return false;
        if (num(p, 'DISPLAYMODE') !== 0 && p.has('DISPLAYMODE')) return false;
        const part = num(p, 'OWNERPARTID', -1);
        if (part < 0) return true;
        const owner = byIndex.get(r.owner);
        if (!owner) return true;
        const current = num(owner.props, 'CURRENTPARTID', 1);
        return part === current;
    };

    const b = new SceneBuilder();
    b.rect(0, -sh, sw, sh, 'sheet');
    const counts = new Map<number, number>();
    const rot = (p: Props) => num(p, 'ORIENTATION') * 90;
    for (const r of records) {
        counts.set(r.record, (counts.get(r.record) ?? 0) + 1);
        const p = r.props;
        if (!visible(r)) continue;
        const x = coord(p, 'LOCATION.X');
        const y = -coord(p, 'LOCATION.Y');
        switch (r.record) {
            case 2: { // pin
                const len = num(p, 'PINLENGTH');
                const flags = num(p, 'PINCONGLOMERATE');
                const o = flags & 3;
                const dx = o === 0 ? 1 : o === 2 ? -1 : 0;
                const dy = o === 1 ? -1 : o === 3 ? 1 : 0;
                b.line(x, y, x + dx * len, y + dy * len, 'pin');
                const size = 8;
                if (flags & 0x10) b.text(x + (dx * len) / 2, y + (dy * len) / 2 - 2, p.get('DESIGNATOR') ?? '', size, 'muted', 'middle', dy !== 0 ? -90 : undefined);
                if (flags & 0x08 && p.get('NAME')) {
                    const nx = x - dx * 4;
                    const ny = y - dy * 4;
                    b.text(nx, ny + 3, p.get('NAME') ?? '', size + 1, 'ink', dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle');
                }
                break;
            }
            case 4: case 25: case 34: case 32: case 33: { // label, net label, designator, sheet name, file name
                const text = p.get('TEXT') ?? '';
                if (!text || (text.startsWith('=') && r.record !== 25)) break;
                const role = r.record === 25 ? 'wire' : r.record === 34 ? 'body' : 'ink';
                const a = rot(p);
                b.text(x, y, text, fontSize(p), role, undefined, a ? -a : undefined);
                break;
            }
            case 41: { // parameter
                const text = p.get('TEXT') ?? '';
                if (!text || text.startsWith('=') || p.get('ISHIDDEN') === 'T') break;
                const a = rot(p);
                b.text(x, y, text, fontSize(p), 'muted', undefined, a ? -a : undefined);
                break;
            }
            case 6: case 26: case 27: case 7: { // polyline, bus, wire, polygon
                const n = num(p, 'LOCATIONCOUNT');
                const pts: number[] = [];
                for (let i = 1; i <= n && i <= 2000; i++) pts.push(coord(p, `X${i}`), -coord(p, `Y${i}`));
                const role = r.record === 27 ? 'wire' : r.record === 26 ? 'power' : 'body';
                b.poly(pts, role, { closed: r.record === 7, w: r.record === 26 ? 2 : undefined });
                break;
            }
            case 13: b.line(x, y, coord(p, 'CORNER.X'), -coord(p, 'CORNER.Y'), 'body'); break;
            case 14: case 10: case 28: { // rectangle, round rectangle, text frame
                const cx = coord(p, 'CORNER.X');
                const cy = -coord(p, 'CORNER.Y');
                b.rect(Math.min(x, cx), Math.min(y, cy), Math.abs(cx - x), Math.abs(cy - y), 'body');
                if (r.record === 28) b.text(Math.min(x, cx) + 3, Math.min(y, cy) + fontSize(p), (p.get('TEXT') ?? '').replace(/~1/g, ' '), fontSize(p), 'ink');
                break;
            }
            case 8: b.ellipse(x, y, num(p, 'RADIUS'), num(p, 'SECONDARYRADIUS', num(p, 'RADIUS')), 'body'); break;
            case 11: case 12: {
                const rx = num(p, 'RADIUS');
                b.poly(arcPoints(x, y, rx, num(p, 'SECONDARYRADIUS', rx), num(p, 'STARTANGLE'), num(p, 'ENDANGLE', 360)), 'body');
                break;
            }
            case 29: b.ellipse(x, y, 2.5, 2.5, 'wire', true); break;
            case 17: { // power port: a short stem and its net name
                const o = num(p, 'ORIENTATION');
                const dx = o === 0 ? 1 : o === 2 ? -1 : 0;
                const dy = o === 1 ? -1 : o === 3 ? 1 : 0;
                b.line(x, y, x + dx * 10, y + dy * 10, 'power');
                b.text(x + dx * 12, y + dy * 12 + (dy === 0 ? 3 : dy > 0 ? 8 : 0), p.get('TEXT') ?? '', 9, 'power', dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle');
                break;
            }
            case 18: { // port
                const w = num(p, 'WIDTH');
                const h = num(p, 'HEIGHT', 10);
                b.rect(x, y - h / 2, w, h, 'port');
                b.text(x + 4, y + 3, p.get('NAME') ?? '', 9, 'port');
                break;
            }
            case 15: { // sheet symbol: its corner is the top left
                b.rect(x, y, num(p, 'XSIZE'), num(p, 'YSIZE'), 'sheet');
                break;
            }
            default: break;
        }
    }

    // Component, net and sheet-reference tables.
    const children = new Map<number, SchRecord[]>();
    for (const r of records) {
        if (r.owner < 0) continue;
        const list = children.get(r.owner);
        if (list) list.push(r);
        else children.set(r.owner, [r]);
    }
    const comps: string[][] = [];
    for (const r of records) {
        if (r.record !== 1) continue;
        const kids = children.get(r.index) ?? [];
        const des = kids.find(k => k.record === 34)?.props.get('TEXT') ?? '';
        const footprint = kids.find(k => k.record === 45 && (k.props.get('MODELTYPE') ?? '').toUpperCase() === 'PCBLIB')?.props.get('MODELNAME') ?? '';
        const value = kids.find(k => k.record === 41 && ['VALUE', 'COMMENT'].includes((k.props.get('NAME') ?? '').toUpperCase()))?.props.get('TEXT') ?? '';
        comps.push([des, r.props.get('LIBREFERENCE') ?? r.props.get('DESIGNITEMID') ?? '', value, r.props.get('COMPONENTDESCRIPTION') ?? '', footprint]);
    }
    const nets = new Map<string, number>();
    for (const r of records) {
        if (r.record === 25 || r.record === 17 || r.record === 18) {
            const name = r.props.get(r.record === 18 ? 'NAME' : 'TEXT') ?? '';
            if (name) nets.set(name, (nets.get(name) ?? 0) + 1);
        }
    }
    const sheets: string[][] = [];
    for (const r of records) {
        if (r.record !== 15) continue;
        const kids = children.get(r.index) ?? [];
        sheets.push([kids.find(k => k.record === 32)?.props.get('TEXT') ?? '', kids.find(k => k.record === 33)?.props.get('TEXT') ?? '']);
    }

    const info: InfoRow[] = [
        ['header', header],
        ['sheet', `${Math.round(sw * 10)} x ${Math.round(sh * 10)} mil`],
        ['components', String(counts.get(1) ?? 0)],
        ['pins', String(counts.get(2) ?? 0)],
        ['wires', String(counts.get(27) ?? 0)],
        ['buses', String(counts.get(26) ?? 0)],
        ['netLabels', String(counts.get(25) ?? 0)],
        ['powerPorts', String(counts.get(17) ?? 0)],
        ['ports', String(counts.get(18) ?? 0)],
        ['sheetSymbols', String(counts.get(15) ?? 0)],
    ];
    const tables = [];
    if (comps.length) tables.push(makeTable('components', ['designator', 'libRef', 'value', 'description', 'footprint'], comps));
    if (nets.size) tables.push(makeTable('nets', ['name', 'count'], [...nets].map(([k, v]) => [k, String(v)]).sort((a, c) => a[0].localeCompare(c[0]))));
    if (sheets.length) tables.push(makeTable('sheetSymbols', ['name', 'file'], sheets));
    const notes = b.cut ? ['sceneCut'] : [];
    return { format: 'Altium SchDoc', title: 'SchDoc', info, scenes: [b.build('sheet', records.length)], tables, notes };
}

// ───────────────────────── PcbDoc ─────────────────────────

const PCB_UNIT = 10000; // binary coordinates are 1/10000 mil

type PcbLayer = 'top' | 'bottom' | 'silk' | 'other';

function pcbLayerOfId(id: number): PcbLayer | null {
    if (id === 1) return 'top';
    if (id === 32) return 'bottom';
    if (id === 33 || id === 34) return 'silk';
    if (id === 56 || (id >= 57 && id <= 72)) return 'other';
    return null;
}

function pcbLayerOfName(name: string): PcbLayer | null {
    const n = name.toUpperCase();
    if (n === 'TOP') return 'top';
    if (n === 'BOTTOM') return 'bottom';
    if (n === 'TOPOVERLAY' || n === 'BOTTOMOVERLAY') return 'silk';
    if (n === 'KEEPOUT' || n.startsWith('MECHANICAL')) return 'other';
    return null;
}

interface Binary {
    type: number;
    start: number;
    len: number;
}

function binaryRecords(b: Uint8Array): Binary[] {
    const out: Binary[] = [];
    let o = 0;
    while (o + 5 <= b.length) {
        const len = u32(b, o + 1);
        if (len > b.length - o - 5) break;
        out.push({ type: b[o], start: o + 5, len });
        o += 5 + len;
    }
    return out;
}

function openCfb(bytes: Uint8Array): CfbFile {
    try {
        return parseCfb(bytes);
    } catch (e) {
        throw new IndustrialError('FORMAT', e instanceof CfbError ? e.message : 'bad container');
    }
}

const ROLE_OF: Record<PcbLayer, 'top' | 'bottom' | 'silk' | 'muted'> = { top: 'top', bottom: 'bottom', silk: 'silk', other: 'muted' };

export function parsePcbDoc(file: Uint8Array): IndustrialDoc {
    const ascii = !isCfb(file);
    let board: Props | undefined;
    let components: Props[] = [];
    let nets: Props[] = [];
    let classes: Props[] = [];
    let rules: Props[] = [];
    let tracks: { l: PcbLayer; x1: number; y1: number; x2: number; y2: number; w: number }[] = [];
    let vias: { x: number; y: number; d: number }[] = [];
    let primitiveCount = 0;
    let header = '';
    const streamSizes: [string, string][] = [];

    if (ascii) {
        const recs = readAsciiRecords(latin1(file, 0, Math.min(file.length, MAX_STREAM)));
        if (!recs.length || !recs[0].has('RECORD')) throw new IndustrialError('FORMAT', 'not a PCB');
        header = 'ASCII PCB';
        const named = (name: string) => recs.filter(r => (r.get('RECORD') ?? '').toLowerCase() === name);
        board = named('board')[0];
        components = named('component');
        nets = named('net');
        classes = named('class');
        rules = named('rule');
        for (const r of named('track')) {
            const l = pcbLayerOfName(r.get('LAYER') ?? '');
            if (l) tracks.push({ l, x1: toMil(r.get('X1')), y1: toMil(r.get('Y1')), x2: toMil(r.get('X2')), y2: toMil(r.get('Y2')), w: toMil(r.get('WIDTH')) });
        }
        for (const r of named('via')) vias.push({ x: toMil(r.get('X')), y: toMil(r.get('Y')), d: toMil(r.get('DIAMSTACK0') ?? r.get('DIAMETER')) });
        primitiveCount = recs.length;
    } else {
        const cfb = openCfb(file);
        const read = (path: string): Uint8Array | null => {
            const e = cfb.find(path);
            return e && e.kind === 'stream' ? cfb.read(e, MAX_STREAM) : null;
        };
        const hd = read('FileHeader');
        header = hd ? (/PCB \d+\.\d+/.exec(latin1(hd, 4).replace(/\0/g, '')) ?? [''])[0] : '';
        const texts = (name: string): Props[] => {
            const d = read(`${name}/Data`);
            return d ? readTextRecords(d) : [];
        };
        board = texts('Board6')[0];
        if (!board) throw new IndustrialError('FORMAT', 'no Board6 stream');
        components = texts('Components6');
        nets = texts('Nets6');
        classes = texts('Classes6');
        rules = texts('Rules6');
        const tr = read('Tracks6/Data');
        if (tr) {
            const dv = new DataView(tr.buffer, tr.byteOffset, tr.byteLength);
            for (const r of binaryRecords(tr)) {
                primitiveCount++;
                if (r.type !== 4 || r.len < 33) continue;
                const l = pcbLayerOfId(tr[r.start]);
                if (!l) continue;
                tracks.push({
                    l,
                    x1: dv.getInt32(r.start + 13, true) / PCB_UNIT, y1: dv.getInt32(r.start + 17, true) / PCB_UNIT,
                    x2: dv.getInt32(r.start + 21, true) / PCB_UNIT, y2: dv.getInt32(r.start + 25, true) / PCB_UNIT,
                    w: dv.getInt32(r.start + 29, true) / PCB_UNIT,
                });
            }
        }
        const vi = read('Vias6/Data');
        if (vi) {
            const dv = new DataView(vi.buffer, vi.byteOffset, vi.byteLength);
            for (const r of binaryRecords(vi)) {
                primitiveCount++;
                if (r.type !== 3 || r.len < 29) continue;
                vias.push({ x: dv.getInt32(r.start + 13, true) / PCB_UNIT, y: dv.getInt32(r.start + 17, true) / PCB_UNIT, d: dv.getInt32(r.start + 21, true) / PCB_UNIT });
            }
        }
        for (const e of cfb.entries) {
            if (e.kind === 'stream' && e.name === 'Data' && e.size > 0) streamSizes.push([e.path.replace(/\/Data$/, ''), String(e.size)]);
        }
    }
    tracks = tracks.filter(t => [t.x1, t.y1, t.x2, t.y2].every(Number.isFinite));
    vias = vias.filter(v => Number.isFinite(v.x) && Number.isFinite(v.y));

    const b = new SceneBuilder();
    // Board outline: the vertices `VXn`/`VYn` (lines; an arc vertex is joined by a chord).
    const outline: number[] = [];
    if (board) {
        for (let i = 0; i < 2000; i++) {
            const x = toMil(board.get(`VX${i}`));
            const y = toMil(board.get(`VY${i}`));
            if (!Number.isFinite(x) || !Number.isFinite(y)) break;
            outline.push(x, -y);
        }
    }
    // With an outline the drawing is the board: strays on the mechanical layers far outside it stay out.
    let bounds: [number, number, number, number] | null = null;
    const inside = (x: number, y: number) => !bounds || (x >= bounds[0] && x <= bounds[2] && y >= bounds[1] && y <= bounds[3]);
    if (outline.length >= 6) {
        b.poly(outline, 'outline', { closed: true, w: 2 });
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < outline.length; i += 2) {
            x0 = Math.min(x0, outline[i]); x1 = Math.max(x1, outline[i]);
            y0 = Math.min(y0, outline[i + 1]); y1 = Math.max(y1, outline[i + 1]);
        }
        const m = Math.max(x1 - x0, y1 - y0) * 0.1;
        bounds = [x0 - m, y0 - m, x1 + m, y1 + m];
    }
    for (const t of tracks) if (inside(t.x1, -t.y1) && inside(t.x2, -t.y2)) b.line(t.x1, -t.y1, t.x2, -t.y2, ROLE_OF[t.l], Math.max(t.w, 4));
    for (const v of vias) if (inside(v.x, -v.y)) b.ellipse(v.x, -v.y, Math.max(v.d, 8) / 2, Math.max(v.d, 8) / 2, 'via');
    const compRows: string[][] = [];
    for (const c of components) {
        const x = toMil(c.get('X'));
        const y = toMil(c.get('Y'));
        const des = c.get('SOURCEDESIGNATOR') ?? c.get('DESIGNATOR') ?? '';
        compRows.push([des, c.get('PATTERN') ?? '', c.get('LAYER') ?? '', c.get('COMMENT') ?? '', Number.isFinite(x) ? `${Math.round(x)}, ${Math.round(y)}` : '']);
        if (Number.isFinite(x) && Number.isFinite(y) && inside(x, -y)) {
            b.rect(x - 8, -y - 8, 16, 16, 'body');
            if (des) b.text(x + 10, -y - 10, des, 28, 'ink');
        }
    }
    const scenes: Scene[] = [];
    const built = b.build('board', primitiveCount);
    if (built.items.length) scenes.push(built);

    const layers: string[][] = [];
    if (board) {
        for (let i = 1; i <= 90; i++) {
            const name = board.get(`LAYERV7_${i}NAME`) ?? board.get(`LAYER${i}NAME`);
            if (name) layers.push([String(i), name]);
        }
    }
    const info: InfoRow[] = [
        ['header', header],
        ['created', [board?.get('DATE'), board?.get('TIME')].filter(Boolean).join(' ')],
        ['version', board?.get('VERSION') ?? ''],
        ['components', String(components.length)],
        ['nets', String(nets.length)],
        ['netClasses', String(classes.length)],
        ['rules', String(rules.length)],
        ['tracks', String(tracks.length)],
        ['vias', String(vias.length)],
    ];
    const tables = [];
    if (compRows.length) tables.push(makeTable('components', ['designator', 'footprint', 'layer', 'comment', 'positionMil'], compRows));
    if (nets.length) tables.push(makeTable('nets', ['name'], nets.map(n => [n.get('NAME') ?? ''])));
    if (rules.length) tables.push(makeTable('rules', ['name', 'kind', 'scope'], rules.map(r => [r.get('NAME') ?? '', r.get('RULEKIND') ?? '', r.get('SCOPE1EXPRESSION') ?? ''])));
    if (layers.length) tables.push(makeTable('layers', ['no', 'name'], layers));
    if (streamSizes.length) tables.push(makeTable('streams', ['name', 'bytes'], streamSizes));
    return { format: 'Altium PcbDoc', title: 'PcbDoc', info, scenes, tables, notes: b.cut ? ['sceneCut'] : [] };
}

// ───────────────────────── PrjPcb ─────────────────────────

export function parsePrjPcb(file: Uint8Array): IndustrialDoc {
    const text = new TextDecoder('windows-1252').decode(file.subarray(0, Math.min(file.length, 32 * 1024 * 1024)));
    const sections: { name: string; kv: [string, string][] }[] = [];
    for (const line of text.split(/\r?\n/)) {
        const sec = /^\[(.+)\]\s*$/.exec(line);
        if (sec) {
            sections.push({ name: sec[1], kv: [] });
            continue;
        }
        const eq = line.indexOf('=');
        if (eq > 0 && sections.length) sections[sections.length - 1].kv.push([line.slice(0, eq), line.slice(eq + 1)]);
    }
    if (!sections.length) throw new IndustrialError('FORMAT', 'no sections');
    const docs: string[][] = [];
    const params: string[][] = [];
    for (const s of sections) {
        if (/^Document\d+$/i.test(s.name)) {
            const m = new Map(s.kv);
            docs.push([m.get('DocumentPath') ?? '', m.get('AnnotationEnabled') ?? '', m.get('DocumentUniqueId') ?? '']);
        } else if (/^Parameter\d+$/i.test(s.name)) {
            const m = new Map(s.kv);
            params.push([m.get('Name') ?? '', m.get('Value') ?? '']);
        }
    }
    const design = sections.find(s => s.name.toLowerCase() === 'design');
    const info: InfoRow[] = [['sections', String(sections.length)], ['documents', String(docs.length)]];
    const ver = sections.find(s => s.name.toLowerCase() === 'version');
    if (ver) for (const [k, v] of ver.kv.slice(0, 4)) info.push([k, v]);
    const tables = [];
    if (docs.length) tables.push(makeTable('documents', ['path', 'annotation', 'uniqueId'], docs));
    if (params.length) tables.push(makeTable('parameters', ['name', 'value'], params));
    if (design?.kv.length) tables.push(makeTable('design', ['key', 'value'], design.kv.map(([k, v]) => [k, v])));
    return { format: 'Altium PrjPcb', title: 'PrjPcb', info, scenes: [], tables, text, notes: [] };
}

// ───────────────────────── IntLib ─────────────────────────

/** Length-prefixed (one byte) printable strings found in a binary blob, in order. */
function pascalStrings(b: Uint8Array): string[] {
    const out: string[] = [];
    let i = 0;
    while (i < b.length) {
        const n = b[i];
        let ok = n > 0 && i + n < b.length;
        for (let k = 1; ok && k <= n; k++) if (b[i + k] < 32 || b[i + k] > 126) ok = false;
        if (ok) {
            out.push(latin1(b, i + 1, i + 1 + n));
            i += n + 1;
        } else {
            i++;
        }
    }
    return out;
}

/** An IntLib stream: a version byte, then a zlib stream. */
function inflateStream(cfb: CfbFile, name: string): Uint8Array | null {
    const e = cfb.find(name);
    if (!e || e.kind !== 'stream' || e.size < 3 || e.size > 64 * 1024 * 1024) return null;
    try {
        return unzlibSync(cfb.read(e, 64 * 1024 * 1024).subarray(1));
    } catch {
        return null;
    }
}

export function parseIntLib(file: Uint8Array): IndustrialDoc {
    if (!isCfb(file)) throw new IndustrialError('FORMAT', 'not an OLE container');
    const cfb = openCfb(file);
    const streams = cfb.entries.filter(e => e.kind === 'stream');
    const info: InfoRow[] = [['streams', String(streams.length)], ['storages', String(cfb.entries.filter(e => e.kind === 'storage').length)]];
    const ver = cfb.find('Version.txt');
    if (ver && ver.size <= 64) info.push(['version', latin1(cfb.read(ver, 64)).replace(/[^ -~]/g, '').trim()]);
    // LibCrossRef: for each component, its name, where it lives in the library, a description and where it came from.
    const parts: string[][] = [];
    const cross = inflateStream(cfb, 'LibCrossRef.Txt');
    if (cross) {
        const runs = pascalStrings(cross);
        for (let i = 1; i < runs.length; i++) {
            const m = /^:?\\(SchLib|PCBLib)\\(\d+)\.(?:schlib|pcblib)$/i.exec(runs[i]);
            if (!m) continue;
            const next = runs[i + 1] ?? '';
            const hasDescription = !/^[A-Za-z]:\\/.test(next) && !/^:?\\/.test(next);
            parts.push([runs[i - 1].toUpperCase() === 'PCBLIB' && i > 1 ? runs[i - 2] : runs[i - 1], `${m[1]}/${m[2]}`, hasDescription ? next : '', hasDescription ? (runs[i + 2] ?? '') : next]);
        }
    }
    const contents = cfb.entries.filter(e => e.kind !== 'root').map(e => [e.path, e.kind, e.kind === 'stream' ? String(e.size) : '']);
    const tables = [];
    if (parts.length) tables.push(makeTable('components', ['name', 'library', 'description', 'source'], parts));
    tables.push(makeTable('contents', ['path', 'kind', 'bytes'], contents));
    info.push(['components', String(parts.length)]);
    return { format: 'Altium IntLib', title: 'IntLib', info, scenes: [], tables, notes: [] };
}

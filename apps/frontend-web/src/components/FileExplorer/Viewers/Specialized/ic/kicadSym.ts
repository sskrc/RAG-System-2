// KiCad symbol libraries: the legacy `.lib` text format (KiCad 4/5) and the
// S-expression `.kicad_sym` / embedded `lib_symbols` form (KiCad 6+).
//
// Both are normalised to the same shape: millimetres, y-up (library space).
// The legacy format is dimensioned in mils and converted on the way in.

import {
    AT, effectsOf, fillOf, hasAtom, isL, kid, kids, MIL, N1, ptsOf, S1, strokeW, words, XY,
    type BB, type SNode,
} from './kicadSexpr';
import { bbAdd, bbNew, bbOk } from './kicadSexpr';
import { textWidth } from './kicadText';
import { boundedCount } from '../../Common/parseLimits';

export type PinDir = 'R' | 'L' | 'U' | 'D';
export const PINDIR: Record<PinDir, [number, number]> = { R: [1, 0], L: [-1, 0], U: [0, 1], D: [0, -1] };

export function angDir(a: number): PinDir {
    a = ((a % 360) + 360) % 360;
    return a === 0 ? 'R' : a === 90 ? 'U' : a === 180 ? 'L' : a === 270 ? 'D'
        : (a < 90 ? 'R' : a < 180 ? 'U' : a < 270 ? 'L' : 'D');
}

/** 'N' = no fill, 'F' = foreground (body colour), 'f' = background. */
export type SymFill = 'N' | 'F' | 'f';

export interface SymItemBase { unit: number; conv: number; w: number }
export type SymItem =
    | (SymItemBase & { k: 'poly'; pts: number[]; fill: SymFill })
    | (SymItemBase & { k: 'rect'; x1: number; y1: number; x2: number; y2: number; fill: SymFill })
    | (SymItemBase & { k: 'circle'; x: number; y: number; r: number; fill: SymFill })
    | (SymItemBase & { k: 'arc'; sx: number; sy: number; mx: number; my: number; ex: number; ey: number; fill: SymFill })
    | (SymItemBase & {
        k: 'text'; t: string; x: number; y: number; h: number; rot: number;
        italic: boolean; bold: boolean; hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B';
    });

export interface SymPin {
    name: string;
    num: string;
    x: number;
    y: number;
    len: number;
    dir: PinDir;
    numSize: number;
    nameSize: number;
    unit: number;
    conv: number;
    etype: string;
    shape: string;
    hidden: boolean;
}

export interface SymField {
    n: number;
    name: string;
    t: string;
    x: number;
    y: number;
    h: number;
    rot: number;
    vis: boolean;
    hj: 'L' | 'C' | 'R';
    vj: 'T' | 'C' | 'B';
    italic: boolean;
    bold: boolean;
}

export interface KiSymbol {
    name: string;
    ref: string;
    /** Distance from the pin end to its name; 0 means the name sits outside the body. */
    textOff: number;
    drawNum: boolean;
    drawName: boolean;
    units: number;
    power: boolean;
    fields: SymField[];
    items: SymItem[];
    pins: SymPin[];
    aliases: string[];
    src: string;
    /** Symbol this one derives its graphics from (`extends`). */
    ext?: string;
    alias?: string;
}

/**
 * Symbols indexed both by their exact id and by a few looser keys, because a
 * schematic may reference `Device:R` while the library file only knows `R`.
 */
export interface SymbolIndex {
    syms: Map<string, KiSymbol>;
    idx: Map<string, KiSymbol>;
}

export const newSymbolIndex = (): SymbolIndex => ({ syms: new Map(), idx: new Map() });

function symIndexKeys(name: string): string[] {
    const l = String(name).toLowerCase();
    const k = [l, l.replace(/:/g, '_')];
    if (l.includes(':')) k.push(l.split(':').pop() as string);
    return k;
}

export function symAdd(index: SymbolIndex, name: string, sym: KiSymbol): void {
    sym.name = name;
    index.syms.set(name, sym);
    for (const k of symIndexKeys(name)) if (!index.idx.has(k)) index.idx.set(k, sym);
}

export function symFind(index: SymbolIndex, name: string | undefined | null): KiSymbol | null {
    if (!name) return null;
    const exact = index.syms.get(name);
    if (exact) return exact;
    for (const k of symIndexKeys(name)) {
        const s = index.idx.get(k);
        if (s) return s;
    }
    return null;
}

/**
 * Ceiling on the unit switcher. Real multi-unit parts stop in the dozens (a
 * 74HC04 has 7 with power); the count is read from the file and becomes the
 * length of an array of buttons (PA-224).
 */
export const MAX_SYMBOL_UNITS = 256;
/** Points on one legacy polyline; far past anything a symbol editor writes. */
const MAX_LEGACY_POINTS = 100_000;

/**
 * The unit count to show: the one the file declares, but no more than the
 * highest unit any graphic or pin actually belongs to (a declared unit with
 * nothing of its own draws the same as unit 1), and never past the ceiling.
 * Both formats take the number straight from the text - the legacy DEF line,
 * or the `_<n>_<m>` suffix of a sub-symbol name - so one crafted digit string
 * was enough to build a billion-entry array on open (PA-224).
 */
function clampUnits(sym: KiSymbol): void {
    let used = 1;
    for (const it of sym.items) if (it.unit > used) used = it.unit;
    for (const p of sym.pins) if (p.unit > used) used = p.unit;
    sym.units = Math.max(1, boundedCount(sym.units, used, MAX_SYMBOL_UNITS));
}

/**
 * Points of a legacy `P` / `B` line: `<cnt> <unit> <conv> <width> x1 y1 ...
 * xn yn [fill]`. The count is the file's; it is cut to the coordinate pairs
 * really on the line, so a 20-byte line claiming a billion points no longer
 * pushes NaN until the tab stalls (PA-223).
 */
function legacyPoints(w: string[], num: (s: string) => number): { pts: number[]; fill: SymFill } {
    const cnt = boundedCount(parseInt(w[1], 10), Math.floor((w.length - 5) / 2), MAX_LEGACY_POINTS);
    const pts: number[] = [];
    for (let i = 0; i < cnt; i++) pts.push(num(w[5 + i * 2]), num(w[6 + i * 2]));
    return { pts, fill: (w[5 + cnt * 2] || 'N') as SymFill };
}

/* ---------------------------------------------------------------- legacy .lib */

export function parseLibLegacy(src: string, fname: string, index: SymbolIndex): KiSymbol[] {
    const lines = src.split(/\r?\n/);
    const out: KiSymbol[] = [];
    let cur: KiSymbol | null = null;
    let draw = false;
    const num = (s: string) => parseFloat(s) * MIL;

    for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        if (!line || line[0] === '#') continue;
        if (line.startsWith('DEF ')) {
            const w = words(line);
            cur = {
                name: String(w[1] ?? '').replace(/^~/, ''),
                ref: w[2] || 'U',
                textOff: num(w[4] || '40'),
                drawNum: w[5] !== 'N',
                drawName: w[6] !== 'N',
                units: parseInt(w[7] || '1', 10) || 1,
                power: w[9] === 'P',
                fields: [], items: [], pins: [], aliases: [], src: fname,
            };
            draw = false;
            out.push(cur);
            continue;
        }
        if (!cur) continue;
        if (line.startsWith('ENDDEF')) { cur = null; draw = false; continue; }
        if (line.startsWith('DRAW')) { draw = true; continue; }
        if (line.startsWith('ENDDRAW')) { draw = false; continue; }
        if (line.startsWith('ALIAS ')) { for (const a of words(line).slice(1)) cur.aliases.push(a); continue; }
        if (/^F\d/.test(line)) {
            const w = words(line);
            const idx = parseInt(line.slice(1), 10);
            const vj = (w[8] || 'CNN');
            cur.fields.push({
                n: idx, name: w[9] || '', t: w[1] || '', x: num(w[2]), y: num(w[3]), h: num(w[4]),
                rot: w[5] === 'V' ? 90 : 0, vis: w[6] !== 'I',
                hj: (w[7] || 'C') as SymField['hj'], vj: vj[0] as SymField['vj'],
                italic: vj[1] === 'I', bold: vj[2] === 'B',
            });
            continue;
        }
        if (!draw) continue;
        const w = words(line);
        const t = w[0];
        if (t === 'P') {
            const unit = +w[2], conv = +w[3], th = num(w[4]);
            const { pts, fill } = legacyPoints(w, num);
            cur.items.push({ k: 'poly', pts, w: th, fill, unit, conv });
        } else if (t === 'S') {
            cur.items.push({
                k: 'rect', x1: num(w[1]), y1: num(w[2]), x2: num(w[3]), y2: num(w[4]),
                unit: +w[5], conv: +w[6], w: num(w[7]), fill: (w[8] || 'N') as SymFill,
            });
        } else if (t === 'C') {
            cur.items.push({
                k: 'circle', x: num(w[1]), y: num(w[2]), r: num(w[3]),
                unit: +w[4], conv: +w[5], w: num(w[6]), fill: (w[7] || 'N') as SymFill,
            });
        } else if (t === 'A') {
            // A cx cy r start end unit conv width fill [sx sy ex ey], angles in 1/10 degree.
            const cx = num(w[1]), cy = num(w[2]), r = num(w[3]);
            const a1 = parseFloat(w[4]) / 10, a2 = parseFloat(w[5]) / 10;
            const unit = +w[6], conv = +w[7], th = num(w[8]), fill = (w[9] || 'N') as SymFill;
            let d = a2 - a1;                        // KiCad always draws the short way round
            if (d > 180.5) d -= 360; else if (d < -180.5) d += 360;
            const am = (a1 + d / 2) * Math.PI / 180;
            const has = w[10] !== undefined && w[13] !== undefined;
            const sx = has ? num(w[10]) : cx + r * Math.cos(a1 * Math.PI / 180);
            const sy = has ? num(w[11]) : cy + r * Math.sin(a1 * Math.PI / 180);
            const ex = has ? num(w[12]) : cx + r * Math.cos(a2 * Math.PI / 180);
            const ey = has ? num(w[13]) : cy + r * Math.sin(a2 * Math.PI / 180);
            cur.items.push({
                k: 'arc', sx, sy, mx: cx + r * Math.cos(am), my: cy + r * Math.sin(am), ex, ey,
                w: th, fill, unit, conv,
            });
        } else if (t === 'T') {
            cur.items.push({
                k: 'text', t: (w[7] || '').replace(/~/g, ' '), x: num(w[2]), y: num(w[3]), h: num(w[4]),
                rot: parseFloat(w[1]) / 10, unit: +w[5], conv: +w[6],
                italic: w[8] === 'Italic', bold: w[9] === '1',
                hj: (w[10] || 'C') as SymField['hj'], vj: (w[11] || 'C') as SymField['vj'], w: 0,
            });
        } else if (t === 'X') {
            // X name number x y length dir numSize nameSize unit conv etype [shape]
            const sp = w[12] || '';
            cur.pins.push({
                name: w[1] === '~' ? '' : w[1], num: w[2], x: num(w[3]), y: num(w[4]), len: num(w[5]),
                dir: (w[6] || 'R') as PinDir, numSize: num(w[7]), nameSize: num(w[8]),
                unit: +w[9], conv: +w[10], etype: w[11] || 'U',
                shape: sp.replace(/^N/, ''), hidden: /^N/.test(sp),
            });
        } else if (t === 'B') {
            // Legacy beziers are close enough to a polyline at viewer scale.
            const { pts, fill } = legacyPoints(w, num);
            cur.items.push({ k: 'poly', pts, w: num(w[4]), fill, unit: +w[2], conv: +w[3] });
        }
    }
    for (const s of out) {
        clampUnits(s);
        symAdd(index, s.name, s);
        for (const a of s.aliases) if (!symFind(index, a)) symAdd(index, a, { ...s, name: a, alias: s.name });
    }
    return out;
}

/* ------------------------------------------------------- .kicad_sym / lib_symbols */

export function parseSymSexpr(n: SNode, srcName: string): KiSymbol {
    const name = String(n[1] ?? '');
    const sym: KiSymbol = {
        name, ref: 'U', textOff: 0.508, drawNum: true, drawName: true, units: 1, power: false,
        fields: [], items: [], pins: [], aliases: [], src: srcName, ext: S1(n, 'extends', ''),
    };
    const pn = kid(n, 'pin_names');
    if (pn) { sym.textOff = N1(pn, 'offset', 0.508); if (hasAtom(pn, 'hide')) sym.drawName = false; }
    const pnum = kid(n, 'pin_numbers');
    if (pnum && (hasAtom(pnum, 'hide') || pnum[1] === 'hide')) sym.drawNum = false;
    if (hasAtom(n, 'power')) sym.power = true;

    let fi = 0;
    for (const pr of kids(n, 'property')) {
        const at = AT(pr), ef = effectsOf(pr);
        const key = String(pr[1] ?? '');
        const idx = key === 'Reference' ? 0 : key === 'Value' ? 1 : key === 'Footprint' ? 2 : key === 'Datasheet' ? 3 : (4 + fi++);
        if (key === 'Reference') sym.ref = String(pr[2] ?? 'U');
        sym.fields.push({
            n: idx, name: key, t: String(pr[2] ?? ''), x: at[0], y: at[1], h: ef.h, rot: at[2],
            vis: !ef.hide && !hasAtom(pr, 'hide'), hj: ef.hj, vj: ef.vj, italic: ef.italic, bold: ef.bold,
        });
    }

    const graph = (g: SNode, unit: number, conv: number) => {
        for (let i = 1; i < g.length; i++) {
            const c = g[i];
            if (!isL(c)) continue;
            const k = c[0];
            const w = strokeW(c, 0);
            const f = fillOf(c);
            const fill: SymFill = f === 'background' ? 'f' : (f === 'outline' || f === 'solid' || f === 'color') ? 'F' : 'N';
            if (k === 'polyline' || k === 'bezier') {
                const pts = ptsOf(c);
                if (pts.length >= 4) sym.items.push({ k: 'poly', pts, w, fill, unit, conv });
            } else if (k === 'rectangle') {
                const s = XY(c, 'start'), e = XY(c, 'end');
                if (s && e) sym.items.push({ k: 'rect', x1: s[0], y1: s[1], x2: e[0], y2: e[1], w, fill, unit, conv });
            } else if (k === 'circle') {
                const ce = XY(c, 'center');
                if (ce) sym.items.push({ k: 'circle', x: ce[0], y: ce[1], r: N1(c, 'radius', 0.5), w, fill, unit, conv });
            } else if (k === 'arc') {
                // Kept as three points; the renderer solves the centre after transforming.
                const s = XY(c, 'start'), m = XY(c, 'mid'), e = XY(c, 'end');
                if (s && m && e) sym.items.push({ k: 'arc', sx: s[0], sy: s[1], mx: m[0], my: m[1], ex: e[0], ey: e[1], w, fill, unit, conv });
            } else if (k === 'text' || k === 'text_box') {
                const at = AT(c), ef = effectsOf(c);
                sym.items.push({
                    k: 'text', t: String(c[1] ?? ''), x: at[0], y: at[1], h: ef.h, rot: at[2],
                    italic: ef.italic, bold: ef.bold,
                    hj: k === 'text_box' ? 'L' : ef.hj, vj: k === 'text_box' ? 'T' : ef.vj,
                    unit, conv, w: 0,
                });
            } else if (k === 'pin') {
                const at = AT(c), nm = kid(c, 'name'), nu = kid(c, 'number');
                sym.pins.push({
                    name: nm ? (String(nm[1]) === '~' ? '' : String(nm[1])) : '',
                    num: nu ? String(nu[1]) : '',
                    x: at[0], y: at[1], len: N1(c, 'length', 2.54), dir: angDir(at[2]),
                    nameSize: nm ? effectsOf(nm).h : 1.27, numSize: nu ? effectsOf(nu).h : 1.27,
                    etype: String(c[1] ?? 'unspecified'), shape: String(c[2] ?? 'line'),
                    hidden: hasAtom(c, 'hide'), unit, conv,
                });
            }
        }
    };

    graph(n, 0, 0);
    for (const sub of kids(n, 'symbol')) {
        const m = /_(\d+)_(\d+)$/.exec(String(sub[1] ?? ''));
        const unit = m ? +m[1] : 0, conv = m ? +m[2] : 0;
        sym.units = Math.max(sym.units, unit || 1);
        graph(sub, unit, conv);
    }
    clampUnits(sym);
    return sym;
}

export function parseSymLib(root: SNode, fname: string, index: SymbolIndex): KiSymbol[] {
    const out: KiSymbol[] = [];
    for (const s of kids(root, 'symbol')) {
        const sym = parseSymSexpr(s, fname);
        symAdd(index, sym.name, sym);
        out.push(sym);
    }
    // `extends` symbols borrow the parent's graphics.
    for (const s of out) {
        if (!s.ext) continue;
        const p = symFind(index, s.ext);
        if (p) { s.items = p.items; s.pins = p.pins; s.units = p.units; }
    }
    return out;
}

/**
 * Outline of one symbol unit, in library space (y up).
 *
 * Kept per symbol: a schematic places the same symbol thousands of times, and
 * hit-testing and the cross-out of every part asked for the outline of the whole
 * symbol each time, which made them (parts x graphics) per click (SD-37).
 */
const symBBCache = new WeakMap<KiSymbol, Map<string, BB>>();

export function symBB(sym: KiSymbol, unit: number, conv: number, withFields: boolean): BB {
    let per = symBBCache.get(sym);
    if (!per) { per = new Map(); symBBCache.set(sym, per); }
    const key = `${unit}/${conv}/${withFields ? 1 : 0}/${sym.items.length}/${sym.pins.length}`;
    const known = per.get(key);
    if (known) return [...known] as BB;
    const b = computeSymBB(sym, unit, conv, withFields);
    per.set(key, b);
    return [...b] as BB;
}

function computeSymBB(sym: KiSymbol, unit: number, conv: number, withFields: boolean): BB {
    const b = bbNew();
    const inUnit = (it: { unit: number; conv: number }) => (!it.unit || it.unit === unit) && (!it.conv || it.conv === conv);
    for (const it of sym.items) {
        if (!inUnit(it)) continue;
        if (it.k === 'poly') { for (let i = 0; i < it.pts.length; i += 2) bbAdd(b, it.pts[i], it.pts[i + 1]); }
        else if (it.k === 'rect') { bbAdd(b, it.x1, it.y1); bbAdd(b, it.x2, it.y2); }
        else if (it.k === 'circle') { bbAdd(b, it.x - it.r, it.y - it.r); bbAdd(b, it.x + it.r, it.y + it.r); }
        else if (it.k === 'arc') { bbAdd(b, it.sx, it.sy); bbAdd(b, it.mx, it.my); bbAdd(b, it.ex, it.ey); }
        else if (it.k === 'text') {
            const w = textWidth(it.t, it.h, it.h, it.bold);
            bbAdd(b, it.x - w / 2, it.y - it.h);
            bbAdd(b, it.x + w / 2, it.y + it.h);
        }
    }
    for (const p of sym.pins) {
        if (!inUnit(p) || p.hidden) continue;
        const d = PINDIR[p.dir] || PINDIR.R;
        bbAdd(b, p.x, p.y);
        bbAdd(b, p.x + d[0] * p.len, p.y + d[1] * p.len);
    }
    if (withFields) {
        for (const f of sym.fields) {
            if (!f.vis || !f.t) continue;
            const w = textWidth(f.t, f.h, f.h, f.bold);
            bbAdd(b, f.x - w / 2, f.y - f.h);
            bbAdd(b, f.x + w / 2, f.y + f.h);
        }
    }
    if (!bbOk(b)) return [-2.54, -2.54, 2.54, 2.54];
    return b;
}

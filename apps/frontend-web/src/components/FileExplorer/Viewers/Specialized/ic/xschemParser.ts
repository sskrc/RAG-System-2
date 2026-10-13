// xschem .sch / .sym text format parser with built-in fallback symbols.

import { boundedCount } from '../../Common/parseLimits';

/** Vertices on one polygon; far past anything the editor writes. */
const MAX_POLY_VERTICES = 100_000;

export interface XsWire { x1: number; y1: number; x2: number; y2: number; lab: string }
export interface XsComp { sym: string; x: number; y: number; rot: number; flip: number; p: Record<string, string> }
export interface XsText { txt: string; x: number; y: number; rot: number; flip: number; hs: number; p: Record<string, string> }
export interface XsLine { lay: number; x1: number; y1: number; x2: number; y2: number }
export interface XsRect { lay: number; x1: number; y1: number; x2: number; y2: number; p: Record<string, string> }
export interface XsPoly { lay: number; pts: number[] }
export interface XsArc { lay: number; x: number; y: number; r: number; a: number; b: number }
export interface XschemDoc {
    wires: XsWire[]; comps: XsComp[]; texts: XsText[]; lines: XsLine[]; rects: XsRect[]; polys: XsPoly[]; arcs: XsArc[]; version: string;
}

interface Tok { brace: boolean; v: string }

function tokenizeXschem(src: string): Tok[][] {
    const recs: Tok[][] = [];
    let i = 0;
    while (i < src.length) {
        while (i < src.length && /\s/.test(src[i])) i++;
        if (i >= src.length) break;
        if (src[i] === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
        const toks: Tok[] = [];
        let done = false;
        while (i < src.length && !done) {
            while (i < src.length && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r')) i++;
            if (i >= src.length) break;
            if (src[i] === '\n') { i++; done = true; break; }
            if (src[i] === '{') {
                let d = 0, j = i, buf = '';
                for (; j < src.length; j++) {
                    const ch = src[j];
                    if (ch === '\\') { buf += src[j + 1] || ''; j++; continue; }
                    if (ch === '{') { d++; if (d === 1) continue; }
                    if (ch === '}') { d--; if (d === 0) { j++; break; } }
                    buf += ch;
                }
                toks.push({ brace: true, v: buf });
                i = j;
            } else {
                let j = i;
                while (j < src.length && !/\s/.test(src[j])) j++;
                toks.push({ brace: false, v: src.slice(i, j) });
                i = j;
            }
        }
        if (toks.length) recs.push(toks);
    }
    return recs;
}

function props(str: string): Record<string, string> {
    const o: Record<string, string> = {};
    if (!str) return o;
    // A match starts only at the head of a run of name characters; the name
    // begins at the first letter of the run, as it did when every position of
    // the run was tried. Without the look-behind, a run that no `=` follows was
    // tried again from each of its letters, and a `{...}` took time in the
    // square of its length (SE-71).
    const re = /(?<![\w.$])[.$\d]*([A-Za-z_][\w.$]*)\s*=\s*("([^"]*)"|\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(str))) o[m[1]] = m[3] !== undefined ? m[3] : m[2];
    return o;
}

export function parseXschem(src: string): XschemDoc {
    const d: XschemDoc = { wires: [], comps: [], texts: [], lines: [], rects: [], polys: [], arcs: [], version: '' };
    for (const t of tokenizeXschem(src)) {
        const k = t[0].v;
        const num = (n: number) => parseFloat(t[n] ? t[n].v : '0') || 0;
        const last = t[t.length - 1];
        const pr = (last && last.brace && t.length > 1) ? props(last.v) : {};
        switch (k) {
            case 'v': d.version = t[1] ? t[1].v : ''; break;
            case 'N': d.wires.push({ x1: num(1), y1: num(2), x2: num(3), y2: num(4), lab: pr.lab || '' }); break;
            case 'C': d.comps.push({ sym: t[1] ? t[1].v : '', x: num(2), y: num(3), rot: num(4), flip: num(5), p: pr }); break;
            case 'T': d.texts.push({ txt: t[1] ? t[1].v : '', x: num(2), y: num(3), rot: num(4), flip: num(5), hs: parseFloat(t[6] ? t[6].v : '0.4') || 0.4, p: pr }); break;
            case 'L': d.lines.push({ lay: num(1), x1: num(2), y1: num(3), x2: num(4), y2: num(5) }); break;
            case 'B': d.rects.push({ lay: num(1), x1: num(2), y1: num(3), x2: num(4), y2: num(5), p: pr }); break;
            case 'P': {
                // `P <layer> <nv> x1 y1 ... {props}`: the vertex count is the
                // file's, cut to the coordinate pairs really on the line, so a
                // short line no longer pushes zeros for ever (PA-226).
                const coords = t.length - 3 - (last && last.brace ? 1 : 0);
                const nv = boundedCount(num(2), Math.floor(coords / 2), MAX_POLY_VERTICES);
                const pts: number[] = [];
                for (let i = 0; i < nv * 2; i++) pts.push(num(3 + i));
                d.polys.push({ lay: num(1), pts });
                break;
            }
            case 'A': d.arcs.push({ lay: num(1), x: num(2), y: num(3), r: num(4), a: num(5), b: num(6) }); break;
            default: break;
        }
    }
    return d;
}

/** Heuristic: does this text look like an xschem schematic/symbol? */
export function looksLikeXschem(src: string): boolean {
    const head = src.slice(0, 4000);
    if (/^\s*v\s*\{\s*xschem/m.test(head)) return true;
    return /^[NCBLTPA]\s+-?\d/m.test(head) && !/<\?xml|EESchema|\(kicad_sch/.test(head);
}

export function xsRot(rot: number, flip: number, x: number, y: number): [number, number] {
    if (flip) x = -x;
    switch (((rot % 4) + 4) % 4) {
        case 0: return [x, y];
        case 1: return [-y, x];
        case 2: return [-x, -y];
        default: return [y, -x];
    }
}

/* built-in fallback symbols, written in xschem syntax */
const FALLBACK: Record<string, string> = {
    nmos: 'L 4 0 0 15 0 {}\nL 4 15 -25 15 25 {}\nL 4 22 -25 22 25 {}\nL 4 22 -20 40 -20 {}\nL 4 40 -30 40 -20 {}\nL 4 22 20 40 20 {}\nL 4 40 20 40 30 {}\nL 4 22 0 40 0 {}\nP 4 4 34 0 40 -5 40 5 34 0 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=g dir=in}\nB 5 37.5 -32.5 42.5 -27.5 {name=d dir=inout}\nB 5 37.5 27.5 42.5 32.5 {name=s dir=inout}',
    pmos: 'L 4 0 0 8 0 {}\nA 4 11.5 0 3.5 0 360 {}\nL 4 15 0 15 0 {}\nL 4 15 -25 15 25 {}\nL 4 22 -25 22 25 {}\nL 4 22 -20 40 -20 {}\nL 4 40 -30 40 -20 {}\nL 4 22 20 40 20 {}\nL 4 40 20 40 30 {}\nL 4 22 0 40 0 {}\nP 4 4 28 0 22 -5 22 5 28 0 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=g dir=in}\nB 5 37.5 -32.5 42.5 -27.5 {name=d dir=inout}\nB 5 37.5 27.5 42.5 32.5 {name=s dir=inout}',
    ipin: 'L 4 0 0 -10 0 {}\nP 4 6 -10 -8 -25 -8 -33 0 -25 8 -10 8 -10 -8 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=p dir=in}',
    opin: 'L 4 0 0 10 0 {}\nP 4 6 10 -8 25 -8 33 0 25 8 10 8 10 -8 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=p dir=out}',
    iopin: 'P 4 7 -8 -8 8 -8 16 0 8 8 -8 8 -16 0 -8 -8 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=p dir=inout}',
    generic: 'B 4 -20 -20 20 20 {}\nB 5 -2.5 -2.5 2.5 2.5 {name=p dir=inout}',
};
const FBCACHE = new Map<string, XschemDoc>();
function fallbackSym(kind: string): XschemDoc {
    let d = FBCACHE.get(kind);
    if (!d) { d = parseXschem(FALLBACK[kind] || FALLBACK.generic); FBCACHE.set(kind, d); }
    return d;
}

export const baseName = (p: string) => (p || '').split(/[\\/]/).pop() || '';

export type SymKind = 'nmos' | 'pmos' | 'ipin' | 'opin' | 'iopin' | 'generic';
export function symKind(c: XsComp): SymKind {
    const nm = baseName(c.sym).toLowerCase().replace(/\.sym$/, '');
    const model = (c.p.model || '').toLowerCase();
    if (/iopin|inout/.test(nm)) return 'iopin';
    if (/^ipin|_in$|^in/.test(nm)) return 'ipin';
    if (/^opin|_out$|^out/.test(nm)) return 'opin';
    if (/pmos|pfet|^mp/.test(nm) || /pmos|pfet/.test(model)) return 'pmos';
    if (/nmos|nfet|^mn/.test(nm) || /nmos|nfet/.test(model)) return 'nmos';
    return 'generic';
}

/**
 * Symbols by the reference as the schematic writes it (`cells/inv.sym`),
 * separators normalised. Keyed by the basename before, which both lost the
 * folder the loader needs to find the file (PA-273) and let two symbols of
 * one name in different folders stand in for each other.
 */
export interface SymbolLibrary {
    syms: Map<string, XschemDoc>;   // symKey(reference) -> parsed symbol
    missing: Set<string>;            // references requested but not loaded
}

export const symKey = (ref: string) => (ref || '').trim().replace(/\\/g, '/');

export function resolveSym(c: XsComp, lib: SymbolLibrary): { d: XschemDoc; exact: boolean } {
    const key = symKey(c.sym);
    const hit = lib.syms.get(key);
    if (hit) return { d: hit, exact: true };
    if (key) lib.missing.add(key);
    return { d: fallbackSym(symKind(c)), exact: false };
}

/* xschem-ish layer palette */
const XCOL = ['#000000', '#3a4450', '#ffffff', '#4fe07a', '#7fb7ff', '#ff6b6b', '#ffd54f', '#c792ea',
    '#80cbc4', '#f78c6c', '#82aaff', '#c3e88d', '#ffcb6b', '#89ddff', '#ff9cac', '#d0d0d0',
    '#a0a0a0', '#8bc34a', '#e91e63', '#00bcd4', '#cddc39', '#9575cd'];
export const xcol = (i: number) => XCOL[(((i | 0) % XCOL.length) + XCOL.length) % XCOL.length];

export type SymShape =
    | { t: 'l'; lay: number; p: [number, number]; q: [number, number] }
    | { t: 'r'; lay: number; x: number; y: number; w: number; h: number; pin: boolean }
    | { t: 'p'; lay: number; pts: number[] }
    | { t: 'a'; lay: number; x: number; y: number; r: number; a0: number; a1: number }
    | { t: 't'; lay: number; x: number; y: number; txt: string; hs: number };

export function symShapes(c: XsComp, lib: SymbolLibrary): { shapes: SymShape[]; exact: boolean } {
    const r = resolveSym(c, lib);
    const d = r.d;
    const out: SymShape[] = [];
    const T = (x: number, y: number): [number, number] => { const q = xsRot(c.rot, c.flip, x, y); return [q[0] + c.x, q[1] + c.y]; };
    for (const l of d.lines) out.push({ t: 'l', lay: l.lay, p: T(l.x1, l.y1), q: T(l.x2, l.y2) });
    for (const b of d.rects) {
        const p = T(b.x1, b.y1), q = T(b.x2, b.y2);
        out.push({ t: 'r', lay: b.lay, x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: Math.abs(q[0] - p[0]), h: Math.abs(q[1] - p[1]), pin: b.lay === 5 });
    }
    for (const g of d.polys) {
        const pts: number[] = [];
        for (let i = 0; i + 1 < g.pts.length; i += 2) { const p = T(g.pts[i], g.pts[i + 1]); pts.push(p[0], p[1]); }
        out.push({ t: 'p', lay: g.lay, pts });
    }
    for (const a of d.arcs) { const p = T(a.x, a.y); out.push({ t: 'a', lay: a.lay, x: p[0], y: p[1], r: a.r, a0: a.a, a1: a.b }); }
    for (const t of d.texts) {
        const p = T(t.x, t.y);
        const txt = t.txt
            .replace(/@name/g, c.p.name || '')
            .replace(/@symname/g, baseName(c.sym).replace(/\.sym$/, ''))
            .replace(/@lab/g, c.p.lab || '')
            .replace(/@\{?(\w+)\}?/g, (_m, k: string) => c.p[k] !== undefined ? c.p[k] : '');
        if (txt.trim()) out.push({ t: 't', lay: (t.p && t.p.layer) ? +t.p.layer : 2, x: p[0], y: p[1], txt, hs: t.hs });
    }
    return { shapes: out, exact: r.exact };
}

export function bboxSch(d: XschemDoc, lib: SymbolLibrary): [number, number, number, number] {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const put = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
    for (const w of d.wires) { put(w.x1, w.y1); put(w.x2, w.y2); }
    for (const l of d.lines) { put(l.x1, l.y1); put(l.x2, l.y2); }
    for (const b of d.rects) { put(b.x1, b.y1); put(b.x2, b.y2); }
    for (const g of d.polys) for (let i = 0; i + 1 < g.pts.length; i += 2) put(g.pts[i], g.pts[i + 1]);
    for (const a of d.arcs) { put(a.x - a.r, a.y - a.r); put(a.x + a.r, a.y + a.r); }
    for (const c of d.comps) {
        for (const s of symShapes(c, lib).shapes) {
            if (s.t === 'l') { put(s.p[0], s.p[1]); put(s.q[0], s.q[1]); }
            else if (s.t === 'r') { put(s.x, s.y); put(s.x + s.w, s.y + s.h); }
            else if (s.t === 'p') { for (let i = 0; i + 1 < s.pts.length; i += 2) put(s.pts[i], s.pts[i + 1]); }
            else if (s.t === 'a') { put(s.x - s.r, s.y - s.r); put(s.x + s.r, s.y + s.r); }
            else put(s.x, s.y);
        }
    }
    for (const t of d.texts) put(t.x, t.y);
    if (!Number.isFinite(x0)) return [0, 0, 100, 100];
    return [x0 - 40, y0 - 40, x1 + 40, y1 + 40];
}

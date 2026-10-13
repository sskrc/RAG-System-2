// KiCad schematics: the legacy `EESchema Schematic File` text format and the
// S-expression `.kicad_sch`. Both are normalised to one intermediate document
// (millimetres, y down) so a single renderer covers them.

import {
    AT, baseName, bbAdd, bbNew, bbOk, effectsOf, expandVars, hasAtom, isL, kid, kids, MIL, N, N1,
    parseSexpr, ptsOf, S1, words, XY, type BB, type SNode,
} from './kicadSexpr';
import { parseSymSexpr, symAdd, symBB, symFind, type KiSymbol, type SymbolIndex } from './kicadSym';

const PAPER: Record<string, [number, number]> = {
    A0: [1189, 841], A1: [841, 594], A2: [594, 420], A3: [420, 297], A4: [297, 210],
    A: [279.4, 215.9], B: [431.8, 279.4], C: [558.8, 431.8], D: [863.6, 558.8], E: [1117.6, 863.6],
    USLetter: [279.4, 215.9], USLegal: [355.6, 215.9], USLedger: [431.8, 279.4],
};

export interface SchSeg { x1: number; y1: number; x2: number; y2: number; bus?: boolean }
export interface SchJunction { x: number; y: number; d: number }
export interface SchPoint { x: number; y: number }

export interface SchLabel {
    k: 'local' | 'global' | 'hier';
    t: string;
    x: number; y: number; rot: number; h: number;
    shape?: string;
    hj?: 'L' | 'C' | 'R';
    vj?: 'T' | 'C' | 'B';
    italic?: boolean;
    bold?: boolean;
}

export interface SchText {
    t: string; x: number; y: number; rot: number; h: number;
    hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B'; italic?: boolean; bold?: boolean;
}

export interface SchField {
    n: number; name?: string; t: string; x: number; y: number; rot: number; h: number;
    vis: boolean; hj: 'L' | 'C' | 'R'; vj: 'T' | 'C' | 'B'; italic: boolean; bold: boolean;
}

/** `m` is the 2x2 placement matrix: screen = (x + m0*lx + m1*ly, y + m2*lx + m3*ly). */
export interface SchComp {
    lib: string;
    ref: string;
    val: string;
    unit: number;
    conv: number;
    x: number;
    y: number;
    m: [number, number, number, number];
    fields: SchField[];
    dnp: boolean;
    mirror?: string;
    tstamp?: string;
    i: number;
}

export interface SchSheetPin { t: string; shape: string; side: 'L' | 'R' | 'T' | 'B'; x: number; y: number; h: number }
export interface SchSheet { x: number; y: number; w: number; h: number; name: string; file: string; pins: SchSheetPin[]; i: number }

export interface SchDoc {
    name: string;
    fmt: 'legacy' | 'sexpr';
    version: number;
    paper: { w: number; h: number; name: string };
    title: { title?: string; date?: string; rev?: string; company?: string; comments?: string[] };
    wires: SchSeg[];
    buses: SchSeg[];
    notes: SchSeg[];
    junctions: SchJunction[];
    noconns: SchPoint[];
    entries: SchSeg[];
    labels: SchLabel[];
    texts: SchText[];
    comps: SchComp[];
    sheets: SchSheet[];
    bbox: BB;
    /** Symbol ids the renderer could not resolve; filled in while drawing. */
    missing: Set<string>;
    /** Some parts were not drawn because their symbols add up past the per-frame limit; set while drawing. */
    clipped?: boolean;
    /**
     * Some parts were left out when the file was read (EAGLE: their symbols
     * would have added up past the load limit). drawSch folds it into
     * `clipped`, which it rewrites every frame.
     */
    loadClipped?: boolean;
    /**
     * Sheet border, when the format states one explicitly (EAGLE `<frame>`).
     * Takes the place of `paper` for imported sheets.
     */
    frame?: BB;
    /**
     * Imported sheets have no KiCad page: do not synthesise an A4 around the
     * drawing, and do not paint a KiCad title block.
     */
    paperless?: boolean;
}

const newDoc = (name: string, fmt: SchDoc['fmt']): SchDoc => ({
    name, fmt, version: 0, paper: { w: 297, h: 210, name: 'A4' }, title: {},
    wires: [], buses: [], notes: [], junctions: [], noconns: [], entries: [],
    labels: [], texts: [], comps: [], sheets: [], bbox: bbNew(), missing: new Set(),
});

/* ------------------------------------------------------------------ legacy .sch */

export function parseSchLegacy(src: string, fname: string): SchDoc {
    const D = newDoc(baseName(fname), 'legacy');
    const U = MIL;
    const L = src.split(/\r?\n/);
    const nums = (l: string) => l.trim().split(/\s+/).map(Number);

    for (let i = 0; i < L.length; i++) {
        const t = L[i].trim();
        if (!t) continue;

        if (t.startsWith('$Descr')) {
            const w = words(t);
            D.paper = { name: w[1] || 'A4', w: (+w[2] || 11000) * U, h: (+w[3] || 8500) * U };
            for (i++; i < L.length && !L[i].startsWith('$EndDescr'); i++) {
                const m = /^(Title|Date|Rev|Comp|Comment\d)\s+"(.*)"$/.exec(L[i].trim());
                if (!m) continue;
                if (m[1] === 'Title') D.title.title = m[2];
                else if (m[1] === 'Date') D.title.date = m[2];
                else if (m[1] === 'Rev') D.title.rev = m[2];
                else if (m[1] === 'Comp') D.title.company = m[2];
                else { D.title.comments = D.title.comments || []; D.title.comments.push(m[2]); }
            }
            continue;
        }

        if (t.startsWith('Wire ') || t.startsWith('Entry ')) {
            const w = words(t);
            const c = nums(L[++i] || '');
            if (c.length < 4) continue;
            const o: SchSeg = { x1: c[0] * U, y1: c[1] * U, x2: c[2] * U, y2: c[3] * U };
            if (t.startsWith('Entry ')) D.entries.push({ ...o, bus: w[1] === 'Bus' });
            else if (w[1] === 'Bus') D.buses.push(o);
            else if (w[1] === 'Notes') D.notes.push(o);
            else D.wires.push(o);
            bbAdd(D.bbox, o.x1, o.y1); bbAdd(D.bbox, o.x2, o.y2);
            continue;
        }

        if (t.startsWith('Connection ')) {
            const w = nums(t.replace('Connection ~', ''));
            D.junctions.push({ x: w[0] * U, y: w[1] * U, d: 0.9 });
            continue;
        }
        if (t.startsWith('NoConn ')) {
            const w = nums(t.replace('NoConn ~', ''));
            D.noconns.push({ x: w[0] * U, y: w[1] * U });
            continue;
        }

        if (t.startsWith('Text ')) {
            const w = words(t);
            const kind = w[1];
            const x = +w[2] * U, y = +w[3] * U, orient = +w[4], h = (+w[5] || 60) * U;
            let shape = '';
            let italic = false;
            let ti = 6;
            if (kind === 'GLabel' || kind === 'HLabel') { shape = w[6] || '~'; ti = 7; }
            else { italic = w[6] === 'Italic'; ti = 7; }
            const bold = parseFloat(w[ti] || '0') >= 12;
            const txt = (L[++i] !== undefined ? L[i] : '').replace(/\\n/g, '\n');
            const rot = orient === 1 ? 90 : orient === 2 ? 180 : orient === 3 ? 270 : 0;
            if (kind === 'Label' || kind === 'GLabel' || kind === 'HLabel') {
                D.labels.push({
                    k: kind === 'Label' ? 'local' : kind === 'GLabel' ? 'global' : 'hier',
                    t: txt, x, y, rot, h, shape, italic, bold,
                });
            } else {
                D.texts.push({ t: txt, x, y, rot, h, hj: 'L', vj: 'B', italic, bold });
            }
            bbAdd(D.bbox, x, y);
            continue;
        }

        if (t === '$Comp') {
            const c: SchComp = {
                lib: '', ref: '', val: '', unit: 1, conv: 1, x: 0, y: 0,
                m: [1, 0, 0, -1], fields: [], dnp: false, i: D.comps.length,
            };
            for (i++; i < L.length && L[i].trim() !== '$EndComp'; i++) {
                const st = L[i].trim();
                const w = words(st);
                if (st.startsWith('L ')) { c.lib = w[1]; c.ref = w[2] || ''; }
                else if (st.startsWith('U ')) { c.unit = +w[1] || 1; c.conv = +w[2] || 1; c.tstamp = w[3] || ''; }
                else if (st.startsWith('P ')) { c.x = +w[1] * U; c.y = +w[2] * U; }
                else if (st.startsWith('AR ')) {
                    const m = /Ref="([^"]*)"/.exec(st);
                    if (m && m[1]) c.ref = m[1];
                    const p = /Part="([^"]*)"/.exec(st);
                    if (p) c.unit = +p[1] || c.unit;
                } else if (/^F\s+-?\d/.test(st)) {
                    const n = parseInt(w[1], 10);
                    const vj = w[9] || 'CNN';
                    const f: SchField = {
                        n, t: w[2] || '', rot: w[3] === 'V' ? 90 : 0, x: +w[4] * U, y: +w[5] * U,
                        h: (+w[6] || 50) * U, vis: (w[7] || '0000') !== '0001',
                        hj: (w[8] || 'C') as SchField['hj'], vj: vj[0] as SchField['vj'],
                        italic: vj[1] === 'I', bold: vj[2] === 'B', name: w[10] || '',
                    };
                    if (n === 0) c.ref = f.t; else if (n === 1) c.val = f.t;
                    c.fields.push(f);
                } else if (/^-?\d+\s+-?\d+\s+-?\d+\s+-?\d+$/.test(st)) {
                    const q = nums(st);
                    c.m = [q[0], q[1], q[2], q[3]];
                }
            }
            c.i = D.comps.length;
            D.comps.push(c);
            bbAdd(D.bbox, c.x, c.y);
            continue;
        }

        if (t === '$Sheet') {
            const sh: SchSheet = { x: 0, y: 0, w: 0, h: 0, name: '', file: '', pins: [], i: D.sheets.length };
            for (i++; i < L.length && L[i].trim() !== '$EndSheet'; i++) {
                const st = L[i].trim();
                const w = words(st);
                if (st.startsWith('S ')) { sh.x = +w[1] * U; sh.y = +w[2] * U; sh.w = +w[3] * U; sh.h = +w[4] * U; }
                else if (st.startsWith('F0 ')) sh.name = w[1] || '';
                else if (st.startsWith('F1 ')) sh.file = w[1] || '';
                else if (/^F[2-9]|^F\d\d/.test(st)) {
                    sh.pins.push({
                        t: w[1] || '', shape: w[2] || 'I', side: (w[3] || 'L') as SchSheetPin['side'],
                        x: +w[4] * U, y: +w[5] * U, h: (+w[6] || 60) * U,
                    });
                }
            }
            sh.i = D.sheets.length;
            D.sheets.push(sh);
            bbAdd(D.bbox, sh.x, sh.y); bbAdd(D.bbox, sh.x + sh.w, sh.y + sh.h);
            continue;
        }

        if (t === '$Bitmap') {
            // Embedded bitmaps are skipped: they are hex blobs and add nothing to a schematic read.
            for (i++; i < L.length && L[i].trim() !== '$EndBitmap'; i++) { /* skip */ }
            continue;
        }
    }
    return D;
}

/* ------------------------------------------------------------------- .kicad_sch */

const mmul = (A: number[], B: number[]): [number, number, number, number] =>
    [A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3], A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3]];

/** Placement for the new format: flip y, then rotate, then mirror. */
export function symXform(deg: number, mirror: string): [number, number, number, number] {
    let m: [number, number, number, number] = [1, 0, 0, -1];
    const a = (deg || 0) * Math.PI / 180;
    const c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
    m = mmul([c, s, -s, c], m);
    if (mirror === 'x') m = mmul([1, 0, 0, -1], m);
    else if (mirror === 'y') m = mmul([-1, 0, 0, 1], m);
    return m;
}

/**
 * Sheet-wide KiCad text variables. Symbol fields add their own on top; see
 * `expandVars` for what an unresolved name does.
 */
function schVar(D: SchDoc, name: string): string | undefined {
    switch (name) {
        case 'TITLE': return D.title.title ?? '';
        case 'REVISION': return D.title.rev ?? '';
        case 'ISSUE_DATE': return D.title.date ?? '';
        case 'COMPANY': return D.title.company ?? '';
        case 'PAPER': return D.paper.name;
        case 'FILENAME': return D.name;
        case 'PROJECTNAME': return D.name.replace(/\.[^.]*$/, '');
    }
    const c = /^COMMENT([1-9])$/.exec(name);
    return c ? (D.title.comments?.[+c[1] - 1] ?? '') : undefined;
}

export function parseSchSexpr(root: SNode, fname: string, index: SymbolIndex): SchDoc {
    const D = newDoc(baseName(fname), 'sexpr');
    D.version = N1(root, 'version', 0);

    const pa = kid(root, 'paper');
    if (pa) {
        const nm = String(pa[1] ?? 'A4');
        if (nm === 'User') {
            D.paper = { name: 'User', w: N(pa, 2), h: N(pa, 3) };
        } else {
            const p = PAPER[nm] || PAPER.A4;
            const port = hasAtom(pa, 'portrait');
            D.paper = { name: nm + (port ? ' portrait' : ''), w: port ? p[1] : p[0], h: port ? p[0] : p[1] };
        }
    }
    const tb = kid(root, 'title_block');
    if (tb) {
        for (const k of ['title', 'date', 'rev', 'company'] as const) {
            const c = kid(tb, k);
            if (c) D.title[k] = String(c[1]);
        }
        D.title.comments = kids(tb, 'comment').map(c => String(c[2] ?? '')).filter(Boolean);
    }

    // A .kicad_sch carries the symbols it uses, so it renders without any library file.
    const ls = kid(root, 'lib_symbols');
    if (ls) {
        for (const s of kids(ls, 'symbol')) {
            const sym = parseSymSexpr(s, D.name);
            if (!index.syms.has(sym.name)) symAdd(index, sym.name, sym);
        }
    }

    const seg = (n: SNode, arr: SchSeg[]) => {
        const p = ptsOf(n);
        for (let i = 0; i + 3 < p.length; i += 2) {
            const o: SchSeg = { x1: p[i], y1: p[i + 1], x2: p[i + 2], y2: p[i + 3] };
            arr.push(o);
            bbAdd(D.bbox, o.x1, o.y1); bbAdd(D.bbox, o.x2, o.y2);
        }
    };

    for (let i = 1; i < root.length; i++) {
        const n = root[i];
        if (!isL(n)) continue;
        const k = String(n[0]);
        if (k === 'wire') seg(n, D.wires);
        else if (k === 'bus') seg(n, D.buses);
        else if (k === 'polyline') seg(n, D.notes);
        else if (k === 'junction') {
            const at = AT(n);
            D.junctions.push({ x: at[0], y: at[1], d: N1(n, 'diameter', 0) || 0.9 });
            bbAdd(D.bbox, at[0], at[1]);
        } else if (k === 'no_connect') {
            const at = AT(n);
            D.noconns.push({ x: at[0], y: at[1] });
            bbAdd(D.bbox, at[0], at[1]);
        } else if (k === 'bus_entry') {
            const at = AT(n);
            const sz = XY(n, 'size') || [2.54, 2.54];
            D.entries.push({ x1: at[0], y1: at[1], x2: at[0] + sz[0], y2: at[1] + sz[1], bus: true });
            bbAdd(D.bbox, at[0], at[1]); bbAdd(D.bbox, at[0] + sz[0], at[1] + sz[1]);
        } else if (k === 'label' || k === 'global_label' || k === 'hierarchical_label' || k === 'netclass_flag') {
            const at = AT(n), ef = effectsOf(n);
            D.labels.push({
                k: k === 'label' ? 'local' : k === 'global_label' ? 'global' : 'hier',
                t: String(n[1] ?? ''), x: at[0], y: at[1], rot: at[2], h: ef.h,
                shape: S1(n, 'shape', 'input'), hj: ef.hj, vj: ef.vj, italic: ef.italic, bold: ef.bold,
            });
            bbAdd(D.bbox, at[0], at[1]);
        } else if (k === 'text' || k === 'text_box') {
            const at = AT(n), ef = effectsOf(n);
            D.texts.push({
                t: expandVars(String(n[1] ?? ''), v => schVar(D, v)), x: at[0], y: at[1], rot: at[2], h: ef.h,
                hj: k === 'text_box' ? 'L' : ef.hj, vj: k === 'text_box' ? 'T' : ef.vj,
                italic: ef.italic, bold: ef.bold,
            });
            bbAdd(D.bbox, at[0], at[1]);
        } else if (k === 'symbol') {
            const at = AT(n);
            const mir = kid(n, 'mirror');
            const mirror = mir ? String(mir[1]) : '';
            const c: SchComp = {
                lib: S1(n, 'lib_id', S1(n, 'lib_name', '')), ref: '', val: '',
                unit: N1(n, 'unit', 1), conv: 1, x: at[0], y: at[1], mirror,
                fields: [], dnp: hasAtom(n, 'dnp'), m: symXform(at[2], mirror), i: D.comps.length,
            };
            let fi = 4;
            for (const pr of kids(n, 'property')) {
                const pat = AT(pr), ef = effectsOf(pr);
                const key = String(pr[1] ?? '');
                const idx = key === 'Reference' ? 0 : key === 'Value' ? 1 : key === 'Footprint' ? 2 : key === 'Datasheet' ? 3 : fi++;
                const f: SchField = {
                    n: idx, name: key, t: String(pr[2] ?? ''), x: pat[0], y: pat[1], rot: pat[2], h: ef.h,
                    vis: !ef.hide && !hasAtom(pr, 'hide'), hj: ef.hj, vj: ef.vj, italic: ef.italic, bold: ef.bold,
                };
                if (idx === 0) c.ref = f.t; else if (idx === 1) c.val = f.t;
                c.fields.push(f);
            }
            // Only now are `${REFERENCE}` and `${VALUE}` known: fields are
            // written in file order, and Reference is not always the first.
            const fieldOf = (n0: number) => c.fields.find(x => x.n === n0)?.t ?? '';
            for (const f of c.fields) {
                f.t = expandVars(f.t, v => v === 'REFERENCE' ? c.ref
                    : v === 'VALUE' ? c.val
                        : v === 'FOOTPRINT' ? fieldOf(2)
                            : v === 'DATASHEET' ? fieldOf(3)
                                : schVar(D, v));
            }
            c.i = D.comps.length;
            D.comps.push(c);
            bbAdd(D.bbox, at[0], at[1]);
        } else if (k === 'sheet') {
            const at = AT(n);
            const sz = XY(n, 'size') || [25, 25];
            const sh: SchSheet = { x: at[0], y: at[1], w: sz[0], h: sz[1], name: '', file: '', pins: [], i: D.sheets.length };
            for (const pr of kids(n, 'property')) {
                if (pr[1] === 'Sheetname' || pr[1] === 'Sheet name') sh.name = String(pr[2] ?? '');
                else if (pr[1] === 'Sheetfile' || pr[1] === 'Sheet file') sh.file = String(pr[2] ?? '');
            }
            for (const p of kids(n, 'pin')) {
                const pat = AT(p), ef = effectsOf(p);
                const side: SchSheetPin['side'] = pat[2] === 0 ? 'R' : pat[2] === 90 ? 'T' : pat[2] === 180 ? 'L' : 'B';
                sh.pins.push({
                    t: String(p[1] ?? ''), shape: String(p[2] ?? 'input').charAt(0).toUpperCase(),
                    side, x: pat[0], y: pat[1], h: ef.h,
                });
            }
            sh.i = D.sheets.length;
            D.sheets.push(sh);
            bbAdd(D.bbox, at[0], at[1]); bbAdd(D.bbox, at[0] + sz[0], at[1] + sz[1]);
        }
    }
    return D;
}

export function parseSchematic(src: string, fname: string, index: SymbolIndex): SchDoc {
    if (/EESchema Schematic/.test(src.slice(0, 400))) return parseSchLegacy(src, fname);
    return parseSchSexpr(parseSexpr(src), fname, index);
}

/* --------------------------------------------------------------- shared geometry */

/** Screen position of a symbol-space point placed by component `c`. */
export const XP = (c: SchComp, x: number, y: number): [number, number] =>
    [c.x + c.m[0] * x + c.m[1] * y, c.y + c.m[2] * x + c.m[3] * y];

export const XANG = (c: SchComp): number => Math.round(Math.atan2(-c.m[2], c.m[0]) * 180 / Math.PI);

/** The legacy default matrix (1,0,0,-1) has det = -1, so that counts as "not mirrored". */
export const XMIR = (c: SchComp): boolean => (c.m[0] * c.m[3] - c.m[1] * c.m[2]) > 0;

export function compBB(c: SchComp, sym: KiSymbol | null): BB {
    if (!sym) return [c.x - 3.2, c.y - 3.2, c.x + 3.2, c.y + 3.2];
    const b = symBB(sym, c.unit || 1, c.conv || 1, false);
    const out = bbNew();
    for (const p of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) {
        const q = XP(c, p[0], p[1]);
        bbAdd(out, q[0], q[1]);
    }
    return out;
}

/** Sheet extent: always at least the paper, grown to cover anything drawn off it. */
export function schBBox(D: SchDoc | null): BB | null {
    if (!D) return null;
    if (D.paperless) {
        const f = D.frame;
        if (!f) return bbOk(D.bbox) ? [...D.bbox] as BB : [0, 0, 100, 100];
        const b: BB = [...f] as BB;
        if (bbOk(D.bbox)) {
            b[0] = Math.min(b[0], D.bbox[0]); b[1] = Math.min(b[1], D.bbox[1]);
            b[2] = Math.max(b[2], D.bbox[2]); b[3] = Math.max(b[3], D.bbox[3]);
        }
        return b;
    }
    const b: BB = [0, 0, D.paper.w || 297, D.paper.h || 210];
    if (bbOk(D.bbox)) {
        b[0] = Math.min(b[0], D.bbox[0]);
        b[1] = Math.min(b[1], D.bbox[1]);
        b[2] = Math.max(b[2], D.bbox[2]);
        b[3] = Math.max(b[3], D.bbox[3]);
    }
    return b;
}

export type SchHit =
    | { kind: 'sheet'; sheet: SchSheet; bb: BB }
    | { kind: 'comp'; comp: SchComp; sym: KiSymbol | null; bb: BB }
    | { kind: 'label'; text: string; bb: BB };

export function schHit(D: SchDoc, index: SymbolIndex, x: number, y: number, tol: number): SchHit | null {
    for (const sh of D.sheets) {
        if (x >= sh.x && x <= sh.x + sh.w && y >= sh.y && y <= sh.y + sh.h) {
            return { kind: 'sheet', sheet: sh, bb: [sh.x, sh.y, sh.x + sh.w, sh.y + sh.h] };
        }
    }
    let best: SchHit | null = null;
    let bd = Infinity;
    for (const c of D.comps) {
        const sym = symFind(index, c.lib);
        const b = compBB(c, sym);
        if (x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol) {
            const d = Math.hypot((b[0] + b[2]) / 2 - x, (b[1] + b[3]) / 2 - y);
            if (d < bd) { bd = d; best = { kind: 'comp', comp: c, sym, bb: b }; }
        }
    }
    if (best) return best;
    for (const l of D.labels) {
        if (Math.hypot(l.x - x, l.y - y) < tol * 2) {
            return { kind: 'label', text: l.t, bb: [l.x - 1, l.y - 1, l.x + 1, l.y + 1] };
        }
    }
    return null;
}

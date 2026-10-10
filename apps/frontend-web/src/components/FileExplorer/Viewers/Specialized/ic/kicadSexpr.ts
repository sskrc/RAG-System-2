// KiCad S-expression reader and the geometry helpers shared by the board,
// schematic and symbol parsers. Ported from the reference single-file viewer in
// `viewer/viewer_template.html`.
//
// Quoted strings and bare symbols are both kept as plain strings — KiCad never
// needs to tell them apart, and doing so would double every accessor below.

export type SExpr = string | SExpr[];
export type SNode = SExpr[];

/** 1 mil in mm. Legacy (KiCad 4/5 eeschema) files are dimensioned in mils. */
export const MIL = 0.0254;

export const isL = (x: SExpr | undefined | null): x is SNode => Array.isArray(x);

export function parseSexpr(src: string): SNode {
    const n = src.length;
    let i = 0;
    const root: SNode = [];
    const stack: SNode[] = [root];
    let cur: SNode = root;
    while (i < n) {
        const c = src.charCodeAt(i);
        if (c === 40 /* ( */) {
            const a: SNode = [];
            cur.push(a);
            stack.push(a);
            cur = a;
            i++;
        } else if (c === 41 /* ) */) {
            if (stack.length > 1) stack.pop();
            cur = stack[stack.length - 1];
            i++;
        } else if (c <= 32) {
            i++;
        } else if (c === 34 /* " */) {
            let j = i + 1;
            let hasEsc = false;
            while (j < n) {
                const d = src.charCodeAt(j);
                if (d === 92) { hasEsc = true; j += 2; continue; }
                if (d === 34) break;
                j++;
            }
            let s = src.slice(i + 1, j);
            if (hasEsc) s = s.replace(/\\(.)/g, (_m, e: string) => (e === 'n' ? '\n' : e === 't' ? '\t' : e));
            cur.push(s);
            i = j + 1;
        } else {
            let j = i + 1;
            while (j < n) {
                const d = src.charCodeAt(j);
                if (d <= 32 || d === 40 || d === 41 || d === 34) break;
                j++;
            }
            cur.push(src.slice(i, j));
            i = j;
        }
    }
    return (root[0] as SNode) || [];
}

/** First child list tagged `k`. */
export function kid(n: SNode | null | undefined, k: string): SNode | null {
    if (!n) return null;
    for (let i = 1; i < n.length; i++) {
        const c = n[i];
        if (isL(c) && c[0] === k) return c;
    }
    return null;
}

/** Every child list tagged `k`. */
export function kids(n: SNode | null | undefined, k: string): SNode[] {
    const r: SNode[] = [];
    if (!n) return r;
    for (let i = 1; i < n.length; i++) {
        const c = n[i];
        if (isL(c) && c[0] === k) r.push(c);
    }
    return r;
}

/** `hide` is written both as a bare atom (KiCad 6) and as `(hide yes)` (KiCad 7+). */
export function hasAtom(n: SNode | null | undefined, a: string): boolean {
    if (!n) return false;
    for (let i = 1; i < n.length; i++) {
        const c = n[i];
        if (c === a) return true;
        if (isL(c) && c[0] === a && (c.length === 1 || c[1] === 'yes' || c[1] === 'true')) return true;
    }
    return false;
}

/** Positional number: `N(node, 1)` is the first argument. */
export function N(n: SNode | null | undefined, i: number): number {
    if (!n || n[i] === undefined) return NaN;
    return parseFloat(String(n[i]));
}

/** Number from a tagged child, e.g. `(width 0.15)`. */
export function N1(n: SNode | null | undefined, k: string, def: number): number {
    const c = kid(n, k);
    const v = c ? parseFloat(String(c[1])) : NaN;
    return Number.isNaN(v) ? def : v;
}

/** String from a tagged child, e.g. `(descr "…")`. */
export function S1(n: SNode | null | undefined, k: string, def: string): string {
    const c = kid(n, k);
    return c && c[1] !== undefined ? String(c[1]) : def;
}

export function XY(n: SNode | null | undefined, k?: string): [number, number] | null {
    const c = k ? kid(n, k) : n;
    return c ? [N(c, 1), N(c, 2)] : null;
}

/** `(at x y [rot])`. The 4th element says whether an explicit rotation was given. */
export function AT(n: SNode | null | undefined): [number, number, number, boolean] {
    const a = kid(n, 'at');
    if (!a) return [0, 0, 0, false];
    const r = parseFloat(String(a[3]));
    return [N(a, 1), N(a, 2), Number.isNaN(r) ? 0 : r, a[3] !== undefined];
}

export function strokeW(n: SNode | null | undefined, def: number): number {
    const s = kid(n, 'stroke');
    if (s) {
        const w = kid(s, 'width');
        if (w && Number.isFinite(N(w, 1))) return N(w, 1);
    }
    const w = kid(n, 'width');
    return w && Number.isFinite(N(w, 1)) ? N(w, 1) : def;
}

export const layerOf = (n: SNode | null | undefined): string | null => {
    const l = kid(n, 'layer');
    return l ? String(l[1]) : null;
};

export const layerList = (n: SNode | null | undefined): string[] => {
    const l = kid(n, 'layers');
    return l ? l.slice(1).filter(x => !isL(x)).map(String) : [];
};

export type FillMode = 'none' | 'solid' | 'outline' | 'background' | 'color' | 'yes';

export function fillOf(n: SNode | null | undefined): FillMode {
    const f = kid(n, 'fill');
    if (f) {
        const a = f[1];
        if (a === 'solid' || a === 'yes' || a === 'background' || a === 'outline') return a as FillMode;
        const t = kid(f, 'type');
        if (t) return t[1] === 'none' ? 'none' : (String(t[1]) as FillMode);
        return 'none';
    }
    return 'none';
}

export interface TextEffects {
    h: number;
    w: number;
    thick: number;
    bold: boolean;
    italic: boolean;
    hj: 'L' | 'C' | 'R';
    vj: 'T' | 'C' | 'B';
    mirror: boolean;
    hide: boolean;
}

export function effectsOf(n: SNode): TextEffects {
    const e = kid(n, 'effects') || n;
    const f = kid(e, 'font');
    const sz = f ? XY(f, 'size') : null;
    const r: TextEffects = {
        h: sz ? sz[0] : 1.27,
        w: sz ? (sz[1] || sz[0]) : 1.27,
        thick: f ? N1(f, 'thickness', 0) : 0,
        bold: f ? hasAtom(f, 'bold') : false,
        italic: f ? hasAtom(f, 'italic') : false,
        hj: 'C', vj: 'C', mirror: false,
        hide: hasAtom(n, 'hide') || (e !== n && hasAtom(e, 'hide')),
    };
    const j = kid(e, 'justify');
    if (j) {
        for (const a of j.slice(1)) {
            if (a === 'left') r.hj = 'L';
            else if (a === 'right') r.hj = 'R';
            else if (a === 'top') r.vj = 'T';
            else if (a === 'bottom') r.vj = 'B';
            else if (a === 'mirror') r.mirror = true;
        }
    }
    return r;
}

/**
 * KiCad text variables.
 *
 * `${REFERENCE}`, `${TITLE}` and friends are stored unexpanded in the file and
 * resolved when the text is drawn. `look` returns the value for an upper-cased
 * name, or undefined to leave the reference as written — which is what KiCad
 * itself shows for a variable it cannot resolve (a user-defined one lives in
 * the `.kicad_pro`, which the viewer does not have when it opens a board).
 */
export function expandVars(text: string, look: (name: string) => string | undefined): string {
    if (!text.includes('${')) return text;
    // A value is the raw string of the title block, and may hold references of
    // its own: with k of them each pass multiplies the length by about k, and
    // four passes made one text tens of megabytes (SD-33). The result may not
    // grow past this much beyond the text as written; when it would, the text
    // is shown as written, which is what KiCad does with a reference it cannot
    // resolve.
    const limit = text.length + MAX_EXPANSION_GROWTH;
    let out = text;
    // A value may itself hold a variable; bounded so a self-reference cannot spin.
    for (let pass = 0; pass < 4; pass++) {
        let hit = false;
        let len = out.length;
        let over = false;
        const next = out.replace(/\$\{([^{}]*)\}/g, (m, name: string) => {
            if (over) return m;
            const v = look(name.trim().toUpperCase());
            if (v === undefined) return m;
            len += v.length - m.length;
            if (len > limit) { over = true; return m; }
            hit = true;
            return v;
        });
        if (over) return text;
        out = next;
        if (!hit) break;
    }
    return out;
}

/** How many characters the variables of one text may add to it, over all passes. */
export const MAX_EXPANSION_GROWTH = 16384;

export interface Arc {
    cx: number;
    cy: number;
    r: number;
    a0: number;
    sweep: number;
}

/** Three points on the arc → centre/radius/start/sweep in canvas angle space. */
export function arc3(sx: number, sy: number, mx: number, my: number, ex: number, ey: number): Arc | null {
    const d = 2 * (sx * (my - ey) + mx * (ey - sy) + ex * (sy - my));
    if (Math.abs(d) < 1e-12) return null;
    const s2 = sx * sx + sy * sy, m2 = mx * mx + my * my, e2 = ex * ex + ey * ey;
    const cx = (s2 * (my - ey) + m2 * (ey - sy) + e2 * (sy - my)) / d;
    const cy = (s2 * (ex - mx) + m2 * (sx - ex) + e2 * (mx - sx)) / d;
    const r = Math.hypot(sx - cx, sy - cy);
    const a0 = Math.atan2(sy - cy, sx - cx);
    const a1 = Math.atan2(ey - cy, ex - cx);
    const am = Math.atan2(my - cy, mx - cx);
    const T = 2 * Math.PI;
    const nrm = (a: number) => ((a % T) + T) % T;
    let sweep = nrm(a1 - a0);
    if (!(nrm(am - a0) < sweep)) sweep = sweep - T;
    return { cx, cy, r, a0, sweep };
}

/** Centre + start point + sweep angle (the KiCad 5 `(gr_arc (start …) (angle …))` form). */
export const arcCSA = (cx: number, cy: number, sx: number, sy: number, deg: number): Arc => ({
    cx, cy,
    r: Math.hypot(sx - cx, sy - cy),
    a0: Math.atan2(sy - cy, sx - cx),
    sweep: -deg * Math.PI / 180,
});

/** `(pts …)` → flat number array; embedded `(arc …)` elements are flattened to polylines. */
export function ptsOf(n: SNode | null | undefined, k: string | null = 'pts'): number[] {
    const p = k ? kid(n, k) : (n as SNode | null);
    const r: number[] = [];
    if (!p) return r;
    for (let i = 1; i < p.length; i++) {
        const c = p[i];
        if (!isL(c)) continue;
        if (c[0] === 'xy') {
            r.push(N(c, 1), N(c, 2));
        } else if (c[0] === 'arc') {
            const s = XY(c, 'start'), m = XY(c, 'mid'), e = XY(c, 'end');
            if (!s || !e) continue;
            const A = m ? arc3(s[0], s[1], m[0], m[1], e[0], e[1]) : null;
            if (!A) { r.push(s[0], s[1], e[0], e[1]); continue; }
            const seg = Math.max(4, Math.ceil(Math.abs(A.sweep) / (Math.PI / 16)));
            for (let q = 0; q <= seg; q++) {
                const a = A.a0 + A.sweep * q / seg;
                r.push(A.cx + A.r * Math.cos(a), A.cy + A.r * Math.sin(a));
            }
        }
    }
    return r;
}

/** KiCad rotation: file coordinates are y-down but angles read counter-clockwise on screen. */
export function rot(x: number, y: number, deg: number): [number, number] {
    if (!deg) return [x, y];
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [x * c + y * s, -x * s + y * c];
}

export type BB = [number, number, number, number];

export const bbNew = (): BB => [Infinity, Infinity, -Infinity, -Infinity];
export const bbOk = (b: BB | null | undefined): b is BB =>
    !!b && Number.isFinite(b[0]) && Number.isFinite(b[1]) && Number.isFinite(b[2]) && Number.isFinite(b[3]);
export const bbPad = (b: BB, m: number): BB => [b[0] - m, b[1] - m, b[2] + m, b[3] + m];

export function bbAdd(b: BB, x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
}

export const baseName = (p: string): string => String(p).split(/[\\/]/).pop() || '';
export const extOf = (n: string): string => {
    const b = baseName(n);
    const i = b.lastIndexOf('.');
    return i < 0 ? '' : b.slice(i + 1).toLowerCase();
};
export const fmt = (x: number, d = 3): string => (Number.isFinite(x) ? (+x).toFixed(d) : '-');

/** Split a line into words, treating a quoted run as one word (legacy formats). */
export function words(l: string): string[] {
    const r: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(l))) r.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]);
    return r;
}

/** Write an S-expression back out (used to re-read a board footprint on its own). */
export function formatSexpr(n: SExpr): string {
    if (!isL(n)) {
        const s = String(n);
        if (s === '') return '""';
        return /[\s()"]/.test(s) ? '"' + s.replace(/([\\"])/g, '\\$1') + '"' : s;
    }
    return '(' + n.map(formatSexpr).join(' ') + ')';
}

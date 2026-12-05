/**
 * The one 2D drawing every structure-diagram format lands in.
 *
 * CDXML and MRV carry the page the chemist drew (coordinates, wedges,
 * arrows, captions); RXN is a set of molfiles; SMILES and InChI carry no
 * picture at all and get one from `layout.ts`. All of them become a
 * `Drawing`, and `prepareDrawing` finishes it the same way: aromatic bonds
 * become alternating double bonds, a heteroatom learns how many hydrogens to
 * write (`NH2`, `OH`), and the page is scaled so a bond is `BOND` units long,
 * which is what the renderer's sizes are written against.
 */

/** Bond length after `prepareDrawing`; the renderer's font and line sizes follow from it. */
export const BOND = 40;

export type BondStyle = 'plain' | 'wedge' | 'hash' | 'bold' | 'wavy' | 'dash';

export interface DAtom {
    x: number;
    y: number;
    /** Element symbol; "*" for an R group or any other label that is not an element. */
    el: string;
    charge: number;
    /** Hydrogens when the file states them (a SMILES bracket atom); otherwise they follow from the valence. */
    hs?: number;
    /** The label the file draws ("NH2", "OAc", "R1"); absent for a plain vertex. */
    label?: string;
}

export interface DBond {
    a: number;
    b: number;
    /** 1, 2, 3, or 1.5 for an aromatic bond that has not been resolved yet. */
    order: number;
    /** `wedge` and `hash` are narrow at `a` and wide at `b`. */
    style: BondStyle;
}

export interface DArrow {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    /** A head at the start too (equilibrium / resonance arrows). */
    headStart?: boolean;
}

export interface DText {
    x: number;
    y: number;
    lines: string[];
}

export interface Drawing {
    atoms: DAtom[];
    bonds: DBond[];
    arrows: DArrow[];
    texts: DText[];
    /** The page's own bond length, when the file says (CDXML `BondLength`). */
    bondLength?: number;
}

/** A drawn atom after `prepareDrawing`. */
export interface PreparedAtom extends DAtom {
    /** What is written at the atom; null for a plain carbon vertex. */
    text: string | null;
    /** Hydrogens are written before the symbol (`H2N`), because the bonds leave to the right. */
    rtl: boolean;
    /** Implicit hydrogens. */
    h: number;
}

export interface PreparedDrawing {
    atoms: PreparedAtom[];
    bonds: DBond[];
    arrows: DArrow[];
    texts: DText[];
    width: number;
    height: number;
    /** The left / top edge of the page in drawing units. */
    minX: number;
    minY: number;
    formula: string;
}

export const emptyDrawing = (): Drawing => ({ atoms: [], bonds: [], arrows: [], texts: [] });

// ───────────── valence ─────────────

const VALENCES: Record<string, number[]> = Object.assign(Object.create(null) as Record<string, number[]>, {
    H: [1], B: [3], C: [4], N: [3, 5], O: [2], F: [1], Si: [4], P: [3, 5], S: [2, 4, 6], Cl: [1, 3, 5, 7],
    Br: [1, 3, 5], I: [1, 3, 5, 7], Se: [2, 4, 6], As: [3, 5], Te: [2, 4, 6], At: [1],
});

const GROUP_13 = new Set(['B']);
const GROUP_14 = new Set(['C', 'Si']);

/** The valences an element may have at this charge (N+ is four-valent like C, B- too). */
function valencesOf(el: string, charge: number): number[] | null {
    const base = VALENCES[el];
    if (!base) return null;
    if (GROUP_14.has(el)) return base.map(v => v - Math.abs(charge));
    if (GROUP_13.has(el)) return base.map(v => v - charge);
    return base.map(v => v + charge);
}

/** Smallest allowed valence that holds `used` bonds; the largest when none does. */
export function targetValence(el: string, charge: number, used: number): number | null {
    const list = valencesOf(el, charge);
    if (!list) return null;
    for (const v of list) if (v >= used) return v;
    return list[list.length - 1];
}

/** Aromatic atoms that still need a double bond, given how much of their valence is used. */
function needsPi(el: string, charge: number, hs: number | undefined, used: number): boolean {
    const target = targetValence(el, charge, used + (hs ?? 0));
    return target !== null && target - used - (hs ?? 0) >= 1;
}

/**
 * Raises bond orders so each atom's `deficit` is met: a double bond per pair
 * of needy neighbours (`optional` atoms need not be met). Returns the extra order per edge, or null when no
 * assignment exists (or the search ran past its budget).
 */
export function saturate(
    deficit: readonly number[], edges: readonly (readonly [number, number])[], maxExtra = 2, optional?: readonly boolean[],
): number[] | null {
    const d = [...deficit];
    const extra = edges.map(() => 0);
    const incident: number[][] = d.map(() => []);
    edges.forEach(([a, b], e) => { incident[a].push(e); incident[b].push(e); });
    let budget = 60000;
    const solve = (from: number): boolean => {
        let i = from;
        // An optional atom (a mobile-hydrogen site) may stay unsatisfied.
        while (i < d.length && (d[i] <= 0 || optional?.[i])) i++;
        if (i >= d.length) return true;
        if (--budget < 0) return false;
        for (const e of incident[i]) {
            const j = edges[e][0] === i ? edges[e][1] : edges[e][0];
            if (j === i || d[j] <= 0 || extra[e] >= maxExtra) continue;
            extra[e]++; d[i]--; d[j]--;
            if (solve(i)) return true;
            extra[e]--; d[i]++; d[j]++;
        }
        return false;
    };
    return solve(0) ? extra : null;
}

// ───────────── formula ─────────────

/** Hill order: C, H, then alphabetical; alphabetical throughout when there is no carbon. */
function hillFormula(counts: ReadonlyMap<string, number>): string {
    const els = [...counts.keys()].filter(e => (counts.get(e) ?? 0) > 0);
    const hasC = counts.has('C');
    els.sort((a, b) => {
        if (hasC) {
            if (a === 'C') return -1;
            if (b === 'C') return 1;
            if (a === 'H') return -1;
            if (b === 'H') return 1;
        }
        return a < b ? -1 : a > b ? 1 : 0;
    });
    return els.map(e => `${e}${counts.get(e) === 1 ? '' : counts.get(e)}`).join('');
}

// ───────────── prepare ─────────────

const median = (xs: number[]): number => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length === 0 ? 0 : s[Math.floor(s.length / 2)];
};

/** Resolve aromatic (1.5) bonds into alternating single / double bonds where a Kekulé structure exists. */
function kekulize(atoms: readonly DAtom[], bonds: DBond[]): DBond[] {
    const arom = bonds.filter(b => b.order === 1.5);
    if (arom.length === 0) return bonds;
    const used = atoms.map(() => 0);
    for (const b of bonds) {
        const o = b.order === 1.5 ? 1 : b.order;
        used[b.a] += o;
        used[b.b] += o;
    }
    const inRing = new Set<number>();
    for (const b of arom) { inRing.add(b.a); inRing.add(b.b); }
    const deficit = atoms.map((a, i) => (inRing.has(i) && needsPi(a.el, a.charge, a.hs, used[i]) ? 1 : 0));
    const extra = saturate(deficit, arom.map(b => [b.a, b.b] as const), 1);
    if (!extra) return bonds;
    let k = 0;
    return bonds.map(b => (b.order === 1.5 ? { ...b, order: 1 + extra[k++] } : b));
}

/** Half the atom label's footprint in the drawing; bonds stop short of a label by this much. */
export const LABEL_RADIUS = BOND * 0.3;

export function prepareDrawing(raw: Drawing): PreparedDrawing {
    const bonds = kekulize(raw.atoms, raw.bonds);
    const scaleBy = (() => {
        const lengths = bonds
            .map(b => Math.hypot(raw.atoms[b.a].x - raw.atoms[b.b].x, raw.atoms[b.a].y - raw.atoms[b.b].y))
            .filter(l => l > 0);
        const bl = raw.bondLength ?? median(lengths);
        return bl > 0 ? BOND / bl : 1;
    })();
    const used = raw.atoms.map(() => 0);
    const mean: [number, number][] = raw.atoms.map(() => [0, 0]);
    const degree = raw.atoms.map(() => 0);
    for (const b of bonds) {
        used[b.a] += b.order;
        used[b.b] += b.order;
        const A = raw.atoms[b.a], B = raw.atoms[b.b];
        mean[b.a][0] += B.x - A.x; mean[b.b][0] += A.x - B.x;
        degree[b.a]++; degree[b.b]++;
    }
    const counts = new Map<string, number>();
    const add = (el: string, n: number) => counts.set(el, (counts.get(el) ?? 0) + n);
    const atoms: PreparedAtom[] = raw.atoms.map((a, i) => {
        const el = a.el;
        const target = a.hs === undefined ? targetValence(el, a.charge, used[i]) : null;
        const h = a.hs ?? (target === null ? 0 : Math.max(0, Math.round(target - used[i])));
        let text: string | null = null;
        let rtl = false;
        if (a.label !== undefined && a.label.trim() !== '') text = a.label.trim();
        else if (el === '*') text = '*';
        else if (el !== 'C' || a.charge !== 0 || degree[i] === 0) {
            const hPart = h === 0 ? '' : h === 1 ? 'H' : `H${h}`;
            // Bonds leaving to the right: write the hydrogens on the left, as a chemist does.
            rtl = h > 0 && mean[i][0] > 0 && el !== 'H';
            text = rtl ? `${hPart}${el}` : `${el}${hPart}`;
        }
        if (el !== '*') { add(el, 1); if (h > 0) add('H', h); }
        return { ...a, x: a.x * scaleBy, y: a.y * scaleBy, text, rtl, h };
    });
    const arrows = raw.arrows.map(r => ({ ...r, x1: r.x1 * scaleBy, y1: r.y1 * scaleBy, x2: r.x2 * scaleBy, y2: r.y2 * scaleBy }));
    const texts = raw.texts.map(t => ({ ...t, x: t.x * scaleBy, y: t.y * scaleBy }));
    const xs: number[] = [], ys: number[] = [];
    for (const a of atoms) { xs.push(a.x); ys.push(a.y); }
    for (const r of arrows) { xs.push(r.x1, r.x2); ys.push(r.y1, r.y2); }
    for (const t of texts) {
        xs.push(t.x, t.x + Math.max(...t.lines.map(l => l.length), 1) * BOND * 0.3);
        ys.push(t.y - BOND * 0.4, t.y + t.lines.length * BOND * 0.5);
    }
    const finite = (v: number) => Number.isFinite(v);
    const fx = xs.filter(finite), fy = ys.filter(finite);
    const minX = fx.length ? Math.min(...fx) : 0, maxX = fx.length ? Math.max(...fx) : 1;
    const minY = fy.length ? Math.min(...fy) : 0, maxY = fy.length ? Math.max(...fy) : 1;
    return {
        atoms, bonds, arrows, texts, minX, minY, width: maxX - minX, height: maxY - minY,
        formula: atoms.some(a => a.el !== '*') ? hillFormula(counts) : '',
    };
}

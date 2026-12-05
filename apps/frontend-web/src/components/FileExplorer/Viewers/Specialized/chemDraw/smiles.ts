/**
 * SMILES, read into an atom-and-bond graph (no coordinates; `layout.ts` gives
 * those). Organic-subset atoms, bracket atoms (isotope, hydrogens, charge),
 * all bond symbols, branches, ring closures (`1`, `%12`) and `.`.
 * Stereo marks (`@`, `/`, `\`) are accepted and ignored: the picture is the
 * constitution, not the configuration.
 */
import { normalizeElement } from '../molecule/elements';

export interface Graph {
    el: string[];
    charge: number[];
    /** Hydrogens when written (bracket atoms), else undefined. */
    hs: (number | undefined)[];
    arom: boolean[];
    bonds: { a: number; b: number; order: number }[];
}

export const newGraph = (): Graph => ({ el: [], charge: [], hs: [], arom: [], bonds: [] });

const ORGANIC = new Set(['B', 'C', 'N', 'O', 'P', 'S', 'F', 'Cl', 'Br', 'I']);
const AROMATIC = new Set(['b', 'c', 'n', 'o', 'p', 's', 'se', 'as']);
const MAX_ATOMS = 20000;

const BRACKET = /^\[(\d+)?(\*|[A-Z][a-z]?|se|as|[bcnops])(@{1,2}(?:TH|AL|SP|TB|OH)?\d*)?(H\d*)?([+-]+\d*|[+-]\d*)?(?::(\d+))?\]/;

function chargeOf(s: string | undefined): number {
    if (!s) return 0;
    const sign = s[0] === '+' ? 1 : -1;
    const digits = s.slice(1);
    if (/^\d+$/.test(digits)) return sign * Number.parseInt(digits, 10);
    return sign * s.length;
}

/** True when `a`-`b` lies on a cycle: still connected without it. */
function inCycle(adj: number[][], a: number, b: number): boolean {
    const seen = new Set<number>([a]);
    const stack = [a];
    while (stack.length) {
        const v = stack.pop()!;
        for (const w of adj[v]) {
            if ((v === a && w === b) || (v === b && w === a)) continue;
            if (w === b) return true;
            if (!seen.has(w)) { seen.add(w); stack.push(w); }
        }
    }
    return false;
}

export function parseSmiles(input: string): Graph {
    const s = input.trim().split(/\s+/)[0] ?? '';
    const g = newGraph();
    const open = new Map<number, { atom: number; order: number | null }>();
    const stack: number[] = [];
    let prev = -1;
    let pending: number | null = null;
    const addAtom = (el: string, charge: number, hs: number | undefined, arom: boolean) => {
        if (g.el.length >= MAX_ATOMS) throw new Error('too many atoms');
        const i = g.el.length;
        g.el.push(el); g.charge.push(charge); g.hs.push(hs); g.arom.push(arom);
        if (prev >= 0) {
            const order = pending ?? (g.arom[prev] && arom ? 1.5 : 1);
            g.bonds.push({ a: prev, b: i, order });
        }
        pending = null;
        prev = i;
    };
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === '[') {
            const m = BRACKET.exec(s.substring(i));
            if (!m) throw new Error(`bad atom at ${i + 1}`);
            const arom = /^[a-z]/.test(m[2]);
            const sym = m[2] === '*' ? '*' : normalizeElement(m[2]);
            if (!sym) throw new Error(`unknown element ${m[2]}`);
            const hs = m[4] ? (m[4].length > 1 ? Number.parseInt(m[4].slice(1), 10) : 1) : 0;
            addAtom(sym, chargeOf(m[5]), hs, arom);
            i += m[0].length;
        } else if (/[A-Za-z*]/.test(c)) {
            let tok = c;
            if ((c === 'C' && s[i + 1] === 'l') || (c === 'B' && s[i + 1] === 'r')) tok = c + s[i + 1];
            else if ((c === 's' && s[i + 1] === 'e') || (c === 'a' && s[i + 1] === 's')) tok = c + s[i + 1];
            if (tok === '*') addAtom('*', 0, undefined, false);
            else if (ORGANIC.has(tok)) addAtom(tok, 0, undefined, false);
            else if (AROMATIC.has(tok)) addAtom(normalizeElement(tok), 0, undefined, true);
            else throw new Error(`unknown atom ${tok}`);
            i += tok.length;
        } else if (c === '(') { if (prev < 0) throw new Error('branch before an atom'); stack.push(prev); i++; }
        else if (c === ')') { const p = stack.pop(); if (p === undefined) throw new Error('unbalanced )'); prev = p; i++; }
        else if (c === '.') { prev = -1; pending = null; i++; }
        else if (c === '-' || c === '/' || c === '\\') { pending = 1; i++; }
        else if (c === '=') { pending = 2; i++; }
        else if (c === '#') { pending = 3; i++; }
        else if (c === '$') { pending = 4; i++; }
        else if (c === ':') { pending = 1.5; i++; }
        else if (/\d/.test(c) || c === '%') {
            let n: number;
            if (c === '%') {
                const m = /^%(\d\d)/.exec(s.substring(i));
                if (!m) throw new Error('bad ring number');
                n = Number.parseInt(m[1], 10);
                i += 3;
            } else { n = Number.parseInt(c, 10); i++; }
            if (prev < 0) throw new Error('ring bond before an atom');
            const o = open.get(n);
            if (o) {
                open.delete(n);
                const order = pending ?? o.order ?? (g.arom[prev] && g.arom[o.atom] ? 1.5 : 1);
                if (o.atom !== prev) g.bonds.push({ a: o.atom, b: prev, order });
            } else open.set(n, { atom: prev, order: pending });
            pending = null;
        } else throw new Error(`unexpected "${c}" at ${i + 1}`);
    }
    if (g.el.length === 0) throw new Error('no atoms');
    // An aromatic-looking bond that is not in a ring (biphenyl's link) is a single bond.
    const adj: number[][] = g.el.map(() => []);
    for (const b of g.bonds) { adj[b.a].push(b.b); adj[b.b].push(b.a); }
    if (g.el.length <= 600) {
        for (const b of g.bonds) if (b.order === 1.5 && !inCycle(adj, b.a, b.b)) b.order = 1;
    }
    return g;
}


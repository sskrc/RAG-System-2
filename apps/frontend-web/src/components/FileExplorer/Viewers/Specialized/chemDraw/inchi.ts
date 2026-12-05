/**
 * InChI: the formula and the layers it names, and (when it is one component)
 * the skeleton its connection layer `/c` describes. InChI writes no bond
 * orders, so they are recovered from the hydrogen layer `/h` by the valence
 * of each atom; where that is ambiguous the bonds stay single.
 */
import { normalizeElement } from '../molecule/elements';
import { newGraph, type Graph } from './smiles';
import { saturate, targetValence } from './model';

export interface InchiInfo {
    version: string;
    formula: string;
    layers: [string, string][];
    /** Absent for mixtures, or when the connection layer does not parse. */
    graph: Graph | null;
}

const LAYER_NAMES = new Set(['c', 'h', 'q', 'p', 'b', 't', 'm', 's', 'i', 'f', 'r']);

function connect(c: string, count: number): [number, number][] | null {
    const bonds: [number, number][] = [];
    const stack: (number | null)[] = [];
    let cur: number | null = null;
    for (const tok of c.match(/\d+|[-(),;]/g) ?? []) {
        if (/^\d+$/.test(tok)) {
            const n = Number.parseInt(tok, 10);
            if (n < 1 || n > count) return null;
            if (cur !== null) bonds.push([cur, n - 1]);
            cur = n - 1;
        } else if (tok === '(') stack.push(cur);
        else if (tok === ')') { if (stack.length === 0) return null; cur = stack.pop() ?? null; }
        else if (tok === ',') cur = stack.length ? stack[stack.length - 1] : null;
        else if (tok === ';') return null;
    }
    return bonds;
}

/** `/h` layer: atoms (1-based) with a fixed hydrogen count, and the atoms of mobile-H groups. */
function hydrogens(h: string, count: number): { hs: (number | undefined)[]; mobile: boolean[] } {
    const hs: (number | undefined)[] = new Array(count).fill(0);
    const mobile = new Array<boolean>(count).fill(false);
    for (const group of h.match(/\([^)]*\)/g) ?? []) {
        for (const tok of group.slice(1, -1).split(',')) {
            const m = /^(\d+)(?:-(\d+))?$/.exec(tok);
            if (!m) continue;
            const a = Number.parseInt(m[1], 10), b = m[2] ? Number.parseInt(m[2], 10) : a;
            for (let k = a; k <= b && k <= count; k++) { mobile[k - 1] = true; hs[k - 1] = undefined; }
        }
    }
    let acc: [number, number][] = [];
    for (const tok of h.replace(/\([^)]*\)/g, '').split(',')) {
        const m = /^(\d+)(?:-(\d+))?(?:H(\d*))?$/.exec(tok);
        if (!m) continue;
        const a = Number.parseInt(m[1], 10), b = m[2] ? Number.parseInt(m[2], 10) : a;
        acc.push([a, b]);
        if (m[3] !== undefined) {
            const n = m[3] === '' ? 1 : Number.parseInt(m[3], 10);
            for (const [lo, hi] of acc) for (let k = lo; k <= hi && k <= count; k++) hs[k - 1] = n;
            acc = [];
        }
    }
    return { hs, mobile };
}

function buildGraph(formula: string, layers: [string, string][]): Graph | null {
    if (formula.includes('.') || /^\d/.test(formula)) return null;
    const c = layers.find(l => l[0] === 'c')?.[1];
    if (!c) return null;
    const g = newGraph();
    for (const m of formula.matchAll(/([A-Z][a-z]?)(\d*)/g)) {
        if (m[1] === 'H') continue;
        const el = normalizeElement(m[1]);
        const n = m[2] === '' ? 1 : Number.parseInt(m[2], 10);
        if (!el || g.el.length + n > 5000) return null;
        for (let k = 0; k < n; k++) { g.el.push(el); g.charge.push(0); g.hs.push(0); g.arom.push(false); }
    }
    const edges = connect(c, g.el.length);
    if (!edges || g.el.length === 0) return null;
    const hLayer = layers.find(l => l[0] === 'h')?.[1] ?? '';
    const { hs, mobile } = hydrogens(hLayer, g.el.length);
    g.hs = hs;
    const deg = g.el.map(() => 0);
    for (const [a, b] of edges) { deg[a]++; deg[b]++; }
    const deficit = g.el.map((el, i) => {
        const used = deg[i] + (hs[i] ?? 0);
        const target = targetValence(el, 0, used);
        return target === null ? 0 : Math.max(0, target - used);
    });
    const seen = new Set<string>();
    const unique = edges.filter(([a, b]) => { const k = a < b ? `${a},${b}` : `${b},${a}`; return !seen.has(k) && a !== b && seen.add(k); });
    const extra = saturate(deficit, unique, 2, mobile);
    unique.forEach(([a, b], i) => g.bonds.push({ a, b, order: 1 + (extra?.[i] ?? 0) }));
    return g;
}

export function parseInchi(input: string): InchiInfo {
    const parts = input.trim().split('/');
    const head = /^InChI=(\d+[A-Za-z]*)$/.exec(parts[0] ?? '');
    if (!head) throw new Error('not an InChI');
    const formula = parts[1] ?? '';
    const layers: [string, string][] = [];
    for (const p of parts.slice(2)) {
        if (p && LAYER_NAMES.has(p[0])) layers.push([p[0], p.slice(1)]);
    }
    let graph: Graph | null = null;
    try { graph = buildGraph(formula, layers); } catch { graph = null; }
    return { version: head[1], formula, layers, graph };
}

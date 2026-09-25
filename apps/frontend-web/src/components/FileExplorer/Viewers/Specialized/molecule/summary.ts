/**
 * What the panel says about a structure: the Hill formula, chains, residue
 * counts, which colour schemes make sense for it.
 */
import type { Atom } from './model';
import { isPolymerResidue, isWater } from './elements';

/**
 * Hill order: C first, then H, then the rest alphabetically; with no carbon
 * everything (H included) is alphabetical.
 */
export function hillFormula(atoms: readonly Pick<Atom, 'el'>[]): [string, number][] {
    const counts = new Map<string, number>();
    for (const a of atoms) {
        if (a.el === 'X') continue;
        counts.set(a.el, (counts.get(a.el) ?? 0) + 1);
    }
    const keys = [...counts.keys()];
    const hasC = counts.has('C');
    keys.sort((a, b) => {
        if (hasC) {
            const rank = (e: string) => (e === 'C' ? 0 : e === 'H' ? 1 : 2);
            const d = rank(a) - rank(b);
            if (d) return d;
        }
        return a < b ? -1 : a > b ? 1 : 0;
    });
    return keys.map(k => [k, counts.get(k)!]);
}

export const formulaText = (f: [string, number][]) => f.map(([e, n]) => (n === 1 ? e : `${e}${n}`)).join('');

export interface ChainInfo {
    id: string;
    atoms: number;
    residues: number;
    /** Only waters / ligands (no polymer residue). */
    hetOnly: boolean;
}

export interface Summary {
    atoms: number;
    residues: number;
    chains: ChainInfo[];
    waters: number;
    hydrogens: number;
    /** Any polymer (protein / nucleic) residue, so the residue colouring is meaningful. */
    polymer: boolean;
    bRange: [number, number] | null;
    chargeRange: [number, number] | null;
}

export function summarize(atoms: readonly Atom[]): Summary {
    const chains = new Map<string, ChainInfo & { last: string }>();
    let residues = 0;
    let lastRes = '';
    let waters = 0;
    let hydrogens = 0;
    let polymer = false;
    let bMin = Infinity, bMax = -Infinity, qMin = Infinity, qMax = -Infinity;
    for (const a of atoms) {
        let c = chains.get(a.chain);
        if (!c) { c = { id: a.chain, atoms: 0, residues: 0, hetOnly: true, last: '' }; chains.set(a.chain, c); }
        c.atoms++;
        const rk = `${a.chain}\u0000${a.resSeq}\u0000${a.iCode}\u0000${a.resName}`;
        if (a.resName && rk !== lastRes) {
            residues++;
            if (rk !== c.last) c.residues++;
            c.last = rk;
            if (isWater(a.resName)) waters++;
        }
        lastRes = rk;
        if (isPolymerResidue(a.resName)) { polymer = true; c.hetOnly = false; }
        if (a.el === 'H' || a.el === 'D') hydrogens++;
        if (a.b < bMin) bMin = a.b;
        if (a.b > bMax) bMax = a.b;
        if (a.charge < qMin) qMin = a.charge;
        if (a.charge > qMax) qMax = a.charge;
    }
    return {
        atoms: atoms.length,
        residues,
        chains: [...chains.values()].map(c => ({ id: c.id, atoms: c.atoms, residues: c.residues, hetOnly: c.hetOnly })),
        waters,
        hydrogens,
        polymer,
        bRange: atoms.length && bMax > bMin ? [bMin, bMax] : null,
        chargeRange: atoms.length && (qMax !== 0 || qMin !== 0) && qMax > qMin ? [qMin, qMax] : null,
    };
}

/**
 * Tripos MOL2: `@<TRIPOS>MOLECULE` / `ATOM` / `BOND` sections, possibly
 * several molecules in one file. Atom types are SYBYL ("C.ar", "N.am"), so
 * the element is the part before the dot; `ar` bonds are aromatic.
 */
import { LIMITS, MoleculeError, newAtom, type Atom, type Bond, type BondOrder, type Entry, type Molecule, type MoleculeFile } from './model';
import { elementFromLabel, isPolymerResidue, normalizeElement, table } from './elements';

const BOND_TYPES: Record<string, BondOrder> = table<BondOrder>({ '1': 1, '2': 2, '3': 3, ar: 4, am: 1, du: 1, un: 1, nc: 1 });

export function parseMol2(text: string): MoleculeFile {
    const entries: Entry[] = [];
    let truncated = false;
    let total = 0;
    // Cut at each MOLECULE header; the sections of one molecule follow it.
    const starts: number[] = [];
    const re = /^@<TRIPOS>MOLECULE/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) starts.push(m.index);
    if (starts.length === 0) throw new MoleculeError('noAtoms');
    for (let k = 0; k < starts.length; k++) {
        if (entries.length >= LIMITS.maxEntries || total >= LIMITS.maxTotalAtoms) { truncated = true; break; }
        const mol = parseOne(text.substring(starts[k], starts[k + 1] ?? text.length));
        if (mol.atoms.length === 0) continue;
        total += mol.atoms.length;
        entries.push({ label: mol.title || `#${k + 1}`, mol });
    }
    if (entries.length === 0) throw new MoleculeError('noAtoms');
    return { format: 'mol2', title: entries[0].mol!.title, meta: [], entries, entryKind: 'record', truncated };
}

function parseOne(text: string): Molecule {
    const lines = text.split(/\r?\n/);
    const atoms: Atom[] = [];
    const bonds: Bond[] = [];
    const props: [string, string][] = [];
    const idx = new Map<number, number>();
    let section = '';
    let molLine = 0;
    let title = '';
    for (const raw of lines) {
        if (raw.startsWith('@<TRIPOS>')) { section = raw.substring(9).trim().toUpperCase(); molLine = 0; continue; }
        const l = raw.trim();
        if (section === 'MOLECULE') {
            // name, counts, mol_type, charge_type, [status bits], [comment]
            if (molLine === 0) title = l;
            else if (molLine === 2 && l) props.push(['mol_type', l]);
            else if (molLine === 3 && l) props.push(['charge_type', l]);
            else if (molLine >= 5 && l) props.push(['comment', l]);
            molLine++;
            continue;
        }
        if (!l || l.startsWith('#')) continue;
        if (section === 'ATOM') {
            const t = l.split(/\s+/);
            if (t.length < 6) continue;
            const x = Number.parseFloat(t[2]), y = Number.parseFloat(t[3]), z = Number.parseFloat(t[4]);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            const type = t[5];
            const base = type.split('.')[0];
            let el = base === 'Du' || base === 'LP' || base === 'Any' || base === 'Hal' ? '' : normalizeElement(base);
            if (!el) el = elementFromLabel(t[1]);
            const subst = t[7] ?? '';
            // "ALA12" → residue ALA, number 12.
            const sm = /^([A-Za-z]+)(-?\d+)?/.exec(subst);
            const resName = sm ? sm[1] : subst;
            const q = Number.parseFloat(t[8] ?? '');
            idx.set(Number.parseInt(t[0], 10), atoms.length);
            atoms.push(newAtom({
                el, x, y, z, name: t[1], resName,
                resSeq: sm?.[2] ? Number.parseInt(sm[2], 10) : Number.parseInt(t[6] ?? '0', 10) || 0,
                hetero: !isPolymerResidue(resName), charge: Number.isFinite(q) ? q : 0,
                serial: Number.parseInt(t[0], 10) || atoms.length + 1,
            }));
        } else if (section === 'BOND') {
            const t = l.split(/\s+/);
            if (t.length < 4) continue;
            const a = idx.get(Number.parseInt(t[1], 10));
            const b = idx.get(Number.parseInt(t[2], 10));
            if (a === undefined || b === undefined) continue;
            bonds.push({ a, b, order: BOND_TYPES[t[3].toLowerCase()] ?? 1 });
        }
    }
    return { title, atoms, bonds, needsBonds: false, props };
}

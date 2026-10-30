/**
 * MDL molfile (V2000 and V3000) and SDF (molfiles separated by `$$$$`, each
 * followed by `> <name>` data items).
 *
 * An SDF can hold hundreds of thousands of records, so the file is only cut
 * into record ranges up front; each record is parsed when it is shown.
 */
import { LIMITS, MoleculeError, newAtom, type Atom, type Bond, type BondOrder, type Entry, type Molecule, type MoleculeFile } from './model';
import { normalizeElement, table } from './elements';

const V2000_CHARGE: Record<number, number> = table({ 1: 3, 2: 2, 3: 1, 5: -1, 6: -2, 7: -3 });

const toOrder = (n: number): BondOrder => (n === 2 ? 2 : n === 3 ? 3 : n === 4 ? 4 : 1);

/** Parse one molfile record (header + ctab + optional SDF data items). */
export function parseMolRecord(text: string): Molecule {
    const lines = text.split(/\r?\n/);
    const title = (lines[0] ?? '').trim();
    const counts = lines[3] ?? '';
    const atoms: Atom[] = [];
    const bonds: Bond[] = [];
    let i: number;
    if (/V3000/i.test(counts)) {
        i = parseV3000(lines, 4, atoms, bonds);
    } else {
        let na = Number.parseInt(counts.substring(0, 3), 10);
        let nb = Number.parseInt(counts.substring(3, 6), 10);
        if (!Number.isFinite(na) || !Number.isFinite(nb)) {
            const t = counts.trim().split(/\s+/);
            na = Number.parseInt(t[0], 10);
            nb = Number.parseInt(t[1], 10);
        }
        if (!Number.isFinite(na) || na < 0 || !Number.isFinite(nb) || nb < 0) throw new MoleculeError('badFormat', 'counts line');
        i = 4;
        for (let k = 0; k < na; k++, i++) {
            const l = lines[i];
            if (l === undefined) throw new MoleculeError('badFormat', 'atom block');
            let x = Number.parseFloat(l.substring(0, 10));
            let y = Number.parseFloat(l.substring(10, 20));
            let z = Number.parseFloat(l.substring(20, 30));
            let sym = l.substring(31, 34).trim();
            let chg = Number.parseInt(l.substring(36, 39), 10);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !sym) {
                // Free-format writers.
                const t = l.trim().split(/\s+/);
                [x, y, z] = [Number.parseFloat(t[0]), Number.parseFloat(t[1]), Number.parseFloat(t[2])];
                sym = t[3] ?? '';
                chg = Number.parseInt(t[5] ?? '0', 10);
            }
            const el = sym === 'D' ? 'D' : normalizeElement(sym) || 'X';
            atoms.push(newAtom({
                el, x: x || 0, y: y || 0, z: z || 0, name: sym || el,
                hetero: true, charge: V2000_CHARGE[chg] ?? 0, serial: k + 1,
            }));
        }
        for (let k = 0; k < nb; k++, i++) {
            const l = lines[i];
            if (l === undefined) break;
            let a = Number.parseInt(l.substring(0, 3), 10);
            let b = Number.parseInt(l.substring(3, 6), 10);
            let o = Number.parseInt(l.substring(6, 9), 10);
            if (!Number.isFinite(a) || !Number.isFinite(b)) {
                const t = l.trim().split(/\s+/);
                [a, b, o] = [Number.parseInt(t[0], 10), Number.parseInt(t[1], 10), Number.parseInt(t[2], 10)];
            }
            if (a >= 1 && b >= 1 && a <= na && b <= na) bonds.push({ a: a - 1, b: b - 1, order: toOrder(o) });
        }
        // Properties block: M  CHG overrides the atom-line charges.
        let sawChg = false;
        for (; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('M  END')) { i++; break; }
            if (l.startsWith('M  CHG')) {
                if (!sawChg) { for (const at of atoms) at.charge = 0; sawChg = true; }
                const t = l.substring(6).trim().split(/\s+/).map(Number);
                for (let k = 1; k + 1 < t.length; k += 2) {
                    const at = atoms[t[k] - 1];
                    if (at) at.charge = t[k + 1];
                }
            }
            if (l.startsWith('$$$$') || l.startsWith('>')) break;
        }
    }
    const props = parseSdfData(lines, i);
    return { title, atoms, bonds, needsBonds: false, props };
}

/** V3000 ctab; returns the line after `M  END`. */
function parseV3000(lines: string[], start: number, atoms: Atom[], bonds: Bond[]): number {
    // Join continuation lines ("...-" at the end of an M  V30 line).
    const v30: string[] = [];
    let i = start;
    let acc = '';
    for (; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('M  END')) { i++; break; }
        if (!l.startsWith('M  V30 ')) continue;
        const body = l.substring(7);
        if (body.endsWith('-')) { acc += body.slice(0, -1); continue; }
        v30.push(acc + body);
        acc = '';
    }
    let section = '';
    const idx = new Map<number, number>();
    for (const l of v30) {
        const t = l.trim();
        if (t.startsWith('BEGIN ')) { section = t.substring(6).trim().toUpperCase(); continue; }
        if (t.startsWith('END ')) { section = ''; continue; }
        const f = t.match(/"[^"]*"|\S+/g) ?? [];
        if (section === 'ATOM' && f.length >= 5) {
            const [id, sym, xs, ys, zs] = f as [string, string, string, string, string];
            const chg = f.find(s => s.toUpperCase().startsWith('CHG='));
            const el = sym === 'D' ? 'D' : normalizeElement(sym.replace(/"/g, '')) || 'X';
            idx.set(Number.parseInt(id, 10), atoms.length);
            atoms.push(newAtom({
                el, x: Number.parseFloat(xs) || 0, y: Number.parseFloat(ys) || 0, z: Number.parseFloat(zs) || 0,
                name: sym, hetero: true, charge: chg ? Number.parseInt(chg.substring(4), 10) || 0 : 0,
                serial: Number.parseInt(id, 10) || atoms.length + 1,
            }));
        } else if (section === 'BOND' && f.length >= 4) {
            const a = idx.get(Number.parseInt(f[2], 10));
            const b = idx.get(Number.parseInt(f[3], 10));
            if (a !== undefined && b !== undefined) bonds.push({ a, b, order: toOrder(Number.parseInt(f[1], 10)) });
        }
    }
    return i;
}

/** SDF data items after `M  END`: `> <NAME>` then value lines up to a blank line. */
function parseSdfData(lines: string[], start: number): [string, string][] {
    const props: [string, string][] = [];
    for (let i = start; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('$$$$')) break;
        if (!l.startsWith('>')) continue;
        const m = /<([^>]*)>/.exec(l);
        const name = m ? m[1] : l.substring(1).trim();
        const vals: string[] = [];
        for (i++; i < lines.length; i++) {
            const v = lines[i];
            if (v.trim() === '' || v.startsWith('$$$$')) break;
            vals.push(v);
        }
        props.push([name, vals.join('\n')]);
        if (lines[i]?.startsWith('$$$$')) break;
    }
    return props;
}

/** Split an SDF into records; each is parsed on demand. */
export function parseSdf(text: string, asMol = false): MoleculeFile {
    const ranges: [number, number][] = [];
    let start = 0;
    let truncated = false;
    const re = /^\$\$\$\$[^\n]*\n?/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
        if (text.substring(start, m.index).trim()) ranges.push([start, m.index]);
        start = m.index + m[0].length;
        if (ranges.length >= LIMITS.maxEntries) { truncated = true; break; }
    }
    if (!truncated && text.substring(start).trim()) ranges.push([start, text.length]);
    if (ranges.length === 0) throw new MoleculeError('noAtoms');

    const entries: Entry[] = ranges.map(([s, e], k) => {
        // The record's first line is its name; reading it costs nothing.
        const nl = text.indexOf('\n', s);
        const name = text.substring(s, nl < 0 || nl > e ? e : nl).trim();
        return { label: name || `#${k + 1}`, load: () => parseMolRecord(text.substring(s, e)) };
    });
    // Parse the first record now so a file that is not a molfile fails here.
    const first = entries[0];
    first.mol = first.load!();
    if (first.mol.atoms.length === 0 && entries.length === 1) throw new MoleculeError('noAtoms');
    const title = first.mol.title;
    return { format: asMol ? 'mol' : 'sdf', title, meta: [], entries, entryKind: 'record', truncated };
}

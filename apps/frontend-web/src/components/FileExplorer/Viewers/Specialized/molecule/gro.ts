/**
 * GROMACS .gro: title, atom count, fixed-column atoms in nm, box line.
 * A trajectory written as .gro repeats that block once per frame.
 *
 * Columns (1-based): resnr 1-5, resname 6-10, atom name 11-15, atom nr
 * 16-20, x/y/z 21-28/29-36/37-44 (%8.3f), then optional velocities.
 * Writers with more precision widen the coordinate fields, which is why the
 * width is taken from the distance between decimal points.
 */
import { LIMITS, MoleculeError, newAtom, type Atom, type CellBox, type Entry, type MoleculeFile } from './model';
import { elementFromName, isPolymerResidue } from './elements';

const NM = 10;

export function parseGro(text: string): MoleculeFile {
    const lines = text.split(/\r?\n/);
    const entries: Entry[] = [];
    let truncated = false;
    let total = 0;
    let i = 0;
    let firstTitle = '';
    while (i < lines.length) {
        while (i < lines.length && lines[i].trim() === '') i++;
        if (i + 1 >= lines.length) break;
        const title = lines[i].trim();
        const n = Number.parseInt(lines[i + 1].trim(), 10);
        if (!Number.isFinite(n) || n < 0) {
            if (entries.length === 0) throw new MoleculeError('badFormat', 'atom count');
            break;
        }
        if (total + n > LIMITS.maxTotalAtoms || entries.length >= LIMITS.maxEntries) { truncated = true; break; }
        i += 2;
        const first = lines[i] ?? '';
        // Coordinate field width from the decimal points of x and y.
        const d1 = first.indexOf('.', 20);
        const d2 = d1 >= 0 ? first.indexOf('.', d1 + 1) : -1;
        const w = d1 >= 0 && d2 > d1 ? d2 - d1 : 8;
        const atoms: Atom[] = [];
        for (let k = 0; k < n; k++, i++) {
            const l = lines[i];
            if (l === undefined) { truncated = true; break; }
            const resSeq = Number.parseInt(l.substring(0, 5), 10) || 0;
            const resName = l.substring(5, 10).trim();
            const name = l.substring(10, 15).trim();
            const x = Number.parseFloat(l.substring(20, 20 + w)) * NM;
            const y = Number.parseFloat(l.substring(20 + w, 20 + 2 * w)) * NM;
            const z = Number.parseFloat(l.substring(20 + 2 * w, 20 + 3 * w)) * NM;
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
                throw new MoleculeError('badFormat', `line ${i + 1}`);
            }
            atoms.push(newAtom({
                el: elementFromName(name, resName), x, y, z, name, resName, resSeq,
                hetero: !isPolymerResidue(resName),
                serial: Number.parseInt(l.substring(15, 20), 10) || k + 1,
            }));
        }
        const boxLine = (lines[i] ?? '').trim().split(/\s+/).map(Number);
        i++;
        let cell: CellBox | undefined;
        if (boxLine.length >= 3 && boxLine.slice(0, 3).every(v => Number.isFinite(v) && v > 0)) {
            const [v1x, v2y, v3z, v1y = 0, v1z = 0, v2x = 0, v2z = 0, v3x = 0, v3y = 0] = boxLine.map(v => v * NM);
            cell = { origin: [0, 0, 0], a: [v1x, v1y, v1z], b: [v2x, v2y, v2z], c: [v3x, v3y, v3z] };
        }
        if (!firstTitle) firstTitle = title;
        total += atoms.length;
        const tm = /t=\s*([-0-9.eE+]+)/.exec(title);
        entries.push({
            label: tm ? `t=${tm[1]}` : String(entries.length + 1),
            mol: { title, atoms, bonds: [], needsBonds: true, props: [], cell },
        });
        if (truncated) break;
    }
    if (entries.length === 0 || entries[0].mol!.atoms.length === 0) throw new MoleculeError('noAtoms');
    return { format: 'gro', title: firstTitle, meta: [], entries, entryKind: 'frame', truncated };
}

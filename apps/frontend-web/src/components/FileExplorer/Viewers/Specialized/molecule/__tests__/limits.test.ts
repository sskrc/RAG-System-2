/*
 * Crafted inputs that used to freeze the molecule viewer (段 17 of the audit
 * plan). Each would take seconds to minutes before its fix; each must stay
 * well under a second now.
 */
import { describe, expect, it } from 'vitest';
import { LIMITS, entryMolecule, newAtom } from '../model';
import { perceiveBonds, resolveBonds } from '../bonds';
import { cellVectors, fracToCart, parseSymop } from '../cif';
import { parseMoleculeText } from '../parse';

const pdbAtom = (serial: number, x: number) =>
    `HETATM${String(serial).padStart(5)}  O   HOH A   1    ${x.toFixed(3).padStart(8)}   0.000   0.000  1.00  0.00           O`;

const timed = <T>(run: () => T): [T, number] => {
    const t0 = performance.now();
    const value = run();
    return [value, performance.now() - t0];
};

describe('PDB CONECT per model (PA-187)', () => {
    it('does not resolve CONECT for every model at parse time', () => {
        // The audit's file: 5 000 two-atom models and 50 000 CONECT lines (11 s before).
        const lines: string[] = [];
        for (let m = 1; m <= 5000; m++) lines.push(`MODEL     ${m}`, pdbAtom(1, 0), pdbAtom(2, 1), 'ENDMDL');
        for (let i = 0; i < 50_000; i++) lines.push('CONECT    1    2');
        const [file, ms] = timed(() => parseMoleculeText(lines.join('\n'), 'pdb'));
        expect(file.entries).toHaveLength(5000);
        expect(ms).toBeLessThan(1500);
        // Resolved when a model is shown: the pair is listed 50 000 times, capped at a triple.
        const [mol, loadMs] = timed(() => entryMolecule(file.entries[4321]));
        expect(mol.extraBonds).toEqual([{ a: 0, b: 1, order: 3 }]);
        expect(loadMs).toBeLessThan(500);
        expect(file.entries[0].mol).toBeUndefined();
    });

    it('gives CONECT records written inside a model to that model only', () => {
        const text = [
            'MODEL        1', pdbAtom(1, 0), pdbAtom(2, 1), 'CONECT    1    2', 'ENDMDL',
            'MODEL        2', pdbAtom(1, 0), pdbAtom(2, 1), 'CONECT    1    2', 'ENDMDL',
        ].join('\n');
        const file = parseMoleculeText(text, 'pdb');
        // Both rows used to apply to both models: a double bond in each.
        expect(entryMolecule(file.entries[0]).extraBonds).toEqual([{ a: 0, b: 1, order: 1 }]);
        expect(entryMolecule(file.entries[1]).extraBonds).toEqual([{ a: 0, b: 1, order: 1 }]);
    });

    it('applies CONECT records after the last model to every model', () => {
        const text = [
            'MODEL        1', pdbAtom(1, 0), pdbAtom(2, 1), 'ENDMDL',
            'MODEL        2', pdbAtom(1, 0), pdbAtom(2, 1), 'ENDMDL',
            'CONECT    1    2', 'CONECT    1    2', 'END',
        ].join('\n');
        const file = parseMoleculeText(text, 'pdb');
        for (const entry of file.entries) expect(entryMolecule(entry).extraBonds).toEqual([{ a: 0, b: 1, order: 2 }]);
    });
});

describe('bond perception budget (PA-208)', () => {
    it('stops on atoms that all sit at one point, and says it stopped', () => {
        // Every pair lands in one hash cell and is closer than MIN_DIST: n²/2
        // comparisons, none of them a bond, so maxBonds never cut it short.
        const lines: string[] = [];
        for (let i = 1; i <= 60_000; i++) lines.push(pdbAtom(i % 100_000, 0));
        const file = parseMoleculeText(lines.join('\n'), 'pdb');
        const mol = entryMolecule(file.entries[0]);
        expect(mol.atoms).toHaveLength(60_000);
        const [result, ms] = timed(() => resolveBonds(mol));
        expect(result.capped).toBe(true);
        expect(ms).toBeLessThan(2000);
    });

    it('does not cap an ordinary spread-out structure', () => {
        // A 30 x 30 x 30 lattice of carbons 1.5 Å apart: about six neighbours each.
        const atoms = [];
        for (let x = 0; x < 30; x++) for (let y = 0; y < 30; y++) for (let z = 0; z < 30; z++) {
            atoms.push(newAtom({ el: 'C', x: x * 1.5, y: y * 1.5, z: z * 1.5 }));
        }
        const { bonds, capped } = perceiveBonds({ atoms });
        expect(capped).toBe(false);
        expect(bonds.length).toBe(3 * 29 * 30 * 30);
    });
});

describe('CIF symmetry operators (PA-209)', () => {
    const cif = (ops: string[], atoms: string[], cell = [10, 10, 10, 90, 90, 90]) => [
        'data_t',
        `_cell_length_a ${cell[0]}`, `_cell_length_b ${cell[1]}`, `_cell_length_c ${cell[2]}`,
        `_cell_angle_alpha ${cell[3]}`, `_cell_angle_beta ${cell[4]}`, `_cell_angle_gamma ${cell[5]}`,
        'loop_', '_symmetry_equiv_pos_as_xyz', ...ops.map(o => `'${o}'`),
        'loop_', '_atom_site_label', '_atom_site_type_symbol', '_atom_site_fract_x', '_atom_site_fract_y', '_atom_site_fract_z',
        ...atoms,
    ].join('\n');
    const packedOf = (text: string) => {
        const file = parseMoleculeText(text, 'cif');
        const cell = file.entries.find(e => e.variant === 'cell');
        return cell ? entryMolecule(cell) : null;
    };

    it('stops reading operators at 192 and packs quickly', () => {
        // 20 000 translations to distinct sites 25 Å apart in a 1000 Å cell:
        // atoms x ops² / 2 = 2 x 10^9 comparisons before.
        const ops = Array.from({ length: 20_000 }, (_, i) => `x+${i % 40}/40,y+${Math.floor(i / 40) % 40}/40,z+${Math.floor(i / 1600)}/40`);
        const atoms = Array.from({ length: 10 }, (_, i) => `C${i} C 0.00${i} 0.5 0.5`);
        const [packed, ms] = timed(() => packedOf(cif(ops, atoms, [1000, 1000, 1000, 90, 90, 90])));
        expect(ms).toBeLessThan(1500);
        expect(packed!.atoms).toHaveLength(10 * 192);
    });

    it('merges images that land on one site, across the cell boundary too', () => {
        const ops = ['x,y,z', '-x,-y,-z', 'x+1/2,y,z'];
        // At the origin: the inversion maps it onto itself. At x = 0.001 the
        // inverted image is at 0.999, 0.02 Å away through the boundary.
        const packed = packedOf(cif(ops, ['O1 O 0 0 0', 'O2 O 0.001 0 0']));
        // O1: (0,0,0) and (0.5,0,0). O2: itself (its inverse coincides) and the +1/2 image.
        expect(packed!.atoms).toHaveLength(4);
    });

    it('finds the same duplicates as comparing every pair, in skewed cells', () => {
        // The old all-pairs check as the reference, over random triclinic
        // cells and atoms near special positions.
        let seed = 7;
        const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
        const ops = ['x,y,z', '-x,-y,-z', '-x,y+1/2,-z+1/2', 'x,-y+1/2,z+1/2', 'y,x,-z', '-y,-x,z', 'x+1/2,y+1/2,z', '-x+1/2,-y+1/2,-z'];
        const mats = ops.map(o => parseSymop(o)!);
        const wrap = (t: number) => { const w = t - Math.floor(t); return w > 0.9999 ? 0 : w; };
        for (let trial = 0; trial < 40; trial++) {
            const cell = [2 + rand() * 6, 2 + rand() * 6, 2 + rand() * 6, 60 + rand() * 60, 60 + rand() * 60, 60 + rand() * 60];
            const box = { origin: [0, 0, 0] as [number, number, number], ...cellVectors(cell[0], cell[1], cell[2], cell[3], cell[4], cell[5]) };
            const atoms = Array.from({ length: 6 }, () => [0, 1, 2].map(() => +((rand() < 0.5 ? Math.round(rand() * 4) / 4 : rand()) + (rand() - 0.5) * 0.02).toFixed(6)));
            let expected = 0;
            for (const f of atoms) {
                const seen: number[][] = [];
                for (const m of mats) {
                    const g = [0, 1, 2].map(k => wrap(m[k][0] * f[0] + m[k][1] * f[1] + m[k][2] * f[2] + m[k][3]));
                    const dup = seen.some(h => {
                        const c = fracToCart(box, [0, 1, 2].map(k => g[k] - h[k] - Math.round(g[k] - h[k])) as [number, number, number]);
                        return c[0] ** 2 + c[1] ** 2 + c[2] ** 2 < 0.25;
                    });
                    if (!dup) { seen.push(g); expected++; }
                }
            }
            const packed = packedOf(cif(ops, atoms.map((f, i) => `A${i} C ${f.join(' ')}`), cell));
            expect(packed!.atoms.length).toBe(expected);
        }
    });

    it('keeps the packing of a real cell the same', () => {
        // The P21/c fixture of molecule.test.ts, restated: 3 atoms x 4 operators, none special.
        const ops = ['x, y, z', '-x, y+1/2, -z+1/2', '-x, -y, -z', 'x, -y+1/2, z+1/2'];
        const packed = packedOf(cif(ops, ['O1 O 0.1 0.2 0.3', 'H1 H 0.28 0.2 0.3', 'H2 H 0.06 0.35 0.3'], [5, 6, 7, 90, 100, 90]));
        expect(packed!.atoms).toHaveLength(12);
    });
});

describe('head of a longer molecule file (PA-211)', () => {
    it('marks a head as truncated and does not parse half a line', async () => {
        const { parseMoleculeBytes } = await import('../parse');
        const text = [pdbAtom(1, 0), pdbAtom(2, 1), pdbAtom(3, 2)].join('\n') + '\n';
        // Cut inside the third ATOM line.
        const head = new TextEncoder().encode(text).slice(0, 81 * 2 + 30);
        const file = parseMoleculeBytes(head.buffer, 'x.pdb', true);
        expect(file.truncated).toBe(true);
        expect(entryMolecule(file.entries[0]).atoms).toHaveLength(2);
        expect(parseMoleculeBytes(new TextEncoder().encode(text).buffer, 'x.pdb').truncated).toBe(false);
    });
});

describe('CIF unit cells packed in many blocks (SD-35)', () => {
    // One block: 1000 atoms and 192 operators pack to 192 000 atoms (under the
    // per-block 200 000). Blocks side by side added up without a file-wide limit.
    const ops = Array.from({ length: 192 }, (_, i) => `x+${i % 8}/8,y+${Math.floor(i / 8) % 8}/8,z+${Math.floor(i / 64)}/3`);
    const block = (n: number) => [
        `data_b${n}`,
        '_cell_length_a 100', '_cell_length_b 100', '_cell_length_c 100',
        '_cell_angle_alpha 90', '_cell_angle_beta 90', '_cell_angle_gamma 90',
        'loop_', '_symmetry_equiv_pos_as_xyz', ...ops.map(o => `'${o}'`),
        'loop_', '_atom_site_label', '_atom_site_type_symbol', '_atom_site_fract_x', '_atom_site_fract_y', '_atom_site_fract_z',
        ...Array.from({ length: 1000 }, (_, i) => `C${i} C ${((i * 7919) % 1000) / 8000} ${((i * 104729) % 1000) / 8000} ${(i % 10) / 30}`),
    ].join('\n');

    it('counts the packed atoms of every block against the one ceiling', () => {
        // The ceiling is lowered for the test so that it does not need millions of atoms.
        const limits = LIMITS as { maxTotalAtoms: number };
        const saved = limits.maxTotalAtoms;
        limits.maxTotalAtoms = 300_000;
        try {
            const text = Array.from({ length: 6 }, (_, i) => block(i)).join('\n');
            const [file, ms] = timed(() => parseMoleculeText(text, 'cif'));
            let atoms = 0;
            for (const e of file.entries) atoms += entryMolecule(e).atoms.length;
            // One packed cell (192 000) fits next to its 1 000 atoms; the next one does not.
            expect(atoms).toBeLessThanOrEqual(LIMITS.maxTotalAtoms);
            expect(file.entries.filter(e => e.variant === 'cell')).toHaveLength(1);
            expect(ms).toBeLessThan(15_000);
        } finally {
            limits.maxTotalAtoms = saved;
        }
    });

    it('still packs the cell of an ordinary file', () => {
        const [file] = [parseMoleculeText(block(0), 'cif')];
        const cell = file.entries.find(e => e.variant === 'cell');
        expect(cell).toBeTruthy();
        expect(entryMolecule(cell!).atoms.length).toBeGreaterThan(1000);
    });
});

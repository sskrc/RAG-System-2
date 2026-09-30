/*
 * Crafted inputs that used to freeze the molecule viewer (段 17 of the audit
 * plan). Each would take seconds to minutes before its fix; each must stay
 * well under a second now.
 */
import { describe, expect, it } from 'vitest';
import { entryMolecule, newAtom } from '../model';
import { perceiveBonds, resolveBonds } from '../bonds';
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

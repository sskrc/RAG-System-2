/*
 * Crafted inputs that used to freeze the molecule viewer (段 17 of the audit
 * plan). Each would take seconds to minutes before its fix; each must stay
 * well under a second now.
 */
import { describe, expect, it } from 'vitest';
import { entryMolecule } from '../model';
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

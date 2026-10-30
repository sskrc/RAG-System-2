import { afterEach, describe, expect, it } from 'vitest';

import { entryMolecule } from '../model';
import { parseMoleculeText } from '../parse';
import { elementFromName, residueClass, vdwRadius } from '../elements';
import { elementColor } from '../palette';

// The tables the molecule viewer reads with keys out of the file (a bond type,
// a residue name, an element) answer only for their own keys: not for
// `constructor` and the rest of Object.prototype, nor for a value planted there.

const mol2 = (bondType: string) => `@<TRIPOS>MOLECULE
pair
 2 1 0 0 0
SMALL
NO_CHARGES

@<TRIPOS>ATOM
      1 C1          0.0000    0.0000    0.0000 C.3     1  UNK1        0.0000
      2 C2          1.5000    0.0000    0.0000 C.3     1  UNK1        0.0000
@<TRIPOS>BOND
     1     1     2   ${bondType}
`;

const planted: string[] = [];
const plant = (name: string, value: unknown) => {
    planted.push(name);
    Object.defineProperty(Object.prototype, name, { value, configurable: true, enumerable: false, writable: true });
};
afterEach(() => {
    for (const name of planted.splice(0)) delete (Object.prototype as unknown as Record<string, unknown>)[name];
});

describe('molecule lookup tables', () => {
    it('read a bond type that names a member of Object.prototype as single', () => {
        for (const type of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
            const f = parseMoleculeText(mol2(type), 'mol2');
            expect(entryMolecule(f.entries[0]).bonds[0].order, type).toBe(1);
        }
    });

    it('do not answer from what is planted on Object.prototype', () => {
        plant('zz', 'planted');
        plant('ZZ', 'planted');
        plant('4', 99);
        const f = parseMoleculeText(mol2('zz'), 'mol2');
        expect(entryMolecule(f.entries[0]).bonds[0].order).toBe(1);
        expect(elementColor('zz')).toBe('#ff1493');
        expect(vdwRadius('zz')).toBe(2.0);
        expect(residueClass('zz')).toBe('other');
        expect(elementFromName('C', 'ZZ')).toBe('C');
    });

    it('still know their own entries', () => {
        expect(elementColor('O')).toBe('#ff0d0d');
        expect(vdwRadius('C')).toBe(1.7);
        expect(residueClass('ala')).toBe('hydrophobic');
        expect(elementFromName('CA', 'CA')).toBe('Ca');
        const f = parseMoleculeText(mol2('ar'), 'mol2');
        expect(entryMolecule(f.entries[0]).bonds[0].order).toBe(4);
    });
});

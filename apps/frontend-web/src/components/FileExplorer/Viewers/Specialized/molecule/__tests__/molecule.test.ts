import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { entryMolecule, MoleculeError, type Atom } from '../model';
import { parseMoleculeBytes, parseMoleculeText, sniffText } from '../parse';
import { perceiveBonds, resolveBonds } from '../bonds';
import { formulaText, hillFormula, summarize } from '../summary';
import { cellVectors, fracToCart, parseCifBlocks, parseSymop } from '../cif';
import { parseMolRecord } from '../mol';
import { elementFromName, elementFromPdbName, elementFromLabel, normalizeElement } from '../elements';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

const codeOf = (fn: () => unknown): string | null => {
    try { fn(); return null; } catch (e) { return e instanceof MoleculeError ? e.code : 'other'; }
};

const close = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('element heuristics', () => {
    it('normalises symbols with charges and case', () => {
        expect(normalizeElement('FE')).toBe('Fe');
        expect(normalizeElement('O2-')).toBe('O');
        expect(normalizeElement('Fe3+')).toBe('Fe');
        expect(normalizeElement('??')).toBe('');
    });
    it('reads the PDB name field the way the column convention says', () => {
        expect(elementFromPdbName(' CA ', 'ALA', false)).toBe('C');
        expect(elementFromPdbName('CA  ', 'CA', true)).toBe('Ca');
        expect(elementFromPdbName('FE  ', 'HEM', true)).toBe('Fe');
        expect(elementFromPdbName('HD21', 'ASN', false)).toBe('H');
        expect(elementFromPdbName('1HG1', 'VAL', false)).toBe('H');
    });
    it('lets the residue decide between an alpha carbon and calcium', () => {
        expect(elementFromName('CA', 'ALA')).toBe('C');
        expect(elementFromName('CA', 'CA')).toBe('Ca');
        expect(elementFromName('OW', 'SOL')).toBe('O');
        expect(elementFromName('NA', 'NA')).toBe('Na');
    });
    it('reads mixed-case crystallographic labels', () => {
        expect(elementFromLabel('Cl1')).toBe('Cl');
        expect(elementFromLabel('C12A')).toBe('C');
        expect(elementFromLabel('O1W')).toBe('O');
    });
});

describe('PDB', () => {
    const file = parseMoleculeText(read('peptide.pdb'), 'pdb');

    it('reads the header records', () => {
        expect(file.format).toBe('pdb');
        expect(file.title).toBe('SYNTHETIC ALA-GLY DIPEPTIDE WITH ACETATE AND TWO WATERS');
        expect(Object.fromEntries(file.meta)).toMatchObject({
            id: '1TST', classification: 'PEPTIDE', compound: 'ALA-GLY', method: 'SOLUTION NMR',
        });
    });

    it('splits MODEL / ENDMDL into entries', () => {
        expect(file.entryKind).toBe('model');
        expect(file.entries.map(e => e.label)).toEqual(['1', '2']);
        const m1 = entryMolecule(file.entries[0]);
        const m2 = entryMolecule(file.entries[1]);
        expect(m1.atoms).toHaveLength(19);
        expect(m2.atoms).toHaveLength(19);
        close(m2.atoms[0].x - m1.atoms[0].x, 0.1);
    });

    it('reads fixed columns and infers the element when cols 77-78 are blank', () => {
        const m = entryMolecule(file.entries[0]);
        const ca = m.atoms[1];
        expect(ca).toMatchObject({ el: 'C', name: 'CA', resName: 'ALA', chain: 'A', resSeq: 1, hetero: false, serial: 2 });
        close(ca.b, 11);
        // GLY has no element column in the fixture.
        expect(m.atoms.slice(5, 9).map(a => a.el)).toEqual(['N', 'C', 'C', 'O']);
        expect(m.atoms[9]).toMatchObject({ resName: 'ACT', chain: 'B', hetero: true });
    });

    it('perceives bonds, skips water-water, and lays CONECT orders over them', () => {
        const m = entryMolecule(file.entries[0]);
        const { bonds, perceived } = resolveBonds(m);
        expect(perceived).toBe(true);
        // 4 ALA + 1 peptide + 3 GLY + 3 acetate + 2×2 water
        expect(bonds).toHaveLength(15);
        const co = bonds.find(b => (b.a === 9 && b.b === 10) || (b.a === 10 && b.b === 9));
        expect(co?.order).toBe(2);
        // The H of one water is 1.24 Å from the other water's O.
        expect(bonds.some(b => (b.a === 14 && b.b === 16) || (b.a === 16 && b.b === 14))).toBe(false);
    });

    it('computes the Hill formula and the summary', () => {
        const m = entryMolecule(file.entries[0]);
        expect(formulaText(hillFormula(m.atoms))).toBe('C7H4N2O6');
        const s = summarize(m.atoms);
        expect(s.residues).toBe(5);
        expect(s.chains.map(c => [c.id, c.residues, c.atoms])).toEqual([['A', 2, 9], ['B', 1, 4], ['C', 2, 6]]);
        expect(s.waters).toBe(2);
        expect(s.polymer).toBe(true);
        expect(s.bRange).toEqual([10, 28]);
    });

    it('says so when a .pdb is a Microsoft debug-symbol file', () => {
        const msf = new Uint8Array(64);
        msf.set(new TextEncoder().encode('Microsoft C/C++ MSF 7.00\r\n\x1aDS'));
        expect(codeOf(() => parseMoleculeBytes(msf.buffer, 'app.pdb'))).toBe('notPdb');
        const other = new Uint8Array([1, 2, 0, 0, 5]);
        expect(codeOf(() => parseMoleculeBytes(other.buffer, 'x.pdb'))).toBe('notPdb');
        expect(codeOf(() => parseMoleculeBytes(bytes('just some notes\nnothing here\n'), 'x.pdb'))).toBe('notPdb');
        expect(codeOf(() => parseMoleculeBytes(other.buffer, 'x.sdf'))).toBe('binary');
        expect(codeOf(() => parseMoleculeBytes(bytes('HEADER    EMPTY\nEND\n'), 'x.pdb'))).toBe('noAtoms');
    });
});

describe('PQR', () => {
    it('reads whitespace fields with and without a chain', () => {
        const text = [
            'REMARK   1 PQR file',
            'ATOM      1  N   ALA A   1      -0.677  -1.230  -0.491 -0.4157 1.8240',
            'ATOM      2  CA  ALA     1       0.000   0.000   0.000  0.0337 1.9080',
            'ATOM      3  C   ALA A   1       1.520   0.000   0.000  0.5973 1.9080',
            'END',
        ].join('\n');
        const f = parseMoleculeText(text, 'pqr');
        expect(f.format).toBe('pqr');
        const m = entryMolecule(f.entries[0]);
        expect(m.atoms.map(a => [a.el, a.chain, a.resSeq])).toEqual([['N', 'A', 1], ['C', '', 1], ['C', 'A', 1]]);
        close(m.atoms[0].charge, -0.4157);
        close(m.atoms[0].x, -0.677);
        expect(summarize(m.atoms).chargeRange).not.toBeNull();
    });
});

describe('mmCIF', () => {
    const file = parseMoleculeText(read('snippet.cif'), 'cif');

    it('tokenises quotes, text fields and loops', () => {
        const [b] = parseCifBlocks(read('snippet.cif'));
        expect(b.name).toBe('1TST');
        expect(b.items.get('_struct_title')).toBe('Synthetic two-chain\n snippet');
        expect(b.items.get('_struct_keywords_pdbx_keywords')).toBe('DE NOVO PROTEIN');
        expect(b.loops[0].tags).toHaveLength(19);
    });

    it('reads _atom_site with auth ids, alt locs and charges', () => {
        expect(file.format).toBe('mmcif');
        expect(Object.fromEntries(file.meta)).toMatchObject({ id: '1TST', method: 'X-RAY DIFFRACTION', resolution: '1.50 Å' });
        const m = entryMolecule(file.entries[0]);
        // Alt loc B of C5' is dropped.
        expect(m.atoms).toHaveLength(6);
        expect(m.atoms[4]).toMatchObject({ name: "C5'", resName: 'DA', chain: 'B', resSeq: 5 });
        expect(m.atoms[5]).toMatchObject({ el: 'Zn', hetero: true, charge: 2, resSeq: 301 });
        expect(summarize(m.atoms).chains.map(c => c.id)).toEqual(['A', 'B', 'C']);
        expect(resolveBonds(m).bonds).toHaveLength(3);
    });

    it('splits pdbx_PDB_model_num into models', () => {
        const text = read('snippet.cif').replace(/ 1\n#\n$/, ' 2\n#\n');
        const f = parseMoleculeText(text, 'cif');
        expect(f.entries.map(e => e.label)).toEqual(['1', '2']);
        expect(f.entryKind).toBe('model');
    });
});

describe('small-molecule CIF', () => {
    it('converts fractional to Cartesian with the cell', () => {
        const v = cellVectors(5, 6, 7, 90, 100, 90);
        close(v.a[0], 5);
        close(v.b[1], 6);
        close(v.c[0], 7 * Math.cos((100 * Math.PI) / 180));
        close(v.c[2], 7 * Math.sin((100 * Math.PI) / 180));
        const cell = { origin: [0, 0, 0] as [number, number, number], ...v };
        const p = fracToCart(cell, [0.5, 0.5, 0.5]);
        close(p[0], 2.5 + 3.5 * Math.cos((100 * Math.PI) / 180));
        close(p[1], 3);
    });

    it('parses symmetry operators', () => {
        expect(parseSymop('-x, y+1/2, -z+1/2')).toEqual([[-1, 0, 0, 0], [0, 1, 0, 0.5], [0, 0, -1, 0.5]]);
        expect(parseSymop('x-y,x,z+0.25')).toEqual([[1, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0.25]]);
        expect(parseSymop('nonsense')).toBeNull();
    });

    it('reads the asymmetric unit and packs the unit cell', () => {
        const f = parseMoleculeText(read('water-p21c.cif'), 'cif');
        expect(f.format).toBe('cif');
        expect(f.title).toBe('test water');
        expect(Object.fromEntries(f.meta)).toMatchObject({ spaceGroup: 'P 21/c', formulaSum: 'H2 O' });
        expect(f.entries).toHaveLength(2);
        const asym = entryMolecule(f.entries[0]);
        expect(asym.atoms.map(a => a.el)).toEqual(['O', 'H', 'H']);
        expect(asym.cell?.params?.beta).toBe(100);
        close(asym.atoms[0].b, 8 * Math.PI * Math.PI * 0.02);
        // O–H = 0.18·5 = 0.9 Å and 0.15·6 ≈ 0.95 Å: two bonds.
        expect(resolveBonds(asym).bonds).toHaveLength(2);
        const packed = entryMolecule(f.entries[1]);
        expect(f.entries[1].variant).toBe('cell');
        expect(packed.atoms).toHaveLength(12);
        expect(resolveBonds(packed).bonds).toHaveLength(8);
    });
});

describe('MOL / SDF', () => {
    it('reads a V2000 molfile', () => {
        const f = parseMoleculeText(read('ethanol.mol'), 'mol');
        expect(f.format).toBe('mol');
        const m = entryMolecule(f.entries[0]);
        expect(m.title).toBe('ethanol');
        expect(m.atoms).toHaveLength(9);
        expect(m.bonds).toHaveLength(8);
        expect(m.needsBonds).toBe(false);
        expect(formulaText(hillFormula(m.atoms))).toBe('C2H6O');
        // Perception agrees with the file's own connectivity.
        expect(perceiveBonds(m).bonds).toHaveLength(8);
    });

    it('reads a V3000 molfile with continuation lines', () => {
        const text = [
            'co2', '  test', '', '  0  0  0     0  0            999 V3000',
            'M  V30 BEGIN CTAB', 'M  V30 COUNTS 3 2 0 0 0', 'M  V30 BEGIN ATOM',
            'M  V30 1 C 0 0 0 0', 'M  V30 2 O 1.16 0 0 0 -', 'M  V30 CHG=0', 'M  V30 3 O -1.16 0 0 0',
            'M  V30 END ATOM', 'M  V30 BEGIN BOND', 'M  V30 1 2 1 2', 'M  V30 2 2 1 3', 'M  V30 END BOND',
            'M  V30 END CTAB', 'M  END',
        ].join('\n');
        const m = parseMolRecord(text);
        expect(m.atoms.map(a => a.el)).toEqual(['C', 'O', 'O']);
        expect(m.bonds.map(b => b.order)).toEqual([2, 2]);
    });

    it('splits an SDF into records with their data items', () => {
        const f = parseMoleculeText(read('two.sdf'), 'sdf');
        expect(f.format).toBe('sdf');
        expect(f.entryKind).toBe('record');
        expect(f.entries.map(e => e.label)).toEqual(['water', 'acetate']);
        const w = entryMolecule(f.entries[0]);
        expect(w.props).toEqual([['PUBCHEM_COMPOUND_CID', '962'], ['NAME', 'water\noxidane']]);
        // The second record is parsed only when asked for.
        expect(f.entries[1].mol).toBeUndefined();
        const a = entryMolecule(f.entries[1]);
        expect(a.atoms[2].charge).toBe(-1);
        expect(a.bonds[0].order).toBe(2);
        expect(a.props).toEqual([['PUBCHEM_COMPOUND_CID', '175']]);
    });
});

describe('MOL2', () => {
    it('reads SYBYL types, substructures and aromatic bonds', () => {
        const f = parseMoleculeText(read('benzene.mol2'), 'mol2');
        const m = entryMolecule(f.entries[0]);
        expect(m.title).toBe('benzene');
        expect(m.atoms).toHaveLength(12);
        expect(m.atoms[0]).toMatchObject({ el: 'C', name: 'C1', resName: 'BNZ', resSeq: 1 });
        close(m.atoms[0].charge, -0.062);
        expect(m.bonds.filter(b => b.order === 4)).toHaveLength(6);
        expect(m.bonds).toHaveLength(12);
        expect(formulaText(hillFormula(m.atoms))).toBe('C6H6');
        expect(perceiveBonds(m).bonds).toHaveLength(12);
    });
});

describe('GRO', () => {
    it('reads nm columns as Å, the box, and perceives bonds per water', () => {
        const f = parseMoleculeText(read('water.gro'), 'gro');
        expect(f.format).toBe('gro');
        expect(f.entries[0].label).toBe('t=2.00000');
        const m = entryMolecule(f.entries[0]);
        expect(m.atoms).toHaveLength(9);
        expect(m.atoms[0]).toMatchObject({ el: 'O', name: 'OW', resName: 'SOL', resSeq: 1 });
        close(m.atoms[0].x, 1.26);
        close(m.cell!.a[0], 18.6206);
        expect(resolveBonds(m).bonds).toHaveLength(6);
        expect(formulaText(hillFormula(m.atoms))).toBe('H6O3');
    });

    it('reads a multi-frame trajectory', () => {
        const one = read('water.gro');
        const f = parseMoleculeText(one + one.replace('t=   2.00000', 't=   4.00000'), 'gro');
        expect(f.entryKind).toBe('frame');
        expect(f.entries.map(e => e.label)).toEqual(['t=2.00000', 't=4.00000']);
    });
});

describe('sniffing and perception at scale', () => {
    it('trusts the content over a wrong extension', () => {
        expect(sniffText(read('benzene.mol2'))).toBe('mol2');
        expect(sniffText(read('snippet.cif'))).toBe('cif');
        expect(sniffText(read('two.sdf'))).toBe('sdf');
        expect(sniffText(read('water.gro'))).toBe('gro');
        expect(parseMoleculeText(read('peptide.pdb'), 'ent').format).toBe('pdb');
        expect(parseMoleculeText(read('snippet.cif'), 'pdb').format).toBe('mmcif');
    });

    it('perceives a 60k-atom lattice in linear time', () => {
        // A simple cubic carbon lattice at 1.5 Å: every atom bonds to its 6 neighbours.
        const n = 40;
        const atoms: Atom[] = [];
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
            atoms.push({ el: 'C', name: 'C', x: i * 1.5, y: j * 1.5, z: k * 1.5, resName: '', resSeq: 0, iCode: '', chain: '', hetero: true, b: 0, charge: 0, serial: 0 });
        }
        const t0 = performance.now();
        const { bonds } = perceiveBonds({ atoms });
        const ms = performance.now() - t0;
        expect(bonds).toHaveLength(3 * n * n * (n - 1));
        expect(ms).toBeLessThan(3000);
    });

    it('skips perception above the cap', () => {
        const atoms = Array.from({ length: 11 }, (_, i) => ({ el: 'C', name: 'C', x: i, y: 0, z: 0, resName: '', resSeq: 0, iCode: '', chain: '', hetero: true, b: 0, charge: 0, serial: i }));
        expect(perceiveBonds({ atoms }, 10)).toEqual({ bonds: [], capped: true });
    });
});

/**
 * The one structure model every molecular parser produces.
 *
 * PDB, mmCIF, MOL/SDF, MOL2 and GRO disagree about almost everything (fixed
 * columns vs tokens, Å vs nm, explicit bonds vs none), so each parser's only
 * job is to land in this shape; bond perception, the formula, colouring and
 * the 3D scene all read this and nothing else.
 */

export interface Atom {
    /** Normalised element symbol ("C", "Fe", "Cl"); "X" when unknown. */
    el: string;
    /** Atom name as the file writes it ("CA", "O1", "HW2"). */
    name: string;
    x: number;
    y: number;
    z: number;
    /** Residue / substructure name ("ALA", "HOH", "LIG"); "" when the format has none. */
    resName: string;
    resSeq: number;
    /** PDB insertion code, "" usually. */
    iCode: string;
    /** Chain / asym id; "" when the format has none. */
    chain: string;
    /** HETATM (or a non-polymer residue in formats without the flag). */
    hetero: boolean;
    /** B-factor (temperature factor); 0 when absent. */
    b: number;
    /** Formal charge (MOL) or partial charge (PQR, MOL2); 0 when absent. */
    charge: number;
    /** Serial number in the file (1-based as written). */
    serial: number;
}

/** 1, 2, 3 or 4 = aromatic (drawn as one-and-a-half). */
export type BondOrder = 1 | 2 | 3 | 4;

export interface Bond {
    a: number;
    b: number;
    order: BondOrder;
}

/** Cell / box as three edge vectors from `origin`, in Å. */
export interface CellBox {
    origin: [number, number, number];
    a: [number, number, number];
    b: [number, number, number];
    c: [number, number, number];
    /** Lengths and angles as written, for the info panel (Å / degrees). */
    params?: { a: number; b: number; c: number; alpha: number; beta: number; gamma: number };
}

export interface Molecule {
    title: string;
    atoms: Atom[];
    bonds: Bond[];
    /**
     * True when the file itself had no connectivity and `bonds` still needs
     * perceiving (done lazily for the entry that is shown).
     */
    needsBonds: boolean;
    /** Set once `bonds` came from perception ('capped' when it stopped at a limit). */
    perceived?: 'yes' | 'capped';
    /** CONECT-style explicit bonds to merge on top of perception, by atom index. */
    extraBonds?: Bond[];
    /** SDF data fields, MOL2 comments... shown in the panel in file order. */
    props: [string, string][];
    cell?: CellBox;
}

/** One selectable thing: a PDB model, an SDF record, a GRO frame, a CIF block. */
export interface Entry {
    label: string;
    /** A small-molecule CIF's packed unit cell, listed after its asymmetric unit. */
    variant?: 'cell';
    mol?: Molecule;
    /** Lazily parses the entry (SDF records are only parsed when shown). */
    load?: () => Molecule;
}

export type EntryKind = 'model' | 'record' | 'frame' | 'block';

export type MoleculeFormat = 'pdb' | 'pqr' | 'mmcif' | 'cif' | 'mol' | 'sdf' | 'mol2' | 'gro' | 'vasp' | 'xsf' | 'pw'
    | 'dcd' | 'xtc' | 'trr' | 'nc' | 'lammpstrj' | 'fchk' | 'wfn' | 'wfx' | 'molden' | 'out';

export interface MoleculeFile {
    format: MoleculeFormat;
    title: string;
    /** File-level metadata (id, classification, method, resolution...). */
    meta: [string, string][];
    entries: Entry[];
    entryKind: EntryKind;
    /** Parsing stopped early at a size cap; the rest of the file is not shown. */
    truncated: boolean;
}

/** An error the viewer turns into a translated message. */
export class MoleculeError extends Error {
    code: 'notPdb' | 'binary' | 'noAtoms' | 'badFormat';
    constructor(code: MoleculeError['code'], detail?: string) {
        super(detail ?? code);
        this.code = code;
    }
}

/** Resolve (and cache) an entry's molecule. */
export function entryMolecule(entry: Entry): Molecule {
    if (!entry.mol && entry.load) entry.mol = entry.load();
    if (!entry.mol) throw new MoleculeError('noAtoms');
    return entry.mol;
}

export function newAtom(partial: Partial<Atom> & Pick<Atom, 'el' | 'x' | 'y' | 'z'>): Atom {
    return {
        name: partial.el, resName: '', resSeq: 0, iCode: '', chain: '', hetero: false,
        b: 0, charge: 0, serial: 0, ...partial,
    };
}

/** Caps that keep a huge file from freezing the tab. */
export const LIMITS = {
    /** Bytes of text decoded at all. */
    maxBytes: 96 * 1024 * 1024,
    /** Atoms kept across every entry of a file. */
    maxTotalAtoms: 2_500_000,
    /** Entries (models / frames / records) listed. */
    maxEntries: 200_000,
    /** Bond perception is skipped above this many atoms in one entry. */
    maxPerceiveAtoms: 600_000,
    /** Bonds kept per entry. */
    maxBonds: 2_000_000,
    /**
     * Neighbour-candidate checks bond perception may make per atom, on
     * average. A real structure needs a few hundred (the 27 cells around an
     * atom); atoms piled into one cell make it n², which the budget stops.
     */
    bondChecksPerAtom: 1000,
} as const;

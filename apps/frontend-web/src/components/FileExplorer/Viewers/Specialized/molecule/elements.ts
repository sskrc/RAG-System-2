/**
 * Element and residue tables: symbols, radii, and the name heuristics the
 * formats without an element column need.
 */

const SYMBOLS = (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr '
    + 'Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu '
    + 'Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr '
    + 'Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'
).split(' ');

/** Covalent radii, Å (Cordero et al. 2008), by atomic number - 1. */
const COVALENT = [
    0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07, 1.05, 1.02, 1.06,
    2.03, 1.76, 1.70, 1.60, 1.53, 1.39, 1.39, 1.32, 1.26, 1.24, 1.32, 1.22, 1.22, 1.20, 1.19, 1.20, 1.20, 1.16,
    2.20, 1.95, 1.90, 1.75, 1.64, 1.54, 1.47, 1.46, 1.42, 1.39, 1.45, 1.44, 1.42, 1.39, 1.39, 1.38, 1.39, 1.40,
    2.44, 2.15, 2.07, 2.04, 2.03, 2.01, 1.99, 1.98, 1.98, 1.96, 1.94, 1.92, 1.92, 1.89, 1.90, 1.87, 1.87,
    1.75, 1.70, 1.62, 1.51, 1.44, 1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.40, 1.50, 1.50,
    2.60, 2.21, 2.15, 2.06, 2.00, 1.96, 1.90, 1.87, 1.80, 1.69,
];

/**
 * A lookup table that answers only for the keys written in it. A plain
 * `{...}` also answers `constructor`, `toString` and `__proto__` (and whatever
 * is planted on `Object.prototype` of the page), and the keys here come out of
 * the file being read: `BOND_TYPES['constructor']` was a function where a bond
 * order goes, and `?? fallback` does not catch a value that exists.
 */
export const table = <V>(entries: Record<string, V>): Record<string, V> =>
    Object.assign(Object.create(null) as Record<string, V>, entries);

/** Van der Waals radii, Å (Bondi 1964, Mantina 2009 for the main group). */
const VDW: Record<string, number> = table({
    H: 1.2, He: 1.4, Li: 1.82, Be: 1.53, B: 1.92, C: 1.7, N: 1.55, O: 1.52, F: 1.47, Ne: 1.54,
    Na: 2.27, Mg: 1.73, Al: 1.84, Si: 2.1, P: 1.8, S: 1.8, Cl: 1.75, Ar: 1.88, K: 2.75, Ca: 2.31,
    Sc: 2.11, Ni: 1.63, Cu: 1.4, Zn: 1.39, Ga: 1.87, Ge: 2.11, As: 1.85, Se: 1.9, Br: 1.85, Kr: 2.02,
    Rb: 3.03, Sr: 2.49, Pd: 1.63, Ag: 1.72, Cd: 1.58, In: 1.93, Sn: 2.17, Sb: 2.06, Te: 2.06, I: 1.98,
    Xe: 2.16, Cs: 3.43, Ba: 2.68, Pt: 1.75, Au: 1.66, Hg: 1.55, Tl: 1.96, Pb: 2.02, Bi: 2.07, Po: 1.97,
    At: 2.02, Rn: 2.2, Fr: 3.48, Ra: 2.83, U: 1.86,
});

const INDEX = new Map<string, number>(SYMBOLS.map((s, i) => [s, i]));

/** Deuterium keeps its own symbol (it is written as D in formulas) but H's sizes. */
const alias = (el: string) => (el === 'D' || el === 'T' ? 'H' : el);

const isElement = (s: string): boolean => INDEX.has(s) || s === 'D';

export function covalentRadius(el: string): number {
    const i = INDEX.get(alias(el));
    return i === undefined ? 1.5 : (COVALENT[i] ?? 1.6);
}

export function vdwRadius(el: string): number {
    return VDW[alias(el)] ?? 2.0;
}

/** Symbol of atomic number `z` (1 = H); "" when out of range. */
export const symbolOfAtomicNumber = (z: number): string => SYMBOLS[z - 1] ?? '';

/** "FE" / "fe" / "Fe3+" / "O2-" → "Fe" / "O"; "" when nothing element-like is there. */
export function normalizeElement(raw: string): string {
    const letters = raw.replace(/[^A-Za-z]/g, '');
    if (!letters) return '';
    const two = letters.length >= 2 ? letters[0].toUpperCase() + letters[1].toLowerCase() : '';
    if (two && isElement(two)) return two;
    const one = letters[0].toUpperCase();
    return isElement(one) ? one : '';
}

/** Residue names that are single ions, mapped to their element. */
const ION_RESIDUES: Record<string, string> = table({
    NA: 'Na', SOD: 'Na', 'NA+': 'Na', CL: 'Cl', CLA: 'Cl', 'CL-': 'Cl', K: 'K', POT: 'K', 'K+': 'K',
    CA: 'Ca', CAL: 'Ca', MG: 'Mg', ZN: 'Zn', ZN2: 'Zn', FE: 'Fe', FE2: 'Fe', CU: 'Cu', CU1: 'Cu', MN: 'Mn',
    CO: 'Co', NI: 'Ni', CD: 'Cd', LI: 'Li', RB: 'Rb', CS: 'Cs', BR: 'Br', IOD: 'I', I: 'I', F: 'F',
    HG: 'Hg', SR: 'Sr', BA: 'Ba', AL: 'Al', PT: 'Pt', AU: 'Au', AG: 'Ag',
});

/** Elements an all-caps organic atom name starts with, where the first letter decides. */
const ORGANIC_FIRST = new Set(['H', 'C', 'N', 'O', 'S', 'P']);

/**
 * Element from an upper-case atom name without an element column (PDB without
 * cols 77-78, PQR, GRO). "CA" in a protein is an alpha carbon, "CA" in a CA
 * residue is calcium - the residue decides.
 */
export function elementFromName(name: string, resName: string): string {
    const n = name.trim().toUpperCase();
    const res = resName.trim().toUpperCase();
    const letters = n.replace(/^[0-9]+/, '').replace(/[^A-Z].*$/, '');
    if (!letters) return 'X';
    const ion = ION_RESIDUES[res];
    if (ion && normalizeElement(letters) === ion) return ion;
    if (ORGANIC_FIRST.has(letters[0])) return letters[0];
    return normalizeElement(letters) || 'X';
}

/**
 * Element from the 4-character PDB atom-name field (cols 13-16). The PDB
 * convention right-justifies one-letter elements into col 14 (" CA " is
 * carbon) and starts two-letter ones at col 13 ("FE  " is iron), except that
 * four-character hydrogen names ("HD21") also start at col 13.
 */
export function elementFromPdbName(field: string, resName: string, hetero: boolean): string {
    const f = field.padEnd(4, ' ');
    if (f[0] === ' ' || /[0-9]/.test(f[0])) {
        const one = f[1].toUpperCase();
        if (isElement(one)) return one;
        return elementFromName(f, resName);
    }
    if (!hetero && ORGANIC_FIRST.has(f[0].toUpperCase())) return f[0].toUpperCase();
    return elementFromName(f, resName);
}

/**
 * Element from a crystallographic label, which is mixed case ("Cl1", "C12A",
 * "O1W"): the case tells a two-letter symbol from a one-letter one.
 */
export function elementFromLabel(label: string): string {
    const m = /^([A-Z][a-z]?)/.exec(label.trim());
    if (m) {
        if (isElement(m[1])) return m[1];
        if (isElement(m[1][0])) return m[1][0];
    }
    return normalizeElement(label) || 'X';
}

/* ───────────── residues ───────────── */

const WATER = new Set(['HOH', 'WAT', 'H2O', 'SOL', 'TIP', 'TIP3', 'TIP4', 'TIP5', 'SPC', 'DOD', 'T3P', 'T4P', 'OH2']);

export type ResidueClass = 'hydrophobic' | 'polar' | 'acidic' | 'basic' | 'special' | 'nucleic' | 'water' | 'other';

const CLASS_OF: Record<string, ResidueClass> = table<ResidueClass>({});
for (const r of ['ALA', 'VAL', 'LEU', 'ILE', 'MET', 'PHE', 'TRP', 'PRO', 'MSE']) CLASS_OF[r] = 'hydrophobic';
for (const r of ['SER', 'THR', 'CYS', 'ASN', 'GLN', 'TYR', 'CYX']) CLASS_OF[r] = 'polar';
for (const r of ['ASP', 'GLU', 'ASH', 'GLH']) CLASS_OF[r] = 'acidic';
for (const r of ['LYS', 'ARG', 'HIS', 'HID', 'HIE', 'HIP', 'HSD', 'HSE', 'HSP', 'LYN']) CLASS_OF[r] = 'basic';
for (const r of ['GLY']) CLASS_OF[r] = 'special';
for (const r of ['A', 'C', 'G', 'U', 'T', 'I', 'DA', 'DC', 'DG', 'DT', 'DU', 'DI', 'RA', 'RC', 'RG', 'RU', 'ADE', 'CYT', 'GUA', 'THY', 'URA']) CLASS_OF[r] = 'nucleic';

export function residueClass(resName: string): ResidueClass {
    const r = resName.toUpperCase();
    if (WATER.has(r)) return 'water';
    return CLASS_OF[r] ?? 'other';
}

/** A residue of a polymer (protein / nucleic acid), used to guess `hetero` in formats without the flag. */
export function isPolymerResidue(resName: string): boolean {
    const c = residueClass(resName);
    return c !== 'water' && c !== 'other';
}

export const isWater = (resName: string): boolean => WATER.has(resName.toUpperCase());

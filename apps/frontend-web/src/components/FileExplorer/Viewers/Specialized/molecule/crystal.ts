/**
 * First-principles crystal structures: VASP (POSCAR / CONTCAR / XDATCAR),
 * XCrySDen (XSF / AXSF) and the Quantum ESPRESSO `pw.x` input.
 *
 * Each one is a lattice plus atoms, mostly in fractional coordinates; the
 * parsers land in the shared `Molecule` with a `CellBox`, so the unit cell
 * is drawn by the same scene code as a CIF's. XDATCAR / AXSF and trajectories
 * become one entry per frame.
 */
import {
    LIMITS, MoleculeError, newAtom, type Atom, type CellBox, type Entry, type Molecule, type MoleculeFile,
} from './model';
import { normalizeElement, symbolOfAtomicNumber } from './elements';

type V3 = [number, number, number];
type Lattice = [V3, V3, V3];

const BOHR = 0.529177210903;

/** Fortran writes `1.0d0`; both exponent letters are numbers. */
const num = (s: string | undefined): number => (s === undefined ? Number.NaN : Number.parseFloat(s.replace(/[dD]/, 'e')));

const dot = (u: V3, v: V3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const cross = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const norm = (u: V3) => Math.hypot(u[0], u[1], u[2]);
const finite3 = (v: V3) => v.every(Number.isFinite);
const deg = (r: number) => (r * 180) / Math.PI;

function cellOf(l: Lattice): CellBox {
    const [a, b, c] = l;
    const la = norm(a), lb = norm(b), lc = norm(c);
    const angle = (u: V3, v: V3, lu: number, lv: number) => deg(Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (lu * lv || 1)))));
    return {
        origin: [0, 0, 0], a, b, c,
        params: { a: la, b: lb, c: lc, alpha: angle(b, c, lb, lc), beta: angle(a, c, la, lc), gamma: angle(a, b, la, lb) },
    };
}

const fracToCart = (f: V3, l: Lattice): V3 => [
    f[0] * l[0][0] + f[1] * l[1][0] + f[2] * l[2][0],
    f[0] * l[0][1] + f[1] * l[1][1] + f[2] * l[2][1],
    f[0] * l[0][2] + f[1] * l[1][2] + f[2] * l[2][2],
];

function cellMeta(cell: CellBox): [string, string][] {
    const p = cell.params!;
    return [
        ['cell', `${p.a.toFixed(3)} ${p.b.toFixed(3)} ${p.c.toFixed(3)} Å`],
        ['angles', `${p.alpha.toFixed(2)}° ${p.beta.toFixed(2)}° ${p.gamma.toFixed(2)}°`],
        ['volume', `${Math.abs(dot(cell.a, cross(cell.b, cell.c))).toFixed(3)} Å³`],
    ];
}

function moleculeOf(title: string, atoms: Atom[], lattice: Lattice | null): Molecule {
    return { title, atoms, bonds: [], needsBonds: true, props: [], cell: lattice ? cellOf(lattice) : undefined };
}

const nonBlank = (lines: string[], from: number) => {
    let i = from;
    while (i < lines.length && lines[i].trim() === '') i++;
    return i;
};

// ───────────── VASP ─────────────

interface VaspHeader {
    title: string;
    lattice: Lattice;
    /** Per-axis factor for Cartesian atom positions (the scaling line). */
    scale: V3;
    symbols: string[];
    counts: number[];
    /** Index of the line after the counts. */
    next: number;
}

function readVaspHeader(lines: string[], i: number): VaspHeader | null {
    if (i + 6 >= lines.length) return null;
    const title = lines[i].trim();
    const s = lines[i + 1].trim().split(/\s+/).map(num);
    if (s.length < 1 || !s.every(Number.isFinite)) return null;
    const raw: V3[] = [];
    for (let k = 0; k < 3; k++) {
        const v = lines[i + 2 + k].trim().split(/\s+/).slice(0, 3).map(num) as V3;
        if (v.length !== 3 || !finite3(v)) return null;
        raw.push(v);
    }
    let scale: V3 = s.length >= 3 ? [s[0], s[1], s[2]] : [s[0], s[0], s[0]];
    if (s.length === 1 && s[0] < 0) {
        // A negative scale is the cell volume wanted.
        const det = Math.abs(dot(raw[0] as V3, cross(raw[1] as V3, raw[2] as V3)));
        const k = det > 0 ? Math.cbrt(-s[0] / det) : 1;
        scale = [k, k, k];
    }
    const lattice = raw.map(v => [v[0] * scale[0], v[1] * scale[1], v[2] * scale[2]] as V3) as Lattice;
    const l5 = lines[i + 5].trim().split(/\s+/);
    let symbols: string[];
    let counts: number[];
    let next: number;
    if (Number.isFinite(num(l5[0])) && /^\d+$/.test(l5[0])) {
        // VASP 4: no symbol line; the title often names the species.
        counts = l5.map(Number);
        // Only a word that is exactly an element symbol counts ("Cubic BN" names no element).
        const fromTitle = title.split(/[\s,]+/).filter(w => w !== '' && normalizeElement(w) === w);
        symbols = counts.map((_, k) => (fromTitle.length === counts.length ? fromTitle[k] : 'X'));
        next = i + 6;
    } else {
        symbols = l5.map(w => normalizeElement(w.replace(/[/_:].*$/, '')) || 'X');
        counts = lines[i + 6].trim().split(/\s+/).map(Number);
        next = i + 7;
    }
    if (counts.length === 0 || counts.length !== symbols.length || !counts.every(n => Number.isInteger(n) && n >= 0)) return null;
    if (counts.reduce((x, y) => x + y, 0) === 0) return null;
    return { title, lattice, scale, symbols, counts, next };
}

/** Reads the coordinate block whose mode line (`Direct`, `Cartesian`, `Selective dynamics`) is at `i`. */
function readVaspAtoms(lines: string[], i: number, h: VaspHeader, hasMode = true): { atoms: Atom[]; next: number } {
    let j = i;
    let cart = false;
    if (hasMode) {
        if (/^\s*s/i.test(lines[j] ?? '')) j++;
        cart = /^\s*[ck]/i.test(lines[j] ?? '');
        j++;
    }
    const atoms: Atom[] = [];
    let serial = 0;
    for (let sp = 0; sp < h.counts.length; sp++) {
        for (let k = 0; k < h.counts[sp]; k++, j++) {
            const t = (lines[j] ?? '').trim().split(/\s+/);
            const v: V3 = [num(t[0]), num(t[1]), num(t[2])];
            if (!finite3(v)) throw new MoleculeError('badFormat', `line ${j + 1}`);
            const p = cart ? [v[0] * h.scale[0], v[1] * h.scale[1], v[2] * h.scale[2]] as V3 : fracToCart(v, h.lattice);
            atoms.push(newAtom({ el: h.symbols[sp], x: p[0], y: p[1], z: p[2], serial: ++serial }));
        }
    }
    return { atoms, next: j };
}

export function parseVasp(text: string, xdatcar: boolean): MoleculeFile {
    const lines = text.split(/\r?\n/);
    let h = readVaspHeader(lines, 0);
    if (!h) throw new MoleculeError('badFormat', 'POSCAR header');
    const entries: Entry[] = [];
    let truncated = false;
    let total = 0;
    let first: Molecule | null = null;
    let i = h.next;
    // Some writers separate the frames with a blank line and no `configuration` line at all.
    let bare = false;
    for (;;) {
        const hdr: VaspHeader = h;
        const n = hdr.counts.reduce((x, y) => x + y, 0);
        const start = i;
        const isBare = bare;
        const modeLine = (lines[start] ?? '').trim();
        const label = entries.length === 0 ? (hdr.title || modeLine) : isBare ? String(entries.length + 1) : modeLine.replace(/\s+/g, ' ');
        if (entries.length === 0) {
            const { atoms, next } = readVaspAtoms(lines, start, hdr);
            first = moleculeOf(hdr.title, atoms, hdr.lattice);
            entries.push({ label, mol: first });
            i = next;
        } else {
            entries.push({ label, load: () => moleculeOf(hdr.title, readVaspAtoms(lines, start, hdr, !isBare).atoms, hdr.lattice) });
            // Skip over the atoms without parsing them.
            i = start + (isBare ? 0 : 1) + n;
        }
        total += n;
        if (!xdatcar) break;
        if (total > LIMITS.maxTotalAtoms || entries.length >= LIMITS.maxEntries) { truncated = true; break; }
        const j = nonBlank(lines, i);
        if (j >= lines.length) break;
        bare = false;
        if (/configuration/i.test(lines[j])) { i = j; continue; }
        if (/^\s*[-+]?(\d+\.?\d*|\.\d+)(\s+[-+]?(\d+\.?\d*|\.\d+)){2}/.test(lines[j])) { i = j; bare = true; continue; }
        // A variable-cell run writes the whole header again for every frame.
        const next = readVaspHeader(lines, j);
        if (!next) break;
        h = next;
        i = next.next;
    }
    if (!first || first.atoms.length === 0) throw new MoleculeError('noAtoms');
    return {
        format: 'vasp', title: first.title, meta: cellMeta(first.cell!), entries, entryKind: 'frame', truncated,
    };
}

// ───────────── XSF / AXSF ─────────────

const symbolOf = (s: string): string => {
    if (/^\d+$/.test(s)) return symbolOfAtomicNumber(Number.parseInt(s, 10)) || 'X';
    return normalizeElement(s) || 'X';
};

const isAtomLine = (t: string[]) => t.length >= 4 && [t[1], t[2], t[3]].every(w => Number.isFinite(num(w)));

export function parseXsf(text: string): MoleculeFile {
    const lines = text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim());
    const entries: Entry[] = [];
    let lattice: Lattice | null = null;
    let periodic = false;
    let truncated = false;
    let total = 0;
    const addFrame = (label: string, atoms: Atom[]) => {
        if (atoms.length === 0) return;
        total += atoms.length;
        entries.push({ label, mol: moleculeOf('', atoms, lattice) });
    };
    for (let i = 0; i < lines.length; i++) {
        if (total > LIMITS.maxTotalAtoms || entries.length >= LIMITS.maxEntries) { truncated = true; break; }
        const t = lines[i].split(/\s+/);
        const key = t[0].toUpperCase();
        if (key === 'CRYSTAL' || key === 'SLAB' || key === 'POLYMER') periodic = true;
        else if (key === 'PRIMVEC' || key === 'CONVVEC') {
            const rows: V3[] = [];
            for (let k = 1; k <= 3; k++) rows.push((lines[i + k] ?? '').split(/\s+/).slice(0, 3).map(num) as V3);
            i += 3;
            if (key === 'PRIMVEC' && rows.every(r => r.length === 3 && finite3(r))) lattice = rows as Lattice;
        } else if (key === 'PRIMCOORD') {
            const n = Number.parseInt(lines[i + 1] ?? '', 10);
            const atoms: Atom[] = [];
            for (let k = 0; k < n && k < LIMITS.maxTotalAtoms; k++) {
                const a = (lines[i + 2 + k] ?? '').split(/\s+/);
                if (!isAtomLine(a)) break;
                atoms.push(newAtom({ el: symbolOf(a[0]), x: num(a[1]), y: num(a[2]), z: num(a[3]), serial: k + 1 }));
            }
            i += 1 + (Number.isFinite(n) ? n : 0);
            addFrame(t[1] ?? String(entries.length + 1), atoms);
        } else if (key === 'ATOMS') {
            const atoms: Atom[] = [];
            let k = i + 1;
            for (; k < lines.length; k++) {
                const a = lines[k].split(/\s+/);
                if (!isAtomLine(a)) break;
                atoms.push(newAtom({ el: symbolOf(a[0]), x: num(a[1]), y: num(a[2]), z: num(a[3]), serial: atoms.length + 1 }));
            }
            i = k - 1;
            // `lattice` is only the cell of a periodic file.
            addFrame(t[1] ?? String(entries.length + 1), atoms);
        } else if (key.startsWith('BEGIN_')) {
            // Volumetric data grids: not drawn here.
            while (i < lines.length && !lines[i].toUpperCase().startsWith('END_')) i++;
        }
    }
    if (entries.length === 0) throw new MoleculeError('noAtoms');
    if (!periodic) for (const e of entries) if (e.mol) e.mol.cell = undefined;
    const cell = entries[0].mol?.cell;
    return { format: 'xsf', title: '', meta: cell ? cellMeta(cell) : [], entries, entryKind: 'frame', truncated };
}

// ───────────── Quantum ESPRESSO pw.x input ─────────────

const CARDS = /^\s*(ATOMIC_SPECIES|ATOMIC_POSITIONS|K_POINTS|CELL_PARAMETERS|CONSTRAINTS|OCCUPATIONS|ATOMIC_FORCES|ADDITIONAL_K_POINTS|HUBBARD|SOLVENTS|ADDITIONAL_K_POINTS)\b/i;

/** Lattice vectors in units of alat for the Bravais lattices pw.x names by `ibrav`. */
function ibravLattice(ibrav: number, d: number[]): Lattice | null {
    const ba = d[2] ?? 1, ca = d[3] ?? 1;
    const s3 = Math.sqrt(3) / 2;
    switch (ibrav) {
        case 1: return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        case 2: return [[-0.5, 0, 0.5], [0, 0.5, 0.5], [-0.5, 0.5, 0]];
        case 3: return [[0.5, 0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, -0.5, 0.5]];
        case 4: return [[1, 0, 0], [-0.5, s3, 0], [0, 0, ca]];
        case 5: {
            const c = d[4] ?? 0;
            const tx = Math.sqrt((1 - c) / 2), ty = Math.sqrt((1 - c) / 6), tz = Math.sqrt((1 + 2 * c) / 3);
            return [[tx, -ty, tz], [0, 2 * ty, tz], [-tx, -ty, tz]];
        }
        case 6: return [[1, 0, 0], [0, 1, 0], [0, 0, ca]];
        case 7: return [[0.5, -0.5, ca / 2], [0.5, 0.5, ca / 2], [-0.5, -0.5, ca / 2]];
        case 8: return [[1, 0, 0], [0, ba, 0], [0, 0, ca]];
        case 9: return [[0.5, ba / 2, 0], [-0.5, ba / 2, 0], [0, 0, ca]];
        case 12: {
            const g = d[4] ?? 0;
            return [[1, 0, 0], [ba * g, ba * Math.sqrt(1 - g * g), 0], [0, 0, ca]];
        }
        case 14: {
            const ca_ = d[4] ?? 0, cb = d[5] ?? 0, cg = d[6] ?? 0;
            const sg = Math.sqrt(1 - cg * cg) || 1;
            const z = Math.sqrt(Math.max(0, 1 + 2 * ca_ * cb * cg - ca_ * ca_ - cb * cb - cg * cg)) / sg;
            return [[1, 0, 0], [ba * cg, ba * sg, 0], [ca * cb, (ca * (ca_ - cb * cg)) / sg, ca * z]];
        }
        default: return null;
    }
}

export function parsePw(text: string): MoleculeFile {
    const lines = text.split(/\r?\n/).map(l => l.replace(/[!#].*$/, ''));
    const firstCard = lines.findIndex(l => CARDS.test(l));
    if (firstCard < 0) throw new MoleculeError('badFormat', 'ATOMIC_POSITIONS');
    const nml = lines.slice(0, firstCard).join('\n');
    const get = (name: string) => {
        const m = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*([^\\s,]+)`, 'i').exec(nml);
        return m ? num(m[1]) : Number.NaN;
    };
    const ibrav = get('ibrav');
    // celldm(1..6) in bohr / ratios; the A B C cosAB form is the same thing in Å.
    const d: number[] = [0, 0, 0, 0, 0, 0, 0];
    for (let k = 1; k <= 6; k++) d[k] = get(`celldm\\(\\s*${k}\\s*\\)`);
    let alatA = d[1] * BOHR;
    if (!Number.isFinite(alatA) || alatA <= 0) {
        const A = get('A');
        if (Number.isFinite(A) && A > 0) {
            alatA = A;
            d[2] = get('B') / A;
            d[3] = get('C') / A;
            const cosAB = get('cosAB'), cosAC = get('cosAC'), cosBC = get('cosBC');
            if (ibrav === 14) { d[4] = cosBC; d[5] = cosAC; d[6] = cosAB; } else d[4] = cosAB;
        } else alatA = 0;
    }
    const prefix = /prefix\s*=\s*'([^']*)'/i.exec(nml)?.[1] ?? '';

    let lattice: Lattice | null = null;
    let positions: { unit: string; rows: string[][] } | null = null;
    for (let i = firstCard; i < lines.length; i++) {
        const l = lines[i];
        const card = CARDS.exec(l)?.[1].toUpperCase();
        if (card === 'CELL_PARAMETERS') {
            const unit = /\b(alat|bohr|angstrom)\b/i.exec(l)?.[1].toLowerCase() ?? (alatA > 0 ? 'alat' : 'bohr');
            const alatInline = /alat\s*=\s*([^\s)]+)/i.exec(l);
            let scale = 1;
            if (unit === 'bohr') scale = BOHR;
            else if (unit === 'alat') scale = alatInline ? num(alatInline[1]) * BOHR : alatA;
            const rows: V3[] = [];
            for (let k = 1; k <= 3; k++) rows.push((lines[i + k] ?? '').trim().split(/\s+/).slice(0, 3).map(w => num(w) * scale) as V3);
            if (rows.every(r => r.length === 3 && finite3(r))) lattice = rows as Lattice;
            if (unit === 'alat' && alatInline && alatA <= 0) alatA = num(alatInline[1]) * BOHR;
            i += 3;
        } else if (card === 'ATOMIC_POSITIONS') {
            const unit = /\b(alat|bohr|angstrom|crystal_sg|crystal)\b/i.exec(l)?.[1].toLowerCase() ?? 'alat';
            const rows: string[][] = [];
            let k = i + 1;
            for (; k < lines.length; k++) {
                if (lines[k].trim() === '' || CARDS.test(lines[k])) break;
                rows.push(lines[k].trim().split(/\s+/));
            }
            positions = { unit, rows };
            i = k - 1;
        }
    }
    if (!positions || positions.rows.length === 0) throw new MoleculeError('noAtoms');
    if (!lattice && Number.isFinite(ibrav) && ibrav !== 0 && alatA > 0) {
        const unit = ibravLattice(ibrav, d);
        if (unit) lattice = unit.map(v => v.map(x => x * alatA) as V3) as Lattice;
    }
    const { unit, rows } = positions;
    const crystal = unit.startsWith('crystal');
    if (crystal && !lattice) throw new MoleculeError('badFormat', Number.isFinite(ibrav) ? `ibrav = ${ibrav}` : 'cell');
    const k = unit === 'bohr' ? BOHR : unit === 'alat' ? (alatA || BOHR) : 1;
    const atoms: Atom[] = [];
    for (const r of rows) {
        const v: V3 = [num(r[1]), num(r[2]), num(r[3])];
        if (!finite3(v)) throw new MoleculeError('badFormat', r.join(' '));
        const p = crystal ? fracToCart(v, lattice!) : [v[0] * k, v[1] * k, v[2] * k] as V3;
        atoms.push(newAtom({ el: normalizeElement(r[0]) || 'X', name: r[0], x: p[0], y: p[1], z: p[2], serial: atoms.length + 1 }));
        if (atoms.length >= LIMITS.maxTotalAtoms) break;
    }
    const mol = moleculeOf(prefix, atoms, lattice);
    return {
        format: 'pw', title: prefix, meta: mol.cell ? cellMeta(mol.cell) : [],
        entries: [{ label: prefix || '1', mol }], entryKind: 'frame', truncated: false,
    };
}

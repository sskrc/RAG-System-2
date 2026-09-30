/**
 * Bond perception for formats that carry no connectivity (PDB, CIF, GRO,
 * PQR): two atoms are bonded when their distance is under the sum of their
 * covalent radii plus a tolerance.
 *
 * Neighbours come from a spatial hash with a cell as wide as the longest
 * possible bond, so each atom only looks at the 27 cells around it: O(n)
 * rather than O(n²), which is what makes a 100k-atom structure take tens of
 * milliseconds instead of minutes.
 */
import { LIMITS, type Bond, type Molecule } from './model';
import { covalentRadius, isWater } from './elements';

/** Å added to the radius sum (Jmol uses the same 0.45). */
export const BOND_TOLERANCE = 0.45;
/** Closer than this is a clash or a duplicate, not a bond. */
const MIN_DIST = 0.4;

export interface PerceiveResult {
    bonds: Bond[];
    /** Perception was skipped or stopped at a cap. */
    capped: boolean;
}

export function perceiveBonds(mol: Pick<Molecule, 'atoms'>, maxAtoms: number = LIMITS.maxPerceiveAtoms): PerceiveResult {
    const atoms = mol.atoms;
    const n = atoms.length;
    if (n > maxAtoms) return { bonds: [], capped: true };
    if (n < 2) return { bonds: [], capped: false };

    const rad = new Float32Array(n);
    const water = new Uint8Array(n);
    const hyd = new Uint8Array(n);
    let maxR = 0;
    for (let i = 0; i < n; i++) {
        const a = atoms[i];
        rad[i] = covalentRadius(a.el);
        if (rad[i] > maxR) maxR = rad[i];
        water[i] = isWater(a.resName) ? 1 : 0;
        hyd[i] = a.el === 'H' || a.el === 'D' ? 1 : 0;
    }
    const cellSize = 2 * maxR + BOND_TOLERANCE;
    const inv = 1 / cellSize;

    // Hash cells into a power-of-two table; each atom keeps its integer cell
    // so a hash collision is told apart from a real neighbour.
    let size = 1;
    while (size < n * 2) size <<= 1;
    const mask = size - 1;
    const head = new Int32Array(size).fill(-1);
    const next = new Int32Array(n);
    const cx = new Int32Array(n), cy = new Int32Array(n), cz = new Int32Array(n);
    const hash = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (let i = 0; i < n; i++) {
        const a = atoms[i];
        cx[i] = Math.floor(a.x * inv);
        cy[i] = Math.floor(a.y * inv);
        cz[i] = Math.floor(a.z * inv);
        const h = hash(cx[i], cy[i], cz[i]);
        next[i] = head[h];
        head[h] = i;
    }

    const bonds: Bond[] = [];
    let capped = false;
    // The hash is O(n) only while atoms are spread out: when they share a cell
    // every pair is compared, and pairs closer than MIN_DIST are skipped
    // without counting towards maxBonds. A PDB with every atom at the same
    // point froze the tab for minutes (PA-208).
    let checksLeft = 1_000_000 + LIMITS.bondChecksPerAtom * n;
    const visited = new Int32Array(27);
    outer:
    for (let i = 0; i < n; i++) {
        const a = atoms[i];
        let nv = 0;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            const X = cx[i] + dx, Y = cy[i] + dy, Z = cz[i] + dz;
            const h = hash(X, Y, Z);
            // Two neighbour cells can share a bucket; walk each bucket once.
            let dup = false;
            for (let k = 0; k < nv; k++) if (visited[k] === h) { dup = true; break; }
            if (dup) continue;
            visited[nv++] = h;
            for (let j = head[h]; j >= 0; j = next[j]) {
                if (--checksLeft < 0) { capped = true; break outer; }
                if (j >= i) continue;
                // Only pairs whose cells really are adjacent.
                if (Math.abs(cx[j] - cx[i]) > 1 || Math.abs(cy[j] - cy[i]) > 1 || Math.abs(cz[j] - cz[i]) > 1) continue;
                const b = atoms[j];
                // Waters are not bonded to each other (their H...O distance
                // across a hydrogen bond is under the cut-off in ice).
                if (water[i] && water[j] && (a.resSeq !== b.resSeq || a.chain !== b.chain)) continue;
                if (hyd[i] && hyd[j]) {
                    // H–H only as H2; within a residue the cut-off would bond geminal Hs.
                    const d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
                    if (d2 > 0.8 * 0.8 || d2 < MIN_DIST * MIN_DIST) continue;
                    bonds.push({ a: j, b: i, order: 1 });
                    continue;
                }
                const lim = rad[i] + rad[j] + BOND_TOLERANCE;
                const ddx = a.x - b.x, ddy = a.y - b.y, ddz = a.z - b.z;
                const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
                if (d2 > lim * lim || d2 < MIN_DIST * MIN_DIST) continue;
                bonds.push({ a: j, b: i, order: 1 });
                if (bonds.length >= LIMITS.maxBonds) { capped = true; break outer; }
            }
        }
    }
    return { bonds, capped };
}

/**
 * The bonds an entry is drawn with: the file's own, or perceived ones with
 * any explicit CONECT bonds laid over them (CONECT carries bond orders and
 * ligand-metal links the distance rule would miss).
 */
export function resolveBonds(mol: Molecule): { bonds: Bond[]; perceived: boolean; capped: boolean } {
    if (!mol.needsBonds) return { bonds: mol.bonds, perceived: !!mol.perceived, capped: mol.perceived === 'capped' };
    const { bonds, capped } = perceiveBonds(mol);
    if (mol.extraBonds?.length) {
        const key = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
        const byKey = new Map<number, Bond>();
        for (const b of bonds) byKey.set(key(b.a, b.b), b);
        for (const e of mol.extraBonds) {
            const k = key(e.a, e.b);
            const cur = byKey.get(k);
            if (cur) cur.order = e.order;
            else { const nb = { ...e }; byKey.set(k, nb); bonds.push(nb); }
        }
    }
    // Cached on the molecule: switching entries back and forth is free.
    mol.bonds = bonds;
    mol.needsBonds = false;
    mol.perceived = capped ? 'capped' : 'yes';
    return { bonds, perceived: true, capped };
}

export interface CubeHeader {
    title: string;
    comment: string;
    natoms: number;
    nx: number;
    ny: number;
    nz: number;
}

/**
 * The header of a Gaussian cube file: two comment lines, then the atom count
 * and the three grid axes, each line led by its count. A negative atom count
 * marks orbital data and a negative axis count Angstrom units; the sizes are
 * the magnitudes. Null when the lines are not that (a 3D LUT is also `.cube`).
 */
export function parseCubeHeader(value: string): CubeHeader | null {
    const lines = value.split('\n', 6);
    if (lines.length < 6) return null;
    const counts = lines.slice(2, 6).map(line => Number(line.trim().split(/\s+/)[0]));
    if (!counts.every(Number.isInteger) || counts.slice(1).some(n => n === 0)) return null;
    const [natoms, nx, ny, nz] = counts.map(Math.abs);
    return { title: lines[0].trim() || 'Untitled', comment: lines[1].trim(), natoms, nx, ny, nz };
}

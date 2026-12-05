/**
 * Molecular-dynamics trajectories as one `MoleculeFile` whose entries are
 * frames: CHARMM/NAMD DCD, GROMACS XTC and TRR, Amber NetCDF, LAMMPS dump.
 * Only the frame index is built up front; each frame's coordinates are
 * decoded when it is shown. These files carry no topology (atom names,
 * elements, bonds), so atoms are drawn as unnamed points, except in a LAMMPS
 * dump with an `element` column.
 */
import { MoleculeError, newAtom, type Atom, type CellBox, type Entry, type Molecule, type MoleculeFile } from './model';
import { indexXtc, readXtcFrame } from './xtc';
import { looksLikeNetcdf3, parseNetcdf3, readNcVar, type NcFile } from './netcdf3';
import { normalizeElement } from './elements';

export type TrajectoryFormat = 'dcd' | 'xtc' | 'trr' | 'nc' | 'lammpstrj';

export const TRAJECTORY_EXTENSIONS: ReadonlySet<string> = new Set<TrajectoryFormat>(['dcd', 'xtc', 'trr', 'nc', 'lammpstrj']);

const MAX_FRAMES = 200_000;
/** Atoms a frame may hold before it is refused (a frame is one Float32Array plus one Atom each). */
const MAX_ATOMS = 1_500_000;

const atomsOf = (coords: ArrayLike<number>, n: number, scale: number): Atom[] => {
    const atoms: Atom[] = new Array<Atom>(n);
    for (let i = 0; i < n; i++) {
        atoms[i] = newAtom({ el: 'X', x: coords[i * 3] * scale, y: coords[i * 3 + 1] * scale, z: coords[i * 3 + 2] * scale, name: '', serial: i + 1 });
    }
    return atoms;
};

/** A box from three edge vectors (Å), or none when degenerate. */
const boxFromVectors = (a: number[], b: number[], c: number[]): CellBox | undefined => {
    const len = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
    if (!(len(a) > 0 && len(b) > 0 && len(c) > 0)) return undefined;
    return { origin: [0, 0, 0], a: [a[0], a[1], a[2]], b: [b[0], b[1], b[2]], c: [c[0], c[1], c[2]] };
};

/** Edge vectors from lengths and angles (degrees): a along x, b in the xy plane. */
const boxFromParams = (la: number, lb: number, lc: number, alpha: number, beta: number, gamma: number): CellBox | undefined => {
    if (!(la > 0 && lb > 0 && lc > 0) || ![alpha, beta, gamma].every(v => v > 0 && v < 180)) return undefined;
    const r = Math.PI / 180;
    const ca = Math.cos(alpha * r), cb = Math.cos(beta * r), cg = Math.cos(gamma * r), sg = Math.sin(gamma * r);
    const cx = lc * cb;
    const cy = (lc * (ca - cb * cg)) / sg;
    const cz = Math.sqrt(Math.max(0, lc * lc - cx * cx - cy * cy));
    return boxFromVectors([la, 0, 0], [lb * cg, lb * sg, 0], [cx, cy, cz]);
};

const wrap = (title: string, format: TrajectoryFormat, n: number, labels: string[], load: (i: number) => Molecule, truncated: boolean, meta: [string, string][]): MoleculeFile => {
    if (labels.length === 0) throw new MoleculeError('noAtoms');
    // Only the frame on screen stays decoded: playing a long trajectory would otherwise keep every frame's atoms.
    let shown = -1;
    const entries: Entry[] = labels.map((label, i) => ({
        label,
        load: () => {
            if (shown >= 0 && shown !== i) entries[shown].mol = undefined;
            shown = i;
            return load(i);
        },
    }));
    return { format, title, meta: [['atomsPerFrame', String(n)], ...meta], entries, entryKind: 'frame', truncated };
};

// ───────────── XTC ─────────────

function parseXtc(b: Uint8Array, headTruncated: boolean): MoleculeFile {
    let idx;
    try { idx = indexXtc(b); } catch { throw new MoleculeError('badFormat', 'XTC'); }
    if (idx.natoms > MAX_ATOMS) throw new MoleculeError('badFormat', 'too many atoms');
    const offsets = idx.offsets.slice(0, MAX_FRAMES);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const labels = offsets.map((o, i) => `${i + 1} · t=${Number(dv.getFloat32(o + 12).toPrecision(7))} ps`);
    return wrap('', 'xtc', idx.natoms, labels, i => {
        let f;
        try { f = readXtcFrame(b, offsets[i], idx.natoms); } catch { throw new MoleculeError('badFormat', 'XTC frame'); }
        const box = f.box;
        const cell = boxFromVectors([box[0] * 10, box[1] * 10, box[2] * 10], [box[3] * 10, box[4] * 10, box[5] * 10], [box[6] * 10, box[7] * 10, box[8] * 10]);
        return { title: '', atoms: atomsOf(f.coords, idx.natoms, 10), bonds: [], needsBonds: false, props: [['step', String(f.step)], ['time (ps)', String(f.time)]], cell };
    }, idx.truncated || headTruncated, []);
}

// ───────────── TRR ─────────────

interface TrrFrame {
    natoms: number;
    double: boolean;
    boxSize: number;
    xSize: number;
    /** Absolute offsets of the time stamp, the box and the positions. */
    timeAt: number;
    boxAt: number;
    xAt: number;
}

function indexTrr(b: Uint8Array): { frames: TrrFrame[]; truncated: boolean } {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const frames: TrrFrame[] = [];
    let p = 0;
    let truncated = false;
    while (p + 84 <= b.length) {
        if (dv.getInt32(p) !== 1993) { if (frames.length === 0) throw new Error('trr magic'); break; }
        const slen = dv.getInt32(p + 8);
        if (slen < 0 || slen > 64) break;
        let q = p + 12 + ((slen + 3) & ~3);
        if (q + 52 > b.length) { truncated = true; break; }
        // ir, e, box, vir, pres, top, sym, x, v, f sizes, then natoms, step, nre
        const [ir, e, box, vir, pres, top, sym, x, v, f] = Array.from({ length: 10 }, (_, i) => dv.getInt32(q + i * 4));
        q += 40;
        const natoms = dv.getInt32(q);
        q += 12;
        const nreal = box > 0 ? box / 9 : natoms > 0 ? (x || v || f) / (natoms * 3) : 4;
        const double = nreal === 8;
        const dataAt = q + 2 * nreal;
        const end = dataAt + ir + e + box + vir + pres + top + sym + x + v + f;
        if (end > b.length) { truncated = true; break; }
        frames.push({ natoms, double, boxSize: box, xSize: x, timeAt: q, boxAt: dataAt + ir + e, xAt: dataAt + ir + e + box + vir + pres + top + sym });
        p = end;
    }
    if (frames.length === 0) throw new Error('trr frame');
    return { frames, truncated };
}

function parseTrr(b: Uint8Array, headTruncated: boolean): MoleculeFile {
    let idx;
    try { idx = indexTrr(b); } catch { throw new MoleculeError('badFormat', 'TRR'); }
    const withX = idx.frames.filter(f => f.xSize > 0 && f.natoms > 0);
    if (withX.length === 0) throw new MoleculeError('noAtoms');
    const natoms = withX[0].natoms;
    if (natoms > MAX_ATOMS) throw new MoleculeError('badFormat', 'too many atoms');
    const frames = withX.filter(f => f.natoms === natoms).slice(0, MAX_FRAMES);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const rd = (f: TrrFrame, o: number) => (f.double ? dv.getFloat64(o) : dv.getFloat32(o));
    const labels = frames.map((f, i) => `${i + 1} · t=${Number(rd(f, f.timeAt).toPrecision(7))} ps`);
    return wrap('', 'trr', natoms, labels, i => {
        const f = frames[i];
        const size = f.double ? 8 : 4;
        let cell: CellBox | undefined;
        if (f.boxSize >= 9 * size) {
            const v = (k: number) => rd(f, f.boxAt + k * size) * 10;
            cell = boxFromVectors([v(0), v(1), v(2)], [v(3), v(4), v(5)], [v(6), v(7), v(8)]);
        }
        const coords = new Float64Array(natoms * 3);
        for (let k = 0; k < natoms * 3; k++) coords[k] = rd(f, f.xAt + k * size);
        return { title: '', atoms: atomsOf(coords, natoms, 10), bonds: [], needsBonds: false, props: [], cell };
    }, idx.truncated || headTruncated, [['precision', frames[0].double ? 'double' : 'single']]);
}

// ───────────── DCD ─────────────

function parseDcd(b: Uint8Array, headTruncated: boolean): MoleculeFile {
    if (b.length < 112) throw new MoleculeError('badFormat', 'DCD');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const little = dv.getInt32(0, true) === 84;
    if (!little && dv.getInt32(0, false) !== 84) throw new MoleculeError('badFormat', 'DCD');
    if (String.fromCharCode(b[4], b[5], b[6], b[7]) !== 'CORD') throw new MoleculeError('badFormat', 'DCD');
    const i32 = (o: number) => dv.getInt32(o, little);
    const icntrl = (k: number) => i32(8 + k * 4);
    const hasCell = icntrl(10) !== 0;
    let p = 8 + 80 + 4;
    const titleLen = i32(p);
    p += 4 + titleLen + 4;
    if (i32(p) !== 4) throw new MoleculeError('badFormat', 'DCD');
    const natoms = i32(p + 4);
    p += 12;
    if (natoms <= 0 || natoms > MAX_ATOMS) throw new MoleculeError('badFormat', 'DCD atoms');
    const cellBytes = hasCell ? 56 : 0;
    const frameBytes = cellBytes + 3 * (8 + 4 * natoms);
    const count = Math.min(MAX_FRAMES, Math.floor((b.length - p) / frameBytes));
    const declared = icntrl(0);
    const first = p;
    const delta = dv.getFloat32(8 + 9 * 4, little);
    const step0 = icntrl(1);
    const stride = icntrl(2);
    const labels = Array.from({ length: count }, (_, i) => `${i + 1} · step ${step0 + i * stride}`);
    const title = String.fromCharCode(...b.subarray(8 + 80 + 4 + 4 + 4, 8 + 80 + 4 + 4 + 4 + Math.min(80, titleLen))).replace(/\0/g, '').trim();
    return wrap(title, 'dcd', natoms, labels, i => {
        let o = first + i * frameBytes;
        let cell: CellBox | undefined;
        if (hasCell) {
            const c = Array.from({ length: 6 }, (_, k) => dv.getFloat64(o + 4 + k * 8, little));
            // New files store cosines of the angles, old ones the angles; the order is a, γ, b, β, α, c.
            const isCos = Math.abs(c[1]) <= 1 && Math.abs(c[3]) <= 1 && Math.abs(c[4]) <= 1;
            const ang = (v: number) => (isCos ? (Math.acos(Math.max(-1, Math.min(1, v))) * 180) / Math.PI : v);
            cell = boxFromParams(c[0], c[2], c[5], ang(c[4]), ang(c[3]), ang(c[1]));
            o += cellBytes;
        }
        const coords = new Float32Array(natoms * 3);
        for (let axis = 0; axis < 3; axis++) {
            const base = o + axis * (8 + 4 * natoms) + 4;
            for (let k = 0; k < natoms; k++) coords[k * 3 + axis] = dv.getFloat32(base + k * 4, little);
        }
        return { title, atoms: atomsOf(coords, natoms, 1), bonds: [], needsBonds: false, props: [], cell };
    }, headTruncated || (declared > 0 && declared > count && count < MAX_FRAMES && b.length - p < declared * frameBytes), [
        ...(delta > 0 && Number.isFinite(delta) ? [['timestepAkma', String(Number(delta.toPrecision(5)))] as [string, string]] : []),
    ]);
}

// ───────────── Amber NetCDF ─────────────

function parseAmberNc(b: Uint8Array, headTruncated: boolean): MoleculeFile {
    let nc: NcFile;
    try { nc = parseNetcdf3(b); } catch { throw new MoleculeError('badFormat', 'NetCDF'); }
    const coordVar = nc.vars.get('coordinates');
    if (!coordVar || coordVar.dims.length < 3) throw new MoleculeError('badFormat', 'no "coordinates" variable');
    const natoms = nc.dims[coordVar.dims[1]]?.length ?? 0;
    if (natoms <= 0 || natoms > MAX_ATOMS) throw new MoleculeError('badFormat', 'atoms');
    const frames = Math.min(nc.records, MAX_FRAMES);
    const times = nc.vars.has('time') ? Array.from({ length: Math.min(frames, 50_000) }, (_, i) => readNcVar(nc, 'time', i)?.[0]) : [];
    const labels = Array.from({ length: frames }, (_, i) => (times[i] !== undefined ? `${i + 1} · t=${Number(times[i]!.toPrecision(7))} ps` : String(i + 1)));
    return wrap(nc.attrs.get('title') ?? '', 'nc', natoms, labels, i => {
        const c = readNcVar(nc, 'coordinates', i);
        if (!c) throw new MoleculeError('badFormat', 'frame');
        const lens = readNcVar(nc, 'cell_lengths', i);
        const angs = readNcVar(nc, 'cell_angles', i);
        const cell = lens && angs ? boxFromParams(lens[0], lens[1], lens[2], angs[0], angs[1], angs[2]) : undefined;
        return { title: '', atoms: atomsOf(c, natoms, 1), bonds: [], needsBonds: false, props: [], cell };
    }, headTruncated || nc.records > frames, [['program', nc.attrs.get('program') ?? ''], ['conventions', nc.attrs.get('Conventions') ?? '']].filter(([, v]) => v) as [string, string][]);
}

// ───────────── LAMMPS dump ─────────────

function parseLammps(text: string, headTruncated: boolean): MoleculeFile {
    const starts: number[] = [];
    const re = /^ITEM: TIMESTEP/gm;
    for (let m = re.exec(text); m && starts.length < MAX_FRAMES; m = re.exec(text)) starts.push(m.index);
    if (starts.length === 0) throw new MoleculeError('badFormat', 'LAMMPS dump');
    const frameText = (i: number) => text.substring(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
    const readFrame = (i: number): Molecule => {
        const lines = frameText(i).split(/\r?\n/);
        const step = lines[1]?.trim() ?? '';
        const n = Number.parseInt(lines[3] ?? '', 10);
        if (!Number.isFinite(n) || n < 0 || n > MAX_ATOMS) throw new MoleculeError('badFormat', 'atom count');
        const boxHead = lines[4] ?? '';
        const bounds = [lines[5], lines[6], lines[7]].map(l => (l ?? '').trim().split(/\s+/).map(Number));
        const colsLine = lines[8] ?? '';
        const cols = colsLine.replace('ITEM: ATOMS', '').trim().split(/\s+/);
        const col = (...names: string[]) => names.map(nm => cols.indexOf(nm)).find(k => k >= 0) ?? -1;
        const ix = col('x', 'xu', 'xs', 'xsu');
        const iy = col('y', 'yu', 'ys', 'ysu');
        const iz = col('z', 'zu', 'zs', 'zsu');
        if (ix < 0 || iy < 0 || iz < 0) throw new MoleculeError('badFormat', 'no coordinate columns');
        const scaled = cols[ix] === 'xs' || cols[ix] === 'xsu';
        const idCol = col('id');
        const typeCol = col('type');
        const elCol = col('element');
        const lo = bounds.map(v => v[0]);
        const len = bounds.map(v => v[1] - v[0]);
        const rows: { id: number; atom: Atom }[] = [];
        for (let k = 0; k < n; k++) {
            const f = (lines[9 + k] ?? '').trim().split(/\s+/);
            if (f.length <= Math.max(ix, iy, iz)) continue;
            const c = [Number(f[ix]), Number(f[iy]), Number(f[iz])].map((v, a) => (scaled ? lo[a] + v * len[a] : v));
            const id = idCol >= 0 ? Number(f[idCol]) : k + 1;
            const el = elCol >= 0 ? normalizeElement(f[elCol]) || 'X' : 'X';
            rows.push({ id, atom: newAtom({ el, x: c[0], y: c[1], z: c[2], name: typeCol >= 0 ? `type ${f[typeCol]}` : '', serial: id }) });
        }
        if (idCol >= 0) rows.sort((a, b) => a.id - b.id);
        const cell = len.every(v => v > 0) ? boxFromVectors([len[0], 0, 0], [0, len[1], 0], [0, 0, len[2]]) : undefined;
        if (cell) cell.origin = [lo[0], lo[1], lo[2]];
        return { title: boxHead.replace('ITEM: BOX BOUNDS', '').trim(), atoms: rows.map(r => r.atom), bonds: [], needsBonds: false, props: [['timestep', step]], cell };
    };
    const labels = starts.map((_, i) => `${i + 1} · step ${(frameText(i).split('\n', 2)[1] ?? '').trim()}`);
    const n0 = Number.parseInt(frameText(0).split('\n')[3] ?? '', 10) || 0;
    return wrap('', 'lammpstrj', n0, labels, readFrame, headTruncated, []);
}

export function parseTrajectory(bytes: Uint8Array, ext: string, headTruncated: boolean): MoleculeFile {
    switch (ext) {
        case 'xtc': return parseXtc(bytes, headTruncated);
        case 'trr': return parseTrr(bytes, headTruncated);
        case 'dcd': return parseDcd(bytes, headTruncated);
        case 'nc':
            if (!looksLikeNetcdf3(bytes)) throw new MoleculeError('badFormat', 'not NetCDF-3');
            return parseAmberNc(bytes, headTruncated);
        case 'lammpstrj': return parseLammps(new TextDecoder().decode(bytes), headTruncated);
        default: throw new MoleculeError('badFormat', ext);
    }
}

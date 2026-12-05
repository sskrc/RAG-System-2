/**
 * Quantum-chemistry files, read for what a structure viewer shows: the
 * geometry (or the geometries of an optimisation), the energy, the charges
 * and the vibrations. Gaussian formatted checkpoint (`.fchk`), AIM wavefunction
 * (`.wfn`, `.wfx`), Molden and the text output of Gaussian and ORCA (`.out`).
 * Orbitals, basis sets and densities are not drawn.
 */
import { MoleculeError, newAtom, type Atom, type Entry, type Molecule, type MoleculeFile, type MoleculeFormat } from './model';
import { normalizeElement, symbolOfAtomicNumber } from './elements';

export type QchemFormat = 'fchk' | 'wfn' | 'wfx' | 'molden' | 'out';

export const QCHEM_EXTENSIONS: ReadonlySet<string> = new Set<QchemFormat>(['fchk', 'wfn', 'wfx', 'molden', 'out']);

const BOHR = 0.529177210903;
const MAX_GEOMETRIES = 3000;

/** A `.out` that is a Gaussian or ORCA log (the only outputs read). */
export const looksLikeQchemOutput = (head: Uint8Array): boolean => {
    const s = new TextDecoder().decode(head.subarray(0, Math.min(head.length, 8192)));
    return /Entering Gaussian System|Gaussian, Inc\.|\* O\s+R\s+C\s+A \*|Gaussian 09|Gaussian 16/.test(s);
};

const fmtE = (v: number) => `${v.toFixed(8)} Eh`;

const molOf = (atoms: Atom[], title: string, props: [string, string][] = []): Molecule =>
    ({ title, atoms, bonds: [], needsBonds: true, props });

const elOf = (symbolOrName: string): string => normalizeElement(symbolOrName.replace(/[^A-Za-z]/g, '')) || 'X';

const file = (format: QchemFormat, title: string, meta: [string, string][], entries: Entry[], truncated = false): MoleculeFile => {
    if (entries.length === 0 || (entries[0].mol?.atoms.length ?? 0) === 0 && !entries[0].load) throw new MoleculeError('noAtoms');
    return { format: format as MoleculeFormat, title, meta, entries, entryKind: entries.length > 1 ? 'frame' : 'model', truncated };
};

// ───────────── fchk ─────────────

interface FchkSection { type: string; values: (number | string)[] }

function readFchk(lines: string[]): Map<string, FchkSection> {
    const out = new Map<string, FchkSection>();
    for (let i = 2; i < lines.length; i++) {
        const m = /^(\S.{0,39}?)\s+([IRC])\s+(?:N=\s*(\d+)|(\S.*?))\s*$/.exec(lines[i]);
        if (!m) continue;
        const [, name, type, count, scalar] = m;
        if (scalar !== undefined) { out.set(name, { type, values: [type === 'C' ? scalar : Number(scalar.replace('D', 'E'))] }); continue; }
        const n = Number(count);
        const values: (number | string)[] = [];
        let j = i + 1;
        if (type === 'C') { out.set(name, { type, values: [lines.slice(j, j + Math.ceil(n / 5)).join('').trim()] }); continue; }
        while (values.length < n && j < lines.length) {
            for (const tok of lines[j].trim().split(/\s+/)) if (tok && values.length < n) values.push(Number(tok.replace('D', 'E')));
            j++;
        }
        out.set(name, { type, values });
        i = j - 1;
    }
    return out;
}

function parseFchk(text: string): MoleculeFile {
    const lines = text.split(/\r?\n/);
    const sec = readFchk(lines);
    const nums = (k: string) => (sec.get(k)?.values ?? []) as number[];
    const z = nums('Atomic numbers');
    const xyz = nums('Current cartesian coordinates');
    if (z.length === 0 || xyz.length < z.length * 3) throw new MoleculeError('noAtoms');
    const charges = nums('Mulliken Charges');
    const atoms = z.map((zz, i) => newAtom({
        el: symbolOfAtomicNumber(zz) || 'X', x: xyz[3 * i] * BOHR, y: xyz[3 * i + 1] * BOHR, z: xyz[3 * i + 2] * BOHR,
        serial: i + 1, charge: charges.length === z.length ? charges[i] : 0,
    }));
    const head = (lines[1] ?? '').trim().split(/\s+/);
    const meta: [string, string][] = [];
    if (head.length >= 3) meta.push(['job', head[0]], ['method', head[1]], ['basis', head[2]]);
    const scalar = (k: string) => nums(k)[0];
    if (scalar('Total Energy') !== undefined) meta.push(['energy', fmtE(scalar('Total Energy'))]);
    if (scalar('Charge') !== undefined) meta.push(['charge', String(scalar('Charge'))]);
    if (scalar('Multiplicity') !== undefined) meta.push(['multiplicity', String(scalar('Multiplicity'))]);
    if (scalar('Number of basis functions') !== undefined) meta.push(['basisFunctions', String(scalar('Number of basis functions'))]);
    if (scalar('Number of electrons') !== undefined) meta.push(['electrons', String(scalar('Number of electrons'))]);
    const title = (lines[0] ?? '').trim();
    return file('fchk', title, meta, [{ label: title || 'geometry', mol: molOf(atoms, title) }]);
}

// ───────────── wfn / wfx ─────────────

function parseWfn(text: string): MoleculeFile {
    const lines = text.split(/\r?\n/);
    const atoms: Atom[] = [];
    for (let i = 2; i < lines.length; i++) {
        const m = /^\s*([A-Za-z][A-Za-z0-9]?)\s+\d+\s+\(CENTRE\s+\d+\)(.*)CHARGE\s*=\s*([\d.]+)/.exec(lines[i]);
        if (!m) { if (atoms.length) break; continue; }
        const v = [...m[2].matchAll(/-?\d+\.\d+/g)].map(x => Number(x[0]));
        if (v.length < 3) continue;
        atoms.push(newAtom({ el: elOf(m[1]), x: v[0] * BOHR, y: v[1] * BOHR, z: v[2] * BOHR, serial: atoms.length + 1 }));
    }
    if (atoms.length === 0) throw new MoleculeError('noAtoms');
    const meta: [string, string][] = [];
    const head = /GAUSSIAN\s+(\d+)\s+MOL ORBITALS\s+(\d+)\s+PRIMITIVES/.exec(lines[1] ?? '');
    if (head) meta.push(['orbitals', head[1]], ['primitives', head[2]]);
    const en = /TOTAL ENERGY\s*=\s*(-?[\d.]+)/.exec(text.slice(-4000));
    if (en) meta.push(['energy', fmtE(Number(en[1]))]);
    const vir = /VIRIAL\(-V\/T\)\s*=\s*(-?[\d.]+)/.exec(text.slice(-4000));
    if (vir) meta.push(['virial', vir[1]]);
    const title = (lines[0] ?? '').trim();
    return file('wfn', title, meta, [{ label: title || 'geometry', mol: molOf(atoms, title) }]);
}

const wfxTag = (text: string, name: string): string | null => {
    const open = `<${name}>`;
    const a = text.indexOf(open);
    if (a < 0) return null;
    const b = text.indexOf(`</${name}>`, a);
    return b < 0 ? null : text.substring(a + open.length, b).trim();
};

function parseWfx(text: string): MoleculeFile {
    const z = (wfxTag(text, 'Atomic Numbers') ?? '').split(/\s+/).filter(Boolean).map(Number);
    const xyz = (wfxTag(text, 'Nuclear Cartesian Coordinates') ?? '').split(/\s+/).filter(Boolean).map(Number);
    const names = (wfxTag(text, 'Nuclear Names') ?? '').split(/\s+/).filter(Boolean);
    if (z.length === 0 || xyz.length < z.length * 3) throw new MoleculeError('noAtoms');
    const atoms = z.map((zz, i) => newAtom({
        el: symbolOfAtomicNumber(zz) || elOf(names[i] ?? ''), name: names[i] ?? '', x: xyz[3 * i] * BOHR, y: xyz[3 * i + 1] * BOHR, z: xyz[3 * i + 2] * BOHR, serial: i + 1,
    }));
    const meta: [string, string][] = [];
    const add = (key: string, tag: string, fmt: (s: string) => string = s => s) => { const v = wfxTag(text, tag); if (v) meta.push([key, fmt(v)]); };
    add('energy', 'Energy = T + Vne + Vee + Vnn', s => fmtE(Number(s)));
    add('charge', 'Net Charge');
    add('electrons', 'Number of Electrons');
    add('multiplicity', 'Electronic Spin Multiplicity');
    add('orbitals', 'Number of Occupied Molecular Orbitals');
    add('primitives', 'Number of Primitives');
    add('virial', 'Virial Ratio (-V/T)', s => Number(s).toFixed(6));
    const title = wfxTag(text, 'Title') ?? '';
    return file('wfx', title, meta, [{ label: title || 'geometry', mol: molOf(atoms, title) }]);
}

// ───────────── molden ─────────────

function parseMolden(text: string): MoleculeFile {
    const sections = new Map<string, { arg: string; lines: string[] }>();
    let cur: { arg: string; lines: string[] } | null = null;
    for (const raw of text.split(/\r?\n/)) {
        const m = /^\s*\[([^\]]+)\]\s*(.*)$/.exec(raw);
        if (m) {
            cur = { arg: m[2].trim(), lines: [] };
            const key = m[1].trim().toLowerCase();
            // The sample files repeat `[Molden Format]`; the first section of each name wins.
            if (!sections.has(key)) sections.set(key, cur);
            continue;
        }
        if (cur && raw.trim()) cur.lines.push(raw.trim());
    }
    const atomSec = sections.get('atoms');
    if (!atomSec) throw new MoleculeError('noAtoms');
    const unit = /au|bohr/i.test(atomSec.arg) ? BOHR : 1;
    const atoms = atomSec.lines.map((l, i) => {
        const f = l.split(/\s+/);
        const zNum = Number(f[2]);
        return newAtom({
            el: (Number.isInteger(zNum) && symbolOfAtomicNumber(zNum)) || elOf(f[0]), name: f[0], x: Number(f[3]) * unit, y: Number(f[4]) * unit, z: Number(f[5]) * unit, serial: i + 1,
        });
    }).filter(a => Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
    if (atoms.length === 0) throw new MoleculeError('noAtoms');
    const title = (sections.get('title')?.lines ?? []).join(' ');
    const entries: Entry[] = [{ label: 'geometry', mol: molOf(atoms, title) }];

    // [GEOMETRIES] XYZ: an optimisation, one xyz block per step.
    const geoms = sections.get('geometries');
    if (geoms) {
        const conv = (sections.get('geoconv')?.lines ?? []);
        const energyAt = conv.findIndex(l => /^energy/i.test(l));
        const energies = energyAt >= 0 ? conv.slice(energyAt + 1).map(Number).filter(Number.isFinite) : [];
        const ls = geoms.lines;
        entries.length = 0;
        for (let i = 0; i < ls.length && entries.length < MAX_GEOMETRIES;) {
            const n = Number.parseInt(ls[i], 10);
            if (!Number.isFinite(n) || n <= 0 || i + 2 + n > ls.length + 1) break;
            const rows = ls.slice(i + 2, i + 2 + n);
            const frame = rows.map((l, k) => {
                const f = l.split(/\s+/);
                return newAtom({ el: elOf(f[0]), name: f[0], x: Number(f[1]), y: Number(f[2]), z: Number(f[3]), serial: k + 1 });
            });
            const e = energies[entries.length];
            entries.push({ label: `${entries.length + 1}${e !== undefined ? ` · ${e.toFixed(6)} Eh` : ''}`, mol: molOf(frame, title, e !== undefined ? [['energy', fmtE(e)]] : []) });
            i += 2 + n;
        }
        if (entries.length === 0) entries.push({ label: 'geometry', mol: molOf(atoms, title) });
    }

    // [FREQ] with [FR-COORD] / [FR-NORM-COORD]: one displaced geometry per mode.
    const freqs = (sections.get('freq')?.lines ?? []).map(Number).filter(Number.isFinite);
    const norm = sections.get('fr-norm-coord');
    const frCoord = sections.get('fr-coord');
    const meta: [string, string][] = [];
    if (freqs.length > 0) meta.push(['frequencies', String(freqs.length)]);
    if (freqs.length > 0 && norm) {
        const base = (frCoord?.lines.length === atoms.length
            ? frCoord.lines.map(l => { const f = l.split(/\s+/); return [Number(f[1]) * BOHR, Number(f[2]) * BOHR, Number(f[3]) * BOHR]; })
            : atoms.map(a => [a.x, a.y, a.z])) as number[][];
        const modes: number[][][] = [];
        for (const l of norm.lines) {
            if (/^vibration/i.test(l)) { modes.push([]); continue; }
            const f = l.split(/\s+/).map(Number);
            if (modes.length && f.length >= 3 && f.every(Number.isFinite)) modes[modes.length - 1].push([f[0], f[1], f[2]]);
        }
        modes.forEach((mode, k) => {
            if (mode.length !== atoms.length || k >= freqs.length) return;
            const longest = Math.max(...mode.map(d => Math.hypot(d[0], d[1], d[2]))) || 1;
            const s = 0.7 / longest;
            const shifted = atoms.map((a, i) => newAtom({ ...a, x: base[i][0] + s * mode[i][0], y: base[i][1] + s * mode[i][1], z: base[i][2] + s * mode[i][2] }));
            const f = freqs[k];
            entries.push({ label: `ν${k + 1} · ${f.toFixed(1)} cm⁻¹${f < 0 ? ' (imaginary)' : ''}`, mol: molOf(shifted, title, [['frequency (cm⁻¹)', f.toFixed(2)]]) });
        });
    }
    return file('molden', title, meta, entries);
}

// ───────────── Gaussian / ORCA output ─────────────

const SCF_DONE = /SCF Done:\s+E\(([^)]+)\)\s*=\s*(-?\d+\.\d+)/;

function parseGaussianOut(lines: string[]): MoleculeFile {
    const std: Atom[][] = [];
    const inp: Atom[][] = [];
    const energies: number[] = [];
    const freqs: number[] = [];
    // Gaussian prints the frequencies twice with `freq=hpmodes` (`--` and `---`): one set is enough.
    const freqsHp: number[] = [];
    let mulliken: { at: number; charges: number[] } | null = null;
    let route = '';
    let method = '';
    let normal = false;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!route && /^ #/.test(l)) route = l.trim();
        const orient = /^\s+(Standard|Input) orientation:/.exec(l);
        if (orient) {
            const rows: Atom[] = [];
            for (let k = i + 5; k < lines.length && !/^\s*-{10,}/.test(lines[k]); k++) {
                const f = lines[k].trim().split(/\s+/);
                if (f.length < 6) break;
                const z = Number(f[1]);
                rows.push(newAtom({ el: z === 0 ? 'X' : symbolOfAtomicNumber(z) || 'X', x: Number(f[3]), y: Number(f[4]), z: Number(f[5]), serial: Number(f[0]) }));
            }
            const into = orient[1] === 'Standard' ? std : inp;
            if (rows.length && into.length < MAX_GEOMETRIES) into.push(rows);
            continue;
        }
        const scf = SCF_DONE.exec(l);
        if (scf) { energies.push(Number(scf[2])); method = scf[1]; continue; }
        const fr = /Frequencies (-{2,3})\s+(.*)$/.exec(l);
        if (fr) { for (const v of fr[2].trim().split(/\s+/)) if (Number.isFinite(Number(v))) (fr[1].length === 2 ? freqs : freqsHp).push(Number(v)); continue; }
        if (/^\s*Mulliken charges:/.test(l)) {
            const charges: number[] = [];
            for (let k = i + 2; k < lines.length; k++) {
                const f = lines[k].trim().split(/\s+/);
                if (f.length >= 3 && /^\d+$/.test(f[0]) && Number.isFinite(Number(f[2]))) charges.push(Number(f[2])); else break;
            }
            mulliken = { at: std.length || inp.length, charges };
        }
        if (/Normal termination of Gaussian/.test(l)) normal = true;
    }
    if (freqs.length === 0) freqs.push(...freqsHp);
    const geoms = std.length > 0 ? std : inp;
    if (geoms.length === 0) throw new MoleculeError('noAtoms');
    // One SCF energy per geometry in an optimisation; fewer in a frequency-only run.
    const aligned = energies.length >= geoms.length ? energies.slice(energies.length - geoms.length) : [];
    const entries: Entry[] = geoms.map((atoms, i) => {
        if (mulliken && mulliken.charges.length === atoms.length && i === geoms.length - 1) atoms.forEach((a, k) => { a.charge = mulliken!.charges[k]; });
        const e = aligned[i] ?? (i === geoms.length - 1 ? energies[energies.length - 1] : undefined);
        return { label: `${i + 1}${e !== undefined ? ` · ${e.toFixed(6)} Eh` : ''}`, mol: molOf(atoms, '', e !== undefined ? [['energy', fmtE(e)]] : []) };
    });
    const meta: [string, string][] = [['program', 'Gaussian']];
    if (route) meta.push(['route', route]);
    if (method) meta.push(['method', method]);
    if (energies.length) meta.push(['energy', fmtE(energies[energies.length - 1])]);
    if (freqs.length) meta.push(['frequencies', `${freqs.length} (${freqs.slice(0, 6).map(v => v.toFixed(1)).join(', ')}${freqs.length > 6 ? ', …' : ''} cm⁻¹)`]);
    meta.push(['termination', normal ? 'normal' : 'incomplete']);
    return file('out', route, meta, entries);
}

function parseOrcaOut(lines: string[]): MoleculeFile {
    const geoms: Atom[][] = [];
    const energies: number[] = [];
    const freqs: number[] = [];
    let charges: number[] = [];
    let version = '';
    let input = '';
    let normal = false;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!version) { const v = /Program Version\s+(\S+)/.exec(l); if (v) version = v[1]; }
        if (!input) { const v = /^\|\s*\d+>\s*!\s*(.*)$/.exec(l); if (v) input = v[1].trim(); }
        if (l.startsWith('CARTESIAN COORDINATES (ANGSTROEM)')) {
            const rows: Atom[] = [];
            for (let k = i + 2; k < lines.length && lines[k].trim(); k++) {
                const f = lines[k].trim().split(/\s+/);
                if (f.length < 4) break;
                rows.push(newAtom({ el: elOf(f[0]), name: f[0], x: Number(f[1]), y: Number(f[2]), z: Number(f[3]), serial: rows.length + 1 }));
            }
            if (rows.length && geoms.length < MAX_GEOMETRIES) geoms.push(rows);
        } else if (l.startsWith('FINAL SINGLE POINT ENERGY')) {
            energies.push(Number(l.split(/\s+/).pop()));
        } else if (l.startsWith('VIBRATIONAL FREQUENCIES')) {
            freqs.length = 0;
            for (let k = i + 3; k < lines.length; k++) {
                const f = /^\s*\d+:\s+(-?\d+\.\d+)\s+cm/.exec(lines[k]);
                if (f) { if (Number(f[1]) !== 0) freqs.push(Number(f[1])); } else if (!/^\s*$|Scaling/.test(lines[k])) break;
            }
        } else if (l.startsWith('MULLIKEN ATOMIC CHARGES')) {
            charges = [];
            for (let k = i + 2; k < lines.length; k++) {
                const f = /^\s*\d+\s+\w+\s*:\s+(-?\d+\.\d+)/.exec(lines[k]);
                if (f) charges.push(Number(f[1])); else break;
            }
        } else if (/ORCA TERMINATED NORMALLY/.test(l)) normal = true;
    }
    if (geoms.length === 0) throw new MoleculeError('noAtoms');
    const entries: Entry[] = geoms.map((atoms, i) => {
        if (i === geoms.length - 1 && charges.length === atoms.length) atoms.forEach((a, k) => { a.charge = charges[k]; });
        const e = energies.length >= geoms.length ? energies[energies.length - geoms.length + i] : i === geoms.length - 1 ? energies[energies.length - 1] : undefined;
        return { label: `${i + 1}${e !== undefined ? ` · ${e.toFixed(6)} Eh` : ''}`, mol: molOf(atoms, '', e !== undefined ? [['energy', fmtE(e)]] : []) };
    });
    const meta: [string, string][] = [['program', `ORCA${version ? ` ${version}` : ''}`]];
    if (input) meta.push(['route', input]);
    if (energies.length) meta.push(['energy', fmtE(energies[energies.length - 1])]);
    if (freqs.length) meta.push(['frequencies', `${freqs.length} (${freqs.slice(0, 6).map(v => v.toFixed(1)).join(', ')}${freqs.length > 6 ? ', …' : ''} cm⁻¹)`]);
    meta.push(['termination', normal ? 'normal' : 'incomplete']);
    return file('out', input, meta, entries);
}

function parseQchemOut(text: string): MoleculeFile {
    const head = text.slice(0, 20000);
    const lines = text.split(/\r?\n/);
    if (/\* O\s+R\s+C\s+A \*/.test(head)) return parseOrcaOut(lines);
    if (/Gaussian/.test(head)) return parseGaussianOut(lines);
    throw new MoleculeError('badFormat', 'not a Gaussian or ORCA output');
}

export function parseQchemText(text: string, ext: string): MoleculeFile {
    switch (ext) {
        case 'fchk': return parseFchk(text);
        case 'wfn': return parseWfn(text);
        case 'wfx': return parseWfx(text);
        case 'molden': return parseMolden(text);
        case 'out': return parseQchemOut(text);
        default: throw new MoleculeError('badFormat', ext);
    }
}

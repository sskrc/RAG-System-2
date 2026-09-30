/**
 * PDB (.pdb / .ent) and PQR.
 *
 * PDB is fixed-column; PQR is the same record vocabulary written as
 * whitespace-separated fields with a charge and a radius where PDB has
 * occupancy and B. Both keep bonds implicit for standard residues, so the
 * entries come back with `needsBonds` and CONECT records as `extraBonds`.
 */
import { LIMITS, MoleculeError, newAtom, type Atom, type Bond, type BondOrder, type Entry, type Molecule, type MoleculeFile } from './model';
import { elementFromName, elementFromPdbName, normalizeElement } from './elements';

const col = (line: string, from: number, to: number) => line.substring(from - 1, to);
const num = (s: string) => {
    const v = Number.parseFloat(s);
    return Number.isFinite(v) ? v : 0;
};

interface RawModel {
    label: string;
    atoms: Atom[];
    /** CONECT records written inside this model (MODEL ... ENDMDL). */
    conect: number[][];
}

/** Parse PDB (default) or PQR text. */
export function parsePdb(text: string, pqr = false): MoleculeFile {
    const meta: [string, string][] = [];
    let title = '';
    let compnd = '';
    let header = '';
    let idCode = '';
    let date = '';
    let method = '';
    let resolution = '';
    const models: RawModel[] = [];
    let cur: RawModel | null = null;
    let total = 0;
    let truncated = false;
    let firstAlt = '';
    /** CONECT records outside any model: they apply to every model. */
    const conect: number[][] = [];

    const len = text.length;
    let pos = 0;
    while (pos < len) {
        let end = text.indexOf('\n', pos);
        if (end < 0) end = len;
        let line = text.substring(pos, end);
        pos = end + 1;
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const rec = line.substring(0, 6);

        if (rec === 'ATOM  ' || rec === 'HETATM' || (pqr && (rec.startsWith('ATOM') || rec.startsWith('HETATM')))) {
            if (total >= LIMITS.maxTotalAtoms) { truncated = true; break; }
            const hetero = rec.startsWith('HETATM');
            const atom = pqr ? pqrAtom(line, hetero) : pdbAtom(line, hetero);
            if (!atom) continue;
            if (!pqr) {
                const alt = line[16] ?? ' ';
                if (alt !== ' ') {
                    if (!firstAlt) firstAlt = alt;
                    if (alt !== firstAlt) continue;
                }
            }
            if (!cur) { cur = { label: '1', atoms: [], conect: [] }; models.push(cur); }
            cur.atoms.push(atom);
            total++;
        } else if (rec === 'MODEL ' || rec === 'MODEL') {
            if (models.length >= LIMITS.maxEntries) { truncated = true; break; }
            const n = line.substring(6).trim() || String(models.length + 1);
            // A MODEL after atoms that were not in one (or a second MODEL
            // without ENDMDL) starts a new entry either way.
            if (cur && cur.atoms.length === 0) cur.label = n;
            else { cur = { label: n, atoms: [], conect: [] }; models.push(cur); }
        } else if (rec === 'ENDMDL') {
            cur = null;
        } else if (rec === 'CONECT') {
            const ids: number[] = [];
            for (let c = 7; c <= 27; c += 5) {
                const s = col(line, c, c + 4).trim();
                if (!s) continue;
                const v = Number.parseInt(s, 10);
                if (Number.isFinite(v)) ids.push(v);
            }
            if (ids.length === 0) {
                // Some writers drop the column discipline.
                for (const s of line.substring(6).trim().split(/\s+/)) {
                    const v = Number.parseInt(s, 10);
                    if (Number.isFinite(v)) ids.push(v);
                }
            }
            // Inside a model the records are that model's; a writer that
            // repeats them per model would otherwise have every pair counted
            // once per model, which reads as a double or triple bond.
            if (ids.length >= 2) (cur ? cur.conect : conect).push(ids);
        } else if (rec === 'HEADER') {
            header = col(line, 11, 50).trim();
            date = col(line, 51, 59).trim();
            idCode = col(line, 63, 66).trim();
        } else if (rec === 'TITLE ') {
            const s = col(line, 11, 80).trim();
            title = title ? `${title} ${s}` : s;
        } else if (rec === 'COMPND') {
            const s = col(line, 11, 80).trim();
            const m = /MOLECULE:\s*(.*?);?\s*$/.exec(s);
            if (m) compnd = compnd ? `${compnd}; ${m[1]}` : m[1];
        } else if (rec === 'EXPDTA') {
            method = col(line, 11, 80).trim();
        } else if (rec === 'REMARK' && col(line, 8, 10) === '  2' && !resolution) {
            const m = /RESOLUTION\.\s*([0-9.]+)\s*ANGSTROM/.exec(line);
            if (m) resolution = `${m[1]} Å`;
        } else if (rec.trim() === 'END' && models.length > 0) {
            // END terminates the file; anything after it is not structure.
            break;
        }
    }

    const nonEmpty = models.filter(m => m.atoms.length > 0);
    if (nonEmpty.length === 0) throw new MoleculeError('noAtoms');

    if (idCode) meta.push(['id', idCode]);
    if (header) meta.push(['classification', header]);
    if (compnd) meta.push(['compound', compnd]);
    if (method) meta.push(['method', method]);
    if (resolution) meta.push(['resolution', resolution]);
    if (date) meta.push(['date', date]);

    const displayTitle = title || compnd || idCode || '';
    const entries: Entry[] = nonEmpty.map(m => {
        const mol: Molecule = { title: displayTitle, atoms: m.atoms, bonds: [], needsBonds: true, props: [] };
        if (conect.length === 0 && m.conect.length === 0) return { label: m.label, mol };
        // Resolved for the model that is shown, like an SDF record: resolving
        // every model at parse time cost models x CONECT rows, minutes for an
        // MD trajectory with CONECT (PA-187).
        return {
            label: m.label,
            load: () => ({ ...mol, extraBonds: buildConect(m.atoms, m.conect.length ? conect.concat(m.conect) : conect) }),
        };
    });
    return { format: pqr ? 'pqr' : 'pdb', title: displayTitle, meta, entries, entryKind: 'model', truncated };
}

function pdbAtom(line: string, hetero: boolean): Atom | null {
    if (line.length < 54) return null;
    const x = Number.parseFloat(col(line, 31, 38));
    const y = Number.parseFloat(col(line, 39, 46));
    const z = Number.parseFloat(col(line, 47, 54));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    const nameField = col(line, 13, 16);
    const resName = col(line, 18, 20).trim();
    const elCol = normalizeElement(col(line, 77, 78).trim());
    const el = elCol || elementFromPdbName(nameField, resName, hetero);
    const chargeStr = col(line, 79, 80).trim();
    let charge = 0;
    if (chargeStr) {
        const m = /^([0-9])([+-])$|^([+-])([0-9])$/.exec(chargeStr);
        if (m) charge = Number(m[1] ?? m[4]) * ((m[2] ?? m[3]) === '-' ? -1 : 1);
    }
    return newAtom({
        el, x, y, z,
        name: nameField.trim(),
        resName,
        chain: col(line, 22, 22).trim(),
        resSeq: Number.parseInt(col(line, 23, 26), 10) || 0,
        iCode: col(line, 27, 27).trim(),
        hetero,
        b: line.length >= 66 ? num(col(line, 61, 66)) : 0,
        charge,
        serial: Number.parseInt(col(line, 7, 11), 10) || 0,
    });
}

/**
 * PQR: `ATOM serial name resName [chain] resSeq x y z charge radius`. The
 * chain is optional, which is what the token count tells apart.
 */
function pqrAtom(line: string, hetero: boolean): Atom | null {
    const t = line.trim().split(/\s+/);
    // Some writers glue the record to the serial ("HETATM12345").
    if (/^(ATOM|HETATM)\d+$/.test(t[0])) t.splice(0, 1, t[0].replace(/\d+$/, ''), t[0].replace(/^\D+/, ''));
    let chain = '';
    let rest: string[];
    if (t.length >= 11) { chain = t[4]; rest = t.slice(5); }
    else if (t.length === 10) rest = t.slice(4);
    else return pdbAtom(line, hetero);
    const [seq, xs, ys, zs, qs] = rest;
    const x = Number.parseFloat(xs), y = Number.parseFloat(ys), z = Number.parseFloat(zs);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return pdbAtom(line, hetero);
    const name = t[2];
    const resName = t[3];
    return newAtom({
        el: elementFromName(name, resName),
        x, y, z, name, resName, chain,
        resSeq: Number.parseInt(seq, 10) || 0,
        iCode: seq.replace(/^-?\d+/, ''),
        hetero,
        charge: num(qs),
        serial: Number.parseInt(t[1], 10) || 0,
    });
}

/**
 * CONECT → bonds. A pair listed twice on the same atom's records is a double
 * bond (the PDB's own convention), three times a triple.
 */
function buildConect(atoms: Atom[], conect: number[][]): Bond[] {
    const bySerial = new Map<number, number>();
    for (let i = 0; i < atoms.length; i++) if (!bySerial.has(atoms[i].serial)) bySerial.set(atoms[i].serial, i);
    const counts = new Map<string, number>();
    for (const ids of conect) {
        const a = bySerial.get(ids[0]);
        if (a === undefined) continue;
        for (let k = 1; k < ids.length && k <= 4; k++) {
            const b = bySerial.get(ids[k]);
            if (b === undefined || b === a) continue;
            const key = `${a}>${b}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    }
    const pairs = new Map<string, Bond>();
    for (const [key, n] of counts) {
        const [a, b] = key.split('>').map(Number);
        const lo = Math.min(a, b), hi = Math.max(a, b);
        const k = `${lo}-${hi}`;
        const order = Math.min(3, n) as BondOrder;
        const prev = pairs.get(k);
        if (!prev) pairs.set(k, { a: lo, b: hi, order });
        else if (order > prev.order) prev.order = order;
    }
    return [...pairs.values()];
}

/**
 * CIF: both mmCIF (macromolecules, `_atom_site.Cartn_x`) and small-molecule
 * crystallographic CIF (`_atom_site_fract_x` + `_cell_*`).
 *
 * Tags are normalised to lower case with the `.` of DDL2 folded into `_`,
 * so `_atom_site.Cartn_x` and `_atom_site_Cartn_x` are the same key.
 */
import { LIMITS, MoleculeError, newAtom, type Atom, type CellBox, type Entry, type Molecule, type MoleculeFile } from './model';
import { elementFromLabel, isPolymerResidue, normalizeElement } from './elements';

export interface CifLoop {
    tags: string[];
    /** Row-major values, `tags.length` per row. */
    values: string[];
}

export interface CifBlock {
    name: string;
    items: Map<string, string>;
    loops: CifLoop[];
}

const normTag = (t: string) => t.toLowerCase().replace(/\./g, '_');

/**
 * Tokenise a CIF text into blocks. Handles `'…'` / `"…"` quoting (a quote
 * only closes before whitespace), `;` text fields, comments and `loop_`.
 */
export function parseCifBlocks(text: string): CifBlock[] {
    const blocks: CifBlock[] = [];
    let block: CifBlock | null = null;
    let loop: CifLoop | null = null;
    let loopReadingTags = false;
    let pendingTag: string | null = null;
    const len = text.length;
    let i = 0;
    let lineStart = true;

    const ensureBlock = () => {
        if (!block) { block = { name: '', items: new Map(), loops: [] }; blocks.push(block); }
        return block;
    };
    const value = (v: string) => {
        if (pendingTag !== null) { ensureBlock().items.set(pendingTag, v); pendingTag = null; return; }
        if (loop) { loopReadingTags = false; loop.values.push(v); }
    };

    while (i < len) {
        const ch = text.charCodeAt(i);
        if (ch === 10) { lineStart = true; i++; continue; }
        if (ch === 32 || ch === 9 || ch === 13) { i++; continue; }
        if (ch === 35 /* # */) {
            const e = text.indexOf('\n', i);
            i = e < 0 ? len : e;
            continue;
        }
        if (ch === 59 /* ; */ && lineStart) {
            // Text field: runs until a line starting with ';'.
            let e = text.indexOf('\n;', i + 1);
            if (e < 0) e = len;
            let v = text.substring(i + 1, e);
            if (v.endsWith('\r')) v = v.slice(0, -1);
            value(v.trim());
            i = e + 2;
            lineStart = false;
            continue;
        }
        lineStart = false;
        if (ch === 39 || ch === 34) {
            const q = text[i];
            let j = i + 1;
            while (j < len) {
                if (text[j] === q && (j + 1 >= len || /\s/.test(text[j + 1]))) break;
                if (text[j] === '\n') break;
                j++;
            }
            value(text.substring(i + 1, j));
            i = j + 1;
            continue;
        }
        let j = i;
        while (j < len) {
            const c = text.charCodeAt(j);
            if (c === 32 || c === 9 || c === 10 || c === 13) break;
            j++;
        }
        const tok = text.substring(i, j);
        i = j;
        if (tok[0] === '_') {
            const tag = normTag(tok);
            if (loop && loopReadingTags) { loop.tags.push(tag); continue; }
            loop = null;
            pendingTag = tag;
            continue;
        }
        const low = tok.length <= 5 ? tok.toLowerCase() : '';
        if (low === 'loop_') {
            loop = { tags: [], values: [] };
            ensureBlock().loops.push(loop);
            loopReadingTags = true;
            pendingTag = null;
            continue;
        }
        if (tok.length > 5 && tok.substring(0, 5).toLowerCase() === 'data_') {
            block = { name: tok.substring(5), items: new Map(), loops: [] };
            blocks.push(block);
            loop = null;
            pendingTag = null;
            continue;
        }
        if (low === 'stop_' || (tok.length > 5 && tok.substring(0, 5).toLowerCase() === 'save_')) { loop = null; continue; }
        value(tok);
    }
    return blocks.filter(b => b.items.size > 0 || b.loops.length > 0);
}

/** Loop that holds `tag`, with a column accessor. */
function findLoop(block: CifBlock, tag: string) {
    for (const l of block.loops) {
        const c = l.tags.indexOf(tag);
        if (c >= 0) return l;
    }
    return null;
}

const colOf = (l: CifLoop, ...tags: string[]) => {
    for (const t of tags) {
        const c = l.tags.indexOf(t);
        if (c >= 0) return c;
    }
    return -1;
};

/** "1.234(5)" → 1.234; "?" / "." → NaN. */
export const cifNum = (s: string | undefined): number => {
    if (s === undefined || s === '?' || s === '.') return Number.NaN;
    const p = s.indexOf('(');
    return Number.parseFloat(p >= 0 ? s.substring(0, p) : s);
};

const unknown = (s: string | undefined) => s === undefined || s === '?' || s === '.';

/** Item value, or the single value of a one-row loop (mmCIF writes both). */
function item(block: CifBlock, tag: string): string | undefined {
    const v = block.items.get(tag);
    if (v !== undefined) return unknown(v) ? undefined : v;
    const l = findLoop(block, tag);
    if (!l || l.values.length === 0) return undefined;
    const r = l.values[l.tags.indexOf(tag)];
    return unknown(r) ? undefined : r;
}

export function parseCif(text: string): MoleculeFile {
    const blocks = parseCifBlocks(text);
    const entries: Entry[] = [];
    const meta: [string, string][] = [];
    let title = '';
    let truncated = false;
    let total = 0;
    let isMm = false;

    for (const block of blocks) {
        const l = findLoop(block, '_atom_site_cartn_x');
        if (l) {
            isMm = true;
            const res = mmcifModels(l, LIMITS.maxTotalAtoms - total);
            total += res.count;
            truncated ||= res.truncated;
            const t = item(block, '_struct_title') ?? item(block, '_entry_id') ?? block.name;
            if (!title) title = t;
            if (meta.length === 0) {
                const push = (k: string, tag: string) => { const v = item(block, tag); if (v) meta.push([k, v]); };
                push('id', '_entry_id');
                push('classification', '_struct_keywords_pdbx_keywords');
                push('method', '_exptl_method');
                const r = item(block, '_refine_ls_d_res_high') ?? item(block, '_reflns_d_resolution_high');
                if (r) meta.push(['resolution', `${r} Å`]);
                push('date', '_pdbx_database_status_recvd_initial_deposition_date');
            }
            for (const m of res.models) entries.push({ label: res.models.length > 1 ? m.label : block.name || m.label, mol: { ...m.mol, title: t } });
            continue;
        }
        const f = findLoop(block, '_atom_site_fract_x');
        if (f) {
            const small = smallMolecule(block, f, LIMITS.maxTotalAtoms - total);
            if (!small) continue;
            total += small.asym.atoms.length + (small.packed?.atoms.length ?? 0);
            const name = item(block, '_chemical_name_common') ?? item(block, '_chemical_name_systematic') ?? block.name;
            if (!title) title = name;
            entries.push({ label: block.name || String(entries.length + 1), mol: { ...small.asym, title: name } });
            if (small.packed) entries.push({ label: block.name || String(entries.length + 1), variant: 'cell', mol: { ...small.packed, title: name } });
            if (meta.length === 0) {
                const push = (k: string, tag: string) => { const v = item(block, tag); if (v) meta.push([k, v]); };
                push('formulaSum', '_chemical_formula_sum');
                const sg = item(block, '_space_group_name_h-m_alt') ?? item(block, '_symmetry_space_group_name_h-m');
                if (sg) meta.push(['spaceGroup', sg]);
                const c = small.asym.cell?.params;
                if (c) {
                    meta.push(['cell', `${c.a.toFixed(3)} ${c.b.toFixed(3)} ${c.c.toFixed(3)} Å`]);
                    meta.push(['angles', `${c.alpha.toFixed(2)}° ${c.beta.toFixed(2)}° ${c.gamma.toFixed(2)}°`]);
                }
            }
        }
        if (total >= LIMITS.maxTotalAtoms) { truncated = true; break; }
    }
    if (entries.length === 0) throw new MoleculeError('noAtoms');
    return {
        format: isMm ? 'mmcif' : 'cif', title, meta, entries,
        entryKind: isMm && entries.length > 1 ? 'model' : 'block', truncated,
    };
}

function mmcifModels(l: CifLoop, budget: number) {
    const n = l.tags.length;
    const rows = Math.floor(l.values.length / n);
    const cGroup = colOf(l, '_atom_site_group_pdb');
    const cType = colOf(l, '_atom_site_type_symbol');
    const cName = colOf(l, '_atom_site_auth_atom_id', '_atom_site_label_atom_id');
    const cAlt = colOf(l, '_atom_site_label_alt_id');
    const cRes = colOf(l, '_atom_site_auth_comp_id', '_atom_site_label_comp_id');
    const cChain = colOf(l, '_atom_site_auth_asym_id', '_atom_site_label_asym_id');
    const cSeq = colOf(l, '_atom_site_auth_seq_id', '_atom_site_label_seq_id');
    const cIns = colOf(l, '_atom_site_pdbx_pdb_ins_code');
    const cx = colOf(l, '_atom_site_cartn_x'), cy = colOf(l, '_atom_site_cartn_y'), cz = colOf(l, '_atom_site_cartn_z');
    const cB = colOf(l, '_atom_site_b_iso_or_equiv');
    const cQ = colOf(l, '_atom_site_pdbx_formal_charge');
    const cModel = colOf(l, '_atom_site_pdbx_pdb_model_num');
    const cId = colOf(l, '_atom_site_id');
    const v = l.values;
    const models = new Map<string, Atom[]>();
    let firstAlt = '';
    let count = 0;
    let truncated = false;
    for (let r = 0; r < rows; r++) {
        if (count >= budget) { truncated = true; break; }
        const o = r * n;
        if (cAlt >= 0) {
            const alt = v[o + cAlt];
            if (!unknown(alt)) {
                if (!firstAlt) firstAlt = alt;
                if (alt !== firstAlt) continue;
            }
        }
        const x = cifNum(v[o + cx]), y = cifNum(v[o + cy]), z = cifNum(v[o + cz]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const name = cName >= 0 ? v[o + cName] : '';
        const resName = cRes >= 0 && !unknown(v[o + cRes]) ? v[o + cRes] : '';
        const el = (cType >= 0 ? normalizeElement(v[o + cType]) : '') || elementFromLabel(name) || 'X';
        const group = cGroup >= 0 ? v[o + cGroup] : '';
        const q = cQ >= 0 ? cifNum(v[o + cQ]) : Number.NaN;
        const b = cB >= 0 ? cifNum(v[o + cB]) : Number.NaN;
        const atom = newAtom({
            el, x, y, z, name, resName,
            chain: cChain >= 0 && !unknown(v[o + cChain]) ? v[o + cChain] : '',
            resSeq: cSeq >= 0 ? (Number.parseInt(v[o + cSeq], 10) || 0) : 0,
            iCode: cIns >= 0 && !unknown(v[o + cIns]) ? v[o + cIns] : '',
            hetero: group ? group.toUpperCase() === 'HETATM' : !isPolymerResidue(resName),
            b: Number.isFinite(b) ? b : 0,
            charge: Number.isFinite(q) ? q : 0,
            serial: cId >= 0 ? (Number.parseInt(v[o + cId], 10) || r + 1) : r + 1,
        });
        const key = cModel >= 0 ? v[o + cModel] : '1';
        let arr = models.get(key);
        if (!arr) {
            if (models.size >= LIMITS.maxEntries) { truncated = true; break; }
            arr = [];
            models.set(key, arr);
        }
        arr.push(atom);
        count++;
    }
    const out: { label: string; mol: Molecule }[] = [];
    for (const [label, atoms] of models) out.push({ label, mol: { title: '', atoms, bonds: [], needsBonds: true, props: [] } });
    return { models: out, count, truncated };
}

const RAD = Math.PI / 180;

/**
 * Most operators a space group has (192, Fm-3m and the other F-centred cubic
 * groups). A longer list is not a space group; the rest is not read (PA-209).
 */
export const MAX_SYMOPS = 192;
/** Two images of an atom closer than this (Å) are one site. */
const DUP_DIST = 0.5;

const cross = (u: [number, number, number], v: [number, number, number]): [number, number, number] =>
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const norm = (u: [number, number, number]) => Math.hypot(u[0], u[1], u[2]);

/**
 * Cells per fractional axis for a grid whose cells are at least `dist` Å
 * wide in every direction: along axis i a displacement of `dist` changes the
 * fractional coordinate by at most dist * |b_i*| (the reciprocal vector).
 * 1 for a degenerate cell, at most 1024.
 */
export function cellGrid(cell: CellBox, dist: number): [number, number, number] {
    const bc = cross(cell.b, cell.c);
    const volume = Math.abs(cell.a[0] * bc[0] + cell.a[1] * bc[1] + cell.a[2] * bc[2]);
    const recip = [norm(bc), norm(cross(cell.c, cell.a)), norm(cross(cell.a, cell.b))].map(v => v / volume);
    return recip.map(r => {
        const n = Math.floor(1 / (dist * r));
        return Number.isFinite(n) ? Math.max(1, Math.min(1024, n)) : 1;
    }) as [number, number, number];
}

/** Cell edge vectors from lengths (Å) and angles (degrees): a on x, b in the xy plane. */
export function cellVectors(a: number, b: number, c: number, alpha: number, beta: number, gamma: number) {
    const ca = Math.cos(alpha * RAD), cb = Math.cos(beta * RAD), cg = Math.cos(gamma * RAD), sg = Math.sin(gamma * RAD);
    const cx = c * cb;
    const cy = c * (ca - cb * cg) / sg;
    const cz = Math.sqrt(Math.max(0, c * c - cx * cx - cy * cy));
    return {
        a: [a, 0, 0] as [number, number, number],
        b: [b * cg, b * sg, 0] as [number, number, number],
        c: [cx, cy, cz] as [number, number, number],
    };
}

export const fracToCart = (cell: CellBox, f: [number, number, number]): [number, number, number] => [
    cell.origin[0] + f[0] * cell.a[0] + f[1] * cell.b[0] + f[2] * cell.c[0],
    cell.origin[1] + f[0] * cell.a[1] + f[1] * cell.b[1] + f[2] * cell.c[1],
    cell.origin[2] + f[0] * cell.a[2] + f[1] * cell.b[2] + f[2] * cell.c[2],
];

/** A symmetry operator "x,y,z" / "-x+1/2,y,-z" as a 3×4 matrix on fractional coordinates. */
export function parseSymop(op: string): number[][] | null {
    const parts = op.replace(/\s+/g, '').toLowerCase().split(',');
    if (parts.length !== 3) return null;
    const frac = (s: string): number => {
        if (s === '') return 1;
        const [n, d] = s.split('/');
        return Number.parseFloat(n) / (d === undefined ? 1 : Number.parseFloat(d));
    };
    const rows: number[][] = [];
    for (const p of parts) {
        const row = [0, 0, 0, 0];
        const terms = p.match(/[+-]?[^+-]+/g);
        if (!terms) return null;
        for (const term of terms) {
            const sign = term[0] === '-' ? -1 : 1;
            const body = term.replace(/^[+-]/, '').replace(/\*/g, '');
            const m = /^([0-9./]*)([xyz])$/.exec(body);
            if (m) {
                const k = frac(m[1]);
                if (!Number.isFinite(k)) return null;
                row['xyz'.indexOf(m[2])] += sign * k;
            } else {
                const k = frac(body);
                if (!Number.isFinite(k)) return null;
                row[3] += sign * k;
            }
        }
        rows.push(row);
    }
    return rows;
}

/**
 * `room` is how many atoms the whole file may still add (the file-wide ceiling
 * minus what earlier blocks took). The unit cell is packed only when its atoms
 * fit in what is left after the asymmetric unit, so the packed atoms of every
 * block count against the one ceiling (SD-35).
 */
function smallMolecule(block: CifBlock, l: CifLoop, room: number): { asym: Molecule; packed?: Molecule } | null {
    const a = cifNum(item(block, '_cell_length_a')), b = cifNum(item(block, '_cell_length_b')), c = cifNum(item(block, '_cell_length_c'));
    const al = cifNum(item(block, '_cell_angle_alpha')) || 90, be = cifNum(item(block, '_cell_angle_beta')) || 90, ga = cifNum(item(block, '_cell_angle_gamma')) || 90;
    if (!(a > 0 && b > 0 && c > 0)) return null;
    const vec = cellVectors(a, b, c, al, be, ga);
    const cell: CellBox = { origin: [0, 0, 0], ...vec, params: { a, b, c, alpha: al, beta: be, gamma: ga } };
    const n = l.tags.length;
    const rows = Math.floor(l.values.length / n);
    const cLabel = colOf(l, '_atom_site_label');
    const cType = colOf(l, '_atom_site_type_symbol');
    const cx = colOf(l, '_atom_site_fract_x'), cy = colOf(l, '_atom_site_fract_y'), cz = colOf(l, '_atom_site_fract_z');
    const cU = colOf(l, '_atom_site_u_iso_or_equiv');
    const cDis = colOf(l, '_atom_site_disorder_group');
    const v = l.values;
    const frac: [number, number, number][] = [];
    const atoms: Atom[] = [];
    for (let r = 0; r < rows && r < LIMITS.maxTotalAtoms; r++) {
        const o = r * n;
        // Minor disorder components would sit on top of the major ones.
        if (cDis >= 0 && !unknown(v[o + cDis]) && v[o + cDis] !== '1' && v[o + cDis] !== '0') continue;
        const f: [number, number, number] = [cifNum(v[o + cx]), cifNum(v[o + cy]), cifNum(v[o + cz])];
        if (!f.every(Number.isFinite)) continue;
        const label = cLabel >= 0 ? v[o + cLabel] : '';
        const el = (cType >= 0 ? normalizeElement(v[o + cType]) : '') || elementFromLabel(label);
        const [x, y, z] = fracToCart(cell, f);
        const u = cU >= 0 ? cifNum(v[o + cU]) : Number.NaN;
        atoms.push(newAtom({
            el, x, y, z, name: label || el, hetero: true,
            // B = 8π²U, so the B-factor colouring means the same thing as in PDB.
            b: Number.isFinite(u) ? 8 * Math.PI * Math.PI * u : 0,
            serial: r + 1,
        }));
        frac.push(f);
    }
    if (atoms.length === 0) return null;
    const asym: Molecule = { title: '', atoms, bonds: [], needsBonds: true, props: [], cell };

    // Pack the unit cell when symmetry operators are given.
    const opsLoop = findLoop(block, '_space_group_symop_operation_xyz') ?? findLoop(block, '_symmetry_equiv_pos_as_xyz');
    if (!opsLoop) return { asym };
    const oc = colOf(opsLoop, '_space_group_symop_operation_xyz', '_symmetry_equiv_pos_as_xyz');
    const ops: number[][][] = [];
    for (let r = 0; r * opsLoop.tags.length < opsLoop.values.length && ops.length < MAX_SYMOPS; r++) {
        const m = parseSymop(opsLoop.values[r * opsLoop.tags.length + oc]);
        if (m) ops.push(m);
    }
    if (ops.length <= 1 || atoms.length * ops.length > Math.min(200_000, room - atoms.length)) return { asym };
    const packed: Atom[] = [];
    const wrap = (t: number) => { const w = t - Math.floor(t); return w > 0.9999 ? 0 : w; };
    // Images closer than DUP_DIST are the same site. They are looked up in a
    // grid over fractional space whose cells are at least DUP_DIST wide in
    // every direction, so a duplicate is in the image's own cell or a
    // neighbour: comparing each image with every earlier one cost
    // atoms x operators² (PA-209).
    const grid = cellGrid(cell, DUP_DIST);
    const at = (t: number, n: number) => Math.min(n - 1, Math.floor(t * n));
    const keyOf = (i: number, j: number, k: number) => (i * grid[1] + j) * grid[2] + k;
    const near: number[] = [];
    const zeroOrigin: CellBox = { ...cell, origin: [0, 0, 0] };
    for (let i = 0; i < atoms.length; i++) {
        // Special positions map onto themselves under several operators;
        // only images of the same asymmetric atom can coincide.
        const seen: [number, number, number][] = [];
        const buckets = new Map<number, number[]>();
        for (const m of ops) {
            const f = frac[i];
            const g: [number, number, number] = [0, 1, 2].map(k => wrap(m[k][0] * f[0] + m[k][1] * f[1] + m[k][2] * f[2] + m[k][3])) as [number, number, number];
            const gi = at(g[0], grid[0]), gj = at(g[1], grid[1]), gk = at(g[2], grid[2]);
            near.length = 0;
            for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
                const key = keyOf((gi + di + grid[0]) % grid[0], (gj + dj + grid[1]) % grid[1], (gk + dk + grid[2]) % grid[2]);
                if (!near.includes(key)) near.push(key);
            }
            // Same site from two operators: compare in Å with periodic wrap.
            let dup = false;
            search: for (const key of near) {
                for (const s of buckets.get(key) ?? []) {
                    const h = seen[s];
                    const d = [g[0] - h[0], g[1] - h[1], g[2] - h[2]].map(t => t - Math.round(t)) as [number, number, number];
                    const cart = fracToCart(zeroOrigin, d);
                    if (cart[0] * cart[0] + cart[1] * cart[1] + cart[2] * cart[2] < DUP_DIST * DUP_DIST) { dup = true; break search; }
                }
            }
            if (dup) continue;
            const own = keyOf(gi, gj, gk);
            const bucket = buckets.get(own);
            if (bucket) bucket.push(seen.length); else buckets.set(own, [seen.length]);
            seen.push(g);
            const [x, y, z] = fracToCart(cell, g);
            packed.push({ ...atoms[i], x, y, z, serial: packed.length + 1 });
        }
    }
    return { asym, packed: { title: '', atoms: packed, bonds: [], needsBonds: true, props: [], cell } };
}

/**
 * MDL molfile (V2000 / V3000) as a 2D drawing, and RXN reactions (a `$RXN`
 * header and one molfile per reactant, product and agent).
 *
 * The 3D molecule parser (`molecule/mol.ts`) drops the bond's stereo flag,
 * which is what makes a wedge in a drawing, so this reads the file again for
 * the picture. Molfile y points up; the drawing's points down.
 */
import { normalizeElement } from '../molecule/elements';
import { BOND, emptyDrawing, type BondStyle, type DAtom, type Drawing } from './model';

const V2000_CHARGE = [0, 3, 2, 1, 0, -1, -2, -3];

/** An atom as a y-up format writes it (molfile, MRV): an element, or an R group / query label; y is flipped. */
export function atomOf(sym: string, x: number, y: number, charge: number): DAtom {
    const el = normalizeElement(sym);
    if (el && el.toLowerCase() === sym.toLowerCase()) return { x, y: -y, el, charge };
    if (sym === 'D' || sym === 'T') return { x, y: -y, el: 'H', charge, label: sym };
    return { x, y: -y, el: '*', charge, label: sym };
}

const V2000_STEREO: Record<number, BondStyle> = { 1: 'wedge', 4: 'wavy', 6: 'hash' };
const V3000_CFG: Record<number, BondStyle> = { 1: 'wedge', 2: 'wavy', 3: 'hash' };

const orderOf = (n: number): number => (n === 4 ? 1.5 : n >= 1 && n <= 3 ? n : 1);

/** Reads one V2000 ctab starting at its counts line; returns the line after the bonds. */
function readV2000(lines: string[], at: number, d: Drawing): number {
    const counts = lines[at] ?? '';
    const na = Number.parseInt(counts.substring(0, 3), 10);
    const nb = Number.parseInt(counts.substring(3, 6), 10);
    if (!Number.isFinite(na) || !Number.isFinite(nb) || na < 0 || nb < 0) throw new Error('counts line');
    const base = d.atoms.length;
    let i = at + 1;
    for (let k = 0; k < na; k++, i++) {
        const l = lines[i];
        if (l === undefined) throw new Error('atom block');
        let x = Number.parseFloat(l.substring(0, 10));
        let y = Number.parseFloat(l.substring(10, 20));
        let sym = l.substring(31, 34).trim();
        let chg = Number.parseInt(l.substring(36, 39), 10);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !sym) {
            const t = l.trim().split(/\s+/);
            x = Number.parseFloat(t[0]); y = Number.parseFloat(t[1]); sym = t[3] ?? '';
            chg = Number.parseInt(t[5] ?? '0', 10);
        }
        d.atoms.push(atomOf(sym, x || 0, y || 0, V2000_CHARGE[chg] ?? 0));
    }
    for (let k = 0; k < nb; k++, i++) {
        const l = lines[i];
        if (l === undefined) break;
        let a = Number.parseInt(l.substring(0, 3), 10);
        let b = Number.parseInt(l.substring(3, 6), 10);
        let o = Number.parseInt(l.substring(6, 9), 10);
        let s = Number.parseInt(l.substring(9, 12), 10);
        if (!Number.isFinite(a) || !Number.isFinite(b)) {
            const t = l.trim().split(/\s+/);
            [a, b, o, s] = [Number.parseInt(t[0], 10), Number.parseInt(t[1], 10), Number.parseInt(t[2], 10), Number.parseInt(t[3], 10)];
        }
        if (a >= 1 && b >= 1 && a <= na && b <= na) {
            d.bonds.push({ a: base + a - 1, b: base + b - 1, order: orderOf(o), style: V2000_STEREO[s] ?? 'plain' });
        }
    }
    // Properties: M  CHG overrides the atom-line charges.
    let sawChg = false;
    for (; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('M  END')) break;
        if (l.startsWith('M  CHG')) {
            if (!sawChg) { for (let k = 0; k < na; k++) d.atoms[base + k].charge = 0; sawChg = true; }
            const t = l.substring(6).trim().split(/\s+/).map(Number);
            for (let k = 1; k + 1 < t.length; k += 2) {
                const at2 = d.atoms[base + t[k] - 1];
                if (at2) at2.charge = t[k + 1];
            }
        }
    }
    return i;
}

/** V3000 `M  V30` lines (prefix removed, continuations joined) of one CTAB into `d`. */
function readV3000(v30: string[], d: Drawing): void {
    const ids = new Map<number, number>();
    let section = '';
    for (const l of v30) {
        const t = l.trim();
        if (t.startsWith('BEGIN ')) { section = t.substring(6).trim().toUpperCase(); continue; }
        if (t.startsWith('END ')) { section = ''; continue; }
        const f = t.match(/"[^"]*"|\S+/g) ?? [];
        if (section === 'ATOM' && f.length >= 5) {
            const atom = atomOf((f[1] ?? '').replace(/"/g, ''), Number.parseFloat(f[2]) || 0, Number.parseFloat(f[3]) || 0, 0);
            const chg = f.find(s => s.toUpperCase().startsWith('CHG='));
            if (chg) atom.charge = Number.parseInt(chg.substring(4), 10) || 0;
            ids.set(Number.parseInt(f[0] ?? '', 10), d.atoms.length);
            d.atoms.push(atom);
        } else if (section === 'BOND' && f.length >= 4) {
            const a = ids.get(Number.parseInt(f[2], 10));
            const b = ids.get(Number.parseInt(f[3], 10));
            const cfg = f.find(s => s.toUpperCase().startsWith('CFG='));
            if (a !== undefined && b !== undefined) {
                d.bonds.push({
                    a, b, order: orderOf(Number.parseInt(f[1], 10)),
                    style: cfg ? (V3000_CFG[Number.parseInt(cfg.substring(4), 10)] ?? 'plain') : 'plain',
                });
            }
        }
    }
}

/** The `M  V30` payload lines of a block, with `-` continuations joined. */
function v30Lines(lines: string[]): string[] {
    const out: string[] = [];
    let acc = '';
    for (const l of lines) {
        if (!l.startsWith('M  V30 ')) continue;
        const body = l.substring(7);
        if (body.endsWith('-')) { acc += body.slice(0, -1); continue; }
        out.push(acc + body);
        acc = '';
    }
    return out;
}

// ───────────── reactions ─────────────

export interface ReactionParts {
    reactants: Drawing[];
    products: Drawing[];
    agents: Drawing[];
}

/** `$RXN` V2000: the counts line, then `$MOL` records. */
function splitRxn2000(lines: string[]): ReactionParts {
    const counts = (lines[4] ?? '').trim().split(/\s+/).map(n => Number.parseInt(n, 10));
    const [nr, np] = counts;
    const na = Number.isFinite(counts[2]) ? counts[2] : 0;
    if (!Number.isFinite(nr) || !Number.isFinite(np)) throw new Error('counts line');
    const blocks: string[][] = [];
    for (const l of lines.slice(5)) {
        if (l.startsWith('$MOL')) blocks.push([]);
        else blocks[blocks.length - 1]?.push(l);
    }
    const drawings = blocks.map(b => {
        const d = emptyDrawing();
        readV2000(b, 3, d);
        return d;
    });
    return {
        reactants: drawings.slice(0, nr),
        products: drawings.slice(nr, nr + np),
        agents: drawings.slice(nr + np, nr + np + na),
    };
}

/** `$RXN V3000`: REACTANT / PRODUCT / AGENT sections of CTAB blocks. */
function splitRxn3000(lines: string[]): ReactionParts {
    const parts: ReactionParts = { reactants: [], products: [], agents: [] };
    const all = v30Lines(lines);
    let role: keyof ReactionParts | null = null;
    let ctab: string[] | null = null;
    for (const l of all) {
        const t = l.trim();
        const m = /^BEGIN (REACTANT|PRODUCT|AGENT)$/i.exec(t);
        if (m) { role = m[1].toUpperCase() === 'REACTANT' ? 'reactants' : m[1].toUpperCase() === 'PRODUCT' ? 'products' : 'agents'; continue; }
        if (/^END (REACTANT|PRODUCT|AGENT)$/i.test(t)) { role = null; continue; }
        if (/^BEGIN CTAB$/i.test(t)) { ctab = []; continue; }
        if (/^END CTAB$/i.test(t)) {
            if (role && ctab) { const d = emptyDrawing(); readV3000(ctab, d); parts[role].push(d); }
            ctab = null;
            continue;
        }
        ctab?.push(l);
    }
    return parts;
}

export function parseRxn(text: string): ReactionParts {
    const lines = text.split(/\r?\n/);
    if (!/^\$RXN/.test(lines[0] ?? '')) throw new Error('not an RXN file');
    const parts = /V3000/i.test(lines[0]) ? splitRxn3000(lines) : splitRxn2000(lines);
    if (parts.reactants.length + parts.products.length + parts.agents.length === 0) throw new Error('no molecules');
    return parts;
}

// ───────────── layout of a reaction ─────────────

interface Box { minX: number; maxX: number; minY: number; maxY: number }

function boxOf(d: Drawing): Box {
    const b: Box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    for (const a of d.atoms) {
        b.minX = Math.min(b.minX, a.x); b.maxX = Math.max(b.maxX, a.x);
        b.minY = Math.min(b.minY, a.y); b.maxY = Math.max(b.maxY, a.y);
    }
    return b;
}

/** Bond length of a molecule's own drawing, to bring every molecule to one size. */
function scaleOf(d: Drawing): number {
    const ls = d.bonds.map(b => Math.hypot(d.atoms[b.a].x - d.atoms[b.b].x, d.atoms[b.a].y - d.atoms[b.b].y)).filter(l => l > 0);
    ls.sort((a, b) => a - b);
    const bl = ls.length ? ls[Math.floor(ls.length / 2)] : 0;
    return bl > 0 ? BOND / bl : 1;
}

/**
 * Reactants `+` reactants, an arrow (agents above it), products, in one
 * drawing at bond length `BOND`.
 */
export function composeReaction(parts: ReactionParts): Drawing {
    const out = emptyDrawing();
    out.bondLength = BOND;
    let cursor = 0;
    const GAP = BOND * 0.9;
    const place = (d: Drawing, left: number, midY: number): number => {
        const k = scaleOf(d);
        const scaled = d.atoms.map(a => ({ ...a, x: a.x * k, y: a.y * k }));
        const b = boxOf({ ...d, atoms: scaled });
        const dx = left - b.minX;
        const dy = midY - (b.minY + b.maxY) / 2;
        const base = out.atoms.length;
        for (const a of scaled) out.atoms.push({ ...a, x: a.x + dx, y: a.y + dy });
        for (const bd of d.bonds) out.bonds.push({ ...bd, a: bd.a + base, b: bd.b + base });
        return b.maxX - b.minX;
    };
    const row = (list: Drawing[]) => {
        list.forEach((d, i) => {
            if (i > 0) {
                out.texts.push({ x: cursor + GAP / 2 - BOND * 0.15, y: BOND * 0.2, lines: ['+'] });
                cursor += GAP;
            }
            cursor += place(d, cursor, 0);
        });
    };
    row(parts.reactants);
    // Agents sit above the arrow; the arrow is as long as they are wide.
    let agentsWidth = 0;
    parts.agents.forEach(d => { const b = boxOf(d); agentsWidth += ((b.maxX - b.minX) * scaleOf(d)) + GAP; });
    const arrowLen = Math.max(BOND * 2.5, agentsWidth + BOND * 0.5);
    const ax = cursor + GAP;
    out.arrows.push({ x1: ax, y1: 0, x2: ax + arrowLen, y2: 0 });
    let agentX = ax + (arrowLen - Math.max(0, agentsWidth - GAP)) / 2;
    for (const d of parts.agents) {
        const b = boxOf(d);
        const h = (b.maxY - b.minY) * scaleOf(d);
        agentX += place(d, agentX, -(h / 2 + BOND * 0.5)) + GAP;
    }
    cursor = ax + arrowLen + GAP;
    row(parts.products);
    return out;
}

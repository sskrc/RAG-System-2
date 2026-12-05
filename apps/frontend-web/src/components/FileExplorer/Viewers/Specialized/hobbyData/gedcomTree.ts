import type { GedcomData, GedPerson } from './gedcom';

// Layout of a family tree around one person: ancestors above (a pedigree,
// father left and mother right), descendants below, the person's spouses
// beside them. Pure geometry; the viewer draws it.

export const CARD_W = 152;
export const CARD_H = 44;
const GAP_X = 14;
const GAP_Y = 36;
const MAX_NODES = 700;

export type CardRole = 'focus' | 'ancestor' | 'descendant' | 'spouse';

export interface TreeCard {
    person: GedPerson;
    x: number;
    y: number;
    role: CardRole;
}

export interface TreeLayout {
    cards: TreeCard[];
    /** Elbow connectors as SVG path data. */
    links: string[];
    width: number;
    height: number;
    truncated: boolean;
}

interface Sub {
    person: GedPerson;
    kids: Sub[];
    slots: number;
    cx: number;
}

const yearOf = (p: GedPerson): number => {
    const m = /\b(\d{3,4})\b/.exec(p.birth);
    return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
};

const parentsOf = (data: GedcomData, p: GedPerson): GedPerson[] => {
    const fam = p.famc.map(id => data.families.get(id)).find(Boolean);
    if (!fam) return [];
    return [fam.husb, fam.wife].map(id => data.byId.get(id)).filter((x): x is GedPerson => Boolean(x));
};

const childrenOf = (data: GedcomData, p: GedPerson): GedPerson[] => {
    const out: GedPerson[] = [];
    for (const fid of p.fams) {
        for (const cid of data.families.get(fid)?.chil ?? []) {
            const c = data.byId.get(cid);
            if (c && !out.includes(c)) out.push(c);
        }
    }
    return out.sort((a, b) => yearOf(a) - yearOf(b));
};

export const spousesOf = (data: GedcomData, p: GedPerson): GedPerson[] => {
    const out: GedPerson[] = [];
    for (const fid of p.fams) {
        const f = data.families.get(fid);
        if (!f) continue;
        const other = data.byId.get(f.husb === p.id ? f.wife : f.husb);
        if (other && other !== p && !out.includes(other)) out.push(other);
    }
    return out;
};

export function layoutFamilyTree(data: GedcomData, focus: GedPerson, ancGens: number, descGens: number): TreeLayout {
    let budget = MAX_NODES;
    let truncated = false;

    const build = (p: GedPerson, depth: number, limit: number, next: (q: GedPerson) => GedPerson[], path: Set<string>): Sub => {
        budget--;
        const node: Sub = { person: p, kids: [], slots: 1, cx: 0 };
        if (depth >= limit || path.has(p.id)) return node;
        const list = next(p);
        if (list.length === 0) return node;
        path.add(p.id);
        for (const q of list) {
            if (path.has(q.id)) continue;
            if (budget <= 0) { truncated = true; break; }
            node.kids.push(build(q, depth + 1, limit, next, path));
        }
        path.delete(p.id);
        node.slots = Math.max(1, node.kids.reduce((s, k) => s + k.slots, 0));
        return node;
    };

    const anc = build(focus, 0, ancGens, p => parentsOf(data, p), new Set());
    const desc = build(focus, 0, descGens, p => childrenOf(data, p), new Set());

    const place = (n: Sub, left: number) => {
        if (n.kids.length === 0) {
            n.cx = left + 0.5;
            return;
        }
        let at = left;
        for (const k of n.kids) {
            place(k, at);
            at += k.slots;
        }
        n.cx = (n.kids[0].cx + n.kids[n.kids.length - 1].cx) / 2;
    };
    place(anc, 0);
    place(desc, 0);

    const depthOf = (n: Sub): number => (n.kids.length ? 1 + Math.max(...n.kids.map(depthOf)) : 0);
    const ancDepth = depthOf(anc);
    const descDepth = depthOf(desc);
    const spouses = spousesOf(data, focus);

    const pitch = CARD_W + GAP_X;
    const rowH = CARD_H + GAP_Y;
    // Put the two roots on one vertical line, then shift so nothing is left of 0.
    const rootX = Math.max(anc.cx, desc.cx);
    const ancShift = rootX - anc.cx;
    const descShift = rootX - desc.cx;

    const cards: TreeCard[] = [];
    const links: string[] = [];
    const focusY = ancDepth * rowH;

    const walk = (n: Sub, shift: number, row: number, sign: 1 | -1, role: CardRole, parent?: { x: number; y: number }) => {
        const x = (n.cx + shift) * pitch - CARD_W / 2;
        const y = focusY + sign * row * rowH;
        if (row > 0) cards.push({ person: n.person, x, y, role });
        if (parent) {
            const midY = sign === 1 ? parent.y + CARD_H + GAP_Y / 2 : parent.y - GAP_Y / 2;
            const from = sign === 1 ? parent.y + CARD_H : parent.y;
            const to = sign === 1 ? y : y + CARD_H;
            links.push(`M${parent.x + CARD_W / 2} ${from}V${midY}H${x + CARD_W / 2}V${to}`);
        }
        for (const k of n.kids) walk(k, shift, row + 1, sign, role, { x, y });
    };

    const focusX = (rootX) * pitch - CARD_W / 2;
    cards.push({ person: focus, x: focusX, y: focusY, role: 'focus' });
    for (const k of anc.kids) walk(k, ancShift, 1, -1, 'ancestor', { x: focusX, y: focusY });
    for (const k of desc.kids) walk(k, descShift, 1, 1, 'descendant', { x: focusX, y: focusY });
    spouses.forEach((s, i) => {
        const x = focusX + (i + 1) * (CARD_W + GAP_X);
        cards.push({ person: s, x, y: focusY, role: 'spouse' });
        links.push(`M${x - GAP_X} ${focusY + CARD_H / 2}H${x}`);
    });

    const minX = Math.min(...cards.map(c => c.x));
    const maxX = Math.max(...cards.map(c => c.x + CARD_W));
    const pad = 12;
    const dx = pad - minX;
    const moved = cards.map(c => ({ ...c, x: c.x + dx }));
    const shiftPath = (d: string) => d.replace(/([MHV])(-?[\d.]+)(?: (-?[\d.]+))?/g, (_m, cmd: string, a: string, b?: string) => {
        if (cmd === 'V') return `V${a}`;
        if (cmd === 'H') return `H${Number(a) + dx}`;
        return `M${Number(a) + dx} ${b}`;
    });
    return {
        cards: moved,
        links: links.map(shiftPath),
        width: maxX - minX + pad * 2,
        height: (ancDepth + Math.max(descDepth, 0) + 1) * rowH - GAP_Y + pad * 2,
        truncated,
    };
}

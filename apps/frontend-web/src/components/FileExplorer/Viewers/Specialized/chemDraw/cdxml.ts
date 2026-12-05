/**
 * ChemDraw CDXML: pages of fragments (atoms `n` with a point, bonds `b`),
 * arrows and captions, all in points with y down. What is drawn is what was
 * drawn: the file's own coordinates, wedges and labels are used as they are.
 */
import { normalizeElement, symbolOfAtomicNumber, table } from '../molecule/elements';
import { emptyDrawing, type BondStyle, type DBond, type Drawing } from './model';
import { childrenNamed, descendantsNamed, hasAncestor, numAttr, parseXml } from './xmlDoc';

const point = (s: string | null): [number, number] | null => {
    const v = (s ?? '').trim().split(/\s+/).map(Number);
    return v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? [v[0], v[1]] : null;
};

/** Display value → style, and whether the file's begin / end must swap to keep the narrow end first. */
const DISPLAY: Record<string, [BondStyle, boolean]> = table<[BondStyle, boolean]>({
    Solid: ['plain', false], Dash: ['dash', false], Hash: ['hash', false], Bold: ['bold', false], Wavy: ['wavy', false],
    WedgeBegin: ['wedge', false], WedgeEnd: ['wedge', true], HollowWedgeBegin: ['wedge', false], HollowWedgeEnd: ['wedge', true],
    WedgedHashBegin: ['hash', false], WedgedHashEnd: ['hash', true],
});

const textOf = (t: Element): string[] =>
    childrenNamed(t, 's').map(s => s.textContent ?? '').join('').split(/\r\n|\r|\n/);

/** A node's label: what its `t` says; the element symbol when the node is not an element. */
function nodeAtom(n: Element, p: [number, number]) {
    const z = Number.parseInt(n.getAttribute('Element') ?? '6', 10);
    const type = n.getAttribute('NodeType') ?? 'Element';
    const t = childrenNamed(n, 't')[0];
    const label = t ? textOf(t).join('').trim() : '';
    const isElement = type === 'Element' || (type === 'Unspecified' && n.hasAttribute('Element'));
    const sym = isElement ? symbolOfAtomicNumber(z) : '';
    const charge = Number.parseInt(n.getAttribute('Charge') ?? '0', 10) || 0;
    const hs = n.hasAttribute('NumHydrogens') && n.getAttribute('ImplicitHydrogens') !== 'no' && label === ''
        ? Number.parseInt(n.getAttribute('NumHydrogens') ?? '', 10) : undefined;
    const el = sym || (label ? normalizeElement(label) && label.length <= 2 ? normalizeElement(label) : '*' : '*');
    return {
        x: p[0], y: p[1], el: el || '*', charge,
        hs: Number.isFinite(hs) ? hs : undefined,
        label: label || (sym ? undefined : type === 'Unspecified' ? 'R' : type),
    };
}

function pageDrawing(page: Element, bondLength: number): Drawing {
    const d = emptyDrawing();
    d.bondLength = bondLength;
    const fragments = descendantsNamed(page, 'fragment').filter(f => !hasAncestor(f, 'n'));
    for (const f of fragments) {
        const ids = new Map<string, number>();
        for (const n of childrenNamed(f, 'n')) {
            if (n.getAttribute('NodeType') === 'ExternalConnectionPoint') continue;
            const p = point(n.getAttribute('p'));
            if (!p) continue;
            ids.set(n.getAttribute('id') ?? '', d.atoms.length);
            d.atoms.push(nodeAtom(n, p));
        }
        for (const b of childrenNamed(f, 'b')) {
            const a = ids.get(b.getAttribute('B') ?? '');
            const e = ids.get(b.getAttribute('E') ?? '');
            if (a === undefined || e === undefined || a === e) continue;
            const [style, swap] = DISPLAY[b.getAttribute('Display') ?? 'Solid'] ?? ['plain', false];
            const order = numAttr(b, 'Order');
            const bond: DBond = {
                a: swap ? e : a, b: swap ? a : e,
                order: Number.isFinite(order) && order >= 1 ? order : 1,
                style: order === 0.5 ? 'dash' : style,
            };
            d.bonds.push(bond);
        }
    }
    for (const r of descendantsNamed(page, 'arrow')) {
        const head = point(r.getAttribute('Head3D'));
        const tail = point(r.getAttribute('Tail3D'));
        if (!head || !tail) continue;
        d.arrows.push({
            x1: tail[0], y1: tail[1], x2: head[0], y2: head[1],
            headStart: /Full|Half/.test(r.getAttribute('ArrowheadTail') ?? ''),
        });
    }
    // Captions: `t` outside any node.
    for (const t of descendantsNamed(page, 't')) {
        if (hasAncestor(t, 'n')) continue;
        const p = point(t.getAttribute('p'));
        const lines = textOf(t);
        if (p && lines.some(l => l.trim())) d.texts.push({ x: p[0], y: p[1], lines });
    }
    return d;
}

/** One drawing per page that has anything on it. */
export function parseCdxml(text: string): Drawing[] {
    const doc = parseXml(text);
    const root = doc.documentElement;
    if (root.localName !== 'CDXML') throw new Error('not a CDXML file');
    const bl = numAttr(root, 'BondLength');
    const pages = descendantsNamed(root, 'page');
    const drawings = (pages.length ? pages : [root]).map(p => pageDrawing(p, Number.isFinite(bl) && bl > 0 ? bl : 14.4));
    const shown = drawings.filter(d => d.atoms.length > 0 || d.arrows.length > 0 || d.texts.length > 0);
    if (shown.length === 0) throw new Error('empty page');
    return shown;
}

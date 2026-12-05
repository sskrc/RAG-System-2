/**
 * Marvin MRV (ChemAxon's CML): molecules with `x2` / `y2` coordinates (y up),
 * in a reaction or on their own, plus reaction arrows. Abbreviation groups
 * and data groups are molecules nested in a molecule; only the outer ones
 * are drawn.
 */
import { atomOf } from './molfile';
import { emptyDrawing, type DBond, type Drawing } from './model';
import { descendantsNamed, hasAncestor, numAttr, parseXml } from './xmlDoc';

const words = (s: string | null): string[] => (s ?? '').trim().split(/\s+/).filter(Boolean);

function addMolecule(m: Element, d: Drawing): void {
    const ids = new Map<string, number>();
    const own = (e: Element) => {
        // Belongs to this molecule, not to a group molecule nested in it.
        for (let p = e.parentElement; p; p = p.parentElement) if (p.localName === 'molecule') return p === m;
        return false;
    };
    for (const arr of descendantsNamed(m, 'atomArray').filter(own)) {
        // Compact form: one attribute per property, space-separated across atoms.
        const compactIds = words(arr.getAttribute('atomID'));
        if (compactIds.length > 0) {
            const el = words(arr.getAttribute('elementType'));
            const x = words(arr.getAttribute('x2') ?? arr.getAttribute('x3'));
            const y = words(arr.getAttribute('y2') ?? arr.getAttribute('y3'));
            const chg = words(arr.getAttribute('formalCharge'));
            compactIds.forEach((id, i) => {
                ids.set(id, d.atoms.length);
                d.atoms.push(atomOf(el[i] ?? 'C', Number(x[i]) || 0, Number(y[i]) || 0, Number(chg[i]) || 0));
            });
        }
    }
    for (const a of descendantsNamed(m, 'atom').filter(own)) {
        const x = numAttr(a, a.hasAttribute('x2') ? 'x2' : 'x3');
        const y = numAttr(a, a.hasAttribute('y2') ? 'y2' : 'y3');
        const atom = atomOf(a.getAttribute('elementType') ?? 'C', Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0,
            Number.parseInt(a.getAttribute('formalCharge') ?? '0', 10) || 0);
        const alias = a.getAttribute('mrvAlias');
        if (alias) atom.label = alias;
        const hc = Number.parseInt(a.getAttribute('hydrogenCount') ?? '', 10);
        if (Number.isFinite(hc)) atom.hs = hc;
        ids.set(a.getAttribute('id') ?? `#${d.atoms.length}`, d.atoms.length);
        d.atoms.push(atom);
    }
    for (const b of descendantsNamed(m, 'bond').filter(own)) {
        const refs = words(b.getAttribute('atomRefs2'));
        const a = ids.get(refs[0]);
        const e = ids.get(refs[1]);
        if (a === undefined || e === undefined) continue;
        const o = b.getAttribute('order') ?? '1';
        const stereo = (descendantsNamed(b, 'bondStereo')[0]?.textContent ?? '').trim();
        const bond: DBond = {
            a, b: e, order: o === 'A' ? 1.5 : Math.min(3, Number.parseInt(o, 10) || 1),
            style: stereo === 'W' ? 'wedge' : stereo === 'H' ? 'hash' : 'plain',
        };
        d.bonds.push(bond);
    }
}

export function parseMrv(text: string): Drawing {
    const doc = parseXml(text);
    const d = emptyDrawing();
    for (const m of descendantsNamed(doc, 'molecule')) {
        if (!hasAncestor(m, 'molecule')) addMolecule(m, d);
    }
    for (const r of descendantsNamed(doc, 'arrow')) {
        const x1 = numAttr(r, 'x1'), y1 = numAttr(r, 'y1'), x2 = numAttr(r, 'x2'), y2 = numAttr(r, 'y2');
        if ([x1, y1, x2, y2].every(Number.isFinite)) d.arrows.push({ x1, y1: -y1, x2, y2: -y2 });
    }
    // Older files draw the reaction arrow as a polyline of points.
    for (const pl of descendantsNamed(doc, 'MPolyline')) {
        const pts = descendantsNamed(pl, 'MPoint').map(p => [numAttr(p, 'x'), numAttr(p, 'y')]);
        if (pts.length >= 2 && pts.every(p => p.every(Number.isFinite))) {
            const a = pts[0], b = pts[pts.length - 1];
            d.arrows.push({ x1: a[0], y1: -a[1], x2: b[0], y2: -b[1] });
        }
    }
    if (d.atoms.length === 0) throw new Error('no atoms');
    return d;
}

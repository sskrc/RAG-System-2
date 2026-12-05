/**
 * ChemDraw's binary CDX: a header, then objects (tag with the high bit set,
 * a 4-byte id, properties and child objects, closed by a 0 tag). Properties
 * are a tag, a 2-byte length (0xFFFF: a 4-byte length follows) and the data.
 * Only what a structure picture needs is read: nodes (position, element,
 * charge, label), bonds (order, begin / end, display) and captions.
 */
import { symbolOfAtomicNumber } from '../molecule/elements';
import { emptyDrawing, type BondStyle, type Drawing } from './model';

const MAGIC = 'VjCD0100';
const HEADER = 28;
const MAX_DEPTH = 64;
const MAX_OBJECTS = 500_000;

const OBJ = { page: 0x8001, node: 0x8004, bond: 0x8005, text: 0x8006 } as const;
const PROP = {
    position: 0x0200, nodeType: 0x0400, element: 0x0402, charge: 0x0421, string: 0x0700,
    bondOrder: 0x0600, bondDisplay: 0x0601, bondBegin: 0x0604, bondEnd: 0x0605,
} as const;

interface CdxObject {
    tag: number;
    id: number;
    props: Map<number, Uint8Array>;
    children: CdxObject[];
}

function looksLikeCdx(head: Uint8Array): boolean {
    for (let i = 0; i < MAGIC.length; i++) if (head[i] !== MAGIC.charCodeAt(i)) return false;
    return true;
}

/** The document: the header's last bytes already hold its tag and id, so what follows is its body. */
function readTree(bytes: Uint8Array): CdxObject {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = HEADER;
    let count = 0;
    const readBody = (obj: CdxObject, depth: number): CdxObject => {
        if (depth > MAX_DEPTH || ++count > MAX_OBJECTS) throw new Error('CDX too deep');
        while (pos + 2 <= bytes.length) {
            const t = view.getUint16(pos, true);
            pos += 2;
            if (t === 0) return obj;
            if (t & 0x8000) {
                const child: CdxObject = { tag: t, id: view.getUint32(pos, true), props: new Map(), children: [] };
                pos += 4;
                obj.children.push(readBody(child, depth + 1));
                continue;
            }
            let len = view.getUint16(pos, true);
            pos += 2;
            if (len === 0xffff) { len = view.getUint32(pos, true); pos += 4; }
            if (pos + len > bytes.length) throw new Error('CDX truncated');
            obj.props.set(t, bytes.subarray(pos, pos + len));
            pos += len;
        }
        return obj;
    };
    return readBody({ tag: 0x8000, id: 0, props: new Map(), children: [] }, 0);
}

const i16 = (d: Uint8Array | undefined) => (d && d.length >= 2 ? new DataView(d.buffer, d.byteOffset, d.length).getInt16(0, true) : undefined);
const u32 = (d: Uint8Array | undefined) => (d && d.length >= 4 ? new DataView(d.buffer, d.byteOffset, d.length).getUint32(0, true) : undefined);
const i8 = (d: Uint8Array | undefined) => (d && d.length >= 1 ? new DataView(d.buffer, d.byteOffset, d.length).getInt8(0) : undefined);

/** CDXPoint2D is y then x, in 1/65536 point. */
function pointOf(d: Uint8Array | undefined): [number, number] | null {
    if (!d || d.length < 8) return null;
    const v = new DataView(d.buffer, d.byteOffset, d.length);
    return [v.getInt32(4, true) / 65536, v.getInt32(0, true) / 65536];
}

/** CDXString: a count of style runs (10 bytes each), then the characters. */
function stringOf(d: Uint8Array | undefined): string {
    if (!d || d.length < 2) return '';
    const runs = new DataView(d.buffer, d.byteOffset, d.length).getUint16(0, true);
    return new TextDecoder('utf-8').decode(d.subarray(2 + runs * 10));
}

const DISPLAY: Record<number, [BondStyle, boolean]> = {
    0: ['plain', false], 1: ['dash', false], 2: ['hash', false], 3: ['hash', false], 4: ['hash', true], 5: ['bold', false],
    6: ['wedge', false], 7: ['wedge', true], 8: ['wavy', false], 9: ['wedge', false], 10: ['wedge', true],
};

const ORDER: Record<number, number> = { 1: 1, 2: 2, 4: 3, 8: 4 };

function walk(o: CdxObject, visit: (c: CdxObject, inNode: boolean) => void, inNode = false): void {
    for (const c of o.children) {
        visit(c, inNode);
        walk(c, visit, inNode || c.tag === OBJ.node);
    }
}

function pageDrawing(page: CdxObject): Drawing {
    const d = emptyDrawing();
    const ids = new Map<number, number>();
    const bonds: CdxObject[] = [];
    walk(page, (c, inNode) => {
        if (inNode) return;
        if (c.tag === OBJ.node) {
            const p = pointOf(c.props.get(PROP.position));
            if (!p) return;
            const type = i16(c.props.get(PROP.nodeType)) ?? 1;
            const z = i16(c.props.get(PROP.element)) ?? 6;
            const t = c.children.find(k => k.tag === OBJ.text);
            const label = t ? stringOf(t.props.get(PROP.string)).trim() : '';
            const isElement = type === 1 || type === 0;
            // An external connection point is not an atom.
            if (type === 12) return;
            ids.set(c.id, d.atoms.length);
            d.atoms.push({
                x: p[0], y: p[1], el: isElement ? symbolOfAtomicNumber(z) || '*' : '*',
                charge: i8(c.props.get(PROP.charge)) ?? 0, label: label || (isElement ? undefined : 'R'),
            });
        } else if (c.tag === OBJ.bond) bonds.push(c);
        else if (c.tag === OBJ.text && c.props.has(PROP.position)) {
            const p = pointOf(c.props.get(PROP.position));
            const lines = stringOf(c.props.get(PROP.string)).split(/\r\n|\r|\n/);
            if (p && lines.some(l => l.trim())) d.texts.push({ x: p[0], y: p[1], lines });
        }
    });
    for (const b of bonds) {
        const a = ids.get(u32(b.props.get(PROP.bondBegin)) ?? -1);
        const e = ids.get(u32(b.props.get(PROP.bondEnd)) ?? -1);
        if (a === undefined || e === undefined || a === e) continue;
        const [style, swap] = DISPLAY[i16(b.props.get(PROP.bondDisplay)) ?? 0] ?? ['plain', false];
        d.bonds.push({ a: swap ? e : a, b: swap ? a : e, order: ORDER[i16(b.props.get(PROP.bondOrder)) ?? 1] ?? 1, style });
    }
    d.bondLength = 14.4;
    return d;
}

export function parseCdx(bytes: Uint8Array): Drawing[] {
    if (!looksLikeCdx(bytes)) throw new Error('not a CDX file');
    const pages = readTree(bytes).children.filter(c => c.tag === OBJ.page);
    const drawings = pages.map(pageDrawing).filter(d => d.atoms.length > 0 || d.texts.length > 0);
    if (drawings.length === 0) throw new Error('empty page');
    return drawings;
}

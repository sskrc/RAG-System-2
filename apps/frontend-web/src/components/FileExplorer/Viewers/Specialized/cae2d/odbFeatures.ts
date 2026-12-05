// ODB++ `features`: one layer of a board's job (the file inside the archive's `steps/<step>/layers/<layer>/`).
// A symbol table (`$0 r100`, `$1 rect200x100`), then lines (L), pads (P), arcs (A), texts (T) and surfaces
// (S … OB/OS/OC/OE … SE). Symbol sizes are in mils for a file in inches and in microns for one in millimetres;
// either way a thousandth of the file's unit.

import { DrawingBuilder, type Drawing } from './drawModel';
import { pillOutline } from './shapes';

const MAX_LINES = 8_000_000;
const SYMBOL_UNIT = 0.001;

interface Symbol { kind: 'round' | 'square' | 'rect' | 'oval' | 'diamond' | 'octagon' | 'other'; w: number; h: number }

function parseSymbol(name: string): Symbol {
    const n = name.toLowerCase();
    const sized = /^(rect|oval|di|oct|donut_r|donut_s|hex_l|hex_s|ellipse)(?:_?[a-z]*)?(-?[\d.]+)x(-?[\d.]+)/.exec(n);
    if (sized) {
        const w = Number(sized[2]) * SYMBOL_UNIT;
        const h = Number(sized[3]) * SYMBOL_UNIT;
        const kind = sized[1] === 'rect' ? 'rect' : sized[1] === 'oval' || sized[1] === 'ellipse' ? 'oval' : sized[1] === 'di' ? 'diamond' : sized[1] === 'oct' ? 'octagon' : 'other';
        return { kind, w, h };
    }
    const simple = /^(r|s)([\d.]+)$/.exec(n);
    if (simple) {
        const d = Number(simple[2]) * SYMBOL_UNIT;
        return { kind: simple[1] === 'r' ? 'round' : 'square', w: d, h: d };
    }
    const donut = /^donut_[a-z]*?([\d.]+)x/.exec(n);
    if (donut) { const d = Number(donut[1]) * SYMBOL_UNIT; return { kind: 'round', w: d, h: d }; }
    return { kind: 'other', w: 0, h: 0 };
}

/** The outline points of a pad of `sym` centred at (x, y), turned by `angle` radians (mirrored in x first when asked). */
function padPoints(sym: Symbol, x: number, y: number, angle: number, mirror: boolean): number[] | null {
    const hw = sym.w / 2;
    const hh = sym.h / 2;
    let local: number[];
    if (sym.kind === 'rect' || sym.kind === 'square') local = [-hw, -hh, hw, -hh, hw, hh, -hw, hh];
    else if (sym.kind === 'diamond') local = [-hw, 0, 0, -hh, hw, 0, 0, hh];
    else if (sym.kind === 'octagon') {
        const c = Math.min(hw, hh) * 0.4142;
        local = [-hw + c, -hh, hw - c, -hh, hw, -hh + c, hw, hh - c, hw - c, hh, -hw + c, hh, -hw, hh - c, -hw, -hh + c];
    } else if (sym.kind === 'oval') {
        local = pillOutline(sym.w, sym.h);
    } else return null;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const out: number[] = [];
    for (let i = 0; i < local.length; i += 2) {
        const lx = mirror ? -local[i] : local[i];
        const ly = local[i + 1];
        out.push(x + lx * c - ly * s, y + lx * s + ly * c);
    }
    return out;
}

/** The arc from (x0, y0) to (x1, y1) around (cx, cy); `clockwise` as the file says it. */
function arcPoints(x0: number, y0: number, x1: number, y1: number, cx: number, cy: number, clockwise: boolean): number[] {
    const r = Math.hypot(x0 - cx, y0 - cy);
    const a0 = Math.atan2(y0 - cy, x0 - cx);
    const a1 = Math.atan2(y1 - cy, x1 - cx);
    const turn = Math.PI * 2;
    let sweep = clockwise ? -(((a0 - a1) % turn + turn) % turn) : ((a1 - a0) % turn + turn) % turn;
    if (Math.abs(sweep) < 1e-9) sweep = clockwise ? -turn : turn;
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
    const out: number[] = [];
    for (let i = 1; i <= steps; i++) {
        const a = a0 + (sweep * i) / steps;
        out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    out[out.length - 2] = x1;
    out[out.length - 1] = y1;
    return out;
}

export function parseOdbFeatures(text: string): Drawing {
    const b = new DrawingBuilder();
    const positive = b.layer('positive');
    const negative = b.layer('negative');
    const labels = b.layer('text');
    const symbols: Symbol[] = [];
    let units = '';
    let counted = 0;
    let surface: { fill: boolean; ring: number[]; island: boolean } | null = null;
    let surfaceNegative = false;
    let features = 0;
    let recognised = false;

    const lines = text.split(/\r?\n/);
    if (lines.length > MAX_LINES) throw new Error('TOO_LARGE');
    for (const raw of lines) {
        if (!raw || raw[0] === '#') continue;
        const line = raw.split(';')[0].trim();
        if (!line) continue;
        const t = line.split(/\s+/);
        const head = t[0];
        if (head.startsWith('UNITS=')) { units = head.slice(6); recognised = true; continue; }
        if (head[0] === '$') { symbols[Number(head.slice(1))] = parseSymbol(t[1] ?? ''); recognised = true; continue; }
        if (head === 'F') { counted = Number(t[1]) || 0; continue; }
        const n = (i: number) => Number(t[i]);
        const layer = (pol: string | undefined) => (pol === 'N' ? negative : positive);
        switch (head) {
            case 'L': {
                recognised = true;
                features++;
                const sym = symbols[n(5)];
                b.poly(layer(t[6]), [n(1), n(2), n(3), n(4)], { width: sym ? Math.min(sym.w, sym.h || sym.w) : 0 });
                break;
            }
            case 'P': {
                recognised = true;
                features++;
                const sym = symbols[n(3)];
                const orient = n(6);
                const arbitrary = orient === 8 || orient === 9;
                const angle = arbitrary ? (n(7) * Math.PI) / 180 : ((orient % 4) * Math.PI) / 2;
                const mirror = arbitrary ? orient === 9 : orient >= 4;
                if (!sym) break;
                const pts = padPoints(sym, n(1), n(2), angle, mirror);
                if (pts) b.poly(layer(t[4]), pts, { closed: true, fill: true });
                else b.arc(layer(t[4]), n(1), n(2), Math.max(sym.w, 0.0005) / 2, Math.max(sym.w, 0.0005) / 2, 0, Math.PI * 2, { fill: true });
                break;
            }
            case 'A': {
                recognised = true;
                features++;
                const sym = symbols[n(7)];
                b.poly(layer(t[8]), [n(1), n(2), ...arcPoints(n(1), n(2), n(3), n(4), n(5), n(6), t[10] === 'Y')], { width: sym ? Math.min(sym.w, sym.h || sym.w) : 0 });
                break;
            }
            case 'T': {
                recognised = true;
                features++;
                const q = line.match(/'((?:[^']|'')*)'/) ?? line.match(/\s(\S+)\s+\S*$/);
                const body = q ? q[1] : '';
                b.text(labels, n(1), n(2), n(7) || 0.05, (Number(t[5]) % 4) * (Math.PI / 2), body);
                break;
            }
            case 'S':
                recognised = true;
                features++;
                surfaceNegative = t[1] === 'N';
                surface = null;
                break;
            case 'OB': surface = { fill: t[3] !== 'H', ring: [n(1), n(2)], island: t[3] !== 'H' }; break;
            case 'OS': if (surface) surface.ring.push(n(1), n(2)); break;
            case 'OC': if (surface && surface.ring.length >= 2) {
                const k = surface.ring.length;
                surface.ring.push(...arcPoints(surface.ring[k - 2], surface.ring[k - 1], n(1), n(2), n(3), n(4), t[5] === 'Y'));
            } break;
            case 'OE':
                if (surface) b.poly(surfaceNegative ? negative : positive, surface.ring, { closed: true, fill: surface.island });
                surface = null;
                break;
            default: break;
        }
    }
    if (!recognised) throw new Error('NOT_ODB');
    b.info.push(['units', units || '?']);
    b.info.push(['features', String(features)]);
    if (counted) b.info.push(['declared', String(counted)]);
    b.info.push(['symbols', String(symbols.filter(Boolean).length)]);
    return b.finish();
}

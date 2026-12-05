import { decodeText } from './model';
import { codeLabel, GlyphFontError, MAX_GLYPHS, num, type GlyphFont, type GlyphItem } from './glyphFont';

// Glyphs (.glyphs, Glyphs 2 and 3): an OpenStep property list. Paths are
// lists of nodes (`"x y LINE"` in Glyphs 2, `(x, y, l)` in Glyphs 3); the
// first master's layer of each glyph is drawn, components placed by their
// offset only.

type Plist = string | Plist[] | { [key: string]: Plist };

function parsePlist(src: string): Plist {
    let i = 0;
    const ws = () => {
        for (;;) {
            while (i < src.length && /\s/.test(src[i])) i++;
            if (src[i] === '/' && src[i + 1] === '/') while (i < src.length && src[i] !== '\n') i++;
            else if (src[i] === '/' && src[i + 1] === '*') {
                const end = src.indexOf('*/', i + 2);
                i = end < 0 ? src.length : end + 2;
            } else return;
        }
    };
    const str = (): string => {
        if (src[i] === '"') {
            let out = '';
            i++;
            while (i < src.length && src[i] !== '"') {
                if (src[i] === '\\' && i + 1 < src.length) {
                    i++;
                    out += src[i] === 'n' ? '\n' : src[i];
                } else out += src[i];
                i++;
            }
            i++;
            return out;
        }
        const m = /^[^\s{}()=;,"<>]+/.exec(src.slice(i, i + 256));
        if (!m) throw new GlyphFontError('Bad property list');
        i += m[0].length;
        return m[0];
    };
    const value = (depth: number): Plist => {
        if (depth > 40) throw new GlyphFontError('Property list too deep');
        ws();
        const c = src[i];
        if (c === '{') {
            i++;
            const obj: { [key: string]: Plist } = {};
            for (;;) {
                ws();
                if (i >= src.length) throw new GlyphFontError('Unterminated dictionary');
                if (src[i] === '}') {
                    i++;
                    return obj;
                }
                const key = str();
                ws();
                if (src[i] === '=') i++;
                obj[key] = value(depth + 1);
                ws();
                if (src[i] === ';') i++;
            }
        }
        if (c === '(') {
            i++;
            const arr: Plist[] = [];
            for (;;) {
                ws();
                if (i >= src.length) throw new GlyphFontError('Unterminated array');
                if (src[i] === ')') {
                    i++;
                    return arr;
                }
                arr.push(value(depth + 1));
                ws();
                if (src[i] === ',') i++;
            }
        }
        if (c === '<') {
            const end = src.indexOf('>', i);
            i = end < 0 ? src.length : end + 1;
            return '';
        }
        return str();
    };
    return value(0);
}

const asObj = (v: Plist | undefined): { [key: string]: Plist } | null => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const asArr = (v: Plist | undefined): Plist[] => (Array.isArray(v) ? v : []);
const asStr = (v: Plist | undefined): string => (typeof v === 'string' ? v : '');

interface Node {
    x: number;
    y: number;
    t: 'o' | 'l' | 'c' | 'q' | 'm';
}

function nodeOf(v: Plist): Node | null {
    let x: number, y: number, kind: string;
    if (typeof v === 'string') {
        const p = v.split(/\s+/);
        [x, y, kind] = [Number(p[0]), Number(p[1]), (p[2] ?? '').toLowerCase()];
    } else if (Array.isArray(v)) {
        [x, y, kind] = [Number(asStr(v[0])), Number(asStr(v[1])), asStr(v[2]).toLowerCase()];
    } else return null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const t = kind.startsWith('o') ? 'o' : kind.startsWith('c') ? 'c' : kind.startsWith('q') ? 'q' : kind.startsWith('m') ? 'm' : 'l';
    return { x, y, t };
}

function pathData(nodes: Node[], closed: boolean, dx: number, dy: number): string {
    if (nodes.length < 2) return '';
    const P = (n: Node) => `${num(n.x + dx)} ${num(n.y + dy)}`;
    let d = '';
    if (!closed) {
        d = `M${P(nodes[0])}`;
        let off: Node[] = [];
        for (const n of nodes.slice(1)) {
            if (n.t === 'o') off.push(n);
            else {
                d += off.length >= 2 ? `C${P(off[0])} ${P(off[1])} ${P(n)}` : off.length === 1 ? `Q${P(off[0])} ${P(n)}` : `L${P(n)}`;
                off = [];
            }
        }
        return d;
    }
    let s = -1;
    for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].t !== 'o') { s = i; break; }
    if (s < 0) return '';
    d = `M${P(nodes[s])}`;
    let off: Node[] = [];
    for (let k = 1; k <= nodes.length; k++) {
        const n = nodes[(s + k) % nodes.length];
        if (n.t === 'o') off.push(n);
        else {
            d += off.length >= 2 ? `C${P(off[0])} ${P(off[1])} ${P(n)}` : off.length === 1 ? `Q${P(off[0])} ${P(n)}` : `L${P(n)}`;
            off = [];
        }
    }
    return `${d}Z`;
}

export function openGlyphsApp(bytes: Uint8Array): GlyphFont {
    const root = asObj(parsePlist(decodeText(bytes)));
    if (!root) throw new GlyphFontError('Not a Glyphs file');
    const glyphList = asArr(root.glyphs).map(asObj).filter((g): g is { [key: string]: Plist } => g !== null);
    if (!glyphList.length) throw new GlyphFontError('No glyphs');
    const masters = asArr(root.fontMaster).map(asObj);
    const master = masters[0];
    const masterId = asStr(master?.id);
    const em = Number(asStr(root.unitsPerEm)) || 1000;
    const asc = Number(asStr(master?.ascender)) || em * 0.8;
    const desc = -(Number(asStr(master?.descender)) || -em * 0.2);
    const byName = new Map<string, { [key: string]: Plist }>();
    for (const g of glyphList) byName.set(asStr(g.glyphname), g);
    const layerOf = (g: { [key: string]: Plist }) => {
        const layers = asArr(g.layers).map(asObj).filter((l): l is { [key: string]: Plist } => l !== null);
        return layers.find((l) => asStr(l.layerId) === masterId) ?? layers[0];
    };
    const draw = (g: { [key: string]: Plist }, dx: number, dy: number, depth: number): string => {
        const layer = layerOf(g);
        if (!layer) return '';
        let d = '';
        const shapes = [...asArr(layer.paths), ...asArr(layer.shapes), ...asArr(layer.components)].map(asObj);
        for (const sh of shapes) {
            if (!sh) continue;
            const nodes = asArr(sh.nodes).map(nodeOf).filter((n): n is Node => n !== null);
            if (nodes.length) {
                d += pathData(nodes, asStr(sh.closed) !== '0', dx, dy);
                continue;
            }
            const ref = asStr(sh.ref) || asStr(sh.name);
            const target = ref ? byName.get(ref) : undefined;
            if (target && depth < 3) {
                let ox = 0, oy = 0;
                const t = /\{\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+)\s*\}/.exec(asStr(sh.transform));
                if (t) [ox, oy] = [Number(t[1]), Number(t[2])];
                const pos = asArr(sh.pos);
                if (pos.length >= 2) [ox, oy] = [Number(asStr(pos[0])), Number(asStr(pos[1]))];
                d += draw(target, dx + ox, dy + oy, depth + 1);
            }
        }
        return d;
    };
    const glyphs: GlyphItem[] = glyphList.slice(0, MAX_GLYPHS).map((g) => {
        const uni = parseInt(asStr(g.unicode).split(',')[0], 16);
        return { label: Number.isFinite(uni) ? codeLabel(uni) : asStr(g.glyphname), d: draw(g, 0, 0, 0) };
    });
    const info: [string, string][] = [
        ['k.family', asStr(root.familyName)],
        ['k.version', `${asStr(root.versionMajor) || '?'}.${asStr(root.versionMinor) || '0'}`],
        ['k.unitsPerEm', String(em)],
        ['k.masters', String(masters.length)],
        ['k.glyphs', String(glyphList.length)],
    ];
    return { format: 'Glyphs', info: info.filter((r) => r[1]), cell: [-em * 0.05, -asc, em * 1.1, asc + desc], flip: true, glyphs, total: glyphList.length, notes: ['n.glyphsMaster'] };
}

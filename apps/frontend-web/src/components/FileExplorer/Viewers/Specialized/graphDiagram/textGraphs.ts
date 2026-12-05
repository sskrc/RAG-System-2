import { GraphBuilder, normalizeColor, toNumber, truthy, type GraphData } from './graphModel';

// The text graph formats: GML, Pajek (.net / .paj) and GUESS GDF.

const clip = (s: string) => s.replace(/\s+$/, '');

/* ───────────────────────── GML ───────────────────────── */

type GmlValue = string | number | GmlList;
type GmlList = Array<[string, GmlValue]>;

function gmlTokens(src: string): string[] {
    const out: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|\[|\]|[^\s[\]"]+/g;
    let m: RegExpExecArray | null;
    // A '#' starts a comment only at the start of a line.
    const body = src.replace(/^[ \t]*#.*$/gm, '');
    while ((m = re.exec(body))) {
        if (m[1] !== undefined) out.push(`"${m[1]}`);
        else out.push(m[0]);
        if (out.length > 4_000_000) throw new Error('large');
    }
    return out;
}

function gmlList(tokens: string[], at: { i: number }, depth: number): GmlList {
    const list: GmlList = [];
    if (depth > 24) throw new Error('format');
    while (at.i < tokens.length) {
        const key = tokens[at.i++];
        if (key === ']') return list;
        const value = tokens[at.i++];
        if (value === undefined) break;
        if (value === '[') list.push([key, gmlList(tokens, at, depth + 1)]);
        else if (value.startsWith('"')) list.push([key, value.slice(1).replace(/&quot;/g, '"').replace(/&amp;/g, '&')]);
        else list.push([key, Number.isFinite(Number(value)) ? Number(value) : value]);
    }
    return list;
}

const gmlGet = (l: GmlList, key: string): GmlValue | undefined => l.find(([k]) => k === key)?.[1];
const gmlText = (v: GmlValue | undefined): string | undefined => (v === undefined || typeof v === 'object' ? undefined : String(v));
const gmlNum = (v: GmlValue | undefined): number | undefined => (typeof v === 'number' ? v : undefined);

export function parseGml(src: string): GraphData {
    const tokens = gmlTokens(src);
    const top = gmlList(tokens, { i: 0 }, 0);
    const graph = gmlGet(top, 'graph');
    if (!graph || typeof graph !== 'object') throw new Error('format');
    const directed = gmlNum(gmlGet(graph, 'directed')) === 1;
    const b = new GraphBuilder();
    for (const [k, v] of graph) {
        if (k !== 'node' || typeof v !== 'object') continue;
        const id = gmlText(gmlGet(v, 'id'));
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        const node = b.nodes[i];
        node.label = gmlText(gmlGet(v, 'label')) ?? id;
        for (const [ak, av] of v) {
            const s = gmlText(av);
            if (s !== undefined && ak !== 'id' && ak !== 'label') node.attrs[ak] = s;
        }
        const g = gmlGet(v, 'graphics');
        if (g && typeof g === 'object') {
            node.x = gmlNum(gmlGet(g, 'x'));
            node.y = gmlNum(gmlGet(g, 'y'));
            const w = gmlNum(gmlGet(g, 'w')) ?? gmlNum(gmlGet(g, 'h'));
            if (w !== undefined) node.size = w;
            node.color = normalizeColor(gmlText(gmlGet(g, 'fill')));
        }
    }
    for (const [k, v] of graph) {
        if (k !== 'edge' || typeof v !== 'object') continue;
        const s = gmlText(gmlGet(v, 'source'));
        const t = gmlText(gmlGet(v, 'target'));
        if (s === undefined || t === undefined) continue;
        b.edge(s, t, directed, { label: gmlText(gmlGet(v, 'label')), weight: gmlNum(gmlGet(v, 'value')) ?? gmlNum(gmlGet(v, 'weight')) });
    }
    return b.build('GML', directed);
}

/* ───────────────────────── Pajek ───────────────────────── */

function pajekTokens(line: string): string[] {
    const out: string[] = [];
    const re = /"([^"]*)"|\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) out.push(m[1] ?? m[0]);
    return out;
}

/** `.net` and `.paj`: the first network of the file (a `.paj` project holds several). */
export function parsePajek(src: string): GraphData {
    const b = new GraphBuilder();
    let section = '';
    let directed = false;
    let networks = 0;
    let count = 0;
    let bare = false;
    for (const raw of src.split(/\r\n|\r|\n/)) {
        const line = raw.trim();
        if (line === '' || line.startsWith('%')) continue;
        if (line.startsWith('*')) {
            const head = line.slice(1).split(/\s/)[0].toLowerCase();
            if (head === 'network') {
                networks++;
                if (networks > 1) break;
                section = '';
                continue;
            }
            section = head;
            if (head === 'vertices') {
                count = Math.min(Number(line.split(/\s+/)[1]) || 0, 1_000_000);
                bare = true;
            }
            if (head === 'arcs' || head === 'arcslist') directed = true;
            continue;
        }
        const t = pajekTokens(line);
        if (section === 'vertices') {
            const i = b.node(t[0]);
            if (i < 0) continue;
            const node = b.nodes[i];
            if (t[1] !== undefined) node.label = t[1];
            const x = toNumber(t[2]);
            const y = toNumber(t[3]);
            if (x !== undefined && y !== undefined) {
                node.x = x;
                node.y = y;
            }
            const ic = t.indexOf('ic');
            if (ic >= 0 && t[ic + 1]) node.attrs.color = t[ic + 1];
            node.color = normalizeColor(ic >= 0 ? t[ic + 1] : undefined);
            bare = false;
        } else if (section === 'edges' || section === 'arcs') {
            if (t.length >= 2) b.edge(t[0], t[1], section === 'arcs', { weight: toNumber(t[2]) });
        } else if (section === 'edgeslist' || section === 'arcslist') {
            for (let i = 1; i < t.length; i++) b.edge(t[0], t[i], section === 'arcslist');
        }
    }
    // "*Vertices 5" with no vertex lines: the vertices are 1..n.
    if (bare) for (let i = 1; i <= count; i++) b.node(String(i));
    if (b.nodes.length === 0 && b.edges.length === 0) throw new Error('format');
    return b.build('Pajek', directed);
}

/* ───────────────────────── GDF ───────────────────────── */

function gdfCells(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quote = '';
    for (const ch of line) {
        if (quote) {
            if (ch === quote) quote = '';
            else cur += ch;
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === ',') {
            out.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    out.push(cur);
    return out;
}

/** GUESS GDF: `nodedef>name VARCHAR,...` rows, then `edgedef>node1 VARCHAR,node2 VARCHAR,...` rows. */
export function parseGdf(src: string): GraphData {
    const b = new GraphBuilder();
    let mode: 'node' | 'edge' | '' = '';
    let cols: string[] = [];
    let directedDefault = false;
    for (const raw of src.split(/\r\n|\r|\n/)) {
        const line = clip(raw);
        if (line.trim() === '') continue;
        const def = /^(nodedef|edgedef)>\s*(.*)$/i.exec(line);
        if (def) {
            mode = def[1].toLowerCase() === 'nodedef' ? 'node' : 'edge';
            cols = gdfCells(def[2]).map(c => c.trim().split(/\s+/)[0].toLowerCase());
            continue;
        }
        if (!mode) continue;
        const cells = gdfCells(line);
        const get = (name: string) => {
            const at = cols.indexOf(name);
            return at >= 0 ? cells[at] : undefined;
        };
        if (mode === 'node') {
            const name = get('name');
            if (name === undefined) continue;
            const i = b.node(name);
            if (i < 0) continue;
            const node = b.nodes[i];
            node.label = get('label') || name;
            node.x = toNumber(get('x'));
            node.y = toNumber(get('y'));
            node.color = normalizeColor(get('color'));
            node.size = toNumber(get('width'));
            cols.forEach((c, k) => {
                if (!['name', 'label', 'x', 'y', 'color', 'width', 'height', 'visible', 'style', 'labelvisible', 'fixed'].includes(c) && cells[k] !== undefined && cells[k] !== '') node.attrs[c] = cells[k];
            });
        } else {
            const a = get('node1');
            const c = get('node2');
            if (a === undefined || c === undefined) continue;
            const directed = truthy(get('directed'));
            if (directed) directedDefault = true;
            b.edge(a, c, directed, { label: get('label') || undefined, weight: toNumber(get('weight')) });
        }
    }
    if (b.nodes.length === 0) throw new Error('format');
    return b.build('GDF', directedDefault);
}

/* ───────────────────────── sniffs ───────────────────────── */

const ext = (filename: string) => filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();

/**
 * `.gml` is also GML the geography markup, and `.gdf` is also BioSig's binary
 * signal format. The graph text starts with `graph [` (after optional
 * `Creator "..."` / `Version n` lines) or with `nodedef>`; the others start
 * with `<` or with the bytes `GDF `.
 */
export function looksLikeGraphText(head: Uint8Array, filename: string): boolean {
    const kind = ext(filename);
    if (kind !== 'gml' && kind !== 'gdf') return false;
    let text = new TextDecoder('latin1').decode(head.subarray(0, 8192));
    if (text.charCodeAt(0) === 0xef) text = text.slice(3);
    if (text.includes('\0')) return false;
    if (kind === 'gdf') return /^\s*nodedef>/i.test(text);
    const body = text.replace(/^[ \t]*#.*$/gm, '');
    return /^\s*(?:(?:creator|version|comment)\s+(?:"[^"]*"|\S+)\s*)*graph\s*\[/i.test(body);
}

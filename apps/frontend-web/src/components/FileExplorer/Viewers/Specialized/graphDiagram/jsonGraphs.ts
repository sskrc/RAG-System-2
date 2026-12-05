import { GraphBuilder, normalizeColor, toNumber, type GraphData } from './graphModel';

// Cytoscape.js JSON (`.cyjs`) and the CX stream a Cytoscape session may hold.

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);

function scalarAttrs(data: Json, skip: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) {
        if (skip.includes(k)) continue;
        const s = str(v);
        if (s !== undefined) out[k] = s;
    }
    return out;
}

export function parseCyjs(src: string): GraphData {
    const doc: unknown = JSON.parse(src);
    let nodes: unknown[] = [];
    let edges: unknown[] = [];
    const elements = isObject(doc) ? doc.elements : doc;
    if (Array.isArray(elements)) {
        nodes = elements.filter(e => isObject(e) && (e.group === 'nodes' || (e.group === undefined && isObject(e.data) && e.data.source === undefined)));
        edges = elements.filter(e => isObject(e) && (e.group === 'edges' || (e.group === undefined && isObject(e.data) && e.data.source !== undefined)));
    } else if (isObject(elements)) {
        nodes = Array.isArray(elements.nodes) ? elements.nodes : [];
        edges = Array.isArray(elements.edges) ? elements.edges : [];
    } else {
        throw new Error('format');
    }
    const b = new GraphBuilder();
    for (const n of nodes) {
        if (!isObject(n) || !isObject(n.data)) continue;
        const id = str(n.data.id) ?? str(n.data.SUID);
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        const node = b.nodes[i];
        node.attrs = scalarAttrs(n.data, ['id']);
        node.label = str(n.data.name) ?? str(n.data.label) ?? str(n.data.shared_name) ?? id;
        const pos = n.position;
        if (isObject(pos)) {
            const x = typeof pos.x === 'number' ? pos.x : undefined;
            const y = typeof pos.y === 'number' ? pos.y : undefined;
            if (x !== undefined && y !== undefined) {
                node.x = x;
                node.y = y;
            }
        }
        node.color = normalizeColor(str(n.data.color) ?? str(n.data['background-color']) ?? str(n.data.background_color));
        node.size = toNumber(str(n.data.size));
    }
    for (const e of edges) {
        if (!isObject(e) || !isObject(e.data)) continue;
        const s = str(e.data.source);
        const t = str(e.data.target);
        if (s === undefined || t === undefined) continue;
        b.edge(s, t, false, { label: str(e.data.interaction) ?? str(e.data.label), weight: toNumber(str(e.data.weight)) });
    }
    return b.build('Cytoscape.js', false);
}

/** CX: an array of aspects (`nodes`, `edges`, `nodeAttributes`, `cartesianLayout`). */
export function parseCx(src: string): GraphData {
    const doc: unknown = JSON.parse(src);
    if (!Array.isArray(doc)) throw new Error('format');
    const aspect = (name: string): Json[] => {
        const found = doc.find(a => isObject(a) && Array.isArray(a[name]));
        return found && isObject(found) ? (found[name] as unknown[]).filter(isObject) : [];
    };
    const b = new GraphBuilder();
    for (const n of aspect('nodes')) {
        const id = str(n['@id']);
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        b.nodes[i].label = str(n.n) ?? id;
    }
    for (const a of aspect('nodeAttributes')) {
        const id = str(a.po);
        if (id === undefined || !b.has(id) || typeof a.n !== 'string') continue;
        const v = Array.isArray(a.v) ? a.v.join(', ') : str(a.v);
        if (v !== undefined) b.nodes[b.node(id)].attrs[a.n] = v;
    }
    for (const p of aspect('cartesianLayout')) {
        const id = str(p.node);
        if (id === undefined || !b.has(id)) continue;
        const node = b.nodes[b.node(id)];
        if (typeof p.x === 'number' && typeof p.y === 'number') {
            node.x = p.x;
            node.y = p.y;
        }
    }
    for (const e of aspect('edges')) {
        const s = str(e.s);
        const t = str(e.t);
        if (s !== undefined && t !== undefined) b.edge(s, t, false, { label: str(e.i) });
    }
    return b.build('CX', false);
}

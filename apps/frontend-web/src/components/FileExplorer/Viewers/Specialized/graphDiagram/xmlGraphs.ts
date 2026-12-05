import { descendants, kid, kids, parseXml, type XNode } from '../hobbyData/xml';
import { GraphBuilder, normalizeColor, rgbToHex, toNumber, truthy, type GraphData } from './graphModel';

// GraphML (with yEd's y:* drawing data), GEXF (with viz:*) and XGMML, the XML
// the Cytoscape session holds. The XML reader drops namespace prefixes, so
// `y:ShapeNode` is `ShapeNode` and `viz:position` is `position`.

/** The first node under `n` (itself included) for which `pick` answers. */
function find(n: XNode, pick: (n: XNode) => boolean, depth = 0): XNode | undefined {
    if (pick(n)) return n;
    if (depth > 8) return undefined;
    for (const c of n.children) {
        const hit = find(c, pick, depth + 1);
        if (hit) return hit;
    }
    return undefined;
}

const text = (n: XNode | undefined) => (n ? n.text.trim() : '');

function graphmlGraph(root: XNode): XNode {
    const doc = kid(root, 'graphml') ?? root;
    const g = kid(doc, 'graph') ?? descendants(root, 'graph')[0];
    if (!g) throw new Error('format');
    return g;
}

export function parseGraphml(src: string): GraphData {
    const root = parseXml(src);
    const graph = graphmlGraph(root);
    const keys = new Map<string, string>();
    for (const k of descendants(root, 'key')) keys.set(k.attrs.id, k.attrs['attr.name'] ?? k.attrs.name ?? k.attrs.id);
    const defaultDirected = (graph.attrs.edgedefault ?? 'undirected') === 'directed';
    const b = new GraphBuilder();
    let yed = false;

    // A node's data: plain values become attributes, a yEd drawing gives geometry, fill and label.
    const readData = (n: XNode, target: { attrs: Record<string, string> }, node?: number) => {
        for (const d of kids(n, 'data')) {
            const name = keys.get(d.attrs.key) ?? d.attrs.key;
            if (d.children.length === 0) {
                const v = text(d);
                if (v !== '') target.attrs[name] = v;
                continue;
            }
            if (node === undefined) continue;
            const geom = find(d, c => c.name === 'Geometry' && c.attrs.x !== undefined);
            const shape = find(d, c => kid(c, 'Geometry') !== undefined);
            const g = shape ? kid(shape, 'Geometry') : geom;
            if (g) {
                yed = true;
                const w = toNumber(g.attrs.width) ?? 0;
                const h = toNumber(g.attrs.height) ?? 0;
                const x = toNumber(g.attrs.x);
                const y = toNumber(g.attrs.y);
                const gn = b.nodes[node];
                if (x !== undefined && y !== undefined) {
                    gn.x = x + w / 2;
                    gn.y = y + h / 2;
                }
                if (w > 0) gn.size = Math.max(w, h);
                const fill = shape ? find(shape, c => c.name === 'Fill' && c.attrs.color !== undefined) : undefined;
                const color = normalizeColor(fill?.attrs.color);
                if (color) gn.color = color;
                const label = shape ? find(shape, c => c.name === 'NodeLabel' && c.text.trim() !== '') : undefined;
                if (label) gn.label = label.text.trim();
            }
        }
    };

    for (const n of descendants(graph, 'node')) {
        const id = n.attrs.id;
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        const node = b.nodes[i];
        readData(n, node, i);
        if (node.label === node.id) {
            const named = node.attrs.label ?? node.attrs.name ?? node.attrs.Label ?? node.attrs.Name;
            if (named) node.label = named;
        }
    }
    for (const e of descendants(graph, 'edge')) {
        const s = e.attrs.source;
        const t = e.attrs.target;
        if (s === undefined || t === undefined) continue;
        const holder = { attrs: {} as Record<string, string> };
        readData(e, holder);
        let directed = e.attrs.directed === undefined ? defaultDirected : truthy(e.attrs.directed);
        let label = holder.attrs.label ?? holder.attrs.name ?? holder.attrs.Label;
        for (const d of kids(e, 'data')) {
            const arrows = find(d, c => c.name === 'Arrows');
            if (arrows) {
                yed = true;
                directed = (arrows.attrs.target ?? 'none') !== 'none' || (arrows.attrs.source ?? 'none') !== 'none';
            }
            const l = find(d, c => c.name === 'EdgeLabel' && c.text.trim() !== '');
            if (l) label = l.text.trim();
        }
        b.edge(s, t, directed, { label, weight: toNumber(holder.attrs.weight) });
    }
    return b.build(yed ? 'GraphML (yEd)' : 'GraphML', defaultDirected || b.edges.some(e => e.directed));
}

export function parseGexf(src: string): GraphData {
    const root = parseXml(src);
    const graph = descendants(root, 'graph')[0];
    if (!graph) throw new Error('format');
    const titles = new Map<string, string>();
    for (const a of descendants(graph, 'attribute')) titles.set(a.attrs.id, a.attrs.title ?? a.attrs.id);
    const defaultDirected = (graph.attrs.defaultedgetype ?? 'undirected') === 'directed';
    const b = new GraphBuilder();
    let viz = false;
    for (const n of descendants(graph, 'node')) {
        const id = n.attrs.id;
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        const node = b.nodes[i];
        node.label = n.attrs.label ?? id;
        for (const v of descendants(n, 'attvalue')) {
            const key = v.attrs.for ?? v.attrs.id;
            if (key !== undefined && v.attrs.value !== undefined) node.attrs[titles.get(key) ?? key] = v.attrs.value;
        }
        const pos = kid(n, 'position');
        const x = toNumber(pos?.attrs.x);
        const y = toNumber(pos?.attrs.y);
        if (x !== undefined && y !== undefined) {
            node.x = x;
            node.y = -y; // Gephi's y axis points up.
            viz = true;
        }
        const col = kid(n, 'color');
        if (col) node.color = rgbToHex(Number(col.attrs.r ?? 0), Number(col.attrs.g ?? 0), Number(col.attrs.b ?? 0));
        const size = toNumber(kid(n, 'size')?.attrs.value);
        if (size !== undefined) node.size = size;
    }
    for (const e of descendants(graph, 'edge')) {
        if (e.attrs.source === undefined || e.attrs.target === undefined) continue;
        const type = e.attrs.type ?? (defaultDirected ? 'directed' : 'undirected');
        b.edge(e.attrs.source, e.attrs.target, type === 'directed', { label: e.attrs.label, weight: toNumber(e.attrs.weight) });
    }
    return b.build(viz ? 'GEXF (viz)' : 'GEXF', defaultDirected || b.edges.some(e => e.directed));
}

/** XGMML, Cytoscape's own XML: `<att name value>` attributes, `<graphics x y fill>`. */
export function parseXgmml(src: string): GraphData {
    const root = parseXml(src);
    const graph = descendants(root, 'graph')[0] ?? kid(root, 'graph');
    if (!graph) throw new Error('format');
    const b = new GraphBuilder();
    for (const n of descendants(graph, 'node')) {
        const id = n.attrs.id;
        if (id === undefined) continue;
        const i = b.node(id);
        if (i < 0) break;
        const node = b.nodes[i];
        node.label = n.attrs.label ?? id;
        for (const a of kids(n, 'att')) {
            if (a.attrs.name && a.attrs.value !== undefined && a.attrs.type !== 'list') node.attrs[a.attrs.name] = a.attrs.value;
        }
        const g = kid(n, 'graphics');
        const x = toNumber(g?.attrs.x);
        const y = toNumber(g?.attrs.y);
        if (x !== undefined && y !== undefined) {
            node.x = x;
            node.y = y;
        }
        const color = normalizeColor(g?.attrs.fill);
        if (color) node.color = color;
    }
    const directed = graph.attrs.directed === '1' || truthy(graph.attrs.directed);
    for (const e of descendants(graph, 'edge')) {
        if (e.attrs.source === undefined || e.attrs.target === undefined) continue;
        b.edge(e.attrs.source, e.attrs.target, directed, { label: e.attrs.label });
    }
    return b.build('XGMML', directed);
}

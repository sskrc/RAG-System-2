import { DccError, emptyDoc, type DccDoc, type GraphEdge, type GraphNode, type NodeGraph } from './types';

// MaterialX `.mtlx`: XML whose elements are nodes and whose `<input>`s name
// the node (`nodename`) or node graph (`nodegraph`) they read. Each
// `<nodegraph>` becomes a graph of its own; the nodes at the top of the
// document (the surface shader, the material) are one more.

/** Top-level elements that are not nodes of the graph. */
const NOT_NODES = new Set([
    'look', 'materialassign', 'collection', 'nodedef', 'nodegraph', 'implementation', 'typedef', 'unitdef', 'unittypedef',
    'attributedef', 'variant', 'variantset', 'variantassign', 'visibility', 'propertyset', 'propertysetassign', 'property',
    'targetdef', 'token', 'xi:include',
]);

function graphOf(scope: Element, name: string, outside: Set<string>): NodeGraph {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const ids = new Set<string>();
    for (const child of Array.from(scope.children)) {
        const tag = child.tagName;
        if (tag === 'input' || NOT_NODES.has(tag)) continue;
        const id = child.getAttribute('name');
        if (!id) continue;
        ids.add(id);
        const type = child.getAttribute('type');
        nodes.push({ id, label: id, sub: type ? `${tag} · ${type}` : tag });
    }
    const seenGraphs = new Set<string>();
    for (const child of Array.from(scope.children)) {
        const to = child.getAttribute('name');
        if (!to || !ids.has(to)) continue;
        const sources = child.tagName === 'output' ? [child] : Array.from(child.children).filter((c) => c.tagName === 'input');
        for (const input of sources) {
            const from = input.getAttribute('nodename');
            if (from && ids.has(from)) edges.push({ from, to });
            const graph = input.getAttribute('nodegraph');
            if (graph && outside.has(graph)) {
                const id = `graph:${graph}`;
                if (!seenGraphs.has(id)) {
                    seenGraphs.add(id);
                    nodes.push({ id, label: graph, sub: 'nodegraph' });
                }
                edges.push({ from: id, to });
            }
        }
    }
    return { name, nodes, edges };
}

export function parseMaterialX(bytes: Uint8Array): DccDoc {
    const text = new TextDecoder('utf-8').decode(bytes);
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const root = xml.documentElement;
    if (!root || root.tagName === 'parsererror' || xml.getElementsByTagName('parsererror').length > 0 || root.tagName !== 'materialx') {
        throw new DccError('Not a MaterialX document');
    }
    const doc = emptyDoc('MaterialX');
    const version = root.getAttribute('version');
    if (version) doc.fields.push({ key: 'version', value: version });
    const colorspace = root.getAttribute('colorspace');
    if (colorspace) doc.fields.push({ key: 'colorSpace', value: colorspace });
    const prefix = root.getAttribute('fileprefix');
    if (prefix) doc.fields.push({ key: 'filePrefix', value: prefix });

    const graphElements = Array.from(root.children).filter((c) => c.tagName === 'nodegraph');
    const graphNames = new Set(graphElements.map((g) => g.getAttribute('name') ?? ''));
    const graphs: NodeGraph[] = [];
    const top = graphOf(root, 'materialx', graphNames);
    if (top.nodes.length > 0) graphs.push(top);
    for (const g of graphElements) graphs.push(graphOf(g, g.getAttribute('name') ?? 'nodegraph', new Set()));
    doc.graphs = graphs.filter((g) => g.nodes.length > 0);
    doc.fields.push({ key: 'nodegraphs', value: String(graphElements.length) });
    doc.fields.push({ key: 'nodes', value: String(graphs.reduce((n, g) => n + g.nodes.length, 0)) });

    const files = new Set<string>();
    for (const input of Array.from(root.getElementsByTagName('input'))) {
        if (input.getAttribute('type') === 'filename') {
            const v = input.getAttribute('value');
            if (v) files.add(v);
        }
    }
    if (files.size > 0) doc.lists = [{ key: 'textures', items: [...files] }];
    doc.text = text;
    return doc;
}

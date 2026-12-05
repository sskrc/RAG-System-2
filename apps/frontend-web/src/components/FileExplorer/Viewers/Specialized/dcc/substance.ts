import { DccError, emptyDoc, type DccDoc, type GraphEdge, type GraphNode, type NodeGraph } from './types';

// Substance Designer `.sbs` (the XML package): each `<graph>` is a list of
// `<compNode>`s with a position (`gpos`), a kind (a built-in filter, an
// instance of another graph, an output or input bridge) and the `<connection>`s
// that name the node feeding them. `.sbsar` (the compiled archive) is not read.

const attr = (el: Element | null | undefined, tag: string): string =>
    el ? Array.from(el.children).find((c) => c.tagName === tag)?.getAttribute('v') ?? '' : '';

const child = (el: Element, tag: string): Element | undefined => Array.from(el.children).find((c) => c.tagName === tag);

function graphOf(g: Element): NodeGraph {
    const name = attr(g, 'identifier') || 'graph';
    // the names the graph gives its outputs, by the uid the output bridge carries
    const outputNames = new Map<string, string>();
    for (const o of Array.from(child(g, 'graphOutputs')?.children ?? [])) outputNames.set(attr(o, 'uid'), attr(o, 'identifier'));
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    for (const c of Array.from(child(g, 'compNodes')?.children ?? [])) {
        const id = attr(c, 'uid');
        if (!id) continue;
        const impl = child(c, 'compImplementation');
        const body = impl?.children[0];
        let label = body?.tagName ?? 'node';
        let sub: string | undefined;
        if (body?.tagName === 'compFilter') {
            label = attr(body, 'filter') || 'filter';
        } else if (body?.tagName === 'compInstance') {
            label = /^pkg:\/\/\/([^?]*)/.exec(attr(body, 'path'))?.[1] ?? 'instance';
            sub = 'graph';
        } else if (body?.tagName === 'compOutputBridge') {
            label = outputNames.get(attr(body, 'output')) || 'output';
            sub = 'output';
        } else if (body?.tagName === 'compInputBridge') {
            label = 'input';
            sub = 'input';
        }
        const pos = attr(child(c, 'GUILayout'), 'gpos').split(/\s+/).map(Number);
        nodes.push({ id, label, sub, x: Number.isFinite(pos[0]) && pos.length >= 2 ? pos[0] : undefined, y: Number.isFinite(pos[1]) ? pos[1] : undefined });
        for (const conn of Array.from(child(c, 'connections')?.children ?? [])) {
            const from = attr(conn, 'connRef');
            if (from) edges.push({ from, to: id });
        }
    }
    return { name, nodes, edges };
}

export function parseSubstance(bytes: Uint8Array): DccDoc {
    const text = new TextDecoder('utf-8').decode(bytes);
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const root = xml.documentElement;
    if (!root || root.tagName !== 'package' || xml.getElementsByTagName('parsererror').length > 0) throw new DccError('Not a Substance package');
    const doc = emptyDoc('Substance');
    const version = attr(root, 'formatVersion');
    if (version) doc.fields.push({ key: 'version', value: version });
    const deps = child(root, 'dependencies');
    doc.fields.push({ key: 'dependencies', value: String(deps?.children.length ?? 0) });
    const graphs = Array.from(xml.getElementsByTagName('graph')).map(graphOf).filter((g) => g.nodes.length > 0);
    doc.graphs = graphs;
    doc.fields.push({ key: 'graphs', value: String(graphs.length) });
    doc.fields.push({ key: 'nodes', value: String(graphs.reduce((n, g) => n + g.nodes.length, 0)) });
    const files = Array.from(deps?.children ?? []).map((d) => attr(d, 'filename')).filter(Boolean);
    if (files.length > 0) doc.lists = [{ key: 'dependencies', items: files }];
    if (graphs.length === 0) doc.notes.push({ key: 'noGraph' });
    return doc;
}

import { gunzipSync, strFromU8, unzipSync } from 'fflate';
import { decodeText } from '../hobbyData/text';
import type { GraphData } from './graphModel';
import { parseCx, parseCyjs } from './jsonGraphs';
import { parseGdf, parseGml, parsePajek } from './textGraphs';
import { parseGexf, parseGraphml, parseXgmml } from './xmlGraphs';

export interface ParsedGraph {
    graph: GraphData;
    /** The text the graph was read from, for the "as written" tab. */
    text: string;
}

const MAX_INNER_BYTES = 64 * 1024 * 1024;

const extOf = (filename: string) => filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();

/** A Cytoscape session is a zip; the networks are XGMML (or CX) files inside it. */
function readSession(bytes: Uint8Array): ParsedGraph {
    const files = unzipSync(bytes, {
        filter: f => /\.(?:xgmml|cx)(?:\.gz)?$/i.test(f.name) && f.originalSize <= MAX_INNER_BYTES,
    });
    const names = Object.keys(files).sort((a, b) => files[b].length - files[a].length);
    for (const name of names) {
        const raw = /\.gz$/i.test(name) ? gunzipSync(files[name]) : files[name];
        const text = strFromU8(raw);
        const graph = /\.cx(?:\.gz)?$/i.test(name) ? parseCx(text) : parseXgmml(text);
        if (graph.nodes.length > 0) return { graph, text };
    }
    throw new Error('format');
}

export function parseGraphFile(bytes: Uint8Array, filename: string): ParsedGraph {
    if (bytes.length === 0) throw new Error('empty');
    const kind = extOf(filename);
    if (kind === 'cys') return readSession(bytes);
    const text = decodeText(bytes);
    let graph: GraphData;
    switch (kind) {
        case 'gml': graph = parseGml(text); break;
        case 'paj':
        case 'pajek': graph = parsePajek(text); break;
        case 'gdf': graph = parseGdf(text); break;
        case 'cyjs': graph = parseCyjs(text); break;
        case 'gexf': graph = parseGexf(text); break;
        default: graph = /<gexf[\s>]/.test(text.slice(0, 4000)) ? parseGexf(text) : parseGraphml(text);
    }
    if (graph.nodes.length === 0) throw new Error('format');
    return { graph, text };
}

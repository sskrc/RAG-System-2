// What every graph reader produces, and the helpers they share. Nodes are
// indexed, edges point at indexes, so the viewer never looks an id up while
// it draws.

export interface GraphNode {
    id: string;
    label: string;
    x?: number;
    y?: number;
    /** A colour the file gives (`#rrggbb`). */
    color?: string;
    /** A size the file gives, in the file's own unit. */
    size?: number;
    attrs: Record<string, string>;
}

export interface GraphEdge {
    s: number;
    t: number;
    directed: boolean;
    label?: string;
    weight?: number;
}

export interface GraphData {
    nodes: GraphNode[];
    edges: GraphEdge[];
    directed: boolean;
    /** The file's own name for its format ("GraphML (yEd)", "GML"). */
    format: string;
    /** Every node has x and y in the file. */
    positioned: boolean;
    /** Nodes or edges beyond the limits were left out. */
    truncated: boolean;
}

const MAX_GRAPH_NODES = 60000;
const MAX_GRAPH_EDGES = 200000;

export class GraphBuilder {
    readonly nodes: GraphNode[] = [];
    readonly edges: GraphEdge[] = [];
    truncated = false;
    private readonly index = new Map<string, number>();

    /** The node with this id, made when new. -1 once the node limit is reached. */
    node(id: string): number {
        const known = this.index.get(id);
        if (known !== undefined) return known;
        if (this.nodes.length >= MAX_GRAPH_NODES) {
            this.truncated = true;
            return -1;
        }
        this.nodes.push({ id, label: id, attrs: {} });
        this.index.set(id, this.nodes.length - 1);
        return this.nodes.length - 1;
    }

    has(id: string): boolean {
        return this.index.has(id);
    }

    edge(source: string, target: string, directed: boolean, extra: { label?: string; weight?: number } = {}): void {
        if (this.edges.length >= MAX_GRAPH_EDGES) {
            this.truncated = true;
            return;
        }
        const s = this.node(source);
        const t = this.node(target);
        if (s < 0 || t < 0) return;
        this.edges.push({ s, t, directed, ...extra });
    }

    build(format: string, directed: boolean): GraphData {
        const positioned = this.nodes.length > 0 && this.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
        return { nodes: this.nodes, edges: this.edges, directed, format, positioned, truncated: this.truncated };
    }
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

export const rgbToHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/**
 * A colour a file wrote ("#f00", "#FFCC00", "255,0,0", "rgb(1,2,3)", 0xRRGGBB
 * as a number) as `#rrggbb`; undefined when it is none of these.
 */
export function normalizeColor(value: string | number | undefined): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 0xffffff ? `#${Math.round(value).toString(16).padStart(6, '0')}` : undefined;
    const s = value.trim();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
    if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{8}$/i.test(s)) return s.slice(0, 7).toLowerCase();
    const triple = /^(?:rgba?\()?\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/.exec(s);
    if (triple) return rgbToHex(Number(triple[1]), Number(triple[2]), Number(triple[3]));
    return undefined;
}

export const toNumber = (s: string | undefined): number | undefined => {
    if (s === undefined || s.trim() === '') return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
};

/** A file's own truth value ("true", "1", "yes"). */
export const truthy = (s: string | undefined): boolean => s !== undefined && /^(?:true|1|yes|t)$/i.test(s.trim());

import type * as THREE from 'three';

// What every reader of the 3D and DCC formats hands to `DccPreview`: facts
// for the overview, trees for the structure, node graphs, curves, and, for the
// few formats that carry a shape the reader can rebuild, a scene.

/** One line of the overview. `key` is a name in `preview.dcc.field.*`. */
export interface DccField {
    key: string;
    value: string;
}

export interface TreeNode {
    label: string;
    /** Smaller text after the label (the type, a count). */
    detail?: string;
    children?: TreeNode[];
}

export interface GraphNode {
    id: string;
    label: string;
    /** The node's kind, drawn under the label. */
    sub?: string;
    /** A position the file gives (Substance); the rest are laid out by depth. */
    x?: number;
    y?: number;
}

export interface GraphEdge {
    from: string;
    to: string;
}

export interface NodeGraph {
    name: string;
    nodes: GraphNode[];
    edges: GraphEdge[];
}

/** A motion curve sampled to points (time in seconds). */
export interface MotionCurve {
    id: string;
    target: string;
    points: [number, number][];
}

export interface DccImage {
    width: number;
    height: number;
    /** Top row first. */
    rgba: Uint8ClampedArray;
}

/** A `preview.dcc.note.*` key, with the numbers it names. */
export interface DccNote {
    key: string;
    count?: number;
}

export interface DccDoc {
    /** The format's name as people say it ("Blender", "OpenUSD"). */
    format: string;
    fields: DccField[];
    notes: DccNote[];
    /** `title` is a name in `preview.dcc.tree.*`. */
    tree?: { title: string; nodes: TreeNode[] };
    graphs?: NodeGraph[];
    curves?: MotionCurve[];
    /** A group of lists (textures, expressions): a title key and its lines. */
    lists?: { key: string; items: string[] }[];
    thumbnail?: DccImage;
    scene?: THREE.Object3D;
    /** The file's own text, for the formats that are text. */
    text?: string;
}

export const emptyDoc = (format: string): DccDoc => ({ format, fields: [], notes: [] });

/** Throws with this when a file is not what its name says. */
export class DccError extends Error {}

/** Most bytes of a file a reader takes whole. */
export const MAX_DCC_BYTES = 192 * 1024 * 1024;
/** Most rows a tree keeps before saying it was cut. */
export const MAX_TREE_NODES = 6000;

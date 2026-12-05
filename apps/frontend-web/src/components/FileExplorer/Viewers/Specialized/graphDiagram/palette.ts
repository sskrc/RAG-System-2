/**
 * The colours the network graph and the diagrams are drawn in.
 *
 * These are drawing data, not chrome: the graph canvas and the diagram SVG
 * are laid out on a sheet of paper (a drawing is not repainted by the app
 * theme, and a node colour written in the file must be judged on a ground
 * it was chosen for). Every colour a file does not give comes from here.
 */

/** The sheet the graph canvas and the diagram SVG are drawn on. */
export const PAPER = '#ffffff';
/** Text and default strokes on the paper. */
export const INK = '#1f2328';
/** Secondary text on the paper (node labels away from the selection, tick numbers). */
export const INK_DIM = '#57606a';

/** Edges of a graph, the one drawn when nothing is selected. */
export const GRAPH_EDGE = 'rgba(110, 120, 135, 0.45)';
/** Edges touching the selected node. */
export const GRAPH_EDGE_ACTIVE = '#e8590c';
/** A node whose file gives no colour. */
export const GRAPH_NODE = '#4f7cac';
/** The selected node, and its ring. */
export const GRAPH_SELECTED = '#e8590c';
/** The neighbours of the selected node, and search matches. */
export const GRAPH_NEIGHBOR = '#f59f00';
/** The halo behind a label, so it reads over edges. */
export const GRAPH_LABEL_HALO = 'rgba(255, 255, 255, 0.85)';

/** Fill of a diagram shape the file leaves unfilled, and of data boxes in a timing diagram. */
export const DIAGRAM_FILL = '#f6f8fa';
/** The unknown-value hatch of a timing diagram, and its high-Z line. */
export const WAVE_UNKNOWN = '#cfd6dd';
/** Data boxes of a timing diagram, by WaveDrom's digit 2..9 (`=` is the first). */
export const WAVE_DATA = ['#fefefe', '#ffffb4', '#ffe0b9', '#b9e0ff', '#ccfdfe', '#e0b0ff', '#b9ffb9', '#ffc4c4', '#d9d9d9'];
/** The group bracket and the edge-annotation lines of a timing diagram. */
export const WAVE_MARK = '#6e7781';

/** Ditaa's colour tags (`cRED`, `cGRE`, ...), as Ditaa defines them. */
export const DITAA_TAGS: Readonly<Record<string, string>> = {
    RED: '#ee5555', GRE: '#77cc77', BLU: '#7799ff', PNK: '#ffaacc', YEL: '#eeee66', BLK: '#666666',
};

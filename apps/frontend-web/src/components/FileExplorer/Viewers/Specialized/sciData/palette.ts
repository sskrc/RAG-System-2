/**
 * Fills and ink of the Graphviz graphs (reaction nodes, event vertices).
 * Graphviz draws on its own white paper (see GraphvizPreview), so these are
 * the drawing's colours, not the app theme's.
 */
export const GRAPH = {
    reactionFill: '#e8e8e8',
    reactionText: '#202020',
    vertexFill: '#808080',
} as const;

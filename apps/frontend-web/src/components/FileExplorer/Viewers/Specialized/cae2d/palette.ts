// Colours the CAE / 2D-CAD / board drawings are painted with. They are the drawing's own content
// (a layer's colour is how a layer is told from the next), drawn on the fixed dark stage, so they do
// not follow the theme.

/** One colour per layer, in the order the layers are found; bright enough for the dark stage. */
const LAYER_COLORS: readonly string[] = [
    '#4fc3f7', '#ff8a65', '#9ccc65', '#ba68c8', '#ffd54f', '#4db6ac', '#f06292', '#7986cb',
    '#a1887f', '#90a4ae', '#e57373', '#81c784', '#64b5f6', '#ffb74d', '#4dd0e1', '#dce775',
];

export const layerColor = (index: number): string => LAYER_COLORS[index % LAYER_COLORS.length];

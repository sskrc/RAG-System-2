// Colours the map content is drawn in (vector tile layers, features of a
// GeoPackage). Content, not chrome: they tell layers apart over any basemap.
const LAYER_COLORS = ['#60a5fa', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#22d3ee', '#fb7185', '#a3e635'];
export const colorForLayer = (index: number): string => LAYER_COLORS[index % LAYER_COLORS.length];
/** Fill used for polygon interiors in vector tiles. */
export const FILL_ALPHA = 0.28;

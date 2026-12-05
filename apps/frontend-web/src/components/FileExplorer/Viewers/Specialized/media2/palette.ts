// Colours that are the data of the Q9 viewers: the page layout drawing
// (page sheet, frame outlines, text ink).

/** A colour triple as the canvas takes it. */
export const rgbCss = (c: readonly [number, number, number]): string => `rgb(${c[0]},${c[1]},${c[2]})`;

export const LAYOUT_COLORS = {
    sheet: '#ffffff',
    sheetEdge: '#9aa0a6',
    textFrame: '#2b6cb0',
    imageFrame: '#2f855a',
    shape: '#b7791f',
    line: '#718096',
    ink: '#1a202c',
    group: '#805ad5',
} as const;

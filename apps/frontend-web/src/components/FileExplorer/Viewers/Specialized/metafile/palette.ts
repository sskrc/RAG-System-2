// The ground and the inks a metafile is drawn on. A metafile is a drawing on paper
// (the colours in it are its own), so the paper and the default pen and brush are
// fixed across themes, like the stock objects of GDI itself.

/** The paper the picture is drawn on. */
export const PAPER = '#ffffff';
/** The GDI stock pen, text and BLACKNESS fill. */
export const INK = '#000000';
/** GDI stock brushes: WHITE, LTGRAY, GRAY, DKGRAY, BLACK. */
export const STOCK_BRUSH_COLORS = ['#ffffff', '#c0c0c0', '#808080', '#404040', '#000000'] as const;

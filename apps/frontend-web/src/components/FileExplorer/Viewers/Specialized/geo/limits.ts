// Ceilings for what a geo file may expand to on the main thread.
export const MAX_ITEMS = 50_000;
export const MAX_TEXT_BYTES = 64 * 1024 * 1024;
/** Features one file draws (each is an SVG element); past this the rest is counted, not drawn. */
export const MAX_FEATURES = 5_000;

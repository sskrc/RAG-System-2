/**
 * Gerber archive -> board stackup: the parts that are pure arithmetic and
 * string work, kept out of the component so they can be tested in the node
 * vitest project (no DOM here - the sanitizer and the injection stay in the
 * .tsx).
 *
 * Everything here is about the gap between "a zip full of files" and "a
 * board": which entries are actually layers, what unit each one is in, and
 * where each one has to be moved to so they land on top of each other.
 */

import type { GerberSide, GerberType } from 'whats-that-gerber';

/** Board units, as gerber-to-svg reports them per layer. */
export type GerberUnits = 'in' | 'mm';

/**
 * The half of a gerber-to-svg converter we read. The real type is
 * `ConverterResult` from gerber-to-svg; this is the structural subset, so the
 * pure functions below can be exercised with plain object literals.
 */
export interface ConverterLike {
    /** `''` when the file produced no image at all. */
    units: GerberUnits | '';
    /** `[xMin, yMin, width, height]`, at 1000x the real value IN `units`. */
    viewBox: number[];
    /** The drawn children. Empty when nothing plotted. */
    layer: unknown[];
}

export interface StackLayerLike {
    type: GerberType;
    side: GerberSide;
    converter?: ConverterLike;
}

/* ------------------------------------------------------------------ *
 * Which zip entries are layers
 * ------------------------------------------------------------------ */

/**
 * Entries that are not board data, however much their extension looks like
 * it.
 *
 * `__MACOSX/._Gerber_TopLayer.GTL` is the case that matters: macOS writes an
 * AppleDouble resource fork beside every file it zips, keeping the original
 * name and therefore the original extension. whats-that-gerber types it
 * `copper top` from the name alone, and its binary contents then plot as
 * nothing or as noise.
 */
export const isIgnoredEntry = (entryPath: string): boolean => {
    if (entryPath.endsWith('/')) return true;
    const name = entryPath.split('/').pop() ?? entryPath;
    return (
        entryPath.startsWith('__MACOSX/')
        || entryPath.includes('/__MACOSX/')
        || name.startsWith('._')
        || name === '.DS_Store'
        || name === 'Thumbs.db'
    );
};

/**
 * Whether a `.txt` is really an NC drill file.
 *
 * `.txt` has to be accepted because that is what Altium (and so most JLCPCB
 * uploads) calls its Excellon output. It is also what a fab-notes readme is
 * called, and whats-that-gerber types BOTH as `drill` because it only ever
 * sees the name. Only the bytes can tell them apart, so every `.txt` goes
 * through here before it is treated as a layer.
 *
 * Excellon starts with an `M48` header, or - for the header-less dialect -
 * goes straight to tool selects and coordinates. Prose matches none of it.
 */
export const looksLikeExcellon = (text: string): boolean => {
    const head = text.slice(0, 4096);
    if (/^\s*M48\b/m.test(head)) return true;
    // Header-less: a tool select plus at least one drilled coordinate.
    const hasTool = /^\s*T\d+\b/m.test(head);
    const hasCoord = /^\s*(?:G\d+)?\s*X-?[\d.]+\s*Y-?[\d.]+\s*$/m.test(head);
    return hasTool && hasCoord;
};

/** True for entries that need `looksLikeExcellon` before they count. */
export const needsExcellonSniff = (entryPath: string): boolean =>
    entryPath.toLowerCase().endsWith('.txt');

/* ------------------------------------------------------------------ *
 * Units
 * ------------------------------------------------------------------ */

/**
 * Factor that takes a coordinate in `source` units into `target` units.
 *
 * gerber-to-svg reports a viewBox at 1000x the real value in whatever unit
 * THAT FILE declared, and the files of one board do not have to agree - a
 * board plotted in millimetres with an Excellon drill in inches is the normal
 * Altium and Eagle output. Composite them without this and the drill lands at
 * 1/25.4 scale in the corner of the board, small enough to read as "a few
 * stray dots" rather than as a bug.
 */
export const unitScale = (target: GerberUnits, source: GerberUnits): number => {
    if (target === source) return 1;
    return target === 'in' ? 1 / 25.4 : 25.4;
};

/* ------------------------------------------------------------------ *
 * Compositing one layer into the shared box
 * ------------------------------------------------------------------ */

/**
 * The transform that puts one layer's own coordinate space onto the board's.
 *
 * Two things have to be undone at once.
 *
 * SCALE: the layer's numbers are in its own unit (see `unitScale`).
 *
 * FLIP: Gerber counts Y upwards and SVG counts it down, so gerber-to-svg
 * wraps each layer in `translate(0, L) scale(1,-1)` with
 * `L = height + 2*yMin` of THAT LAYER's box. That constant is per layer, so
 * two layers with different extents come out flipped about different axes and
 * do not line up. The board's own constant is `C = 2*yMin + height` of the
 * combined box.
 *
 * Writing y for a point's Gerber coordinate in the layer's native unit:
 *
 *   the layer's own wrapper gives   L - y          (native units)
 *   scaling by s gives              s*L - s*y      (board units)
 *   we want                         C - s*y        (board units, shared axis)
 *
 * so the offset is `C - s*L`, applied after the scale. In SVG the rightmost
 * transform runs first, hence `translate(...) scale(...)` in that order.
 *
 * Returns null when the layer has nothing to place.
 */
export const overlayTransform = (
    converter: ConverterLike,
    targetUnits: GerberUnits,
    combinedViewBox: number[],
): string | null => {
    if (!converter.units || converter.viewBox.length !== 4 || combinedViewBox.length !== 4) {
        return null;
    }
    const s = unitScale(targetUnits, converter.units);
    const layerFlip = converter.viewBox[3] + 2 * converter.viewBox[1];
    const boardFlip = combinedViewBox[3] + 2 * combinedViewBox[1];
    const dy = boardFlip - s * layerFlip;

    const parts: string[] = [];
    if (Math.abs(dy) > 1e-9) parts.push(`translate(0 ${dy})`);
    if (s !== 1) parts.push(`scale(${s})`);
    return parts.length ? parts.join(' ') : '';
};

/* ------------------------------------------------------------------ *
 * What is worth drawing, and in what order
 * ------------------------------------------------------------------ */

/**
 * A layer that plotted nothing.
 *
 * gerber-to-svg does not fail on a file it cannot make sense of; it returns
 * `units: ''` and `viewBox: [0,0,0,0]`. Folding that box into the board's
 * extents drags them to the origin, which for a board laid out away from the
 * origin (Altium's default) shrinks the whole render into one corner. It also
 * puts a row in the layer list that can never show anything.
 */
export const isRenderable = (layer: StackLayerLike): boolean =>
    !!layer.converter && layer.converter.units !== '' && layer.converter.layer.length > 0;

/**
 * Painter's order for the layer overlay, bottom of the stack first.
 *
 * The outline goes last so the board's edge stays readable over a copper
 * pour, and the drill sits above copper so holes read as holes. A type not
 * listed here (`drawing`, or null) sorts to the very bottom.
 */
export const OVERLAY_ORDER: readonly GerberType[] = [
    'soldermask',
    'solderpaste',
    'copper',
    'drill',
    'silkscreen',
    'outline',
];

/** Back of the board first, so the near side wins where they overlap. */
const SIDE_ORDER: Record<string, number> = { bottom: 0, inner: 1, all: 2, top: 3 };

export const compareOverlay = (a: StackLayerLike, b: StackLayerLike): number => {
    const byType = OVERLAY_ORDER.indexOf(a.type as GerberType) - OVERLAY_ORDER.indexOf(b.type as GerberType);
    if (byType !== 0) return byType;
    return (SIDE_ORDER[a.side ?? ''] ?? -1) - (SIDE_ORDER[b.side ?? ''] ?? -1);
};

/** Stable sort into painter's order. */
export const sortForOverlay = <T extends StackLayerLike>(layers: readonly T[]): T[] =>
    layers.slice().sort(compareOverlay);

/* ------------------------------------------------------------------ *
 * Naming
 * ------------------------------------------------------------------ */

/**
 * i18n key suffix for a layer's role, e.g. `copper.top`. `preview.gerberLayer`
 * holds the translations; an untyped file falls back to `unknown`.
 */
export const layerRoleKey = (type: GerberType, side: GerberSide): string => {
    if (!type) return 'unknown';
    const sided: GerberType[] = ['copper', 'soldermask', 'silkscreen', 'solderpaste'];
    if (sided.includes(type) && side) return `${type}.${side}`;
    return type;
};

/** Whether this set of layers can produce a realistic board render. */
export const canRenderBoard = (layers: readonly StackLayerLike[]): boolean =>
    layers.some((l) => isRenderable(l) && l.type === 'soldermask');

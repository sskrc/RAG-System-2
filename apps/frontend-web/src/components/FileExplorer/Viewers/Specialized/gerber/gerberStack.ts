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
import { ExpansionBudget } from '../../Common/parseLimits';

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

/* ------------------------------------------------------------------ *
 * JLCPCB multi-colour silkscreen
 * ------------------------------------------------------------------ */

/**
 * EasyEDA Pro's colour-silkscreen layers, which are ENCRYPTED.
 *
 * A board ordered with JLCPCB's multi-colour silkscreen exports its artwork
 * as `Fabrication_ColorfulTopSilkscreen.FCTS`, `...BottomSilkscreen.FCBS` and
 * `...BoardOutlineLayer.FCBO`. They are not Gerber: the whole file is
 * ciphertext from byte 0 - a 256-byte RSA-2048/OAEP-SHA256 wrapped AES-128
 * key, a 256-byte wrapped GCM nonce, the payload, and a 16-byte GCM tag. Only
 * JLCPCB holds the private key, so the artwork cannot be rendered by anyone
 * else; measured entropy is 7.9997 bits/byte with no compression magic and no
 * repeating-key structure.
 *
 * They must be kept away from the parser, not merely ignored, because
 * whats-that-gerber types them from their names alone and gets it badly
 * wrong: FCTS and FCBS come out as `drill` and FCBO as `outline`. A drill
 * layer is punched through the board and an outline CLIPS it, so letting
 * either through can blank the render - and feeding the ciphertext to
 * gerber-parser throws "cannot parse coordinate with format undefined" from
 * inside a stream, where it escapes the promise and hangs the viewer.
 *
 * `.FCBM` (ColorfulBoardOutlineMark) is NOT in this list: despite the
 * matching prefix it is ordinary RS-274X text and renders fine.
 */
const ENCRYPTED_COLOR_EXTS = new Set(['fcts', 'fcbs', 'fcbo']);

export type ColorSilkscreenRole = 'top' | 'bottom' | 'outline';

const extensionOf = (entryPath: string): string =>
    (entryPath.split('/').pop() ?? entryPath).split('.').pop()?.toLowerCase() ?? '';

/** The encrypted colour layers, which are listed but never fetched. */
export const isEncryptedColorLayer = (entryPath: string): boolean =>
    ENCRYPTED_COLOR_EXTS.has(extensionOf(entryPath));

/** Which colour-silkscreen slot an encrypted layer fills, for the label. */
export const colorSilkscreenRole = (entryPath: string): ColorSilkscreenRole | null => {
    switch (extensionOf(entryPath)) {
        case 'fcts': return 'top';
        case 'fcbs': return 'bottom';
        case 'fcbo': return 'outline';
        default: return null;
    }
};

/**
 * Whether a fetched entry is the ASCII the Gerber and Excellon parsers want.
 *
 * The backstop behind `isEncryptedColorLayer`: any binary that reaches the
 * parser can throw from inside its stream, and that throw does not reject the
 * promise we are awaiting - it escapes as an unhandled error and the viewer
 * sits on its spinner for ever. Since `response.text()` decodes as UTF-8,
 * binary arrives as U+FFFD replacement characters, which is what this counts.
 */
export const looksLikeGerberText = (text: string): boolean => {
    const head = text.slice(0, 2048);
    if (head.length === 0) return false;
    let bad = 0;
    for (const ch of head) {
        const code = ch.codePointAt(0)!;
        // Tab, LF, CR and printable ASCII upwards are fine; NUL and the
        // replacement character are not.
        if (code === 0xfffd || code === 0 || (code < 0x20 && code !== 9 && code !== 10 && code !== 13)) {
            bad += 1;
        }
    }
    return bad / head.length < 0.05;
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

/**
 * Step-and-repeat copies one layer may ask for, summed over its `%SR` blocks.
 * A panel of boards is tens to hundreds; the ceiling is far past that.
 */
const MAX_STEP_REPEAT = 20_000;

/**
 * Whether a layer's step-and-repeat blocks fit the budget, checked before the
 * text reaches the parser.
 *
 * gerber-plotter turns `%SRX<x>Y<y>I..J..*%` into an array of x * y offsets
 * and gerber-to-svg writes a `<use>` for each, all synchronously on the main
 * thread - where the 30 s parse timeout cannot interrupt it - so
 * `%SRX99999Y99999…` in a few bytes froze or crashed the tab (PA-227).
 *
 * gerber-parser drops every character outside printable ASCII before it
 * matches a block, so a count split by a line break still counts: the scan
 * does the same. It looks at every `%SR` in the text, including ones the
 * parser would not reach, which can only over-count.
 */
export const stepRepeatFits = (
    text: string,
    budget: ExpansionBudget = new ExpansionBudget(MAX_STEP_REPEAT),
): boolean => {
    const printable = text.replace(/[^\x20-\x7e]/g, '');
    for (const m of printable.matchAll(/%SRX(\d+)Y(\d+)/g)) {
        if (!budget.take(Number(m[1]) * Number(m[2]))) return false;
    }
    return true;
};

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
 * Board outline: closing the loops the clip needs
 * ------------------------------------------------------------------ */

/**
 * How far apart two loose ends of the outline may be and still be one
 * corner, in millimetres.
 *
 * EasyEDA Pro writes the edge as lines and arcs in no particular order or
 * direction, and the ends it writes do not meet: the Piano board has gaps of
 * up to 0.0125 mm, and one edge runs 0.178 mm past the start of the arc that
 * follows it. A real feature of the outline can be shorter than that (the
 * same board's cutout has a 0.151 mm chamfer), which is why only loose ENDS
 * are joined and never the corners in between.
 */
export const OUTLINE_GAP_MM = 0.3;

type Point = readonly [number, number];

type PathSegment =
    | { kind: 'L'; to: Point }
    | { kind: 'A'; rx: number; ry: number; rot: number; large: number; sweep: number; to: Point };

interface OpenPath {
    start: Point;
    segs: PathSegment[];
}

const endOf = (p: OpenPath): Point => (p.segs.length ? p.segs[p.segs.length - 1].to : p.start);

const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * The subpaths of the `d` gerber-to-svg writes: absolute `M`, `L`, `A` and
 * `Z`, with the SVG rule that more numbers after a command repeat it (after
 * `M`, as `L`). Anything else - a relative or curve command - returns null,
 * and the outline is then left as the library drew it.
 */
export const parseOutlinePath = (d: string): OpenPath[] | null => {
    const tokens = d.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
    const paths: OpenPath[] = [];
    let current: OpenPath | null = null;
    let cmd = '';
    let i = 0;
    const num = () => {
        const n = Number(tokens[i++]);
        return Number.isFinite(n) ? n : NaN;
    };
    const point = (): Point => [num(), num()];
    while (i < tokens.length) {
        if (/^[A-Za-z]$/.test(tokens[i])) {
            cmd = tokens[i++];
            if (cmd === 'Z') {
                if (current) {
                    if (distance(endOf(current), current.start) > 0) {
                        current.segs.push({ kind: 'L', to: current.start });
                    }
                    const start: Point = current.start;
                    current = { start, segs: [] };
                    paths.push(current);
                }
                continue;
            }
            if (cmd !== 'M' && cmd !== 'L' && cmd !== 'A') return null;
        }
        if (cmd === 'M') {
            current = { start: point(), segs: [] };
            paths.push(current);
            cmd = 'L';
        } else if (cmd === 'L') {
            if (!current) return null;
            current.segs.push({ kind: 'L', to: point() });
        } else if (cmd === 'A') {
            if (!current) return null;
            const [rx, ry, rot, large, sweep] = [num(), num(), num(), num(), num()];
            current.segs.push({ kind: 'A', rx, ry, rot, large, sweep, to: point() });
        } else {
            return null;
        }
        if (!current) return null;
        const last = current.segs.length ? current.segs[current.segs.length - 1].to : current.start;
        if (last.some(Number.isNaN)) return null;
    }
    return paths.filter((p) => p.segs.length > 0);
};

/** The same path walked from its end. An arc keeps its size and turns the other way. */
const reversePath = (p: OpenPath): OpenPath => {
    const segs: PathSegment[] = [];
    for (let k = p.segs.length - 1; k >= 0; k -= 1) {
        const from = k === 0 ? p.start : p.segs[k - 1].to;
        const seg = p.segs[k];
        segs.push(seg.kind === 'L' ? { kind: 'L', to: from } : { ...seg, sweep: seg.sweep ? 0 : 1, to: from });
    }
    return { start: endOf(p), segs };
};

const fmt = (p: Point) => `${p[0]} ${p[1]}`;

const segmentData = (seg: PathSegment): string =>
    seg.kind === 'L'
        ? `L ${fmt(seg.to)}`
        : `A ${seg.rx} ${seg.ry} ${seg.rot} ${seg.large} ${seg.sweep} ${fmt(seg.to)}`;

/**
 * The outline's subpaths joined end to end into closed loops, as a `d`, or
 * null when there is nothing to fix.
 *
 * The outline is the board's clip, and SVG fills - and clips - each open
 * subpath as if it were closed by a straight line back to its own start.
 * When the edge comes as loose pieces (EasyEDA Pro), every piece closes on
 * itself: a long arc becomes a lens, a pair of lines a triangle, and under the
 * even-odd rule they cancel out most of the board while the cutouts come out
 * solid. gerber-plotter is meant to join them (`plotAsOutline`), but it snaps
 * every corner rather than just the loose ends, and the threshold it is given
 * in millimetres is divided by 25.4 for a millimetre file.
 *
 * Ends are paired closest first across the whole outline, each end at most
 * once, so a short real edge cannot be swallowed by a longer gap elsewhere.
 * Every chain that comes round to its start is a loop; whatever is still open
 * after that (a dimension line, a stray stroke) is left out, because the clip
 * would only close it into something that is not board - unless it reaches
 * outside the loops, when it is the edge itself that would not join. The gap between two
 * pieces is bridged with a straight line; nothing already drawn is moved.
 *
 * Null when every subpath already closes on itself (the outline is fine and
 * stays byte for byte what the library made), when no loop can be formed, and
 * when a piece left open lies outside the loops.
 */
export const closeOutlineLoops = (d: string, tolerance: number): string | null => {
    const paths = parseOutlinePath(d);
    if (!paths || paths.length === 0) return null;
    if (paths.every((p) => distance(p.start, endOf(p)) <= tolerance)) return null;

    // Endpoint 2k is path k's start, 2k+1 its end.
    const ends: Point[] = paths.flatMap((p) => [p.start, endOf(p)]);
    const pairs: [number, number, number][] = [];
    for (let a = 0; a < ends.length; a += 1) {
        for (let b = a + 1; b < ends.length; b += 1) {
            const gap = distance(ends[a], ends[b]);
            if (gap <= tolerance) pairs.push([gap, a, b]);
        }
    }
    pairs.sort((x, y) => x[0] - y[0]);
    const mate = new Int32Array(ends.length).fill(-1);
    for (const [, a, b] of pairs) {
        if (mate[a] === -1 && mate[b] === -1) {
            mate[a] = b;
            mate[b] = a;
        }
    }

    const used = new Uint8Array(paths.length);
    const loops: string[] = [];
    for (let first = 0; first < paths.length; first += 1) {
        if (used[first]) continue;
        // Walk forward from `first`'s start until the chain returns to it or runs out.
        const order: OpenPath[] = [];
        const members: number[] = [];
        let entry = 2 * first;
        let closed = false;
        for (;;) {
            const k = entry >> 1;
            const forward = (entry & 1) === 0;
            order.push(forward ? paths[k] : reversePath(paths[k]));
            members.push(k);
            const next = mate[entry ^ 1];
            if (next === -1) break;
            if (next === 2 * first) { closed = true; break; }
            if (members.includes(next >> 1)) break;
            entry = next;
        }
        if (!closed) continue;
        for (const k of members) used[k] = 1;
        let d2 = `M ${fmt(order[0].start)}`;
        order.forEach((p, n) => {
            if (n > 0 && distance(endOf(order[n - 1]), p.start) > 0) d2 += ` L ${fmt(p.start)}`;
            for (const seg of p.segs) d2 += ` ${segmentData(seg)}`;
        });
        loops.push(`${d2} Z`);
    }
    if (!loops.length) return null;

    // A piece left open that reaches outside every loop is part of the edge
    // that could not be joined, not a stray stroke inside the board. Clipping
    // to the loops alone would then keep a cutout and throw the board away,
    // so the outline is left as the library drew it.
    const kept = paths.filter((_, k) => used[k]).flatMap((p) => [p.start, ...p.segs.map((s) => s.to)]);
    const [x0, x1] = [Math.min(...kept.map((p) => p[0])) - tolerance, Math.max(...kept.map((p) => p[0])) + tolerance];
    const [y0, y1] = [Math.min(...kept.map((p) => p[1])) - tolerance, Math.max(...kept.map((p) => p[1])) + tolerance];
    const outside = paths.some((p, k) => !used[k]
        && [p.start, ...p.segs.map((s) => s.to)].some(([x, y]) => x < x0 || x > x1 || y < y0 || y > y1));
    return outside ? null : loops.join(' ');
};

/**
 * The outline converter's `layer` with its paths replaced by closed loops,
 * or null when it needs nothing (see `closeOutlineLoops`).
 *
 * Only the board's clip should get this. The layer overlay keeps drawing the
 * outline as the file has it, open ends and all.
 */
export const closeOutlineLayer = (converter: ConverterLike): unknown[] | null => {
    if (!converter.units) return null;
    const pathRe = /^<path\b[^>]*?\sd="([^"]*)"/;
    const ds: string[] = [];
    const rest: unknown[] = [];
    for (const node of converter.layer) {
        const m = typeof node === 'string' ? pathRe.exec(node) : null;
        if (m) ds.push(m[1]); else rest.push(node);
    }
    if (ds.length === 0) return null;
    // The path is in 1000x the layer's own unit.
    const tolerance = OUTLINE_GAP_MM * 1000 * unitScale(converter.units, 'mm');
    const closed = closeOutlineLoops(ds.join(' '), tolerance);
    if (!closed) return null;
    return [...rest, `<path d="${closed}" fill="none"/>`];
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
const OVERLAY_ORDER: readonly GerberType[] = [
    'soldermask',
    'solderpaste',
    'copper',
    'drill',
    'silkscreen',
    'outline',
];

/** Back of the board first, so the near side wins where they overlap. */
const SIDE_ORDER: Record<string, number> = { bottom: 0, inner: 1, all: 2, top: 3 };

const compareOverlay = (a: StackLayerLike, b: StackLayerLike): number => {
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
 * EasyEDA Pro's annotation layers, which whats-that-gerber cannot type.
 *
 * They are real RS-274X and worth keeping - a drill drawing is how you read
 * the hole table - but they are fabrication paperwork rather than board, and
 * they are drawn OFF the board: this export's drill drawing is 253 mm wide
 * against a 69 mm board, because the legend sits beside the outline.
 */
const ANNOTATION_BY_EXT: Record<string, string> = {
    gdl: 'document',
    gdd: 'drilldrawing',
    gcl: 'custom',
};

/**
 * i18n key suffix for a layer's role, e.g. `copper.top`.
 * `preview.gerberLayer` holds the translations.
 */
export const layerRoleKey = (type: GerberType, side: GerberSide, filename?: string): string => {
    if (!type) {
        return (filename && ANNOTATION_BY_EXT[extensionOf(filename)]) || 'unknown';
    }
    const sided: GerberType[] = ['copper', 'soldermask', 'silkscreen', 'solderpaste'];
    if (sided.includes(type) && side) return `${type}.${side}`;
    return type;
};

/**
 * Roles the overlay starts with switched off.
 *
 * On by default they are just noise over the board, and the drill drawing's
 * legend hangs so far outside the outline that it reads as a rendering fault
 * rather than as a layer someone asked for.
 */
export const DEFAULT_HIDDEN_ROLES: ReadonlySet<string> = new Set(['document', 'drilldrawing', 'custom']);

/** Whether this set of layers can produce a realistic board render. */
export const canRenderBoard = (layers: readonly StackLayerLike[]): boolean =>
    layers.some((l) => isRenderable(l) && l.type === 'soldermask');

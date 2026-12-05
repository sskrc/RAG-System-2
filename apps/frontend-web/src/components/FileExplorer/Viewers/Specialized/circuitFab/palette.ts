/**
 * Colours of the circuit and fabrication drawings (HP-GL pens, schematic
 * parts, chip layers, tool paths).
 *
 * Drawing data, not chrome: these sit on the fixed `STAGE.ground` of the
 * canvas, so they are picked once for a near-black ground and do not follow
 * the theme.
 */

/** Pens 1..8 of an HP-GL plotter by the usual factory carousel, then a cycle. */
const PEN_COLORS: readonly string[] = [
    '#e5e7eb', '#f87171', '#4ade80', '#60a5fa', '#fbbf24', '#c084fc', '#22d3ee', '#fb923c',
];

/** The colour of pen `n` (pen 0 is "no pen": drawn as pen 1). */
export const penColor = (n: number): string => PEN_COLORS[(Math.max(1, n) - 1) % PEN_COLORS.length];

/** Chip layers (metal1, metal2, ...), by order of the layer's number in its name. */
const CHIP_COLORS: readonly string[] = [
    '#60a5fa', '#f87171', '#4ade80', '#fbbf24', '#c084fc', '#22d3ee',
    '#fb923c', '#f472b6', '#a3e635', '#93c5fd', '#fca5a5', '#34d399',
];

export const chipColor = (index: number): string => CHIP_COLORS[((index % CHIP_COLORS.length) + CHIP_COLORS.length) % CHIP_COLORS.length];

/** What a schematic or a board is made of. */
export const DRAWING = {
    wire: '#4ade80',
    body: '#e5e7eb',
    pin: '#f87171',
    text: '#fbbf24',
    flag: '#22d3ee',
    outline: '#94a3b8',
    cell: '#64748b',
    via: '#e5e7eb',
    part: '#60a5fa',
} as const;

/** Tool-path moves: the rapid (non-cutting) travel, and the cuts by depth, deepest last. */
export const TOOLPATH = {
    rapid: '#64748b',
    cuts: ['#4ade80', '#a3e635', '#fbbf24', '#fb923c', '#f87171', '#c084fc'],
} as const;

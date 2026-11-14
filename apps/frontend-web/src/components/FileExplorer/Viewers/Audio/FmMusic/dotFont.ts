/* The dot font of the FM display: 5 x 7 dots, drawn here, for the numbers and the few capital letters
   a channel row and its column titles need.

   Why it is drawn here and not taken from Shinonome (the font FMDSP itself carries): the screen needs
   about forty glyphs, and a table of them is smaller than the notice that taking someone else's font
   asks for. Shinonome's own text was read (fm-music-viewer-f2c-2026-11-14.md: "all the fonts, documents
   and scripts of the archive are Public Domain", with the author's statement that stands in for the
   waiver in Japan), so it stays a free swap once the bundle has a place for a font's notice.

   The glyphs are rows of five characters, `#` a dot. They are drawn as runs of rectangles, so a canvas
   needs nothing of the browser's (no text layout, no fonts, the same on every platform). */

const ROWS = 7;
const COLS = 5;

export const GLYPH_ADVANCE = COLS + 1;
export const GLYPH_HEIGHT = ROWS;

const rows = (...lines: string[]): readonly string[] => lines;

export const GLYPHS: Readonly<Record<string, readonly string[]>> = {
    ' ': rows('.....', '.....', '.....', '.....', '.....', '.....', '.....'),
    '0': rows('.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'),
    '1': rows('..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'),
    '2': rows('.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'),
    '3': rows('#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'),
    '4': rows('...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'),
    '5': rows('#####', '#....', '####.', '....#', '....#', '#...#', '.###.'),
    '6': rows('..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'),
    '7': rows('#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'),
    '8': rows('.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'),
    '9': rows('.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'),
    A: rows('.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'),
    B: rows('####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'),
    C: rows('.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'),
    D: rows('###..', '#..#.', '#...#', '#...#', '#...#', '#..#.', '###..'),
    E: rows('#####', '#....', '#....', '####.', '#....', '#....', '#####'),
    F: rows('#####', '#....', '#....', '####.', '#....', '#....', '#....'),
    G: rows('.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'),
    H: rows('#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'),
    I: rows('.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'),
    J: rows('..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'),
    K: rows('#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'),
    L: rows('#....', '#....', '#....', '#....', '#....', '#....', '#####'),
    M: rows('#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'),
    N: rows('#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'),
    O: rows('.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'),
    P: rows('####.', '#...#', '#...#', '####.', '#....', '#....', '#....'),
    Q: rows('.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'),
    R: rows('####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'),
    S: rows('.####', '#....', '#....', '.###.', '....#', '....#', '####.'),
    T: rows('#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'),
    U: rows('#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'),
    V: rows('#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'),
    W: rows('#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'),
    X: rows('#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'),
    Y: rows('#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'),
    Z: rows('#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'),
    // a lowercase `o` is how FMDSP writes the octave of a note ("o4C+")
    o: rows('.....', '.....', '.###.', '#...#', '#...#', '#...#', '.###.'),
    '#': rows('.#.#.', '.#.#.', '#####', '.#.#.', '#####', '.#.#.', '.#.#.'),
    '+': rows('.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'),
    '-': rows('.....', '.....', '.....', '#####', '.....', '.....', '.....'),
    '.': rows('.....', '.....', '.....', '.....', '.....', '.##..', '.##..'),
    ':': rows('.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'),
    '/': rows('....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'),
    '*': rows('.....', '#.#.#', '.###.', '#####', '.###.', '#.#.#', '.....'),
    '<': rows('...#.', '..#..', '.#...', '#....', '.#...', '..#..', '...#.'),
    '>': rows('.#...', '..#..', '...#.', '....#', '...#.', '..#..', '.#...'),
};

/** What is drawn for a character the table has not: a blank, so a stray character never throws or shows a hole. */
const BLANK = GLYPHS[' '];

export function glyphOf(char: string): readonly string[] {
    return GLYPHS[char] ?? GLYPHS[char.toUpperCase()] ?? BLANK;
}

/** The width of `text`, in dots (a gap of one dot between glyphs, none after the last). */
export function textWidth(text: string): number {
    return text.length === 0 ? 0 : text.length * GLYPH_ADVANCE - 1;
}

export interface DotRun {
    /** In dots, from the glyph's top left. */
    x: number;
    y: number;
    w: number;
}

const runCache = new Map<string, readonly DotRun[]>();

/** The glyph as horizontal runs of lit dots (one rectangle per run: fewer calls than one per dot). */
export function glyphRuns(char: string): readonly DotRun[] {
    const cached = runCache.get(char);
    if (cached) return cached;
    const runs: DotRun[] = [];
    glyphOf(char).forEach((line, y) => {
        let x = 0;
        while (x < COLS) {
            if (line[x] !== '#') {
                x++;
                continue;
            }
            let end = x;
            while (end < COLS && line[end] === '#') end++;
            runs.push({ x, y, w: end - x });
            x = end;
        }
    });
    runCache.set(char, runs);
    return runs;
}

/** The only part of a canvas context the dots need. */
export interface DotSurface {
    fillStyle: string | CanvasGradient | CanvasPattern;
    fillRect(x: number, y: number, w: number, h: number): void;
}

/** Draws `text` with its top left at (x, y); a dot is `dot` pixels square. Returns the x after the last glyph. */
export function drawDotText(ctx: DotSurface, text: string, x: number, y: number, dot: number, color: string): number {
    ctx.fillStyle = color;
    let cursor = x;
    for (const char of text) {
        for (const run of glyphRuns(char)) ctx.fillRect(cursor + run.x * dot, y + run.y * dot, run.w * dot, dot);
        cursor += GLYPH_ADVANCE * dot;
    }
    return cursor;
}

import { DIAGRAM_FILL, DITAA_TAGS, INK } from './palette';
import { arrowHead, type Scene, type SceneItem } from './scene';

// Ditaa: ASCII art boxes and arrows. Boxes are rectangles whose corners are
// `+` (or `/` `\` for round ones) joined by `-` `=` and `|` `:`; the other runs
// of `-` `=` `|` `:` are lines, `<` `>` `^` `v` at their ends are arrowheads,
// `=` and `:` draw them dashed. `cRED`-style tags colour the box around them,
// and the rest of the characters are text.

const CW = 9;
const CH = 16;
const MAX_COLS = 400;
const MAX_ROWS = 400;
const MAX_BOXES = 2000;

const H_LINE = '-=';
const V_LINE = '|:';

interface Box {
    r0: number;
    c0: number;
    r1: number;
    c1: number;
    round: boolean;
}

export function parseDitaa(src: string): Scene {
    const rows = src.replace(/\t/g, '    ').split(/\r\n|\r|\n/).slice(0, MAX_ROWS).map(l => [...l.slice(0, MAX_COLS)]);
    while (rows.length > 0 && rows[rows.length - 1].join('').trim() === '') rows.pop();
    if (rows.length === 0) throw new Error('empty');
    const at = (r: number, c: number): string => rows[r]?.[c] ?? ' ';
    const used = new Set<number>();
    const key = (r: number, c: number) => r * (MAX_COLS + 2) + c;

    const hOk = (ch: string) => H_LINE.includes(ch) || ch === '+';
    const vOk = (ch: string) => V_LINE.includes(ch) || ch === '+';
    const isCorner = (ch: string, kinds: string) => kinds.includes(ch);

    const boxes: Box[] = [];
    for (let r = 0; r < rows.length && boxes.length < MAX_BOXES; r++) {
        for (let c = 0; c < rows[r].length; c++) {
            if (!isCorner(at(r, c), '+/')) continue;
            // The top edge runs right; every `+` or `\` on it is a candidate corner.
            for (let c1 = c + 1; c1 < MAX_COLS; c1++) {
                const top = at(r, c1);
                if (!(hOk(top) || top === '\\')) break;
                if (!isCorner(top, '+\\')) continue;
                for (let r1 = r + 1; r1 < rows.length; r1++) {
                    const side = at(r1, c1);
                    if (!(vOk(side) || side === '/')) break;
                    if (!isCorner(side, '+/')) continue;
                    if (!isCorner(at(r1, c), '+\\')) continue;
                    let ok = true;
                    for (let x = c + 1; x < c1 && ok; x++) ok = hOk(at(r1, x));
                    for (let y = r + 1; y < r1 && ok; y++) ok = vOk(at(y, c));
                    if (ok) boxes.push({ r0: r, c0: c, r1, c1, round: at(r, c) === '/' || top === '\\' });
                    if (boxes.length >= MAX_BOXES) break;
                }
            }
        }
    }
    // A box is a closed loop; the edges of the boxes found are not line or text characters.
    for (const b of boxes) {
        for (let c = b.c0; c <= b.c1; c++) { used.add(key(b.r0, c)); used.add(key(b.r1, c)); }
        for (let r = b.r0; r <= b.r1; r++) { used.add(key(r, b.c0)); used.add(key(r, b.c1)); }
    }

    const items: SceneItem[] = [];
    const ordered = [...boxes].sort((a, b) => (b.r1 - b.r0) * (b.c1 - b.c0) - (a.r1 - a.r0) * (a.c1 - a.c0));
    const textUsed = new Set<number>();
    for (const b of ordered) {
        let fill = DIAGRAM_FILL;
        for (let r = b.r0 + 1; r < b.r1; r++) {
            const inside = rows[r].slice(b.c0 + 1, b.c1).join('');
            const tag = /c([A-F0-9]{3})(?![A-Za-z0-9])|c(RED|GRE|BLU|PNK|YEL|BLK)/.exec(inside);
            if (!tag) continue;
            fill = tag[2] ? DITAA_TAGS[tag[2]] : `#${tag[1][0]}${tag[1][0]}${tag[1][1]}${tag[1][1]}${tag[1][2]}${tag[1][2]}`;
            const from = b.c0 + 1 + (tag.index ?? 0);
            for (let c = from; c < from + tag[0].length; c++) rows[r][c] = ' ';
            break;
        }
        const x = (b.c0 + 0.5) * CW;
        const y = (b.r0 + 0.5) * CH;
        items.push({ k: 'rect', x, y, w: (b.c1 - b.c0) * CW, h: (b.r1 - b.r0) * CH, r: b.round ? 8 : undefined, fill, stroke: INK, sw: 1.5, dash: hasDash(rows, b) ? '5 3' : undefined });
    }

    // Lines: runs of `-` `=` (or `|` `:`) not on a box edge.
    const dashedRun = (cells: string[]) => cells.some(ch => ch === '=' || ch === ':');
    for (let r = 0; r < rows.length; r++) {
        let c = 0;
        while (c < rows[r].length) {
            if (!(H_LINE.includes(at(r, c)) && !used.has(key(r, c)))) { c++; continue; }
            let end = c;
            while (end + 1 < rows[r].length && (H_LINE.includes(at(r, end + 1)) || at(r, end + 1) === '+') && !used.has(key(r, end + 1))) end++;
            const run = rows[r].slice(c, end + 1);
            const lead = at(r, c - 1) === '<' ? c - 1 : c - (at(r, c - 1) === '+' ? 1 : 0);
            const trail = at(r, end + 1) === '>' ? end + 1 : end + (at(r, end + 1) === '+' ? 1 : 0);
            if (run.length >= 2 || lead !== c || trail !== end) {
                const p0: [number, number] = [(lead + 0.5) * CW, (r + 0.5) * CH];
                const p1: [number, number] = [(trail + 0.5) * CW, (r + 0.5) * CH];
                items.push({ k: 'poly', pts: [p0, p1], stroke: INK, sw: 1.5, dash: dashedRun(run) ? '5 3' : undefined });
                if (at(r, c - 1) === '<') { items.push(arrowHead(p1, p0, 8)); textUsed.add(key(r, c - 1)); }
                if (at(r, end + 1) === '>') { items.push(arrowHead(p0, p1, 8)); textUsed.add(key(r, end + 1)); }
                for (let x = c; x <= end; x++) textUsed.add(key(r, x));
            }
            c = end + 1;
        }
    }
    for (let c = 0; c < MAX_COLS; c++) {
        let r = 0;
        while (r < rows.length) {
            if (!(V_LINE.includes(at(r, c)) && !used.has(key(r, c)))) { r++; continue; }
            let end = r;
            while (end + 1 < rows.length && (V_LINE.includes(at(end + 1, c)) || at(end + 1, c) === '+') && !used.has(key(end + 1, c))) end++;
            const run: string[] = [];
            for (let y = r; y <= end; y++) run.push(at(y, c));
            const lead = at(r - 1, c) === '^' ? r - 1 : r - (at(r - 1, c) === '+' ? 1 : 0);
            const trail = at(end + 1, c) === 'v' ? end + 1 : end + (at(end + 1, c) === '+' ? 1 : 0);
            if (run.length >= 2 || lead !== r || trail !== end) {
                const p0: [number, number] = [(c + 0.5) * CW, (lead + 0.5) * CH];
                const p1: [number, number] = [(c + 0.5) * CW, (trail + 0.5) * CH];
                items.push({ k: 'poly', pts: [p0, p1], stroke: INK, sw: 1.5, dash: dashedRun(run) ? '5 3' : undefined });
                if (at(r - 1, c) === '^') { items.push(arrowHead(p1, p0, 8)); textUsed.add(key(r - 1, c)); }
                if (at(end + 1, c) === 'v') { items.push(arrowHead(p0, p1, 8)); textUsed.add(key(end + 1, c)); }
                for (let y = r; y <= end; y++) textUsed.add(key(y, c));
            }
            r = end + 1;
        }
    }

    // Text: what no box or line took, split where two spaces separate words.
    for (let r = 0; r < rows.length; r++) {
        let run = '';
        let start = 0;
        const flush = () => {
            const text = run.replace(/\{(?:d|s|io|c|mo|tr)\}/g, '').trim();
            if (text !== '') items.push({ k: 'text', x: (start + (run.length - run.trimStart().length)) * CW, y: (r + 0.5) * CH + 4, text, size: 13, mono: true });
            run = '';
        };
        for (let c = 0; c <= rows[r].length; c++) {
            const ch = at(r, c);
            const taken = used.has(key(r, c)) || textUsed.has(key(r, c));
            if (c < rows[r].length && !taken && (ch !== ' ' || (run !== '' && at(r, c + 1) !== ' ' && !used.has(key(r, c + 1))))) {
                if (run === '') start = c;
                run += ch;
            } else flush();
        }
    }
    return { items, skipped: 0 };
}

const hasDash = (rows: string[][], b: Box): boolean => {
    for (let c = b.c0 + 1; c < b.c1; c++) if (rows[b.r0][c] === '=' || rows[b.r1][c] === '=') return true;
    return false;
};

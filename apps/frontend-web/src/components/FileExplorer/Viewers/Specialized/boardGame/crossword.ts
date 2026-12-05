// Crosswords: Across Lite .puz (binary), .ipuz (JSON) and .jpz
// (Crossword Compiler XML, plain or zipped).

import { unzipSync } from 'fflate';
import type { InfoRows } from './types';

export interface CwCell {
    /** True for a black square. */
    block: boolean;
    /** The solution letter(s), '' when the file does not give them. */
    answer: string;
    /** Clue number printed in the corner, 0 for none. */
    number: number;
    circled?: boolean;
}

export interface CwClue {
    number: number;
    text: string;
    /** Cells of the entry as indices into `cells`, when the file says so (jpz) or when it is derived from the grid. */
    cells: number[];
}

export interface Crossword {
    width: number;
    height: number;
    cells: CwCell[];
    across: CwClue[];
    down: CwClue[];
    info: InfoRows;
    notes?: string;
    /** The solution letters are present for at least one cell. */
    hasAnswers: boolean;
}

const MAX_CELLS = 100 * 100;

/** Numbers every cell that starts an entry and lists its cells, the way a printed crossword does. */
function numberGrid(width: number, height: number, cells: CwCell[]): { across: Map<number, number[]>; down: Map<number, number[]> } {
    const isOpen = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && !cells[y * width + x].block;
    const across = new Map<number, number[]>();
    const down = new Map<number, number[]>();
    let n = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (!isOpen(x, y)) continue;
            const startsAcross = !isOpen(x - 1, y) && isOpen(x + 1, y);
            const startsDown = !isOpen(x, y - 1) && isOpen(x, y + 1);
            if (!startsAcross && !startsDown) continue;
            n++;
            cells[y * width + x].number = n;
            if (startsAcross) {
                const run: number[] = [];
                for (let xx = x; isOpen(xx, y); xx++) run.push(y * width + xx);
                across.set(n, run);
            }
            if (startsDown) {
                const run: number[] = [];
                for (let yy = y; isOpen(x, yy); yy++) run.push(yy * width + x);
                down.set(n, run);
            }
        }
    }
    return { across, down };
}

const latin1 = (b: Uint8Array) => new TextDecoder('windows-1252').decode(b);

export function parsePuz(bytes: Uint8Array): Crossword | null {
    // The magic "ACROSS&DOWN\0" sits at offset 2 (a header checksum precedes it).
    let off = -1;
    const magic = 'ACROSS&DOWN';
    for (let i = 0; i < Math.min(bytes.length - magic.length, 64); i++) {
        let ok = true;
        for (let k = 0; k < magic.length; k++) if (bytes[i + k] !== magic.charCodeAt(k)) { ok = false; break; }
        if (ok) { off = i - 2; break; }
    }
    if (off < 0 || bytes.length < off + 0x34) return null;
    const width = bytes[off + 0x2c];
    const height = bytes[off + 0x2d];
    const count = bytes[off + 0x2e] | (bytes[off + 0x2f] << 8);
    const size = width * height;
    if (!width || !height || size > MAX_CELLS || bytes.length < off + 0x34 + size * 2) return null;
    const sol = bytes.subarray(off + 0x34, off + 0x34 + size);
    // The strings follow the solution and the player's state.
    let p = off + 0x34 + size * 2;
    const next = () => {
        let e = p;
        while (e < bytes.length && bytes[e] !== 0) e++;
        const s = latin1(bytes.subarray(p, e));
        p = e + 1;
        return s;
    };
    const title = next();
    const author = next();
    const copyright = next();
    const clues: string[] = [];
    for (let i = 0; i < count && p <= bytes.length; i++) clues.push(next());
    const notes = p < bytes.length ? next() : '';
    const cells: CwCell[] = [];
    for (let i = 0; i < size; i++) {
        const ch = String.fromCharCode(sol[i]);
        cells.push(ch === '.' ? { block: true, answer: '', number: 0 } : { block: false, answer: ch === '-' ? '' : ch, number: 0 });
    }
    const { across, down } = numberGrid(width, height, cells);
    // Clues are stored in number order, across before down at the same number.
    const order: Array<{ n: number; dir: 'a' | 'd'; run: number[] }> = [];
    for (const [n, run] of across) order.push({ n, dir: 'a', run });
    for (const [n, run] of down) order.push({ n, dir: 'd', run });
    order.sort((a, b) => a.n - b.n || (a.dir === 'a' ? -1 : 1));
    const ac: CwClue[] = [], dn: CwClue[] = [];
    order.forEach((o, i) => (o.dir === 'a' ? ac : dn).push({ number: o.n, text: clues[i] ?? '', cells: o.run }));
    const info: InfoRows = [];
    if (title) info.push(['title', title]);
    if (author) info.push(['author', author]);
    if (copyright) info.push(['copyright', copyright]);
    return { width, height, cells, across: ac, down: dn, info, notes: notes || undefined, hasAnswers: cells.some((c) => c.answer) };
}

// ───────────────────────── ipuz ─────────────────────────

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

export function parseIpuz(text: string): Crossword | null {
    let j: Record<string, unknown>;
    try { j = JSON.parse(text.replace(/^\uFEFF/, '').replace(/^ipuz\(/, '').replace(/\);?\s*$/, '')); } catch { return null; }
    if (!j || typeof j !== 'object') return null;
    const dim = j.dimensions as { width?: number; height?: number } | undefined;
    const puzzle = j.puzzle as unknown[][] | undefined;
    if (!dim?.width || !dim.height || !Array.isArray(puzzle)) return null;
    const width = dim.width, height = dim.height;
    if (width * height > MAX_CELLS) return null;
    const blockMark = j.block === undefined ? '#' : String(j.block);
    const emptyMark = j.empty === undefined ? 0 : j.empty;
    const solution = j.solution as unknown[][] | undefined;
    const cells: CwCell[] = [];
    const given: number[] = [];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const raw = puzzle[y]?.[x];
            const inner = raw !== null && typeof raw === 'object' ? (raw as { cell?: unknown }).cell : raw;
            const isBlock = raw === null || inner === null || String(inner) === blockMark;
            let answer = '';
            const sv = solution?.[y]?.[x];
            if (!isBlock) {
                if (typeof sv === 'string' && sv !== blockMark) answer = sv;
                else if (sv && typeof sv === 'object' && typeof (sv as { value?: unknown }).value === 'string') answer = (sv as { value: string }).value;
            }
            const num = !isBlock && inner !== emptyMark && inner !== '' && Number(inner) > 0 ? Number(inner) : 0;
            const style = raw && typeof raw === 'object' ? (raw as { style?: { shapebg?: string } }).style : undefined;
            cells.push({ block: isBlock, answer, number: num, circled: style?.shapebg === 'circle' });
            if (num) given.push(num);
        }
    }
    // Entries run through the grid; their cells are derived from the numbering.
    const probe = cells.map((c) => ({ ...c }));
    const derived = numberGrid(width, height, probe);
    const numberToCell = new Map<number, number>();
    cells.forEach((c, i) => { if (c.number) numberToCell.set(c.number, i); });
    const useGiven = given.length > 0;
    if (!useGiven) cells.forEach((c, i) => { c.number = probe[i].number; });
    const runFor = (n: number, dir: 'a' | 'd'): number[] => {
        const start = useGiven ? numberToCell.get(n) : probe.findIndex((c) => c.number === n);
        if (start === undefined || start < 0) return [];
        const sx = start % width, sy = Math.floor(start / width);
        const run: number[] = [];
        if (dir === 'a') for (let x = sx; x < width && !cells[sy * width + x].block; x++) run.push(sy * width + x);
        else for (let y = sy; y < height && !cells[y * width + sx].block; y++) run.push(y * width + sx);
        return run;
    };
    void derived;
    const clues = (j.clues ?? {}) as Record<string, unknown[]>;
    const readList = (names: string[], dir: 'a' | 'd'): CwClue[] => {
        const key = Object.keys(clues).find((k) => names.includes(k.toLowerCase()));
        const list = key ? clues[key] : [];
        const out: CwClue[] = [];
        for (const c of list ?? []) {
            let n = 0, txt = '';
            if (Array.isArray(c)) { n = Number(c[0]); txt = String(c[1] ?? ''); }
            else if (c && typeof c === 'object') {
                const o = c as { number?: unknown; clue?: unknown };
                n = Number(o.number); txt = String(o.clue ?? '');
            } else txt = String(c);
            out.push({ number: n, text: stripHtml(txt), cells: runFor(n, dir) });
        }
        return out;
    };
    const info: InfoRows = [];
    for (const [k, label] of [['title', 'title'], ['author', 'author'], ['publisher', 'publisher'], ['copyright', 'copyright'], ['date', 'date'], ['intro', 'intro']] as const) {
        const v = j[k];
        if (typeof v === 'string' && v) info.push([label, stripHtml(v)]);
    }
    return {
        width, height, cells,
        across: readList(['across'], 'a'), down: readList(['down'], 'd'), info,
        notes: typeof j.notes === 'string' ? stripHtml(j.notes) : undefined,
        hasAnswers: cells.some((c) => c.answer),
    };
}

// ───────────────────────── jpz ─────────────────────────

const xmlText = (s: string) => stripHtml(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim();

function attrs(s: string): Record<string, string> {
    const out: Record<string, string> = {};
    const re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) out[m[1]] = m[2];
    return out;
}

export function parseJpz(bytes: Uint8Array): Crossword | null {
    let data = bytes;
    if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
        try {
            const files = unzipSync(bytes, { filter: (f) => f.originalSize < 8 * 1024 * 1024 });
            const first = Object.keys(files)[0];
            if (!first) return null;
            data = files[first];
        } catch { return null; }
    }
    const xml = new TextDecoder('utf-8').decode(data);
    const gridM = /<grid\b([^>]*)>([\s\S]*?)<\/grid>/.exec(xml);
    if (!gridM) return null;
    const ga = attrs(gridM[1]);
    const width = Number(ga.width), height = Number(ga.height);
    if (!width || !height || width * height > MAX_CELLS) return null;
    const cells: CwCell[] = Array.from({ length: width * height }, () => ({ block: true, answer: '', number: 0 }));
    const cellRe = /<cell\b([^>]*?)\/?>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(gridM[2])) !== null) {
        const a = attrs(cm[1]);
        const x = Number(a.x) - 1, y = Number(a.y) - 1;
        if (!(x >= 0 && y >= 0 && x < width && y < height)) continue;
        const block = a.type === 'block' || a.type === 'void' || a.type === 'clue';
        cells[y * width + x] = {
            block, answer: block ? '' : a.solution ?? '', number: a.number ? Number(a.number) : 0,
            circled: a['background-shape'] === 'circle',
        };
    }
    // Words list their cells; clues point at words.
    const words = new Map<string, number[]>();
    const wordRe = /<word\b([^>]*)>([\s\S]*?)<\/word>/g;
    let wm: RegExpExecArray | null;
    const rangeOf = (s: string | undefined): number[] => {
        if (!s) return [];
        const [a, b] = s.split('-').map(Number);
        const lo = a, hi = Number.isFinite(b) ? b : a;
        const out: number[] = [];
        for (let v = lo; v <= hi; v++) out.push(v);
        return out;
    };
    while ((wm = wordRe.exec(xml)) !== null) {
        const wa = attrs(wm[1]);
        const idx: number[] = [];
        const cr = /<cells\b([^>]*?)\/?>/g;
        let c2: RegExpExecArray | null;
        while ((c2 = cr.exec(wm[2])) !== null) {
            const ca = attrs(c2[1]);
            for (const y of rangeOf(ca.y)) for (const x of rangeOf(ca.x)) idx.push((y - 1) * width + (x - 1));
        }
        const c3 = /<cell\b([^>]*?)\/?>/g;
        let c4: RegExpExecArray | null;
        while ((c4 = c3.exec(wm[2])) !== null) {
            const ca = attrs(c4[1]);
            idx.push((Number(ca.y) - 1) * width + (Number(ca.x) - 1));
        }
        if (wa.id) words.set(wa.id, idx.filter((i) => i >= 0 && i < cells.length));
    }
    const readClues = (block: string): CwClue[] => {
        const out: CwClue[] = [];
        const re = /<clue\b([^>]*)>([\s\S]*?)<\/clue>/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(block)) !== null) {
            const a = attrs(m[1]);
            out.push({ number: Number(a.number) || 0, text: xmlText(m[2]), cells: words.get(a.word) ?? [] });
        }
        return out;
    };
    const sets = [...xml.matchAll(/<clues\b[^>]*>([\s\S]*?)<\/clues>/g)];
    const titleOf = (b: string) => xmlText(/<title\b[^>]*>([\s\S]*?)<\/title>/.exec(b)?.[1] ?? '');
    let across: CwClue[] = [], down: CwClue[] = [];
    sets.forEach((s, i) => {
        const t = titleOf(s[1]).toLowerCase();
        const list = readClues(s[1]);
        if (/down|縦|tate/.test(t) || (i === 1 && !/across|横|yoko/.test(t))) down = list; else across = list;
    });
    const meta = (tag: string) => xmlText(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1] ?? '');
    const info: InfoRows = [];
    for (const k of ['title', 'creator', 'copyright', 'description']) {
        const v = meta(k);
        if (v) info.push([k === 'creator' ? 'author' : k, v]);
    }
    return { width, height, cells, across, down, info, hasAnswers: cells.some((c) => c.answer) };
}

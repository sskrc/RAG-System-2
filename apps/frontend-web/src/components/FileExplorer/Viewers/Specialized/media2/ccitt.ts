// CCITT fax coding (ITU-T T.4 Group 3, one- and two-dimensional, and T.6 Group 4)
// of a raw stream: `.g3` `.g4` `.fax`. A raw stream does not say its width, so the
// decoder takes one and the caller picks it (see `detectFax`).

export type FaxMode = 'g3-1d' | 'g3-2d' | 'g4';

export interface FaxOptions {
    width: number;
    mode: FaxMode;
    /** Fill order: least significant bit first (TIFF FillOrder 2). */
    lsbFirst?: boolean;
}

export interface FaxImage {
    width: number;
    height: number;
    /** 1 = black. */
    pixels: Uint8Array;
    /** Lines that did not decode cleanly. */
    errors: number;
}

const MAX_PIXELS = 64_000_000;
const MAX_WIDTH = 20000;

// T.4 run-length codes as bit strings.
const WHITE_TERM = ['00110101', '000111', '0111', '1000', '1011', '1100', '1110', '1111', '10011', '10100', '00111', '01000', '001000', '000011', '110100', '110101', '101010', '101011', '0100111', '0001100', '0001000', '0010111', '0000011', '0000100', '0101000', '0101011', '0010011', '0100100', '0011000', '00000010', '00000011', '00011010', '00011011', '00010010', '00010011', '00010100', '00010101', '00010110', '00010111', '00101000', '00101001', '00101010', '00101011', '00101100', '00101101', '00000100', '00000101', '00001010', '00001011', '01010010', '01010011', '01010100', '01010101', '00100100', '00100101', '01011000', '01011001', '01011010', '01011011', '01001010', '01001011', '00110010', '00110011', '00110100'];
const WHITE_MAKEUP = ['11011', '10010', '010111', '0110111', '00110110', '00110111', '01100100', '01100101', '01101000', '01100111', '011001100', '011001101', '011010010', '011010011', '011010100', '011010101', '011010110', '011010111', '011011000', '011011001', '011011010', '011011011', '010011000', '010011001', '010011010', '011000', '010011011'];
const BLACK_TERM = ['0000110111', '010', '11', '10', '011', '0011', '0010', '00011', '000101', '000100', '0000100', '0000101', '0000111', '00000100', '00000111', '000011000', '0000010111', '0000011000', '0000001000', '00001100111', '00001101000', '00001101100', '00000110111', '00000101000', '00000010111', '00000011000', '000011001010', '000011001011', '000011001100', '000011001101', '000001101000', '000001101001', '000001101010', '000001101011', '000011010010', '000011010011', '000011010100', '000011010101', '000011010110', '000011010111', '000001101100', '000001101101', '000011011010', '000011011011', '000001010100', '000001010101', '000001010110', '000001010111', '000001100100', '000001100101', '000001010010', '000001010011', '000000100100', '000000110111', '000000111000', '000000100111', '000000101000', '000001011000', '000001011001', '000000101011', '000000101100', '000001011010', '000001100110', '000001100111'];
const BLACK_MAKEUP = ['0000001111', '000011001000', '000011001001', '000001011011', '000000110011', '000000110100', '000000110101', '0000001101100', '0000001101101', '0000001001010', '0000001001011', '0000001001100', '0000001001101', '0000001110010', '0000001110011', '0000001110100', '0000001110101', '0000001110110', '0000001110111', '0000001010010', '0000001010011', '0000001010100', '0000001010101', '0000001011010', '0000001011011', '0000001100100', '0000001100101'];
const EXT_MAKEUP = ['00000001000', '00000001100', '00000001101', '000000010010', '000000010011', '000000010100', '000000010101', '000000010110', '000000010111', '000000011100', '000000011101', '000000011110', '000000011111'];

const key = (bits: string) => bits.length * 65536 + Number.parseInt(bits, 2);

function buildRuns(term: string[], makeup: string[]): Map<number, number> {
    const m = new Map<number, number>();
    term.forEach((c, i) => m.set(key(c), i));
    makeup.forEach((c, i) => m.set(key(c), 64 * (i + 1)));
    EXT_MAKEUP.forEach((c, i) => m.set(key(c), 1792 + 64 * i));
    return m;
}

const WHITE = buildRuns(WHITE_TERM, WHITE_MAKEUP);
const BLACK = buildRuns(BLACK_TERM, BLACK_MAKEUP);

// Two-dimensional codes: pass, horizontal, vertical offsets.
const MODE = new Map<number, string>([
    [key('0001'), 'P'], [key('001'), 'H'], [key('1'), 'V0'], [key('011'), 'VR1'], [key('000011'), 'VR2'], [key('0000011'), 'VR3'],
    [key('010'), 'VL1'], [key('000010'), 'VL2'], [key('0000010'), 'VL3'],
]);
const VERTICAL: Record<string, number> = { V0: 0, VR1: 1, VR2: 2, VR3: 3, VL1: -1, VL2: -2, VL3: -3 };

class Bits {
    pos = 0;
    constructor(private data: Uint8Array, private lsb: boolean) {}
    get end() { return this.pos >= this.data.length * 8; }
    bit(): number {
        const byte = this.data[this.pos >> 3];
        const i = this.pos & 7;
        this.pos++;
        return this.lsb ? (byte >> i) & 1 : (byte >> (7 - i)) & 1;
    }
    peek(n: number): number {
        const save = this.pos;
        let v = 0;
        for (let i = 0; i < n; i++) v = (v << 1) | (save + i < this.data.length * 8 ? this.bit() : 0);
        this.pos = save;
        return v;
    }
}

/** A run length of one colour: -1 when the bits are not a code. */
function readRun(r: Bits, table: Map<number, number>): number {
    let total = 0;
    for (;;) {
        let code = 0;
        let found = -1;
        for (let len = 1; len <= 13 && !r.end; len++) {
            code = (code << 1) | r.bit();
            const v = table.get(len * 65536 + code);
            if (v !== undefined) { found = v; break; }
        }
        if (found < 0) return -1;
        total += found;
        if (found < 64) return total;
        if (total > 100_000) return -1;
    }
}

/** Skips fill zeros and an EOL (000000000001) if one is next; returns whether one was read. */
function readEol(r: Bits): boolean {
    let zeros = 0;
    const start = r.pos;
    while (!r.end) {
        const b = r.bit();
        if (b === 0) zeros++;
        else {
            if (zeros >= 11) return true;
            break;
        }
    }
    r.pos = start;
    return false;
}

function decodeRow1d(r: Bits, width: number, out: number[]): boolean {
    let x = 0;
    let black = false;
    while (x < width) {
        const run = readRun(r, black ? BLACK : WHITE);
        if (run < 0) return false;
        x += run;
        out.push(Math.min(x, width));
        black = !black;
    }
    return x === width;
}

function decodeRow2d(r: Bits, width: number, ref: number[], out: number[]): boolean {
    let a0 = -1;
    let black = false;
    while (a0 < width) {
        // b1: the first change on the reference line right of a0 that turns to the opposite colour of a0's.
        let i = black ? 1 : 0;
        while (i < ref.length && ref[i] <= a0 && !(a0 < 0 && ref[i] === 0 && ref[i] > a0)) i += 2;
        if (a0 < 0) {
            i = black ? 1 : 0;
            while (i < ref.length && ref[i] < 0) i += 2;
        }
        const b1 = i < ref.length ? ref[i] : width;
        const b2 = i + 1 < ref.length ? ref[i + 1] : width;
        let code = 0;
        let mode: string | undefined;
        for (let len = 1; len <= 7 && !r.end; len++) {
            code = (code << 1) | r.bit();
            mode = MODE.get(len * 65536 + code);
            if (mode) break;
        }
        if (!mode) return false;
        if (mode === 'P') {
            a0 = b2;
        } else if (mode === 'H') {
            const r1 = readRun(r, black ? BLACK : WHITE);
            const r2 = readRun(r, black ? WHITE : BLACK);
            if (r1 < 0 || r2 < 0) return false;
            const start = a0 < 0 ? 0 : a0;
            const a1 = Math.min(start + r1, width);
            const a2 = Math.min(a1 + r2, width);
            out.push(a1, a2);
            a0 = a2;
        } else {
            const a1 = Math.max(0, Math.min(b1 + VERTICAL[mode], width));
            if (a1 < a0 || (a1 === a0 && a0 >= 0 && out.length > 0 && out[out.length - 1] === a1 && false)) return false;
            out.push(a1);
            a0 = a1;
            black = !black;
        }
        if (a0 >= width) break;
    }
    return true;
}

export function decodeFax(data: Uint8Array, opt: FaxOptions): FaxImage {
    const { width, mode } = opt;
    if (!(width >= 1 && width <= MAX_WIDTH)) throw new Error('fax: bad width');
    const r = new Bits(data, opt.lsbFirst === true);
    const maxRows = Math.floor(MAX_PIXELS / width);
    const rows: number[][] = [];
    let ref: number[] = [];
    let errors = 0;
    let guard = 0;
    while (!r.end && rows.length < maxRows && guard++ < maxRows * 4) {
        let oneD = mode === 'g3-1d';
        if (mode !== 'g4') {
            // EOLs, with a tag bit after each in two-dimensional mode; six EOLs in a row end the page.
            let eols = 0;
            let tag = 1;
            while (readEol(r)) {
                eols++;
                if (mode === 'g3-2d') tag = r.bit();
                if (eols >= 6) break;
            }
            if (eols >= 6 || r.end) break;
            if (mode === 'g3-2d') oneD = eols === 0 ? rows.length === 0 : tag === 1;
        } else if (r.peek(24) === 0x001001) break; // EOFB
        const cur: number[] = [];
        const start = r.pos;
        const ok = oneD ? decodeRow1d(r, width, cur) : decodeRow2d(r, width, ref, cur);
        if (!ok) {
            errors++;
            if (mode === 'g4') { if (cur.length === 0 && r.pos === start) break; rows.push(cur); break; }
            // Resynchronise on the next EOL.
            while (!r.end) {
                if (r.peek(12) === 1) break;
                r.bit();
            }
        }
        rows.push(cur);
        ref = cur;
    }
    const height = rows.length;
    const pixels = new Uint8Array(width * height);
    rows.forEach((changes, y) => {
        // `changes` are the positions where the colour flips, starting from white.
        for (let i = 0; i < changes.length; i += 2) {
            const from = changes[i];
            const to = i + 1 < changes.length ? changes[i + 1] : width;
            pixels.fill(1, y * width + from, y * width + Math.min(to, width));
        }
    });
    return { width, height, pixels, errors };
}

/** Widths a fax page usually has (T.4 A4 at 200 dpi, B4, A3, and the 1728 relatives). */
const COMMON_WIDTHS = [1728, 2048, 2432, 864, 1216, 3456, 4096, 4864, 1024, 1280, 2560];

/** The width a Group 3 stream's first line adds up to, when the stream starts with an EOL (0 when it does not say). */
function firstLineWidth(data: Uint8Array, tagBit: boolean): number {
    const r = new Bits(data, false);
    if (!readEol(r)) return 0;
    if (tagBit) r.bit();
    let total = 0;
    let black = false;
    for (let guard = 0; guard < 4000; guard++) {
        if (r.peek(12) === 1) return total;
        const run = readRun(r, black ? BLACK : WHITE);
        if (run < 0) return 0;
        total += run;
        black = !black;
    }
    return 0;
}

/** Picks the mode and width that decode the head of the stream with the fewest broken lines. */
export function detectFax(data: Uint8Array, filename: string): FaxOptions {
    const head = data.length > 262144 ? data.subarray(0, 262144) : data;
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const modes: FaxMode[] = ext === 'g4' ? ['g4', 'g3-1d', 'g3-2d'] : ['g3-1d', 'g3-2d', 'g4'];
    let best: FaxOptions = { width: 1728, mode: modes[0] };
    let bestScore = Infinity;
    const stated = [firstLineWidth(head, false), firstLineWidth(head, true)].filter((w) => w >= 8 && w <= 20000);
    const widths = [...new Set([...stated, ...COMMON_WIDTHS])];
    for (const mode of modes) {
        for (const width of widths) {
            const img = decodeFax(head, { width, mode });
            // Score: broken lines weigh more than blank pages; a decode that stops at once is the worst.
            const score = img.height === 0 ? 1e9 : (img.errors * 50 + 1) / img.height + (img.height < 8 ? 100 : 0);
            if (score < bestScore - 1e-9) { bestScore = score; best = { width, mode }; }
        }
    }
    return best;
}

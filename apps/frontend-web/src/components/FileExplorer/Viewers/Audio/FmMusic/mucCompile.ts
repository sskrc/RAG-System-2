/* The compiler of MUCOM88's MML (a `.muc` file) into the program the sequencer (mucPlayer.ts) runs.

   It is written for this page from the MML reference of Open MUCOM88's wiki (MMLReference and About-MUCOM88-Windows): the grammar is what
   those pages say, taken as fact. No code of MUCOM88, mucomDotNET, MucomWeb.Play or mml2vgm was looked at or copied, and the numbers the
   reference does not give (the volume tables, the envelope's steps, the units of the LFO, where the octaves sit) are ours and are in
   mucPlayer.ts and fm-music-viewer-f14c-2026-11-15.md. What the reference lists and this does not play is said, not silently skipped: each
   becomes a diagnostic of the kind `unsupported`, with its line and column.

   The file is somebody else's, so every loop here is bounded: the size and the line count (mucText.ts), the expansion of macros (a depth of
   MACRO_DEPTH and MAX_EXPANDED characters a part, MAX_EXPANDED_TOTAL in all: a macro that calls itself, or one that doubles at each
   level, stops at the limit and is said), the nesting of `[ ]`, the number of operations a part has, the number of tones and of diagnostics.
   Nothing is executed here: a loop count of 255 nested ten deep is 255 numbers in the program, not 255^10 operations (the sequencer runs
   the loops, under a budget of its own). A command that is wrong is said with its line and column and skipped; the rest of the file is
   still compiled. */

import {
    decodeMuc,
    MUC_PART_LETTERS,
    MUC_SONG_MAX,
    PART_LINE,
    tagNameOf,
    type MucDecoded,
} from './mucText';

export const MACRO_DEPTH = 16;
export const MAX_EXPANDED = 262144;
const MAX_EXPANDED_TOTAL = 1048576;
const MAX_OPS_PART = 150000;
const MAX_OPS_TOTAL = 600000;
const LOOP_DEPTH = 16;
const MAX_TONES = 256;
export const MAX_DIAGS = 200;
const MAX_MACRO_BODY = 65536;
const MAX_MACROS = 256;
const MAX_LEN_CLOCKS = 65535;
const MAX_TONE_NUMBERS = 64;
/** The characters all the brace-delimited bodies of a file (macros, tones) may be read through: an open brace on every line must not read the rest of the file every time. */
const MAX_BRACE_SCAN = 1048576;

/** The operations of a program. A part is a list of them; the sequencer runs it. */
export const OP = {
    END: 0,
    NOTE: 1, // a semitone in the octave (-2..13), b clocks, c flags (FLAG_*)
    PORTA: 2, // a from semitone, b clocks, c flags, d distance in semitones
    REST: 3, // b clocks
    OCT_SET: 4,
    OCT_UP: 5,
    OCT_DOWN: 6,
    VOL: 7, // a absolute (FM, SSG 0..15)
    VOL_REL: 8, // a signed step
    GATE: 9, // q: clocks cut from the end of a note
    PAN: 10, // a 0..3
    DETUNE: 11, // a value, b 1 when relative
    TRANSPOSE: 12, // a semitones, b 1 when relative
    TEMPO: 13, // a: the value of timer B
    TONE: 14, // a: the FM tone number
    RHY_MASK: 15, // a: the six bits of the drums
    RHY_VOL: 16, // a index 0 (total) 1..6 (BD SD CYM HH TOM RIM), b value
    RHY_PAN: 17, // a drum 0..5, b pan 0..3
    LOOP_START: 18, // a: the index of its end, b: the count
    LOOP_END: 19, // a: the index of its start, b: the count
    LOOP_ESC: 20, // a: the index of the end of the loop it is in
    LOOP_POINT: 21,
    HWLFO: 22, // a speed, b PMS, c AMS
    LFO_SET: 23, // a delay, b clock, c amplitude, d steps (and it is switched on)
    LFO_ON: 24, // a 0/1
    LFO_DELAY: 25,
    LFO_CLOCK: 26,
    LFO_AMP: 27,
    LFO_STEPS: 28,
    ENV: 29, // a AL, b AR, c DR, d SL, e SR, f RR
    MIXER: 30, // a 0..3
    NOISE: 31, // a 0..31
    REVERB: 32, // a amount
    REVERB_ON: 33,
    REVERB_MODE: 34,
    ECHO_SET: 35, // a notes back, b volume steps
    REGWRITE: 36, // a register 0..255, b value
    LFO_OFF_PRESET: 37, // the SSG preset has no LFO: switch it off
    NOP: 38, // a loop that was never closed, and its ways out: they do nothing
} as const;

export const FLAG_SLUR = 1;
export const FLAG_ECHO = 2;

/** The fields an operation has: code, a..f, and where in the source it came from. */
const STRIDE = 8;

class OpBuf {
    data = new Int32Array(64 * STRIDE);
    length = 0;

    push(code: number, pos: number, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0): number {
        if (this.length * STRIDE >= this.data.length) {
            const bigger = new Int32Array(this.data.length * 2);
            bigger.set(this.data);
            this.data = bigger;
        }
        const at = this.length * STRIDE;
        const data = this.data;
        data[at] = code;
        data[at + 1] = a;
        data[at + 2] = b;
        data[at + 3] = c;
        data[at + 4] = d;
        data[at + 5] = e;
        data[at + 6] = f;
        data[at + 7] = pos;
        return this.length++;
    }

    code(i: number): number { return this.data[i * STRIDE]; }
    a(i: number): number { return this.data[i * STRIDE + 1]; }
    b(i: number): number { return this.data[i * STRIDE + 2]; }
    c(i: number): number { return this.data[i * STRIDE + 3]; }
    d(i: number): number { return this.data[i * STRIDE + 4]; }
    e(i: number): number { return this.data[i * STRIDE + 5]; }
    f(i: number): number { return this.data[i * STRIDE + 6]; }
    pos(i: number): number { return this.data[i * STRIDE + 7]; }
    set(i: number, field: 'a' | 'b', value: number): void { this.data[i * STRIDE + (field === 'a' ? 1 : 2)] = value; }
}

export type MucPartKind = 'fm' | 'ssg' | 'rhythm' | 'adpcm';

/** The part letters in order, and what each is (the reference's table). */
export const MUC_PARTS: readonly { letter: string; kind: MucPartKind; channel: number }[] = [
    { letter: 'A', kind: 'fm', channel: 0 },
    { letter: 'B', kind: 'fm', channel: 1 },
    { letter: 'C', kind: 'fm', channel: 2 },
    { letter: 'D', kind: 'ssg', channel: 0 },
    { letter: 'E', kind: 'ssg', channel: 1 },
    { letter: 'F', kind: 'ssg', channel: 2 },
    { letter: 'G', kind: 'rhythm', channel: 0 },
    { letter: 'H', kind: 'fm', channel: 3 },
    { letter: 'I', kind: 'fm', channel: 4 },
    { letter: 'J', kind: 'fm', channel: 5 },
    { letter: 'K', kind: 'adpcm', channel: 0 },
];

export interface MucOperator {
    ar: number;
    dr: number;
    sr: number;
    rr: number;
    sl: number;
    tl: number;
    ks: number;
    ml: number;
    dt: number;
    am: number;
}

/** A tone the file defines: the operators in the order of the diagrams (1, 2, 3, 4). */
export interface MucTone {
    fb: number;
    alg: number;
    ops: [MucOperator, MucOperator, MucOperator, MucOperator];
}

export type MucDiagKind = 'error' | 'warning' | 'unsupported' | 'info';

export interface MucDiag {
    kind: MucDiagKind;
    /** 1-based; 0: not at a place in the file. */
    line: number;
    col: number;
    code: string;
    arg?: string;
}

export interface MucPartProgram {
    kind: MucPartKind;
    letter: string;
    ops: OpBuf;
    /** The part has `L`. */
    hasLoop: boolean;
    /** The part has a note (a rest-only part makes no sound). */
    hasNotes: boolean;
}

export interface MucProgram {
    tags: Record<string, string>;
    tones: Map<number, MucTone>;
    parts: (MucPartProgram | null)[];
    diags: MucDiag[];
    /** Diagnostics left out because MAX_DIAGS were said already. */
    diagsDropped: number;
    encoding: string;
    /** Lines the file has. */
    lines: number;
}

export class MucFormatError extends Error {
    readonly code: 'format' | 'size';
    constructor(code: 'format' | 'size', message: string) {
        super(message);
        this.name = 'MucFormatError';
        this.code = code;
    }
}

// ── positions: a line and a column in one number

const POS_COL = 8192;
const posOf = (line: number, col: number): number => line * POS_COL + Math.min(col, POS_COL - 1);
const lineOfPos = (pos: number): number => Math.floor(pos / POS_COL);
const colOfPos = (pos: number): number => (pos % POS_COL) + 1;

class Diagnostics {
    readonly list: MucDiag[] = [];
    dropped = 0;

    add(kind: MucDiagKind, pos: number, code: string, arg?: string): void {
        if (this.list.length >= MAX_DIAGS) {
            this.dropped++;
            return;
        }
        this.list.push({ kind, line: lineOfPos(pos), col: pos === 0 ? 0 : colOfPos(pos), code, ...(arg === undefined ? {} : { arg: arg.slice(0, 40) }) });
    }
}

// ── numbers

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isHex = (c: string | undefined): boolean => c !== undefined && ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'));

/** The tone definition's numbers: decimal, or hexadecimal after `$` (the reference's note). */
function numbersOf(text: string, limit: number): { values: number[]; overflow: boolean } {
    const values: number[] = [];
    let overflow = false;
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '"') {
            // a tone's name: skipped
            const end = text.indexOf('"', i + 1);
            i = end < 0 ? text.length : end + 1;
        } else if (c === '$' && isHex(text[i + 1])) {
            let j = i + 1;
            while (isHex(text[j]) && j - i <= 8) j++;
            if (values.length >= limit) overflow = true;
            else values.push(parseInt(text.slice(i + 1, j), 16));
            i = j;
        } else if (isDigit(c)) {
            let j = i;
            while (isDigit(text[j]) && j - i <= 9) j++;
            if (values.length >= limit) overflow = true;
            else values.push(parseInt(text.slice(i, j), 10));
            i = j;
        } else {
            i++;
        }
    }
    return { values, overflow };
}

// ── tones

const clampField = (value: number, max: number): number => Math.min(max, Math.max(0, value));

function toneFromLogical(v: number[], pos: number, diag: Diagnostics): MucTone {
    let clamped = false;
    const take = (value: number, max: number): number => {
        if (value > max || value < 0) clamped = true;
        return clampField(value, max);
    };
    const ops = [0, 1, 2, 3].map((o): MucOperator => {
        const b = 2 + o * 9;
        return {
            ar: take(v[b], 31), dr: take(v[b + 1], 31), sr: take(v[b + 2], 31), rr: take(v[b + 3], 15), sl: take(v[b + 4], 15),
            tl: take(v[b + 5], 127), ks: take(v[b + 6], 3), ml: take(v[b + 7], 15), dt: take(v[b + 8], 7), am: 0,
        };
    }) as MucTone['ops'];
    const tone: MucTone = { fb: take(v[0], 7), alg: take(v[1], 7), ops };
    if (clamped) diag.add('warning', pos, 'tone-range');
    return tone;
}

/** The 25 bytes of a voice in the order of the chip's registers (OP1, OP3, OP2, OP4 for each of the six groups, then FB/AL): Method 2 of the reference. */
function toneFromRegisters(v: number[]): MucTone {
    const ops = [0, 1, 2, 3].map((logical): MucOperator => {
        // the logical operator 1, 2, 3, 4 is at 0, 2, 1, 3 of a group
        const k = [0, 2, 1, 3][logical];
        const dtml = v[k] & 0xff;
        const tl = v[4 + k] & 0x7f;
        const ksar = v[8 + k] & 0xff;
        const amdr = v[12 + k] & 0xff;
        const sr = v[16 + k] & 0x1f;
        const slrr = v[20 + k] & 0xff;
        return { dt: (dtml >> 4) & 7, ml: dtml & 15, tl, ks: (ksar >> 6) & 3, ar: ksar & 31, am: (amdr >> 7) & 1, dr: amdr & 31, sr, sl: (slrr >> 4) & 15, rr: slrr & 15 };
    }) as MucTone['ops'];
    return { fb: (v[24] >> 3) & 7, alg: v[24] & 7, ops };
}

// ── the SSG presets (the reference's list: E AL,AR,DR,SL,SR,RR, the mixer, and a soft LFO M n1,n2,n3,n4)

interface SsgPreset {
    env: [number, number, number, number, number, number];
    mixer: number;
    lfo: [number, number, number, number] | null;
}

export const SSG_PRESETS: readonly SsgPreset[] = [
    { env: [255, 255, 255, 255, 0, 255], mixer: 1, lfo: null },
    { env: [255, 255, 255, 200, 0, 10], mixer: 1, lfo: null },
    { env: [255, 255, 255, 200, 1, 10], mixer: 1, lfo: null },
    { env: [255, 255, 255, 190, 0, 10], mixer: 1, lfo: [16, 1, 25, 4] },
    { env: [255, 255, 255, 190, 1, 10], mixer: 1, lfo: [16, 1, 25, 4] },
    { env: [255, 255, 255, 170, 0, 10], mixer: 1, lfo: null },
    { env: [40, 70, 14, 190, 0, 15], mixer: 1, lfo: [16, 1, 24, 5] },
    { env: [120, 30, 255, 255, 0, 10], mixer: 1, lfo: [16, 1, 25, 4] },
    { env: [255, 255, 255, 225, 8, 15], mixer: 1, lfo: null },
    { env: [255, 255, 255, 1, 255, 255], mixer: 2, lfo: null },
    { env: [255, 255, 255, 200, 8, 255], mixer: 2, lfo: null },
    { env: [255, 255, 255, 220, 20, 8], mixer: 1, lfo: [1, 1, 300, -1] },
    { env: [255, 255, 255, 255, 0, 10], mixer: 1, lfo: [1, 1, -400, 4] },
    { env: [255, 255, 255, 255, 0, 10], mixer: 1, lfo: [1, 1, 80, -1] },
    { env: [120, 80, 255, 255, 0, 255], mixer: 1, lfo: [1, 1, -250, 1] },
    { env: [255, 255, 255, 220, 0, 255], mixer: 1, lfo: [1, 1, 3000, -1] },
];

// ── the lines of the file: tags, macros, tones, parts

interface Segment {
    text: string;
    line: number;
    /** 0-based column of text[0] in the line. */
    col: number;
}

interface Macro {
    body: string;
    line: number;
    col: number;
}

interface Scan {
    tags: Record<string, string>;
    tones: Map<number, MucTone>;
    macros: Map<number, Macro>;
    segments: Segment[][];
    invert: boolean;
}

/** Reads a brace-delimited body starting after the `{` at `from` in `lines[index]`, across lines. Returns where it ends. */
function readBraced(
    lines: { line: number; text: string }[],
    index: number,
    from: number,
    maxChars: number,
    numeric: boolean,
    budget: { left: number },
): { body: string; endIndex: number; closed: boolean; tooBig: boolean } {
    let depth = 1;
    let body = '';
    let i = index;
    let col = from;
    while (i < lines.length) {
        const text = lines[i].text;
        // a tone holds numbers: a line that begins with a letter, a tag or a tone is the next thing of the file, and the brace was not closed
        if (numeric && i > index && /^[ \t]*[A-Za-z#@]/.test(text)) return { body, endIndex: i - 1, closed: false, tooBig: false };
        while (col < text.length) {
            const c = text[col];
            if (c === ';') {
                col = text.length;
                break;
            }
            if (c === '{') depth++;
            if (c === '}') {
                depth--;
                if (depth === 0) return { body, endIndex: i, closed: true, tooBig: false };
            }
            body += c;
            col++;
            if (body.length > maxChars || --budget.left < 0) return { body: '', endIndex: i, closed: false, tooBig: true };
        }
        body += ' ';
        i++;
        col = 0;
    }
    return { body, endIndex: lines.length - 1, closed: false, tooBig: false };
}

/** The value of a tag line (`#name value`): what follows the name, without the blanks and tabs round it. */
function tagValue(text: string): string {
    return (/^[ \t]*#[ \t]*[A-Za-z][A-Za-z0-9_]*[ \t]*([^]*)$/.exec(text)?.[1] ?? '').replace(/^[ \t]+|[ \t]+$/g, '');
}

/**
 * The tags of a file. One rule, the same as the server's (`song_text::muc_lines`): a tag is any line that begins `#name`, wherever it is in the file (a line
 * inside a macro's body or a tone's braces too: the file is read once, line by line, before it is compiled); the first line of each name is the tag, and
 * it stays what it is if it is empty (a later `#title` does not fill an empty first one); the value is cut to 1024 characters.
 */
function readTags(lines: readonly { text: string }[]): Record<string, string> {
    const tags: Record<string, string> = {};
    for (const { text } of lines) {
        const name = tagNameOf(text);
        if (name === null || tags[name] !== undefined) continue;
        tags[name] = tagValue(text).slice(0, 1024);
    }
    return tags;
}

function scanLines(decoded: MucDecoded, diag: Diagnostics): Scan {
    const tags = readTags(decoded.lines);
    const scan: Scan = { tags, tones: new Map(), macros: new Map(), segments: MUC_PART_LETTERS.split('').map(() => []), invert: /^on\b/i.test(tags.invert ?? '') };
    const lines = decoded.lines;
    const braceBudget = { left: MAX_BRACE_SCAN };
    for (let index = 0; index < lines.length; index++) {
        const { line, text: full } = lines[index];
        const text = full;
        const firstNonSpace = text.search(/[^ \t]/);
        if (firstNonSpace < 0) continue;
        const lead = text[firstNonSpace];
        if (lead === ';') continue;

        if (lead === '#') {
            // a macro definition `# *n{…}`, or a tag
            const macro = /^#[ \t]*\*(\d{1,4})[ \t]*\{/.exec(text.slice(firstNonSpace));
            if (macro) {
                const n = parseInt(macro[1], 10);
                const open = firstNonSpace + macro[0].length;
                const read = readBraced(lines, index, open, MAX_MACRO_BODY, false, braceBudget);
                if (read.tooBig) {
                    diag.add('error', posOf(line, firstNonSpace), 'macro-size', String(n));
                } else if (!read.closed) {
                    // the file goes on from the next line: a brace left open does not take the rest of the file with it
                    diag.add('error', posOf(line, firstNonSpace), 'macro-open', String(n));
                    continue;
                } else if (n >= MAX_MACROS) {
                    diag.add('error', posOf(line, firstNonSpace), 'macro-number', String(n));
                } else if (scan.macros.size >= MAX_MACROS) {
                    diag.add('error', posOf(line, firstNonSpace), 'limit', 'macros');
                } else {
                    scan.macros.set(n, { body: read.body, line, col: firstNonSpace });
                }
                index = read.tooBig ? index : read.endIndex;
                continue;
            }
            const name = tagNameOf(text);
            if (name) {
                // the tags themselves were read before (readTags); what is said of them here is said where they are
                const value = tagValue(text);
                if (name === 'driver' && /^mucomdotnet/i.test(value)) diag.add('unsupported', posOf(line, firstNonSpace), 'driver-extended', value.slice(0, 20));
                if (name === 'voice' || name === 'pcm') diag.add('info', posOf(line, firstNonSpace), `tag-${name}`);
                continue;
            }
            diag.add('warning', posOf(line, firstNonSpace), 'line-unknown');
            continue;
        }

        if (lead === '@') {
            // a tone definition: `@n:{` and the numbers to `}` (Method 1 as the tone editor writes it), `@n` and 38 numbers, or `@%n` and 25 bytes (Method 2)
            const head = /^@(%?)(\d{1,4})[ \t]*(:?)[ \t]*(\{?)/.exec(text.slice(firstNonSpace));
            if (!head) {
                diag.add('error', posOf(line, firstNonSpace), 'tone-form');
                continue;
            }
            const registers = head[1] === '%';
            const number = parseInt(head[2], 10);
            const want = registers ? 25 : 38;
            const braced = head[4] === '{';
            const open = firstNonSpace + head[0].length;
            let source = '';
            let endIndex = index;
            if (braced) {
                const read = readBraced(lines, index, open, 4096, true, braceBudget);
                if (!read.closed) {
                    diag.add('error', posOf(line, firstNonSpace), 'tone-open', String(number));
                    continue;
                }
                source = read.body;
                endIndex = read.endIndex;
            } else {
                // up to `want` numbers from this line and the next ones, until the numbers are enough
                source = text.slice(open).replace(/;.*$/, '');
                let have = numbersOf(source, MAX_TONE_NUMBERS).values.length;
                while (have < want && endIndex + 1 < lines.length && !/^[ \t]*([A-K]{1,11}[ \t]|#|@)/.test(lines[endIndex + 1].text)) {
                    endIndex++;
                    source += ' ' + lines[endIndex].text.replace(/;.*$/, '');
                    have = numbersOf(source, MAX_TONE_NUMBERS).values.length;
                    if (endIndex - index > 16) break;
                }
            }
            const { values, overflow } = numbersOf(source, MAX_TONE_NUMBERS);
            index = endIndex;
            if (number > 255 || values.length < want || overflow) {
                diag.add('error', posOf(line, firstNonSpace), 'tone-count', String(number));
                continue;
            }
            if (scan.tones.size >= MAX_TONES && !scan.tones.has(number)) {
                diag.add('error', posOf(line, firstNonSpace), 'limit', 'tones');
                continue;
            }
            scan.tones.set(number, registers ? toneFromRegisters(values) : toneFromLogical(values, posOf(line, firstNonSpace), diag));
            continue;
        }

        const part = PART_LINE.exec(text);
        if (part) {
            const letters = part[1];
            const bodyStart = text.length - part[2].length;
            // `;` begins a comment to the end of the line
            const comment = part[2].indexOf(';');
            const segment: Segment = { text: comment < 0 ? part[2] : part[2].slice(0, comment), line, col: bodyStart };
            const seen = new Set<string>();
            for (const letter of letters) {
                if (seen.has(letter)) continue;
                seen.add(letter);
                scan.segments[MUC_PART_LETTERS.indexOf(letter)].push(segment);
            }
            continue;
        }
        diag.add('warning', posOf(line, firstNonSpace), 'line-unknown');
    }
    return scan;
}

// ── macros: the part's text with every `*n` replaced, under a budget

interface Expanded {
    text: string;
    /** For each character, where it came from (a macro's characters: where the call was). */
    pos: Int32Array;
}

function expandPart(segments: Segment[], macros: Map<number, Macro>, budget: { left: number }, diag: Diagnostics): Expanded {
    const chars: string[] = [];
    const where: number[] = [];
    let over = false;
    let calls = 0;
    const emit = (c: string, pos: number): boolean => {
        if (chars.length >= MAX_EXPANDED || budget.left <= 0) {
            if (!over) diag.add('error', pos, 'macro-size', 'expand');
            over = true;
            return false;
        }
        chars.push(c);
        where.push(pos);
        budget.left--;
        return true;
    };
    for (const segment of segments) {
        if (over) break;
        interface Frame { s: string; i: number; fixed: number; depth: number; base: number }
        const stack: Frame[] = [{ s: segment.text, i: 0, fixed: -1, depth: 0, base: segment.col }];
        const line = segment.line;
        while (stack.length > 0 && !over) {
            const frame = stack[stack.length - 1];
            if (frame.i >= frame.s.length) {
                stack.pop();
                continue;
            }
            const c = frame.s[frame.i];
            const here = frame.fixed >= 0 ? frame.fixed : posOf(line, frame.base + frame.i);
            if (c === '*' && isDigit(frame.s[frame.i + 1])) {
                let j = frame.i + 1;
                while (isDigit(frame.s[j]) && j - frame.i <= 5) j++;
                const n = parseInt(frame.s.slice(frame.i + 1, j), 10);
                frame.i = j;
                const macro = macros.get(n);
                // a call costs as much as a character: a macro of nothing called a million times is not free
                if (--budget.left <= 0 || ++calls > MAX_EXPANDED) {
                    diag.add('error', here, 'macro-size', 'expand');
                    over = true;
                } else if (!macro) {
                    diag.add('error', here, 'macro-undefined', String(n));
                } else if (stack.length > MACRO_DEPTH) {
                    diag.add('error', here, 'macro-depth', String(n));
                    over = true;
                } else {
                    stack.push({ s: macro.body, i: 0, fixed: here, depth: frame.depth + 1, base: 0 });
                }
                continue;
            }
            frame.i++;
            emit(c === '¥' ? '\\' : c, here);
        }
        emit(' ', posOf(line, segment.col));
    }
    return { text: chars.join(''), pos: Int32Array.from(where) };
}

// ── the part

const NOTE_SEMITONE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** Timer B's value for a tempo in quarter notes a minute: the chip's frame is 55466.67 Hz and a timer B tick is 16 * (256 - n) frames; a quarter note is C/4 ticks. */
export function timerBForTempo(quarterNotesPerMinute: number, clocksPerWhole: number): number {
    const ticksPerQuarter = clocksPerWhole / 4;
    const periodFrames = (60 * 55466.666667) / (quarterNotesPerMinute * ticksPerQuarter);
    return Math.min(255, Math.max(0, 256 - Math.round(periodFrames / 16)));
}

class PartParser {
    private i = 0;
    private readonly ops = new OpBuf();
    private lastTimed = -1;
    private clocks = 128;
    private lenDefault = 32;
    private vOffset = 0;
    private readonly loops: number[] = [];
    private hasLoop = false;
    private hasNotes = false;
    private unsupportedSeen = new Set<string>();

    constructor(
        private readonly kind: MucPartKind,
        private readonly src: Expanded,
        private readonly invert: boolean,
        private readonly diag: Diagnostics,
        private readonly opBudget: { left: number },
    ) {}

    private get text(): string { return this.src.text; }
    private posAt(i: number): number { return this.src.pos[Math.min(i, this.src.pos.length - 1)] ?? 0; }

    private emit(code: number, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, at = this.i): number {
        if (this.ops.length >= MAX_OPS_PART || this.opBudget.left <= 0) {
            throw new LimitReached();
        }
        this.opBudget.left--;
        return this.ops.push(code, this.posAt(at), a, b, c, d, e, f);
    }

    private skipWs(): void {
        const t = this.text;
        while (this.i < t.length && (t[this.i] === ' ' || t[this.i] === '\t' || t[this.i] === '|')) this.i++;
    }

    /** A number at the cursor: an optional sign and digits, or `$` and hex digits. Null (the cursor does not move) when there is none. */
    private readInt(signed = true): number | null {
        const t = this.text;
        let j = this.i;
        let sign = 1;
        if (signed && (t[j] === '-' || t[j] === '+')) {
            sign = t[j] === '-' ? -1 : 1;
            j++;
        }
        if (t[j] === '$' && isHex(t[j + 1])) {
            let k = j + 1;
            while (isHex(t[k]) && k - j <= 8) k++;
            this.i = k;
            return sign * parseInt(t.slice(j + 1, k), 16);
        }
        if (!isDigit(t[j])) return null;
        let k = j;
        while (isDigit(t[k]) && k - j <= 9) k++;
        this.i = k;
        return sign * parseInt(t.slice(j, k), 10);
    }

    /** A comma-separated list of up to `max` numbers (after optional white space). */
    private readList(max: number): number[] {
        const out: number[] = [];
        this.skipWs();
        for (;;) {
            this.skipWs();
            const n = this.readInt();
            if (n === null) break;
            out.push(n);
            this.skipWs();
            if (out.length >= max || this.text[this.i] !== ',') break;
            this.i++;
        }
        return out;
    }

    private error(code: string, at: number, arg?: string): void { this.diag.add('error', this.posAt(at), code, arg); }

    private unsupported(command: string, at: number): void {
        // each command is said once a part, at its first place
        const key = command;
        if (this.unsupportedSeen.has(key)) return;
        this.unsupportedSeen.add(key);
        this.diag.add('unsupported', this.posAt(at), 'unsupported', command);
    }

    /** Drops the arguments of a command that is not played (numbers, commas, a quoted name). */
    private skipArgs(): void {
        this.skipWs();
        // `yDM,1,2`: the list begins with a comma
        if (this.text[this.i] === ',') this.i++;
        if (this.text[this.i] === '"') {
            const end = this.text.indexOf('"', this.i + 1);
            this.i = end < 0 ? this.text.length : end + 1;
            return;
        }
        this.readList(16);
    }

    /** A length after a note or a rest: digits (a division of the whole note), or `%` and clocks; then dots. Null when there is none. */
    private readLength(start: number, allowDefault: boolean): number | null {
        const t = this.text;
        let clocks: number | null = null;
        if (isDigit(t[this.i])) {
            const n = this.readInt(false) as number;
            if (n < 1 || n > this.clocks) {
                this.error('length-range', start, String(n));
                clocks = this.lenDefault;
            } else {
                if (this.clocks % n !== 0) this.diag.add('warning', this.posAt(start), 'length-indivisible', String(n));
                clocks = Math.max(1, Math.round(this.clocks / n));
            }
        } else if (t[this.i] === '%') {
            this.i++;
            const n = this.readInt(false);
            if (n === null || n < 1 || n > MAX_LEN_CLOCKS) {
                this.error('length-range', start, n === null ? '%' : String(n));
                clocks = this.lenDefault;
            } else {
                clocks = n;
            }
        } else if (allowDefault) {
            clocks = this.lenDefault;
        }
        if (clocks === null) return null;
        // dots: each adds half of the one before
        let add = clocks;
        while (t[this.i] === '.') {
            this.i++;
            add = Math.floor(add / 2);
            clocks += add;
        }
        return Math.min(MAX_LEN_CLOCKS, clocks);
    }

    private readAccidentals(): number {
        const t = this.text;
        let acc = 0;
        while ((t[this.i] === '+' || t[this.i] === '-') && Math.abs(acc) < 2) {
            acc += t[this.i] === '+' ? 1 : -1;
            this.i++;
        }
        return acc;
    }

    parse(): { ops: OpBuf; hasLoop: boolean; hasNotes: boolean } {
        const t = this.text;
        try {
            while (this.i < t.length) {
                this.skipWs();
                if (this.i >= t.length) break;
                const start = this.i;
                const c = t[this.i];
                this.i++;
                if (!this.command(c, start)) break;
            }
            this.dropOpenLoops();
        } catch (error) {
            if (!(error instanceof LimitReached)) throw error;
            this.diag.add('error', this.posAt(Math.max(0, this.i - 1)), 'limit', 'ops');
            this.dropOpenLoops();
        }
        return { ops: this.ops, hasLoop: this.hasLoop, hasNotes: this.hasNotes };
    }

    /** A loop that was not closed is said, and does nothing (its start and its ways out are made operations of no effect). */
    private dropOpenLoops(): void {
        if (this.loops.length === 0) return;
        for (const open of this.loops) {
            this.diag.add('error', this.ops.pos(open), 'loop-open');
            this.ops.data[open * STRIDE] = OP.NOP;
        }
        for (let i = 0; i < this.ops.length; i++) {
            if (this.ops.code(i) === OP.LOOP_ESC && this.ops.a(i) === -1) this.ops.data[i * STRIDE] = OP.NOP;
        }
        this.loops.length = 0;
    }

    /** One command whose first character `c` has been read. Returns false when the part's text ends here (`:`). */
    private command(c: string, start: number): boolean {
        const t = this.text;
        switch (c) {
            case 'c': case 'd': case 'e': case 'f': case 'g': case 'a': case 'b': {
                const semitone = NOTE_SEMITONE[c] + this.readAccidentals();
                const len = this.readLength(start, true) as number;
                this.hasNotes = true;
                this.lastTimed = this.emit(OP.NOTE, semitone, len, 0, 0, 0, 0, start);
                return true;
            }
            case 'r': {
                const len = this.readLength(start, true) as number;
                this.lastTimed = this.emit(OP.REST, 0, len, 0, 0, 0, 0, start);
                return true;
            }
            case '{':
                this.portamento(start);
                return true;
            case '^': {
                const len = this.readLength(start, true) as number;
                if (this.lastTimed < 0 || this.lastTimed !== this.ops.length - 1) {
                    this.error('tie-alone', start);
                } else {
                    const total = this.ops.b(this.lastTimed) + len;
                    this.ops.set(this.lastTimed, 'b', Math.min(MAX_LEN_CLOCKS, total));
                }
                return true;
            }
            case '&': {
                const last = this.lastTimed;
                if (last >= 0 && last === this.ops.length - 1 && this.ops.code(last) !== OP.REST) {
                    this.ops.data[last * STRIDE + 3] |= FLAG_SLUR;
                } else {
                    this.error('slur-alone', start);
                }
                return true;
            }
            case 'l': {
                this.skipWs();
                const len = this.readLength(start, false);
                if (len === null) this.error('missing-number', start, 'l');
                else this.lenDefault = len;
                return true;
            }
            case 'C': {
                const n = this.readInt(false);
                if (n === null || n < 4 || n > MAX_LEN_CLOCKS) this.error('range', start, 'C');
                else {
                    this.clocks = n;
                    this.lenDefault = Math.max(1, Math.round(n / 4));
                }
                return true;
            }
            case 't': {
                const n = this.readInt(false);
                if (n === null || n < 0 || n > 255) this.error('range', start, 't');
                else this.emit(OP.TEMPO, n, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'T': {
                const n = this.readInt(false);
                if (n === null || n < 1 || n > 9999) this.error('range', start, 'T');
                else this.emit(OP.TEMPO, timerBForTempo(n, this.clocks), 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'o': {
                const n = this.readInt(false);
                if (n === null || n < 1 || n > 8) this.error('range', start, 'o');
                else this.emit(OP.OCT_SET, n, 0, 0, 0, 0, 0, start);
                return true;
            }
            case '>':
                this.emit(this.invert ? OP.OCT_DOWN : OP.OCT_UP, 0, 0, 0, 0, 0, 0, start);
                return true;
            case '<':
                this.emit(this.invert ? OP.OCT_UP : OP.OCT_DOWN, 0, 0, 0, 0, 0, 0, start);
                return true;
            case 'v':
                this.volume(start);
                return true;
            case 'V': {
                const n = this.readInt();
                if (n === null) this.error('missing-number', start, 'V');
                else this.vOffset = Math.max(-255, Math.min(255, n));
                return true;
            }
            case ')': case '(': {
                const n = this.readInt(false);
                const step = Math.min(255, n === null ? 1 : n);
                const up = (c === ')') !== this.invert;
                this.emit(OP.VOL_REL, up ? step : -step, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'q': {
                const n = this.readInt(false);
                if (n === null || n > MAX_LEN_CLOCKS) this.error('range', start, 'q');
                else this.emit(OP.GATE, n, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'p': {
                const n = this.readInt(false);
                if (n === null || n > 255) this.error('range', start, 'p');
                else if (this.kind === 'rhythm') {
                    // the type in bits 0..3 (0..5), the pan in bits 4 and 5
                    const type = n & 15;
                    if (type > 5) this.error('range', start, 'p');
                    else this.emit(OP.RHY_PAN, type, (n >> 4) & 3, 0, 0, 0, 0, start);
                } else if (n > 3) {
                    this.error('range', start, 'p');
                } else {
                    this.emit(OP.PAN, n, 0, 0, 0, 0, 0, start);
                }
                return true;
            }
            case 'D': {
                let relative = 0;
                if (t[this.i] === '+') {
                    // `D+` makes the value relative; the value itself may then be signed
                    relative = 1;
                    this.i++;
                }
                const n = this.readInt();
                if (n === null || n < -32768 || n > 32767) this.error('range', start, 'D');
                else this.emit(OP.DETUNE, n, relative, 0, 0, 0, 0, start);
                return true;
            }
            case 'K': case 'k': {
                const n = this.readInt();
                if (n === null || n < -128 || n > 128) this.error('range', start, c);
                else this.emit(OP.TRANSPOSE, n, c === 'k' ? 1 : 0, 0, 0, 0, 0, start);
                return true;
            }
            case '@':
                this.tone(start);
                return true;
            case '[': {
                if (this.loops.length >= LOOP_DEPTH) {
                    this.error('loop-depth', start);
                    return true;
                }
                this.loops.push(this.emit(OP.LOOP_START, 0, 0, 0, 0, 0, 0, start));
                return true;
            }
            case ']': {
                if (this.loops.length === 0) {
                    this.error('loop-unopened', start);
                    this.readInt(false);
                    return true;
                }
                const open = this.loops.pop() as number;
                let count = this.readInt(false);
                if (count === null) count = 2;
                if (count < 1 || count > 255) {
                    this.error('range', start, ']');
                    count = Math.min(255, Math.max(1, count));
                }
                const end = this.emit(OP.LOOP_END, open, count, 0, 0, 0, 0, start);
                this.ops.set(open, 'a', end);
                this.ops.set(open, 'b', count);
                // the escapes of this loop point at its end
                for (let k = open + 1; k < end; k++) {
                    if (this.ops.code(k) === OP.LOOP_ESC && this.ops.a(k) === -1) this.ops.set(k, 'a', end);
                }
                return true;
            }
            case '/': {
                if (this.loops.length === 0) {
                    this.error('loop-unopened', start);
                    return true;
                }
                this.emit(OP.LOOP_ESC, -1, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'L':
                if (this.hasLoop) this.error('loop-point-twice', start);
                else {
                    this.hasLoop = true;
                    this.emit(OP.LOOP_POINT, 0, 0, 0, 0, 0, 0, start);
                }
                return true;
            case 'H': {
                const list = this.readList(3);
                if (list.length < 3 || list[0] < 0 || list[0] > 7 || list[1] < 0 || list[1] > 7 || list[2] < 0 || list[2] > 3) this.error('range', start, 'H');
                else if (this.kind !== 'fm') this.error('wrong-part', start, 'H');
                else this.emit(OP.HWLFO, list[0], list[1], list[2], 0, 0, 0, start);
                return true;
            }
            case 'M':
                this.softLfo(start);
                return true;
            case 'R':
                this.reverb(start);
                return true;
            case 'E': {
                const list = this.readList(6);
                if (list.length < 6 || list.some((n) => n < 0 || n > 255)) this.error('range', start, 'E');
                else if (this.kind !== 'ssg') this.error('wrong-part', start, 'E');
                else this.emit(OP.ENV, list[0], list[1], list[2], list[3], list[4], list[5], start);
                return true;
            }
            case 'P': {
                const n = this.readInt(false);
                if (n === null || n > 3) this.error('range', start, 'P');
                else if (this.kind !== 'ssg') this.error('wrong-part', start, 'P');
                else this.emit(OP.MIXER, n, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'w': {
                const n = this.readInt(false);
                if (n === null || n > 31) this.error('range', start, 'w');
                else if (this.kind !== 'ssg') this.error('wrong-part', start, 'w');
                else this.emit(OP.NOISE, n, 0, 0, 0, 0, 0, start);
                return true;
            }
            case 'y': {
                // `y reg,data`, or `yDM` `yTL` … (the slot forms, which are not played)
                if (/^[A-Z]/.test(t[this.i] ?? '')) {
                    const name = t.slice(this.i, this.i + 2);
                    this.i += 2;
                    this.unsupported(`y${name}`, start);
                    this.skipArgs();
                    return true;
                }
                const list = this.readList(2);
                if (list.length < 2 || list[0] < 0 || list[0] > 255 || list[1] < 0 || list[1] > 255) this.error('range', start, 'y');
                else this.emit(OP.REGWRITE, list[0], list[1], 0, 0, 0, 0, start);
                return true;
            }
            case '\\': {
                if (t[this.i] === '=') {
                    this.i++;
                    const list = this.readList(2);
                    if (list.length < 1 || list[0] < 0 || list[0] > 9 || (list.length > 1 && (list[1] < 0 || list[1] > 15))) this.error('range', start, '\\=');
                    else this.emit(OP.ECHO_SET, list[0], list.length > 1 ? list[1] : 0, 0, 0, 0, 0, start);
                    return true;
                }
                const len = this.readLength(start, true) as number;
                this.hasNotes = true;
                this.lastTimed = this.emit(OP.NOTE, 0, len, FLAG_ECHO, 0, 0, 0, start);
                return true;
            }
            case '!':
                this.emit(OP.END, 0, 0, 0, 0, 0, 0, start);
                return false;
            case ':':
                return false;
            case 'J': case 'S': case 's': case 'm':
                this.unsupported(c, start);
                this.skipArgs();
                return true;
            default:
                this.error('syntax', start, c);
                return true;
        }
    }

    private volume(start: number): void {
        if (this.kind === 'rhythm') {
            const list = this.readList(7);
            if (list.length === 0) {
                this.error('missing-number', start, 'v');
                return;
            }
            list.forEach((n, index) => {
                const max = index === 0 ? 63 : 31;
                if (n < 0 || n > max) this.error('range', start, 'v');
                else this.emit(OP.RHY_VOL, index, n, 0, 0, 0, 0, start);
            });
            return;
        }
        if (this.kind === 'adpcm') {
            // the K part's `v` is 0..255 and `vm` is its volume mode (not played)
            if (this.text[this.i] === 'm') {
                this.i++;
                this.unsupported('vm', start);
            }
            this.skipArgs();
            return;
        }
        const n = this.readInt(false);
        if (n === null) this.error('missing-number', start, 'v');
        else if (n > 15) this.error('range', start, 'v');
        else this.emit(OP.VOL, Math.max(0, Math.min(15, n + this.vOffset)), 0, 0, 0, 0, 0, start);
    }

    private tone(start: number): void {
        const t = this.text;
        if (t[this.i] === '"') {
            this.unsupported('@"..."', start);
            this.skipArgs();
            return;
        }
        const n = this.readInt(false);
        if (n === null) {
            this.error('missing-number', start, '@');
            return;
        }
        if (t[this.i] === '=') {
            // `@n1=n2,…`: the SSG's own tone table, which the reference lists as not implemented
            this.i++;
            this.unsupported('@n=', start);
            this.readList(8);
            return;
        }
        if (this.kind === 'adpcm') return;
        if (this.kind === 'rhythm') {
            if (n > 63) this.error('range', start, '@');
            else this.emit(OP.RHY_MASK, n, 0, 0, 0, 0, 0, start);
            return;
        }
        if (this.kind === 'ssg') {
            if (n > 15) {
                this.error('range', start, '@');
                return;
            }
            const preset = SSG_PRESETS[n];
            this.emit(OP.ENV, ...preset.env, start);
            this.emit(OP.MIXER, preset.mixer, 0, 0, 0, 0, 0, start);
            if (preset.lfo) this.emit(OP.LFO_SET, preset.lfo[0], preset.lfo[1], preset.lfo[2], preset.lfo[3], 0, 0, start);
            else this.emit(OP.LFO_OFF_PRESET, 0, 0, 0, 0, 0, 0, start);
            return;
        }
        if (n > 255) this.error('range', start, '@');
        else this.emit(OP.TONE, n, 0, 0, 0, 0, 0, start);
    }

    private softLfo(start: number): void {
        const t = this.text;
        const sub = t[this.i];
        if (sub === 'T') {
            this.i++;
            this.unsupported('MT', start);
            this.skipArgs();
            return;
        }
        if (sub === 'F' || sub === 'W' || sub === 'C' || sub === 'L' || sub === 'D') {
            this.i++;
            const n = this.readInt(sub !== 'F' && sub !== 'W' && sub !== 'C');
            if (n === null) {
                this.error('missing-number', start, `M${sub}`);
                return;
            }
            if (sub === 'F') this.emit(OP.LFO_ON, n !== 0 ? 1 : 0, 0, 0, 0, 0, 0, start);
            else if (sub === 'W') this.emit(OP.LFO_DELAY, Math.min(65535, Math.max(0, n)), 0, 0, 0, 0, 0, start);
            else if (sub === 'C') this.emit(OP.LFO_CLOCK, Math.min(65535, Math.max(0, n)), 0, 0, 0, 0, 0, start);
            else if (sub === 'L') this.emit(OP.LFO_AMP, Math.max(-32768, Math.min(32767, n)), 0, 0, 0, 0, 0, start);
            else this.emit(OP.LFO_STEPS, Math.max(-32768, Math.min(32767, n)), 0, 0, 0, 0, 0, start);
            return;
        }
        const list = this.readList(4);
        if (list.length < 4) this.error('range', start, 'M');
        else this.emit(OP.LFO_SET, Math.min(65535, Math.max(0, list[0])), Math.min(65535, Math.max(0, list[1])), Math.max(-32768, Math.min(32767, list[2])), Math.max(-32768, Math.min(32767, list[3])), 0, 0, start);
    }

    private reverb(start: number): void {
        const t = this.text;
        if (t[this.i] === 'F') {
            this.i++;
            const n = this.readInt(false);
            if (n === null) this.error('missing-number', start, 'RF');
            else this.emit(OP.REVERB_ON, n !== 0 ? 1 : 0, 0, 0, 0, 0, 0, start);
            return;
        }
        if (t[this.i] === 'm') {
            this.i++;
            const n = this.readInt(false);
            if (n === null || n > 1) this.error('range', start, 'Rm');
            else this.emit(OP.REVERB_MODE, n, 0, 0, 0, 0, 0, start);
            return;
        }
        const n = this.readInt();
        if (n === null) this.error('missing-number', start, 'R');
        else this.emit(OP.REVERB, Math.max(-255, Math.min(255, n)), 0, 0, 0, 0, 0, start);
    }

    /** `{c2b}`: from a note to a note over a length. A length may follow either note or the brace. Octave marks inside move the end. */
    private portamento(start: number): void {
        const t = this.text;
        const readNote = (): { semitone: number; len: number | null } | null => {
            this.skipWs();
            const letter = t[this.i];
            if (letter === undefined || !(letter in NOTE_SEMITONE)) return null;
            this.i++;
            const semitone = NOTE_SEMITONE[letter] + this.readAccidentals();
            return { semitone, len: this.readLength(start, false) };
        };
        const shifts = (): number => {
            let n = 0;
            for (;;) {
                this.skipWs();
                if (t[this.i] === '>') n += this.invert ? -1 : 1;
                else if (t[this.i] === '<') n += this.invert ? 1 : -1;
                else return n;
                this.i++;
            }
        };
        const before = shifts();
        const first = readNote();
        const between = shifts();
        const second = first ? readNote() : null;
        this.skipWs();
        if (!first || !second || t[this.i] !== '}') {
            this.error('porta-form', start);
            // drop to the closing brace
            const end = t.indexOf('}', this.i);
            this.i = end < 0 ? t.length : end + 1;
            return;
        }
        this.i++;
        const after = this.readLength(start, false);
        const len = after ?? first.len ?? second.len ?? this.lenDefault;
        for (let k = 0; k < Math.abs(before); k++) this.emit(before > 0 ? OP.OCT_UP : OP.OCT_DOWN, 0, 0, 0, 0, 0, 0, start);
        this.hasNotes = true;
        this.lastTimed = this.emit(OP.PORTA, first.semitone, len, 0, second.semitone + 12 * between - first.semitone, 0, 0, start);
        for (let k = 0; k < Math.abs(between); k++) this.emit(between > 0 ? OP.OCT_UP : OP.OCT_DOWN, 0, 0, 0, 0, 0, 0, start);
    }
}

class LimitReached extends Error {}

/**
 * Compiles a `.muc` file. Throws MucFormatError for a file that is not MML at all (too large; no part line). Everything else that is wrong is
 * a diagnostic, and what can be played is still a program.
 */
export function compileMuc(bytes: Uint8Array): MucProgram {
    if (bytes.length === 0) throw new MucFormatError('size', 'empty');
    if (bytes.length > MUC_SONG_MAX) throw new MucFormatError('size', `${bytes.length} bytes`);
    const decoded = decodeMuc(bytes);
    const diag = new Diagnostics();
    if (decoded.controlLines.length > 0) diag.add('warning', posOf(decoded.controlLines[0], 0), 'control-chars');
    if (decoded.longLines.length > 0) diag.add('warning', posOf(decoded.longLines[0], 0), 'line-long');
    if (decoded.truncated) diag.add('warning', 0, 'lines-limit');
    const scan = scanLines(decoded, diag);
    if (scan.segments.every((segments) => segments.length === 0)) throw new MucFormatError('format', 'no part line');

    const expandBudget = { left: MAX_EXPANDED_TOTAL };
    const opBudget = { left: MAX_OPS_TOTAL };
    const parts: (MucPartProgram | null)[] = MUC_PARTS.map((spec, index) => {
        const segments = scan.segments[index];
        if (segments.length === 0) return null;
        const expanded = expandPart(segments, scan.macros, expandBudget, diag);
        const parsed = new PartParser(spec.kind, expanded, scan.invert, diag, opBudget).parse();
        if (spec.kind === 'adpcm' && parsed.hasNotes) diag.add('unsupported', posOf(segments[0].line, segments[0].col), 'adpcm-part');
        return { kind: spec.kind, letter: spec.letter, ops: parsed.ops, hasLoop: parsed.hasLoop, hasNotes: parsed.hasNotes };
    });
    // a tone number the song uses and the file does not define (the reference reads those from a voice file, which this engine does not read)
    const missing = new Set<number>();
    for (const part of parts) {
        if (!part || part.kind !== 'fm') continue;
        for (let i = 0; i < part.ops.length; i++) {
            if (part.ops.code(i) !== OP.TONE) continue;
            const number = part.ops.a(i);
            if (scan.tones.has(number) || missing.has(number)) continue;
            missing.add(number);
            diag.add('warning', part.ops.pos(i), 'tone-undefined', String(number));
        }
    }
    return { tags: scan.tags, tones: scan.tones, parts, diags: diag.list, diagsDropped: diag.dropped, encoding: decoded.encoding, lines: decoded.lines.length };
}

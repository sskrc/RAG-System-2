/* A fuzz of the MUCOM88 MML engine's compiler and sequencer, made of the structure of the language and not of random bytes. A case is a file built from
   the tokens of the MML (notes, lengths, loops, macros, tones, tags, parts) with the mistakes a stranger makes, or one of the songs of
   scripts/fm-audio/muc-test/songs broken a token at a time (a token dropped, doubled, swapped, replaced by another, a stretch repeated, a number made
   huge or negative, a bracket left open, the file cut). For each case, whatever it is:

   - the compiler either gives a program or refuses the file as MucFormatError, and throws nothing else;
   - the sequencer runs the program for a bounded number of ticks without throwing, within the budgets of mucPlayer.ts: a tick makes at most WRITES_PER_TICK writes,
     every register is one of the chip's 0..0x1ff and every value a byte, the tick's length is 16 to 4096 frames, and the loop count and the state are numbers;
   - the time it takes is bounded (a case that takes seconds is a hang the budgets did not stop);
   - what the page would show of it (the song's text, the diagnostics) can be made.
   Each of the seeds runs more than 800 cases; a few hundred more go through the real chip (the WASM, when it is built). A count of 0 failures is a floor on the
   cases run and not a proof that no case fails. */

import { describe, expect, it } from 'vitest';
import { compileMuc, MucFormatError, OP } from '../mucCompile';
import { diagnosticLines } from '../mucCore';
import { MucPlayer, WRITES_PER_TICK } from '../mucPlayer';
import { diagnosticText, mucSongText } from '../mucView';
import { BUILT, newCore, rhythmRom, SINE_TONE, songBytes, songNames, textBytes } from './mucTestSupport';

function prng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Random = () => number;
const pick = <T>(r: Random, items: readonly T[]): T => items[Math.floor(r() * items.length)];
const int = (r: Random, low: number, high: number): number => low + Math.floor(r() * (high - low + 1));

const NUMBERS = ['0', '1', '2', '3', '4', '8', '15', '16', '31', '63', '127', '128', '255', '256', '999', '32767', '32768', '65535', '65536', '99999999999', '-1', '-128', '-32769', '$7f', '$ffff', '$', '+', '-'];
const NOTES = ['c', 'd', 'e', 'f', 'g', 'a', 'b', 'r', 'c+', 'd-', 'e++', 'b--'];

/** A token of MML, a good one or a mistake. */
function token(r: Random): string {
    const n = () => pick(r, NUMBERS);
    switch (int(r, 0, 40)) {
        case 0: case 1: case 2: case 3: case 4: case 5: return pick(r, NOTES) + (r() < 0.6 ? n() : '') + (r() < 0.15 ? '.' : '') + (r() < 0.1 ? `^${n()}` : '') + (r() < 0.1 ? '&' : '');
        case 6: return `${pick(r, NOTES)}%${n()}`;
        case 7: return `o${n()}`;
        case 8: return pick(r, ['<', '>', '<<', '>>>']);
        case 9: return `v${n()}`;
        case 10: return `v${n()},${n()},${n()},${n()},${n()},${n()},${n()}`;
        case 11: return `l${n()}`;
        case 12: return `l%${n()}`;
        case 13: return `t${n()}`;
        case 14: return `T${n()}`;
        case 15: return `C${n()}`;
        case 16: return `@${n()}`;
        case 17: return `@"${pick(r, ['x', '', 'name;', '"'])}"`;
        case 18: return `q${n()}`;
        case 19: return `p${n()}`;
        case 20: return `D${pick(r, ['', '+', '-'])}${n()}`;
        case 21: return `K${n()}`;
        case 22: return pick(r, ['[', '[[', '[[[[', ']', ']]', `]${n()}`, '/', '[/]', `[${pick(r, NOTES)}]${n()}`]);
        case 23: return `*${n()}`;
        case 24: return pick(r, ['L', '!', ':', 'J', '|', ' ', '  ', '\t']);
        case 25: return `M${n()},${n()},${n()},${n()}`;
        case 26: return pick(r, ['MF', 'MW', 'MC', 'ML', 'MD', 'MT']) + n();
        case 27: return `H${n()},${n()},${n()}`;
        case 28: return `R${n()}`;
        case 29: return pick(r, ['RF', 'Rm']) + n();
        case 30: return `E${n()},${n()},${n()},${n()},${n()},${n()}`;
        case 31: return `P${n()}`;
        case 32: return `w${n()}`;
        case 33: return `y${n()},${n()}`;
        case 34: return pick(r, ['yDM', 'yTL', 'yKA', 'ySE']) + `,${n()},${n()}`;
        case 35: return pick(r, ['\\=1,3', '\\=9,15', '\\=0', '\\', '\\8', '¥']);
        case 36: return `{${pick(r, NOTES)}${r() < 0.5 ? n() : ''}${pick(r, ['', '<', '>'])}${pick(r, NOTES)}}${r() < 0.5 ? n() : ''}`;
        case 37: return pick(r, ['s', 'S', 'm', 'V', 'k']) + n();
        case 38: return `^${n()}`;
        case 39: return pick(r, ['&', '%', ',', ';', '"', '{', '}', '(', ')', '=', '#', '\u0001', 'z', 'Z', '日本', '\u0000']);
        default: return pick(r, NOTES);
    }
}

function toneBlock(r: Random): string {
    const number = () => (r() < 0.8 ? String(int(r, 0, 40)) : pick(r, NUMBERS));
    const row = () => Array.from({ length: 9 }, () => (r() < 0.9 ? String(int(r, 0, 31)) : pick(r, NUMBERS))).join(',');
    switch (int(r, 0, 5)) {
        case 0: return `@${number()}:{\n ${int(r, 0, 7)},${int(r, 0, 7)}\n ${row()}\n ${row()}\n ${row()}\n ${row()} }`;
        case 1: return `@${number()}\n ${int(r, 0, 7)},${int(r, 0, 7)}\n ${row()}\n ${row()}\n ${row()}\n ${row()}`;
        case 2: return `@%${number()}\n ${Array.from({ length: 25 }, () => `$${int(r, 0, 255).toString(16)}`).join(',')}`;
        case 3: return `@${number()}:{ ${row()}`;
        case 4: return `@${number()}:{\n ${row()} }`;
        default: return `@${number()}:{ ${Array.from({ length: int(r, 0, 80) }, () => pick(r, NUMBERS)).join(' ')} }`;
    }
}

const PARTS = 'ABCDEFGHIJK';

/** A file made of the language's pieces. */
function generated(r: Random): string {
    const lines: string[] = [];
    if (r() < 0.7) lines.push(`#title ${pick(r, ['x', 'a title', '', 'long '.repeat(300)])}`);
    if (r() < 0.4) lines.push(`#${pick(r, ['composer', 'comment', 'invert', 'driver', 'voice', 'pcm', 'memo'])} ${pick(r, ['on', 'mucomDotNET', 'a b', ''])}`);
    for (let i = int(r, 0, 4); i > 0; i--) lines.push(toneBlock(r));
    for (let i = int(r, 0, 6); i > 0; i--) lines.push(`#${r() < 0.5 ? ' ' : ''}*${int(r, 0, 12)}{${Array.from({ length: int(r, 0, 8) }, () => token(r)).join(' ')}${r() < 0.9 ? '}' : ''}`);
    const parts = int(r, 1, 11);
    for (let i = 0; i < parts; i++) {
        const letters = r() < 0.15 ? PARTS.slice(0, int(r, 1, 11)) : pick(r, PARTS.split(''));
        const body = Array.from({ length: int(r, 1, 60) }, () => token(r)).join(r() < 0.7 ? '' : ' ');
        lines.push(`${letters} ${r() < 0.5 ? `t${int(r, 120, 230)} @${int(r, 0, 3)} ` : ''}${body}${r() < 0.2 ? ` ; ${token(r)}` : ''}`);
    }
    return lines.join(r() < 0.9 ? '\n' : '\r\n');
}

/** Splits a text into the tokens of the language: a letter and its arguments, a bracket, a space, a line. */
function tokensOf(text: string): string[] {
    return text.match(/@"[^"\n]*"|\\=?\d*(?:,\d+)?|[A-Za-z%][A-Za-z]?[-+]?\$?[0-9a-fA-F]*(?:,[-+]?\$?[0-9a-fA-F]+)*|\s+|[\s\S]/g) ?? [];
}

/** Breaks a file a token at a time. */
function broken(r: Random, source: string): string {
    const tokens = tokensOf(source);
    for (let k = int(r, 1, 12); k > 0 && tokens.length > 0; k--) {
        const at = int(r, 0, tokens.length - 1);
        switch (int(r, 0, 9)) {
            case 0: tokens.splice(at, 1); break;
            case 1: tokens.splice(at, 0, tokens[at]); break;
            case 2: { const other = int(r, 0, tokens.length - 1); [tokens[at], tokens[other]] = [tokens[other], tokens[at]]; break; }
            case 3: tokens[at] = token(r); break;
            case 4: tokens.splice(at, 0, token(r)); break;
            case 5: { const length = int(r, 1, 30); tokens.splice(at, 0, ...Array.from({ length: int(r, 1, 6) }, () => tokens.slice(at, at + length)).flat()); break; }
            case 6: tokens[at] = /\d/.test(tokens[at]) ? pick(r, NUMBERS) : tokens[at]; break;
            case 7: tokens.splice(at, 0, pick(r, ['[', '[[[', '{', '*1', '*0', '\\=3,2'])); break;
            case 8: if (r() < 0.2) tokens.length = at; break;
            default: tokens[at] = pick(r, ['\n', ' ', ';', '#', '}', '@']);
        }
    }
    return tokens.join('');
}

interface Outcome {
    refused: boolean;
    keyOns: number;
}

/** One case, whatever it is. */
function run(bytes: Uint8Array): Outcome {
    let program;
    try {
        program = compileMuc(bytes);
    } catch (error) {
        if (error instanceof MucFormatError) return { refused: true, keyOns: 0 };
        throw error;
    }
    // what the page would make of it
    const lines = diagnosticLines(program);
    for (const line of lines) expect(typeof diagnosticText(line, (key) => key)).toBe('string');
    mucSongText({ text: [new Uint8Array(0), new Uint8Array(0), new Uint8Array(0), new Uint8Array(0), ...lines], tones: [], companions: [] }, (key) => key);
    let writesNow = 0;
    let keyOns = 0;
    const player = new MucPlayer(program, {
        write: (reg, val) => {
            writesNow++;
            if (!(reg >= 0 && reg <= 0x1ff) || !(val >= 0 && val <= 255) || !Number.isInteger(reg) || !Number.isInteger(val)) throw new Error(`write ${reg}=${val}`);
            if (reg === 0x28 && (val & 0xf0) === 0xf0) keyOns++;
        },
    });
    player.start();
    for (let tick = 0; tick < 3000 && !player.ended; tick++) {
        writesNow = 0;
        player.runTick();
        if (writesNow > WRITES_PER_TICK) throw new Error(`${writesNow} writes in a tick`);
        if (!(player.period >= 16 && player.period <= 4096)) throw new Error(`period ${player.period}`);
    }
    if (!(player.loops >= 0) || !Number.isFinite(player.frame)) throw new Error('loops or frame');
    for (let i = 0; i < 11; i++) {
        const snap = player.snapshotOf(i);
        if (snap && !Number.isFinite(snap.key + snap.volume + snap.chipVolume + snap.chipPeriod + snap.detune)) throw new Error('state');
    }
    // the operations never point out of the part: a loop's start has its end after it and a count, and a way out points at an end
    for (const part of program.parts) {
        if (!part) continue;
        for (let i = 0; i < part.ops.length; i++) {
            const code = part.ops.code(i);
            if (code === OP.LOOP_START) {
                const end = part.ops.a(i);
                if (!(end > i && end < part.ops.length && part.ops.code(end) === OP.LOOP_END && part.ops.b(i) >= 1 && part.ops.b(i) <= 255)) throw new Error(`loop start ${i} -> ${end}`);
            }
            if (code === OP.LOOP_ESC) {
                const end = part.ops.a(i);
                if (!(end > i && end < part.ops.length && part.ops.code(end) === OP.LOOP_END)) throw new Error(`loop way out ${i} -> ${end}`);
            }
        }
    }
    return { refused: false, keyOns };
}

const SEEDS = [11, 2203, 31337, 424242, 9000001, 77];
const CASES = 840;

describe('fuzz of the compiler and the sequencer (structure-aware, no chip)', () => {
    for (const seed of SEEDS) {
        it(`seed ${seed}: ${CASES} cases, a third built from the language and the rest from the songs broken a token at a time`, () => {
            const r = prng(seed);
            const sources = songNames().map((name) => new TextDecoder('utf-8').decode(songBytes(name)));
            let played = 0;
            let refused = 0;
            const started = Date.now();
            let slowest = 0;
            for (let i = 0; i < CASES; i++) {
                const text = i % 3 === 0 ? generated(r) : broken(r, `${SINE_TONE}${pick(r, sources)}`);
                const caseStarted = Date.now();
                const outcome = run(textBytes(text));
                slowest = Math.max(slowest, Date.now() - caseStarted);
                if (outcome.refused) refused++;
                else if (outcome.keyOns > 0) played++;
            }
            // the cases reach the sequencer and its notes: most are not refused, and many play
            expect(refused).toBeLessThan(CASES / 2);
            expect(played).toBeGreaterThan(CASES / 4);
            expect(slowest).toBeLessThan(3000);
            expect(Date.now() - started).toBeLessThan(120000);
        }, 180000);
    }

    it('the songs themselves, cut at every length of their first 600 bytes and with each byte of their first 200 changed', () => {
        for (const name of songNames()) {
            const bytes = songBytes(name);
            for (let cut = 0; cut <= Math.min(bytes.length, 600); cut += 3) run(bytes.subarray(0, cut));
            for (let at = 0; at < Math.min(bytes.length, 200); at += 2) {
                const copy = bytes.slice();
                copy[at] = copy[at] ^ 0xff;
                run(copy);
            }
        }
    });
});

describe.skipIf(!BUILT)('fuzz through the real chip', () => {
    it.each([5, 6, 7])('seed %i: 300 cases rendered and skipped through the WASM, which does not throw, hang or run out of time', async (seed) => {
        const r = prng(seed * 977);
        const core = await newCore();
        core.load(songBytes('single.muc'), [], rhythmRom());
        const sources = songNames().map((name) => new TextDecoder('utf-8').decode(songBytes(name)));
        let loaded = 0;
        const started = Date.now();
        for (let i = 0; i < 300; i++) {
            const text = i % 2 === 0 ? generated(r) : broken(r, `${SINE_TONE}${pick(r, sources)}`);
            try {
                core.load(textBytes(text), [], undefined);
            } catch (error) {
                expect(error instanceof Error && error.name).toBe('FmEngineError');
                continue;
            }
            loaded++;
            const measure = core.measure(2, 3000);
            expect(['loops', 'ended', 'budget']).toContain(measure.result);
            core.render(4096);
            core.skip(int(r, 1, 60000));
            core.render(int(r, 1, 4096));
            core.state();
        }
        expect(loaded).toBeGreaterThan(150);
        expect(Date.now() - started).toBeLessThan(120000);
    }, 180000);
});

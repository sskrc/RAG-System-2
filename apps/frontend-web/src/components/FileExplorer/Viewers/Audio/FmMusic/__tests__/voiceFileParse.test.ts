import { describe, expect, it } from 'vitest';
import type { FmFourOpTone } from '../fmView';
import { tonesToOpmFile } from '../fmToneFormats';
import { envelopeShape } from '../voiceFileEnvelope';
import { isHiddenCharacter, NAME_MAX, OPM_LINE_MAX, OPM_VOICES_MAX, parseVoiceFile, type VoiceFile, type VoiceFileVoice } from '../voiceFileParse';
import { looksLikeDmp, looksLikeTfi, looksLikeY12, OPM_FILE_MAX, type VoiceFileFormat } from '../voiceFileSniff';
import { dmpFile, dmpV10, dmpV9, opmFile, opmText, opmVoice, tfiFile, y12File } from './voiceFileFixtures';

const ok = (format: VoiceFileFormat, bytes: Uint8Array): VoiceFile => {
    const result = parseVoiceFile(format, bytes);
    if (!result.ok) throw new Error(`refused: ${result.reason}`);
    return result.file;
};
const only = (file: VoiceFile): VoiceFileVoice => file.voices[0];
const fieldsOf = (op: VoiceFileVoice['ops'][number]) => [op.ar, op.d1r, op.d2r, op.rr, op.d1l, op.tl, op.ks, op.mul, op.dt, op.dt2, op.am, op.ssg];

describe('.tfi', () => {
    it('reads the layout operator by operator (MUL DT TL RS AR D1R D2R RR D1L SSG-EG)', () => {
        const voice = only(ok('tfi', tfiFile()));
        expect([voice.alg, voice.fb]).toEqual([4, 5]);
        expect(voice.ops.map((op) => op.label)).toEqual(['OP1', 'OP2', 'OP3', 'OP4']);
        // operator 1: mul 1, dt 3 (none), tl 30, rs 1, ar 31, d1r 8, d2r 2, rr 6, d1l 4, ssg 8
        expect(fieldsOf(voice.ops[0])).toEqual([31, 8, 2, 6, 4, 30, 1, 1, 0, null, 0, 8]);
        expect(voice.ops[1].mul).toBe(2);
        expect(voice.ops[1].dt).toBe(1);
        expect(voice.warnings).toEqual([]);
    });

    it('refuses a file of another length or layout, with the reason', () => {
        expect(parseVoiceFile('tfi', new Uint8Array(41))).toEqual({ ok: false, reason: 'size' });
        expect(parseVoiceFile('tfi', new Uint8Array(42).fill(200))).toEqual({ ok: false, reason: 'format' });
    });
});

describe('.y12', () => {
    it('reads the YM2612\'s registers (DT/MUL, TL, RS/AR, AM/D1R, D2R, SL/RR, SSG-EG) and names the blocks by their place', () => {
        const file = ok('y12', y12File());
        const voice = only(file);
        expect(file.operatorsNumbered).toBe(false);
        expect(voice.ops.map((op) => op.label)).toEqual(['#1', '#2', '#3', '#4']);
        // block 1: 0x31 = dt 3 mul 1; tl 30; 0x5f = rs 1 ar 31; 0x88 = am 1 d1r 8; d2r 2; 0x46 = d1l 4 rr 6
        expect(fieldsOf(voice.ops[0])).toEqual([31, 8, 2, 6, 4, 30, 1, 1, 3, null, 1, 0]);
        // the register's detune 5 to 7 are the negative ones
        const negative = y12File();
        negative[0] = 0x51;
        expect(only(ok('y12', negative)).ops[0].dt).toBe(-1);
        expect([voice.alg, voice.fb]).toEqual([4, 5]);
    });
});

describe('.dmp', () => {
    it('reads versions 11, 10 and 9 the same way, and the YM2151\'s DT2', () => {
        for (const bytes of [dmpFile(), dmpV10(), dmpV9()]) {
            const file = ok('dmp', bytes);
            const voice = only(file);
            expect(file.chip).toBe('YM2612');
            expect([voice.pms, voice.fb, voice.alg, voice.ams]).toEqual([3, 5, 4, 2]);
            // operator 1: mult 1 tl 40 ar 31 dr 10 sl 4 rr 7 am 0 rs 1 dt 3 d2r 2 ssg 0
            expect(fieldsOf(voice.ops[0])).toEqual([31, 10, 2, 7, 4, 40, 1, 1, 0, null, 0, 0]);
            expect(voice.ops[3].ssg).toBe(12);
        }
        const arcade = ok('dmp', dmpFile(8));
        expect(arcade.chip).toBe('YM2151');
        expect(only(arcade).ops.map((op) => op.dt2)).toEqual([2, 2, 2, 2]);
    });

    it('says why it takes no other preset: another system\'s or a macro instrument is unsupported, any other file is not a preset', () => {
        const macro = dmpFile();
        macro[2] = 0;
        expect(parseVoiceFile('dmp', macro)).toEqual({ ok: false, reason: 'unsupported' });
        expect(parseVoiceFile('dmp', Uint8Array.from('MDMP\x93\xa7\x00\x00', (c) => c.charCodeAt(0)))).toEqual({ ok: false, reason: 'format' });
        expect(parseVoiceFile('dmp', new Uint8Array(500))).toEqual({ ok: false, reason: 'size' });
    });
});

describe('.opm', () => {
    it('reads the voices of a bank by their lines, M1 C1 M2 C2 as OP1 to OP4', () => {
        const file = ok('opm', opmFile(3));
        expect(file.voices.map((voice) => voice.name)).toEqual(['Voice 0', 'Voice 1', 'Voice 2']);
        const voice = file.voices[0];
        expect([voice.alg, voice.fb, voice.ams, voice.pms]).toEqual([4, 5, 0, 0]);
        expect(voice.channel).toEqual({ pan: 64, slot: 120, noise: 0 });
        expect(voice.ops.map((op) => op.label)).toEqual(['M1', 'C1', 'M2', 'C2']);
        // C1: AR 31 D1R 5 D2R 2 RR 7 D1L 4 TL 0 KS 1 MUL 2 DT1 3 DT2 0 AM 1
        expect(fieldsOf(voice.ops[1])).toEqual([31, 5, 2, 7, 4, 0, 1, 2, 3, 0, 1, null]);
        // DT1 of the register: 2 is +2
        expect(voice.ops[2].dt).toBe(2);
        expect(voice.warnings).toEqual([]);
        expect(file.problems).toEqual([]);
    });

    it('reads what the screen\'s own writer writes (the VOPM text of fmToneFormats.ts)', () => {
        const tone = (n: number): FmFourOpTone => ({
            alg: n % 8, fb: (n + 1) % 8, ams: n % 4, pms: (n * 3) % 8,
            ops: [0, 1, 2, 3].map((i) => ({ ar: 31 - i, dr: 10 + i, sr: i, rr: 15 - i, sl: i + 1, tl: 100 - i * 20, ks: i % 4, ml: i + n, dt: i % 8, dt2: i % 4, am: i & 1 })),
        } as unknown as FmFourOpTone);
        const text = tonesToOpmFile([{ tone: tone(1), name: 'One' }, { tone: tone(2), name: 'Two' }]);
        const file = ok('opm', new TextEncoder().encode(text));
        expect(file.voices.map((voice) => voice.name)).toEqual(['One', 'Two']);
        const two = file.voices[1];
        expect([two.alg, two.fb, two.ams, two.pms]).toEqual([2, 3, 2, 6]);
        expect(fieldsOf(two.ops[2])).toEqual([29, 12, 2, 13, 3, 60, 2, 4, 2, 2, 0, null]);
        expect(file.problems).toEqual([]);
    });

    it('brings a field out of range into it and says which', () => {
        const lines = opmVoice(0, 'Loud');
        lines[3] = 'M1: 99 5 0 7 4 200 1 1 3 0 0';
        const voice = ok('opm', opmText(lines)).voices[0];
        expect(voice.ops[0].ar).toBe(31);
        expect(voice.ops[0].tl).toBe(127);
        expect(voice.warnings.map((w) => w.field)).toEqual(['M1 AR', 'M1 TL']);
    });

    it('drops a voice that lacks a line, takes the later of a repeated line and skips the lines before the first voice', () => {
        const half = opmVoice(0, 'Half').filter((line) => !line.startsWith('C2:'));
        const repeated = opmVoice(1, 'Again');
        repeated.splice(3, 0, 'CH: 64 1 1 0 0 120 0');
        const file = ok('opm', opmText(['M1: 1 1 1 1 1 1 1 1 1 1 1', ...half, ...repeated]));
        expect(file.voices.map((voice) => voice.name)).toEqual(['Again']);
        expect(file.problems.map((problem) => problem.code).sort()).toEqual(['duplicateLine', 'incomplete', 'orphanLine']);
        expect(file.voices[0].alg).toBe(1);
    });

    it('reads a name as printable text: control characters and bidi marks are spaces, the length is bounded', () => {
        const lines = opmVoice(0, `A\u0007B\u202eC${'x'.repeat(200)}`);
        const [voice] = ok('opm', opmText(lines)).voices;
        expect(voice.name).toBe(`A B C${'x'.repeat(NAME_MAX - 5)}`);
        expect([...voice.name].some((c) => isHiddenCharacter(c.codePointAt(0)!))).toBe(false);
    });

    it('reads Shift_JIS names, and a number that is not a number is a field out of range', () => {
        const head = new TextEncoder().encode('@:0 ');
        const name = Uint8Array.from([0x83, 0x58, 0x83, 0x5e, 0x83, 0x93]);
        const tail = new TextEncoder().encode('\r\nLFO: 0 0 0 0 0\r\nCH: 64 5 4 0 0 120 0\r\nM1: x 5 0 7 4 20 1 1 3 0 0\r\nC1: 1 1 1 1 1 1 1 1 1 1 1\r\nM2: 1 1 1 1 1 1 1 1 1 1 1\r\nC2: 1 1 1 1 1 1 1 1 1 1 1\r\n');
        const [voice] = ok('opm', Uint8Array.from([...head, ...name, ...tail])).voices;
        expect(voice.name).toBe('スタン');
        expect(voice.warnings).toEqual([{ field: 'M1 AR', value: -1, max: 31 }]);
    });

    it('stops at the voices it takes, cuts a long line, and refuses a file that is too large or has none', () => {
        const many = opmText(Array.from({ length: OPM_VOICES_MAX + 5 }, (_, i) => opmVoice(i, 'v')).flat());
        expect(many.length).toBeLessThan(OPM_FILE_MAX);
        const result = parseVoiceFile('opm', many);
        expect(result.ok && result.file.voices.length).toBe(OPM_VOICES_MAX);
        expect(result.ok && result.file.problems.map((problem) => problem.code)).toEqual(['tooManyVoices']);
        const long = opmVoice(0, 'y'.repeat(OPM_LINE_MAX + 50));
        const file = ok('opm', opmText(long));
        expect(file.problems.map((problem) => problem.code)).toEqual(['longLine']);
        expect(parseVoiceFile('opm', new Uint8Array(OPM_FILE_MAX + 1))).toEqual({ ok: false, reason: 'size' });
        expect(parseVoiceFile('opm', opmText(['// nothing here']))).toEqual({ ok: false, reason: 'empty' });
    });
});

// ---------------------------------------------------------------- the envelope

describe('envelopeShape', () => {
    it('is a rise, a fall to the sustain level, a second fall, the key off and the release, inside the unit square', () => {
        const shape = envelopeShape({ ar: 31, d1r: 10, d2r: 5, rr: 7, d1l: 8, tl: 0 });
        expect(shape.points).toHaveLength(5);
        expect(shape.points[0]).toEqual({ x: 0, y: 0 });
        expect(shape.points[1].y).toBe(1);
        expect(shape.points[2].y).toBeCloseTo(1 - 8 / 15);
        expect(shape.points[4].y).toBe(0);
        expect(shape.keyOff).toBeCloseTo(shape.points[3].x);
        expect(shape.points[1].x).toBeLessThan(0.1);
    });

    it('is quieter for a larger TL, flat where a rate is 0, and silent where the attack is 0', () => {
        expect(envelopeShape({ ar: 31, d1r: 0, d2r: 0, rr: 15, d1l: 5, tl: 127 }).points[1].y).toBe(0);
        const held = envelopeShape({ ar: 31, d1r: 0, d2r: 0, rr: 15, d1l: 5, tl: 0 });
        expect(held.points[2].y).toBe(1);
        expect(held.points[3].y).toBe(1);
        expect(envelopeShape({ ar: 0, d1r: 20, d2r: 20, rr: 15, d1l: 5, tl: 0 }).points.every((p) => p.y === 0)).toBe(true);
    });

    it('stays inside the unit square, and in order, for any numbers at all', () => {
        for (let seed = 1; seed <= 400; seed++) {
            const n = (k: number) => ((seed * 2654435761 + k * 40503) >>> 0) % 300 - 20;
            const shape = envelopeShape({ ar: n(1), d1r: n(2), d2r: n(3), rr: n(4), d1l: n(5), tl: n(6) });
            let x = 0;
            for (const point of shape.points) {
                expect(point.x).toBeGreaterThanOrEqual(x);
                expect(point.x).toBeLessThanOrEqual(1);
                expect(point.y).toBeGreaterThanOrEqual(0);
                expect(point.y).toBeLessThanOrEqual(1);
                x = point.x;
            }
            expect(shape.keyOff).toBeGreaterThanOrEqual(0);
            expect(shape.keyOff).toBeLessThanOrEqual(1);
        }
        expect(envelopeShape({ ar: NaN, d1r: Infinity, d2r: -1, rr: NaN, d1l: NaN, tl: NaN }).points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    });
});

// ---------------------------------------------------------------- hostile files

/** A small deterministic generator (mulberry32). */
const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const RANGES: Record<string, number> = { ar: 31, d1r: 31, d2r: 31, rr: 15, d1l: 15, tl: 127, ks: 3, mul: 15 };

function checkInvariants(file: VoiceFile): void {
    expect(file.voices.length).toBeGreaterThan(0);
    expect(file.voices.length).toBeLessThanOrEqual(OPM_VOICES_MAX);
    for (const voice of file.voices) {
        expect(voice.ops).toHaveLength(4);
        expect(voice.alg).toBeGreaterThanOrEqual(0);
        expect(voice.alg).toBeLessThanOrEqual(7);
        expect(voice.fb).toBeLessThanOrEqual(7);
        expect(voice.fb).toBeGreaterThanOrEqual(0);
        expect(voice.name.length).toBeLessThanOrEqual(NAME_MAX);
        expect([...voice.name].some((c) => isHiddenCharacter(c.codePointAt(0)!))).toBe(false);
        for (const op of voice.ops) {
            for (const [key, max] of Object.entries(RANGES)) {
                const value = (op as unknown as Record<string, number>)[key];
                expect(Number.isInteger(value) && value >= 0 && value <= max, `${op.label} ${key}=${value}`).toBe(true);
            }
            expect(op.dt).toBeGreaterThanOrEqual(-3);
            expect(op.dt).toBeLessThanOrEqual(4);
            expect([0, 1]).toContain(op.am);
            if (op.ssg !== null) expect(op.ssg >= 0 && op.ssg <= 15).toBe(true);
            if (op.dt2 !== null) expect(op.dt2 >= 0 && op.dt2 <= 3).toBe(true);
            const shape = envelopeShape(op);
            expect(shape.points.every((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)).toBe(true);
        }
    }
}

/** Bytes of a good file written over at random with the values that sit at the edges of a range (0, the maximum, one more, 127, 128, 255) or anything. */
function structuredBytes(base: Uint8Array, next: () => number): Uint8Array {
    const bytes = base.slice();
    const edits = 1 + Math.floor(next() * 8);
    const edge = [0, 1, 3, 7, 15, 16, 31, 32, 127, 128, 255];
    for (let i = 0; i < edits; i++) bytes[Math.floor(next() * bytes.length)] = next() < 0.7 ? edge[Math.floor(next() * edge.length)] : Math.floor(next() * 256);
    return bytes;
}

describe('hostile files', () => {
    const bases: [VoiceFileFormat, Uint8Array, (head: Uint8Array) => boolean][] = [
        ['tfi', tfiFile(), looksLikeTfi],
        ['y12', y12File(), looksLikeY12],
        ['dmp', dmpFile(), looksLikeDmp],
        ['dmp', dmpFile(8), looksLikeDmp],
        ['dmp', dmpV10(), looksLikeDmp],
    ];
    for (const [format, base, sniff] of bases) {
        for (const seed of [101, 202, 303]) {
            it(`${format} (${base[0]}, ${base.length} bytes), seed ${seed}: 900 damaged files are read inside the ranges or refused, and the sniff and the reader agree`, () => {
                const next = rng(seed);
                let taken = 0;
                for (let i = 0; i < 900; i++) {
                    const bytes = structuredBytes(base, next);
                    const result = parseVoiceFile(format, bytes);
                    // what the sniff takes is what the reader reads (the reader also refuses by size and kind, as the registry does after the sniff)
                    expect(result.ok, `${format} ${Array.from(bytes).join(',')}`).toBe(sniff(bytes));
                    if (result.ok) {
                        taken++;
                        checkInvariants(result.file);
                    }
                }
                expect(taken).toBeGreaterThan(50);
            });
        }
    }

    // a damaged file of any length, for the sniffs and the readers
    it('any length of any bytes never throws', () => {
        const next = rng(7);
        for (let i = 0; i < 900; i++) {
            const bytes = new Uint8Array(Math.floor(next() * 140));
            for (let k = 0; k < bytes.length; k++) bytes[k] = Math.floor(next() * 256);
            for (const format of ['tfi', 'y12', 'dmp', 'opm'] as const) {
                const result = parseVoiceFile(format, bytes);
                if (result.ok) checkInvariants(result.file);
            }
        }
    });

    for (const seed of [11, 22, 33]) {
        it(`.opm, seed ${seed}: 900 texts built of the format's lines, torn and with values at the edges, are read inside the ranges`, () => {
            const next = rng(seed);
            const values = ['0', '1', '3', '7', '15', '16', '31', '32', '127', '128', '255', '-1', '99999999999', 'x', '', '1.5', '+4'];
            const pick = () => values[Math.floor(next() * values.length)];
            let taken = 0;
            for (let i = 0; i < 900; i++) {
                const lines: string[] = [];
                const voices = 1 + Math.floor(next() * 3);
                for (let v = 0; v < voices; v++) {
                    const voice = opmVoice(v, `V${v}`).map((line) => {
                        if (next() < 0.1) return line.slice(0, Math.floor(next() * line.length));
                        if (next() < 0.5) return line;
                        const [tag, rest] = [line.slice(0, line.indexOf(':') + 1), line.slice(line.indexOf(':') + 1)];
                        return `${tag} ${rest.trim().split(/\s+/).map((word) => (next() < 0.25 ? pick() : word)).join(' ')}`;
                    });
                    if (next() < 0.15) voice.splice(Math.floor(next() * voice.length), 1);
                    if (next() < 0.1) voice.reverse();
                    lines.push(...voice);
                }
                const result = parseVoiceFile('opm', opmText(lines));
                if (result.ok) {
                    taken++;
                    checkInvariants(result.file);
                }
            }
            expect(taken).toBeGreaterThan(400);
        });
    }
});

import { describe, expect, it } from 'vitest';
import {
    compileMuc, MACRO_DEPTH, MAX_DIAGS, MAX_EXPANDED, MucFormatError, OP, FLAG_SLUR, SSG_PRESETS, timerBForTempo, type MucPartProgram, type MucProgram,
} from '../mucCompile';
import { MUC_LINE_MAX, MUC_SONG_MAX, decodeMuc, isMmlLine, looksLikeMuc, tagNameOf } from '../mucText';
import { songBytes, songNames, textBytes } from './mucTestSupport';

const compile = (text: string): MucProgram => compileMuc(textBytes(text));
const part = (program: MucProgram, letter: string): MucPartProgram => program.parts['ABCDEFGHIJK'.indexOf(letter)] as MucPartProgram;
/** The operations of a part as `code:a,b` strings (the fields that mean something to the test). */
const opsOf = (program: MucProgram, letter: string): string[] => {
    const ops = part(program, letter).ops;
    const names = Object.fromEntries(Object.entries(OP).map(([name, code]) => [code, name]));
    return Array.from({ length: ops.length }, (_, i) => `${names[ops.code(i)]}:${ops.a(i)},${ops.b(i)}`);
};
const diag = (program: MucProgram, code: string) => program.diags.filter((d) => d.code === code);
const unsupported = (program: MucProgram) => program.diags.filter((d) => d.kind === 'unsupported').map((d) => [d.line, d.col, d.arg ?? d.code]);

describe('the tags and the lines of a file', () => {
    it('reads the tags in any case, with or without a space after #, the first of each, and keeps the unknown ones', () => {
        const p = compile('#title First\n# Title Second\n#COMPOSER  Me \n#author A\n#comment hello world\n#unknownthing x y\n#invert on\nA c\n');
        expect(p.tags).toMatchObject({ title: 'First', composer: 'Me', author: 'A', comment: 'hello world', unknownthing: 'x y', invert: 'on' });
        // the first of a name is the tag, and stays what it is when it is empty; a tag is a tag wherever the line is (a macro's body too)
        const rules = compile('#title\n#title second\n#comment one\n#comment two\n#memo three\n#*1{ c\n#author inner\n d }\n#author outer\nA *1\n');
        expect(rules.tags).toMatchObject({ title: '', comment: 'one', memo: 'three', author: 'inner' });
        // a name the reference does not have is kept as information and is the comment of nothing
        expect(compile('#memo only\nA c\n').tags.comment).toBeUndefined();
        // blanks and tabs are trimmed and nothing else is
        expect(compile('#title \t spaced \t\nA c\n').tags.title).toBe('spaced');
        expect(compile('#title \u3000wide\u3000\nA c\n').tags.title).toBe('\u3000wide\u3000');
        // a name is ended by a blank or the end of the line: this is no tag
        expect(compile('#title\u3000wide\nA c\n').tags.title).toBeUndefined();
        expect(tagNameOf('#*1{c}')).toBeNull();
        expect(tagNameOf('#title')).toBe('title');
        expect(tagNameOf('#title x')).toBe('title');
        expect(tagNameOf('#t-itle x')).toBeNull();
    });

    it('takes a part line of one to eleven letters for each of them, joins the lines of a part, and drops a comment and a bar', () => {
        const p = compile('AB c ; a comment d\nA | d\n');
        expect(opsOf(p, 'A')).toEqual(['NOTE:0,32', 'NOTE:2,32']);
        expect(opsOf(p, 'B')).toEqual(['NOTE:0,32']);
        expect(p.parts[2]).toBeNull();
        expect(compile('ABCDEFGHIJK c\n').parts.every((x) => x !== null)).toBe(true);
        // twelve letters are not part letters
        expect(() => compile('ABCDEFGHIJKA c\n')).toThrow(MucFormatError);
    });

    it('reads Shift_JIS and UTF-8 (with a byte order mark), CR LF, and a 0x1a that ends the file', () => {
        for (const name of ['sjis.muc', 'utf8-bom.muc']) {
            const p = compileMuc(songBytes(name));
            expect(p.tags.title, name).toBe('日本語のタイトル');
            expect(p.tags.composer, name).toBe('作曲者');
            expect(part(p, 'A').ops.length, name).toBeGreaterThan(3);
            expect(p.diags.filter((d) => d.kind === 'error'), name).toEqual([]);
        }
        expect(compileMuc(songBytes('sjis.muc')).encoding).toBe('shift_jis');
        expect(compileMuc(songBytes('utf8-bom.muc')).encoding).toBe('utf-8');
        // a control character is a space, and is said
        const withControl = compile('A c\u0001d \u0000e\n');
        expect(opsOf(withControl, 'A')).toHaveLength(3);
        expect(diag(withControl, 'control-chars')).toHaveLength(1);
    });
});

describe('FM tone definitions', () => {
    it('reads Method 1 (braced, as the tone editor writes it; or the numbers after @n) with the operators in the diagrams\' order, and hex after $', () => {
        const braced = compile(`@3:{\n 5, 4\n 1,2,3,4,5,6,1,7,2\n 11,12,13,14,15,16,2,8,3\n $1f,$10,$0f,$0e,$0d,$7f,3,15,7\n 31, 0, 0, 0, 0, 0, 0, 0, 0,""}\nA c\n`);
        const tone = braced.tones.get(3)!;
        expect([tone.fb, tone.alg]).toEqual([5, 4]);
        expect(tone.ops.map((op) => [op.ar, op.dr, op.sr, op.rr, op.sl, op.tl, op.ks, op.ml, op.dt])).toEqual([
            [1, 2, 3, 4, 5, 6, 1, 7, 2], [11, 12, 13, 14, 15, 16, 2, 8, 3], [31, 16, 15, 14, 13, 127, 3, 15, 7], [31, 0, 0, 0, 0, 0, 0, 0, 0],
        ]);
        const plain = compile(`@3\n 5, 4 ; fb al\n 1,2,3,4,5,6,1,7,2\n 11,12,13,14,15,16,2,8,3\n 21,22,23,4,5,6,1,7,2\n 31, 0, 0, 0, 0, 0, 0, 0, 0\nA c\n`);
        expect(plain.tones.get(3)!.ops[2].ar).toBe(21);
        expect(plain.diags.filter((d) => d.kind === 'error')).toEqual([]);
    });

    it('reads Method 2 (@% and the 25 bytes of the registers, whose order is operators 1 3 2 4)', () => {
        const p = compile(`@%7\n $73,$54,$63,$44 ; DT/ML\n $1a,$19,$18,$17 ; TL\n $5f,$9f,$df,$1f ; KS/AR\n $80,$81,$82,$83 ; AMON/DR\n $01,$02,$03,$04 ; SR\n $f1,$e2,$d3,$c4 ; SL/RR\n $34 ; FB/AL\nA c\n`);
        const tone = p.tones.get(7)!;
        expect([tone.fb, tone.alg]).toEqual([6, 4]);
        // the registers' second group is operator 3 and their third is operator 2
        expect(tone.ops[0]).toMatchObject({ dt: 7, ml: 3, tl: 0x1a, ks: 1, ar: 31, am: 1, dr: 0, sr: 1, sl: 15, rr: 1 });
        expect(tone.ops[1]).toMatchObject({ dt: 6, ml: 3, tl: 0x18, ks: 3, ar: 31, am: 1, dr: 2, sr: 3, sl: 13, rr: 3 });
        expect(tone.ops[2]).toMatchObject({ dt: 5, ml: 4, tl: 0x19, ks: 2, ar: 31, dr: 1, sr: 2, sl: 14, rr: 2 });
        expect(tone.ops[3]).toMatchObject({ dt: 4, ml: 4, tl: 0x17, ks: 0, ar: 31, dr: 3, sr: 4, sl: 12, rr: 4 });
    });

    it('says a tone that has too few numbers or is not closed, clamps one out of range, and says the tones a song uses that the file does not have', () => {
        expect(diag(compile('@3:{ 1,2,3 }\nA c\n'), 'tone-count')).toHaveLength(1);
        expect(diag(compile('@3:{ 1,2,3\nA c\n'), 'tone-open')).toHaveLength(1);
        const wide = compile('@3:{ 9, 9\n 99,99,99,99,99,999,9,99,9\n 1,1,1,1,1,1,1,1,1\n 1,1,1,1,1,1,1,1,1\n 1,1,1,1,1,1,1,1,1 }\nA c\n');
        expect(diag(wide, 'tone-range')).toHaveLength(1);
        expect(wide.tones.get(3)!.ops[0]).toMatchObject({ ar: 31, dr: 31, sr: 31, rr: 15, sl: 15, tl: 127, ks: 3, ml: 15, dt: 7 });
        const undefinedTone = compile('A @5 c @5 d @6 e\n');
        expect(diag(undefinedTone, 'tone-undefined').map((d) => d.arg)).toEqual(['5', '6']);
    });
});

describe('notes, lengths and what is tied to them', () => {
    it('counts lengths in clocks of a whole note of C (128): a division, %clocks, dots, ties; and `l` and `C` change what a bare note is', () => {
        expect(opsOf(compile('A c4 d8 e16 f1 g%24 a4. b8..\n'), 'A')).toEqual(['NOTE:0,32', 'NOTE:2,16', 'NOTE:4,8', 'NOTE:5,128', 'NOTE:7,24', 'NOTE:9,48', 'NOTE:11,28']);
        expect(opsOf(compile('A l8 c d l%24 e l4. f r\n'), 'A')).toEqual(['NOTE:0,16', 'NOTE:2,16', 'NOTE:4,24', 'NOTE:5,48', 'REST:0,48']);
        expect(opsOf(compile('A C192 l4 c d8\n'), 'A')).toEqual(['NOTE:0,48', 'NOTE:2,24']);
        expect(opsOf(compile('A c4^8 ^%8 d ^16\n'), 'A')).toEqual(['NOTE:0,56', 'NOTE:2,40']);
        expect(opsOf(compile('A r4^4 r1\n'), 'A')).toEqual(['REST:0,64', 'REST:0,128']);
    });

    it('turns a flat and a sharp into a semitone, and the default length into one quarter', () => {
        expect(opsOf(compile('A c+ d- e++ f--\n'), 'A').map((s) => s.split(',')[0])).toEqual(['NOTE:1', 'NOTE:1', 'NOTE:6', 'NOTE:3']);
        expect(opsOf(compile('A c d\n'), 'A')).toEqual(['NOTE:0,32', 'NOTE:2,32']);
    });

    it('marks a slur on the note before it, and says a tie or a slur that follows nothing', () => {
        const p = compile('A c4&d4 r4 e&\n');
        const ops = part(p, 'A').ops;
        expect(ops.c(0) & FLAG_SLUR).toBe(FLAG_SLUR);
        expect(ops.c(1) & FLAG_SLUR).toBe(0);
        expect(ops.c(3) & FLAG_SLUR).toBe(FLAG_SLUR);
        expect(diag(compile('A ^4 c\n'), 'tie-alone')).toHaveLength(1);
        expect(diag(compile('A &c\n'), 'slur-alone')).toHaveLength(1);
        expect(diag(compile('A r4&\n'), 'slur-alone')).toHaveLength(1);
    });

    it('warns of a length the whole note does not divide into, and refuses one out of range', () => {
        const indivisible = compile('A c7\n');
        expect(diag(indivisible, 'length-indivisible')).toEqual([{ kind: 'warning', line: 1, col: 3, code: 'length-indivisible', arg: '7' }]);
        expect(opsOf(indivisible, 'A')).toEqual(['NOTE:0,18']);
        expect(diag(compile('A c0\n'), 'length-range')).toHaveLength(1);
        expect(diag(compile('A c129\n'), 'length-range')).toHaveLength(1);
        expect(diag(compile('A c%0\n'), 'length-range')).toHaveLength(1);
        expect(diag(compile('A c%70000\n'), 'length-range')).toHaveLength(1);
    });

    it('makes a portamento of the distance between its notes, and moves the octave by the marks inside', () => {
        const up = compile('A {c2b}\n');
        const ops = part(up, 'A').ops;
        expect([ops.code(0), ops.a(0), ops.b(0), ops.d(0)]).toEqual([OP.PORTA, 0, 64, 11]);
        expect(opsOf(compile('A {c<b}8\n'), 'A')).toEqual(['PORTA:0,16', 'OCT_DOWN:0,0']);
        expect(part(compile('A {c<b}8\n'), 'A').ops.d(0)).toBe(-1);
        expect(diag(compile('A {c}\n'), 'porta-form')).toHaveLength(1);
    });

    it('reads the commands between the notes into operations: tempo (t, and T by the clock), octave, volume with V and the relative steps, q, p, D, K, @', () => {
        const p = compile('A t180 T117 o5 > < v10 V2 v10 ) (3 q4 p2 D-5 D+3 K-12 k2 @4\n');
        expect(opsOf(p, 'A')).toEqual([
            'TEMPO:180,0', 'TEMPO:200,0', 'OCT_SET:5,0', 'OCT_UP:0,0', 'OCT_DOWN:0,0', 'VOL:10,0', 'VOL:12,0', 'VOL_REL:1,0', 'VOL_REL:-3,0', 'GATE:4,0', 'PAN:2,0',
            'DETUNE:-5,0', 'DETUNE:3,1', 'TRANSPOSE:-12,0', 'TRANSPOSE:2,1', 'TONE:4,0',
        ]);
        expect(timerBForTempo(117, 128)).toBe(200);
        expect(timerBForTempo(1, 128)).toBe(0);
        expect(timerBForTempo(9999, 128)).toBe(255);
        // #invert swaps the two directions of the octave and of the volume
        expect(opsOf(compile('#invert on\nA > < ) (\n'), 'A')).toEqual(['OCT_DOWN:0,0', 'OCT_UP:0,0', 'VOL_REL:-1,0', 'VOL_REL:1,0']);
    });

    it('reads the SSG\'s presets as the reference lists them, E, the mixer, the noise; the rhythm\'s mask, volumes and pans; and the LFOs, the reverb, the echo and y', () => {
        const ssg = compile('D @6 E1,2,3,4,5,6 P3 w9\n');
        expect(opsOf(ssg, 'D')).toEqual([`ENV:${SSG_PRESETS[6].env[0]},${SSG_PRESETS[6].env[1]}`, 'MIXER:1,0', 'LFO_SET:16,1', 'ENV:1,2', 'MIXER:3,0', 'NOISE:9,0']);
        expect(SSG_PRESETS).toHaveLength(16);
        expect(opsOf(compile('D @0 @9\n'), 'D')).toEqual(['ENV:255,255', 'MIXER:1,0', 'LFO_OFF_PRESET:0,0', 'ENV:255,255', 'MIXER:2,0', 'LFO_OFF_PRESET:0,0']);
        expect(opsOf(compile('G @11 v63,31,1 p$12 p2\n'), 'G')).toEqual(['RHY_MASK:11,0', 'RHY_VOL:0,63', 'RHY_VOL:1,31', 'RHY_VOL:2,1', 'RHY_PAN:2,1', 'RHY_PAN:2,0']);
        expect(opsOf(compile('A M10,2,6,4 MF0 MW3 MC2 ML-5 MD7 H3,2,1 R-4 RF1 Rm1 \\=2,3 \\ y16,2\n'), 'A')).toEqual([
            'LFO_SET:10,2', 'LFO_ON:0,0', 'LFO_DELAY:3,0', 'LFO_CLOCK:2,0', 'LFO_AMP:-5,0', 'LFO_STEPS:7,0', 'HWLFO:3,2', 'REVERB:-4,0', 'REVERB_ON:1,0', 'REVERB_MODE:1,0',
            'ECHO_SET:2,3', 'NOTE:0,32', 'REGWRITE:16,2',
        ]);
    });
});

describe('loops', () => {
    it('makes the count and the way out of a loop into the operations, and numbers a nested one', () => {
        const p = compile('A [c [d/e]2 f]3 L g\n');
        const ops = part(p, 'A').ops;
        const codes = Array.from({ length: ops.length }, (_, i) => ops.code(i));
        expect(codes).toEqual([OP.LOOP_START, OP.NOTE, OP.LOOP_START, OP.NOTE, OP.LOOP_ESC, OP.NOTE, OP.LOOP_END, OP.NOTE, OP.LOOP_END, OP.LOOP_POINT, OP.NOTE]);
        expect([ops.a(0), ops.b(0), ops.a(2), ops.b(2)]).toEqual([8, 3, 6, 2]);
        expect([ops.a(6), ops.b(6), ops.a(8), ops.b(8)]).toEqual([2, 2, 0, 3]);
        // the way out points at the end of the loop it is in
        expect(ops.a(4)).toBe(6);
        expect(part(p, 'A').hasLoop).toBe(true);
        expect(opsOf(compile('A [c]\n'), 'A')[2]).toBe('LOOP_END:0,2');
    });

    it('says the loops that are not closed, not opened, too deep or counted wrong, with the place', () => {
        expect(diag(compile('A [c\n'), 'loop-open')[0]).toMatchObject({ line: 1, col: 3 });
        expect(diag(compile('A c]\n'), 'loop-unopened')[0]).toMatchObject({ line: 1, col: 4 });
        expect(diag(compile('A c/\n'), 'loop-unopened')).toHaveLength(1);
        expect(diag(compile('A [c]0\n'), 'range')).toHaveLength(1);
        expect(diag(compile('A [c]256\n'), 'range')).toHaveLength(1);
        expect(diag(compile(`A ${'['.repeat(16)}c${']'.repeat(16)}\n`), 'loop-depth')).toHaveLength(0);
        expect(diag(compile(`A ${'['.repeat(17)}c${']'.repeat(17)}\n`), 'loop-depth').length).toBeGreaterThan(0);
        expect(diag(compile('A L c L d\n'), 'loop-point-twice')).toHaveLength(1);
        // a loop that was not closed does nothing, and neither does its way out: they are operations of no effect, not a start with no end
        expect(opsOf(compile('A c [d / e'), 'A')).toEqual(['NOTE:0,32', 'NOP:0,0', 'NOTE:2,32', 'NOP:-1,0', 'NOTE:4,32']);
        expect(opsOf(compile('A [ [c]2 d'), 'A')).toEqual(['NOP:0,0', 'LOOP_START:3,2', 'NOTE:0,32', 'LOOP_END:1,2', 'NOTE:2,32']);
    });
});

describe('macros', () => {
    it('expands a macro where it is called, nested, defined before or after, over several lines, and puts an error where the call is', () => {
        const p = compile('# *1{cd}\n#*2{*1 e}\nA *2 *1\n#  *3 {\n f ; the second line\n g }\nB *3\n');
        expect(opsOf(p, 'A').map((s) => s.split(',')[0])).toEqual(['NOTE:0', 'NOTE:2', 'NOTE:4', 'NOTE:0', 'NOTE:2']);
        expect(opsOf(p, 'B').map((s) => s.split(',')[0])).toEqual(['NOTE:5', 'NOTE:7']);
        const late = compile('A *1\n# *1{c}\n');
        expect(opsOf(late, 'A')).toEqual(['NOTE:0,32']);
        const wrong = compile('# *1{c z}\nA d *1\n');
        expect(diag(wrong, 'syntax')[0]).toMatchObject({ line: 2, col: 5, arg: 'z' });
    });

    it('says a macro that is not defined, or not closed, and one that calls itself stops at the depth, without a hang', () => {
        expect(diag(compile('A *4\n'), 'macro-undefined')).toHaveLength(1);
        expect(diag(compile('# *1{c\nA *1\n'), 'macro-open')).toHaveLength(1);
        const started = Date.now();
        const loop = compile('# *1{c *1}\nA *1\n');
        expect(diag(loop, 'macro-depth').length).toBeGreaterThan(0);
        expect(part(loop, 'A').ops.length).toBeLessThanOrEqual(MACRO_DEPTH + 2);
        // each macro calls the next one eight times, fourteen deep: 8^14 notes, cut at the budget of characters
        const defs = Array.from({ length: 14 }, (_, i) => `# *${i}{${`*${i + 1} `.repeat(8)}}`).join('\n');
        const bomb = compile(`${defs}\n# *14{c}\nA *0\nB *0\n`);
        expect(diag(bomb, 'macro-size').length).toBeGreaterThan(0);
        // forty deep is cut by the depth
        const deep = compile(`${Array.from({ length: 40 }, (_, i) => `# *${i}{*${i + 1} *${i + 1}}`).join('\n')}\n# *40{c}\nA *0\n`);
        expect(diag(deep, 'macro-depth').length).toBeGreaterThan(0);
        expect(part(bomb, 'A').ops.length).toBeLessThanOrEqual(MAX_EXPANDED);
        expect(Date.now() - started).toBeLessThan(4000);
        // macros that expand to nothing at the bottom of a tree of calls (nothing is emitted, so only the calls can stop it)
        const hollowStarted = Date.now();
        const hollowDefs = Array.from({ length: 14 }, (_, i) => `# *${i}{${`*${i + 1}`.repeat(8)}}`).join('\n');
        const hollow = compile(`${hollowDefs}\n# *14{}\nA *0\nB *0 c\n`);
        expect(diag(hollow, 'macro-size').length).toBeGreaterThan(0);
        expect(Date.now() - hollowStarted).toBeLessThan(4000);
        // a brace opened on every line must not read the rest of the file every time
        const openStarted = Date.now();
        const open = compile(`${'#*1{\n'.repeat(19000)}A c\n`);
        expect(diag(open, 'macro-open').length + diag(open, 'macro-size').length).toBeGreaterThan(100);
        expect(opsOf(open, 'A')).toEqual(['NOTE:0,32']);
        const tones = compile(`${'@1:{\n'.repeat(19000)}A c\n`);
        expect(opsOf(tones, 'A')).toEqual(['NOTE:0,32']);
        expect(Date.now() - openStarted).toBeLessThan(4000);
        // a macro number is below 256
        expect(diag(compile('# *300{c}\nA c\n'), 'macro-number')).toHaveLength(1);
    });
});

describe('what the reference lists and is not played', () => {
    it('says each one, once for a part, with where it is, and compiles the rest of the line', () => {
        const p = compile('A c s5 d S1,2,3,4 e J f @"name" g MT1,2 h\nB c yDM,1,2 d v5 e @3=1,2,3,4,5,6,7 f\nK vm5 c\n');
        expect(unsupported(p)).toEqual([[1, 5, 's'], [1, 10, 'S'], [1, 21, 'J'], [1, 25, '@"..."'], [1, 35, 'MT'], [2, 5, 'yDM'], [2, 20, '@n='], [3, 3, 'vm'], [3, 3, 'adpcm-part']]);
        expect(diag(p, 'syntax').map((d) => d.arg)).toEqual(['h']);
        expect(opsOf(p, 'A').filter((s) => s.startsWith('NOTE'))).toHaveLength(5);
        // a command is said once a part
        expect(unsupported(compile('A s1 c s2 d s3\n'))).toEqual([[1, 3, 's']]);
        // ADPCM is a part this engine does not sound: said once, with the part's first line
        expect(unsupported(compile('K o1 c d\n'))).toEqual([[1, 3, 'adpcm-part']]);
        expect(unsupported(compile('K o1 r d\nA c\n'))).toEqual([[1, 3, 'adpcm-part']]);
        expect(diag(compile('#driver mucomDotNET\nA c\n'), 'driver-extended')).toHaveLength(1);
    });

    it('is never silent about a command it does not know: the place of each error is the line and the column', () => {
        const p = compile('; header\n#title x\nA c z\nB   o9 d\n');
        expect(p.diags).toEqual([
            { kind: 'error', line: 3, col: 5, code: 'syntax', arg: 'z' },
            { kind: 'error', line: 4, col: 5, code: 'range', arg: 'o' },
        ]);
    });
});

describe('a file that is somebody else\'s', () => {
    it('is refused when it is empty, too large or has no part line, and cut where it is long', () => {
        expect(() => compileMuc(new Uint8Array(0))).toThrow(MucFormatError);
        expect(() => compileMuc(new Uint8Array(MUC_SONG_MAX + 1))).toThrow(MucFormatError);
        expect(() => compile('#title only\nhello\n')).toThrow(MucFormatError);
        const long = compile(`A c ${'d'.repeat(MUC_LINE_MAX + 100)}\nB e\n`);
        expect(diag(long, 'line-long')).toHaveLength(1);
        expect(part(long, 'A').ops.length).toBeLessThanOrEqual(MUC_LINE_MAX);
        expect(opsOf(long, 'B')).toEqual(['NOTE:4,32']);
        expect(decodeMuc(textBytes('a\r\nb\rc\nd')).lines.map((l) => l.text)).toEqual(['a', 'b', 'c', 'd']);
        const many = compile(`A c\n${'; x\n'.repeat(25000)}B d\n`);
        expect(diag(many, 'lines-limit')).toHaveLength(1);
        expect(many.parts[1]).toBeNull();
    });

    it('keeps the diagnostics to a number and says how many were left out', () => {
        const noisy = compile(`A ${'z'.repeat(1000)}\n`);
        expect(noisy.diags).toHaveLength(MAX_DIAGS);
        expect(noisy.diagsDropped).toBe(1000 - MAX_DIAGS);
    });

    it('compiles the same file to the same program', () => {
        for (const name of songNames()) {
            const a = compileMuc(songBytes(name));
            const b = compileMuc(songBytes(name));
            expect(a.diags, name).toEqual(b.diags);
            expect(a.parts.map((x) => x && Array.from(x.ops.data.subarray(0, x.ops.length * 8))), name).toEqual(b.parts.map((x) => x && Array.from(x.ops.data.subarray(0, x.ops.length * 8))));
        }
    });
});

describe('the sniff of the shared extension', () => {
    const accepts = (text: string) => looksLikeMuc(textBytes(text));

    it('takes the songs of the tests, and a file of tags and a part, and a file of parts that are MML with no tag', () => {
        for (const name of songNames()) expect(looksLikeMuc(songBytes(name)), name).toBe(true);
        expect(accepts('#title x\nA t200 @1 o4 c\n')).toBe(true);
        expect(accepts('A t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n')).toBe(true);
    });

    it('does not take prose, code, data, Markdown, a tag alone, a part line of words, one part line without a tag, or what has a NUL or a control character', () => {
        expect(accepts('#title x\n#composer y\n')).toBe(false);
        expect(accepts('A t200 @1 o4 c\n')).toBe(false);
        expect(accepts('A quick brown fox\nB jumps over\nC the lazy dog\n')).toBe(false);
        expect(accepts('# Heading\n\nA list of things t2 o3\n')).toBe(false);
        expect(accepts('#include <stdio.h>\nint main() { return 0; }\n')).toBe(false);
        expect(accepts('#title x\nA hello world, a title.\n')).toBe(false);
        expect(accepts('id,name\n1,"A t200 @1"\n')).toBe(false);
        expect(accepts('{"A": "t200 @1 o4"}\n')).toBe(false);
        expect(accepts('#title x\nA t200 @1 o4 c\n\u0000')).toBe(false);
        expect(accepts('#title x\nA t200 @1 o4 c\n\u001b[0m')).toBe(false);
        expect(accepts('#title x\nA t200 日本語 @1\n')).toBe(false);
        expect(accepts('')).toBe(false);
        expect(looksLikeMuc(new Uint8Array(MUC_SONG_MAX + 1))).toBe(false);
        expect(isMmlLine('A t200 @1 o4')).toBe(true);
        expect(isMmlLine('A hello')).toBe(false);
        expect(isMmlLine('AA')).toBe(false);
    });

    it('reads a byte order mark, a 0x1a that ends the file, and U+2028 in a comment as part of the text, as the server does (the corpus holds the two to the same answers)', () => {
        expect(accepts('\ufeff#title x\nA t200 @1 o4 c\n')).toBe(true);
        expect(accepts('\ufeffA t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n')).toBe(true);
        expect(accepts('\ufeffA t200 @1 o4 c\n')).toBe(false);
        expect(accepts('#title x\nA t200 @1 o4 c\x1a')).toBe(true);
        expect(accepts('#title x\nA t200 @1 o4 c ; a\u2028b\n')).toBe(true);
        expect(accepts('#title x\nA t200 @1 o4 c ; a\u2029b\n')).toBe(true);
        expect(accepts('#title x\nA t200 @1 o4\u2028c\n')).toBe(false);
        expect(compile('A c ; a\u2028b\nB d\n').parts.filter(Boolean)).toHaveLength(2);
    });

    it('judges a file longer than the preview by its first 64 KiB, and does not read the line the preview cut', () => {
        const body = 'A t200 @1 o4 c\n#title x\n';
        const long = textBytes(body + '; filler\n'.repeat(8000));
        expect(long.length).toBeGreaterThan(64 * 1024);
        expect(looksLikeMuc(long.subarray(0, 64 * 1024))).toBe(true);
        const cut = textBytes(`${'; filler\n'.repeat(6560)}#title x\nA t200 @1 o4 c`);
        expect(looksLikeMuc(cut.subarray(0, 64 * 1024))).toBe(true);
    });
});

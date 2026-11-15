import { describe, expect, it } from 'vitest';
import { parseSyx, SYX_MAX_MESSAGES, SYX_MAX_VOICES, type SyxBank, type SyxProblemCode } from '../syxParse';
import { SYX_FILE_MAX } from '../syxSniff';
import { readVoice, VOICE_BYTES, voiceName, type Dx7Voice, type SyxVoice, type Tx81zVoice } from '../syxVoice';
import { rng, voiceBuilder, type VoiceBuilder } from './syxFixtures';

const bank = (bytes: Uint8Array): SyxBank => {
    const result = parseSyx(bytes);
    if (!result.ok) throw new Error(`not parsed: ${result.reason}`);
    return result.bank;
};
const codes = (result: ReturnType<typeof parseSyx>): SyxProblemCode[] => (result.ok ? result.bank.problems : result.problems).map((p) => p.code);
const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

const named = (b: VoiceBuilder, prefix: string, count = 32) => Array.from({ length: count }, (_, i) => b.dx7Voice({ name: `${prefix}${i}`, algorithm: i % 32 }));

describe('a bank of the DX7\'s voices', () => {
    it('is 32 voices with their names, their place and their fields, on the channel the dump says', async () => {
        const b = await voiceBuilder();
        const voices = named(b, 'VOICE ');
        const got = bank(b.bulkDump('dx7', voices, { channel: 5 }));
        expect(got.family).toBe('dx7');
        expect(got.messages).toEqual([{ offset: 0, length: 4104, kind: 'dx7-bulk', channel: 6, checksumOk: true }]);
        expect(got.voices.map((v) => v.voice.name)).toEqual(voices.map((_, i) => `VOICE ${i}`));
        expect(got.voices.map((v) => v.slot)).toEqual(Array.from({ length: 32 }, (_, i) => i));
        expect(got.problems).toEqual([]);
        const v = got.voices[7].voice as Dx7Voice;
        expect(v.algorithm).toBe(7);
        expect(v.operators.map((op) => op.number)).toEqual([6, 5, 4, 3, 2, 1]);
        expect(v.warnings).toEqual([]);
    });

    it('reads every field where the layout says (a voice built field by field)', async () => {
        const b = await voiceBuilder();
        const voice = b.dx7Voice({
            algorithm: 17, feedback: 5, oscSync: 0, transpose: 30, pms: 6, name: 'FIELDS',
            lfo: { speed: 11, delay: 22, pmd: 33, amd: 44, sync: 0, wave: 5 },
            pitchEg: { rates: [1, 2, 3, 4], levels: [5, 6, 7, 8] },
            ops: [{ rates: [11, 12, 13, 14], levels: [21, 22, 23, 24], out: 71, coarse: 9, fine: 33, detune: 12, mode: 1, ams: 2, kvs: 5, rs: 6, bp: 41, ld: 42, rd: 43, lc: 2, rc: 3 }],
        });
        const v = bank(b.bulkDump('dx7', [voice])).voices[0].voice as Dx7Voice;
        const op1 = v.operators[5];
        expect(op1).toMatchObject({ number: 1, rates: [11, 12, 13, 14], levels: [21, 22, 23, 24], level: 71, coarse: 9, fine: 33, detune: 12, mode: 'fixed', ams: 2, velocity: 5, rateScaling: 6, breakPoint: 41, leftDepth: 42, rightDepth: 43, leftCurve: 2, rightCurve: 3 });
        expect(v).toMatchObject({ algorithm: 17, feedback: 5, oscSync: false, transpose: 30, pitchSensitivity: 6, name: 'FIELDS', pitchRates: [1, 2, 3, 4], pitchLevels: [5, 6, 7, 8] });
        expect(v.lfo).toEqual({ speed: 11, delay: 22, pitchDepth: 33, ampDepth: 44, sync: false, wave: 5 });
        expect(v.warnings).toEqual([]);
    });

    it('is the same voice from a one-voice dump (the expanded form) as from a bulk dump', async () => {
        const b = await voiceBuilder();
        const voice = b.dx7Voice({ algorithm: 9, feedback: 3, name: 'SINGLE', ops: [{ out: 80, coarse: 4, detune: 9, rc: 2, kvs: 6 }, { out: 60, mode: 1, fine: 40 }] });
        const single = bank(b.singleDump(voice, { channel: 2 }));
        const bulk = bank(b.bulkDump('dx7', [voice]));
        expect(single.messages).toEqual([{ offset: 0, length: 163, kind: 'dx7-single', channel: 3, checksumOk: true }]);
        expect(single.voices).toHaveLength(1);
        expect(single.voices[0].voice.packed).toEqual(bulk.voices[0].voice.packed);
        expect(single.voices[0].voice).toEqual(bulk.voices[0].voice);
    });

    it('is several banks when the file has several messages, each voice saying which one it is from', async () => {
        const b = await voiceBuilder();
        const file = concat(b.bulkDump('dx7', named(b, 'A')), b.bulkDump('dx7', named(b, 'B'), { channel: 3 }), b.singleDump(b.dx7Voice({ name: 'LAST' })));
        const got = bank(file);
        expect(got.voices).toHaveLength(65);
        expect(got.messages.map((m) => [m.offset, m.length, m.channel])).toEqual([[0, 4104, 1], [4104, 4104, 4], [8208, 163, 1]]);
        expect(got.voices[32]).toMatchObject({ message: 1, slot: 0 });
        expect(got.voices[32].voice.name).toBe('B0');
        expect(got.voices[64]).toMatchObject({ message: 2, slot: 0 });
        expect(got.voices[64].voice.name).toBe('LAST');
    });
});

describe('a bank of the four-operator voices', () => {
    it('reads every field where the layout says, the operators in the dump\'s order (OP4, OP2, OP3, OP1)', async () => {
        const b = await voiceBuilder();
        const voice = b.tx81zVoice({
            algorithm: 5, feedback: 6, sync: 1, pms: 5, ams: 2, transpose: 20, bend: 7, reverb: 3, name: 'TX FIELDS', lfo: { speed: 10, delay: 20, pmd: 30, amd: 40, wave: 3 },
            ops: [
                { ar: 31, d1r: 12, d2r: 7, rr: 9, d1l: 4, ls: 55, ame: 1, ebs: 5, kvs: 6, out: 77, crs: 33, rs: 2, det: 5, fix: 0, fixrg: 0, fine: 9, osw: 4, shft: 0 },
                { ar: 20, out: 11, crs: 63, fix: 1, fixrg: 6, fine: 15, osw: 7, shft: 3, det: 0 },
            ],
        });
        const got = bank(b.bulkDump('tx81z', [voice]));
        expect(got.family).toBe('tx81z');
        const v = got.voices[0].voice as Tx81zVoice;
        expect(v.operators.map((op) => op.number)).toEqual([4, 2, 3, 1]);
        const op1 = v.operators[3];
        expect(op1).toMatchObject({ ar: 31, d1r: 12, d2r: 7, rr: 9, d1l: 4, levelScaling: 55, ame: true, egBias: 5, velocity: 6, level: 77, coarse: 33, rateScaling: 2, detune: 5, fixed: false, fine: 9, wave: 4, egShift: 0 });
        expect(v.operators[2]).toMatchObject({ number: 3 });
        const op2 = v.operators[1];
        expect(op2).toMatchObject({ number: 2, ar: 20, level: 11, coarse: 63, fixed: true, fixedRange: 6, fine: 15, wave: 7, egShift: 3, detune: 0 });
        expect(v).toMatchObject({ algorithm: 5, feedback: 6, pitchSensitivity: 5, ampSensitivity: 2, transpose: 20, bendRange: 7, reverb: 3, name: 'TX FIELDS' });
        expect(v.lfo).toEqual({ speed: 10, delay: 20, pitchDepth: 30, ampDepth: 40, sync: true, wave: 3 });
        expect(v.warnings).toEqual([]);
    });

    it('takes the byte count 10 00 (the TX81Z manual\'s) as well as 20 00', async () => {
        const b = await voiceBuilder();
        for (const countBytes of [[0x20, 0x00], [0x10, 0x00]]) expect(bank(b.bulkDump('tx81z', [b.tx81zVoice({ name: 'X' })], { countBytes })).voices).toHaveLength(32);
    });
});

describe('what is not as it should be', () => {
    it('reads a dump whose checksum is wrong, and says so', async () => {
        const b = await voiceBuilder();
        const dump = b.bulkDump('dx7', named(b, 'N'));
        dump[dump.length - 2] ^= 0x15;
        const result = parseSyx(dump);
        expect(codes(result)).toEqual(['checksum']);
        expect(result.ok && result.bank.voices).toHaveLength(32);
        expect(result.ok && result.bank.messages[0].checksumOk).toBe(false);
        // the data changed instead of the sum: the same
        const damaged = b.bulkDump('dx7', named(b, 'N'));
        damaged[300] ^= 1;
        expect(codes(parseSyx(damaged))).toEqual(['checksum']);
    });

    it('does not read a message whose length is not its format\'s: shorter or longer, one voice short, an extra byte', async () => {
        const b = await voiceBuilder();
        const dump = b.bulkDump('dx7', named(b, 'N'));
        const shorter = concat(dump.subarray(0, dump.length - 2), Uint8Array.of(0xf7));
        expect(codes(parseSyx(shorter))).toEqual(['length']);
        expect(parseSyx(shorter)).toMatchObject({ ok: false, reason: 'noVoices' });
        const longer = concat(dump.subarray(0, dump.length - 1), Uint8Array.of(0x10, 0xf7));
        expect(codes(parseSyx(longer))).toEqual(['tooLong']);
        const single = b.singleDump(b.dx7Voice());
        expect(codes(parseSyx(concat(single.subarray(0, 100), Uint8Array.of(0xf7))))).toEqual(['length']);
        // a message longer than a dump can be is gone through to its end, and what follows it is read
        const huge = concat(dump.subarray(0, dump.length - 1), Uint8Array.of(1, 2, 3, 4, 0xf7), b.singleDump(b.dx7Voice({ name: 'AFTER' })));
        expect(codes(parseSyx(huge))).toEqual(['tooLong']);
        expect(parseSyx(huge).ok && (parseSyx(huge) as { bank: SyxBank }).bank.voices.map((v) => v.voice.name)).toEqual(['AFTER']);
    });

    it('does not read a message that is cut: at the end of the file, or by a status byte; the one after it is read', async () => {
        const b = await voiceBuilder();
        const good = b.bulkDump('dx7', named(b, 'G'));
        expect(codes(parseSyx(good.subarray(0, 1000)))).toEqual(['cut']);
        expect(codes(parseSyx(good.subarray(0, good.length - 1)))).toEqual(['cut']);
        const broken = good.slice(0, 2000);
        const file = concat(broken, good);
        const result = parseSyx(file);
        expect(codes(result)).toEqual(['cut']);
        expect(result.ok && result.bank.voices).toHaveLength(32);
        expect(result.ok && result.bank.messages[0].offset).toBe(2000);
        // a status byte (a note on) inside the data cuts the message at it
        const inside = good.slice();
        inside[500] = 0x90;
        expect(parseSyx(inside).ok).toBe(false);
    });

    it('says what bytes are between the messages (once), and reads the messages', async () => {
        const b = await voiceBuilder();
        const file = concat(Uint8Array.of(1, 2, 3), b.singleDump(b.dx7Voice({ name: 'A' })), Uint8Array.of(0x55, 0x66), b.singleDump(b.dx7Voice({ name: 'B' })));
        const result = parseSyx(file);
        expect(codes(result)).toEqual(['bytesBetween']);
        expect(result.ok && result.bank.voices.map((v) => v.voice.name)).toEqual(['A', 'B']);
        expect(result.ok && result.bank.problems[0].offset).toBe(0);
    });

    it('does not read a message of another format, and says so; a file with only those has no voices', () => {
        const other = Uint8Array.of(0xf0, 0x43, 0x00, 0x7e, 0x00, 0x21, 0x4c, 0x4d, 0xf7);
        expect(parseSyx(other)).toMatchObject({ ok: false, reason: 'noVoices' });
        expect(codes(parseSyx(other))).toEqual(['format']);
        // a dump request (2n), a parameter change (1n), a different maker
        for (const head of [[0xf0, 0x43, 0x20, 0x09, 0xf7], [0xf0, 0x43, 0x10, 0x00, 0x00, 0x00, 0xf7], [0xf0, 0x41, 0x00, 0x09, 0x20, 0x00, 0xf7]]) expect(codes(parseSyx(Uint8Array.from(head)))).toEqual(['format']);
    });

    it('does not read a dump that is a parameter change or a request in a dump\'s clothes: the high four bits of the byte with the channel are 0 for a dump', async () => {
        const b = await voiceBuilder();
        for (const sub of [0x10, 0x20, 0x30, 0x70]) {
            for (const dump of [b.bulkDump('dx7', [b.dx7Voice()]), b.singleDump(b.dx7Voice()), b.bulkDump('tx81z', [b.tx81zVoice()])]) {
                const other = dump.slice();
                other[2] |= sub;
                expect(codes(parseSyx(other)), `${sub}`).toEqual(['format']);
            }
        }
    });

    it('reads the voices of the first machine\'s kind and not the other\'s', async () => {
        const b = await voiceBuilder();
        const file = concat(b.bulkDump('tx81z', [b.tx81zVoice({ name: 'FOUR' })]), b.bulkDump('dx7', [b.dx7Voice({ name: 'SIX' })]));
        const result = parseSyx(file);
        expect(codes(result)).toEqual(['otherKind']);
        expect(result.ok && result.bank.family).toBe('tx81z');
        expect(result.ok && result.bank.voices).toHaveLength(32);
    });

    it('is empty, too large, or not a SysEx file', () => {
        expect(parseSyx(new Uint8Array(0))).toEqual({ ok: false, reason: 'empty', problems: [] });
        expect(parseSyx(new Uint8Array(SYX_FILE_MAX + 1))).toMatchObject({ ok: false, reason: 'tooLarge' });
        expect(parseSyx(new TextEncoder().encode('hello'))).toMatchObject({ ok: false, reason: 'notSyx' });
    });

    it('takes 64 messages and no more, and never more voices than its limit', async () => {
        const b = await voiceBuilder();
        const one = b.bulkDump('dx7', named(b, 'A'));
        const file = concat(...Array.from({ length: 70 }, () => one));
        expect(file.length).toBeLessThanOrEqual(SYX_FILE_MAX + 4104 * 8);
        const sized = file.subarray(0, SYX_FILE_MAX);
        const got = bank(sized);
        expect(got.messages.length).toBeLessThanOrEqual(SYX_MAX_MESSAGES);
        expect(got.voices.length).toBeLessThanOrEqual(SYX_MAX_VOICES);
        expect(codes(parseSyx(sized))).toContain('cut');
        const many = concat(...Array.from({ length: 64 }, () => one));
        expect(bank(many.subarray(0, SYX_FILE_MAX)).messages).toHaveLength(63);
        const singles = concat(...Array.from({ length: 200 }, () => b.singleDump(b.dx7Voice())));
        const s = bank(singles);
        expect(s.messages).toHaveLength(SYX_MAX_MESSAGES);
        expect(codes(parseSyx(singles))).toContain('limit');
    });
});

describe('what the file puts in a voice', () => {
    it('is brought into range, field by field, with a warning each (and the voice the engine is given has no bit of a field that is not read)', async () => {
        const b = await voiceBuilder();
        const voice = b.dx7Voice({ name: 'BAD' });
        voice[14] = 120; // OP6's output level, 0 to 99
        voice[110] = 77; // the algorithm, 0 to 31
        voice[12] = 15 << 3; // OP6's detune, 0 to 14
        voice[117] = 90; // the transpose, 0 to 48
        voice[116] = (7 << 1) | (3 << 4); // the LFO's waveform, 0 to 5
        voice[13] |= 0x60; // two bits of the amplitude modulation byte that no field uses
        const v = bank(b.bulkDump('dx7', [voice])).voices[0].voice as Dx7Voice;
        expect(v.warnings.map((w) => w.field).sort()).toEqual(['ALG', 'LFO WAVE', 'OP6 DET', 'OP6 OUT', 'TRANSPOSE'].sort());
        expect(v.warnings.find((w) => w.field === 'OP6 OUT')).toEqual({ field: 'OP6 OUT', value: 120, max: 99 });
        expect(v.operators[0].level).toBe(99);
        expect(v.algorithm).toBe(31);
        expect(v.operators[0].detune).toBe(14);
        expect(v.transpose).toBe(48);
        expect(v.lfo.wave).toBe(5);
        expect(v.packed[14]).toBe(99);
        expect(v.packed[13] & 0x60).toBe(0);
        // and what is given to the engine reads the same again, with nothing to say
        const again = readVoice('dx7', v.packed);
        expect(again.warnings).toEqual([]);
        expect(again.packed).toEqual(v.packed);
    });

    it('shows a name with its unprintable characters as spaces and its trailing spaces cut', () => {
        const bytes = new Uint8Array(128);
        bytes.set([0x41, 0x00, 0x42, 0x7f, 0x1b, 0x43, 0x20, 0x20, 0x20, 0x20], 118);
        expect(readVoice('dx7', bytes).name).toBe('A B  C');
        expect(voiceName(Uint8Array.of(0x20, 0x20), 0, 2)).toBe('');
        expect(voiceName(Uint8Array.of(0x7e, 0x20, 0x7f), 0, 3)).toBe('~');
    });

    it('is a voice with all 128 bytes, never more (a long name does not run on)', async () => {
        const b = await voiceBuilder();
        const v = bank(b.bulkDump('dx7', [b.dx7Voice({ name: 'A VERY LONG NAME INDEED' })])).voices[0].voice;
        expect(v.name).toBe('A VERY LON');
        expect(v.packed).toHaveLength(VOICE_BYTES);
    });
});

// ── fuzz: files made from a good one by what each part of a SysEx file decides, and voices with every field at the values that decide something

/** What is wrong with a parse of `input`, as sentences (an `expect` for each of 32 voices of 900 files is too slow to be a test of its own). */
const faults = (result: ReturnType<typeof parseSyx>, input: Uint8Array): string[] => {
    const wrong: string[] = [];
    if (!result.ok) return wrong;
    const got = result.bank;
    if (got.voices.length > SYX_MAX_VOICES) wrong.push('too many voices');
    if (got.messages.length > SYX_MAX_MESSAGES) wrong.push('too many messages');
    for (const message of got.messages) {
        if (message.offset + message.length > input.length || input[message.offset] !== 0xf0 || input[message.offset + message.length - 1] !== 0xf7) wrong.push(`message at ${message.offset} is not in the file`);
        if (message.channel < 1 || message.channel > 16) wrong.push('channel');
    }
    for (const entry of got.voices) {
        const voice: SyxVoice = entry.voice;
        if (voice.kind !== got.family) wrong.push('kind');
        if (voice.packed.length !== VOICE_BYTES || !voice.packed.every((v) => v < 0x80)) wrong.push('packed is not 128 bytes of 7 bits');
        if (!/^[\x20-\x7e]*$/.test(voice.name) || voice.name.length > 10) wrong.push(`name ${JSON.stringify(voice.name)}`);
        // what the engine is given is in range: read again it has nothing to say and is the same bytes
        const again = readVoice(got.family, voice.packed);
        if (again.warnings.length > 0) wrong.push(`the packed voice still has ${again.warnings.map((w) => w.field).join()}`);
        if (again.packed.some((v, i) => v !== voice.packed[i])) wrong.push('the packed voice changes when it is read again');
    }
    return wrong;
};

describe('a file made to break the reader', () => {
    for (const seed of [11, 22, 33, 44]) {
        it(`survives 900 files made from good ones by the parts a file is made of (seed ${seed})`, async () => {
            const b = await voiceBuilder();
            const next = rng(seed);
            const below = (n: number) => next() % n;
            const dumps = [
                b.bulkDump('dx7', named(b, 'F'), { channel: 3 }),
                b.singleDump(b.dx7Voice({ name: 'S' }), { channel: 9 }),
                b.bulkDump('tx81z', Array.from({ length: 32 }, (_, i) => b.tx81zVoice({ name: `T${i}`, algorithm: i % 8 }))),
            ];
            let read = 0;
            for (let i = 0; i < 900; i++) {
                const parts = [dumps[below(3)].slice()];
                if (below(3) === 0) parts.push(dumps[below(3)].slice());
                let file = concat(...parts);
                const edits = 1 + below(4);
                for (let e = 0; e < edits; e++) {
                    const kind = below(8);
                    const at = below(file.length);
                    if (kind === 0) file[at] = [0xf0, 0xf7, 0x80, 0xff, 0x00, 0x7f, 0x43][below(7)]; // the bytes that end and begin messages
                    else if (kind === 1) file[below(Math.min(6, file.length))] = below(256); // the header
                    else if (kind === 2) file = file.slice(0, at); // cut anywhere
                    else if (kind === 3) file = concat(file.slice(0, at), Uint8Array.of(below(256), below(256)), file.slice(at)); // bytes inserted
                    else if (kind === 4) file = concat(file.slice(0, at), file.slice(Math.min(file.length, at + 1 + below(300)))); // bytes removed
                    else if (kind === 5) file[file.length - 2] = below(128); // the checksum
                    else if (kind === 6) file[at] = below(256); // any byte
                    else file = concat(file, file.subarray(0, Math.min(file.length, below(5000)))); // a repeat
                }
                const result = parseSyx(file);
                const wrong = faults(result, file);
                if (wrong.length > 0) throw new Error(`file ${i}: ${wrong.join('; ')}`);
                if (result.ok) read++;
            }
            // not a test that finds only files that were refused
            expect(read).toBeGreaterThan(150);
        }, 60000);
    }

    for (const seed of [55, 66, 77]) {
        it(`survives 900 voices with each field at the values that decide something (seed ${seed})`, async () => {
            const b = await voiceBuilder();
            const next = rng(seed);
            const below = (n: number) => next() % n;
            const pick = (max: number) => [0, max, max + 1, 127, below(max + 1), below(128), max >> 1][below(7)];
            let warned = 0;
            for (let i = 0; i < 900; i++) {
                const dx = below(2) === 0;
                const base = dx ? b.dx7Voice({ name: 'FUZZ' }) : b.tx81zVoice({ name: 'FUZZ' });
                const voice = base.slice();
                // every byte of the voice is either left or put at a value that decides something for its field; the high bit is never set (that ends a message)
                const maxes: Record<number, number> = {};
                if (dx) {
                    for (let op = 0; op < 6; op++) {
                        const o = op * 17;
                        for (let k = 0; k < 11; k++) maxes[o + k] = 99;
                        maxes[o + 11] = 127; maxes[o + 12] = 127; maxes[o + 13] = 127; maxes[o + 14] = 99; maxes[o + 15] = 127; maxes[o + 16] = 99;
                    }
                    for (let k = 102; k < 110; k++) maxes[k] = 99;
                    maxes[110] = 31; maxes[117] = 48;
                    for (let k = 112; k < 116; k++) maxes[k] = 99;
                    maxes[111] = 127; maxes[116] = 127;
                } else {
                    for (let op = 0; op < 4; op++) {
                        const o = op * 10;
                        [31, 31, 31, 15, 15, 99, 127, 99, 63, 127].forEach((m, k) => { maxes[o + k] = m; });
                        maxes[73 + op * 2] = 127; maxes[74 + op * 2] = 127;
                    }
                    maxes[40] = 127; maxes[41] = 99; maxes[42] = 99; maxes[43] = 99; maxes[44] = 99; maxes[45] = 127; maxes[46] = 48; maxes[47] = 12; maxes[81] = 7;
                }
                for (const at of Object.keys(maxes)) if (below(3) === 0) voice[Number(at)] = pick(maxes[Number(at)]) & 0x7f;
                for (let k = 0; k < 3; k++) voice[below(128)] = below(128);
                const file = b.bulkDump(dx ? 'dx7' : 'tx81z', [voice]);
                const result = parseSyx(file);
                expect(result.ok).toBe(true);
                const wrong = faults(result, file);
                if (wrong.length > 0) throw new Error(`voice ${i}: ${wrong.join('; ')}`);
                if (result.ok && result.bank.voices[0].voice.warnings.length > 0) warned++;
            }
            expect(warned).toBeGreaterThan(200);
        }, 60000);
    }
});

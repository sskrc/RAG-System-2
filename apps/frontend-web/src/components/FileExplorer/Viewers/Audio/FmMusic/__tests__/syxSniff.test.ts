import { describe, expect, it } from 'vitest';
import { chooseFmEngine } from '../fmEngines';
import { looksLikeSyx, SYX_FILE_MAX } from '../syxSniff';
import { voiceBuilder } from './syxFixtures';

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('the .syx sniff', () => {
    it('takes the first message of each voice dump, on any channel (the design said F0 43 00 09, which is channel 1 only)', async () => {
        const b = await voiceBuilder();
        const dx = b.dx7Voice();
        const tx = b.tx81zVoice();
        for (let channel = 0; channel < 16; channel++) {
            expect(looksLikeSyx(b.bulkDump('dx7', [dx], { channel })), `dx7 bulk ${channel}`).toBe('dx7');
            expect(looksLikeSyx(b.singleDump(dx, { channel })), `dx7 single ${channel}`).toBe('dx7');
            expect(looksLikeSyx(b.bulkDump('tx81z', [tx], { channel })), `tx81z bulk ${channel}`).toBe('tx81z');
        }
        // the TX81Z manual writes the byte count as 10 00; the DX21's dump has 20 00
        expect(looksLikeSyx(b.bulkDump('tx81z', [tx], { countBytes: [0x10, 0x00] }))).toBe('tx81z');
        // only the first message decides, and a head is enough
        expect(looksLikeSyx(b.bulkDump('dx7', [dx]).subarray(0, 6))).toBe('dx7');
    });

    it('leaves every other file alone: other makers, other messages, other formats, a head that is cut, a file that is too large', async () => {
        const b = await voiceBuilder();
        const good = b.bulkDump('dx7', [b.dx7Voice()]);
        expect(looksLikeSyx(new Uint8Array(0))).toBeNull();
        expect(looksLikeSyx(good.subarray(0, 5))).toBeNull();
        // each header byte changed: the id, the sub-status (a parameter change 1n and a dump request 2n are not dumps), the format, the two length bytes
        for (const [at, value] of [[0, 0xf1], [1, 0x41], [1, 0x42], [2, 0x10], [2, 0x20], [2, 0x7f], [3, 0x03], [3, 0x7e], [3, 0x05], [3, 0x0a], [4, 0x21], [4, 0x10], [5, 0x01]] as const) {
            const changed = good.slice();
            changed[at] = value;
            expect(looksLikeSyx(changed), `byte ${at} = ${value}`).toBeNull();
        }
        // the one-voice format's length bytes are 01 1B; the four-operator format has 10 00 or 20 00 only
        const single = b.singleDump(b.dx7Voice());
        single[4] = 0x02;
        expect(looksLikeSyx(single)).toBeNull();
        const four = b.bulkDump('tx81z', [b.tx81zVoice()]);
        four[4] = 0x30;
        expect(looksLikeSyx(four)).toBeNull();
        expect(looksLikeSyx(new TextEncoder().encode('MThd\u0000\u0000\u0000\u0006 a MIDI file'))).toBeNull();
        expect(looksLikeSyx(bytes(0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7))).toBeNull();
        expect(looksLikeSyx(new Uint8Array(SYX_FILE_MAX + 1).fill(0))).toBeNull();
        const huge = new Uint8Array(SYX_FILE_MAX + 1);
        huge.set(good);
        expect(looksLikeSyx(huge)).toBeNull();
        const edge = new Uint8Array(SYX_FILE_MAX);
        edge.set(good);
        expect(looksLikeSyx(edge)).toBe('dx7');
    });

    it('is what the registry rows use: a .syx file goes to the row of its machine, and any other .syx goes to none', async () => {
        const b = await voiceBuilder();
        expect(chooseFmEngine('bank.syx', b.bulkDump('dx7', [b.dx7Voice()]))?.id).toBe('syx-dx7');
        expect(chooseFmEngine('BANK.SYX', b.singleDump(b.dx7Voice()))?.id).toBe('syx-dx7');
        expect(chooseFmEngine('bank.syx', b.bulkDump('tx81z', [b.tx81zVoice()]))?.id).toBe('syx-tx81z');
        expect(chooseFmEngine('bank.syx', bytes(0xf0, 0x43, 0x00, 0x7e, 0x00, 0x21, 0xf7))).toBeNull();
        expect(chooseFmEngine('bank.syx', new TextEncoder().encode('just text'))).toBeNull();
        // another extension is not looked at
        expect(chooseFmEngine('bank.bin', b.bulkDump('dx7', [b.dx7Voice()]))).toBeNull();
    });
});

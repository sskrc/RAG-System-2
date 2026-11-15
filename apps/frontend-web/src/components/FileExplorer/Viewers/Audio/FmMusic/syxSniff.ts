/* Whether the first bytes of a `.syx` file are a voice dump of a Yamaha FM synthesizer: the DX7's (six operators) or the DX21, TX81Z and DX11's
   (four operators).

   `.syx` is the extension of every MIDI System Exclusive file there is (a sampler's data, a drum machine's pattern, another maker's patch bank), so the
   row takes the file only when its first message is one of these:

     F0 43 0n 09 20 00 ...   32 voices of the DX7 (4104 bytes)
     F0 43 0n 00 01 1B ...   one voice of the DX7 (163 bytes)
     F0 43 0n 04 20 00 ...   32 voices of the four-operator machines (4104 bytes: the DX21's header; the TX81Z's manual writes the count as `10 00`)

   43 is Yamaha's id and `n` the MIDI channel in the low four bits of the next byte: **any channel**, and the high four bits are 0 (a dump; 1 is a
   parameter change and 2 a request for a dump). The first version of the design wrote `F0 43 00 09`, which is channel 1 only. The size of the whole
   file is not a part of the answer (a file may hold several messages), and the file's checksum is not either: a dump whose sum is wrong is shown, with a
   warning (syxParse.ts). */

export type SyxFamily = 'dx7' | 'tx81z';

/** The largest file the viewer reads: 63 bulk dumps and a little more. A larger file is not a bank of voices. */
export const SYX_FILE_MAX = 256 * 1024;

export function looksLikeSyx(head: Uint8Array): SyxFamily | null {
    if (head.length < 6 || head.length > SYX_FILE_MAX) return null;
    if (head[0] !== 0xf0 || head[1] !== 0x43 || (head[2] & 0xf0) !== 0) return null;
    const format = head[3];
    if (format === 0x09 && head[4] === 0x20 && head[5] === 0x00) return 'dx7';
    if (format === 0x00 && head[4] === 0x01 && head[5] === 0x1b) return 'dx7';
    if (format === 0x04 && (head[4] === 0x20 || head[4] === 0x10) && head[5] === 0x00) return 'tx81z';
    return null;
}

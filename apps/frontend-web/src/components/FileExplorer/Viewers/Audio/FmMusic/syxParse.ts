/* A `.syx` file as a bank of voices (fm-music-viewer-f14a-2026-11-15.md).

   The file is a string of MIDI System Exclusive messages (`F0` ... `F7`), possibly several one after the other (a dump of banks), possibly with bytes in
   between that belong to no message. The page reads each message by its header and length, never by a length the file says, and takes the voices of the
   messages it knows:

     format 09   32 voices of the DX7        header `F0 43 0n 09 20 00`, 4096 bytes, checksum, `F7`  (4104)
     format 00   one voice of the DX7        header `F0 43 0n 00 01 1B`, 155 bytes, checksum, `F7`    (163)
     format 04   32 voices of the 4-operator header `F0 43 0n 04 20 00` (or `10 00`), 4096 bytes, checksum, `F7`  (4104)

   The checksum is the two's complement of the sum of the data bytes, in 7 bits (`(-sum) & 0x7f`). **A message whose sum is wrong is read, with a warning**
   (a dump that was edited by hand, or damaged: its voices may still be right), as is a voice with a field out of range (syxVoice.ts brings it in range).
   A message with a wrong length, one that is cut, one with a status byte inside it, and one of a format the page does not play are not read, and each says
   so (`problems`). The first message that has voices decides which machine the bank is for: the voices of the other kind in the same file are not read.

   Limits, all constant: 64 messages, 2,048 voices, 4,104 bytes a message (a longer one is skipped and reported). The loop is over the bytes of the
   file once. */

import { SYX_FILE_MAX, type SyxFamily } from './syxSniff';
import { DX7_EXPANDED_BYTES, packDx7Expanded, readVoice, VOICE_BYTES, type SyxVoice } from './syxVoice';

export const SYX_MAX_MESSAGES = 64;
export const SYX_MAX_VOICES = 2048;
const MESSAGE_MAX = 4104;
const BULK_DATA = 32 * VOICE_BYTES;

export type SyxProblemCode =
    | 'bytesBetween' // bytes outside any message
    | 'cut' // a message that ends at the end of the file or at a status byte before its F7
    | 'tooLong' // a message past 4,104 bytes
    | 'length' // a dump whose length is not the format's
    | 'format' // a message that is not a voice dump of these machines
    | 'checksum' // read all the same
    | 'otherKind' // a dump of the other machine's kind than the first
    | 'limit'; // more messages or voices than the page takes

export interface SyxProblem {
    code: SyxProblemCode;
    /** Where in the file it is. */
    offset: number;
}

export type SyxMessageKind = 'dx7-bulk' | 'dx7-single' | 'tx81z-bulk';

export interface SyxMessage {
    offset: number;
    length: number;
    kind: SyxMessageKind;
    /** The MIDI channel the dump was made for (1 to 16). */
    channel: number;
    checksumOk: boolean;
}

export interface SyxBankVoice {
    voice: SyxVoice;
    /** Which message of the file the voice is from, and its place in it (0 to 31). */
    message: number;
    slot: number;
}

export interface SyxBank {
    family: SyxFamily;
    voices: SyxBankVoice[];
    messages: SyxMessage[];
    problems: SyxProblem[];
}

export type SyxResult =
    | { ok: true; bank: SyxBank }
    | { ok: false; reason: 'empty' | 'tooLarge' | 'notSyx' | 'noVoices'; problems: SyxProblem[] };

interface Format {
    kind: SyxMessageKind;
    family: SyxFamily;
    /** The bytes of the header, from the format byte on; the length bytes of a 4-operator dump may be `10 00` as well. */
    dataFrom: number;
    dataLength: number;
}

function formatOf(head: Uint8Array): Format | null {
    const f = head[3];
    if (f === 0x09 && head[4] === 0x20 && head[5] === 0x00) return { kind: 'dx7-bulk', family: 'dx7', dataFrom: 6, dataLength: BULK_DATA };
    if (f === 0x00 && head[4] === 0x01 && head[5] === 0x1b) return { kind: 'dx7-single', family: 'dx7', dataFrom: 6, dataLength: DX7_EXPANDED_BYTES };
    if (f === 0x04 && (head[4] === 0x20 || head[4] === 0x10) && head[5] === 0x00) return { kind: 'tx81z-bulk', family: 'tx81z', dataFrom: 6, dataLength: BULK_DATA };
    return null;
}

export function parseSyx(bytes: Uint8Array): SyxResult {
    const problems: SyxProblem[] = [];
    if (bytes.length === 0) return { ok: false, reason: 'empty', problems };
    if (bytes.length > SYX_FILE_MAX) return { ok: false, reason: 'tooLarge', problems };
    const messages: SyxMessage[] = [];
    const voices: SyxBankVoice[] = [];
    let family: SyxFamily | null = null;
    let sawMessage = false;
    let at = 0;
    let seen = 0;
    let betweenReported = false;
    while (at < bytes.length) {
        if (bytes[at] !== 0xf0) {
            if (!betweenReported) problems.push({ code: 'bytesBetween', offset: at });
            betweenReported = true;
            at++;
            continue;
        }
        // one message: up to its F7, a status byte (the message is cut: the byte starts the next thing) or the end of the file. A message longer than a dump can be is
        // gone through to its end all the same (once: the bytes are visited once), so that what follows it is read from where it ends, and is not read.
        const start = at;
        let end = start + 1;
        let closed = false;
        while (end < bytes.length) {
            const b = bytes[end];
            if (b === 0xf7) {
                closed = true;
                end++;
                break;
            }
            if (b >= 0x80) break;
            end++;
        }
        const length = end - start;
        at = end;
        sawMessage = true;
        seen++;
        if (seen > SYX_MAX_MESSAGES) {
            problems.push({ code: 'limit', offset: start });
            break;
        }
        if (!closed) {
            problems.push({ code: 'cut', offset: start });
            continue;
        }
        if (length > MESSAGE_MAX) {
            problems.push({ code: 'tooLong', offset: start });
            continue;
        }
        const message = bytes.subarray(start, end);
        const format = message.length >= 6 && message[1] === 0x43 && (message[2] & 0xf0) === 0 ? formatOf(message) : null;
        if (!format) {
            problems.push({ code: 'format', offset: start });
            continue;
        }
        // F0, 43, 0n, format, 2 length bytes, the data, the checksum, F7
        if (message.length !== format.dataFrom + format.dataLength + 2) {
            problems.push({ code: 'length', offset: start });
            continue;
        }
        if (family === null) family = format.family;
        else if (family !== format.family) {
            problems.push({ code: 'otherKind', offset: start });
            continue;
        }
        const data = message.subarray(format.dataFrom, format.dataFrom + format.dataLength);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const checksumOk = ((-sum) & 0x7f) === message[message.length - 2];
        if (!checksumOk) problems.push({ code: 'checksum', offset: start });
        const index = messages.length;
        messages.push({ offset: start, length: message.length, kind: format.kind, channel: (message[2] & 0x0f) + 1, checksumOk });
        const chunks = format.kind === 'dx7-single' ? [packDx7Expanded(data)] : Array.from({ length: 32 }, (_, i) => data.subarray(i * VOICE_BYTES, (i + 1) * VOICE_BYTES));
        for (let slot = 0; slot < chunks.length; slot++) {
            if (voices.length >= SYX_MAX_VOICES) {
                problems.push({ code: 'limit', offset: start });
                break;
            }
            voices.push({ voice: readVoice(format.family, chunks[slot]), message: index, slot });
        }
    }
    if (family === null || voices.length === 0) return { ok: false, reason: sawMessage ? 'noVoices' : 'notSyx', problems };
    return { ok: true, bank: { family, voices, messages, problems } };
}

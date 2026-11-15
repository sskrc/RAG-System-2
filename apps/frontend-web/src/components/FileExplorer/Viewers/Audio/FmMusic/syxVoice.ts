/* A voice of a `.syx` file, read from the 128 bytes of a bulk dump (what the file holds) and checked.

   **A file is not trusted.** Every field has a range (the DX7's rates and levels are 0 to 99, its algorithm 0 to 31, ...). A field out of range is
   brought to the nearest end of its range and the voice says so (`warnings`): the synthesizer is given the voice with that done, so the engine's own
   check (apps/fm-audio/syx/wrapper.cpp) refuses nothing a file can make. The bytes of a dump are 7 bits wide (a byte with the high bit is the end of the
   message: syxParse.ts); a name's characters outside the printable ASCII are shown as a space.

   The layouts: the DX7's from Ewan A. Macpherson's 1993 description (Dexed's doc/sysex-format.txt), which agrees with msfa's `UnpackPatch`, and the four-
   operator machines' VMEM from the layout a converter for the TX81Z writes (masanaohayashi/vgm2syx, MIT: the bytes 0 to 72, and the second set of
   fields from 73 to 83) read against the TX81Z manual's table (the operators are OP4, OP2, OP3 and OP1 in that order, and byte 6 of an operator is its
   amplitude modulation, EG bias and velocity sensitivity). **The DX21's and the DX100's VMEM was not checked against a document of its own**, and which of
   the two second-set fields (the EG shift, the waveform) is in the upper bits of byte 73 is read from where the converter clears the OP1 shift. */

import type { SyxFamily } from './syxSniff';

export const VOICE_BYTES = 128;
/** The DX7's one-voice dump holds the voice in its expanded form: the parameters one to a byte (155 of them). */
export const DX7_EXPANDED_BYTES = 155;

export interface SyxWarning {
    /** The field, as the screen names it (`OP3 OUT`). */
    field: string;
    value: number;
    max: number;
}

export interface Dx7Operator {
    /** 6 for the first operator of the dump, down to 1. */
    number: number;
    rates: [number, number, number, number];
    levels: [number, number, number, number];
    breakPoint: number;
    leftDepth: number;
    rightDepth: number;
    leftCurve: number;
    rightCurve: number;
    rateScaling: number;
    ams: number;
    velocity: number;
    level: number;
    /** 'ratio': the frequency is a multiple of the note's; 'fixed': a frequency in Hz. */
    mode: 'ratio' | 'fixed';
    coarse: number;
    fine: number;
    detune: number;
}

export interface Dx7Voice {
    kind: 'dx7';
    name: string;
    operators: Dx7Operator[];
    pitchRates: [number, number, number, number];
    pitchLevels: [number, number, number, number];
    algorithm: number;
    feedback: number;
    oscSync: boolean;
    lfo: { speed: number; delay: number; pitchDepth: number; ampDepth: number; sync: boolean; wave: number };
    pitchSensitivity: number;
    transpose: number;
    packed: Uint8Array;
    warnings: SyxWarning[];
}

export interface Tx81zOperator {
    /** 4, 2, 3, 1: the order of the dump. */
    number: number;
    ar: number;
    d1r: number;
    d2r: number;
    rr: number;
    d1l: number;
    levelScaling: number;
    rateScaling: number;
    egBias: number;
    ame: boolean;
    velocity: number;
    level: number;
    coarse: number;
    detune: number;
    fixed: boolean;
    fixedRange: number;
    fine: number;
    wave: number;
    egShift: number;
}

export interface Tx81zVoice {
    kind: 'tx81z';
    name: string;
    operators: Tx81zOperator[];
    algorithm: number;
    feedback: number;
    lfo: { speed: number; delay: number; pitchDepth: number; ampDepth: number; sync: boolean; wave: number };
    pitchSensitivity: number;
    ampSensitivity: number;
    transpose: number;
    /** The pitch bend range in semitones (0 to 12); the page has no bend wheel, the engine checks it. */
    bendRange: number;
    reverb: number;
    packed: Uint8Array;
    warnings: SyxWarning[];
}

export type SyxVoice = Dx7Voice | Tx81zVoice;

/** A name of a voice: the printable ASCII as it is, anything else a space, the spaces at the end dropped. */
export function voiceName(bytes: ArrayLike<number>, from: number, count: number): string {
    let text = '';
    for (let i = 0; i < count; i++) {
        const byte = bytes[from + i] ?? 0x20;
        text += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ' ';
    }
    return text.replace(/ +$/, '');
}

/** Reads and range-checks fields of a packed voice, writing the corrected value back into the voice's own bytes. */
class Fields {
    readonly warnings: SyxWarning[] = [];
    /** The bits of each byte that some field is read from: what is not is dropped from the voice the engine is given (a bit the format does not use is not a field out of range). */
    readonly used = new Uint8Array(VOICE_BYTES);
    constructor(readonly bytes: Uint8Array) {}

    /** `count` bytes from `at` that are a name's characters: all 7 bits are used. */
    name(at: number, count: number): void {
        for (let i = 0; i < count; i++) this.used[at + i] = 0x7f;
    }

    /** The voice with only the bits that were read, as the engine takes it. */
    canonical(): Uint8Array {
        for (let i = 0; i < VOICE_BYTES; i++) this.bytes[i] &= this.used[i];
        return this.bytes;
    }

    /** `width` bits at `shift` of byte `at`, no larger than `max`. */
    get(at: number, shift: number, width: number, max: number, field: string): number {
        const mask = (1 << width) - 1;
        this.used[at] |= mask << shift;
        const raw = (this.bytes[at] >> shift) & mask;
        if (raw <= max) return raw;
        this.warnings.push({ field, value: raw, max });
        this.bytes[at] = (this.bytes[at] & ~(mask << shift)) | (max << shift);
        return max;
    }
}

const EG_RANGE = 99;

function readDx7Voice(bulk: Uint8Array): Dx7Voice {
    const packed = bulk.slice(0, VOICE_BYTES);
    const f = new Fields(packed);
    const operators: Dx7Operator[] = [];
    for (let i = 0; i < 6; i++) {
        const b = i * 17;
        const n = 6 - i;
        const label = `OP${n}`;
        const quad = (from: number, name: string): [number, number, number, number] => [0, 1, 2, 3].map((k) => f.get(b + from + k, 0, 7, EG_RANGE, `${label} ${name}${k + 1}`)) as [number, number, number, number];
        operators.push({
            number: n,
            rates: quad(0, 'R'),
            levels: quad(4, 'L'),
            breakPoint: f.get(b + 8, 0, 7, 99, `${label} BP`),
            leftDepth: f.get(b + 9, 0, 7, 99, `${label} LD`),
            rightDepth: f.get(b + 10, 0, 7, 99, `${label} RD`),
            leftCurve: f.get(b + 11, 0, 2, 3, `${label} LC`),
            rightCurve: f.get(b + 11, 2, 2, 3, `${label} RC`),
            rateScaling: f.get(b + 12, 0, 3, 7, `${label} RS`),
            detune: f.get(b + 12, 3, 4, 14, `${label} DET`),
            ams: f.get(b + 13, 0, 2, 3, `${label} AMS`),
            velocity: f.get(b + 13, 2, 3, 7, `${label} KVS`),
            level: f.get(b + 14, 0, 7, 99, `${label} OUT`),
            mode: f.get(b + 15, 0, 1, 1, `${label} MODE`) === 1 ? 'fixed' : 'ratio',
            coarse: f.get(b + 15, 1, 5, 31, `${label} CRS`),
            fine: f.get(b + 16, 0, 7, 99, `${label} FINE`),
        });
    }
    const pitch = (from: number, name: string): [number, number, number, number] => [0, 1, 2, 3].map((k) => f.get(from + k, 0, 7, EG_RANGE, `PEG ${name}${k + 1}`)) as [number, number, number, number];
    f.name(118, 10);
    const voice: Dx7Voice = {
        kind: 'dx7',
        name: voiceName(packed, 118, 10),
        operators,
        pitchRates: pitch(102, 'R'),
        pitchLevels: pitch(106, 'L'),
        algorithm: f.get(110, 0, 7, 31, 'ALG'),
        feedback: f.get(111, 0, 3, 7, 'FB'),
        oscSync: f.get(111, 3, 1, 1, 'OKS') === 1,
        lfo: {
            speed: f.get(112, 0, 7, 99, 'LFO SPEED'),
            delay: f.get(113, 0, 7, 99, 'LFO DELAY'),
            pitchDepth: f.get(114, 0, 7, 99, 'LFO PMD'),
            ampDepth: f.get(115, 0, 7, 99, 'LFO AMD'),
            sync: f.get(116, 0, 1, 1, 'LFO SYNC') === 1,
            wave: f.get(116, 1, 3, 5, 'LFO WAVE'),
        },
        pitchSensitivity: f.get(116, 4, 3, 7, 'PMS'),
        transpose: f.get(117, 0, 7, 48, 'TRANSPOSE'),
        packed,
        warnings: f.warnings,
    };
    f.canonical();
    return voice;
}

/**
 * The DX7's one-voice dump holds the 155 parameters expanded, one to a byte; the bulk dump packs them (msfa's `UnpackPatch` is the inverse).
 * The result is for `readDx7Voice`. A byte of the expanded form is masked to the bits the packed form gives its field.
 */
export function packDx7Expanded(expanded: Uint8Array): Uint8Array {
    const out = new Uint8Array(VOICE_BYTES);
    const e = (at: number) => expanded[at] ?? 0;
    for (let i = 0; i < 6; i++) {
        const o = i * 21;
        const b = i * 17;
        for (let k = 0; k < 11; k++) out[b + k] = e(o + k) & 0x7f;
        out[b + 11] = (e(o + 11) & 3) | ((e(o + 12) & 3) << 2);
        out[b + 12] = (e(o + 13) & 7) | ((e(o + 20) & 15) << 3);
        out[b + 13] = (e(o + 14) & 3) | ((e(o + 15) & 7) << 2);
        out[b + 14] = e(o + 16) & 0x7f;
        out[b + 15] = (e(o + 17) & 1) | ((e(o + 18) & 31) << 1);
        out[b + 16] = e(o + 19) & 0x7f;
    }
    for (let k = 0; k < 9; k++) out[102 + k] = e(126 + k) & 0x7f;
    out[111] = (e(135) & 7) | ((e(136) & 1) << 3);
    for (let k = 0; k < 4; k++) out[112 + k] = e(137 + k) & 0x7f;
    out[116] = (e(141) & 1) | ((e(142) & 7) << 1) | ((e(143) & 7) << 4);
    for (let k = 0; k < 11; k++) out[117 + k] = e(144 + k) & 0x7f;
    return out;
}

function readTx81zVoice(bulk: Uint8Array): Tx81zVoice {
    const packed = bulk.slice(0, VOICE_BYTES);
    const f = new Fields(packed);
    const operators: Tx81zOperator[] = [];
    const numbers = [4, 2, 3, 1];
    for (let k = 0; k < 4; k++) {
        const o = k * 10;
        const n = numbers[k];
        const label = `OP${n}`;
        const aced = 73 + k * 2;
        operators.push({
            number: n,
            ar: f.get(o, 0, 7, 31, `${label} AR`),
            d1r: f.get(o + 1, 0, 7, 31, `${label} D1R`),
            d2r: f.get(o + 2, 0, 7, 31, `${label} D2R`),
            rr: f.get(o + 3, 0, 7, 15, `${label} RR`),
            d1l: f.get(o + 4, 0, 7, 15, `${label} D1L`),
            levelScaling: f.get(o + 5, 0, 7, 99, `${label} LS`),
            ame: f.get(o + 6, 6, 1, 1, `${label} AME`) === 1,
            egBias: f.get(o + 6, 3, 3, 7, `${label} EBS`),
            velocity: f.get(o + 6, 0, 3, 7, `${label} KVS`),
            level: f.get(o + 7, 0, 7, 99, `${label} OUT`),
            coarse: f.get(o + 8, 0, 7, 63, `${label} CRS`),
            rateScaling: f.get(o + 9, 3, 2, 3, `${label} RS`),
            detune: f.get(o + 9, 0, 3, 6, `${label} DET`),
            egShift: f.get(aced, 4, 3, 3, `${label} SHFT`),
            fixed: f.get(aced, 3, 1, 1, `${label} FIX`) === 1,
            fixedRange: f.get(aced, 0, 3, 7, `${label} FIXRG`),
            wave: f.get(aced + 1, 4, 3, 7, `${label} OSW`),
            fine: f.get(aced + 1, 0, 4, 15, `${label} FINE`),
        });
    }
    f.name(57, 10);
    const voice: Tx81zVoice = {
        kind: 'tx81z',
        name: voiceName(packed, 57, 10),
        operators,
        algorithm: f.get(40, 0, 3, 7, 'ALG'),
        feedback: f.get(40, 3, 3, 7, 'FB'),
        lfo: {
            speed: f.get(41, 0, 7, 99, 'LFO SPEED'),
            delay: f.get(42, 0, 7, 99, 'LFO DELAY'),
            pitchDepth: f.get(43, 0, 7, 99, 'LFO PMD'),
            ampDepth: f.get(44, 0, 7, 99, 'LFO AMD'),
            sync: f.get(40, 6, 1, 1, 'LFO SYNC') === 1,
            wave: f.get(45, 0, 2, 3, 'LFO WAVE'),
        },
        pitchSensitivity: f.get(45, 4, 3, 7, 'PMS'),
        ampSensitivity: f.get(45, 2, 2, 3, 'AMS'),
        transpose: f.get(46, 0, 7, 48, 'TRANSPOSE'),
        bendRange: f.get(47, 0, 7, 12, 'PBR'),
        reverb: f.get(81, 0, 7, 7, 'REV'),
        packed,
        warnings: f.warnings,
    };
    f.canonical();
    return voice;
}

export function readVoice(family: SyxFamily, bulk: Uint8Array): SyxVoice {
    return family === 'dx7' ? readDx7Voice(bulk) : readTx81zVoice(bulk);
}

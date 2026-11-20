/* The voice formats a person keeps FM voices in, read for the screen (FmVoiceFileViewer.tsx): VOPM's bank (`.opm`, text, many voices), TFM Music Maker's instrument (`.tfi`, 42
   bytes), DefleMask's preset (`.dmp`, 50 or 51 bytes) and Gens KMod's dump (`.y12`, 128 bytes). Nothing here is played: the screen shows the parameters and the envelopes.

   **A file is not trusted.** Every field has a range (the OPN's AR is 0 to 31, its D1L 0 to 15, ...). A field out of range is brought to the nearest end of its range and the voice
   says so (`warnings`), so what the screen draws is always inside what the chip could take. A name is shown with its control characters as spaces. The limits are constants: a file
   is read only up to [`OPM_FILE_MAX`], a bank of more than [`OPM_VOICES_MAX`] voices stops there, and a line is read only up to [`OPM_LINE_MAX`] characters.

   The layouts (facts, not code taken from a program):
   - `.tfi` (Shiru's description of TFM Music Maker's files, spritesmind.net forum, 2007): algorithm, feedback, then operators 1 2 3 4 of ten bytes: MUL, DT (0 to 7, 3 is none),
     TL, RS, AR, D1R, D2R, RR, D1L, SSG-EG (below 8 is off).
   - `.y12` (the same description, which says it was made by looking at files): four blocks of 16 bytes (MUL and DT, TL, AR and RS, D1R, D2R, RR and D1L; the byte after that is read
     as the SSG-EG and the AM bit is bit 7 of the D1R's byte, as the YM2612's registers have them), then the algorithm and the feedback. **Which operator each block is was not found
     in any description**: the screen names them by their place in the file and draws no algorithm.
   - `.dmp` (DefleMask's DMP_SPECS 0x09, 0x0A and the current file): above, in voiceFileSniff.ts. The detune is read as the TFM files have it (0 to 7, 3 is none); the specs do not say.
   - `.opm` (VOPM's text, as 98fmplayer and vgm2x write it and as the screen's own writer does: fmToneFormats.ts): `@:n name`, `LFO: LFRQ AMD PMD WF NFRQ`,
     `CH: PAN FL CON AMS PMS SLOT NE` and the operator lines `M1:` `C1:` `M2:` `C2:` of `AR D1R D2R RR D1L TL KS MUL DT1 DT2 AMS-EN`. M1 C1 M2 C2 are operators 1 to 4 of the
     diagrams (the YM2151's registers have them in the order M1 M2 C1 C2). */

import type { VoiceFileFormat } from './voiceFileSniff';
import { DMP_FILE_MAX, looksLikeDmp, looksLikeTfi, looksLikeY12, OPM_FILE_MAX, TFI_FILE_BYTES, Y12_FILE_BYTES } from './voiceFileSniff';

export const OPM_VOICES_MAX = 1024;
export const OPM_LINE_MAX = 1024;
/** How many characters of a voice's name are kept. */
export const NAME_MAX = 48;

export interface VoiceWarning {
    /** The field as the screen names it (`M1 TL`). */
    field: string;
    /** What the file had (-1 where it was not a number). */
    value: number;
    max: number;
}

export interface VoiceOperator {
    /** `OP1`, `M1`, `#1` (a place in the file that is not known to be an operator's number). */
    label: string;
    ar: number;
    d1r: number;
    d2r: number;
    rr: number;
    d1l: number;
    tl: number;
    /** Rate scaling (KS in the OPM's words, RS in the OPN's). */
    ks: number;
    mul: number;
    /** The detune as a signed number: -3 to +3 (a file that has +4 has +4). */
    dt: number;
    /** The YM2151's second detune; null where the chip has none. */
    dt2: number | null;
    am: 0 | 1;
    /** The SSG-EG byte (bit 3 on, bits 0 to 2 the shape); null where the format has none. */
    ssg: number | null;
}

export interface VoiceFileVoice {
    name: string;
    alg: number;
    fb: number;
    /** Amplitude and pitch modulation sensitivity (AMS, and PMS or FMS); null where the format has none. */
    ams: number | null;
    pms: number | null;
    /** The voice's LFO line (`.opm` only). */
    lfo: { freq: number; amd: number; pmd: number; wave: number; noise: number } | null;
    /** The `CH:` line's pan, slot mask and noise enable (`.opm` only). */
    channel: { pan: number; slot: number; noise: number } | null;
    ops: VoiceOperator[];
    warnings: VoiceWarning[];
}

export type VoiceProblemCode = 'tooManyVoices' | 'incomplete' | 'orphanLine' | 'duplicateLine' | 'longLine' | 'shortLine';

export interface VoiceProblem {
    code: VoiceProblemCode;
    /** The line (1 based) of an `.opm` file the problem is on. */
    line: number;
}

export interface VoiceFile {
    format: VoiceFileFormat;
    /** The chip the voice is for, as the file says (`YM2612`, `YM2151`). */
    chip: 'YM2612' | 'YM2151';
    voices: VoiceFileVoice[];
    problems: VoiceProblem[];
    /** Whether the operators are the diagram's OP1 to OP4 (the `.y12` blocks are not known to be). */
    operatorsNumbered: boolean;
}

export type VoiceFileResult = { ok: true; file: VoiceFile } | { ok: false; reason: 'size' | 'format' | 'unsupported' | 'empty' };

/** The detune of the YM2151 and YM2612 registers (0 to 7: 4 to 7 are the negative ones) as a signed number. */
const detuneOfRegister = (value: number): number => (value < 4 ? value : -(value - 4));

class Fields {
    readonly warnings: VoiceWarning[] = [];

    /** `value` brought into 0..max; a field out of range is a warning. */
    take(field: string, value: number, max: number): number {
        if (Number.isInteger(value) && value >= 0 && value <= max) return value;
        this.warnings.push({ field, value: Number.isFinite(value) ? value : -1, max });
        return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.trunc(value))) : 0;
    }
}

function operator(f: Fields, label: string, v: { ar: number; d1r: number; d2r: number; rr: number; d1l: number; tl: number; ks: number; mul: number; dt: number; dt2: number | null; am: number; ssg: number | null }): VoiceOperator {
    return {
        label,
        ar: f.take(`${label} AR`, v.ar, 31),
        d1r: f.take(`${label} D1R`, v.d1r, 31),
        d2r: f.take(`${label} D2R`, v.d2r, 31),
        rr: f.take(`${label} RR`, v.rr, 15),
        d1l: f.take(`${label} D1L`, v.d1l, 15),
        tl: f.take(`${label} TL`, v.tl, 127),
        ks: f.take(`${label} KS`, v.ks, 3),
        mul: f.take(`${label} MUL`, v.mul, 15),
        dt: v.dt,
        dt2: v.dt2 === null ? null : f.take(`${label} DT2`, v.dt2, 3),
        am: f.take(`${label} AM`, v.am, 1) as 0 | 1,
        ssg: v.ssg === null ? null : f.take(`${label} SSG-EG`, v.ssg, 15),
    };
}

// ---------------------------------------------------------------- .tfi

function parseTfi(bytes: Uint8Array): VoiceFile {
    const f = new Fields();
    const ops: VoiceOperator[] = [];
    for (let i = 0; i < 4; i++) {
        const at = 2 + i * 10;
        const detune = f.take(`OP${i + 1} DT`, bytes[at + 1], 7);
        ops.push(operator(f, `OP${i + 1}`, { mul: bytes[at], dt: detune - 3, tl: bytes[at + 2], ks: bytes[at + 3], ar: bytes[at + 4], d1r: bytes[at + 5], d2r: bytes[at + 6], rr: bytes[at + 7], d1l: bytes[at + 8], ssg: bytes[at + 9], dt2: null, am: 0 }));
    }
    const voice: VoiceFileVoice = { name: '', alg: f.take('ALG', bytes[0], 7), fb: f.take('FB', bytes[1], 7), ams: null, pms: null, lfo: null, channel: null, ops, warnings: f.warnings };
    return { format: 'tfi', chip: 'YM2612', voices: [voice], problems: [], operatorsNumbered: true };
}

// ---------------------------------------------------------------- .y12

function parseY12(bytes: Uint8Array): VoiceFile {
    const f = new Fields();
    const ops: VoiceOperator[] = [];
    for (let i = 0; i < 4; i++) {
        const at = i * 16;
        ops.push(operator(f, `#${i + 1}`, {
            mul: bytes[at] & 15,
            dt: detuneOfRegister((bytes[at] >> 4) & 7),
            tl: bytes[at + 1],
            ar: bytes[at + 2] & 31,
            ks: bytes[at + 2] >> 6,
            d1r: bytes[at + 3] & 31,
            am: bytes[at + 3] >> 7,
            d2r: bytes[at + 4],
            rr: bytes[at + 5] & 15,
            d1l: bytes[at + 5] >> 4,
            ssg: bytes[at + 6],
            dt2: null,
        }));
    }
    const voice: VoiceFileVoice = { name: '', alg: f.take('ALG', bytes[64], 7), fb: f.take('FB', bytes[65], 7), ams: null, pms: null, lfo: null, channel: null, ops, warnings: f.warnings };
    return { format: 'y12', chip: 'YM2612', voices: [voice], problems: [], operatorsNumbered: false };
}

// ---------------------------------------------------------------- .dmp

function parseDmp(bytes: Uint8Array): VoiceFile {
    const f = new Fields();
    const arcade = bytes[0] === 11 && bytes[1] === 8;
    const at = bytes[0] === 10 ? 2 : 3;
    const ops: VoiceOperator[] = [];
    for (let i = 0; i < 4; i++) {
        const o = at + 4 + i * 11;
        const detune = f.take(`OP${i + 1} DT`, arcade ? bytes[o + 8] & 15 : bytes[o + 8], 7);
        ops.push(operator(f, `OP${i + 1}`, {
            mul: bytes[o], tl: bytes[o + 1], ar: bytes[o + 2], d1r: bytes[o + 3], d1l: bytes[o + 4], rr: bytes[o + 5], am: bytes[o + 6], ks: bytes[o + 7],
            dt: detune - 3, dt2: arcade ? bytes[o + 8] >> 4 : null, d2r: bytes[o + 9], ssg: bytes[o + 10],
        }));
    }
    const voice: VoiceFileVoice = { name: '', pms: f.take('PMS', bytes[at], 7), alg: f.take('ALG', bytes[at + 2], 7), fb: f.take('FB', bytes[at + 1], 7), ams: f.take('AMS', bytes[at + 3], 3), lfo: null, channel: null, ops, warnings: f.warnings };
    return { format: 'dmp', chip: arcade ? 'YM2151' : 'YM2612', voices: [voice], problems: [], operatorsNumbered: true };
}

// ---------------------------------------------------------------- .opm

/** Whether a character is one a name does not keep: a control character, a line separator or a mark that turns the text's direction. */
export const isHiddenCharacter = (code: number): boolean =>
    code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);

const printable = (text: string): string => {
    let kept = '';
    for (const character of text) kept += isHiddenCharacter(character.codePointAt(0)!) ? ' ' : character;
    return kept.replace(/\s+/g, ' ').trim();
};

/** The file as text: UTF-8 when it is, otherwise Shift_JIS (the Japanese tools' own), and where the browser knows neither, one byte to a character. */
function decode(bytes: Uint8Array): string {
    for (const label of ['utf-8', 'shift_jis']) {
        try {
            return new TextDecoder(label, { fatal: true }).decode(bytes);
        } catch {
            // the next one
        }
    }
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return text;
}

const OPM_OPERATORS = ['M1', 'C1', 'M2', 'C2'] as const;

interface Partial {
    name: string;
    line: number;
    lfo?: number[];
    channel?: number[];
    ops: (number[] | undefined)[];
}

/** The numbers of a line after its tag: separated by spaces, tabs and commas. A word that is not a number is -1 (a warning the field's range gives). */
function numbersOf(rest: string): number[] {
    return rest.split(/[\s,]+/).filter(Boolean).map((word) => (/^[+-]?\d{1,9}$/.test(word) ? Number(word) : -1));
}

function parseOpm(bytes: Uint8Array): VoiceFile {
    const lines = decode(bytes).split(/\r\n|\r|\n/);
    const problems: VoiceProblem[] = [];
    const voices: VoiceFileVoice[] = [];
    let current: Partial | null = null;
    let orphan = false;
    const finish = () => {
        if (!current) return;
        const c = current;
        current = null;
        if (!c.lfo || !c.channel || c.ops.some((op) => !op)) {
            problems.push({ code: 'incomplete', line: c.line });
            return;
        }
        const f = new Fields();
        const [pan, fl, con, ams, pms, slot, noise] = c.channel;
        const [freq, amd, pmd, wave, nfrq] = c.lfo;
        const ops = OPM_OPERATORS.map((label, i) => {
            const [ar, d1r, d2r, rr, d1l, tl, ks, mul, dt1, dt2, am] = c.ops[i]!;
            return operator(f, label, { ar, d1r, d2r, rr, d1l, tl, ks, mul, dt: detuneOfRegister(f.take(`${label} DT1`, dt1, 7)), dt2, am: am > 0 ? 1 : 0, ssg: null });
        });
        voices.push({
            name: c.name,
            alg: f.take('CON', con, 7),
            fb: f.take('FL', fl, 7),
            ams: f.take('AMS', ams, 3),
            pms: f.take('PMS', pms, 7),
            lfo: { freq: f.take('LFRQ', freq, 255), amd: f.take('AMD', amd, 127), pmd: f.take('PMD', pmd, 127), wave: f.take('WF', wave, 3), noise: f.take('NFRQ', nfrq, 31) },
            channel: { pan: f.take('PAN', pan, 255), slot: f.take('SLOT', slot, 127), noise: f.take('NE', noise, 1) },
            ops,
            warnings: f.warnings,
        });
    };
    for (let index = 0; index < lines.length; index++) {
        let text = lines[index].trim();
        if (text === '' || text.startsWith('//')) continue;
        if (text.length > OPM_LINE_MAX) {
            problems.push({ code: 'longLine', line: index + 1 });
            text = text.slice(0, OPM_LINE_MAX);
        }
        const colon = text.indexOf(':');
        const tag = colon < 0 ? '' : text.slice(0, colon).trim().toUpperCase();
        const rest = colon < 0 ? '' : text.slice(colon + 1);
        if (tag === '@') {
            finish();
            if (voices.length >= OPM_VOICES_MAX) {
                problems.push({ code: 'tooManyVoices', line: index + 1 });
                break;
            }
            // `@:12 Name`: the number is the voice's place in VOPM's bank, and the rest of the line its name
            const match = /^\s*\S+\s*(.*)$/.exec(rest);
            current = { name: printable(match?.[1] ?? '').slice(0, NAME_MAX), line: index + 1, ops: [undefined, undefined, undefined, undefined] };
            continue;
        }
        const operatorIndex = OPM_OPERATORS.indexOf(tag as (typeof OPM_OPERATORS)[number]);
        if (tag !== 'LFO' && tag !== 'CH' && operatorIndex < 0) continue;
        if (!current) {
            if (!orphan) problems.push({ code: 'orphanLine', line: index + 1 });
            orphan = true;
            continue;
        }
        const values = numbersOf(rest);
        const want = tag === 'LFO' ? 5 : tag === 'CH' ? 7 : 11;
        if (values.length < want) {
            problems.push({ code: 'shortLine', line: index + 1 });
            while (values.length < want) values.push(0);
        }
        const kept = values.slice(0, want);
        const duplicate = tag === 'LFO' ? current.lfo : tag === 'CH' ? current.channel : current.ops[operatorIndex];
        if (duplicate) problems.push({ code: 'duplicateLine', line: index + 1 });
        if (tag === 'LFO') current.lfo = kept;
        else if (tag === 'CH') current.channel = kept;
        else current.ops[operatorIndex] = kept;
    }
    finish();
    return { format: 'opm', chip: 'YM2151', voices, problems, operatorsNumbered: true };
}

/** The voices of a file, read for the screen. */
export function parseVoiceFile(format: VoiceFileFormat, bytes: Uint8Array): VoiceFileResult {
    switch (format) {
        case 'tfi':
            return bytes.length !== TFI_FILE_BYTES || !looksLikeTfi(bytes) ? { ok: false, reason: bytes.length === TFI_FILE_BYTES ? 'format' : 'size' } : { ok: true, file: parseTfi(bytes) };
        case 'y12':
            return bytes.length !== Y12_FILE_BYTES || !looksLikeY12(bytes) ? { ok: false, reason: bytes.length === Y12_FILE_BYTES ? 'format' : 'size' } : { ok: true, file: parseY12(bytes) };
        case 'dmp': {
            if (bytes.length > DMP_FILE_MAX || bytes.length < 2) return { ok: false, reason: 'size' };
            if (looksLikeDmp(bytes)) return { ok: true, file: parseDmp(bytes) };
            // a preset of another system (a macro instrument, the SMS's) has no operators
            return { ok: false, reason: bytes[0] <= 11 ? 'unsupported' : 'format' };
        }
        case 'opm': {
            if (bytes.length > OPM_FILE_MAX) return { ok: false, reason: 'size' };
            const file = parseOpm(bytes);
            return file.voices.length === 0 ? { ok: false, reason: 'empty' } : { ok: true, file };
        }
    }
}

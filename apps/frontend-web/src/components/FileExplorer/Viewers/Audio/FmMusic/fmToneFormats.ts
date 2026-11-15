/* A tone as text: the line of MML a PMD song takes, the VOPM form, and a `.opm` file of several.

   The same forms as 98fmplayer's own tone viewer writes (`tonedata_ch_string`: tonedata/tonedata.c), with the
   operators in the order the diagrams and the MML use, OP1 to OP4 (the chip's own order is 1, 3, 2, 4: the
   engine's wrapper makes the same correction, fm-music-viewer-f2a-2026-11-14.md). The numbers are the tone's, as
   the chip has them; a tone from a song file and a tone read off the chip differ in the DT's form, which the
   ones that write it down do not hide. The last column of an operator line is its AMS-EN flag, written from the
   tone's `am` (98fmplayer's own text writes 0; a tone read off the chip has 0 too: libopna has no LFO). */

import type { FmFourOpTone, FmOperator } from './fmView';

const pad = (n: number, width: number): string => String(n).padStart(width, ' ');

const operatorLinePmd = (op: FmOperator): string =>
    ` ${pad(op.ar, 2)} ${pad(op.dr, 2)} ${pad(op.sr, 2)} ${pad(op.rr, 2)} ${pad(op.sl, 2)} ${pad(op.tl, 3)} ${op.ks} ${pad(op.ml, 2)} ${op.dt} ${op.am}`;

/** PMD's tone definition: `@ number alg fb` and a line of ten numbers for each operator. */
export function toneToPmdMml(tone: FmFourOpTone, number: number): string {
    return [`@${pad(number, 3)} ${tone.alg} ${tone.fb}`, ...tone.ops.map(operatorLinePmd)].join('\n');
}

const OPERATOR_NAMES = ['M1', 'C1', 'M2', 'C2'] as const;

const operatorLineVopm = (name: string, op: FmOperator): string =>
    `${name}:${pad(op.ar, 3)} ${pad(op.dr, 3)} ${pad(op.sr, 3)} ${pad(op.rr, 3)} ${pad(op.sl, 3)} ${pad(op.tl, 3)} ${pad(op.ks, 3)} ${pad(op.ml, 3)} ${pad(op.dt, 3)} ${pad(op.dt2 ?? 0, 3)} ${pad(op.am, 3)}`;

/** VOPM's text form of one tone (what its clipboard and `.opm` files hold). `name` follows the number after a space. */
export function toneToVopm(tone: FmFourOpTone, number: number, name = ''): string {
    return [
        `@:${number}${name ? ` ${name}` : ''}`,
        'LFO:  0   0   0   0   0',
        `CH: 64 ${pad(tone.fb, 3)} ${pad(tone.alg, 3)} ${pad(tone.ams ?? 0, 3)} ${pad(tone.pms ?? 0, 3)} 120   0`,
        ...tone.ops.map((op, i) => operatorLineVopm(OPERATOR_NAMES[i], op)),
    ].join('\n');
}

const OPM_HEADER = [
    '//MiOPMdrv sound bank Paramer Ver2002.04.22',
    '//LFO: LFRQ AMD PMD WF NFRQ',
    '//@:[Num] [Name]',
    '//CH: PAN\tFL CON AMS PMS SLOT NE',
    '//[OPname]: AR D1R D2R RR D1L TL KS MUL DT1 DT2 AMS-EN',
];

/** A `.opm` file (VOPM's bank): the tones in order, numbered from 0 (the file's own numbers are in the names). */
export function tonesToOpmFile(tones: readonly { tone: FmFourOpTone; name: string }[]): string {
    const body = tones.map((entry, i) => toneToVopm(entry.tone, i, entry.name));
    return [...OPM_HEADER, '', ...body.flatMap((text) => [text, ''])].join('\n');
}

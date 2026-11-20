// Voice files made by hand for the tests (fm-music-viewer-f11-2026-11-20.md): each is the format's layout written out, so a test is held to the layout and not to the parser.

/** A `.dmp` of version 11 for the Genesis (system 2) or the YM2151 (system 8): 51 bytes. */
export function dmpFile(system = 2): Uint8Array {
    const file = [11, system, 1, 3, 5, 4, 2];
    for (let i = 0; i < 4; i++) file.push(1 + i, 40 + i, 31 - i, 10, 4, 7 - i, i & 1, 1, system === 8 ? 0x20 | (3 + i) : 3 + (i & 1), 2, i === 3 ? 12 : 0);
    return Uint8Array.from(file);
}

export function dmpV10(): Uint8Array {
    return Uint8Array.from([10, 1, ...dmpFile().subarray(3)]);
}

export function dmpV9(): Uint8Array {
    return Uint8Array.from([9, 1, 1, ...dmpFile().subarray(3)]);
}

export function tfiFile(): Uint8Array {
    const file = [4, 5];
    for (let i = 0; i < 4; i++) file.push(1 + i, 3 + i, 30 - i, 1, 31, 8 + i, 2, 6, 4, i === 0 ? 8 : 0);
    return Uint8Array.from(file);
}

export function y12File(): Uint8Array {
    const file: number[] = [];
    for (let i = 0; i < 4; i++) file.push(0x31 + i, 30 + i, 0x5f, 0x88, 2, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    file.push(4, 5);
    while (file.length < 128) file.push(0);
    return Uint8Array.from(file);
}

const text = (lines: string[]): Uint8Array => new TextEncoder().encode(lines.join('\r\n') + '\r\n');

/** One voice of VOPM's text. */
export function opmVoice(n: number, name: string): string[] {
    return [
        `@:${n} ${name}`,
        'LFO: 0 0 0 0 0',
        'CH: 64 5 4 0 0 120 0',
        'M1: 31 5 0 7 4 20 1 1 3 0 0',
        'C1: 31 5 2 7 4 0 1 2 3 0 1',
        'M2: 25 6 0 7 4 22 1 3 2 1 0',
        'C2: 31 5 0 7 4 0 1 4 4 0 0',
    ];
}

export function opmFile(count = 2): Uint8Array {
    const lines = ['//MiOPMdrv sound bank Paramer Ver2002.04.22', '//LFO: LFRQ AMD PMD WF NFRQ', ''];
    for (let i = 0; i < count; i++) lines.push(...opmVoice(i, `Voice ${i}`), '');
    return text(lines);
}

export const opmText = text;

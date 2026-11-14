/* What the `.m` sniff is measured against: PMD files (the CC0 songs of scripts/fm-audio/pmd-test/fixtures/ and small songs
   laid out as the format lays them out), and what else a file called `.m` is (MATLAB, Objective-C and Mercury text in the
   encodings such files come in), and what is not a text at all. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
export const FIXTURES = here('../../../../../../../../../scripts/fm-audio/pmd-test/fixtures/');

export const fixture = (name: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));
export const fixturesPresent = (): boolean => fs.existsSync(path.join(FIXTURES, 'LOFI3.M2'));

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

export interface PmdShape {
    /** The chip byte: 0 the YM2608, 1 the X68000's YM2151. */
    chip?: number;
    /** The song has a tone table (the header is 0x1a bytes); without one it is 0x18 and the first part's address says so. */
    tone?: boolean;
    /** Bytes of music in each of the 11 parts (the part ends with 0x80; the others are rests). */
    partBytes?: number[];
    /** Bytes between the last part and the tone table. */
    tail?: number;
    /** How the parts are laid: after the header one after the other (as pmdc compiles them), or after one shared end that parts with no music point to (as our own songs are). */
    layout?: 'compiled' | 'shared-end';
}

/** A PMD song as the compiler lays it out: the header, the 11 parts one after another, the rhythm table, the tone table. */
export function pmdSong({ chip = 0, tone = true, partBytes = [], tail = 6, layout = 'compiled' }: PmdShape = {}): Uint8Array {
    const headerEnd = tone ? 0x1a : 0x18;
    const body: number[] = new Array(headerEnd).fill(0);
    const put16 = (at: number, value: number) => {
        body[at] = value & 255;
        body[at + 1] = (value >> 8) & 255;
    };
    const sharedEnd = body.length;
    if (layout === 'shared-end') body.push(0x80);
    for (let part = 0; part < 11; part++) {
        const music = partBytes[part] ?? 0;
        if (layout === 'shared-end' && music === 0) {
            put16(part * 2, sharedEnd);
            continue;
        }
        put16(part * 2, body.length);
        for (let i = 0; i < music; i++) body.push(0x0f, 0x10);
        body.push(0x80);
    }
    put16(0x16, body.length);
    for (let i = 0; i < tail; i++) body.push(0);
    if (tone) put16(0x18, body.length);
    body.push(0x00, 0xff);
    return Uint8Array.from([chip, ...body]);
}

const MATLAB = [
    '% Plot a damped sine\nfunction y = damped(t, zeta)\n  y = exp(-zeta * t) .* sin(2 * pi * t);\nend\n',
    'clear all; close all; clc;\nx = linspace(0, 10, 100);\nplot(x, sin(x));\nxlabel(\'x\'); ylabel(\'sin(x)\');\n',
    'function [q, r] = divide(a, b)\n    q = floor(a / b);\n    r = mod(a, b);\nend\n',
    '%% Section one\nA = magic(4);\ndisp(A)\n',
    'classdef Account < handle\n  properties\n    Balance = 0\n  end\nend\n',
];

const OBJC = [
    '#import <Foundation/Foundation.h>\n\n@interface Greeter : NSObject\n- (void)greet;\n@end\n\n@implementation Greeter\n- (void)greet { NSLog(@"hello"); }\n@end\n',
    '// main.m\n#import <UIKit/UIKit.h>\nint main(int argc, char * argv[]) {\n  @autoreleasepool { return UIApplicationMain(argc, argv, nil, nil); }\n}\n',
    '#include <stdio.h>\nint main(void) { printf("hi\\n"); return 0; }\n',
];

const MERCURY = [
    ':- module hello.\n:- interface.\n:- import_module io.\n:- pred main(io::di, io::uo) is det.\n:- implementation.\nmain(!IO) :- io.write_string("Hello\\n", !IO).\n',
    ':- module list_sum.\n:- interface.\n:- import_module list, int.\n:- func sum(list(int)) = int.\n:- implementation.\nsum([]) = 0.\nsum([X | Xs]) = X + sum(Xs).\n',
];

/** Macaulay2 source: its files are called `.m2`, as PMD's songs are. */
const MACAULAY2 = [
    'R = QQ[x,y,z]\nI = ideal(x^2 - y*z, x*y - z^2)\nres I\n',
    '-- a comment\nneedsPackage "Polyhedra"\nf = (n) -> if n < 2 then n else f(n-1) + f(n-2)\nprint f 10\n',
];

const JAPANESE = '% 日本語のコメント: 減衰する正弦波\nx = 1;\n';

const utf16 = (text: string, bigEndian: boolean, bom: boolean): Uint8Array => {
    const out: number[] = bom ? (bigEndian ? [0xfe, 0xff] : [0xff, 0xfe]) : [];
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (bigEndian) out.push(unit >> 8, unit & 255);
        else out.push(unit & 255, unit >> 8);
    }
    return Uint8Array.from(out);
};

const withBom = (text: string): Uint8Array => Uint8Array.from([0xef, 0xbb, 0xbf, ...bytesOf(text)]);
const crlf = (text: string): Uint8Array => bytesOf(text.replace(/\n/g, '\r\n'));

/** Texts a file named `.m` is, by their source: every one must open as text. */
export function textCorpus(): { name: string; bytes: Uint8Array }[] {
    const out: { name: string; bytes: Uint8Array }[] = [];
    const all = [...MATLAB.map((t, i) => ['matlab', i, t] as const), ...OBJC.map((t, i) => ['objc', i, t] as const), ...MERCURY.map((t, i) => ['mercury', i, t] as const), ...MACAULAY2.map((t, i) => ['macaulay2', i, t] as const)];
    for (const [kind, i, text] of all) {
        out.push({ name: `${kind}-${i}-utf8`, bytes: bytesOf(text) });
        out.push({ name: `${kind}-${i}-bom`, bytes: withBom(text) });
        out.push({ name: `${kind}-${i}-crlf`, bytes: crlf(text) });
        out.push({ name: `${kind}-${i}-utf16le-bom`, bytes: utf16(text, false, true) });
        out.push({ name: `${kind}-${i}-utf16be-bom`, bytes: utf16(text, true, true) });
        out.push({ name: `${kind}-${i}-utf16le`, bytes: utf16(text, false, false) });
        out.push({ name: `${kind}-${i}-utf16be`, bytes: utf16(text, true, false) });
    }
    out.push({ name: 'japanese-utf8', bytes: bytesOf(JAPANESE) });
    out.push({ name: 'japanese-utf16be', bytes: utf16(JAPANESE, true, false) });
    out.push({ name: 'japanese-utf16le', bytes: utf16(JAPANESE, false, false) });
    // eleven ASCII characters first (the addresses of eleven parts of 0x20 to 0x7e), then characters with a 0x80 byte in them (U+4E80: 変, U+5180, U+6280)
    out.push({ name: 'ascii-then-kanji-utf16be', bytes: utf16('% a comment: \u4e80\u5180\u6280 and more text\n', true, false) });
    out.push({ name: 'ascii-then-kanji-utf16le', bytes: utf16('% a comment: \u4e80\u5180\u6280 and more text\n', false, false) });
    out.push({ name: 'empty', bytes: new Uint8Array(0) });
    out.push({ name: 'one-byte', bytes: Uint8Array.of(0x25) });
    out.push({ name: 'blank-lines', bytes: bytesOf('\n'.repeat(500)) });
    // a long file: the head is only its first 64 KiB
    out.push({ name: 'long-matlab', bytes: bytesOf(MATLAB[0].repeat(2000)) });
    return out;
}

/** A small deterministic pseudo-random stream (so a failure can be run again). */
export function randomBytes(seed: number, length: number): Uint8Array {
    let x = seed >>> 0 || 1;
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        x ^= x << 13;
        x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5;
        x >>>= 0;
        out[i] = x & 255;
    }
    return out;
}

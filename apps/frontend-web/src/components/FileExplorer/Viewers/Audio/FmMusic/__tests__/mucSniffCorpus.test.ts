/* The sniff of `.muc` is written twice, in the viewer (mucText.ts `looksLikeMuc`) and on the server (rag-core `song_text::looks_like_muc`), and the two must say
   the same of every file: a file the explorer opens as a song must be one the server calls a song, and the other way round. This holds them to one corpus:
   `scripts/fm-audio/muc-test/sniff-corpus.tsv` (a verdict and the bytes in hex, a line each), which this test checks against the viewer's sniff and the Rust test
   of song_text.rs checks against the server's. The corpus is the songs, the songs changed a byte at a time, and the texts that are not MML.
   `UPDATE_MUC_GOLDEN=1` writes it.

   The tags are held the same way (`tags-corpus.tsv`: the bytes in hex, then the title, the composer, the author and the comment the viewer reads, as the page would show
   them; the Rust test of `song_tags.rs` reads the same lines and must read the same words). The rule is one: a tag is any line that begins `#name` wherever it is
   (a macro's body too), the first of each name is the tag and stays empty if it is empty, and the comment is the first `#comment`. */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileMuc } from '../mucCompile';
import { isUnprintable } from '../fmSongText';
import { looksLikeMuc } from '../mucText';
import { songBytes, songNames, TEST_DIR, textBytes } from './mucTestSupport';

const CORPUS = path.join(TEST_DIR, 'sniff-corpus.tsv');
const TAGS = path.join(TEST_DIR, 'tags-corpus.tsv');

function lcg(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
        return a / 4294967296;
    };
}

const TEXTS = [
    '#title x\nA t200 @1 o4 c\n',
    'A t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n',
    '#title x\n#composer y\n',
    'A t200 @1 o4 c\n',
    'A quick brown fox\nB jumps over\nC the lazy dog\n',
    '# Heading\n\nA list of things t2 o3\n',
    '#include <stdio.h>\nint main() { return 0; }\n',
    '#title x\nA hello world, a title.\n',
    'id,name\n1,"A t200 @1"\n',
    '{"A": "t200 @1 o4"}\n',
    '#title x\nA t200 @1 o4 c\n\u0000',
    '#title x\nA t200 @1 o4 c\n\u001b[0m',
    '#title x\nA t200 日本語 @1\n',
    '#title x\nA t200 @1 o4 c ; 日本語のコメント\n',
    '#title x\r\nA t200 @1 o4 c\r\n',
    '#title x\rA t200 @1 o4 c\r',
    '  #  Title  x\n   A    t200 @1 o4 c   \n',
    '#*1{c d}\n#title x\nAB t200 @1 *1\n',
    '#title x\nABCDEFGHIJKA t200 @1\n',
    '#title x\nL t200 @1\n',
    '#unknown x\nA t200 @1\n',
    '#driver mucomDotNET\nA t200 @1 o4 c\n',
    'A t200 @1 o4 c\x1a',
    'A t200 @1\to4\tc\n#title\tx\n',
    '\n\n\n#title x\n\n\nA t200 @1 o4 c\n',
    'A c d e f g\nB c d e f g\nC c d e f g\n',
    'A o4\nB o4\nC o4\n',
    'A @1\nB @2\nC @3\nD @4\n',
    'A v15\n',
    '#title\nA t1\n',
    '#t\nA t1\n',
    // a byte order mark at the start: the first line is the line it begins
    '\ufeff#title x\nA t200 @1 o4 c\n',
    '\ufeffA t200 @1 o4 c\nB t200 @2 o3 d\nC t200 v15 o2 e\n',
    '\ufeff; a comment\n#title x\nA t200 @1 o4 c\n',
    '\ufeffA t200 @1 o4 c\n',
    // 0x1a ends a file with no line break before it
    '#title x\nA t200 @1 o4 c\x1a',
    '#title x\nA t200 @1 o4 c\x1a\x1a\x1a',
    '\ufeff#title x\nA t200 @1 o4 c\x1a',
    '#title x\x1a\nA t200 @1 o4 c\n',
    // U+2028 and U+2029 in a comment, and in the MML itself (in a tag's value the viewer and the server clean the text up differently: that is how it is shown, not what the tag is)
    '#title x\nA t200 @1 o4 c ; a\u2028b\n',
    '#title x\nA t200 @1 o4 c ; a\u2029b\n',
    '#title x\nA t200 @1 o4\u2028c\n',
    'A t200 @1 o4 c ; \u2028\nB t200 @2 o3 d ; \u2029\nC t200 v15 o2 e\n',
    // the tags: the first of a name decides, empty or not; a tag inside a macro's body is a tag; the comment is the first #comment and #memo is nothing
    '#title\n#title second\nA t200 @1 o4 c\n',
    '#title first\n#title second\n#composer c1\n#composer c2\n#author a1\n#author a2\nA t200 @1 o4 c\n',
    '#comment one\n#comment two\n#memo three\nA t200 @1 o4 c\n',
    '#memo only\nA t200 @1 o4 c\n',
    '#*1{ c\n#title inner\n d }\n#title outer\nA t200 @1 o4 *1\n',
    '#*1{ c\n#title inner\n d }\nA t200 @1 o4 *1\n#title late\n',
    '#title   spaced   value  \nA t200 @1 o4 c\n',
    '#title\u3000wide\u3000\nA t200 @1 o4 c\n',
    '#title \u3000\n#title second\nA t200 @1 o4 c\n',
    '#title \u3000wide\u3000\nA t200 @1 o4 c\n',
    '\ufeff#title 日本語のタイトル\n#composer 作曲者\n#author 編曲者\n#comment コメント\nA t200 @1 o4 c\n',
    '#title x\n#TITLE y\n# Composer z\nA t200 @1 o4 c\n',
];

/** A file of Japanese text that is longer than the 64 KiB the sniff and the tags are read from, with its tags in the first lines. */
function longJapanese(): Uint8Array {
    let text = '#title 長い日本語のタイトル\n#composer 作曲者\n#comment コメントの一行目\nA t200 @1 o4 c\n';
    while (new TextEncoder().encode(text).length < 66000) text += '; 注釈の行 日本語の文字が続く\n';
    return textBytes(text);
}

function corpus(): Uint8Array[] {
    const r = lcg(2026);
    const out: Uint8Array[] = [...TEXTS.map(textBytes), longJapanese()];
    for (const name of songNames()) {
        const bytes = songBytes(name);
        out.push(bytes);
        for (let i = 0; i < 60; i++) {
            const copy = Array.from(bytes);
            for (let k = 1 + Math.floor(r() * 4); k > 0; k--) {
                const at = Math.floor(r() * copy.length);
                const kind = Math.floor(r() * 4);
                if (kind === 0) copy.splice(at, 1);
                else if (kind === 1) copy.splice(at, 0, [0x41, 0x23, 0x3b, 0x0a, 0x20, 0x00, 0x1b, 0xe3, 0x7e, 0x40][Math.floor(r() * 10)]);
                else if (kind === 2) copy[at] = Math.floor(r() * 256);
                else copy.length = at;
            }
            out.push(Uint8Array.from(copy));
        }
    }
    return out;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** What the page would show of a tag: no hidden or control characters, no replacement character, runs of white space made one, the ends trimmed. */
const shown = (text: string | undefined): string => Array.from(text ?? '').filter((char) => char !== '\ufffd' && !isUnprintable(char.codePointAt(0) ?? 0)).join('').replace(/\s+/g, ' ').trim().slice(0, 512);

/** A line of the tags corpus: the bytes, then the title, the composer, the author and the comment; `-` for a file the sniff does not take. */
function tagsLine(bytes: Uint8Array): string {
    if (!looksLikeMuc(bytes)) return `${hex(bytes)}\t-`;
    const tags = compileMuc(bytes).tags;
    return [hex(bytes), shown(tags.title), shown(tags.composer), shown(tags.author), shown(tags.comment)].join('\t');
}

describe('the viewer\'s sniff agrees with the corpus the server\'s is held to', () => {
    it('reads the tags the corpus says (the server reads the same lines)', () => {
        const lines = corpus().map(tagsLine);
        if (process.env.UPDATE_MUC_GOLDEN === '1') {
            fs.writeFileSync(TAGS, `${lines.join('\n')}\n`);
            return;
        }
        const committed = fs.readFileSync(TAGS, 'utf8').trimEnd().split('\n');
        expect(lines).toEqual(committed);
        const withTags = committed.filter((line) => !line.endsWith('\t-'));
        expect(withTags.length).toBeGreaterThan(100);
        expect(withTags.filter((line) => line.split('\t')[1] !== '').length).toBeGreaterThan(50);
    });

    it('says what the corpus says of every file in it', () => {
        const lines = corpus().map((bytes) => `${looksLikeMuc(bytes) ? 'yes' : 'no'}\t${hex(bytes)}`);
        if (process.env.UPDATE_MUC_GOLDEN === '1') {
            fs.writeFileSync(CORPUS, `${lines.join('\n')}\n`);
            return;
        }
        const committed = fs.readFileSync(CORPUS, 'utf8').trimEnd().split('\n');
        expect(committed.length).toBe(lines.length);
        expect(lines).toEqual(committed);
        // the corpus has both kinds, and many of each
        expect(committed.filter((line) => line.startsWith('yes')).length).toBeGreaterThan(100);
        expect(committed.filter((line) => line.startsWith('no')).length).toBeGreaterThan(100);
    });
});

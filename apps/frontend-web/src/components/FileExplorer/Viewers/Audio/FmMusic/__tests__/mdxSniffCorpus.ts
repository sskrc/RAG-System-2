/* What the `.mdx` sniff is measured against: MDX songs laid out as the format lays them out (apps/fm-audio/mdx: mdxSniff.ts), and what else a file
   called `.mdx` is (Markdown with JSX components, in the encodings such files come in), and what is not a text at all. */

import { textCorpus } from './pmdSniffCorpus';

const latin1 = (text: string): number[] => Array.from(text, (c) => c.charCodeAt(0) & 255);
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

export interface MdxShape {
    title?: string;
    /** The name of the PDX file as written (none: the song names no file). */
    pdx?: string;
    /** 9 tracks, or 16 (the PCM8 mode: the first track begins with 0xe8). */
    pcm8?: boolean;
    /** Bytes of data in each track (a track with none is the shared `f1 00`). */
    trackBytes?: number;
    voices?: number;
    /** Overrides: the offsets as written (from the end of the name), by field: 'voices', or the track's number. */
    offsets?: Partial<Record<string, number>>;
}

/** An MDX song: the title, CR LF 0x1a, the name of the PDX, 0, the offsets, the tracks, the voices. */
export function mdxSong({ title = 'a song', pdx = '', pcm8 = false, trackBytes = 6, voices = 1, offsets = {} }: MdxShape = {}): Uint8Array {
    const count = pcm8 ? 16 : 9;
    const head = [...latin1(title), 0x0d, 0x0a, 0x1a, ...latin1(pdx), 0];
    const headerSize = 2 + 2 * count;
    const body: number[] = [];
    const starts: number[] = [];
    for (let t = 0; t < count; t++) {
        starts.push(headerSize + body.length);
        if (t === 0 && pcm8) body.push(0xe8);
        // a note and its length and rests, then the end of the track
        for (let i = 0; i < trackBytes; i++) body.push(i % 2 === 0 ? 0x80 + 12 * 4 + (i % 12) : 0x07);
        body.push(0xf1, 0x00);
    }
    const voiceAt = headerSize + body.length;
    for (let v = 0; v < voices; v++) body.push(v, 0x3c, 0x0f, ...new Array(24).fill(1));
    const header = [0, 0];
    const set16 = (at: number, value: number) => {
        header[at] = (value >> 8) & 255;
        header[at + 1] = value & 255;
    };
    set16(0, offsets.voices ?? voiceAt);
    for (let t = 0; t < count; t++) {
        header.push(0, 0);
        set16(2 + 2 * t, offsets[String(t)] ?? starts[t]);
    }
    return Uint8Array.from([...head, ...header, ...body]);
}

/** What else a `.mdx` file is: Markdown with JSX, in the encodings it comes in. */
export function mdxTextCorpus(): { name: string; bytes: Uint8Array }[] {
    const page = '---\ntitle: Hello\n---\n\nimport { Chart } from "./chart"\n\n# Hello\n\nSome *Markdown* with a <Chart data={[1, 2, 3]} /> in it.\n\n```js\nconsole.log(1);\n```\n';
    const utf16le = (text: string) => {
        const out = new Uint8Array(2 + text.length * 2);
        out.set([0xff, 0xfe]);
        for (let i = 0; i < text.length; i++) {
            out[2 + 2 * i] = text.charCodeAt(i) & 255;
            out[3 + 2 * i] = text.charCodeAt(i) >> 8;
        }
        return out;
    };
    return [
        { name: 'markdown with JSX', bytes: bytesOf(page) },
        { name: 'markdown, Japanese', bytes: bytesOf('# 見出し\n\n本文 <Note>注意</Note>\n') },
        { name: 'UTF-16 with a byte order mark', bytes: utf16le(page) },
        { name: 'a CR LF text that is long enough to be a song', bytes: bytesOf('Title\r\n\r\nNext line\r\n'.repeat(40)) },
        { name: 'an empty file', bytes: new Uint8Array(0) },
        { name: 'one line', bytes: bytesOf('export const a = 1\n') },
        ...textCorpus().map(({ name, bytes }) => ({ name: `the PMD sniff's: ${name}`, bytes })),
    ];
}

/* The text of a `.muc` file (MUCOM88's MML), as the compiler reads it, and the sniff that tells one from the other text files that
   share the extension.

   Nothing here is MUCOM88's code: the line forms (tags, macro definitions, tone definitions, part lines) are the facts of the MML
   reference of Open MUCOM88's wiki (fm-music-viewer-f14c-2026-11-15.md has the table). The file is somebody else's: its size is bounded
   before anything is read, its bytes are decoded as UTF-8 when they are UTF-8 and as Shift_JIS when they are not, a control character is
   a space (and is said), and a line is cut where it is longer than any MML line is.

   `.muc` is also the extension of text files of other kinds (and of MUCOM88's own data in other forms), so `looksLikeMuc` is strict:
   a known tag and a part line with MML in it, or several part lines that are plainly MML. What does not pass stays the text it was. */

/** The largest `.muc` the engine reads (the file is text; a song is some tens of KiB). */
export const MUC_SONG_MAX = 256 * 1024;
/** A line is read this far; the rest of it is dropped and said. */
export const MUC_LINE_MAX = 8192;
/** A file has this many lines at most; the rest is not read, and it is said. */
const MUC_LINES_MAX = 20000;
/** What the preview reads of a file: a longer file may be the start of a longer one. */
const HEAD_MAX = 64 * 1024;

/** The tags the reference names: the table of tags in the wiki's About-MUCOM88-Windows, all 17 of them and no other. Others are kept as information. */
const MUC_KNOWN_TAGS: readonly string[] = [
    'mucom88', 'title', 'composer', 'author', 'voice', 'pcm', 'date', 'time', 'comment', 'driver', 'invert', 'album', 'copyright',
    'ver', 'mucver', 'mmlhash', 'uuid',
];

export interface MucLine {
    /** 1-based. */
    line: number;
    /** The text of the line (a control character made a space), cut at MUC_LINE_MAX. */
    text: string;
}

export interface MucDecoded {
    lines: MucLine[];
    /** The text had control characters (the line numbers of the first few). */
    controlLines: number[];
    /** Lines were cut for being too long. */
    longLines: number[];
    /** The file had more lines than are read. */
    truncated: boolean;
    /** 'utf-8' or 'shift_jis'. */
    encoding: string;
}

function decodeBytes(bytes: Uint8Array): { text: string; encoding: string } {
    let start = 0;
    // a UTF-8 byte order mark is not text
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
    let end = bytes.length;
    // MS-DOS and the PC-8801's N88-BASIC end a text file with 0x1a
    while (end > start && bytes[end - 1] === 0x1a) end--;
    const view = bytes.subarray(start, end);
    try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(view), encoding: 'utf-8' };
    } catch {
        // not UTF-8 (a Shift_JIS file, or one that mixes the two: the MML is ASCII in both, and what is garbled is a comment)
    }
    try {
        return { text: new TextDecoder('shift_jis').decode(view), encoding: 'shift_jis' };
    } catch {
        // a runtime with no Shift_JIS decoder: the ASCII part is the MML
        return { text: Array.from(view, (byte) => (byte < 0x80 ? String.fromCharCode(byte) : '?')).join(''), encoding: 'ascii' };
    }
}

/** Splits the bytes of a file into lines. The caller has checked the size. */
export function decodeMuc(bytes: Uint8Array): MucDecoded {
    const { text, encoding } = decodeBytes(bytes);
    const lines: MucLine[] = [];
    const controlLines: number[] = [];
    const longLines: number[] = [];
    let truncated = false;
    let at = 0;
    let number = 0;
    while (at <= text.length) {
        if (number >= MUC_LINES_MAX) {
            truncated = at < text.length;
            break;
        }
        let end = at;
        while (end < text.length && text.charCodeAt(end) !== 0x0a && text.charCodeAt(end) !== 0x0d) end++;
        number++;
        let raw = text.slice(at, end);
        if (raw.length > MUC_LINE_MAX) {
            raw = raw.slice(0, MUC_LINE_MAX);
            if (longLines.length < 8) longLines.push(number);
        }
        // a control character (a NUL, an escape) is a space; a tab is kept
        let cleaned = '';
        let hadControl = false;
        for (let i = 0; i < raw.length; i++) {
            const code = raw.charCodeAt(i);
            if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
                cleaned += ' ';
                hadControl = true;
            } else {
                cleaned += raw[i];
            }
        }
        if (hadControl && controlLines.length < 8) controlLines.push(number);
        lines.push({ line: number, text: cleaned });
        // CR LF, CR and LF are each one break
        if (end >= text.length) break;
        at = text.charCodeAt(end) === 0x0d && text.charCodeAt(end + 1) === 0x0a ? end + 2 : end + 1;
    }
    return { lines, controlLines, longLines, truncated, encoding };
}

/** The part letters of the YM2608 (A to K). */
export const MUC_PART_LETTERS = 'ABCDEFGHIJK';

/** A part line: one to eleven part letters, then white space, then MML. (`[^]*`, not `.*`: a `.` does not match U+2028 and U+2029, which a comment may have, and the server's sniff does not tell them apart.) */
export const PART_LINE = /^[ \t]*([A-K]{1,11})[ \t]+([^]*)$/;

/** The characters MML is written with (the reference's commands); a line with another character in it is not MML. */
const MML_CHARS = /^[A-Za-z0-9@%^&|{}()[\]<>/\\*+\-=.,$:!" \t]+$/;
/** A command a part line shows that prose does not: a tempo, a tone, an octave, a length, a volume, a clock. */
const MML_MARK = /(?:[tT]\d|@\d|o\d|l\d|v\d|C\d)/;

function withoutComment(text: string): string {
    const at = text.indexOf(';');
    return at < 0 ? text : text.slice(0, at);
}

/** Whether a line is a part line with MML in it. */
export function isMmlLine(text: string): boolean {
    const match = PART_LINE.exec(text);
    if (!match) return false;
    const body = withoutComment(match[2]).replace(/[ \t]+$/, '');
    return body.length > 0 && MML_CHARS.test(body) && MML_MARK.test(body);
}

/** The name of a tag line (`#title …`): lower case, or null. A macro definition (`#*1{…}`) is not a tag. */
export function tagNameOf(text: string): string | null {
    const match = /^[ \t]*#[ \t]*([A-Za-z][A-Za-z0-9_]*)(?=[ \t]|$)/.exec(text);
    return match ? match[1].toLowerCase() : null;
}

/** The control characters and NULs make a text file not MML at all: they are never in a hand-written `.muc`. */
function plainText(head: Uint8Array): boolean {
    for (const byte of head) {
        if (byte === 0x00 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x1a) || byte === 0x7f) return false;
    }
    return true;
}

/**
 * Whether the first bytes of a `.muc` file are MUCOM88's MML. Strict: a known tag line and a part line that is MML, or three part lines that are
 * MML. The preview reads 64 KiB: a longer file is judged by what it starts with.
 */
export function looksLikeMuc(head: Uint8Array): boolean {
    if (head.length === 0 || head.length > MUC_SONG_MAX || !plainText(head)) return false;
    const decoded = decodeMuc(head.length >= HEAD_MAX ? head.subarray(0, head.lastIndexOf(0x0a) > 0 ? head.lastIndexOf(0x0a) : head.length) : head);
    let tag = false;
    let mml = 0;
    for (const { text } of decoded.lines) {
        const name = tagNameOf(text);
        if (name && MUC_KNOWN_TAGS.includes(name)) tag = true;
        if (isMmlLine(text)) mml++;
    }
    return (tag && mml >= 1) || mml >= 3;
}

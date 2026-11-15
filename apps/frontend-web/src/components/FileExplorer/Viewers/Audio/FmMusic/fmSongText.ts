/* The song's own words, made fit to show.

   A song file's text is the composer's bytes, in Shift_JIS for the PC-98 formats; the engine passes them on
   undecoded (engine-protocol.ts). They are decoded here, and shown as text (React escapes it: nothing of it is
   ever HTML). What is not printable is dropped: a title with an escape code in it is a title with the code gone. */

export interface FmSongText {
    title: string;
    composer: string;
    arranger: string;
    memo: string[];
    /** A line the header shows beside the title for as long as the song is open, where the engine has to say something before the song is played (a player that is an approximation, and what it does not play). Already in the language of the page. */
    caveat?: string;
}

/** The most bytes of one line that are read: a song's memo line is a few dozen characters. */
const MAX_TEXT_BYTES = 1024;

/** The longest a line is kept, in characters. */
export const MAX_LINE_CHARS = 512;

/**
 * Control characters, and the Unicode characters that can reorder or hide what is shown around them (zero-width
 * and bidirectional controls, the line and paragraph separators, the byte order mark). A line break is a line
 * break; the rest of the controls are dropped.
 */
export function isUnprintable(code: number): boolean {
    if (code === 0x09 || code === 0x0a) return false;
    return code < 0x20
        || (code >= 0x7f && code <= 0x9f)
        // the soft hyphen and the Arabic letter mark show nothing; the invisible operators too
        || code === 0x00ad || code === 0x061c || (code >= 0x2060 && code <= 0x2064)
        || (code >= 0x200b && code <= 0x200f) || (code >= 0x2028 && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
        || code === 0xfeff
        // the interlinear annotation marks, and the tag characters (which say things in text that shows nothing)
        || (code >= 0xfff9 && code <= 0xfffb) || (code >= 0xe0000 && code <= 0xe007f);
}

export function decodeSjis(bytes: Uint8Array): string {
    const view = bytes.length > MAX_TEXT_BYTES ? bytes.subarray(0, MAX_TEXT_BYTES) : bytes;
    let text: string;
    try {
        text = new TextDecoder('shift_jis').decode(view);
    } catch {
        // a browser that has no Shift_JIS decoder shows the ASCII part and not the rest
        text = Array.from(view, (byte) => (byte < 0x80 ? String.fromCharCode(byte) : '?')).join('');
    }
    return Array.from(text).filter((char) => !isUnprintable(char.codePointAt(0) ?? 0)).join('').slice(0, MAX_LINE_CHARS).trim();
}

export const lineOf = (bytes: Uint8Array | null | undefined): string => (bytes ? decodeSjis(bytes) : '');

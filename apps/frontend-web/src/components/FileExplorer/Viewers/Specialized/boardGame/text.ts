// Text decoding for the board-game records. KIF files from Japanese
// software are mostly Shift_JIS, Korean go records (NGF, GIB, UGF) are
// EUC-KR / CP949 or UTF-8, everything else is UTF-8.

const strictUtf8 = (bytes: Uint8Array): string | null => {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
};

const lax = (label: string, bytes: Uint8Array): string | null => {
    try {
        return new TextDecoder(label).decode(bytes);
    } catch {
        return null;
    }
};

/** A rough "does this look like text of that language" score: replacement characters count against it. */
const garbage = (s: string): number => {
    let bad = 0;
    for (let i = 0; i < s.length && i < 20000; i++) {
        const c = s.charCodeAt(i);
        if (c === 0xfffd || (c < 0x20 && c !== 9 && c !== 10 && c !== 13)) bad++;
    }
    return bad;
};

export type TextHint = 'japanese' | 'korean' | 'latin';

export function decodeRecordText(bytes: Uint8Array, hint: TextHint): string {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    const utf8 = strictUtf8(bytes);
    if (utf8 !== null) return utf8;
    const order = hint === 'japanese' ? ['shift_jis', 'euc-jp', 'euc-kr', 'gbk']
        : hint === 'korean' ? ['euc-kr', 'shift_jis', 'gbk']
            : ['windows-1252', 'shift_jis'];
    let best = '';
    let bestScore = Infinity;
    for (const label of order) {
        const s = lax(label, bytes);
        if (s === null) continue;
        const score = garbage(s);
        if (score < bestScore) { best = s; bestScore = score; }
        if (score === 0) break;
    }
    return best || new TextDecoder('utf-8').decode(bytes);
}

/** Lines of a text, whatever the line ending. */
export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

const FULLWIDTH_DIGITS = '０１２３４５６７８９';
const KANJI_DIGITS = '〇一二三四五六七八九';

/** A digit written as an ASCII, full-width or kanji numeral; -1 if it is none of them. */
export function digitOf(ch: string): number {
    if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
    const f = FULLWIDTH_DIGITS.indexOf(ch);
    if (f >= 0) return f;
    const k = KANJI_DIGITS.indexOf(ch);
    return k >= 0 ? k : -1;
}

export const toFullWidthDigit = (n: number): string => FULLWIDTH_DIGITS[n] ?? String(n);
export const toKanjiDigit = (n: number): string => KANJI_DIGITS[n] ?? String(n);

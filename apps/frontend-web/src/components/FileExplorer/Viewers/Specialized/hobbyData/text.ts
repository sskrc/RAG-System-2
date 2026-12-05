// Bytes to text for the hobby formats: they come in UTF-8, UTF-16 and, for
// the ones made by Japanese Windows software (OuDia, MasterCook exports,
// vCalendar 1.0 from old handsets), Shift_JIS.

const CHARSET_LABELS: Readonly<Record<string, string>> = {
    sjis: 'shift_jis',
    shiftjis: 'shift_jis',
    cp932: 'shift_jis',
    ms932: 'shift_jis',
    windows31j: 'shift_jis',
    utf8: 'utf-8',
    ascii: 'windows-1252',
    ansi: 'windows-1252',
    iso88591: 'windows-1252',
    latin1: 'windows-1252',
    eucjp: 'euc-jp',
    utf16: 'utf-16le',
    unicode: 'utf-16le',
};

const normalizeLabel = (label: string): string => label.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A TextDecoder label for a charset name found in a file, or null when it is not one we know. */
export function decoderLabel(name: string): string | null {
    const key = normalizeLabel(name);
    if (CHARSET_LABELS[key]) return CHARSET_LABELS[key];
    try {
        return new TextDecoder(name).encoding;
    } catch {
        return null;
    }
}

export function decodeWith(bytes: Uint8Array, label: string): string {
    try {
        return new TextDecoder(label).decode(bytes);
    } catch {
        return new TextDecoder('windows-1252').decode(bytes);
    }
}

/**
 * A BOM decides; otherwise valid UTF-8 is UTF-8, and anything else is read as
 * `fallback`. `fallback` is the file family's habit (Shift_JIS for OuDia).
 */
export function decodeText(bytes: Uint8Array, fallback: 'shift_jis' | 'windows-1252' = 'windows-1252'): string {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return decodeWith(bytes, fallback);
    }
}

export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** A file's own number text ("1,234.50", "12,50", "1/2") as a number; NaN when it is none of these. */
export function parseNumber(text: string): number {
    const s = text.trim().replace(/\s/g, '');
    if (s === '') return NaN;
    const frac = /^(-?\d+)\/(\d+)$/.exec(s);
    if (frac) return Number(frac[1]) / Number(frac[2]);
    return Number(s);
}

/** Raw text is shown up to this many characters; the rest is cut with a note. */
export const RAW_TEXT_LIMIT = 400_000;

// Small text helpers shared by the parsers and the views.

/** `n` in hex, upper case, padded to `width` digits. */
export const hex = (n: number, width = 0): string => n.toString(16).toUpperCase().padStart(width, '0');

/** `0x…` for an address or an id. */
export const hex0x = (n: number, width = 0): string => `0x${hex(n, width)}`;

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

/** Bytes as Latin-1 text (never fails: for headers that may hold any byte). */
export const latin1Text = (b: Uint8Array): string => latin1.decode(b);

/** Bytes as UTF-8 text, a BOM dropped, bad sequences replaced. */
export function utf8Text(b: Uint8Array): string {
    return utf8.decode(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b);
}

/** Decimal with thousands kept plain; a float at most `digits` significant digits. */
export const num = (v: number, digits = 6): string => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(digits))));

/** Lines of a text, whichever line ending it uses. */
export const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** Runs of at least `min` printable ASCII characters in the bytes. */
export function printableRuns(b: Uint8Array, min = 4, limit = 64): string[] {
    const out: string[] = [];
    let cur = '';
    for (let i = 0; i < b.length && out.length < limit; i++) {
        const c = b[i];
        if (c >= 0x20 && c < 0x7f) cur += String.fromCharCode(c);
        else {
            if (cur.length >= min) out.push(cur);
            cur = '';
        }
    }
    if (cur.length >= min && out.length < limit) out.push(cur);
    return out;
}

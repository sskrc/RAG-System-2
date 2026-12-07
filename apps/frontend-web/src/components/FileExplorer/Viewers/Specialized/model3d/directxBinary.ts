// DirectX .x, binary form ("xof 0303bin 0032"): a stream of 16-bit tokens. It is turned into the
// word list the text reader works on, so both forms share one reader. Only names, strings, numbers
// and braces are kept; the punctuation tokens carry no information once the template is known.

const TOKEN_NAME = 1;
const TOKEN_STRING = 2;
const TOKEN_INTEGER = 3;
const TOKEN_GUID = 5;
const TOKEN_INTEGER_LIST = 6;
const TOKEN_FLOAT_LIST = 7;
const TOKEN_OBRACE = 10;
const TOKEN_CBRACE = 11;
const TOKEN_TEMPLATE = 31;
/** Tokens that stand alone: ( ) [ ] < > . , ; and the type keywords of a template. */
const isPlain = (t: number) => (t >= 12 && t <= 20) || (t >= 40 && t <= 52);

/** The tokens of a binary .x as text words. `floatBits` is 32 or 64 (the last four characters of the header). */
export function binaryDirectXTokens(bytes: Uint8Array, floatBits: number, limit: number): string[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out: string[] = [];
    const text = (at: number, len: number) => new TextDecoder('latin1').decode(bytes.subarray(at, at + len));
    let p = 16;
    while (p + 2 <= bytes.length && out.length < limit) {
        const token = view.getUint16(p, true);
        p += 2;
        if (token === TOKEN_NAME || token === TOKEN_STRING) {
            if (p + 4 > bytes.length) break;
            const len = view.getUint32(p, true);
            p += 4;
            if (len > bytes.length - p) break;
            const s = text(p, len);
            p += len;
            if (token === TOKEN_STRING) p += 2; // the terminating , or ;
            out.push(token === TOKEN_STRING ? `"${s}"` : s);
        } else if (token === TOKEN_INTEGER) {
            out.push(String(view.getUint32(p, true)));
            p += 4;
        } else if (token === TOKEN_GUID) {
            p += 16;
        } else if (token === TOKEN_INTEGER_LIST || token === TOKEN_FLOAT_LIST) {
            if (p + 4 > bytes.length) break;
            const count = view.getUint32(p, true);
            p += 4;
            const size = token === TOKEN_INTEGER_LIST ? 4 : floatBits === 64 ? 8 : 4;
            if (count * size > bytes.length - p) break;
            for (let i = 0; i < count; i++) {
                const at = p + i * size;
                out.push(token === TOKEN_INTEGER_LIST ? String(view.getUint32(at, true)) : String(size === 8 ? view.getFloat64(at, true) : view.getFloat32(at, true)));
            }
            p += count * size;
        } else if (token === TOKEN_OBRACE) out.push('{');
        else if (token === TOKEN_CBRACE) out.push('}');
        else if (token === TOKEN_TEMPLATE) out.push('template');
        else if (!isPlain(token)) throw new Error(`Unknown token ${token} in the binary .x`);
    }
    return out;
}

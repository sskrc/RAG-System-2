import { DccError, emptyDoc, type DccDoc } from './types';

// OpenUSD `.usdc` (the crate, a binary file; `.usd` is either this or the text form). Only what its
// bootstrap and table of contents say is read: the version, the sections, and the token table (every
// name the file uses: prims, attributes, asset paths), whose LZ4 block is inflated here. The prim
// tree is stored as integer-coded tables that are not decoded.

const MAGIC = 'PXR-USDC';
const BOOTSTRAP = 88;
const SECTION_SIZE = 32;
const MAX_TOKEN_BYTES = 64 * 1024 * 1024;
const MAX_SECTIONS = 64;
const MAX_LISTED_TOKENS = 3000;

/** LZ4's block format: sequences of a literal run and a back-reference copy. */
function lz4Block(src: Uint8Array, from: number, to: number, out: Uint8Array, outFrom: number): number {
    let s = from;
    let d = outFrom;
    while (s < to) {
        const token = src[s++];
        let literals = token >> 4;
        if (literals === 15) {
            let b: number;
            do { b = src[s++]; literals += b; } while (b === 255 && s < to);
        }
        if (s + literals > to || d + literals > out.length) throw new DccError('The token table is damaged');
        out.set(src.subarray(s, s + literals), d);
        s += literals;
        d += literals;
        if (s >= to) break;
        const offset = src[s] | (src[s + 1] << 8);
        s += 2;
        let length = token & 15;
        if (length === 15) {
            let b: number;
            do { b = src[s++]; length += b; } while (b === 255 && s < to);
        }
        length += 4;
        if (offset === 0 || offset > d - outFrom || d + length > out.length) throw new DccError('The token table is damaged');
        for (let i = 0; i < length; i++, d++) out[d] = out[d - offset];
    }
    return d;
}

/** USD's own wrapper: one byte for the chunk count, then either one block or int32-length chunks. */
function decompress(src: Uint8Array, from: number, to: number, size: number): Uint8Array {
    const out = new Uint8Array(size);
    const chunks = src[from];
    if (chunks === 0) {
        lz4Block(src, from + 1, to, out, 0);
        return out;
    }
    const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
    let s = from + 1;
    let d = 0;
    for (let i = 0; i < chunks; i++) {
        const length = view.getInt32(s, true);
        s += 4;
        if (length <= 0 || s + length > to) throw new DccError('The token table is damaged');
        d = lz4Block(src, s, s + length, out, d);
        s += length;
    }
    return out;
}

const asciiAt = (bytes: Uint8Array, from: number, length: number): string => {
    let s = '';
    for (let i = from; i < from + length && bytes[i] !== 0; i++) s += String.fromCharCode(bytes[i]);
    return s;
};

export function parseUsdc(bytes: Uint8Array): DccDoc {
    if (bytes.length < BOOTSTRAP || asciiAt(bytes, 0, 8) !== MAGIC) throw new DccError('Not a USD crate file');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const doc = emptyDoc('OpenUSD');
    const [major, minor, patch] = [bytes[8], bytes[9], bytes[10]];
    doc.fields.push({ key: 'version', value: `${major}.${minor}.${patch}` });
    doc.fields.push({ key: 'container', value: 'crate' });
    doc.fields.push({ key: 'size', value: String(bytes.length) });
    const toc = Number(view.getBigUint64(16, true));
    if (toc < BOOTSTRAP || toc + 8 > bytes.length) throw new DccError('The table of contents is outside the file');
    const count = Number(view.getBigUint64(toc, true));
    if (count > MAX_SECTIONS || toc + 8 + count * SECTION_SIZE > bytes.length) throw new DccError('The table of contents is damaged');
    const sections: { name: string; start: number; size: number }[] = [];
    for (let i = 0; i < count; i++) {
        const at = toc + 8 + i * SECTION_SIZE;
        sections.push({ name: asciiAt(bytes, at, 16), start: Number(view.getBigUint64(at + 16, true)), size: Number(view.getBigUint64(at + 24, true)) });
    }
    doc.fields.push({ key: 'chunks', value: String(sections.length) });
    doc.lists = [{ key: 'usdSections', items: sections.map((s) => `${s.name}: ${s.size.toLocaleString()} bytes`) }];

    const tokens = sections.find((s) => s.name === 'TOKENS');
    if (tokens && tokens.start + tokens.size <= bytes.length && (major > 0 || minor >= 4)) {
        const at = tokens.start;
        const total = Number(view.getBigUint64(at, true));
        const size = Number(view.getBigUint64(at + 8, true));
        const packed = Number(view.getBigUint64(at + 16, true));
        if (size > 0 && size <= MAX_TOKEN_BYTES && packed > 0 && at + 24 + packed <= bytes.length) {
            const text = new TextDecoder('utf-8').decode(decompress(bytes, at + 24, at + 24 + packed, size));
            const names = text.split('\0');
            if (names[names.length - 1] === '') names.pop();
            doc.fields.push({ key: 'tokens', value: String(total) });
            doc.lists.push({ key: 'usdTokens', items: names.slice(0, MAX_LISTED_TOKENS) });
            if (names.length > MAX_LISTED_TOKENS) doc.notes.push({ key: 'cutShort' });
        }
    }
    doc.notes.push({ key: 'noShape' });
    return doc;
}

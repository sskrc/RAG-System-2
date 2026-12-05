import { DocFormatError, u16, u32 } from './model';

// Embedded OpenType (.eot): a header around an ordinary TrueType/OpenType
// font. The font data is at the end of the file, optionally XOR-encrypted
// with 0x50. The MicroType Express compression (flag 0x4) is not decoded.

const COMPRESSED = 0x4;
const XOR_ENCRYPTED = 0x10000000;

/** The font data inside an EOT file, ready for the browser's FontFace. */
export function eotToFont(bytes: Uint8Array): Uint8Array {
    if (bytes.length < 82 || u16(bytes, 34) !== 0x504c) throw new DocFormatError('Not an EOT file');
    const eotSize = u32(bytes, 0);
    const dataSize = u32(bytes, 4);
    const flags = u32(bytes, 12);
    if (flags & COMPRESSED) throw new DocFormatError('MicroType Express compression');
    const start = Math.min(eotSize, bytes.length) - dataSize;
    if (dataSize === 0 || start < 82 || start + dataSize > bytes.length) throw new DocFormatError('Font data outside the file');
    const data = bytes.slice(start, start + dataSize);
    if (flags & XOR_ENCRYPTED) for (let i = 0; i < data.length; i++) data[i] ^= 0x50;
    return data;
}

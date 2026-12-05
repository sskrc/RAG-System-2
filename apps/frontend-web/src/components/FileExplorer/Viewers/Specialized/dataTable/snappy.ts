// Raw Snappy block decompression (no framing), as the Avro `snappy` codec uses it
// (the 4-byte CRC32 that follows each block is cut off by the caller).

import { DataFormatError } from './model';

export function snappyDecompress(input: Uint8Array): Uint8Array {
    let pos = 0;
    let length = 0;
    for (let shift = 0; ; shift += 7) {
        if (pos >= input.length || shift > 28) throw new DataFormatError('badSnappy');
        const b = input[pos++];
        length += (b & 0x7f) * 2 ** shift;
        if ((b & 0x80) === 0) break;
    }
    // A block is at most 64 KiB in practice; 1 GiB keeps a bogus length from allocating the tab away.
    if (length > 1 << 30) throw new DataFormatError('badSnappy');
    const out = new Uint8Array(length);
    let o = 0;
    while (pos < input.length && o < length) {
        const tag = input[pos++];
        const kind = tag & 3;
        if (kind === 0) {
            let len = (tag >> 2) + 1;
            if (len > 60) {
                const extra = len - 60;
                len = 0;
                for (let i = 0; i < extra; i++) len += input[pos++] * 2 ** (8 * i);
                len += 1;
            }
            if (pos + len > input.length || o + len > length) throw new DataFormatError('badSnappy');
            out.set(input.subarray(pos, pos + len), o);
            pos += len;
            o += len;
        } else {
            let len: number;
            let offset: number;
            if (kind === 1) {
                len = 4 + ((tag >> 2) & 7);
                offset = ((tag >> 5) << 8) | input[pos++];
            } else if (kind === 2) {
                len = (tag >> 2) + 1;
                offset = input[pos] | (input[pos + 1] << 8);
                pos += 2;
            } else {
                len = (tag >> 2) + 1;
                offset = (input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24)) >>> 0;
                pos += 4;
            }
            if (offset === 0 || offset > o || o + len > length) throw new DataFormatError('badSnappy');
            for (let i = 0; i < len; i++, o++) out[o] = out[o - offset];
        }
    }
    if (o !== length) throw new DataFormatError('badSnappy');
    return out;
}

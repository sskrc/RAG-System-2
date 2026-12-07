// Snappy's raw block format (the one LevelDB and RocksDB use for table
// blocks): a varint of the unpacked length, then literals and copies.

/** The unpacked bytes, or null when the stream is not valid Snappy. */
export function snappyDecode(src: Uint8Array, maxOut = 256 * 1024 * 1024): Uint8Array | null {
    let pos = 0;
    let length = 0;
    for (let shift = 0; ; shift += 7) {
        if (pos >= src.length || shift > 28) return null;
        const b = src[pos++];
        length += (b & 0x7f) * 2 ** shift;
        if (!(b & 0x80)) break;
    }
    if (length > maxOut) return null;
    const out = new Uint8Array(length);
    let o = 0;
    while (pos < src.length) {
        const tag = src[pos++];
        const kind = tag & 3;
        if (kind === 0) {
            let n = tag >> 2;
            if (n >= 60) {
                const extra = n - 59;
                if (pos + extra > src.length) return null;
                n = 0;
                for (let i = 0; i < extra; i += 1) n += src[pos + i] * 2 ** (8 * i);
                pos += extra;
            }
            n += 1;
            if (pos + n > src.length || o + n > length) return null;
            out.set(src.subarray(pos, pos + n), o);
            pos += n;
            o += n;
            continue;
        }
        let n: number;
        let offset: number;
        if (kind === 1) {
            if (pos >= src.length) return null;
            n = 4 + ((tag >> 2) & 7);
            offset = ((tag >> 5) << 8) | src[pos++];
        } else if (kind === 2) {
            if (pos + 2 > src.length) return null;
            n = 1 + (tag >> 2);
            offset = src[pos] | (src[pos + 1] << 8);
            pos += 2;
        } else {
            if (pos + 4 > src.length) return null;
            n = 1 + (tag >> 2);
            offset = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24)) >>> 0;
            pos += 4;
        }
        if (offset === 0 || offset > o || o + n > length) return null;
        // A copy may overlap itself, so it goes byte by byte.
        for (let i = 0; i < n; i += 1) out[o + i] = out[o - offset + i];
        o += n;
    }
    return o === length ? out : null;
}

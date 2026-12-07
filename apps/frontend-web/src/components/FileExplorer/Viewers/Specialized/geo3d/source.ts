import type { Source } from 'pmtiles';
import { fetchHead, openRangeBuffer } from '../../../../../lib/rangeBuffer';
import { memorySource, type ByteSource } from '../microscopy/types';

// Random access to the file for the readers that seek (PMTiles, GeoTIFF, WSI):
// a Range request per read when the server gives the size, the whole file
// (up to WHOLE_FILE_LIMIT) when it does not.

const WHOLE_FILE_LIMIT = 512 * 1024 * 1024;

export async function openByteSource(url: string, signal?: AbortSignal, bytes?: Uint8Array): Promise<ByteSource> {
    if (bytes) return memorySource(bytes);
    try {
        const buffer = await openRangeBuffer(url, { signal });
        return { size: buffer.byteLength, read: async (start, length) => new Uint8Array(await buffer.slice(start, start + length)) };
    } catch (error) {
        if (signal?.aborted) throw error;
        const whole = await fetchHead(url, WHOLE_FILE_LIMIT, { signal });
        if (whole.truncated) throw new Error(`The file is over ${WHOLE_FILE_LIMIT} bytes and the server gives no byte ranges.`);
        return memorySource(whole.bytes);
    }
}

/** The whole file, refused above `limit` bytes before any of it is read. */
export async function readWhole(src: ByteSource, limit: number): Promise<Uint8Array> {
    if (src.size > limit) throw new Error(`TOO_LARGE: ${src.size} > ${limit}`);
    return src.read(0, src.size);
}

/** A PMTiles `Source` over a ByteSource. */
export const pmtilesSource = (src: ByteSource, key: string): Source => ({
    getKey: () => key,
    getBytes: async (offset, length) => {
        const end = Math.min(src.size, offset + length);
        const data = await src.read(offset, Math.max(0, end - offset));
        return { data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer };
    },
});

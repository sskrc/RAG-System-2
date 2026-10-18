/*
 * Byte-bounded reads of a file URL, for viewers that must not pull a whole
 * file into one ArrayBuffer. The one place a request carries a `Range`
 * header (an ESLint rule keeps it so): the text preview, the hex view, the
 * media info and the disk-image sniff each had their own read, and only this
 * one stopped at the limit when the server sent the whole file.
 *
 * - `readRange(url, start, end)`: bytes [start, end), and where they start
 *   in the file (0 when the server ignored Range); `joinRange` adds a read
 *   to the bytes before it.
 * - `fetchHead(url, maxBytes)`: the first `maxBytes` bytes of the file. For
 *   viewers that show "the head of a big file" (pcap, FASTQ, EDF, ...): their
 *   limit used to be applied after `res.arrayBuffer()` had already downloaded
 *   and held the whole file (PA-211).
 * - `openRangeBuffer(url)`: an AsyncBuffer (`byteLength` + async `slice`) that
 *   reads each slice with one Range request, for parsers that seek (hyparquet
 *   reads the footer and then only the column chunks of the rows shown;
 *   PA-188).
 *
 * The file API answers Range with 206 (common::http::parse_byte_range), share
 * links included. A server that ignores Range and sends 200 still costs no
 * more than the bytes asked for: the body is read up to the limit and the rest
 * is cancelled.
 */
import { apiFetch, isApiError } from './api';

export interface HeadBytes {
    /** The bytes read. `bytes.buffer` is exactly these bytes (no spare capacity). */
    bytes: Uint8Array;
    buffer: ArrayBuffer;
    /** The file's size when the server told it (Content-Range, or the body ended); null otherwise. */
    totalBytes: number | null;
    /** The file has more bytes than were read. */
    truncated: boolean;
}

export interface RangeAsyncBuffer {
    byteLength: number;
    slice(start: number, end?: number): Promise<ArrayBuffer>;
}

export interface RangeReadOptions {
    signal?: AbortSignal;
}

/** The total in `Content-Range: bytes 0-65535/2147483648`, or in the `bytes *\/0` of a 416. */
export const contentRangeTotal = (value: string | null | undefined): number | null => {
    const match = value?.match(/^\s*bytes\s+(?:\d+-\d+|\*)\/(\d+)\s*$/i);
    if (!match) return null;
    const total = Number(match[1]);
    return Number.isSafeInteger(total) ? total : null;
};

const concat = (chunks: Uint8Array[], limit: number): Uint8Array => {
    let size = 0;
    for (const chunk of chunks) size += chunk.length;
    const out = new Uint8Array(Math.min(size, limit));
    let offset = 0;
    for (const chunk of chunks) {
        if (offset >= out.length) break;
        const take = Math.min(chunk.length, out.length - offset);
        out.set(take === chunk.length ? chunk : chunk.subarray(0, take), offset);
        offset += take;
    }
    return out;
};

/**
 * At most `limit` bytes of the body; the rest is cancelled. `ended`: the body
 * finished at or before the limit.
 */
export const readBoundedBody = async (res: Response, limit: number): Promise<{ bytes: Uint8Array; ended: boolean }> => {
    if (!res.body) {
        const all = new Uint8Array(await res.arrayBuffer());
        return { bytes: all.length <= limit ? all : all.slice(0, limit), ended: all.length <= limit };
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let ended = false;
    try {
        while (size < limit) {
            const { done, value } = await reader.read();
            if (done) {
                ended = true;
                break;
            }
            chunks.push(value);
            size += value.length;
        }
        if (!ended && size === limit) {
            // Exactly at the limit: one more read tells "ended here" from "more to come".
            const { done } = await reader.read();
            ended = done;
        }
    } finally {
        if (!ended) void reader.cancel().catch(() => {});
    }
    return { bytes: concat(chunks, limit), ended };
};

export interface RangeRead {
    bytes: Uint8Array;
    /** Where `bytes` starts in the file: `start`, or 0 when the server ignored Range. */
    offset: number;
    /** The file's size when the server told it (Content-Range, or the body ended); null otherwise. */
    totalBytes: number | null;
    /** Nothing follows `bytes` in the file. */
    ended: boolean;
}

/** Bytes [start, end) by one Range request; never more of the body than asked for. */
export const readRange = async (url: string, start: number, end: number, options: RangeReadOptions = {}): Promise<RangeRead> => {
    const { signal } = options;
    let res: Response;
    try {
        res = await apiFetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
    } catch (error) {
        // Nothing at or after `start`: an empty file, or one that shrank.
        if (isApiError(error) && error.status === 416) {
            return { bytes: new Uint8Array(0), offset: start, totalBytes: start === 0 ? 0 : null, ended: true };
        }
        throw error;
    }
    if (res.status === 206) {
        const { bytes } = await readBoundedBody(res, end - start);
        const totalBytes = contentRangeTotal(res.headers.get('content-range'));
        return { bytes, offset: start, totalBytes, ended: totalBytes !== null && start + bytes.length >= totalBytes };
    }
    // A 200 is the whole file from byte 0, whatever was asked for. Its
    // Content-Length is the file size unless the body is encoded.
    const { bytes, ended } = await readBoundedBody(res, end);
    const length = res.headers.get('content-encoding') ? null : Number(res.headers.get('content-length') ?? NaN);
    const totalBytes = ended ? bytes.length : (length !== null && Number.isSafeInteger(length) ? length : null);
    return { bytes, offset: 0, totalBytes, ended };
};

/**
 * `before` (the file's bytes from 0) followed by `read`, at most `limit`
 * bytes. A read the server answered from byte 0 (it ignored Range) is the
 * file from the start by itself: appending it would repeat the head.
 */
export const joinRange = (before: Uint8Array, read: RangeRead, limit = Infinity): Uint8Array => {
    if (read.offset === 0) return read.bytes.length <= limit ? read.bytes : read.bytes.slice(0, limit);
    const skip = before.length - read.offset;
    const tail = skip > 0 ? read.bytes.subarray(skip) : read.bytes;
    return concat([before, tail], limit);
};

/**
 * The first `maxBytes` bytes of the file (all of it if it is shorter). Never
 * holds more than `maxBytes` of the body, whatever the server does.
 */
export const fetchHead = async (url: string, maxBytes: number, options: RangeReadOptions = {}): Promise<HeadBytes> => {
    const limit = Math.max(0, Math.floor(maxBytes));
    if (limit === 0) {
        return { bytes: new Uint8Array(0), buffer: new ArrayBuffer(0), totalBytes: null, truncated: true };
    }
    const { bytes, totalBytes, ended } = await readRange(url, 0, limit, options);
    const truncated = totalBytes !== null ? totalBytes > bytes.length : !ended;
    return { bytes, buffer: bytes.buffer as ArrayBuffer, totalBytes, truncated };
};

/**
 * An AsyncBuffer over the file at `url`: `byteLength` from a one-byte Range
 * probe, then one Range request per `slice`. Wrap it in a cache
 * (hyparquet's `cachedAsyncBuffer`) when the parser re-reads ranges.
 */
export const openRangeBuffer = async (url: string, options: RangeReadOptions = {}): Promise<RangeAsyncBuffer> => {
    const { signal } = options;
    const probe = await readRange(url, 0, 1, { signal });
    const byteLength = probe.totalBytes;
    if (byteLength === null) {
        throw new Error('The server did not report the file size (no Content-Range).');
    }
    return {
        byteLength,
        async slice(start: number, end: number = byteLength): Promise<ArrayBuffer> {
            const from = Math.max(0, Math.min(byteLength, Math.floor(start)));
            const to = Math.max(from, Math.min(byteLength, Math.floor(end)));
            if (to === from) return new ArrayBuffer(0);
            const read = await readRange(url, from, to, { signal });
            const skip = from - read.offset;
            const bytes = read.bytes.subarray(skip, skip + (to - from));
            if (bytes.length !== to - from) {
                throw new Error(`Short read: bytes ${from}-${to - 1} of ${byteLength}, got ${bytes.length}`);
            }
            return (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
                ? bytes.buffer
                : bytes.slice().buffer) as ArrayBuffer;
        },
    };
};

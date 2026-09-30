import { vi } from 'vitest';

/** A file the fake server hands out lazily, byte by byte. */
export interface FakeFile {
    size: number;
    byteAt: (offset: number) => number;
    /** Answer every request with a 200 and the whole body, like a server without Range. */
    ignoreRange?: boolean;
}

export interface ServedRequest {
    range: string | null;
    status: number;
    /** Bytes actually pulled from the body (a cancelled stream stops counting). */
    served: number;
}

export const FAKE_CHUNK = 16 * 1024;

export const bytesFile = (data: Uint8Array, ignoreRange = false): FakeFile => ({
    size: data.length,
    byteAt: (offset) => data[offset],
    ignoreRange,
});

/**
 * Stubs `fetch` with a server for `file` that honours single `bytes=a-b`
 * ranges (206 / 416, like common::http::parse_byte_range) and logs what each
 * request actually served. Undo with `vi.unstubAllGlobals()`.
 */
export const serveFile = (file: FakeFile): ServedRequest[] => {
    const log: ServedRequest[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get('range');
        const match = range?.match(/^bytes=(\d+)-(\d*)$/);
        let start = 0;
        let end = file.size;
        let status = 200;
        const headers = new Headers({ 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' });
        if (match && !file.ignoreRange) {
            start = Number(match[1]);
            if (start >= file.size) {
                log.push({ range, status: 416, served: 0 });
                return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
            }
            end = match[2] === '' ? file.size : Math.min(Number(match[2]) + 1, file.size);
            status = 206;
            headers.set('Content-Range', `bytes ${start}-${end - 1}/${file.size}`);
        }
        headers.set('Content-Length', String(end - start));
        const entry: ServedRequest = { range, status, served: 0 };
        log.push(entry);
        let offset = start;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (offset >= end) {
                    controller.close();
                    return;
                }
                const size = Math.min(FAKE_CHUNK, end - offset);
                const chunk = new Uint8Array(size);
                for (let i = 0; i < size; i++) chunk[i] = file.byteAt(offset + i);
                offset += size;
                entry.served += size;
                controller.enqueue(chunk);
            },
        }, { highWaterMark: 0 });
        return new Response(body, { status, headers });
    });
    vi.stubGlobal('fetch', fetchMock);
    return log;
};

/* Reading a file that is next to the song, from the server's `relative` route (or the song itself from its own route), with limits.

   What a song names comes from the song, which is not trusted, and from a server that may be slow or wrong. So: the size the
   server declares is looked at before the body is, a body is never read past what was asked for (a declared length that lies,
   or none, does not make the page read more), and one request takes only so long (it counts the body too). Every way of not
   getting the file is an answer, not an exception: `RelativeAnswer` (companions.ts). */

import { apiFetch } from '../../../../../lib/api';
import { ApiError } from '../../../../../lib/api/errors';
import type { RelativeAnswer, RelativeReader } from './companions';

/** How long one request takes at most, in ms, from the asking to the last byte (a bank may be 4 MiB). */
const RELATIVE_READ_MS = 30_000;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const concat = (chunks: Uint8Array[], length: number): Uint8Array => {
    const out = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
    }
    return out;
};

async function giveBack(response: Response): Promise<void> {
    try {
        await response.body?.cancel();
    } catch {
        // the body has nothing more to say
    }
}

/**
 * The body of `response`, at most `limit` bytes of it. A body longer than that is `tooLarge`, and none of it is given (`refuse`),
 * or its first `limit` bytes are (`prefix`); either way what is not read is given back to the server (the stream is cancelled).
 */
export async function readBytesWithin(response: Response, limit: number, onLarge: 'refuse' | 'prefix'): Promise<RelativeAnswer> {
    const declared = response.headers.get('content-length');
    if (declared !== null && onLarge === 'refuse' && Number(declared) > limit) {
        await giveBack(response);
        return { kind: 'tooLarge' };
    }
    if (!response.body) {
        const whole = new Uint8Array(await response.arrayBuffer());
        if (whole.length <= limit) return { kind: 'found', bytes: whole };
        return onLarge === 'refuse' ? { kind: 'tooLarge' } : { kind: 'found', bytes: whole.slice(0, limit) };
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.length > limit) {
            await reader.cancel().catch(() => undefined);
            if (onLarge === 'refuse') return { kind: 'tooLarge' };
            chunks.push(value.subarray(0, limit - total));
            total = limit;
            break;
        }
        chunks.push(value);
        total += value.length;
    }
    return { kind: 'found', bytes: concat(chunks, total) };
}

export interface RelativeReaderOptions {
    /** The song is opened through a share link: a 400 from the server then means the link is one file and has no neighbours. */
    isShare: boolean;
    fetcher?: Fetcher;
    ms?: number;
}

export function createRelativeReader(urlOf: (path: string) => string, { isShare, fetcher = apiFetch, ms = RELATIVE_READ_MS }: RelativeReaderOptions): RelativeReader {
    return {
        async read(path, limit, onLarge, signal) {
            // nothing is asked for once the caller has given the search up
            if (signal?.aborted) return { kind: 'unreadable' };
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), ms);
            const stop = () => controller.abort();
            signal?.addEventListener('abort', stop, { once: true });
            try {
                const response = await fetcher(urlOf(path), { signal: controller.signal });
                return await readBytesWithin(response, limit, onLarge);
            } catch (error) {
                if (error instanceof ApiError) {
                    if (error.status === 404) return { kind: 'missing' };
                    if (error.status === 400 && isShare) return { kind: 'shared' };
                }
                return { kind: 'unreadable' };
            } finally {
                clearTimeout(timer);
                signal?.removeEventListener('abort', stop);
            }
        },
    };
}

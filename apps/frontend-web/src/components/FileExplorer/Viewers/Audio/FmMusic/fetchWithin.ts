/* A fetch that gives up: the answer within a time, or null.

   The viewer waits for what it fetches before it loads a song (the engine's URLs, the rhythm image). A server that takes the
   request and never answers would hold the song for ever, and a cached promise would hold the next viewer too. So each
   fetch has a time, which covers reading the body as well as the first byte, and a refusal, a failure or the time
   running out are all the same answer: null, and the caller goes on without. */

import { apiFetchOptional } from '../../../../../lib/api';

/** How long what the viewer needs for a song is waited for, in ms. */
export const FETCH_WITHIN_MS = 10_000;

export async function readWithin<T>(
    url: string,
    read: (response: Response) => Promise<T>,
    fetcher: typeof apiFetchOptional = apiFetchOptional,
    ms: number = FETCH_WITHIN_MS,
): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        const response = await fetcher(url, { cache: 'no-cache', signal: controller.signal });
        return response ? await read(response) : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

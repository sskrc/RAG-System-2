/* The bundle's list of its files (`/libs/fm-audio/bundle.json`), asked for once for the page.

   Two things need it before a song can be loaded: the digests that go into the engine's URLs (fmRuntime.ts) and the entry of
   the rhythm image (rhythmRom.ts). Each asking by itself would each wait out its time when the list does not come, one after
   the other; one asking shared between them makes the wait one time, not two. A list that came is kept for the life of the page
   (the files it names are the ones the page then uses together); one that did not (a refusal, a timeout) is remembered for a moment
   only (FAILURE_REMEMBERED_MS): the engine's URLs are asked for right after the image, in the same opening, and would otherwise wait
   the time again; after the moment the next ask tries again. */

import type { apiFetchOptional } from '../../../../../lib/api';
import { readWithin } from './fetchWithin';
import { readBytesWithin } from './relativeReader';

const BUNDLE_LIST = '/libs/fm-audio/bundle.json';

/** How long a list that did not come is remembered as not having come: what asks next in the same opening (the engine's URLs, after the image) does not wait the time again. */
export const FAILURE_REMEMBERED_MS = 15_000;

/** A list is a few KB; it is read no further than this. */
const MAX_LIST_BYTES = 1024 * 1024;

/** The list's JSON, read within the size a list can be; what is larger or is not JSON is no list (an error, which `readWithin` turns into null). */
async function readList(response: Response): Promise<unknown> {
    const answer = await readBytesWithin(response, MAX_LIST_BYTES, 'refuse');
    if (answer.kind !== 'found') throw new Error('not a list');
    return JSON.parse(new TextDecoder().decode(answer.bytes)) as unknown;
}

let kept: Promise<unknown> | null = null;
let failedAt = 0;

export function bundleList(origin: string, fetcher?: typeof apiFetchOptional): Promise<unknown> {
    if (kept && failedAt && Date.now() - failedAt >= FAILURE_REMEMBERED_MS) {
        kept = null;
        failedAt = 0;
    }
    if (!kept) {
        const asking = readWithin(new URL(BUNDLE_LIST, origin).href, readList, fetcher);
        kept = asking;
        failedAt = 0;
        void asking.then((list) => {
            if (list === null && kept === asking) failedAt = Date.now();
        });
    }
    return kept;
}

/** For a test: forget the kept list. */
export function forgetBundleList(): void {
    kept = null;
    failedAt = 0;
}

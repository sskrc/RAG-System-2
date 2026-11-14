/* Getting the bundle's notices.json for the "about this player" section, and making sure it is the bundle's.

   The bundle's list (bundle.json, asked for once for the page: bundleList.ts) gives each file's SHA-256. notices.json is asked for with
   the digest in its address (`?v=`, so a cached older copy is never shown for a newer bundle) and what comes is compared with the digest
   (as the rhythm image is: rhythmRom.ts), read no further than a notices file can be, and then made into the screen's own model
   (aboutNotices.ts). Any failure (no list, no file, a different file, a time out, text that is not JSON, no such engine) is one answer:
   `failed`; the section says it could not be had and the viewer goes on. */

import { apiFetchOptional } from '../../../../../lib/api';
import { parseNotices, type AboutModel, type BundleDigests } from './aboutNotices';
import { bundleList } from './bundleList';
import { readWithin } from './fetchWithin';
import { readBytesWithin } from './relativeReader';
import { sha256Hex } from './sha256';

export type AboutResult = { kind: 'ready'; model: AboutModel } | { kind: 'failed' };

/** A notices file is a few KB; a larger one is not read. */
export const MAX_NOTICES_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 1000;
const DIGEST = /^[0-9a-f]{64}$/;
const FAILED: AboutResult = { kind: 'failed' };

/** The digests the bundle's list gives, by path. */
export function digestsOf(list: unknown): BundleDigests | null {
    const files = (list as { files?: unknown } | null)?.files;
    if (typeof files !== 'object' || files === null || Array.isArray(files)) return null;
    const digests: Record<string, string> = {};
    for (const [path, entry] of Object.entries(files).slice(0, MAX_LISTED_FILES)) {
        const digest = (entry as { sha256?: unknown } | null)?.sha256;
        if (typeof digest === 'string' && DIGEST.test(digest)) digests[path] = digest;
    }
    return digests;
}

export async function loadAbout(engineId: string, language: string, origin: string = window.location.origin, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<AboutResult> {
    const digests = digestsOf(await bundleList(origin, fetcher));
    const digest = digests?.['notices.json'];
    if (!digests || !digest) return FAILED;
    const url = new URL('/libs/fm-audio/notices.json', origin);
    url.searchParams.set('v', digest.slice(0, 16));
    const answer = await readWithin(url.href, (response) => readBytesWithin(response, MAX_NOTICES_BYTES, 'refuse'), fetcher);
    if (answer?.kind !== 'found' || sha256Hex(answer.bytes) !== digest) return FAILED;
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(answer.bytes));
    } catch {
        return FAILED;
    }
    const model = parseNotices(json, engineId, digests, language);
    return model ? { kind: 'ready', model } : FAILED;
}

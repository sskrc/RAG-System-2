/* The FM player's real environment: the Worker Vite builds, the Worklet it builds as a module of
   its own, the engine's module under /libs/fm-audio/, and the browser's clock and AudioContext.

   Apart from FmPlayer so that FmPlayer can be run on fakes (vitest has no Worker and no audio). */

import PmdWorker from './engines/pmd.worker?worker';
import workletUrl from './fm.worklet?worker&url';
import { createAudioOutput } from './audioOutput';
import { apiFetchOptional } from '../../../../../lib/api';
import { probeAudioCapability, silentNow } from './clock';
import type { FmEnvironment } from './fmPlayer';

/** Where the engine's module is. With the origin on it: Vite's dev server appends `?import` to a
    dynamic import of a URL that starts with `/` and then refuses a file in public/ (TrackerPlayer's
    import says the same). */
export function pmdModuleUrl(origin: string): string {
    return new URL('/libs/fm-audio/engines/pmd/pmd.mjs', origin).href;
}

/** Where the bundle's list of its files and their digests is (scripts/fm-audio/fm_audio.py writes it). */
const BUNDLE_LIST = '/libs/fm-audio/bundle.json';

const DIGEST = /^[0-9a-f]{64}$/;
/** How much of a file's SHA-256 goes into its URL: enough that two builds never share one. */
const VERSION_CHARS = 16;

/**
 * The engine's URLs with the digest of each file in the query (`pmd.mjs?v=…`), from the bundle's list. A new bundle has
 * other digests, so the browser asks for the new files and never mixes the new module with the old WASM from its cache.
 * Null when the list does not say it (the engine is not in it, or its digests are not digests).
 */
export function versionedPmdUrls(origin: string, list: unknown): { moduleUrl: string; wasmUrl: string } | null {
    const engines = (list as { engines?: { id?: unknown; files?: Record<string, { sha256?: unknown }> }[] } | null)?.engines;
    const files = Array.isArray(engines) ? engines.find((engine) => engine?.id === 'pmd')?.files : undefined;
    const module = files?.['pmd.mjs']?.sha256;
    const wasm = files?.['pmd.wasm']?.sha256;
    if (typeof module !== 'string' || typeof wasm !== 'string' || !DIGEST.test(module) || !DIGEST.test(wasm)) return null;
    const moduleUrl = new URL(pmdModuleUrl(origin));
    moduleUrl.searchParams.set('v', module.slice(0, VERSION_CHARS));
    const wasmUrl = new URL('pmd.wasm', moduleUrl);
    wasmUrl.searchParams.set('v', wasm.slice(0, VERSION_CHARS));
    return { moduleUrl: moduleUrl.href, wasmUrl: wasmUrl.href };
}

/** The engine's URLs, versioned when the bundle's list can be read, plain when it cannot (the files are the same; only the cache differs). */
export async function resolvePmdEngine(origin: string, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<{ moduleUrl: string; wasmUrl?: string }> {
    const plain = { moduleUrl: pmdModuleUrl(origin) };
    try {
        // the list is asked for afresh each time the page starts: it is what tells the files from the old ones.
        // A list that is not there is not an error (null): the plain URLs do.
        const response = await fetcher(new URL(BUNDLE_LIST, origin).href, { cache: 'no-cache' });
        if (!response) return plain;
        return versionedPmdUrls(origin, await response.json()) ?? plain;
    } catch {
        return plain;
    }
}

export function createFmEnvironment(): FmEnvironment {
    return {
        capability: probeAudioCapability(),
        moduleUrl: pmdModuleUrl(window.location.origin),
        resolveEngine: () => resolvePmdEngine(window.location.origin),
        createWorker: () => new PmdWorker() as unknown as ReturnType<FmEnvironment['createWorker']>,
        createAudioOutput: (sampleRate) => createAudioOutput(sampleRate, workletUrl),
        clock: silentNow,
    };
}

/* What an engine's environment is made of, whichever engine it is: where its module is, the URLs with the bundle's digests in them,
   and the browser's clock and AudioContext. fmRuntime.ts (PMD) and fmpRuntime.ts (FMP) add the Worker of their own to it.

   No Worker is imported here: a Worker is a constructor the engine's file passes in (fm-music-viewer-f3-2026-11-15.md). */

import workletUrl from './fm.worklet?worker&url';
import { createAudioOutput } from './audioOutput';
import { apiFetchOptional } from '../../../../../lib/api';
import { bundleList } from './bundleList';
import { probeAudioCapability, silentNow } from './clock';
import type { FmEnvironment } from './fmPlayer';

/** The engines of the bundle that have a Worker here: the id is the directory and the name of the files (`engines/pmd/pmd.mjs`). */
export type FmEngineFiles = 'pmd' | 'fmp' | 'gme' | 'kss' | 'mdx' | 'syx' | 'muc' | 'vgm' | 'furnace';

/** Where the engine's module is. With the origin on it: Vite's dev server appends `?import` to a
    dynamic import of a URL that starts with `/` and then refuses a file in public/ (TrackerPlayer's
    import says the same). */
export function engineModuleUrl(id: FmEngineFiles, origin: string): string {
    return new URL(`/libs/fm-audio/engines/${id}/${id}.mjs`, origin).href;
}

const DIGEST = /^[0-9a-f]{64}$/;
/** How much of a file's SHA-256 goes into its URL: enough that two builds never share one. */
const VERSION_CHARS = 16;

/**
 * The engine's URLs with the digest of each file in the query (`pmd.mjs?v=…`), from the bundle's list. A new bundle has
 * other digests, so the browser asks for the new files and never mixes the new module with the old WASM from its cache.
 * Null when the list does not say it (the engine is not in it, or its digests are not digests).
 */
export function versionedEngineUrls(id: FmEngineFiles, origin: string, list: unknown): { moduleUrl: string; wasmUrl: string } | null {
    const engines = (list as { engines?: { id?: unknown; files?: Record<string, { sha256?: unknown }> }[] } | null)?.engines;
    const files = Array.isArray(engines) ? engines.find((engine) => engine?.id === id)?.files : undefined;
    const module = files?.[`${id}.mjs`]?.sha256;
    const wasm = files?.[`${id}.wasm`]?.sha256;
    if (typeof module !== 'string' || typeof wasm !== 'string' || !DIGEST.test(module) || !DIGEST.test(wasm)) return null;
    const moduleUrl = new URL(engineModuleUrl(id, origin));
    moduleUrl.searchParams.set('v', module.slice(0, VERSION_CHARS));
    const wasmUrl = new URL(`${id}.wasm`, moduleUrl);
    wasmUrl.searchParams.set('v', wasm.slice(0, VERSION_CHARS));
    return { moduleUrl: moduleUrl.href, wasmUrl: wasmUrl.href };
}

/** The engine's URLs, versioned when the bundle's list can be read, plain when it cannot (the files are the same; only the cache differs). */
export async function resolveEngineUrls(id: FmEngineFiles, origin: string, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<{ moduleUrl: string; wasmUrl?: string }> {
    const plain = { moduleUrl: engineModuleUrl(id, origin) };
    // the list (bundleList.ts) is asked for when the page starts: it is what tells the files from the old ones. A list that is not
    // there, or does not answer in time, is not an error (null): the plain URLs do.
    const list = await bundleList(origin, fetcher);
    return versionedEngineUrls(id, origin, list) ?? plain;
}

/** An engine's environment, given its Worker. */
export function createEngineEnvironment(id: FmEngineFiles, createWorker: FmEnvironment['createWorker']): FmEnvironment {
    return {
        capability: probeAudioCapability(),
        moduleUrl: engineModuleUrl(id, window.location.origin),
        resolveEngine: () => resolveEngineUrls(id, window.location.origin),
        createWorker,
        createAudioOutput: (sampleRate) => createAudioOutput(sampleRate, workletUrl),
        clock: silentNow,
    };
}

/* The PMD player's real environment: the Worker Vite builds, the Worklet it builds as a module of
   its own, the engine's module under /libs/fm-audio/, and the browser's clock and AudioContext (fmEnvironment.ts has the parts every
   engine's environment is made of; fmpRuntime.ts is FMP's).

   Apart from FmPlayer so that FmPlayer can be run on fakes (vitest has no Worker and no audio). */

import PmdWorker from './engines/pmd.worker?worker';
import { apiFetchOptional } from '../../../../../lib/api';
import { createEngineEnvironment, engineModuleUrl, resolveEngineUrls, versionedEngineUrls } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export const pmdModuleUrl = (origin: string): string => engineModuleUrl('pmd', origin);

export const versionedPmdUrls = (origin: string, list: unknown): { moduleUrl: string; wasmUrl: string } | null => versionedEngineUrls('pmd', origin, list);

export const resolvePmdEngine = (origin: string, fetcher: typeof apiFetchOptional = apiFetchOptional): Promise<{ moduleUrl: string; wasmUrl?: string }> => resolveEngineUrls('pmd', origin, fetcher);

export function createFmEnvironment(): FmEnvironment {
    return createEngineEnvironment('pmd', () => new PmdWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

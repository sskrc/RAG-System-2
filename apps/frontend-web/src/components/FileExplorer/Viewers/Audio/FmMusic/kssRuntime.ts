/* The KSS player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the KSS engine; MoonBlaster's songs
   have a Worker of their own that says the song is one (the module, `engines/kss/kss.wasm`, is the same). */

import KssMbmWorker from './engines/kssMbm.worker?worker';
import KssWorker from './engines/kss.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createKssEnvironment(): FmEnvironment {
    return createEngineEnvironment('kss', () => new KssWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

export function createKssMbmEnvironment(): FmEnvironment {
    return createEngineEnvironment('kss', () => new KssMbmWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

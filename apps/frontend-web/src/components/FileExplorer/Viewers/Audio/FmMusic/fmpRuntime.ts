/* The FMP player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the FMP engine. */

import FmpWorker from './engines/fmp.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createFmpEnvironment(): FmEnvironment {
    return createEngineEnvironment('fmp', () => new FmpWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

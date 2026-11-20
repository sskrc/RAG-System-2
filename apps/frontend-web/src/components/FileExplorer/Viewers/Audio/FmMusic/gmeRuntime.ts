/* The GME player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the GME engine. */

import GmeWorker from './engines/gme.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createGmeEnvironment(): FmEnvironment {
    return createEngineEnvironment('gme', () => new GmeWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

/* The Furnace player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the Furnace engine. */

import FurWorker from './engines/furnace.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createFurEnvironment(): FmEnvironment {
    return createEngineEnvironment('furnace', () => new FurWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

/* The MUCOM88 MML player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of this engine. */

import MucWorker from './engines/muc.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createMucEnvironment(): FmEnvironment {
    return createEngineEnvironment('muc', () => new MucWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

/* The register-log player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the VGM engine. */

import VgmWorker from './engines/vgm.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createVgmEnvironment(): FmEnvironment {
    return createEngineEnvironment('vgm', () => new VgmWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

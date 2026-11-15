/* The SysEx voice player's real environments: the same as the other engines' (fmRuntime.ts), with the Worker of the machine the bank is for (the module,
   `engines/syx/syx.wasm`, is the same). */

import Dx7Worker from './engines/syxDx7.worker?worker';
import Tx81zWorker from './engines/syxTx81z.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createDx7Environment(): FmEnvironment {
    return createEngineEnvironment('syx', () => new Dx7Worker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

export function createTx81zEnvironment(): FmEnvironment {
    return createEngineEnvironment('syx', () => new Tx81zWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

/* The MDX player's real environment: the same as the PMD player's (fmRuntime.ts), with the Worker of the MDX engine. */

import MdxWorker from './engines/mdx.worker?worker';
import { createEngineEnvironment } from './fmEnvironment';
import type { FmEnvironment } from './fmPlayer';

export function createMdxEnvironment(): FmEnvironment {
    return createEngineEnvironment('mdx', () => new MdxWorker() as unknown as ReturnType<FmEnvironment['createWorker']>);
}

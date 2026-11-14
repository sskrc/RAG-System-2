/* The FM player's real environment: the Worker Vite builds, the Worklet it builds as a module of
   its own, the engine's module under /libs/fm-audio/, and the browser's clock and AudioContext.

   Apart from FmPlayer so that FmPlayer can be run on fakes (vitest has no Worker and no audio). */

import PmdWorker from './engines/pmd.worker?worker';
import workletUrl from './fm.worklet?worker&url';
import { createAudioOutput } from './audioOutput';
import { probeAudioCapability, silentNow } from './clock';
import type { FmEnvironment } from './fmPlayer';

/** Where the engine's module is. With the origin on it: Vite's dev server appends `?import` to a
    dynamic import of a URL that starts with `/` and then refuses a file in public/ (TrackerPlayer's
    import says the same). */
export function pmdModuleUrl(origin: string): string {
    return new URL('/libs/fm-audio/engines/pmd/pmd.mjs', origin).href;
}

export function createFmEnvironment(): FmEnvironment {
    return {
        capability: probeAudioCapability(),
        moduleUrl: pmdModuleUrl(window.location.origin),
        createWorker: () => new PmdWorker() as unknown as ReturnType<FmEnvironment['createWorker']>,
        createAudioOutput: (sampleRate) => createAudioOutput(sampleRate, workletUrl),
        clock: silentNow,
    };
}

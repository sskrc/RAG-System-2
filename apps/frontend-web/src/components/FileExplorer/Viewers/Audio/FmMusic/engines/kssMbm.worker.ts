/* The KSS engine's Worker for MoonBlaster's songs (.mbm): kss.worker.ts with the song told to be MoonBlaster's. The format has no mark of
   its own (libkss: "undecidable"), so the registry gives the extension its own row, and this Worker, that say it. The module is the same. */

import { PmdCore, type KssModule } from '../pmdCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<KssModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    const core = new PmdCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined), 'kss-mbm');
    return { core, meta: { id: 'kss', sampleRate: core.sampleRate, stateLayout: core.layout } };
});

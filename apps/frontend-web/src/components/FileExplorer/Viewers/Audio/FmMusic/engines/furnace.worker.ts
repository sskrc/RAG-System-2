/* The Furnace engine's Worker (a module Worker, built by Vite: `?worker`): the PMD engine's Worker (pmd.worker.ts) with the module of
   apps/fm-audio/furnace, whose calls are Furnace's engine behind the wrapper (`fmfur_*`), served from /libs/fm-audio/ by the page's own origin. */

import { FurCore, type FurModule } from '../furCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<FurModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    // the WASM at the URL the page gave (with its digest in it), where the glue would look beside itself
    const core = new FurCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined));
    return { core, meta: { id: 'furnace', sampleRate: core.sampleRate, stateLayout: core.layout } };
});

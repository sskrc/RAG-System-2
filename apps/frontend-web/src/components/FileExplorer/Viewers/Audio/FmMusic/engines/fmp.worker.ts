/* The FMP engine's Worker (a module Worker, built by Vite: `?worker`): the PMD engine's Worker (pmd.worker.ts) with the module of
   apps/fm-audio/fmp, whose calls are the driver's own (`fm98_fmp_*`), served from /libs/fm-audio/ by the page's own origin. */

import { PmdCore, type FmpModule } from '../pmdCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<FmpModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    // the WASM at the URL the page gave (with its digest in it), where the glue would look beside itself
    const core = new PmdCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined), 'fmp');
    return { core, meta: { id: 'fmp', sampleRate: core.sampleRate, stateLayout: core.layout } };
});

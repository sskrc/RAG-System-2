/* The KSS engine's Worker (a module Worker, built by Vite: `?worker`): the PMD engine's Worker (pmd.worker.ts) with the module of
   apps/fm-audio/kss, whose calls are `fm98_kss_*`, served from /libs/fm-audio/ by the page's own origin. */

import { PmdCore, type KssModule } from '../pmdCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<KssModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    const core = new PmdCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined), 'kss');
    return { core, meta: { id: 'kss', sampleRate: core.sampleRate, stateLayout: core.layout } };
});

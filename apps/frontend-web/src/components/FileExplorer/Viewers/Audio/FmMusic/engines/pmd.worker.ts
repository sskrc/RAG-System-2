/* The PMD engine's Worker (a module Worker, built by Vite: `?worker`).

   workerShell.ts is the logic; this file is the scope it runs in and the engine it loads: apps/fm-audio/pmd's glue and WASM, served
   from /libs/fm-audio/ by the page's own origin, where the page's CSP allows them (docs/fm-audio.md, "CSP の実測"). */

import { PmdCore, type PmdModule } from '../pmdCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<PmdModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    // `@vite-ignore` for the same reason TrackerPlayer's import has it.
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    // the WASM at the URL the page gave (with its digest in it), where the glue would look beside itself
    const core = new PmdCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined));
    return { core, meta: { id: 'pmd', sampleRate: core.sampleRate, stateLayout: core.layout } };
});

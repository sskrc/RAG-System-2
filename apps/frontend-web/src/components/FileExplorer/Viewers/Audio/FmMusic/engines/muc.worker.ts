/* The MUCOM88 MML engine's Worker (a module Worker, built by Vite: `?worker`): the MDX engine's Worker (mdx.worker.ts) with the module of
   apps/fm-audio/muc, the chip of the engine. The compiler and the sequencer are in this Worker too (mucCore.ts), so a file that is not
   what it says is read here and never on the page's thread. */

import { MUC_LAYOUT, MucCore, type MucModule } from '../mucCore';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<MucModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    // the WASM at the URL the page gave (with its digest in it), where the glue would look beside itself
    const core = new MucCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined));
    return { core, meta: { id: 'muc', sampleRate: core.sampleRate, stateLayout: { ...MUC_LAYOUT } } };
});

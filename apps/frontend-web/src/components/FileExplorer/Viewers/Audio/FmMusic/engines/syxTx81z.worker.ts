/* The SysEx voice engine's Worker for the tx81z machines' banks (a module Worker, built by Vite: `?worker`): the PMD engine's Worker (pmd.worker.ts) with the module of
   apps/fm-audio/syx, whose calls are `fm98_syx_*`, served from /libs/fm-audio/ by the page's own origin. The module has both synthesizers; this Worker starts the
   tx81z one, which has its own sample rate (the page makes the audio context at the rate the engine says when it is up). */

import { SyxCore, type SyxModule } from '../syxCore';
import { SYX_STATE_WORDS } from '../syxState';
import { startWorkerShell, type ShellScope } from '../workerShell';

type CreateModule = (options?: { locateFile?: (name: string) => string }) => Promise<SyxModule>;

startWorkerShell(self as unknown as ShellScope, async (moduleUrl, wasmUrl) => {
    // Resolved at run time, not bundled: the engine's glue is a built file of the bundle (fm-audio.tar.gz).
    const glue = (await import(/* @vite-ignore */ moduleUrl)) as { default: CreateModule };
    const core = new SyxCore(await glue.default(wasmUrl ? { locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl : name) } : undefined), 'tx81z');
    return { core, meta: { id: 'syx', sampleRate: core.sampleRate, stateLayout: { words: SYX_STATE_WORDS } } };
});

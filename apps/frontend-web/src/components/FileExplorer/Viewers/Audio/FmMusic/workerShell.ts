/* The shell of an engine's Worker, apart from the Worker scope (engines/pmd.worker.ts is a few lines around it; this is the
   part vitest can run).

   It loads the engine (`createEngine`), says `ready`, and hands the page's requests to an EngineSession. It yields to its own
   message queue between units of work (a MessageChannel, which unlike setTimeout is not held back to 4 ms once nested), so that a
   seek or a credit that arrives is seen at the next unit and not after the whole job. It connects the PCM channel the page gives
   (`attach`) to the session, and the Worklet's `consumed` back to it.

   What it does not do: decide anything about the song. That is EngineSession's. */

import type { FmEngineCore } from './engineCore';
import { EngineSession } from './engineSession';
import type { ConsumedMessage, FmEngineMeta, WorkerEvent, WorkerRequest } from './engine-protocol';

export interface ShellScope {
    onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
    postMessage(message: WorkerEvent, transfer?: Transferable[]): void;
}

export interface ShellEngine {
    core: FmEngineCore;
    meta: FmEngineMeta;
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function startWorkerShell(scope: ShellScope, createEngine: (moduleUrl: string, wasmUrl?: string) => Promise<ShellEngine>): void {
    const post = (event: WorkerEvent, transfer: Transferable[] = []) => scope.postMessage(event, transfer);
    let session: EngineSession | null = null;
    let pcmPort: MessagePort | null = null;
    let scheduled = false;

    const turn = new MessageChannel();
    const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        turn.port2.postMessage(0);
    };
    turn.port1.onmessage = () => {
        scheduled = false;
        if (!session) return;
        let more = false;
        try {
            more = session.step();
        } catch (error) {
            // the session catches what the engine does; this is a bug in the session itself
            post({ type: 'error', epoch: -1, code: 'internal', message: describe(error) });
        }
        if (more) schedule();
    };

    async function init(moduleUrl: string, wasmUrl?: string): Promise<void> {
        try {
            const engine = await createEngine(moduleUrl, wasmUrl);
            session = new EngineSession(engine.core, { post });
            post({ type: 'ready', engine: engine.meta });
        } catch (error) {
            post({ type: 'error', epoch: -1, code: 'worker', message: describe(error) });
        }
    }

    scope.onmessage = (event) => {
        const request = event.data;
        switch (request.type) {
            case 'init':
                void init(request.moduleUrl, request.wasmUrl);
                return;
            case 'attach':
                if (pcmPort) pcmPort.onmessage = null;
                pcmPort = request.pcmPort;
                if (pcmPort) {
                    const port = pcmPort;
                    port.onmessage = (message: MessageEvent<ConsumedMessage>) => {
                        session?.handleConsumed(message.data);
                        schedule();
                    };
                }
                session?.setPcm(pcmPort ? { post: (message, transfer) => pcmPort?.postMessage(message, transfer ?? []) } : null);
                return;
            default:
                session?.handle(request);
                schedule();
        }
    };
}

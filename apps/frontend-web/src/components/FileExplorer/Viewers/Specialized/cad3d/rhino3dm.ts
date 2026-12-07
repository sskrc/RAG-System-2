import Rhino3dmWorker from './rhino3dm.worker?worker';
import type { RhinoRequest, RhinoResponse } from './rhino3dm.worker';
import type { Cad3dModel } from './types';

/**
 * 3DM files are read in a worker (rhino3dm.worker.ts says why). One worker
 * serves the page; it is ended a minute after its last file, which also hands
 * back the WASM heap.
 */

const IDLE_MS = 60_000;

let worker: Worker | null = null;
let idleTimer: number | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (model: Cad3dModel) => void; reject: (error: Error) => void }>();

const stopWorker = () => {
    worker?.terminate();
    worker = null;
};

const getWorker = (): Worker => {
    if (!worker) {
        const started = new Rhino3dmWorker();
        started.onmessage = (event: MessageEvent<RhinoResponse>) => {
            const request = pending.get(event.data.id);
            if (!request) return;
            pending.delete(event.data.id);
            if ('error' in event.data) request.reject(new Error(event.data.error));
            else request.resolve(event.data.model);
            if (pending.size === 0) idleTimer = window.setTimeout(stopWorker, IDLE_MS);
        };
        started.onerror = (event) => {
            event.preventDefault();
            const error = new Error(event.message || 'The 3DM reader stopped.');
            for (const request of pending.values()) request.reject(error);
            pending.clear();
            if (worker === started) stopWorker();
        };
        worker = started;
    }
    return worker;
};

/** The model of a 3DM file. `buffer` is handed to the worker (detached here). */
export function readRhino(buffer: ArrayBuffer): Promise<Cad3dModel> {
    window.clearTimeout(idleTimer);
    const id = nextId++;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        getWorker().postMessage({ id, buffer } satisfies RhinoRequest, [buffer]);
    });
}

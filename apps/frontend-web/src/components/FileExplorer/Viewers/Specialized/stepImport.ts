import type { OcctMeshFace } from 'occt-import-js';
import StepImportWorker from './stepImport.worker?worker';
import type { OcctFormat } from './model3dExtra/occtFormat';

/**
 * STEP files are meshed in a worker (stepImport.worker.ts says why). One
 * worker serves the page; it is ended a minute after its last file, which
 * also hands back the CAD kernel's memory (a large part grows its heap, and a
 * wasm heap never shrinks).
 */

/** One mesh of the file, its arrays already typed (they cross from the worker without a copy). */
export interface StepMesh {
    name?: string;
    color?: [number, number, number];
    brepFaces: OcctMeshFace[];
    position: Float32Array;
    normal: Float32Array | null;
    index: Uint32Array;
}

export interface StepImportRequest {
    id: number;
    buffer: ArrayBuffer;
    /** STEP unless the file is IGES or a B-rep. */
    format: OcctFormat;
}

export type StepImportResponse = { id: number; meshes: StepMesh[] } | { id: number; error: string };

const IDLE_MS = 60_000;

let worker: Worker | null = null;
let idleTimer: number | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (meshes: StepMesh[]) => void; reject: (error: Error) => void }>();

const stopWorker = () => {
    worker?.terminate();
    worker = null;
};

const getWorker = (): Worker => {
    if (!worker) {
        const started = new StepImportWorker();
        started.onmessage = (event: MessageEvent<StepImportResponse>) => {
            const request = pending.get(event.data.id);
            if (!request) return;
            pending.delete(event.data.id);
            if ('error' in event.data) request.reject(new Error(event.data.error));
            else request.resolve(event.data.meshes);
            if (pending.size === 0) idleTimer = window.setTimeout(stopWorker, IDLE_MS);
        };
        // The worker itself failed (its script, or out of memory): what it held
        // fails with it, and the next file starts a fresh one.
        started.onerror = (event) => {
            event.preventDefault();
            const error = new Error(event.message || 'The STEP importer stopped.');
            for (const request of pending.values()) request.reject(error);
            pending.clear();
            if (worker === started) stopWorker();
        };
        worker = started;
    }
    return worker;
};

/** The meshes of a STEP (or IGES, or B-rep) file. `buffer` is handed to the worker (detached here). */
export function importStep(buffer: ArrayBuffer, format: OcctFormat = 'step'): Promise<StepMesh[]> {
    window.clearTimeout(idleTimer);
    return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        getWorker().postMessage({ id, buffer, format } satisfies StepImportRequest, [buffer]);
    });
}

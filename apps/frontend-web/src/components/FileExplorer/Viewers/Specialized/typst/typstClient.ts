import TypstRenderWorker from './typstRender.worker?worker';
import type { TypstExtra, TypstRequest, TypstResponse } from './typstRender.worker';

/**
 * Typst documents are compiled in a worker (typstRender.worker.ts says why). One worker serves the page; it is
 * ended a minute after its last document, which also hands back the compiler's memory (a wasm heap never shrinks).
 */

export class TypstError extends Error {
    constructor(readonly code: 'missing' | 'compile' | 'stopped', readonly messages: string[]) {
        super(messages[0] ?? code);
        this.name = 'TypstError';
    }
}

const IDLE_MS = 60_000;

let worker: Worker | null = null;
let idleTimer: number | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (svg: string) => void; reject: (error: TypstError) => void }>();

/** The font sets the running worker was built with. */
let workerExtras = new Set<TypstExtra>();
/** Documents being compiled: the worker is replaced only after they are done. */
const inflight = new Set<Promise<string>>();

const stopWorker = () => {
    worker?.terminate();
    worker = null;
    workerExtras = new Set();
};

const CJK = /[\u2e80-\u312f\u3190-\u9fff\uac00-\ud7ff\uf900-\ufaff\uff00-\uffef]/;
const EMOJI = /[\u{1f000}-\u{1faff}\u2600-\u27bf\u2b50\u2b55\u231a-\u23ff]/u;

/** Which of the extra font sets a document needs: Japanese, Chinese and Korean text, and emoji. */
const extrasFor = (source: string): TypstExtra[] => {
    const found: TypstExtra[] = [];
    if (CJK.test(source)) found.push('cjk');
    if (EMOJI.test(source)) found.push('emoji');
    return found;
};

const getWorker = (): Worker => {
    if (!worker) {
        const started = new TypstRenderWorker();
        started.onmessage = (event: MessageEvent<TypstResponse>) => {
            const request = pending.get(event.data.id);
            if (!request) return;
            pending.delete(event.data.id);
            if ('error' in event.data) request.reject(new TypstError(event.data.error, event.data.messages));
            else request.resolve(event.data.svg);
            if (pending.size === 0) idleTimer = window.setTimeout(stopWorker, IDLE_MS);
        };
        // The worker itself failed (its script, or out of memory): what it held fails with it, and the next document starts a fresh one.
        started.onerror = (event) => {
            event.preventDefault();
            const error = new TypstError('stopped', [event.message || 'The Typst compiler stopped.']);
            for (const request of pending.values()) request.reject(error);
            pending.clear();
            stopWorker();
        };
        worker = started;
    }
    return worker;
};

/**
 * The document as one SVG (every page, one below the other). The compiler is built once with its fonts, so a
 * document that needs a font set the worker lacks waits for the running ones, then gets a fresh worker.
 */
export async function compileTypst(source: string): Promise<string> {
    window.clearTimeout(idleTimer);
    const needed = extrasFor(source);
    if (worker && needed.some((e) => !workerExtras.has(e))) {
        await Promise.allSettled([...inflight]);
        if (worker && needed.some((e) => !workerExtras.has(e))) {
            const keep = [...workerExtras];
            stopWorker();
            for (const e of keep) workerExtras.add(e);
        }
    }
    for (const e of needed) workerExtras.add(e);
    const run = new Promise<string>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        const request: TypstRequest = { id, source, extras: [...workerExtras] };
        getWorker().postMessage(request);
    });
    inflight.add(run);
    const done = () => inflight.delete(run);
    run.then(done, done);
    return run;
}

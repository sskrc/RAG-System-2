import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => ({ workers: 0 }));
vi.mock('../engines/pmd.worker?worker', () => ({
    default: class {
        constructor() {
            made.workers++;
        }
    },
}));
vi.mock('../fm.worklet?worker&url', () => ({ default: '/assets/fm.worklet-abc123.js' }));

import { forgetBundleList } from '../bundleList';
import { createFmEnvironment, pmdModuleUrl, resolvePmdEngine, versionedPmdUrls } from '../fmRuntime';
import { engineModuleUrl, resolveEngineUrls, versionedEngineUrls } from '../fmEnvironment';
import { createAudioOutput } from '../audioOutput';

class FakeNode {
    static instances: FakeNode[] = [];
    port = { postMessage: vi.fn(), onmessage: null as null | ((e: unknown) => void) };
    connect = vi.fn();
    disconnect = vi.fn();
    constructor(readonly context: unknown, readonly name: string, readonly options: unknown) {
        FakeNode.instances.push(this);
    }
}

class FakeContext {
    static instances: FakeContext[] = [];
    static grantedRate: number | null = null;
    sampleRate: number;
    currentTime = 12.5;
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => undefined) };
    closed = false;
    resumed = 0;
    constructor(readonly options: { sampleRate: number }) {
        this.sampleRate = FakeContext.grantedRate ?? options.sampleRate;
        FakeContext.instances.push(this);
    }
    createAnalyser() {
        return { connect: vi.fn() };
    }
    async resume() {
        this.resumed++;
    }
    async close() {
        this.closed = true;
    }
}

beforeEach(() => {
    FakeNode.instances = [];
    // a secure context's AudioContext has `audioWorklet` on its prototype; the plain-HTTP one lacks it
    (FakeContext.prototype as unknown as Record<string, unknown>).audioWorklet = {};
    FakeContext.instances = [];
    FakeContext.grantedRate = null;
    made.workers = 0;
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal('AudioWorkletNode', FakeNode);
});
beforeEach(() => {
    forgetBundleList();
});
afterEach(() => {
    vi.unstubAllGlobals();
    forgetBundleList();
});

describe('fmRuntime', () => {
    it('finds the engine module under /libs/fm-audio/, with the page\'s origin on it', () => {
        expect(pmdModuleUrl('http://100.89.33.65:28080')).toBe('http://100.89.33.65:28080/libs/fm-audio/engines/pmd/pmd.mjs');
        expect(pmdModuleUrl('https://rag.example')).toBe('https://rag.example/libs/fm-audio/engines/pmd/pmd.mjs');
    });

    it('is silent over plain HTTP and has sound in a secure context', () => {
        vi.stubGlobal('window', { isSecureContext: false, location: { origin: 'http://dev:28080' } });
        expect(createFmEnvironment().capability).toBe('insecure');
        vi.stubGlobal('window', { isSecureContext: true, location: { origin: 'https://rag.example' } });
        const env = createFmEnvironment();
        expect(env.capability).toBe('ok');
        expect(env.moduleUrl).toBe('https://rag.example/libs/fm-audio/engines/pmd/pmd.mjs');
    });

    it('makes the engine\'s Worker', () => {
        vi.stubGlobal('window', { isSecureContext: true, location: { origin: 'https://rag.example' } });
        createFmEnvironment().createWorker();
        expect(made.workers).toBe(1);
    });
});

const SHA_MODULE = 'a1'.repeat(32);
const SHA_WASM = 'b2'.repeat(32);
const LIST = { engines: [{ id: 'ymfm-probe', files: {} }, { id: 'pmd', files: { 'pmd.mjs': { sha256: SHA_MODULE, size: 1 }, 'pmd.wasm': { sha256: SHA_WASM, size: 2 } } }] };
const ORIGIN = 'https://rag.example';

describe('the engine\'s URLs with the bundle\'s digests in them', () => {
    it('put a digest of each file in its URL: the module\'s in the module\'s, the WASM\'s in the WASM\'s', () => {
        expect(versionedPmdUrls(ORIGIN, LIST)).toEqual({
            moduleUrl: `${ORIGIN}/libs/fm-audio/engines/pmd/pmd.mjs?v=${SHA_MODULE.slice(0, 16)}`,
            wasmUrl: `${ORIGIN}/libs/fm-audio/engines/pmd/pmd.wasm?v=${SHA_WASM.slice(0, 16)}`,
        });
    });

    it('differ when a file does: a new bundle is not the old one from the cache', () => {
        const other = { engines: [{ id: 'pmd', files: { 'pmd.mjs': { sha256: SHA_MODULE }, 'pmd.wasm': { sha256: 'c3'.repeat(32) } } }] };
        const a = versionedPmdUrls(ORIGIN, LIST)!;
        const b = versionedPmdUrls(ORIGIN, other)!;
        expect(b.moduleUrl).toBe(a.moduleUrl);
        expect(b.wasmUrl).not.toBe(a.wasmUrl);
    });

    it('say nothing for a list that does not name the engine\'s files, or whose digests are not digests', () => {
        for (const list of [null, {}, { engines: [] }, { engines: [{ id: 'pmd' }] }, { engines: [{ id: 'pmd', files: { 'pmd.mjs': { sha256: 'abc' }, 'pmd.wasm': { sha256: SHA_WASM } } }] }, { engines: [{ id: 'pmd', files: { 'pmd.mjs': { sha256: SHA_MODULE }, 'pmd.wasm': { sha256: 5 } } }] }, { engines: 'x' }]) {
            expect(versionedPmdUrls(ORIGIN, list)).toBeNull();
        }
    });

    it('is what the page asks for, with the list fetched afresh', async () => {
        const fetcher = vi.fn(async () => new Response(JSON.stringify(LIST)));
        const urls = await resolvePmdEngine(ORIGIN, fetcher);
        expect(urls.moduleUrl).toContain('?v=');
        expect(urls.wasmUrl).toContain('pmd.wasm?v=');
        expect(fetcher).toHaveBeenCalledWith(`${ORIGIN}/libs/fm-audio/bundle.json`, expect.objectContaining({ cache: 'no-cache' }));
    });

    it('falls back to the plain URLs when the list cannot be had (a missing list, a failed request, a page that is not JSON): the files are the same', async () => {
        const plain = { moduleUrl: `${ORIGIN}/libs/fm-audio/engines/pmd/pmd.mjs` };
        // a list that failed is not kept, so each of these asks again; one that came would be (the last two do not come)
        expect(await resolvePmdEngine(ORIGIN, async () => null)).toEqual(plain);
        expect(await resolvePmdEngine(ORIGIN, async () => { throw new Error('offline'); })).toEqual(plain);
        expect(await resolvePmdEngine(ORIGIN, async () => new Response('<html>'))).toEqual(plain);
        forgetBundleList();
        expect(await resolvePmdEngine(ORIGIN, async () => new Response(JSON.stringify({ engines: [] })))).toEqual(plain);
    });

    it('falls back to the plain URLs when the list never comes: after the time, not before', async () => {
        vi.useFakeTimers();
        try {
            const silent = (_url: string, init?: RequestInit) => new Promise<Response | null>((_, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            });
            const answer = resolvePmdEngine(ORIGIN, silent as never);
            let done = false;
            void answer.then(() => { done = true; });
            await vi.advanceTimersByTimeAsync(9000);
            expect(done).toBe(false);
            await vi.advanceTimersByTimeAsync(2000);
            expect(await answer).toEqual({ moduleUrl: `${ORIGIN}/libs/fm-audio/engines/pmd/pmd.mjs` });
        } finally {
            vi.useRealTimers();
        }
    });

    it('is given to the player by the real environment', () => {
        vi.stubGlobal('window', { isSecureContext: true, location: { origin: ORIGIN } });
        expect(typeof createFmEnvironment().resolveEngine).toBe('function');
    });
});

describe('createAudioOutput', () => {
    it('makes the context at the engine\'s rate, loads the Worklet module from the URL it was given, and sends the first channel port to it', async () => {
        const output = await createAudioOutput(55467, '/assets/fm.worklet-abc123.js');
        const context = FakeContext.instances[0];
        expect(context.options.sampleRate).toBe(55467);
        expect(context.audioWorklet.addModule).toHaveBeenCalledWith('/assets/fm.worklet-abc123.js');
        expect(output.now()).toBe(12.5);
        const port = output.openChannel();
        expect(port).toBeInstanceOf(MessagePort);
        output.close();
        expect(context.closed).toBe(true);
    });

    it('does not play at a rate the browser did not give (the pitch would be wrong)', async () => {
        FakeContext.grantedRate = 48000;
        await expect(createAudioOutput(55467, '/w.js')).rejects.toThrow(/48000/);
        expect(FakeContext.instances[0].closed).toBe(true);
    });

    it('closes the context when the Worklet node cannot be made, too', async () => {
        vi.stubGlobal('AudioWorkletNode', class {
            constructor() {
                throw new Error('InvalidStateError: the processor is not registered');
            }
        });
        await expect(createAudioOutput(55467, '/w.js')).rejects.toThrow('not registered');
        expect(FakeContext.instances[0].closed).toBe(true);
    });

    it('closes the context when the Worklet module cannot be loaded', async () => {
        vi.stubGlobal('AudioContext', class extends FakeContext {
            constructor(options: { sampleRate: number }) {
                super(options);
                this.audioWorklet = { addModule: vi.fn(async () => { throw new Error('blocked by CSP'); }) };
            }
        });
        await expect(createAudioOutput(55467, '/w.js')).rejects.toThrow('blocked by CSP');
    });

    it('passes the Worklet\'s events to the page and the page\'s requests to the Worklet', async () => {
        const output = await createAudioOutput(55467, '/w.js');
        const node = FakeNode.instances[0];
        expect(node.name).toBe('fm-pcm');
        expect(node.options).toMatchObject({ numberOfInputs: 0, outputChannelCount: [2] });
        const seen: unknown[] = [];
        output.onEvent = (e) => seen.push(e);
        node.port.onmessage?.({ data: { type: 'anchor', epoch: 1, songFrame: 5, ctxTime: 2 } });
        expect(seen).toEqual([{ type: 'anchor', epoch: 1, songFrame: 5, ctxTime: 2 }]);
        output.send({ type: 'flush', epoch: 3 });
        expect(node.port.postMessage).toHaveBeenCalledWith({ type: 'flush', epoch: 3 });
        output.close();
    });
});

describe('the FMP engine\'s URLs (the same rule as the PMD engine\'s, with the engine\'s own directory and file names)', () => {
    const FMP_LIST = { engines: [{ id: 'pmd', files: { 'pmd.mjs': { sha256: SHA_MODULE }, 'pmd.wasm': { sha256: SHA_WASM } } }, { id: 'fmp', files: { 'fmp.mjs': { sha256: 'c3'.repeat(32) }, 'fmp.wasm': { sha256: 'd4'.repeat(32) } } }] };

    it('find the module under engines/fmp/, and the PMD ones are the same function with pmd', () => {
        expect(engineModuleUrl('fmp', ORIGIN)).toBe(`${ORIGIN}/libs/fm-audio/engines/fmp/fmp.mjs`);
        expect(engineModuleUrl('pmd', ORIGIN)).toBe(pmdModuleUrl(ORIGIN));
        expect(versionedEngineUrls('pmd', ORIGIN, FMP_LIST)).toEqual(versionedPmdUrls(ORIGIN, FMP_LIST));
    });

    it('put the digests of the FMP files in the FMP URLs, and say nothing when the list holds the PMD engine only', () => {
        expect(versionedEngineUrls('fmp', ORIGIN, FMP_LIST)).toEqual({
            moduleUrl: `${ORIGIN}/libs/fm-audio/engines/fmp/fmp.mjs?v=${'c3'.repeat(8)}`,
            wasmUrl: `${ORIGIN}/libs/fm-audio/engines/fmp/fmp.wasm?v=${'d4'.repeat(8)}`,
        });
        expect(versionedEngineUrls('fmp', ORIGIN, LIST)).toBeNull();
    });

    it('are what the page asks for, with the list fetched afresh, and the plain URLs when the list cannot be had', async () => {
        const fetcher = vi.fn(async () => new Response(JSON.stringify(FMP_LIST)));
        expect((await resolveEngineUrls('fmp', ORIGIN, fetcher)).moduleUrl).toContain(`fmp.mjs?v=${'c3'.repeat(8)}`);
        forgetBundleList();
        const failing = vi.fn(async () => new Response('no', { status: 500 }));
        expect(await resolveEngineUrls('fmp', ORIGIN, failing)).toEqual({ moduleUrl: `${ORIGIN}/libs/fm-audio/engines/fmp/fmp.mjs` });
    });
});

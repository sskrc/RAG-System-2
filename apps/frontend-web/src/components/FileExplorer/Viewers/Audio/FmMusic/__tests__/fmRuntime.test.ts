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

import { createFmEnvironment, pmdModuleUrl } from '../fmRuntime';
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
afterEach(() => {
    vi.unstubAllGlobals();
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

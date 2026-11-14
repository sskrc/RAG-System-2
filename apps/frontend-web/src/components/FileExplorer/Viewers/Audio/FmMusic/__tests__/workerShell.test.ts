import { describe, expect, it } from 'vitest';
import { startWorkerShell, type ShellScope } from '../workerShell';
import { BLOCK_FRAMES, type PcmMessage, type WorkerEvent, type WorkerRequest } from '../engine-protocol';
import { FAKE_RATE, FakeCore } from './fakeCore';

const META = { id: 'fake', sampleRate: FAKE_RATE, stateLayout: {} };

function shell(createEngine = async () => ({ core: new FakeCore(), meta: META })) {
    const posted: WorkerEvent[] = [];
    const scope: ShellScope & { posted: WorkerEvent[] } = {
        posted,
        onmessage: null,
        postMessage: (event) => {
            posted.push(event);
        },
    };
    startWorkerShell(scope, createEngine);
    const send = (request: WorkerRequest) => scope.onmessage?.({ data: request } as MessageEvent<WorkerRequest>);
    return { posted, send };
}

async function until(what: string, test: () => boolean, ms = 3000): Promise<void> {
    const start = Date.now();
    while (!test()) {
        if (Date.now() - start > ms) throw new Error(`timed out: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
}

const SONG = new Uint8Array([1, 2, 3]);

describe('the Worker shell', () => {
    it('loads the engine, says ready with what the engine says of itself, and loads a song', async () => {
        const { posted, send } = shell();
        send({ type: 'init', moduleUrl: 'x' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        expect(posted[0]).toEqual({ type: 'ready', engine: META });
        send({ type: 'load', epoch: 1, song: SONG, files: [], loops: 2 });
        await until('loaded', () => posted.some((e) => e.type === 'loaded'));
        await until('blocks', () => posted.filter((e) => e.type === 'block').length >= 2);
    });

    it('gives the engine the URLs the page sent: the module\'s and the WASM\'s', async () => {
        const asked: (string | undefined)[][] = [];
        const { posted, send } = shell(async (moduleUrl?: string, wasmUrl?: string) => {
            asked.push([moduleUrl, wasmUrl]);
            return { core: new FakeCore(), meta: META };
        });
        send({ type: 'init', moduleUrl: 'http://x/pmd.mjs?v=1', wasmUrl: 'http://x/pmd.wasm?v=2' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        expect(asked).toEqual([['http://x/pmd.mjs?v=1', 'http://x/pmd.wasm?v=2']]);
        const bare = shell(async (moduleUrl?: string, wasmUrl?: string) => {
            asked.push([moduleUrl, wasmUrl]);
            return { core: new FakeCore(), meta: META };
        });
        bare.send({ type: 'init', moduleUrl: 'http://x/pmd.mjs' });
        await until('ready', () => bare.posted.some((e) => e.type === 'ready'));
        expect(asked[1]).toEqual(['http://x/pmd.mjs', undefined]);
    });

    it('says why when the engine cannot be loaded (error of no epoch, so the page ends the Worker)', async () => {
        const { posted, send } = shell(async () => {
            throw new Error('import failed');
        });
        send({ type: 'init', moduleUrl: 'x' });
        await until('error', () => posted.length > 0);
        expect(posted[0]).toEqual({ type: 'error', epoch: -1, code: 'worker', message: 'import failed' });
    });

    it('sends the PCM down the channel it was given, takes the Worklet\'s consumed from it, and does so only after attach', async () => {
        const { posted, send } = shell();
        send({ type: 'init', moduleUrl: 'x' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        const channel = new MessageChannel();
        const pcm: PcmMessage[] = [];
        channel.port2.onmessage = (event) => pcm.push(event.data);
        send({ type: 'attach', pcmPort: channel.port1 });
        send({ type: 'load', epoch: 1, song: SONG, files: [], loops: 100 });
        await until('pcm', () => pcm.filter((m) => m.type === 'pcm').length >= 2);
        expect(pcm[0]).toMatchObject({ type: 'pcm', epoch: 1, startFrame: 0, frames: BLOCK_FRAMES });
        const before = pcm.length;
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(pcm.length).toBe(before); // 0.5 s ahead, and it waits
        channel.port2.postMessage({ type: 'consumed', epoch: 1, frame: 10 ** 6 });
        await until('more pcm', () => pcm.length > before + 3);
        channel.port2.close();
    });

    it('sends no PCM when attached with no channel (a silent run)', async () => {
        const { posted, send } = shell();
        send({ type: 'init', moduleUrl: 'x' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        send({ type: 'attach', pcmPort: null });
        send({ type: 'load', epoch: 1, song: SONG, files: [], loops: 100 });
        await until('blocks', () => posted.filter((e) => e.type === 'block').length >= 2);
    });

    it('takes a new channel in place of the one before (the page made a new Worklet end)', async () => {
        const { posted, send } = shell();
        send({ type: 'init', moduleUrl: 'x' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        const first = new MessageChannel();
        const second = new MessageChannel();
        const got: number[] = [0, 0];
        first.port2.onmessage = () => got[0]++;
        second.port2.onmessage = () => got[1]++;
        send({ type: 'attach', pcmPort: first.port1 });
        send({ type: 'attach', pcmPort: second.port1 });
        send({ type: 'load', epoch: 1, song: SONG, files: [], loops: 100 });
        await until('pcm', () => got[1] >= 2);
        expect(got[0]).toBe(0);
        first.port2.close();
        second.port2.close();
    });

    it('answers a seek: the song is moved and the blocks of the new epoch follow', async () => {
        const { posted, send } = shell();
        send({ type: 'init', moduleUrl: 'x' });
        await until('ready', () => posted.some((e) => e.type === 'ready'));
        send({ type: 'attach', pcmPort: null });
        send({ type: 'load', epoch: 1, song: SONG, files: [], loops: 100 });
        await until('loaded', () => posted.some((e) => e.type === 'loaded'));
        send({ type: 'seek', epoch: 2, sec: 7 });
        await until('seeked', () => posted.some((e) => e.type === 'seeked'));
        await until('block of epoch 2', () => posted.some((e) => e.type === 'block' && e.epoch === 2));
        expect(posted.find((e) => e.type === 'seeked')).toEqual({ type: 'seeked', epoch: 2, frame: 7 * FAKE_RATE });
    });
});

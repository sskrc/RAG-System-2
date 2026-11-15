import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FmLoadError, FmPlayer, FmSupersededError, type FmEnvironment, type FmPlayerOptions, type FmWorkerLike } from '../fmPlayer';
import type { FmAudioOutput } from '../audioOutput';
import type { FmEngineMeta, FmMeasure, FmSongInfo, WorkerEvent, WorkerRequest, WorkletEvent, WorkletRequest } from '../engine-protocol';
import { audioCapability, type AudioCapability } from '../clock';
import { DEFAULT_LOOPS, MAX_LOOPS, MAX_SEEK_SEC } from '../engine-protocol';

const RATE = 10000;
const BLOCK = 5000; // half a second
const ENGINE: FmEngineMeta = { id: 'pmd', sampleRate: RATE, stateLayout: {} };
const INFO: FmSongInfo = { text: [], tones: [], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } };
const MEASURE: FmMeasure = { result: 'loops', frames: 20 * RATE, loopFrame: 5 * RATE };
const SONG = new Uint8Array([1, 2, 3]);
/** The audio clock is not the silent clock: a player that mixes them up gets a position 1000 s out. */
const AUDIO_CLOCK_OFFSET = 1000;

class FakeWorker implements FmWorkerLike {
    posted: WorkerRequest[] = [];
    terminated = false;
    onmessage: ((event: { data: WorkerEvent }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    postMessage(message: WorkerRequest, transfer?: Transferable[]): void {
        // received as a copy, the sender's buffers detached: as postMessage does (a fake port is not transferable: it is left as it is)
        const buffers = (transfer ?? []).filter((item) => item instanceof ArrayBuffer);
        this.posted.push(buffers.length ? structuredClone(message, { transfer: buffers }) : message);
    }
    terminate(): void {
        this.terminated = true;
    }
    emit(event: WorkerEvent): void {
        this.onmessage?.({ data: event });
    }
    sent<T extends WorkerRequest['type']>(type: T): Extract<WorkerRequest, { type: T }>[] {
        return this.posted.filter((m): m is Extract<WorkerRequest, { type: T }> => m.type === type);
    }
}

class FakeOutput implements FmAudioOutput {
    readonly sampleRate = RATE;
    sent: WorkletRequest[] = [];
    channels = 0;
    resumed = 0;
    closed = false;
    onEvent: ((event: WorkletEvent) => void) | null = null;
    analyser = {} as AnalyserNode;
    constructor(private readonly clock: () => number) {}
    now(): number {
        return this.clock() + AUDIO_CLOCK_OFFSET;
    }
    openChannel(): MessagePort {
        this.channels++;
        return { fake: this.channels } as unknown as MessagePort;
    }
    send(request: WorkletRequest): void {
        this.sent.push(request);
    }
    async resume(): Promise<void> {
        this.resumed++;
    }
    emit(event: WorkletEvent): void {
        this.onEvent?.(event);
    }
    close(): void {
        this.closed = true;
    }
}

let time = 0;
let workers: FakeWorker[] = [];
let output: FakeOutput;
let outputsMade = 0;

function environment(capability: AudioCapability): FmEnvironment {
    return {
        capability,
        moduleUrl: 'http://x/pmd.mjs',
        createWorker: () => {
            const worker = new FakeWorker();
            workers.push(worker);
            return worker;
        },
        createAudioOutput: async () => {
            outputsMade++;
            return output;
        },
        clock: () => time,
    };
}

/** Lets the clock and the timers run for `seconds`, a tick at a time (the player's tick is 100 ms). */
async function advance(seconds: number): Promise<void> {
    for (let left = Math.round(seconds * 10); left > 0; left--) {
        time += 0.1;
        await vi.advanceTimersByTimeAsync(100);
    }
}

async function flush(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
}

/** A player with a song loaded (the Worker answered). */
async function started(capability: AudioCapability, options?: FmPlayerOptions) {
    const player = new FmPlayer(environment(capability), options);
    const loading = player.load(SONG);
    const worker = workers[workers.length - 1];
    worker.emit({ type: 'ready', engine: ENGINE });
    await flush();
    worker.emit({ type: 'loaded', epoch: player.getSnapshot().epoch, info: INFO, measure: MEASURE });
    await loading;
    return { player, worker };
}

const block = (worker: FakeWorker, epoch: number, startFrame: number) => worker.emit({ type: 'block', epoch, startFrame, frames: BLOCK, state: new Uint32Array([startFrame]) });

beforeEach(() => {
    vi.useFakeTimers();
    time = 0;
    workers = [];
    outputsMade = 0;
    output = new FakeOutput(() => time);
});
afterEach(() => {
    vi.useRealTimers();
});

describe('audioCapability', () => {
    it('is no sound over plain HTTP even though AudioWorkletNode is defined there', () => {
        expect(audioCapability({ isSecureContext: false, hasAudioWorkletNode: true, contextHasAudioWorklet: false })).toBe('insecure');
        // the decision is the secure context's: a page that is insecure is insecure whatever else it has
        expect(audioCapability({ isSecureContext: false, hasAudioWorkletNode: true, contextHasAudioWorklet: true })).toBe('insecure');
    });
    it('is unsupported in a secure context whose browser has no Worklet', () => {
        expect(audioCapability({ isSecureContext: true, hasAudioWorkletNode: false, contextHasAudioWorklet: false })).toBe('unsupported');
        expect(audioCapability({ isSecureContext: true, hasAudioWorkletNode: true, contextHasAudioWorklet: false })).toBe('unsupported');
    });
    it('is ok in a secure context with a Worklet', () => {
        expect(audioCapability({ isSecureContext: true, hasAudioWorkletNode: true, contextHasAudioWorklet: true })).toBe('ok');
    });
});

describe('FmPlayer: finding the engine', () => {
    const withResolver = (resolveEngine: FmEnvironment['resolveEngine']): FmEnvironment => ({ ...environment('insecure'), resolveEngine });

    it('starts the Worker with the URLs the environment found, the WASM\'s too', async () => {
        const player = new FmPlayer(withResolver(async () => ({ moduleUrl: 'http://x/pmd.mjs?v=1', wasmUrl: 'http://x/pmd.wasm?v=2' })));
        void player.load(SONG).catch(() => undefined);
        await flush();
        expect(workers[0].posted[0]).toEqual({ type: 'init', moduleUrl: 'http://x/pmd.mjs?v=1', wasmUrl: 'http://x/pmd.wasm?v=2' });
        player.dispose();
    });

    it('starts it with the plain module when finding the files fails', async () => {
        const player = new FmPlayer(withResolver(async () => { throw new Error('no list'); }));
        void player.load(SONG).catch(() => undefined);
        await flush();
        expect(workers[0].posted[0]).toEqual({ type: 'init', moduleUrl: 'http://x/pmd.mjs' });
        player.dispose();
    });

    it('tells a Worker that was ended while the files were looked for nothing', async () => {
        let found: (urls: { moduleUrl: string }) => void = () => undefined;
        const player = new FmPlayer(withResolver(() => new Promise((resolve) => { found = resolve; })));
        const outcome = player.load(SONG).then(() => null, (error: unknown) => error);
        player.dispose();
        found({ moduleUrl: 'http://x/pmd.mjs?v=1' });
        await flush();
        expect(workers[0].posted).toEqual([]);
        expect(await outcome).toBeInstanceOf(FmSupersededError);
    });
});

describe('FmPlayer: starting', () => {
    it('starts the Worker with the engine module and says loading, then ready once the song is loaded', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG);
        expect(player.getSnapshot().status).toBe('loading');
        const worker = workers[0];
        expect(worker.posted[0]).toEqual({ type: 'init', moduleUrl: 'http://x/pmd.mjs' });
        worker.emit({ type: 'ready', engine: ENGINE });
        await flush();
        const load = worker.sent('load')[0];
        expect(load).toMatchObject({ type: 'load', epoch: 1, loops: 2 });
        expect(Array.from(load.song)).toEqual([1, 2, 3]);
        worker.emit({ type: 'loaded', epoch: 1, info: INFO, measure: MEASURE });
        await expect(loading).resolves.toBe(INFO);
        expect(player.getSnapshot()).toMatchObject({ status: 'ready', durationSec: 20, loopStartSec: 5, engine: ENGINE });
        player.dispose();
    });

    it('passes the chip cores a load asks for to the Worker, and the snapshot says the cores the song plays on', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG, [], { core: { chip: 'libopna' } });
        const worker = workers[0];
        worker.emit({ type: 'ready', engine: ENGINE });
        await flush();
        expect(worker.sent('load')[0]).toMatchObject({ type: 'load', epoch: 1, core: { chip: 'libopna' } });
        const info = { ...INFO, core: { chip: 'libopna', ssg: 'libopna' } } as const;
        worker.emit({ type: 'loaded', epoch: 1, info, measure: MEASURE });
        await loading;
        expect(player.getSnapshot().info?.core).toEqual({ chip: 'libopna', ssg: 'libopna' });
        // a load that asks for none leaves the cores to the engine: nothing is sent
        void player.load(SONG).catch(() => undefined);
        await flush();
        expect(worker.sent('load')[1].core).toBeUndefined();
        player.dispose();
    });

    it('hands the Worker a copy of the song: the caller keeps its bytes', async () => {
        const song = new Uint8Array([9, 8, 7]);
        const player = new FmPlayer(environment('insecure'));
        void player.load(song).catch(() => undefined);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        const sent = workers[0].sent('load')[0].song;
        expect(sent).not.toBe(song);
        expect(sent.buffer).not.toBe(song.buffer);
        player.dispose();
    });

    it('a second load supersedes the first', async () => {
        const player = new FmPlayer(environment('insecure'));
        const first = player.load(SONG);
        const worker = workers[0];
        worker.emit({ type: 'ready', engine: ENGINE });
        await flush();
        const second = player.load(SONG);
        await expect(first).rejects.toBeInstanceOf(FmSupersededError);
        await flush();
        worker.emit({ type: 'loaded', epoch: 1, info: INFO, measure: MEASURE }); // the first's answer: not wanted
        expect(player.getSnapshot().status).toBe('loading');
        worker.emit({ type: 'loaded', epoch: 2, info: INFO, measure: MEASURE });
        await expect(second).resolves.toBe(INFO);
        expect(workers).toHaveLength(1);
        player.dispose();
    });

    it('answers a song the engine refused with its code, and the Worker stays for the next song', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG);
        const worker = workers[0];
        worker.emit({ type: 'ready', engine: ENGINE });
        await flush();
        worker.emit({ type: 'load-failed', epoch: 1, code: 'format', message: 'not PMD' });
        await expect(loading).rejects.toMatchObject({ name: 'FmLoadError', code: 'format' });
        expect(player.getSnapshot()).toMatchObject({ status: 'error', error: { code: 'format' } });
        expect(worker.terminated).toBe(false);
        const again = player.load(SONG);
        await flush();
        worker.emit({ type: 'loaded', epoch: 2, info: INFO, measure: MEASURE });
        await expect(again).resolves.toBe(INFO);
        expect(workers).toHaveLength(1);
        player.dispose();
    });
});

describe('FmPlayer: plain HTTP (a silent run)', () => {
    it('makes no audio output, says why it is silent, and attaches the Worker with no channel', async () => {
        const { player, worker } = await started('insecure');
        expect(outputsMade).toBe(0);
        expect(player.getSnapshot()).toMatchObject({ mode: 'silent', silentReason: 'insecure' });
        expect(worker.sent('attach')).toEqual([{ type: 'attach', pcmPort: null }]);
        await player.play();
        expect(outputsMade).toBe(0);
        expect(output.resumed).toBe(0);
        expect(output.sent).toEqual([]);
        player.dispose();
    });

    it('moves the state on a silent clock, once the first block is there, and not before', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        expect(player.getSnapshot().status).toBe('playing');
        await advance(2);
        expect(player.positionSec()).toBe(0); // no block: nothing to show, the clock waits
        block(worker, 1, 0);
        block(worker, 1, BLOCK);
        block(worker, 1, 2 * BLOCK);
        await advance(0.4); // the silent clock starts START_LATENCY_SEC (0.05) after the first block is there
        expect(player.positionSec()).toBeCloseTo(0.35, 6);
        expect(player.frameState()?.startFrame).toBe(0);
        await advance(0.4);
        expect(player.positionSec()).toBeCloseTo(0.75, 6);
        expect(player.frameState()?.startFrame).toBe(BLOCK);
        player.dispose();
    });

    it('never shows a position past the state that has been made: it waits for the Worker', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        block(worker, 1, 0);
        await advance(5);
        expect(player.positionSec()).toBeCloseTo(0.5, 6); // one block of half a second
        // and between two looks of the timer too: the position is a function of the clock, not of the last tick
        time += 0.04;
        expect(player.positionSec()).toBeCloseTo(0.5, 6);
        block(worker, 1, BLOCK);
        await advance(0.3);
        // it did not run on while it waited, so it does not leap: it goes on from the end of what it had
        expect(player.positionSec()).toBeCloseTo(0.8, 1);
        expect(player.positionSec()).toBeLessThanOrEqual(1.0);
        player.dispose();
    });

    it('credits the Worker with where the clock is, so that it makes more', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        block(worker, 1, 0);
        block(worker, 1, BLOCK);
        await advance(0.55);
        const credits = worker.sent('credit');
        expect(credits.length).toBeGreaterThan(3);
        expect(credits.every((c) => c.epoch === 1)).toBe(true);
        expect(credits[credits.length - 1].frame).toBeGreaterThan(credits[0].frame);
        expect(credits[credits.length - 1].frame).toBeCloseTo(player.positionSec() * RATE, -3);
        player.dispose();
    });

    it('holds the position when paused, and goes on from there', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        for (let i = 0; i < 6; i++) block(worker, 1, i * BLOCK);
        await advance(1.1);
        player.pause();
        const held = player.positionSec();
        expect(held).toBeCloseTo(1.05, 6);
        await advance(3);
        expect(player.positionSec()).toBe(held);
        expect(player.getSnapshot().status).toBe('paused');
        await player.play();
        await advance(0.6);
        expect(player.positionSec()).toBeCloseTo(held + 0.55, 6);
        player.dispose();
    });

    it('seeks: the screen shows the target at once, and takes the blocks of the new epoch only', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        block(worker, 1, 0);
        player.seek(7);
        expect(player.positionSec()).toBe(7);
        expect(player.getSnapshot()).toMatchObject({ epoch: 2, seeking: true });
        expect(worker.sent('seek')).toEqual([{ type: 'seek', epoch: 2, sec: 7 }]);
        expect(player.frameState()).toBeNull();
        block(worker, 1, BLOCK); // made before the seek was heard: not wanted
        expect(player.frameState()).toBeNull();
        expect(player.diagnostics().droppedBlocks).toBe(1);
        worker.emit({ type: 'seeked', epoch: 2, frame: 7 * RATE });
        expect(player.getSnapshot().seeking).toBe(false);
        block(worker, 2, 7 * RATE);
        block(worker, 2, 7 * RATE + BLOCK);
        await advance(0.3);
        expect(player.positionSec()).toBeCloseTo(7.25, 6);
        expect(player.frameState()).toMatchObject({ epoch: 2, startFrame: 7 * RATE });
        player.dispose();
    });

    it('does not seek past the end of a song of known length, and not before its start', async () => {
        const { player, worker } = await started('insecure');
        player.seek(1000);
        expect(worker.sent('seek')[0].sec).toBeCloseTo(19.9, 3);
        player.seek(-5);
        expect(worker.sent('seek')[1].sec).toBe(0);
        player.dispose();
    });

    it('stops at the end of the song and says so; play then begins again from the start', async () => {
        const { player, worker } = await started('insecure');
        await player.play();
        block(worker, 1, 0);
        block(worker, 1, BLOCK);
        worker.emit({ type: 'end', epoch: 1, frame: 2 * BLOCK });
        await advance(3);
        expect(player.positionSec()).toBeCloseTo(1, 6);
        expect(player.getSnapshot().status).toBe('ended');
        await player.play();
        expect(worker.sent('seek').at(-1)).toEqual({ type: 'seek', epoch: 2, sec: 0 });
        expect(player.getSnapshot().status).toBe('playing');
        expect(player.positionSec()).toBe(0);
        player.dispose();
    });

    it('does not play, seek or pause with no song', async () => {
        const player = new FmPlayer(environment('insecure'));
        await player.play();
        player.seek(3);
        player.pause();
        expect(player.getSnapshot().status).toBe('idle');
        expect(workers).toHaveLength(0);
        player.dispose();
    });
});

describe('FmPlayer: with sound', () => {
    it('makes the output at the engine\'s rate and hands the Worker a channel to the Worklet', async () => {
        const { player, worker } = await started('ok');
        expect(outputsMade).toBe(1);
        expect(output.channels).toBe(1);
        expect(worker.sent('attach')).toHaveLength(1);
        expect(worker.sent('attach')[0].pcmPort).not.toBeNull();
        expect(player.getSnapshot().mode).toBe('audio');
        expect(player.analyser).toBe(output.analyser);
        player.dispose();
    });

    it('starts the context and the Worklet on play, and takes its clock from the Worklet\'s anchor', async () => {
        const { player } = await started('ok');
        await player.play();
        expect(output.resumed).toBe(1);
        expect(output.sent.at(-1)).toEqual({ type: 'play' });
        // before the Worklet has played anything the song is held where it is
        expect(player.positionSec()).toBe(0);
        // the Worklet began frame 2500 (0.25 s) at context time 1000 + 3
        output.emit({ type: 'anchor', epoch: 1, songFrame: 2500, ctxTime: AUDIO_CLOCK_OFFSET + 3 });
        time = 3;
        expect(player.positionSec()).toBeCloseTo(0.25, 9);
        time = 4.5;
        expect(player.positionSec()).toBeCloseTo(1.75, 9);
        player.dispose();
    });

    it('ignores an anchor of an older epoch, and one that comes while it is not playing', async () => {
        const { player } = await started('ok');
        output.emit({ type: 'anchor', epoch: 1, songFrame: 9999, ctxTime: AUDIO_CLOCK_OFFSET });
        time = 5;
        expect(player.positionSec()).toBe(0);
        await player.play();
        player.seek(4); // epoch 2
        output.emit({ type: 'anchor', epoch: 1, songFrame: 9999, ctxTime: AUDIO_CLOCK_OFFSET + 5 });
        expect(player.positionSec()).toBe(4);
        player.dispose();
    });

    it('holds the clock where the sound stopped when the Worklet runs dry, and goes on at the next anchor', async () => {
        const { player } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        time = 2;
        output.emit({ type: 'starved', epoch: 1, songFrame: 20000, ctxTime: AUDIO_CLOCK_OFFSET + 2 });
        time = 6;
        expect(player.positionSec()).toBe(2); // the song is at frame 20000 and the sound is silent
        output.emit({ type: 'anchor', epoch: 1, songFrame: 20000, ctxTime: AUDIO_CLOCK_OFFSET + 6.1 });
        time = 7.1;
        expect(player.positionSec()).toBeCloseTo(3, 9);
        player.dispose();
    });

    it('pauses the Worklet, holds the position, and takes the exact frame the Worklet reports', async () => {
        const { player } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        time = 2;
        player.pause();
        expect(output.sent.at(-1)).toEqual({ type: 'pause' });
        expect(player.positionSec()).toBeCloseTo(2, 9);
        // the Worklet had played to frame 19840 when it heard the pause
        output.emit({ type: 'paused', epoch: 1, songFrame: 19840, ctxTime: AUDIO_CLOCK_OFFSET + 1.99 });
        time = 10;
        expect(player.positionSec()).toBeCloseTo(1.984, 9);
        expect(player.getSnapshot().status).toBe('paused');
        player.dispose();
    });

    it('a seek flushes the Worklet at the new epoch before anything is asked of the Worker', async () => {
        const { player, worker } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        player.seek(9);
        expect(output.sent.at(-1)).toEqual({ type: 'flush', epoch: 2 });
        expect(worker.sent('seek')).toEqual([{ type: 'seek', epoch: 2, sec: 9 }]);
        expect(player.positionSec()).toBe(9);
        player.dispose();
    });

    it('is ended when the Worklet says it played the last frame', async () => {
        const { player } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        time = 2;
        output.emit({ type: 'ended', epoch: 1, songFrame: 15000, ctxTime: AUDIO_CLOCK_OFFSET + 1.5 });
        time = 9;
        expect(player.getSnapshot().status).toBe('ended');
        expect(player.positionSec()).toBeCloseTo(1.5, 9);
        player.dispose();
    });

    it('does not start the sound if a pause came while the context was starting', async () => {
        const { player } = await started('ok');
        const resume = output.resume.bind(output);
        let release: () => void = () => undefined;
        output.resume = () => new Promise<void>((resolve) => {
            release = () => void resume().then(resolve);
        });
        const playing = player.play();
        player.pause();
        release();
        await playing;
        expect(output.sent.some((m) => m.type === 'play')).toBe(false);
        player.dispose();
    });

    it('falls back to a silent run when the audio output cannot be made', async () => {
        const env = environment('ok');
        env.createAudioOutput = async () => {
            throw new Error('no worklet');
        };
        const player = new FmPlayer(env);
        const loading = player.load(SONG);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        workers[0].emit({ type: 'loaded', epoch: 1, info: INFO, measure: MEASURE });
        await loading;
        expect(player.getSnapshot()).toMatchObject({ mode: 'silent', silentReason: 'failed' });
        expect(workers[0].sent('attach')).toEqual([{ type: 'attach', pcmPort: null }]);
        player.dispose();
    });

    it('reports what the Worklet counts: underruns and gaps', async () => {
        const { player } = await started('ok');
        output.emit({ type: 'stat', epoch: 1, songFrame: 0, queuedFrames: 123, underruns: 2, gaps: 1, played: 999, peak: 0.5 });
        expect(player.diagnostics()).toMatchObject({ underruns: 2, gaps: 1, queuedFrames: 123, played: 999, peak: 0.5 });
        player.dispose();
    });

    it('closes the output and ends the Worker on dispose', async () => {
        const { player, worker } = await started('ok');
        player.dispose();
        expect(worker.terminated).toBe(true);
        expect(output.closed).toBe(true);
    });
});

describe('FmPlayer: the watchdog', () => {
    it('ends a Worker that says it is busy and then says nothing for the limit, and says why', async () => {
        const player = new FmPlayer(environment('insecure'), { watchdogMs: 4000 });
        const loading = player.load(SONG);
        const first = workers[0];
        first.emit({ type: 'ready', engine: ENGINE });
        await flush();
        const outcome = loading.catch((e: unknown) => e);
        first.emit({ type: 'busy' }); // it is in a call, and the call never comes back
        await advance(3.8);
        expect(first.terminated).toBe(false);
        await advance(0.5);
        expect(first.terminated).toBe(true);
        const error = (await outcome) as FmLoadError;
        expect(error).toBeInstanceOf(FmLoadError);
        expect(error.code).toBe('stalled');
        expect(player.getSnapshot()).toMatchObject({ status: 'error', error: { code: 'stalled' } });
        expect(player.diagnostics().discardedWorkers).toBe(1);
        player.dispose();
    });

    it('makes a new Worker for the next song, and the ended one cannot speak any more', async () => {
        const player = new FmPlayer(environment('insecure'), { watchdogMs: 1000 });
        const loading = player.load(SONG);
        const first = workers[0];
        first.emit({ type: 'ready', engine: ENGINE });
        await flush();
        first.emit({ type: 'busy' });
        const outcome = loading.catch(() => undefined);
        await advance(1.5);
        await outcome;
        expect(first.terminated).toBe(true);
        const next = player.load(SONG);
        expect(workers).toHaveLength(2);
        expect(workers[1].posted[0]).toMatchObject({ type: 'init' });
        workers[1].emit({ type: 'ready', engine: ENGINE });
        await flush();
        first.emit({ type: 'loaded', epoch: player.getSnapshot().epoch, info: INFO, measure: MEASURE }); // a word from the dead
        expect(player.getSnapshot().status).toBe('loading');
        workers[1].emit({ type: 'loaded', epoch: player.getSnapshot().epoch, info: INFO, measure: MEASURE });
        await expect(next).resolves.toBe(INFO);
        expect(player.getSnapshot().status).toBe('ready');
        player.dispose();
    });

    it('ends a Worker that hangs in a block while it is playing, and stops the sound', async () => {
        const { player, worker } = await started('ok', { watchdogMs: 2000 });
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        worker.emit({ type: 'busy' });
        block(worker, 1, 0);
        await advance(2.3);
        expect(worker.terminated).toBe(true);
        expect(player.getSnapshot().status).toBe('error');
        expect(output.sent.slice(-2)).toEqual([{ type: 'pause' }, { type: 'flush', epoch: 2 }]);
        const held = player.positionSec();
        time += 5;
        expect(player.positionSec()).toBe(held);
        player.dispose();
    });

    it('leaves a Worker alone while it is idle, however long', async () => {
        const { player, worker } = await started('insecure', { watchdogMs: 1000 });
        worker.emit({ type: 'busy' });
        worker.emit({ type: 'idle' });
        await advance(600);
        expect(worker.terminated).toBe(false);
        player.dispose();
    });

    it('leaves a Worker alone while it keeps answering, even if it is busy for a long time', async () => {
        const { player, worker } = await started('insecure', { watchdogMs: 1000 });
        await player.play();
        worker.emit({ type: 'busy' });
        for (let i = 0; i < 100; i++) {
            worker.emit({ type: 'progress', epoch: 1, frame: i });
            await advance(0.5);
        }
        expect(worker.terminated).toBe(false);
        player.dispose();
    });

    it('allows the engine module longer to start than a call to answer', async () => {
        const player = new FmPlayer(environment('insecure'), { watchdogMs: 1000, initWatchdogMs: 10000 });
        const loading = player.load(SONG).catch((e: unknown) => e);
        await advance(9);
        expect(workers[0].terminated).toBe(false);
        await advance(1.5);
        expect(workers[0].terminated).toBe(true);
        expect(await loading).toMatchObject({ code: 'stalled' });
        player.dispose();
    });

    it('ends a Worker the moment it reports a stalled song', async () => {
        const { player, worker } = await started('insecure');
        worker.emit({ type: 'error', epoch: 1, code: 'stalled', message: 'cut' });
        expect(worker.terminated).toBe(true);
        expect(player.getSnapshot()).toMatchObject({ status: 'error', error: { code: 'stalled', message: 'cut' } });
        player.dispose();
    });

    it('ends a Worker that could not start its module', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG).catch((e: unknown) => e);
        workers[0].emit({ type: 'error', epoch: -1, code: 'worker', message: 'import failed' });
        expect(await loading).toMatchObject({ code: 'worker', message: 'import failed' });
        expect(workers[0].terminated).toBe(true);
        player.dispose();
    });

    it('does not blame the Worker for a silence that is this thread\'s own (it was not running)', async () => {
        const { player, worker } = await started('insecure', { watchdogMs: 4000 });
        worker.emit({ type: 'busy' });
        // the page did not run at all for 30 s (a sleeping laptop, a long task), and its first tick comes after
        time += 30;
        await vi.advanceTimersByTimeAsync(100);
        expect(worker.terminated).toBe(false);
        // but a silence that goes on after it is the Worker's
        await advance(4.5);
        expect(worker.terminated).toBe(true);
        player.dispose();
    });

    it('drops a message from a Worker that was ended on dispose', async () => {
        const { player, worker } = await started('insecure');
        player.dispose();
        expect(() => block(worker, 1, 0)).not.toThrow();
        expect(player.diagnostics().blocksReceived).toBe(0);
    });
});

describe('FmPlayer: a pause right after a seek', () => {
    it('keeps the target when the Worklet has nothing of the new epoch yet to say where the song is', async () => {
        const { player } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        time = 3;
        player.seek(15);
        player.pause();
        // the Worklet flushed and has no block of epoch 2: it does not know the frame
        output.emit({ type: 'paused', epoch: 2, songFrame: null, ctxTime: AUDIO_CLOCK_OFFSET + 3 });
        time = 9;
        expect(player.positionSec()).toBe(15);
        expect(player.getSnapshot().status).toBe('paused');
        player.dispose();
    });

    it('takes the frame the Worklet gives when it does know it', async () => {
        const { player } = await started('ok');
        await player.play();
        player.seek(15);
        player.pause();
        output.emit({ type: 'paused', epoch: 2, songFrame: 15 * RATE + 100, ctxTime: AUDIO_CLOCK_OFFSET });
        expect(player.positionSec()).toBeCloseTo(15.01, 9);
        player.dispose();
    });
});

describe('FmPlayer: what is asked of it that cannot be done', () => {
    it('does not seek to a place that is not a number, and brings a place that is not finite to one that is', async () => {
        const { player, worker } = await started('insecure');
        player.seek(Number.NaN);
        expect(worker.sent('seek')).toEqual([]);
        expect(player.positionSec()).toBe(0);
        player.seek(Number.POSITIVE_INFINITY);
        expect(worker.sent('seek')).toHaveLength(1);
        expect(Number.isFinite(worker.sent('seek')[0].sec)).toBe(true);
        expect(worker.sent('seek')[0].sec).toBeLessThanOrEqual(MAX_SEEK_SEC);
        expect(Number.isFinite(player.positionSec())).toBe(true);
        player.seek(Number.NEGATIVE_INFINITY);
        expect(worker.sent('seek')[1].sec).toBe(0);
        player.dispose();
    });

    it('brings a song of unknown length to a bounded seek too', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        workers[0].emit({ type: 'loaded', epoch: 1, info: INFO, measure: { result: 'budget', frames: 0, loopFrame: null } });
        await loading;
        player.seek(1e12);
        expect(workers[0].sent('seek')[0].sec).toBe(MAX_SEEK_SEC);
        player.dispose();
    });

    it('takes a loop count from 1 to 255, in setLoops and in load, and the default for what is not a number', async () => {
        const { player, worker } = await started('insecure');
        player.setLoops(1000);
        player.setLoops(0);
        player.setLoops(Number.NaN);
        player.setLoops(3.9);
        expect(worker.sent('loops').map((m) => m.loops)).toEqual([MAX_LOOPS, 1, DEFAULT_LOOPS, 3]);
        expect(player.getSnapshot().loops).toBe(3);
        const again = player.load(SONG, [], { loops: 100000 });
        await flush();
        expect(worker.sent('load').at(-1)?.loops).toBe(MAX_LOOPS);
        void again.catch(() => undefined);
        const nan = player.load(SONG, [], { loops: Number.NaN });
        await flush();
        expect(worker.sent('load').at(-1)?.loops).toBe(DEFAULT_LOOPS);
        void nan.catch(() => undefined);
        player.dispose();
        expect(new FmPlayer(environment('insecure'), { loops: 1e9 }).getSnapshot().loops).toBe(MAX_LOOPS);
    });
});

describe('FmPlayer: a load while a song plays', () => {
    it('stops the sound of the song before at once, at the new epoch, and does not wait for the new song', async () => {
        const { player } = await started('ok');
        await player.play();
        output.emit({ type: 'anchor', epoch: 1, songFrame: 0, ctxTime: AUDIO_CLOCK_OFFSET });
        const sentBefore = output.sent.length;
        void player.load(SONG).catch(() => undefined);
        // before the Worker has said anything of the new song: the old song is quiet
        expect(output.sent.slice(sentBefore)).toEqual([{ type: 'pause' }, { type: 'flush', epoch: 2 }]);
        expect(player.getSnapshot().status).toBe('loading');
        expect(player.positionSec()).toBe(0);
        player.dispose();
    });
});

describe('FmPlayer: a Worker that throws, and a player that is disposed in the middle of things', () => {
    it('ends a Worker whose script throws, with the message the browser gave', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG).catch((e: unknown) => e);
        workers[0].onerror?.({ message: 'SyntaxError: unexpected token' });
        expect(await loading).toMatchObject({ name: 'FmLoadError', code: 'worker', message: 'SyntaxError: unexpected token' });
        expect(workers[0].terminated).toBe(true);
        expect(player.getSnapshot().error).toMatchObject({ code: 'worker' });
        player.dispose();
    });

    it('says why the sound could not be made, not only that it could not', async () => {
        const env = environment('ok');
        env.createAudioOutput = async () => {
            throw new Error('the browser made the AudioContext at 48000 Hz, not 55467 Hz');
        };
        const player = new FmPlayer(env);
        const loading = player.load(SONG);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        workers[0].emit({ type: 'loaded', epoch: 1, info: INFO, measure: MEASURE });
        await loading;
        expect(player.getSnapshot()).toMatchObject({ mode: 'silent', silentReason: 'failed', silentDetail: 'the browser made the AudioContext at 48000 Hz, not 55467 Hz' });
        player.dispose();
    });

    it('closes the output that was being made when the player was disposed, and the load stops waiting', async () => {
        const env = environment('ok');
        let release: () => void = () => undefined;
        env.createAudioOutput = () =>
            new Promise<FmAudioOutput>((resolve) => {
                release = () => resolve(output);
            });
        const player = new FmPlayer(env);
        const loading = player.load(SONG).catch((e: unknown) => e);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        player.dispose(); // the context is still being made
        expect(await loading).toBeInstanceOf(FmSupersededError);
        release();
        await flush();
        expect(output.closed).toBe(true);
    });

    it('stops a load that is waiting for the engine when the player is disposed', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG).catch((e: unknown) => e);
        player.dispose(); // the Worker has not said ready
        expect(await loading).toBeInstanceOf(FmSupersededError);
        expect(workers[0].terminated).toBe(true);
    });

    it('stops a load that is waiting for the song when the player is disposed', async () => {
        const player = new FmPlayer(environment('insecure'));
        const loading = player.load(SONG).catch((e: unknown) => e);
        workers[0].emit({ type: 'ready', engine: ENGINE });
        await flush();
        player.dispose();
        expect(await loading).toBeInstanceOf(FmSupersededError);
    });

    it('does nothing after dispose: no play, no timer left behind', async () => {
        const { player } = await started('insecure');
        player.dispose();
        await player.play();
        player.seek(5);
        player.pause();
        expect(vi.getTimerCount()).toBe(0);
        await expect(player.load(SONG)).rejects.toBeInstanceOf(FmSupersededError);
    });
});

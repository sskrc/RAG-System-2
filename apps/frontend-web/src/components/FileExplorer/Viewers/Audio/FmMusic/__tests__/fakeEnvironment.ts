/* A page for the screen's tests: a Worker that answers as the engine's Worker does (`ready`, `loaded`, blocks), an audio
   output that counts what it was asked, and a clock the test moves. It is the same shape the player's own tests use
   (fmPlayer.test.ts), shared here because the screen's tests drive a whole viewer and not one player. */

import type { FmAudioOutput } from '../audioOutput';
import type { AudioCapability } from '../clock';
import type { FmEngineMeta, FmFile, FmMeasure, FmSongInfo, WorkerEvent, WorkerRequest, WorkletRequest, WorkletEvent } from '../engine-protocol';
import type { FmEnvironment, FmWorkerLike } from '../fmPlayer';
import { PMD_TEST_META } from './pmdViewFixtures';

export const RATE = PMD_TEST_META.sampleRate;
export const BLOCK = 4096;

export class ScriptedWorker implements FmWorkerLike {
    posted: WorkerRequest[] = [];
    terminated = false;
    onmessage: ((event: { data: WorkerEvent }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    constructor(private readonly script: { engine: FmEngineMeta; info: FmSongInfo; infoFor?: (files: FmFile[]) => FmSongInfo; measure: FmMeasure; autoLoad: boolean }) {}

    postMessage(message: WorkerRequest): void {
        this.posted.push(message);
        if (message.type === 'init') queueMicrotask(() => this.emit({ type: 'ready', engine: this.script.engine }));
        if (message.type === 'load' && this.script.autoLoad) {
            queueMicrotask(() => this.emit({ type: 'loaded', epoch: message.epoch, info: this.script.infoFor ? this.script.infoFor(message.files) : this.script.info, measure: this.script.measure }));
        }
    }

    terminate(): void {
        this.terminated = true;
    }

    emit(event: WorkerEvent): void {
        this.onmessage?.({ data: event });
    }

    sent<T extends WorkerRequest['type']>(type: T): Extract<WorkerRequest, { type: T }>[] {
        return this.posted.filter((message): message is Extract<WorkerRequest, { type: T }> => message.type === type);
    }
}

export class CountingOutput implements FmAudioOutput {
    readonly sampleRate = RATE;
    sent: WorkletRequest[] = [];
    resumed = 0;
    closed = false;
    onEvent: ((event: WorkletEvent) => void) | null = null;
    /** What the spectrum reads: a flat, quiet signal. */
    analyser = { frequencyBinCount: 1024, getByteFrequencyData: (bins: Uint8Array) => bins.fill(0), context: { sampleRate: RATE } } as unknown as AnalyserNode;
    now = () => 500;
    openChannel(): MessagePort {
        return {} as MessagePort;
    }
    send(request: WorkletRequest): void {
        this.sent.push(request);
    }
    async resume(): Promise<void> {
        this.resumed++;
    }
    close(): void {
        this.closed = true;
    }
}

export interface FakePage {
    env: FmEnvironment;
    workers: ScriptedWorker[];
    outputs: CountingOutput[];
    /** Seconds on the silent clock; the test moves it. */
    time: { now: number };
    /** The worker that is still alive (the last one made). */
    worker(): ScriptedWorker;
}

export interface FakePageOptions {
    capability?: AudioCapability;
    info?: FmSongInfo;
    /** The song info as a function of the files the song is loaded with (a song that names a file says it is loaded when it has it). */
    infoFor?: (files: FmFile[]) => FmSongInfo;
    measure?: FmMeasure;
    /** Answer a load at once (default). With false, the test sends `loaded` itself. */
    autoLoad?: boolean;
    /** Make the audio output fail with this message. */
    outputFails?: string;
    /** What the engine says it is (default: PMD's): its state layout is how the page reads a block's words. */
    engine?: FmEngineMeta;
}

export function fakePage(options: FakePageOptions = {}): FakePage {
    const workers: ScriptedWorker[] = [];
    const outputs: CountingOutput[] = [];
    const time = { now: 0 };
    const script = {
        engine: options.engine ?? PMD_TEST_META,
        info: options.info ?? { text: [], tones: [], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } },
        infoFor: options.infoFor,
        measure: options.measure ?? { result: 'loops' as const, frames: 20 * RATE, loopFrame: 5 * RATE },
        autoLoad: options.autoLoad ?? true,
    };
    const env: FmEnvironment = {
        capability: options.capability ?? 'ok',
        moduleUrl: 'http://x/pmd.mjs',
        createWorker: () => {
            const worker = new ScriptedWorker(script);
            workers.push(worker);
            return worker;
        },
        createAudioOutput: async () => {
            if (options.outputFails) throw new Error(options.outputFails);
            const output = new CountingOutput();
            outputs.push(output);
            return output;
        },
        clock: () => time.now,
    };
    return { env, workers, outputs, time, worker: () => workers[workers.length - 1] };
}

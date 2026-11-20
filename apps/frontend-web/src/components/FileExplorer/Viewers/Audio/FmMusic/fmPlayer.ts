/* The page's side of the FM player: one object a screen can drive and read.

     const player = new FmPlayer(environment);
     const info = await player.load(bytes, files);   // text, tones, files the song names
     await player.play();  player.pause();  player.seek(30);
     // every frame:
     player.positionSec();  player.frameState();     // the state of the block at that moment
     // for React: player.subscribe / player.getSnapshot (useSyncExternalStore)

   What it keeps, and why (fm-music-viewer-f2b-2026-11-14.md has the reasons):

   - One PlaybackAnchor (Common/playbackClock.ts). In an audio run the Worklet says
     where the sound is ('anchor', 'starved', 'paused'); in a silent run the page puts it
     itself, on performance.now(), when the first block of an epoch is there. Either way
     the screen asks `positionSec()` and does not know which.
   - An epoch that goes up on every load and every seek. Whatever carries an older epoch
     (a block, an anchor, a seek's progress) is dropped here, in the Worker, and in the Worklet.
   - A watchdog. The Worker works in small units and each says so; a Worker that is busy
     and silent for WATCHDOG_MS is hung inside the engine, and is ended (`terminate`). So
     is a Worker that reports the song 'stalled'. The player says why ('error') and makes
     a new Worker at the next `load`; nothing waits on the old one. */

import { songSecondsAt, START_LATENCY_SEC, type PlaybackAnchor } from '../../Common/playbackClock';
import type { AudioCapability } from './clock';
import type { FmAudioOutput } from './audioOutput';
import {
    DEFAULT_LOOPS,
    INIT_WATCHDOG_MS,
    WATCHDOG_MS,
    clampLoops,
    clampSeekSec,
    type FmCoreChoice,
    type FmEngineMeta,
    type FmErrorCode,
    type FmFile,
    type FmInput,
    type FmMask,
    type FmMeasure,
    type FmSongInfo,
    type WorkerEvent,
    type WorkerRequest,
    type WorkletEvent,
} from './engine-protocol';

export interface FmWorkerLike {
    postMessage(message: WorkerRequest, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((event: { data: WorkerEvent }) => void) | null;
    onerror: ((event: unknown) => void) | null;
}

export interface FmEnvironment {
    capability: AudioCapability;
    /** The engine's module: the URL its Worker imports. */
    moduleUrl: string;
    /**
     * Where the engine's files are, when that has to be found out first (the bundle's digests go into the URLs, so a new
     * bundle is not served from the old one's cache: fmRuntime.ts). Absent: `moduleUrl`, and the WASM beside it.
     */
    resolveEngine?(): Promise<{ moduleUrl: string; wasmUrl?: string }>;
    createWorker(): FmWorkerLike;
    createAudioOutput(sampleRate: number): Promise<FmAudioOutput>;
    /** A monotonic clock in seconds, for the silent run and the watchdog. */
    clock(): number;
}

export interface FmPlayerOptions {
    loops?: number;
    watchdogMs?: number;
    initWatchdogMs?: number;
    /** How often the watchdog and the silent run look, in ms. */
    tickMs?: number;
}

export type FmStatus = 'idle' | 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'error';

export interface FmError {
    code: FmErrorCode;
    message: string;
}

export interface FmSnapshot {
    status: FmStatus;
    /** 'audio': the sound is played. 'silent': the player runs without sound (plain HTTP, no Worklet, or the audio output failed). */
    mode: 'audio' | 'silent';
    /** Why it is silent, when it is: the capability the page lacks, or the audio output's failure. */
    silentReason: AudioCapability | 'failed' | null;
    /** What the browser said when the audio output could not be made (`silentReason` is 'failed'). */
    silentDetail: string | null;
    epoch: number;
    engine: FmEngineMeta | null;
    info: FmSongInfo | null;
    measure: FmMeasure | null;
    durationSec: number | null;
    loopStartSec: number | null;
    loops: number;
    /** A seek is under way (the engine is being moved to the place). */
    seeking: boolean;
    error: FmError | null;
}

export interface FmBlockState {
    epoch: number;
    startFrame: number;
    frames: number;
    state: Uint32Array;
}

export interface FmDiagnostics {
    discardedWorkers: number;
    droppedBlocks: number;
    blocksReceived: number;
    /** From the Worklet's last report (audio runs). */
    underruns: number;
    gaps: number;
    queuedFrames: number;
    played: number;
    peak: number;
}

/** What `load` throws when another `load` or a `dispose` came first. */
export class FmSupersededError extends Error {
    constructor() {
        super('superseded');
        this.name = 'FmSupersededError';
    }
}

/** What `load` throws when the engine refused the song or the Worker was discarded. */
export class FmLoadError extends Error {
    readonly code: FmErrorCode;

    constructor(code: FmErrorCode, message: string) {
        super(message);
        this.name = 'FmLoadError';
        this.code = code;
    }
}

interface Waiter {
    epoch: number;
    resolve(info: FmSongInfo): void;
    reject(error: Error): void;
}

const EMPTY_SNAPSHOT: Omit<FmSnapshot, 'mode' | 'silentReason' | 'loops'> = {
    silentDetail: null,
    status: 'idle', epoch: 0, engine: null, info: null, measure: null, durationSec: null, loopStartSec: null, seeking: false, error: null,
};

export class FmPlayer {
    readonly #env: FmEnvironment;
    readonly #watchdogMs: number;
    readonly #initWatchdogMs: number;
    readonly #tickMs: number;
    readonly #listeners = new Set<() => void>();
    #snapshot: FmSnapshot;

    #worker: FmWorkerLike | null = null;
    #engine: Promise<FmEngineMeta> | null = null;
    #engineMeta: FmEngineMeta | null = null;
    #output: FmAudioOutput | null = null;
    #outputMade: Promise<void> | null = null;
    #waiter: Waiter | null = null;
    #onReady: { resolve(meta: FmEngineMeta): void; reject(error: Error): void } | null = null;
    #epoch = 0;
    #anchor: PlaybackAnchor = { positionSec: 0, startedAtCtx: 0, rate: 0 };
    #blocks: FmBlockState[] = [];
    #endFrame: number | null = null;
    #timer: ReturnType<typeof setInterval> | null = null;
    #disposed = false;
    /** Rejects on dispose: what waits for the engine or the output stops waiting. */
    readonly #disposal: Promise<never>;
    #disposeNow: () => void = () => undefined;

    // the watchdog
    #busy = false;
    #busyLimit = WATCHDOG_MS;
    #lastMessage = 0;
    #lastTick = 0;
    #stats = { underruns: 0, gaps: 0, queuedFrames: 0, played: 0, peak: 0 };
    #discarded = 0;
    #dropped = 0;
    #received = 0;

    constructor(env: FmEnvironment, options: FmPlayerOptions = {}) {
        this.#env = env;
        this.#disposal = new Promise<never>((_, reject) => {
            this.#disposeNow = () => reject(new FmSupersededError());
        });
        this.#disposal.catch(() => undefined); // nobody may be waiting; that is not an error
        this.#watchdogMs = options.watchdogMs ?? WATCHDOG_MS;
        this.#initWatchdogMs = options.initWatchdogMs ?? INIT_WATCHDOG_MS;
        this.#tickMs = options.tickMs ?? 100;
        const audio = env.capability === 'ok';
        this.#snapshot = { ...EMPTY_SNAPSHOT, mode: audio ? 'audio' : 'silent', silentReason: audio ? null : env.capability, loops: clampLoops(options.loops ?? DEFAULT_LOOPS) };
    }

    // ── what a screen reads

    subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    };

    getSnapshot = (): FmSnapshot => this.#snapshot;

    /** The output's signal for the spectrum, in an audio run once the engine is up. */
    get analyser(): AnalyserNode | null {
        return this.#output?.analyser ?? null;
    }

    diagnostics(): FmDiagnostics {
        return { discardedWorkers: this.#discarded, droppedBlocks: this.#dropped, blocksReceived: this.#received, ...this.#stats };
    }

    #now(): number {
        return this.#snapshot.mode === 'audio' && this.#output ? this.#output.now() : this.#env.clock();
    }

    #rate(): number {
        return this.#engineMeta?.sampleRate ?? 1;
    }

    /** Where the song is now, in seconds: what the speakers play (an audio run) or what the silent clock says. */
    positionSec(): number {
        let sec = songSecondsAt(this.#anchor, this.#now());
        const rate = this.#rate();
        if (this.#snapshot.mode === 'silent') {
            // the state cannot be ahead of what has been made: the clock waits for the Worker
            const made = this.#madeUpToFrame();
            if (made !== null) sec = Math.min(sec, made / rate);
        }
        if (this.#endFrame !== null) sec = Math.min(sec, this.#endFrame / rate);
        return Math.max(0, sec);
    }

    #madeUpToFrame(): number | null {
        const last = this.#blocks[this.#blocks.length - 1];
        return last ? last.startFrame + last.frames : null;
    }

    /** The state of the block that the song is in now (the engine's words; decodePmdState). Null before the first block of this epoch. */
    frameState(): FmBlockState | null {
        const frame = this.positionSec() * this.#rate();
        let found: FmBlockState | null = null;
        for (const block of this.#blocks) {
            if (block.startFrame <= frame) found = block;
            else break;
        }
        return found;
    }

    // ── what a screen does

    async load(song: Uint8Array, files: FmFile[] = [], options: { rhythmRom?: Uint8Array | null; loops?: number; core?: FmCoreChoice; track?: number } = {}): Promise<FmSongInfo> {
        if (this.#disposed) throw new FmSupersededError();
        this.#waiter?.reject(new FmSupersededError());
        this.#waiter = null;
        const epoch = ++this.#epoch;
        this.#stopSound();
        this.#blocks = [];
        this.#endFrame = null;
        this.#anchor = { positionSec: 0, startedAtCtx: this.#now(), rate: 0 };
        const loops = clampLoops(options.loops ?? this.#snapshot.loops);
        this.#set({ status: 'loading', epoch, info: null, measure: null, durationSec: null, loopStartSec: null, seeking: false, error: null, loops });
        try {
            await Promise.race([this.#ensureEngine(), this.#disposal]);
        } catch (error) {
            // the Worker was ended while it started: that is the answer, and it has set the error
            if (error instanceof FmLoadError) throw error;
            if (error instanceof FmSupersededError || this.#disposed || epoch !== this.#epoch) throw new FmSupersededError();
            const failure: FmError = { code: 'worker', message: error instanceof Error ? error.message : String(error) };
            this.#set({ status: 'error', error: failure });
            throw new FmLoadError(failure.code, failure.message);
        }
        if (epoch !== this.#epoch || !this.#worker || this.#disposed) throw new FmSupersededError();
        const result = new Promise<FmSongInfo>((resolve, reject) => {
            this.#waiter = { epoch, resolve, reject };
        });
        // copies: the caller keeps its buffers, and what is transferred is gone from here
        const copy = song.slice();
        const copies = files.map((file) => ({ slot: file.slot, bytes: file.bytes.slice() }));
        this.#send({ type: 'load', epoch, song: copy, files: copies, rhythmRom: options.rhythmRom, core: options.core, track: options.track, loops }, [copy.buffer, ...copies.map((file) => file.bytes.buffer)]);
        return result;
    }

    async play(): Promise<void> {
        if (this.#disposed) return;
        const { status } = this.#snapshot;
        if (status === 'playing' || status === 'idle' || status === 'loading' || status === 'error') return;
        if (status === 'ended') this.seek(0);
        this.#set({ status: 'playing' });
        this.#startTimer();
        if (this.#snapshot.mode === 'audio' && this.#output) {
            // the first time, the context starts here: a gesture of the user is what lets it
            await this.#output.resume();
            // a pause, a load or a dispose came while it started: it is not played
            if (this.#snapshot.status === 'playing' && !this.#disposed) this.#output.send({ type: 'play' });
        } else {
            this.#armSilentAnchor();
        }
    }

    pause(): void {
        if (this.#snapshot.status !== 'playing') return;
        const position = this.positionSec();
        this.#anchor = { positionSec: position, startedAtCtx: this.#now(), rate: 0 };
        this.#output?.send({ type: 'pause' });
        this.#set({ status: 'paused' });
    }

    /** Moves the song to `sec`. The screen shows `sec` at once; the sound and the state follow when the engine is there. */
    seek(sec: number): void {
        const { status } = this.#snapshot;
        if (status === 'idle' || status === 'loading' || status === 'error' || !this.#worker) return;
        const rate = this.#rate();
        // finite and not before the start; what is not a number is nowhere to go
        const target = clampSeekSec(sec, this.#snapshot.durationSec);
        if (target === null) return;
        const epoch = ++this.#epoch;
        this.#blocks = [];
        this.#endFrame = null;
        this.#anchor = { positionSec: target, startedAtCtx: this.#now(), rate: 0 };
        // a song that ended leaves the Worklet playing (and silent): it waits again until play
        if (status === 'ended') this.#output?.send({ type: 'pause' });
        this.#output?.send({ type: 'flush', epoch });
        this.#send({ type: 'seek', epoch, sec: Math.round(target * rate) / rate });
        this.#set({ epoch, seeking: true, status: status === 'ended' ? 'paused' : status });
    }

    setLoops(loops: number): void {
        const n = clampLoops(loops);
        this.#set({ loops: n });
        this.#send({ type: 'loops', loops: n });
    }

    setMask(mask: FmMask): void {
        this.#send({ type: 'mask', mask });
    }

    /** A key or a voice for an engine that plays them (a `.syx`'s: the voice viewer). The Worker makes the sound of the next block with it. */
    input(input: FmInput): void {
        this.#send({ type: 'input', input });
    }

    dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#waiter?.reject(new FmSupersededError());
        this.#waiter = null;
        // whatever waits for the engine or the output (`load`) stops waiting here
        this.#disposeNow();
        this.#stopTimer();
        this.#killWorker();
        this.#output?.close();
        this.#output = null;
        this.#listeners.clear();
    }

    // ── the engine and the output

    #ensureEngine(): Promise<FmEngineMeta> {
        if (this.#engine) return this.#engine;
        const worker = this.#env.createWorker();
        this.#worker = worker;
        this.#busy = true;
        this.#busyLimit = this.#initWatchdogMs;
        this.#lastMessage = this.#env.clock();
        this.#lastTick = this.#lastMessage;
        this.#startTimer();
        worker.onmessage = (event) => this.#onWorker(worker, event.data);
        worker.onerror = (event) => {
            if (this.#worker === worker) this.#discardWorker('worker', (event as { message?: string } | null)?.message || 'the Worker threw');
        };
        const ready = new Promise<FmEngineMeta>((resolve, reject) => {
            this.#onReady = { resolve, reject };
        });
        const init = (urls: { moduleUrl: string; wasmUrl?: string }) => {
            // a Worker that was ended while the files were looked for is not told anything
            if (this.#worker === worker) worker.postMessage({ type: 'init', ...urls });
        };
        if (this.#env.resolveEngine) this.#env.resolveEngine().then(init, () => init({ moduleUrl: this.#env.moduleUrl }));
        else init({ moduleUrl: this.#env.moduleUrl });
        const promise = ready.then(async (meta) => {
            this.#engineMeta = meta;
            this.#set({ engine: meta });
            await this.#attachOutput(worker, meta);
            return meta;
        });
        this.#engine = promise;
        promise.catch(() => {
            if (this.#engine === promise) this.#engine = null;
        });
        return promise;
    }

    async #attachOutput(worker: FmWorkerLike, meta: FmEngineMeta): Promise<void> {
        if (this.#snapshot.mode === 'audio') {
            try {
                this.#outputMade ??= this.#env.createAudioOutput(meta.sampleRate).then((output) => {
                    // the player was disposed while the context was being made: nobody will close it but here
                    if (this.#disposed) {
                        output.close();
                        return;
                    }
                    this.#output = output;
                    output.onEvent = (event) => this.#onWorklet(event);
                });
                await this.#outputMade;
            } catch (error) {
                // a page that cannot make sound still shows the song (a silent run), and says why
                this.#outputMade = null;
                this.#output = null;
                this.#set({ mode: 'silent', silentReason: 'failed', silentDetail: error instanceof Error ? error.message : String(error) });
            }
        }
        if (this.#worker !== worker) throw new Error('the Worker was ended');
        if (this.#output) {
            const port = this.#output.openChannel();
            this.#output.send({ type: 'flush', epoch: this.#epoch });
            worker.postMessage({ type: 'attach', pcmPort: port }, [port]);
        } else {
            worker.postMessage({ type: 'attach', pcmPort: null });
        }
    }

    #send(request: WorkerRequest, transfer: Transferable[] = []): void {
        this.#worker?.postMessage(request, transfer);
    }

    /** Silences and forgets the sound; the Worklet drops what it has queued. */
    #stopSound(): void {
        this.#output?.send({ type: 'pause' });
        this.#output?.send({ type: 'flush', epoch: this.#epoch });
    }

    #killWorker(): void {
        const worker = this.#worker;
        this.#worker = null;
        this.#engine = null;
        this.#engineMeta = null;
        this.#busy = false;
        this.#onReady = null;
        if (worker) {
            worker.onmessage = null;
            worker.onerror = null;
            worker.terminate();
        }
    }

    /** Ends the Worker and says why. A new one is made by the next `load`. */
    #discardWorker(code: FmErrorCode, message: string): void {
        this.#discarded++;
        const onReady = this.#onReady;
        this.#killWorker();
        const failure = new FmLoadError(code, message);
        onReady?.reject(failure);
        this.#waiter?.reject(failure);
        this.#waiter = null;
        // the sound stops where it is; the epoch moves on so that nothing of the old stream is taken
        const epoch = ++this.#epoch;
        const position = this.positionSec();
        this.#output?.send({ type: 'pause' });
        this.#output?.send({ type: 'flush', epoch });
        this.#blocks = [];
        this.#endFrame = null;
        this.#anchor = { positionSec: position, startedAtCtx: this.#now(), rate: 0 };
        this.#stopTimer();
        this.#set({ status: 'error', epoch, error: { code, message }, seeking: false });
    }

    // ── from the Worker

    #onWorker(worker: FmWorkerLike, event: WorkerEvent): void {
        if (this.#worker !== worker) return; // a Worker that was ended
        this.#lastMessage = this.#env.clock();
        switch (event.type) {
            case 'ready':
                this.#busy = false;
                this.#busyLimit = this.#watchdogMs;
                this.#onReady?.resolve(event.engine);
                this.#onReady = null;
                return;
            case 'busy':
                this.#busy = true;
                return;
            case 'idle':
                this.#busy = false;
                return;
            case 'loaded':
                if (event.epoch !== this.#epoch || this.#waiter?.epoch !== event.epoch) return;
                this.#applyMeasure(event.measure, { status: 'ready', info: event.info });
                this.#waiter.resolve(event.info);
                this.#waiter = null;
                return;
            case 'load-failed':
                if (event.epoch !== this.#epoch) return;
                this.#set({ status: 'error', error: { code: event.code, message: event.message } });
                this.#waiter?.reject(new FmLoadError(event.code, event.message));
                this.#waiter = null;
                // a song the engine cut off ('stalled') is the case the Worker is not trusted after
                if (event.code === 'stalled') this.#discardWorker('stalled', event.message);
                return;
            case 'measured':
                this.#applyMeasure(event.measure, {});
                return;
            case 'progress':
                return;
            case 'seeked':
                if (event.epoch === this.#epoch) this.#set({ seeking: false });
                return;
            case 'block':
                this.#onBlock(event);
                return;
            case 'end':
                if (event.epoch !== this.#epoch) return;
                this.#endFrame = event.frame;
                return;
            case 'error':
                // -1: not about a song (the module could not start, or the session broke)
                if (event.epoch !== this.#epoch && event.epoch !== -1) return;
                this.#discardWorker(event.code, event.message);
                return;
        }
    }

    #applyMeasure(measure: FmMeasure, extra: Partial<FmSnapshot>): void {
        const rate = this.#rate();
        this.#set({
            ...extra,
            measure,
            durationSec: measure.result === 'budget' ? null : measure.frames / rate,
            loopStartSec: measure.loopFrame === null ? null : measure.loopFrame / rate,
        });
    }

    #onBlock(event: Extract<WorkerEvent, { type: 'block' }>): void {
        if (event.epoch !== this.#epoch) {
            this.#dropped++;
            return;
        }
        this.#received++;
        this.#blocks.push({ epoch: event.epoch, startFrame: event.startFrame, frames: event.frames, state: event.state });
        // what is behind the song by more than a second is not asked for again
        const keepFrom = this.positionSec() * this.#rate() - this.#rate();
        while (this.#blocks.length > 2 && this.#blocks[1].startFrame <= keepFrom) this.#blocks.shift();
        if (this.#snapshot.mode === 'silent' && this.#snapshot.status === 'playing' && this.#anchor.rate === 0) this.#armSilentAnchor();
    }

    // ── from the Worklet (an audio run)

    #onWorklet(event: WorkletEvent): void {
        if (event.type === 'stat') {
            this.#stats = { underruns: event.underruns, gaps: event.gaps, queuedFrames: event.queuedFrames, played: event.played, peak: event.peak };
            return;
        }
        if (event.epoch !== this.#epoch) return;
        const rate = this.#rate();
        switch (event.type) {
            case 'anchor':
                if (this.#snapshot.status === 'playing') this.#anchor = { positionSec: event.songFrame / rate, startedAtCtx: event.ctxTime, rate: 1 };
                return;
            case 'starved':
                if (this.#snapshot.status === 'playing') this.#anchor = { positionSec: event.songFrame / rate, startedAtCtx: event.ctxTime, rate: 0 };
                return;
            case 'paused':
                // null: the Worklet has nothing of this epoch yet (a pause right after a seek). Where the song is, is what the page
                // holds (the seek's target), not frame 0.
                if (this.#snapshot.status === 'paused' && event.songFrame !== null) this.#anchor = { positionSec: event.songFrame / rate, startedAtCtx: event.ctxTime, rate: 0 };
                return;
            case 'ended':
                this.#anchor = { positionSec: event.songFrame / rate, startedAtCtx: event.ctxTime, rate: 0 };
                this.#endFrame = event.songFrame;
                this.#set({ status: 'ended' });
                return;
        }
    }

    // ── the silent run

    /** The silent clock starts running when the first block of the epoch is there to be shown. */
    #armSilentAnchor(): void {
        const first = this.#blocks[0];
        if (!first) return;
        const start = this.#anchor.positionSec;
        // a block is there for the position the song is held at
        this.#anchor = { positionSec: start, startedAtCtx: this.#env.clock() + START_LATENCY_SEC, rate: 1 };
    }

    #startTimer(): void {
        if (this.#timer !== null) return;
        this.#timer = setInterval(() => this.#tick(), this.#tickMs);
    }

    #stopTimer(): void {
        if (this.#timer !== null) clearInterval(this.#timer);
        this.#timer = null;
    }

    #tick(): void {
        const now = this.#env.clock();
        const stalledByUs = now - this.#lastTick > (this.#tickMs * 5) / 1000 + this.#watchdogMs / 2000;
        this.#lastTick = now;
        // the watchdog: a busy Worker that has said nothing for too long is hung inside the engine.
        // (If this thread itself did not run for a while, the silence is ours: look again next time.)
        if (this.#worker && this.#busy) {
            if (stalledByUs) this.#lastMessage = now;
            else if (now - this.#lastMessage > this.#busyLimit / 1000) {
                this.#discardWorker('stalled', `the Worker did not answer for ${this.#busyLimit} ms`);
                return;
            }
        }
        if (this.#snapshot.mode === 'silent' && this.#snapshot.status === 'playing') this.#tickSilent(now);
    }

    #tickSilent(now: number): void {
        const rate = this.#rate();
        const made = this.#madeUpToFrame();
        const raw = songSecondsAt(this.#anchor, now);
        // the Worker is behind the clock: it waits for the Worker, as the Worklet does when it runs dry
        if (made !== null && this.#endFrame === null && raw > made / rate) this.#anchor = { positionSec: made / rate, startedAtCtx: now, rate: 1 };
        const position = this.positionSec();
        this.#send({ type: 'credit', epoch: this.#epoch, frame: Math.round(position * rate) });
        if (this.#endFrame !== null && position >= this.#endFrame / rate) {
            this.#anchor = { positionSec: this.#endFrame / rate, startedAtCtx: now, rate: 0 };
            this.#set({ status: 'ended' });
        }
    }

    #set(change: Partial<FmSnapshot>): void {
        if (this.#disposed) return;
        this.#snapshot = { ...this.#snapshot, ...change };
        for (const listener of [...this.#listeners]) listener();
    }
}

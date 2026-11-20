/* The Worker's logic, apart from the Worker (fm-music-viewer-2026-11-14.md 3.2; the
   decisions are fm-music-viewer-f2b-2026-11-14.md).

   A session owns one engine core and answers the page's requests. It works in small
   units (`step`): one call into the engine, then back to the caller, so the Worker
   yields to its message queue between units and a seek that arrives in the middle of
   another seek is seen at the next unit. Every unit is as small as the engine's limits
   ask (a block of 4096 frames; 2 s of skip; a measure of a few thousand ticks), which is
   also what makes the page's watchdog meaningful: a unit that does not come back in
   seconds is a Worker that hung.

   What it produces, under flow control: blocks of PCM (to the Worklet, if there is
   one) and the state at the end of each (to the page), as long as the sound that
   was made and not yet played is less than AHEAD_SEC. The player says how far the
   sound has played ('consumed' from the Worklet, or 'credit' from the page when it
   runs silent).

   Every block has the epoch of the load or the seek that it follows. Nothing in the
   session is shared with an older epoch: a seek or a load throws the old stream away. */

import { FmEngineError, type FmEngineCore } from './engineCore';
import {
    AHEAD_SEC,
    BLOCK_FRAMES,
    MEASURE_MAX_TICKS,
    SKIP_STEP_SEC,
    clampLoops,
    clampSeekSec,
    type ConsumedMessage,
    type FmCoreChoice,
    type FmErrorCode,
    type FmFile,
    type FmMeasure,
    type PcmMessage,
    type WorkerEvent,
    type WorkerRequest,
} from './engine-protocol';

export interface PcmSink {
    post(message: PcmMessage, transfer?: Transferable[]): void;
}

export interface SessionIo {
    post(event: WorkerEvent, transfer?: Transferable[]): void;
}

export interface SessionTuning {
    blockFrames: number;
    aheadFrames: number;
    skipStepFrames: number;
    measureMaxTicks: number;
}

type Job =
    | { kind: 'load'; epoch: number }
    | { kind: 'seek'; epoch: number; target: number };

interface Song {
    bytes: Uint8Array;
    files: FmFile[];
    rhythmRom: Uint8Array | null | undefined;
    core: FmCoreChoice | undefined;
    /** The track the person chose (absent: the first); a load again for a seek loads the same. */
    track: number | undefined;
}

export class EngineSession {
    readonly #core: FmEngineCore;
    readonly #io: SessionIo;
    readonly #tuning: SessionTuning;
    #pcm: PcmSink | null = null;

    #epoch = 0;
    #song: Song | null = null;
    #loops = 1;
    /** The engine has the song and can make blocks. */
    #loaded = false;
    /** The engine refused something it cannot go on after (until the next load). */
    #failed = false;
    #ended = false;
    #job: Job | null = null;
    #remeasure = false;
    /** Frames the engine has made or skipped since the song was loaded. */
    #frame = 0;
    /** The song frame the next block starts at: what has been handed out. */
    #produced = 0;
    /** The song frame the sound has played up to, as far as the session has been told. */
    #consumed = 0;
    #durationFrames: number | null = null;
    #busy = false;

    constructor(core: FmEngineCore, io: SessionIo, tuning?: Partial<SessionTuning>) {
        this.#core = core;
        this.#io = io;
        const rate = core.sampleRate;
        this.#tuning = {
            blockFrames: Math.min(BLOCK_FRAMES, core.renderMaxFrames),
            aheadFrames: Math.round((core.aheadSec ?? AHEAD_SEC) * rate),
            skipStepFrames: Math.min(Math.round(SKIP_STEP_SEC * rate), core.skipMaxFrames),
            measureMaxTicks: MEASURE_MAX_TICKS,
            ...tuning,
        };
    }

    /** Where the PCM goes (a Worklet's end of a channel), or null for a silent run. */
    setPcm(sink: PcmSink | null): void {
        this.#pcm = sink;
    }

    handle(request: Exclude<WorkerRequest, { type: 'init' | 'attach' }>): void {
        switch (request.type) {
            case 'load':
                this.#epoch = request.epoch;
                this.#song = { bytes: request.song, files: request.files, rhythmRom: request.rhythmRom, core: request.core, track: request.track };
                this.#loops = clampLoops(request.loops);
                this.#loaded = false;
                this.#failed = false;
                this.#ended = false;
                this.#frame = 0;
                this.#produced = 0;
                this.#consumed = 0;
                this.#durationFrames = null;
                this.#remeasure = false;
                this.#job = { kind: 'load', epoch: request.epoch };
                break;
            case 'seek': {
                // A seek is for a song that is there. (The page seeks after 'loaded'.)
                if (!this.#song || !this.#loaded || this.#failed) return;
                const rate = this.#core.sampleRate;
                // A place that is not a number is nowhere to go; one that is not finite or too far is brought in (the engine would
                // skip for ever, and the page's watchdog sees progress all the while).
                const sec = clampSeekSec(request.sec, null);
                if (sec === null) return;
                let target = Math.round(sec * rate);
                // Not past the end: a song that has ended makes no blocks to land in.
                if (this.#durationFrames !== null) target = Math.min(target, Math.max(0, this.#durationFrames - this.#tuning.blockFrames));
                this.#epoch = request.epoch;
                this.#ended = false;
                this.#job = { kind: 'seek', epoch: request.epoch, target };
                break;
            }
            case 'credit':
                this.#consumedUpTo(request.epoch, request.frame);
                break;
            case 'mask':
                this.#core.setMask(request.mask);
                break;
            case 'input':
                // a key for a song that is there; a core without keys ignores it. A call the core refuses is a bug of the page's: the session fails as for any call
                if (!this.#loaded || this.#failed) break;
                try {
                    this.#core.input?.(request.input);
                } catch (error) {
                    this.#fail(null, error);
                }
                break;
            case 'loops':
                this.#loops = clampLoops(request.loops);
                if (this.#loaded) this.#remeasure = true;
                break;
            case 'unload':
                this.#core.unload();
                this.#song = null;
                this.#loaded = false;
                this.#job = null;
                this.#ended = false;
                break;
        }
    }

    /** What the Worklet tells over the channel: it has played up to this frame. */
    handleConsumed(message: ConsumedMessage): void {
        this.#consumedUpTo(message.epoch, message.frame);
    }

    #consumedUpTo(epoch: number, frame: number): void {
        if (epoch === this.#epoch && frame > this.#consumed) this.#consumed = frame;
    }

    /** Whether there is work to do right now (a unit would be run). */
    get hasWork(): boolean {
        return this.#job !== null || (this.#remeasure && this.#loaded) || this.#canProduce();
    }

    #canProduce(): boolean {
        return this.#loaded && !this.#failed && !this.#ended && this.#job === null && this.#produced - this.#consumed < this.#tuning.aheadFrames;
    }

    /** Runs one unit of work. Returns false when there is none (the Worker may wait for a message). */
    step(): boolean {
        if (!this.hasWork) {
            if (this.#busy) {
                this.#busy = false;
                this.#io.post({ type: 'idle' });
            }
            return false;
        }
        if (!this.#busy) {
            this.#busy = true;
            this.#io.post({ type: 'busy' });
        }
        const job = this.#job;
        try {
            if (job?.kind === 'load') this.#runLoad(job);
            else if (job?.kind === 'seek') this.#runSeek(job);
            else if (this.#remeasure) this.#runRemeasure();
            else this.#produceBlock();
        } catch (error) {
            this.#fail(job, error);
        }
        return true;
    }

    #measure(): FmMeasure {
        const measure = this.#core.measure(this.#loops, this.#tuning.measureMaxTicks);
        this.#durationFrames = measure.result === 'budget' ? null : measure.frames;
        return measure;
    }

    #runLoad(job: Extract<Job, { kind: 'load' }>): void {
        const song = this.#song;
        if (!song) {
            this.#job = null;
            return;
        }
        const info = this.#core.load(song.bytes, song.files, song.rhythmRom, song.core, song.track);
        // The rhythm ROM and the cores stay in the engine for the songs after this one; only the first load says them.
        song.rhythmRom = undefined;
        song.core = undefined;
        this.#loaded = true;
        this.#frame = 0;
        const measure = this.#measure();
        this.#job = null;
        this.#io.post({ type: 'loaded', epoch: job.epoch, info, measure });
    }

    #runSeek(job: Extract<Job, { kind: 'seek' }>): void {
        const song = this.#song;
        if (!song) {
            this.#job = null;
            return;
        }
        // The driver writes into the song's own memory: going back is loading again.
        if (this.#frame > job.target) {
            this.#core.load(song.bytes, song.files, undefined, undefined, song.track);
            this.#frame = 0;
        }
        const step = Math.min(this.#tuning.skipStepFrames, job.target - this.#frame);
        if (step > 0) {
            this.#core.skip(step);
            this.#frame += step;
        }
        if (this.#frame >= job.target) {
            this.#produced = this.#frame;
            this.#consumed = this.#frame;
            this.#job = null;
            this.#io.post({ type: 'seeked', epoch: job.epoch, frame: this.#frame });
        } else {
            this.#io.post({ type: 'progress', epoch: job.epoch, frame: this.#frame });
        }
    }

    #runRemeasure(): void {
        this.#remeasure = false;
        this.#io.post({ type: 'measured', measure: this.#measure() });
    }

    #produceBlock(): void {
        const frames = this.#tuning.blockFrames;
        const startFrame = this.#produced;
        const epoch = this.#epoch;
        const pcm = this.#core.render(frames);
        if (this.#pcm) {
            // a copy: the engine's memory is reused by the next call, and a transferred buffer is gone from here
            const copy = pcm.slice().buffer;
            this.#pcm.post({ type: 'pcm', epoch, startFrame, frames, pcm: copy }, [copy]);
        }
        const state = this.#core.state();
        // read before the state is sent: a transferred buffer is empty on this side
        const reachedLoops = this.#core.loopCount(state) >= this.#loops;
        this.#produced += frames;
        this.#frame += frames;
        this.#io.post({ type: 'block', epoch, startFrame, frames, state }, [state.buffer]);
        if (reachedLoops) {
            this.#ended = true;
            this.#pcm?.post({ type: 'end', epoch, startFrame: this.#produced });
            this.#io.post({ type: 'end', epoch, frame: this.#produced });
        }
    }

    #fail(job: Job | null, error: unknown): void {
        const code: FmErrorCode = error instanceof FmEngineError ? error.code : 'internal';
        const message = error instanceof Error ? error.message : String(error);
        this.#failed = true;
        this.#job = null;
        if (job?.kind === 'load') this.#io.post({ type: 'load-failed', epoch: job.epoch, code, message });
        else this.#io.post({ type: 'error', epoch: this.#epoch, code, message });
    }
}

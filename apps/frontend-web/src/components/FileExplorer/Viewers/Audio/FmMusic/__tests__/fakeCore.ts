/* An engine core for the tests of EngineSession: no WASM, and every sample says which song frame it is. */

import { FmEngineError, type FmEngineCore } from '../engineCore';
import type { FmCoreChoice, FmCoreInfo, FmFile, FmMask, FmMeasure, FmSongInfo } from '../engine-protocol';

export const FAKE_RATE = 10000;
/** The fake song comes round to its loop point every this many frames. */
export const FAKE_LOOP_FRAMES = 40000;

export class FakeCore implements FmEngineCore {
    readonly sampleRate = FAKE_RATE;
    readonly renderMaxFrames = 16384;
    readonly skipMaxFrames = FAKE_RATE * 5;
    frame = 0;
    loadedCount = 0;
    calls: string[] = [];
    /** The tick bound of each `measure` call. */
    measureTicks: number[] = [];
    largestRender = 0;
    largestSkip = 0;
    mask: FmMask = { opna: 0, ppz8: 0 };
    /** Frame at which render says the song stalled; Infinity: never. */
    stallAt = Infinity;
    failLoad: FmEngineError | null = null;
    measureResult: FmMeasure['result'] = 'loops';
    /** The cores a load set (the engine keeps them for the loads after). */
    core: FmCoreInfo = { chip: 'ymfm', ssg: 'libopna' };
    #loaded = false;
    #pcm = new Int16Array(this.renderMaxFrames * 2);

    load(_song: Uint8Array, _files: FmFile[], rhythmRom: Uint8Array | null | undefined, core?: FmCoreChoice, track?: number): FmSongInfo {
        this.calls.push(`load${rhythmRom === undefined ? '' : ':rom'}${core ? `:core=${core.chip ?? ''}/${core.ssg ?? ''}` : ''}${track === undefined ? '' : `:track=${track}`}`);
        if (core) this.core = { chip: core.chip ?? this.core.chip, ssg: core.ssg ?? (core.chip === 'libopna' ? 'libopna' : this.core.ssg) };
        if (this.failLoad) throw this.failLoad;
        this.frame = 0;
        this.loadedCount++;
        this.#loaded = true;
        return { text: [new Uint8Array([84])], tones: [], companions: [], core: { ...this.core } };
    }

    render(frames: number): Int16Array {
        if (!this.#loaded) throw new FmEngineError('state', 'no song');
        if (frames > this.renderMaxFrames) throw new FmEngineError('arg', `render ${frames}`);
        if (this.frame >= this.stallAt) throw new FmEngineError('stalled', 'cut');
        this.largestRender = Math.max(this.largestRender, frames);
        for (let i = 0; i < frames; i++) {
            this.#pcm[i * 2] = (this.frame + i) % 30000;
            this.#pcm[i * 2 + 1] = -((this.frame + i) % 30000);
        }
        this.calls.push(`render:${frames}`);
        this.frame += frames;
        return this.#pcm.subarray(0, frames * 2);
    }

    skip(frames: number): void {
        if (!this.#loaded) throw new FmEngineError('state', 'no song');
        if (frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip ${frames}`);
        this.largestSkip = Math.max(this.largestSkip, frames);
        this.calls.push(`skip:${frames}`);
        this.frame += frames;
    }

    state(): Uint32Array {
        const words = new Uint32Array(8);
        words[0] = this.frame;
        words[2] = Math.floor(this.frame / FAKE_LOOP_FRAMES);
        return words;
    }

    loopCount(state: Uint32Array): number {
        return state[2];
    }

    measure(loops: number, maxTicks: number): FmMeasure {
        this.calls.push(`measure:${loops}`);
        this.measureTicks.push(maxTicks);
        if (this.measureResult === 'budget') return { result: 'budget', frames: 0, loopFrame: null };
        return { result: this.measureResult, frames: loops * FAKE_LOOP_FRAMES, loopFrame: FAKE_LOOP_FRAMES };
    }

    setMask(mask: FmMask): void {
        this.mask = mask;
    }

    unload(): void {
        this.#loaded = false;
    }
}

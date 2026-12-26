// What this file calls on the Emscripten module built into /world.js.
interface WorldModule {
    HEAPF64: Float64Array;
    ccall(name: string, returnType: 'number' | null, argTypes: 'number'[], args: number[]): number;
    _WorldAllocSpace(size: number): number;
    _WorldFreeSpace(ptr: number): void;
}

type WorldModuleFactory = () => Promise<WorldModule>;

/**
 * `/world.js` is loaded once per page: one promise that every synth awaits,
 * resolving to the module factory the script defines. It used to be a script
 * tag plus a 50 ms poll for the global: a script that failed to load left the
 * tag in place, so every later preview polled forever behind a spinner, and
 * the poll outlived the preview that started it (PA-266). A failed load now
 * rejects every waiter and is forgotten, so the next preview tries again.
 */
let worldScript: Promise<WorldModuleFactory> | null = null;

const worldFactory = (): WorldModuleFactory | null => {
    const factory = (window as unknown as { createWorldModule?: unknown }).createWorldModule;
    return typeof factory === 'function' ? factory as WorldModuleFactory : null;
};

function loadWorldScript(): Promise<WorldModuleFactory> {
    if (!worldScript) {
        worldScript = new Promise<WorldModuleFactory>((resolve, reject) => {
            const ready = worldFactory();
            if (ready) { resolve(ready); return; }
            // A tag left by an earlier, failed attempt would never fire again.
            document.getElementById('world-wasm-script')?.remove();
            const script = document.createElement('script');
            script.id = 'world-wasm-script';
            script.src = '/world.js';
            script.onload = () => {
                const factory = worldFactory();
                if (factory) resolve(factory);
                else reject(new Error('/world.js did not define createWorldModule'));
            };
            script.onerror = () => reject(new Error('Failed to load /world.js'));
            document.body.appendChild(script);
        }).catch((error: unknown) => {
            worldScript = null;
            document.getElementById('world-wasm-script')?.remove();
            throw error;
        });
    }
    return worldScript;
}

export class WorldSynth {
    private module: WorldModule | null = null;
    private audioCtx: AudioContext;

    constructor(audioCtx: AudioContext) {
        this.audioCtx = audioCtx;
    }

    /** Rejects when the WORLD module cannot be loaded; the caller shows it. */
    async init() {
        if (this.module) return;
        const createModule = await loadWorldScript();
        this.module = await createModule();
    }

    private xF64Cache: Map<AudioBuffer, Float64Array> = new Map();
    private bufferPool: Map<string, { ptr: number, size: number }> = new Map();

    private getBuffer(key: string, sizeInBytes: number): number {
        const existing = this.bufferPool.get(key);
        if (existing && existing.size >= sizeInBytes) {
            return existing.ptr;
        }
        if (existing) {
            this.module!._WorldFreeSpace(existing.ptr);
        }
        const ptr = this.module!._WorldAllocSpace(sizeInBytes);
        this.bufferPool.set(key, { ptr, size: sizeInBytes });
        return ptr;
    }

    async decodeAudioData(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
        return this.audioCtx.decodeAudioData(arrayBuffer);
    }

    analyzePitch(audioBuffer: AudioBuffer, framePeriod: number = 5.0, f0Floor: number = 71.0, f0Ceil: number = 800.0) {
        if (!this.module || !this.module.HEAPF64) throw new Error("WorldSynth not initialized!");

        const x = audioBuffer.getChannelData(0);

        let xF64 = this.xF64Cache.get(audioBuffer);
        if (!xF64) {
            xF64 = new Float64Array(x);
            this.xF64Cache.set(audioBuffer, xF64);
        }

        return this.analyzePitchData(xF64, audioBuffer.sampleRate, framePeriod, f0Floor, f0Ceil);
    }

    /** Same as analyzePitch but takes a raw (already trimmed) sample array. */
    analyzePitchData(xF64: Float64Array, fs: number, framePeriod: number = 5.0, f0Floor: number = 71.0, f0Ceil: number = 800.0) {
        if (!this.module || !this.module.HEAPF64) throw new Error("WorldSynth not initialized!");

        const xLength = xF64.length;

        const f0Length = this.module.ccall(
            'WorldGetSamplesForHarvest',
            'number',
            ['number', 'number', 'number'],
            [fs, xLength, framePeriod]
        );

        const bytesPerDouble = 8;
        const xPtr = this.getBuffer('x', xLength * bytesPerDouble);
        const temporalPositionsPtr = this.getBuffer('temporalPositions', f0Length * bytesPerDouble);
        const f0Ptr = this.getBuffer('f0', f0Length * bytesPerDouble);

        this.module.HEAPF64.set(xF64, xPtr / bytesPerDouble);

        this.module.ccall(
            'WorldHarvest',
            null,
            ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
            [xPtr, xLength, fs, framePeriod, f0Floor, f0Ceil, temporalPositionsPtr, f0Ptr]
        );

        const temporalPositions = new Float64Array(this.module.HEAPF64.buffer, temporalPositionsPtr, f0Length).slice();
        const f0 = new Float64Array(this.module.HEAPF64.buffer, f0Ptr, f0Length).slice();

        return { f0, temporalPositions, f0Length, fs, framePeriod, xLength, xF64 };
    }

    analyzeSpectrogram(xF64: Float64Array, fs: number, temporalPositions: Float64Array, f0: Float64Array, q1: number = -0.15) {
        if (!this.module || !this.module.HEAPF64) throw new Error("WorldSynth not ready");

        const xLength = xF64.length;
        const f0Length = f0.length;

        const fftSize = this.module.ccall('WorldGetFFTSizeForCheapTrick', 'number', ['number'], [fs]);
        const specSize = Math.floor(fftSize / 2) + 1;

        const bytesPerDouble = 8;
        const xPtr = this.getBuffer('x', xLength * bytesPerDouble);
        const temporalPositionsPtr = this.getBuffer('temporalPositions', f0Length * bytesPerDouble);
        const f0Ptr = this.getBuffer('f0', f0Length * bytesPerDouble);
        const spectrogramPtr = this.getBuffer('spectrogram', f0Length * specSize * bytesPerDouble);

        this.module.HEAPF64.set(xF64, xPtr / bytesPerDouble);
        this.module.HEAPF64.set(temporalPositions, temporalPositionsPtr / bytesPerDouble);
        this.module.HEAPF64.set(f0, f0Ptr / bytesPerDouble);

        this.module.ccall(
            'WorldCheapTrick',
            null,
            ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
            [xPtr, xLength, fs, temporalPositionsPtr, f0Ptr, f0Length, q1, spectrogramPtr]
        );

        const spectrogram = new Float64Array(this.module.HEAPF64.buffer, spectrogramPtr, f0Length * specSize).slice();

        return { spectrogram, fftSize, specSize };
    }

    // threshold 0.85 (WORLD default) makes D4C flag synthetic voices like
    // Adachi Rei's い-row samples as all-noise (hoarse output); 0.2 is safe.
    analyzeAperiodicity(xF64: Float64Array, fs: number, temporalPositions: Float64Array, f0: Float64Array, threshold: number = 0.2) {
        if (!this.module || !this.module.HEAPF64) throw new Error("WorldSynth not ready");

        const xLength = xF64.length;
        const f0Length = f0.length;

        const fftSize = this.module.ccall('WorldGetFFTSizeForCheapTrick', 'number', ['number'], [fs]);
        const specSize = Math.floor(fftSize / 2) + 1;

        const bytesPerDouble = 8;
        const xPtr = this.getBuffer('x', xLength * bytesPerDouble);
        const temporalPositionsPtr = this.getBuffer('temporalPositions', f0Length * bytesPerDouble);
        const f0Ptr = this.getBuffer('f0', f0Length * bytesPerDouble);
        const aperiodicityPtr = this.getBuffer('aperiodicity', f0Length * specSize * bytesPerDouble);

        this.module.HEAPF64.set(xF64, xPtr / bytesPerDouble);
        this.module.HEAPF64.set(temporalPositions, temporalPositionsPtr / bytesPerDouble);
        this.module.HEAPF64.set(f0, f0Ptr / bytesPerDouble);

        this.module.ccall(
            'WorldD4C',
            null,
            ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
            [xPtr, xLength, fs, temporalPositionsPtr, f0Ptr, f0Length, threshold, aperiodicityPtr]
        );

        const aperiodicity = new Float64Array(this.module.HEAPF64.buffer, aperiodicityPtr, f0Length * specSize).slice();

        return { aperiodicity };
    }

    synthesize(f0: Float64Array, spectrogram: Float64Array, aperiodicity: Float64Array, fftSize: number, framePeriod: number, fs: number) {
        if (!this.module || !this.module.HEAPF64) throw new Error("WorldSynth not ready");

        const f0Length = f0.length;
        const specSize = Math.floor(fftSize / 2) + 1;
        const yLength = Math.floor((f0Length - 1) * framePeriod / 1000.0 * fs) + 1;

        const bytesPerDouble = 8;
        const f0Ptr = this.getBuffer('synth_f0', f0Length * bytesPerDouble);
        const spectrogramPtr = this.getBuffer('synth_spec', f0Length * specSize * bytesPerDouble);
        const aperiodicityPtr = this.getBuffer('synth_aper', f0Length * specSize * bytesPerDouble);
        const yPtr = this.getBuffer('synth_y', yLength * bytesPerDouble);

        this.module.HEAPF64.set(f0, f0Ptr / bytesPerDouble);
        this.module.HEAPF64.set(spectrogram, spectrogramPtr / bytesPerDouble);
        this.module.HEAPF64.set(aperiodicity, aperiodicityPtr / bytesPerDouble);

        this.module.ccall(
            'WorldSynthesis',
            null,
            ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
            [f0Ptr, f0Length, spectrogramPtr, aperiodicityPtr, fftSize, framePeriod, fs, yLength, yPtr]
        );

        const yF64 = new Float64Array(this.module.HEAPF64.buffer, yPtr, yLength);
        const y = new Float32Array(yF64);

        const audioBuffer = this.audioCtx.createBuffer(1, yLength, fs);
        audioBuffer.getChannelData(0).set(y);
        return audioBuffer;
    }
}

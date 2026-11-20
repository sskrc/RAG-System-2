/* The core of the Furnace engine: the Emscripten module of apps/fm-audio/furnace (Furnace's engine behind the `fmfur_*` API of wrapper.cpp) in the shape
   the Worker's session uses. It speaks FmEngineCore as PmdCore does for the PMD and FMP engines (fm-music-viewer-f10-2026-11-20.md).

   The rules this file keeps are PmdCore's: every pointer given to the module is one `fmfur_alloc` gave out; a buffer is freed on every
   path; no call is bigger than the sizes the module states (`fmfur_layout`). */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { FUR_HEADER, FUR_LAYOUT_KEYS, type FurLayout } from './furState';

/** What the module has as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface FurModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fmfur_alloc(length: number): number;
    _fmfur_free(pointer: number): number;
    _fmfur_sample_rate(): number;
    _fmfur_layout(index: number): number;
    _fmfur_unload(): void;
    _fmfur_load(pointer: number, length: number, track: number): number;
    _fmfur_set_mask(lo: number, hi: number): void;
    _fmfur_render(out: number, frames: number): number;
    _fmfur_skip(frames: number): number;
    _fmfur_state(out: number, capWords: number): number;
    _fmfur_measure(loops: number, maxTicks: number, out4: number): number;
    _fmfur_text(line: number, out: number, cap: number): number;
    _fmfur_track_count(): number;
    _fmfur_track(): number;
}

/** Return codes of wrapper.cpp (the numbers of the PMD and FMP engines'). */
const CODE_OF: Record<number, FmErrorCode> = {
    [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg', [-6]: 'unsupported', [-7]: 'stalled',
};

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

const TEXT_BYTES_MAX = 512;
/** The text lines the song's own text takes (wrapper.cpp TEXT_LINES): 0 song, 1 author, 2 game, 3 system, 4 copyright, 5 dumper, 6 comment, 7 the format. The names of the voices follow. */
const TEXT_LINES_OWN = 16;

export class FurCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: FurLayout;
    readonly #m: FurModule;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;

    constructor(module: FurModule) {
        this.#m = module;
        this.sampleRate = module._fmfur_sample_rate();
        const layout: Record<string, number> = {};
        FUR_LAYOUT_KEYS.forEach((key, i) => {
            layout[key] = module._fmfur_layout(i);
        });
        this.layout = layout as FurLayout;
        this.renderMaxFrames = this.layout.renderMax;
        this.skipMaxFrames = this.layout.skipMax;
        const alloc = (bytes: number): number => {
            const pointer = module._fmfur_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fmfur_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(this.layout.stateWords * 4);
        this.#textPtr = alloc(TEXT_BYTES_MAX);
        this.#pcmPtr = alloc(this.layout.renderMax * 4);
    }

    /** Loads a song and starts a track. A Furnace song names no other file, and takes no rhythm ROM and no core choice. */
    load(song: Uint8Array, _files: FmFile[], _rhythmRom: Uint8Array | null | undefined, _core?: unknown, track?: number): FmSongInfo {
        const m = this.#m;
        // an empty file still has a buffer to point at
        const pointer = m._fmfur_alloc(Math.max(1, song.length));
        if (!pointer) throw new FmEngineError('nomem', `fmfur_alloc refused ${song.length} bytes`);
        let result: number;
        try {
            m.HEAPU8.set(song, pointer);
            result = m._fmfur_load(pointer, song.length, track === undefined ? -1 : track);
        } finally {
            m._fmfur_free(pointer);
        }
        if (result < 0) fail('fmfur_load', result);
        return { text: this.#textLines(), tones: [], companions: [], tracks: { count: m._fmfur_track_count(), current: m._fmfur_track() } };
    }

    /** The song's text lines, undecoded (wrapper.cpp fmfur_text): the song's own, then the names of the voices from line 16 on. */
    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        const last = TEXT_LINES_OWN + this.layout.voiceMax;
        for (let line = 0; line < last; line++) {
            const n = this.#m._fmfur_text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fmfur_render(this.#pcmPtr, frames);
        if (result < 0) fail('fmfur_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#m._fmfur_skip(frames);
        if (result < 0) fail('fmfur_skip', result);
    }

    state(): Uint32Array {
        const result = this.#m._fmfur_state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail('fmfur_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + this.layout.stateWords);
    }

    loopCount(state: Uint32Array): number {
        return state[FUR_HEADER.loopCount];
    }

    /** The length of the track for `loops` loops, worked out from the file's numbers (there is no scan: `maxTicks` is only checked). */
    measure(loops: number, maxTicks: number): FmMeasure {
        const m = this.#m;
        const out = m._fmfur_alloc(16);
        if (!out) throw new FmEngineError('nomem', 'fmfur_alloc refused 16 bytes');
        try {
            const result = m._fmfur_measure(loops, maxTicks, out);
            if (result < 0) fail('fmfur_measure', result);
            const words = m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
            return {
                result: words[0] === 0 ? 'loops' : words[0] === 1 ? 'ended' : 'budget',
                frames: words[2],
                loopFrame: words[3] === 0xffffffff ? null : words[3],
            };
        } finally {
            m._fmfur_free(out);
        }
    }

    /** A bit of `mask.opna` for each of the first 32 channels (bit 0 the first) silences it, and a bit of `mask.ppz8` each of the next 32. */
    setMask(mask: FmMask): void {
        this.#m._fmfur_set_mask(mask.opna >>> 0, mask.ppz8 >>> 0);
    }

    unload(): void {
        this.#m._fmfur_unload();
    }
}

/* The core of the register-log engine (VGM, VGZ, S98, GYM, DRO): the Emscripten module of apps/fm-audio/vgm behind the `fmvgm_*` API of wrapper.cpp, in the
   shape the Worker's session uses. It speaks FmEngineCore as GmeCore does (fm-music-viewer-f5-2026-11-20.md).

   The rules this file keeps are the other cores': every pointer given to the module is one `fmvgm_alloc` gave out; a buffer is freed on every path; no call is
   bigger than the sizes the module states (`fmvgm_layout`). */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { VGM_HEADER, VGM_LAYOUT_KEYS, VGM_TEXT_LINES_OWN, type VgmLayout } from './vgmState';

/** What the module has as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface VgmModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fmvgm_alloc(length: number): number;
    _fmvgm_free(pointer: number): number;
    _fmvgm_sample_rate(): number;
    _fmvgm_layout(index: number): number;
    _fmvgm_unload(): void;
    _fmvgm_load(pointer: number, length: number, track: number): number;
    _fmvgm_set_mask(lo: number, hi: number): void;
    _fmvgm_render(out: number, frames: number): number;
    _fmvgm_skip(frames: number): number;
    _fmvgm_state(out: number, capWords: number): number;
    _fmvgm_measure(loops: number, maxTicks: number, out4: number): number;
    _fmvgm_text(line: number, out: number, cap: number): number;
    _fmvgm_rhythm_ptr(): number;
    _fmvgm_rhythm_size(): number;
    _fmvgm_set_rhythm(present: number): void;
}

/** Return codes of wrapper.cpp (the numbers of the other engines'). */
const CODE_OF: Record<number, FmErrorCode> = {
    [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg', [-6]: 'unsupported', [-7]: 'stalled',
};

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

const TEXT_BYTES_MAX = 512;

export class VgmCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: VgmLayout;
    readonly #m: VgmModule;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;

    constructor(module: VgmModule) {
        this.#m = module;
        this.sampleRate = module._fmvgm_sample_rate();
        const layout: Record<string, number> = {};
        VGM_LAYOUT_KEYS.forEach((key, i) => {
            layout[key] = module._fmvgm_layout(i);
        });
        this.layout = layout as VgmLayout;
        this.renderMaxFrames = this.layout.renderMax;
        this.skipMaxFrames = this.layout.skipMax;
        const alloc = (bytes: number): number => {
            const pointer = module._fmvgm_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fmvgm_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(this.layout.stateWords * 4);
        this.#textPtr = alloc(TEXT_BYTES_MAX);
        this.#pcmPtr = alloc(this.layout.renderMax * 4);
    }

    /** Loads a song. The files name no other file. The rhythm image is the YM2608's drums: absent leaves what is set, null is none. */
    load(song: Uint8Array, _files: FmFile[], rhythmRom: Uint8Array | null | undefined): FmSongInfo {
        const m = this.#m;
        if (rhythmRom !== undefined) {
            const usable = rhythmRom !== null && rhythmRom.length === m._fmvgm_rhythm_size();
            if (usable) m.HEAPU8.set(rhythmRom, m._fmvgm_rhythm_ptr());
            m._fmvgm_set_rhythm(usable ? 1 : 0);
        }
        // an empty file still has a buffer to point at
        const pointer = m._fmvgm_alloc(Math.max(1, song.length));
        if (!pointer) throw new FmEngineError('nomem', `fmvgm_alloc refused ${song.length} bytes`);
        let result: number;
        try {
            m.HEAPU8.set(song, pointer);
            result = m._fmvgm_load(pointer, song.length, 0);
        } finally {
            m._fmvgm_free(pointer);
        }
        if (result < 0) fail('fmvgm_load', result);
        return { text: this.#textLines(), tones: [], companions: [] };
    }

    /** The song's text lines, undecoded (wrapper.cpp fmvgm_text): the song's own, then the names of the voices from line 16 on. */
    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        const last = VGM_TEXT_LINES_OWN + this.layout.voiceMax;
        for (let line = 0; line < last; line++) {
            const n = this.#m._fmvgm_text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fmvgm_render(this.#pcmPtr, frames);
        if (result < 0) fail('fmvgm_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#m._fmvgm_skip(frames);
        if (result < 0) fail('fmvgm_skip', result);
    }

    state(): Uint32Array {
        const result = this.#m._fmvgm_state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail('fmvgm_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + this.layout.stateWords);
    }

    loopCount(state: Uint32Array): number {
        return state[VGM_HEADER.loopCount];
    }

    /** The length of the song for `loops` loops, worked out from the scan of the file (there is no scan to give up: `maxTicks` is not used). */
    measure(loops: number, maxTicks: number): FmMeasure {
        const m = this.#m;
        const out = m._fmvgm_alloc(16);
        if (!out) throw new FmEngineError('nomem', 'fmvgm_alloc refused 16 bytes');
        try {
            const result = m._fmvgm_measure(loops, maxTicks, out);
            if (result < 0) fail('fmvgm_measure', result);
            const words = m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
            return {
                result: words[0] === 0 ? 'loops' : words[0] === 1 ? 'ended' : 'budget',
                frames: words[2],
                loopFrame: words[3] === 0xffffffff ? null : words[3],
            };
        } finally {
            m._fmvgm_free(out);
        }
    }

    /** The voices are numbered 0 to 63: `mask.opna` has the first 32 (bit 0 the first) and `mask.ppz8` the next 32 (this engine has no PPZ8: the field is its second word). */
    setMask(mask: FmMask): void {
        this.#m._fmvgm_set_mask(mask.opna >>> 0, mask.ppz8 >>> 0);
    }

    unload(): void {
        this.#m._fmvgm_unload();
    }
}

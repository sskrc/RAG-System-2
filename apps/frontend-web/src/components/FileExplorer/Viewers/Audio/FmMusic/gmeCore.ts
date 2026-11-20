/* The core of the GME engine: the Emscripten module of apps/fm-audio/gme (Game_Music_Emu behind the `fmgme_*` API of wrapper.cpp) in the shape
   the Worker's session uses. It speaks FmEngineCore as PmdCore does for the PMD and FMP engines (fm-music-viewer-f8-2026-11-15.md).

   The rules this file keeps are PmdCore's: every pointer given to the module is one `fmgme_alloc` gave out; a buffer is freed on every
   path; no call is bigger than the sizes the module states (`fmgme_layout`). */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { GME_HEADER, GME_LAYOUT_KEYS, type GmeLayout } from './gmeState';

/** What the module has as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface GmeModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fmgme_alloc(length: number): number;
    _fmgme_free(pointer: number): number;
    _fmgme_sample_rate(): number;
    _fmgme_layout(index: number): number;
    _fmgme_unload(): void;
    _fmgme_load(pointer: number, length: number, track: number): number;
    _fmgme_set_mask(mask: number): void;
    _fmgme_render(out: number, frames: number): number;
    _fmgme_skip(frames: number): number;
    _fmgme_state(out: number, capWords: number): number;
    _fmgme_measure(loops: number, maxTicks: number, out4: number): number;
    _fmgme_text(line: number, out: number, cap: number): number;
    _fmgme_track_count(): number;
    _fmgme_track(): number;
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

export class GmeCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: GmeLayout;
    readonly #m: GmeModule;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;

    constructor(module: GmeModule) {
        this.#m = module;
        this.sampleRate = module._fmgme_sample_rate();
        const layout: Record<string, number> = {};
        GME_LAYOUT_KEYS.forEach((key, i) => {
            layout[key] = module._fmgme_layout(i);
        });
        this.layout = layout as GmeLayout;
        this.renderMaxFrames = this.layout.renderMax;
        this.skipMaxFrames = this.layout.skipMax;
        const alloc = (bytes: number): number => {
            const pointer = module._fmgme_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fmgme_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(this.layout.stateWords * 4);
        this.#textPtr = alloc(TEXT_BYTES_MAX);
        this.#pcmPtr = alloc(this.layout.renderMax * 4);
    }

    /** Loads a song and starts a track. GME's files name no other files (a playlist, `.m3u`, is not read), and take no rhythm ROM and no core choice. */
    load(song: Uint8Array, _files: FmFile[], _rhythmRom: Uint8Array | null | undefined, _core?: unknown, track?: number): FmSongInfo {
        const m = this.#m;
        // an empty file still has a buffer to point at
        const pointer = m._fmgme_alloc(Math.max(1, song.length));
        if (!pointer) throw new FmEngineError('nomem', `fmgme_alloc refused ${song.length} bytes`);
        let result: number;
        try {
            m.HEAPU8.set(song, pointer);
            result = m._fmgme_load(pointer, song.length, track === undefined ? -1 : track);
        } finally {
            m._fmgme_free(pointer);
        }
        if (result < 0) fail('fmgme_load', result);
        return { text: this.#textLines(), tones: [], companions: [], tracks: { count: m._fmgme_track_count(), current: m._fmgme_track() } };
    }

    /** The song's text lines, undecoded (wrapper.cpp fmgme_text): the song's own, then the names of the voices from line 16 on. */
    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        const last = TEXT_LINES_OWN + this.layout.voiceMax;
        for (let line = 0; line < last; line++) {
            const n = this.#m._fmgme_text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fmgme_render(this.#pcmPtr, frames);
        if (result < 0) fail('fmgme_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#m._fmgme_skip(frames);
        if (result < 0) fail('fmgme_skip', result);
    }

    state(): Uint32Array {
        const result = this.#m._fmgme_state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail('fmgme_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + this.layout.stateWords);
    }

    loopCount(state: Uint32Array): number {
        return state[GME_HEADER.loopCount];
    }

    /** The length of the track for `loops` loops, worked out from the file's numbers (there is no scan: `maxTicks` is only checked). */
    measure(loops: number, maxTicks: number): FmMeasure {
        const m = this.#m;
        const out = m._fmgme_alloc(16);
        if (!out) throw new FmEngineError('nomem', 'fmgme_alloc refused 16 bytes');
        try {
            const result = m._fmgme_measure(loops, maxTicks, out);
            if (result < 0) fail('fmgme_measure', result);
            const words = m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
            return {
                result: words[0] === 0 ? 'loops' : words[0] === 1 ? 'ended' : 'budget',
                frames: words[2],
                loopFrame: words[3] === 0xffffffff ? null : words[3],
            };
        } finally {
            m._fmgme_free(out);
        }
    }

    /** A bit of `mask.opna` for each voice (bit 0 the first) silences it; GME has no second chip, so `ppz8` is not used. */
    setMask(mask: FmMask): void {
        this.#m._fmgme_set_mask(mask.opna >>> 0);
    }

    unload(): void {
        this.#m._fmgme_unload();
    }
}

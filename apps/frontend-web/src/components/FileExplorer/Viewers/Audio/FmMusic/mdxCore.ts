/* The core of the MDX engine: the Emscripten module of apps/fm-audio/mdx (mdxmini's driver and a YM2151 behind the `fm98_mdx_*` API of
   wrapper.c) in the shape the Worker's session uses. It is PmdCore's (pmdCore.ts) for another wrapper: the same rules (every pointer
   given to the module is one `fm98_alloc` gave out, a buffer is freed on every path, no call is bigger than the sizes the module states),
   with the calls and the state of MDX.

   The contract of every call, and what the engine refuses, is fm-music-viewer-f6-2026-11-15.md and docs/fm-audio.md. */

import { FmEngineError, type FmEngineCore } from './engineCore';
import type { FmCompanion, FmErrorCode, FmFile, FmMask, FmMeasure, FmSongInfo } from './engine-protocol';
import { MDX_HEADER, MDX_LAYOUT_KEYS, type MdxLayout } from './mdxState';

/** What the module has as Emscripten makes it (`-sMODULARIZE -sEXPORT_ES6`); only what is used here. */
export interface MdxModule {
    HEAPU8: Uint8Array;
    HEAP16: Int16Array;
    HEAPU32: Uint32Array;
    _fm98_sample_rate(): number;
    _fm98_layout(index: number): number;
    _fm98_alloc(length: number): number;
    _fm98_free(pointer: number): number;
    _fm98_mdx_load(pointer: number, length: number): number;
    _fm98_mdx_unload(): void;
    _fm98_mdx_pcm_name(slot: number, out: number, cap: number): number;
    _fm98_mdx_pcm_status(slot: number): number;
    _fm98_mdx_load_pcm(slot: number, pointer: number, length: number): number;
    _fm98_mdx_render(out: number, frames: number): number;
    _fm98_mdx_skip(frames: number): number;
    _fm98_mdx_measure(loops: number, maxTicks: number, out4: number): number;
    _fm98_mdx_text(line: number, out: number, cap: number): number;
    _fm98_mdx_tone_count(): number;
    _fm98_mdx_tone(index: number, out44: number): number;
    _fm98_mdx_set_mask(fm: number, pcm: number): void;
    _fm98_mdx_state(out: number, capWords: number): number;
}

/** Return codes of wrapper.c. */
const CODE_OF: Record<number, FmErrorCode> = {
    [-1]: 'state', [-2]: 'size', [-3]: 'format', [-4]: 'nomem', [-5]: 'arg', [-6]: 'unsupported', [-7]: 'stalled',
};

function fail(call: string, result: number): never {
    throw new FmEngineError(CODE_OF[result] ?? 'internal', `${call} gave ${result}`);
}

/** The slots a song's files go in (wrapper.c: 0 the PDX). */
const FILE_SLOTS = [0];
/** The name of a file is at most 64 bytes (wrapper.c FM98_NAME_MAX); the call takes a buffer of one more. */
const NAME_BYTES_MAX = 64;
const TEXT_BYTES_MAX = 1024;
const TEXT_LINES_MAX = 8;
const STATUS: FmCompanion['status'][] = ['needed', 'needed', 'loaded', 'broken'];

function readLayout(module: MdxModule): MdxLayout {
    const layout: Record<string, number> = {};
    MDX_LAYOUT_KEYS.forEach((key, i) => {
        layout[key] = module._fm98_layout(i);
    });
    return layout as MdxLayout;
}

export class MdxCore implements FmEngineCore {
    readonly sampleRate: number;
    readonly renderMaxFrames: number;
    readonly skipMaxFrames: number;
    readonly layout: MdxLayout;
    readonly #m: MdxModule;
    readonly #statePtr: number;
    readonly #textPtr: number;
    readonly #pcmPtr: number;
    readonly #tonePtr: number;
    readonly #scratchPtr: number;

    constructor(module: MdxModule) {
        this.#m = module;
        this.sampleRate = module._fm98_sample_rate();
        this.layout = readLayout(module);
        this.renderMaxFrames = this.layout.renderMax;
        this.skipMaxFrames = this.layout.skipMax;
        const alloc = (bytes: number): number => {
            const pointer = module._fm98_alloc(bytes);
            if (!pointer) throw new FmEngineError('nomem', `fm98_alloc refused ${bytes} bytes`);
            return pointer;
        };
        this.#statePtr = alloc(this.layout.stateWords * 4);
        this.#textPtr = alloc(TEXT_BYTES_MAX);
        this.#pcmPtr = alloc(this.layout.renderMax * 4);
        this.#tonePtr = alloc(this.layout.toneWords * 4);
        this.#scratchPtr = alloc(NAME_BYTES_MAX + 8);
    }

    /** Runs `call` with a copy of `bytes` in a buffer the module gave out, and frees it. */
    #withBytes<T>(bytes: Uint8Array, call: (pointer: number) => T): T {
        // an empty file still has a buffer to point at
        const pointer = this.#m._fm98_alloc(Math.max(1, bytes.length));
        if (!pointer) throw new FmEngineError('nomem', `fm98_alloc refused ${bytes.length} bytes`);
        try {
            this.#m.HEAPU8.set(bytes, pointer);
            return call(pointer);
        } finally {
            this.#m._fm98_free(pointer);
        }
    }

    // The engine has no rhythm and one YM2151 core only (Nuked-OPM): it takes no ROM and no choice of core (the screen offers neither), and says no core.
    load(song: Uint8Array, files: FmFile[]): FmSongInfo {
        const loaded = this.#withBytes(song, (p) => this.#m._fm98_mdx_load(p, song.length));
        if (loaded < 0) fail('fm98_mdx_load', loaded);
        for (const file of files) {
            // a broken file is not a failure of the song: its status says so, and the song plays without it
            this.#withBytes(file.bytes, (p) => this.#m._fm98_mdx_load_pcm(file.slot, p, file.bytes.length));
        }
        return { text: this.#textLines(), tones: this.#tones(), companions: this.#companions() };
    }

    #textLines(): (Uint8Array | null)[] {
        const lines: (Uint8Array | null)[] = [];
        for (let line = 0; line < TEXT_LINES_MAX; line++) {
            const n = this.#m._fm98_mdx_text(line, this.#textPtr, TEXT_BYTES_MAX);
            lines.push(n < 0 ? null : this.#m.HEAPU8.slice(this.#textPtr, this.#textPtr + Math.min(n, TEXT_BYTES_MAX)));
        }
        while (lines.length > 0 && lines[lines.length - 1] === null) lines.pop();
        return lines;
    }

    #tones(): Uint32Array[] {
        const m = this.#m;
        const count = m._fm98_mdx_tone_count();
        const tones: Uint32Array[] = [];
        for (let i = 0; i < count; i++) {
            if (m._fm98_mdx_tone(i, this.#tonePtr) < 0) break;
            tones.push(m.HEAPU32.slice(this.#tonePtr >> 2, (this.#tonePtr >> 2) + this.layout.toneWords));
        }
        return tones;
    }

    #companions(): FmCompanion[] {
        const m = this.#m;
        const found: FmCompanion[] = [];
        for (const slot of FILE_SLOTS) {
            const status = m._fm98_mdx_pcm_status(slot);
            if (status <= 0) continue;
            const n = m._fm98_mdx_pcm_name(slot, this.#scratchPtr, NAME_BYTES_MAX + 1);
            if (n < 0) continue;
            found.push({ slot, nameBytes: m.HEAPU8.slice(this.#scratchPtr, this.#scratchPtr + Math.min(n, NAME_BYTES_MAX)), status: STATUS[status] ?? 'needed' });
        }
        return found;
    }

    render(frames: number): Int16Array {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.renderMaxFrames) throw new FmEngineError('arg', `render of ${frames} frames`);
        const result = this.#m._fm98_mdx_render(this.#pcmPtr, frames);
        if (result < 0) fail('fm98_mdx_render', result);
        const start = this.#pcmPtr >> 1;
        return this.#m.HEAP16.subarray(start, start + frames * 2);
    }

    skip(frames: number): void {
        if (!Number.isInteger(frames) || frames <= 0 || frames > this.skipMaxFrames) throw new FmEngineError('arg', `skip of ${frames} frames`);
        const result = this.#m._fm98_mdx_skip(frames);
        if (result < 0) fail('fm98_mdx_skip', result);
    }

    state(): Uint32Array {
        const result = this.#m._fm98_mdx_state(this.#statePtr, this.layout.stateWords);
        if (result < 0) fail('fm98_mdx_state', result);
        return this.#m.HEAPU32.slice(this.#statePtr >> 2, (this.#statePtr >> 2) + this.layout.stateWords);
    }

    loopCount(state: Uint32Array): number {
        return state[MDX_HEADER.loopCount];
    }

    measure(loops: number, maxTicks: number): FmMeasure {
        const m = this.#m;
        const out = m._fm98_alloc(16);
        if (!out) throw new FmEngineError('nomem', 'fm98_alloc refused 16 bytes');
        try {
            const result = m._fm98_mdx_measure(loops, maxTicks, out);
            if (result < 0) fail('fm98_mdx_measure', result);
            const words = m.HEAPU32.subarray(out >> 2, (out >> 2) + 4);
            return {
                result: words[0] === 0 ? 'loops' : words[0] === 1 ? 'ended' : 'budget',
                frames: words[2],
                loopFrame: words[3] === 0xffffffff ? null : words[3],
            };
        } finally {
            m._fm98_free(out);
        }
    }

    /** `opna` is the FM tracks' bits (1 to 8), `ppz8` the PCM tracks' (1 to 8). */
    setMask(mask: FmMask): void {
        this.#m._fm98_mdx_set_mask(mask.opna >>> 0, mask.ppz8 >>> 0);
    }

    unload(): void {
        this.#m._fm98_mdx_unload();
    }
}
